import axios from "axios";

/**
 * Bizmo.OS çerçeve köprüsü (Bizmo.OS API-Guide §2.4, zarf `{ v: 1, id, type, payload }`; docs/BIZMO_OS.md).
 *
 * Yönetim paneli Bizmo.OS çatısında çerçeveyle açıldığında oturumu çerezle değil, çatının Bizmo.ID imzalı
 * devriyle kurar: `auth.handoff.request { nonce }` → `auth.handoff { code }` → POST /api/auth/handoff/redeem.
 * Çatı farklı sitede olduğundan (os.bizmo.works ↔ atlas.bizmo.work) SameSite çerezleri çerçevede gönderilmez.
 * Mesajlar yalnız izinli çatı kökenine gönderilir ve yalnız oradan, üst pencereden gelenler işlenir.
 */

interface Msg {
  v: 1;
  id: string;
  type: string;
  payload?: any;
}

export interface FrameSession {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    email: string;
    name: string;
    role: any;
    organizationId: string;
    organization: { id: string; name: string };
  };
}

const API_BASE = process.env["NEXT_PUBLIC_API_URL"] ?? "http://localhost:3001";
const NONCE_RE = /^[A-Za-z0-9_-]{16,100}$/;
const SHELL_KEY = "atlas-os-shell";
const HANDOFF_WAIT_MS = 15_000;

let shell: string | null = null;
const listeners = new Set<(m: Msg) => void>();

const uid = () => crypto.randomUUID();
function nonce(): string {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Derlemede next.config'in OS_ORIGINS'ten yazdığı çatı kökenleri (frame-ancestors ile aynı liste) */
function allowedOrigins(): string[] {
  return (process.env["NEXT_PUBLIC_OS_ORIGINS"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Üst pencerenin kökeni izinli bir Bizmo.OS kökeniyse onu döndürür (tarayıcının bildirdiğine bakılır).
 * `ancestorOrigins` olmayan tarayıcıda (Firefox) `document.referrer` okunur; çerçeve içinde tam gezinmeden sonra
 * referrer Atlas'ın kendisi olur, bu yüzden tanınan çatı çerçevenin sessionStorage'ında tutulur.
 */
function parentOrigin(allowed: string[]): string | null {
  if (typeof window === "undefined" || window.parent === window || allowed.length === 0) return null;
  const ancestor: string | undefined = (location as any).ancestorOrigins?.[0];
  if (ancestor) return allowed.includes(ancestor) ? ancestor : null;
  let origin: string | null = null;
  try {
    origin = document.referrer ? new URL(document.referrer).origin : null;
  } catch {
    origin = null;
  }
  try {
    if (origin && allowed.includes(origin)) sessionStorage.setItem(SHELL_KEY, origin);
    else origin = sessionStorage.getItem(SHELL_KEY);
  } catch {
    // depolama yoksa yalnız referrer'a bakılır
  }
  return origin && allowed.includes(origin) ? origin : null;
}

export const inOsFrame = () => shell !== null;

function send(type: string, payload?: unknown, id = uid()) {
  if (shell) window.parent.postMessage({ v: 1, id, type, payload } satisfies Msg, shell);
  return id;
}

function wait(match: (m: Msg) => boolean, ms: number) {
  return new Promise<Msg | null>((resolve) => {
    const fn = (m: Msg) => {
      if (!match(m)) return;
      listeners.delete(fn);
      clearTimeout(timer);
      resolve(m);
    };
    listeners.add(fn);
    const timer = setTimeout(() => {
      listeners.delete(fn);
      resolve(null);
    }, ms);
  });
}

/** Çatıyı tanır ve dinlemeye başlar. Çerçevede değilse ya da üst pencere izinli bir çatı değilse `false`. */
export function connectOs(): boolean {
  if (shell) return true;
  shell = parentOrigin(allowedOrigins());
  if (!shell) return false;
  window.addEventListener("message", (e) => {
    if (e.origin !== shell || e.source !== window.parent) return;
    const m = e.data as Msg;
    if (!m || m.v !== 1 || typeof m.type !== "string") return;
    for (const fn of listeners) fn(m);
  });
  send("ready", { path: location.pathname + location.search, title: document.title });
  return true;
}

/** Çatıdan gelen bir mesaj türünü dinler; dinlemeyi bırakan işlevi döndürür */
export function onOs(type: string, fn: (payload: any) => void): () => void {
  const l = (m: Msg) => {
    if (m.type === type) fn(m.payload);
  };
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Çatıdan Bizmo.ID imzalı devir kodu ister ve kendi kökeninde bozdurur. Başarısızsa `null`. */
export async function handoffFromOs(): Promise<FrameSession | null> {
  if (!shell) return null;
  const n = nonce();
  if (!NONCE_RE.test(n)) return null;
  const id = uid();
  const reply = wait((m) => m.type === "auth.handoff" && m.payload?.requestId === id && m.payload?.nonce === n, HANDOFF_WAIT_MS);
  send("auth.handoff.request", { nonce: n }, id);
  const r = await reply;
  if (typeof r?.payload?.code !== "string") return null;
  try {
    const { data } = await axios.post(`${API_BASE}/api/auth/handoff/redeem`, { code: r.payload.code, nonce: n }, { timeout: 15_000 });
    const s = data?.data;
    return typeof s?.accessToken === "string" && typeof s?.refreshToken === "string" && s.user ? (s as FrameSession) : null;
  } catch {
    return null;
  }
}

export const osNavChanged = (path: string) => send("nav.changed", { path });
export const osTitle = (title: string) => send("title", { title: title.slice(0, 120) });
