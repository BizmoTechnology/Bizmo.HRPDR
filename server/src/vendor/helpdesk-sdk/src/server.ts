/**
 * @bizmo/helpdesk-sdk/server — ürünün sunucusundan Bizmo.HelpDesk ingest API'sine (Development.md §6.2).
 *
 *   const hd = createHelpDeskClient({ baseUrl: process.env.HELPDESK_URL!, apiKey: process.env.HELPDESK_KEY! });
 *   await hd.tickets.create({ title, description, requester: { sub: user.sub, name: user.name } });
 *   await hd.releases.publish({ version: "1.4.0", commits });
 *   await hd.errors.report([{ message: err.message, location: "inbox.ts", count: 1 }]);
 *
 * Kimlik: ürün ingest anahtarı (hdk_…) ya da Bizmo.ID servis istemcisi token'ı (tokenProvider).
 * Gizli anahtar yalnız sunucuda durur; tarayıcıya gönderilmez. Her yazma isteği Idempotency-Key taşır.
 */

export interface ClientOptions {
  baseUrl: string;
  /** Ürün ingest anahtarı (hdk_…) */
  apiKey?: string;
  /** Bizmo.ID client credentials token'ı üreten fonksiyon (svc-<ürün>) */
  tokenProvider?: () => Promise<string>;
  /** Varsayılan 8 sn */
  timeoutMs?: number;
  /** 5xx ve 429'da yeniden deneme sayısı (varsayılan 3) */
  retries?: number;
  fetch?: typeof fetch;
}

export interface Requester {
  sub: string;
  name?: string;
  email?: string;
  companyId?: string;
}

export type TicketType = "bug" | "feature" | "question" | "incident" | "change";

export interface TicketInput {
  type?: TicketType;
  title: string;
  description?: string;
  impact?: "person" | "team" | "company" | "ecosystem";
  urgency?: "low" | "medium" | "high" | "critical";
  channel?: "sdk" | "api" | "os" | "email" | "loop" | "monitor" | "phone" | "web";
  category?: string;
  tags?: string[];
  requester: Requester;
  version?: string;
  environment?: string;
  context?: Record<string, unknown>;
  /** Tanılama (yalnız personel görür, sunucuda maskelenir): apps/api/src/lib/diagnostics.ts */
  diagnostics?: Diagnostics;
  externalRef?: string;
  /** Özel alanlar: ürün için tanımlı anahtarlar (GET /v1/fields?product=) */
  custom?: Record<string, unknown>;
}

export interface Diagnostics {
  source?: "helpdesk" | "floating_fab" | "error_toast" | "sdk";
  pageUrl?: string;
  pagePath?: string;
  pageTitle?: string;
  userAgent?: string;
  viewport?: string | { width: number; height: number; dpr?: number };
  locale?: string;
  consoleLogs?: { level: "error" | "warn" | "info" | "log" | "debug"; message: string; at?: string; source?: string }[];
  networkErrors?: { method: string; url: string; status?: number; message?: string; at?: string }[];
  uiTargets?: { selector?: string; label?: string; text?: string; rect?: { x: number; y: number; width: number; height: number }; screenshotAttachmentId?: string }[];
  aiDescription?: string;
}

export interface ReleaseInput {
  version: string;
  fromRef?: string;
  toRef?: string;
  commits?: { sha: string; message: string; author?: string; at?: string }[];
  changes?: { type: string; title: string }[];
}

export interface DeploymentInput {
  version: string;
  environment: string;
  company?: string;
  result?: "success" | "failed" | "rolled_back";
  deployedAt?: string;
  note?: string;
}

export interface ErrorInput {
  message: string;
  location?: string;
  fingerprint?: string;
  count?: number;
  firstSeen?: string;
  lastSeen?: string;
  version?: string;
  environment?: string;
}

export interface EventInput {
  kind: "feature.used" | "error.reported" | "feedback.given" | "heartbeat";
  version?: string;
  userSub?: string;
  feature?: string;
  score?: number;
  data?: Record<string, unknown>;
  at?: string;
}

export class HelpDeskError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
    readonly requestId?: string,
  ) {
    super(message);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const newKey = () => (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`);

export function createHelpDeskClient(o: ClientOptions) {
  if (!o.apiKey && !o.tokenProvider) throw new Error("apiKey veya tokenProvider gerekli");
  const base = o.baseUrl.replace(/\/$/, "");
  const f = o.fetch ?? fetch;

  async function request<T>(method: "GET" | "POST", path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    const token = o.apiKey ?? (await o.tokenProvider!());
    const headers: Record<string, string> = { authorization: `Bearer ${token}`, "user-agent": "bizmo-helpdesk-sdk/0.1" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (method === "POST") headers["idempotency-key"] = idempotencyKey ?? newKey();
    const retries = o.retries ?? 3;
    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await f(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(o.timeoutMs ?? 8000) });
      } catch (e) {
        if (attempt >= retries) throw e;
        await sleep(500 * 2 ** attempt);
        continue;
      }
      if ((res.status >= 500 || res.status === 429) && attempt < retries) {
        const after = Number(res.headers.get("retry-after"));
        await sleep(after > 0 ? after * 1000 : 500 * 2 ** attempt);
        continue;
      }
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) throw new HelpDeskError(String(data.message ?? res.statusText), res.status, String(data.code ?? `HTTP-${res.status}`), data.requestId as string | undefined);
      return data as T;
    }
  }

  return {
    whoami: () => request<{ product: string; client: string; scopes: string[] }>("GET", "/ingest/v1/whoami"),
    tickets: {
      create: (t: TicketInput, idempotencyKey?: string) => request<{ id: string; code: string; status: string; url: string }>("POST", "/ingest/v1/tickets", t, idempotencyKey ?? (t.externalRef ? `ticket:${t.externalRef}` : undefined)),
      get: (code: string) => request<{ code: string; status: string; priority: string; title: string; messages: { author_name: string; body: string; created_at: string }[] }>("GET", `/ingest/v1/tickets/${encodeURIComponent(code)}`),
      reply: (code: string, m: { body: string; author: Requester; externalRef?: string }) => request<{ id: string; status: string }>("POST", `/ingest/v1/tickets/${encodeURIComponent(code)}/messages`, m),
    },
    events: {
      send: (events: EventInput[]) => request<{ accepted: number }>("POST", "/ingest/v1/events", { events }),
      track: (feature: string, version?: string) => request<{ accepted: number }>("POST", "/ingest/v1/events", { kind: "feature.used", feature, version }),
      heartbeat: (version: string) => request<{ accepted: number }>("POST", "/ingest/v1/events", { kind: "heartbeat", version }),
    },
    errors: {
      report: (errors: ErrorInput[]) => request<{ groups: number }>("POST", "/ingest/v1/errors", { errors }),
    },
    releases: {
      publish: (r: ReleaseInput) => request<{ id: string; version: string; status: string; created: boolean }>("POST", "/ingest/v1/releases", r, `release:${r.version}`),
      latest: () => request<{ version: string | null; publishedAt?: string; notes?: { tr?: string; en?: string } }>("GET", "/ingest/v1/releases/latest"),
    },
    deployments: {
      record: (d: DeploymentInput) => request<{ id: string; releaseId: string | null; moved: string[]; autoPublished: boolean; warning?: { code: string; message: { tr: string; en: string; de: string } } }>("POST", "/ingest/v1/deployments", d),
    },
    dependencies: {
      report: (dependencies: { name: string; version: string }[], environment?: string) => request<{ accepted: number }>("POST", "/ingest/v1/dependencies", { dependencies, environment }),
    },
    devlog: {
      draft: (d: { author: Requester; date?: string; notes?: string[]; next?: string; blockers?: string }) => request<{ id: string; date: string; url: string }>("POST", "/ingest/v1/devlog", d),
    },
  };
}

export type HelpDeskClient = ReturnType<typeof createHelpDeskClient>;

/**
 * Tarayıcı SDK'sının çağırdığı uygulama içi uçlar için çatı-bağımsız aktarıcı. Ürünün kendi BFF'inde:
 *
 *   app.post("/api/helpdesk/:op", async (req, res) => {
 *     const out = await relay(hd, req.params.op, req.body, { sub: req.user.sub, name: req.user.name, email: req.user.email });
 *     res.status(out.status).json(out.body);
 *   });
 *
 * Kimlik oturumdan gelir; tarayıcının gönderdiği kişi bilgisine güvenilmez.
 */
export async function relay(hd: HelpDeskClient, op: string, body: unknown, user: Requester, locale?: string): Promise<{ status: number; body: unknown }> {
  const b = (body ?? {}) as Record<string, unknown>;
  try {
    if (op === "tickets") {
      const t = await hd.tickets.create({
        type: (b.type as TicketType) ?? "bug",
        title: String(b.title ?? "").slice(0, 200),
        description: String(b.description ?? "").slice(0, 20_000),
        version: b.version as string | undefined,
        context: (b.context as Record<string, unknown>) ?? {},
        diagnostics: b.diagnostics as Diagnostics | undefined,
        requester: user,
        channel: "sdk",
      });
      return { status: 202, body: { code: t.code } };
    }
    if (op === "events") {
      const events = (Array.isArray(b.events) ? b.events : [b]) as EventInput[];
      return { status: 202, body: await hd.events.send(events.map((e) => ({ ...e, userSub: undefined }))) };
    }
    if (op === "whats-new") return { status: 200, body: await hd.releases.latest() };
    return { status: 404, body: { message: say(asLocale(locale), MSG.unknownOp) } };
  } catch (e) {
    const err = e as HelpDeskError;
    return { status: err.status ?? 502, body: { message: err.message, code: err.code } };
  }
}

// ───────────────────────── Kişi adına (tema yardım düğmesi) ─────────────────────────

/**
 * Uygulama BFF'inin Bizmo.HelpDesk'e kişi adına çağrısı (UniversalTheme `@bizmo/theme/help` düğmesi için).
 * Anahtar yalnız `delegate` kapsamlıdır; `x-helpdesk-on-behalf-of: <Bizmo ID sub>` ile HelpDesk talep sahibi yetkisi verir:
 * kişi talep açar, ek yükler, yalnız kendi taleplerini görür. Kişi HelpDesk rehberinde (SCIM) yoksa 401 döner.
 *
 *   const hd = createHelpDeskDelegate({ baseUrl: env.HELPDESK_URL, apiKey: env.HELPDESK_API_KEY, product: "todo",
 *                                       publicUrl: "https://helpdesk.bizmo.work" });
 *   app.all("/api/helpdesk/:op", async (req, reply) => {
 *     const s = requireSession(req);                                       kimlik oturumdan; tarayıcıya güvenilmez
 *     const out = await helpRelay(hd, { op: req.params.op, method: req.method, query: req.query, body: req.body, sub: s.sub });
 *     reply.code(out.status).send(out.body);
 *   });
 *   Ek yükleme gövdesi ham dosyadır (multipart değil): Fastify'da `addContentTypeParser("*", { parseAs: "buffer" })`,
 *   Express'te `express.raw({ type: "*\/*", limit: "50mb" })`, Next.js'te `await req.arrayBuffer()`.
 */
export interface DelegateOptions {
  baseUrl: string;
  /** delegate kapsamlı hdk_ anahtarı */
  apiKey: string;
  /** HelpDesk ürün kısa adı (todo, time, loop…) */
  product: string;
  /** Talep bağlantıları için Destek Merkezi adresi (ör. https://helpdesk.bizmo.work) */
  publicUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export interface HelpTicketSummary {
  code: string;
  title: string;
  status: string;
  tone?: "neutral" | "info" | "warning" | "success" | "danger";
  updatedAt: string;
  url?: string;
}

// ───────────── Çok dil (I18N.md): dosya kendi başına kopyalanabilsin diye yardımcılar burada ─────────────

export type SdkLocale = "tr" | "en" | "de";

/** "de-DE", "EN", "en_US" → "de" / "en"; tanınmayan → "tr" (I18N-01, I18N-02) */
export function asLocale(v: unknown): SdkLocale {
  const s = typeof v === "string" ? v.trim().slice(0, 2).toLowerCase() : "";
  return s === "en" || s === "de" ? s : "tr";
}

type Text3 = { tr: string; en: string; de: string };
const say = (locale: SdkLocale, t: Text3) => t[locale];

/** Aktarıcının kendi iletileri (Almanca "Sie" hitabıyla) */
const MSG = {
  unknownOp: { tr: "Bilinmeyen işlem", en: "Unknown operation", de: "Unbekannter Vorgang" },
  signIn: { tr: "Oturum açın.", en: "Sign in.", de: "Bitte melden Sie sich an." },
  describe: { tr: "Sorunu en az 10 karakterle anlatın.", en: "Describe the problem in at least 10 characters.", de: "Beschreiben Sie das Problem mit mindestens 10 Zeichen." },
  badCode: { tr: "Talep numarası geçersiz.", en: "The ticket number is invalid.", de: "Die Ticketnummer ist ungültig." },
  noFile: { tr: "Dosya gelmedi.", en: "No file was received.", de: "Es wurde keine Datei empfangen." },
  unreachable: {
    tr: "Destek Merkezi'ne şu an ulaşılamıyor. Birkaç dakika sonra yeniden deneyin.",
    en: "The Support Center cannot be reached right now. Try again in a few minutes.",
    de: "Das Support Center ist derzeit nicht erreichbar. Versuchen Sie es in einigen Minuten erneut.",
  },
  failed: {
    tr: "Destek Merkezi isteği tamamlayamadı. Sorun sürerse BT ekibine bildirin.",
    en: "The Support Center could not complete the request. If the problem persists, contact the IT team.",
    de: "Das Support Center konnte die Anfrage nicht abschließen. Wenn das Problem weiterhin besteht, wenden Sie sich an das IT-Team.",
  },
} satisfies Record<string, Text3>;

/** HelpDesk durumu → ekran adı (Taleplerim), üç dilde */
export const STATUS_LABELS: Record<string, Text3> = {
  new: { tr: "Alındı", en: "Received", de: "Eingegangen" },
  triage: { tr: "İnceleniyor", en: "Under review", de: "In Prüfung" },
  assigned: { tr: "Atandı", en: "Assigned", de: "Zugewiesen" },
  in_progress: { tr: "İşlemde", en: "In progress", de: "In Bearbeitung" },
  waiting_requester: { tr: "Yanıtınız bekleniyor", en: "Awaiting your reply", de: "Wartet auf Ihre Antwort" },
  waiting_third_party: { tr: "Dış taraf bekleniyor", en: "Awaiting third party", de: "Wartet auf Dritte" },
  in_development: { tr: "Geliştiriliyor", en: "In development", de: "In Entwicklung" },
  released: { tr: "Yayınlandı", en: "Released", de: "Veröffentlicht" },
  reopened: { tr: "Yeniden açıldı", en: "Reopened", de: "Wieder geöffnet" },
  resolved: { tr: "Çözüldü", en: "Resolved", de: "Gelöst" },
  closed: { tr: "Kapandı", en: "Closed", de: "Geschlossen" },
  merged: { tr: "Birleştirildi", en: "Merged", de: "Zusammengeführt" },
  rejected: { tr: "Reddedildi", en: "Rejected", de: "Abgelehnt" },
};

/** HelpDesk durumu → kullanıcıya gösterilen ad (Türkçe; geriye uyum) ve ton (Taleplerim). Dil seçen sürüm STATUS_LABELS */
// i18n-ignore-start — Türkçe geriye uyum tablosu; dil seçen sürüm STATUS_LABELS
export const STATUS_VIEW: Record<string, { label: string; tone: HelpTicketSummary["tone"] }> = {
  new: { label: "Alındı", tone: "info" },
  triage: { label: "İnceleniyor", tone: "info" },
  assigned: { label: "Atandı", tone: "info" },
  in_progress: { label: "İşlemde", tone: "info" },
  waiting_requester: { label: "Yanıtınız bekleniyor", tone: "warning" },
  waiting_third_party: { label: "Dış taraf bekleniyor", tone: "neutral" },
  in_development: { label: "Geliştiriliyor", tone: "info" },
  released: { label: "Yayınlandı", tone: "success" },
  reopened: { label: "Yeniden açıldı", tone: "warning" },
  resolved: { label: "Çözüldü", tone: "success" },
  closed: { label: "Kapandı", tone: "neutral" },
  merged: { label: "Birleştirildi", tone: "neutral" },
  rejected: { label: "Reddedildi", tone: "danger" },
};

// i18n-ignore-end

const HELP_TYPES = new Set(["bug", "question", "feature"]);

export function createHelpDeskDelegate(o: DelegateOptions) {
  if (!o.apiKey) throw new Error("HelpDesk anahtarı (HELPDESK_API_KEY) tanımlı değil"); // i18n-ignore — geliştirici yapılandırma hatası
  const base = o.baseUrl.replace(/\/$/, "");
  const pub = (o.publicUrl ?? "").replace(/\/$/, "");
  const f = o.fetch ?? fetch;
  let policy: { value: { maxUploadMb: number }; at: number } | null = null;

  async function call<T>(sub: string, method: "GET" | "POST", path: string, init: { json?: unknown; form?: FormData; timeoutMs?: number; locale?: string } = {}): Promise<T> {
    const headers: Record<string, string> = { authorization: `Bearer ${o.apiKey}`, "x-helpdesk-on-behalf-of": sub, "user-agent": "bizmo-helpdesk-sdk/0.2" };
    // Kişinin dili HelpDesk'e iletilir (I18N-34): hata iletileri o dilde döner
    if (init.locale) headers["x-bizmo-locale"] = asLocale(init.locale);
    if (init.json !== undefined) headers["content-type"] = "application/json";
    const res = await f(`${base}${path}`, {
      method,
      headers,
      body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
      signal: AbortSignal.timeout(init.timeoutMs ?? o.timeoutMs ?? 15_000),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new HelpDeskError(String(data.message ?? res.statusText), res.status, String(data.code ?? `HTTP-${res.status}`), data.requestId as string | undefined);
    return data as T;
  }

  const ticketUrl = (code: string) => (pub ? `${pub}/tickets/${encodeURIComponent(code)}` : undefined);

  return {
    product: o.product,
    async policy(sub: string, locale?: string): Promise<{ maxUploadMb: number }> {
      if (policy && Date.now() - policy.at < 5 * 60_000) return policy.value;
      const value = await call<{ maxUploadMb: number }>(sub, "GET", "/v1/attachments/policy", { locale });
      policy = { value, at: Date.now() };
      return value;
    },
    /** Tema bildirimi (HelpReport) → HelpDesk talebi; yalnız bilinen alanlar geçer */
    async create(sub: string, r: Record<string, unknown>, locale?: string): Promise<{ code: string; url?: string }> {
      const type = HELP_TYPES.has(String(r.type)) ? String(r.type) : "bug";
      const created = await call<{ code: string }>(sub, "POST", "/v1/tickets", {
        json: {
          product: o.product,
          type,
          title: String(r.title ?? "").slice(0, 200),
          description: String(r.description ?? "").slice(0, 20_000),
          ...(typeof r.version === "string" ? { version: r.version.slice(0, 60) } : {}),
          channel: "sdk",
          ...(r.diagnostics && typeof r.diagnostics === "object" ? { diagnostics: r.diagnostics } : {}),
        },
        locale,
      });
      return { code: created.code, url: ticketUrl(created.code) };
    },
    async upload(sub: string, code: string, file: Blob, name: string, locale?: string): Promise<{ id: string }> {
      const form = new FormData();
      form.append("ownerType", "ticket");
      form.append("owner", code);
      form.append("file", file, name.slice(0, 200) || "dosya");
      return call<{ id: string }>(sub, "POST", "/v1/attachments", { form, timeoutMs: 120_000, locale });
    },
    /** Kişinin talepleri; durum adı `locale` dilinde (verilmezse Türkçe) */
    async mine(sub: string, locale?: string): Promise<HelpTicketSummary[]> {
      const l = asLocale(locale);
      const q = new URLSearchParams({ requester: "me", product: o.product, status: "all", limit: "20" });
      const { tickets } = await call<{ tickets: { code: string; title: string; status: string; updated_at: string }[] }>(sub, "GET", `/v1/tickets?${q}`, { locale });
      return tickets.map((t) => ({
        code: t.code,
        title: t.title,
        status: STATUS_LABELS[t.status] ? say(l, STATUS_LABELS[t.status]!) : t.status,
        tone: STATUS_VIEW[t.status]?.tone ?? "neutral",
        updatedAt: t.updated_at,
        url: ticketUrl(t.code),
      }));
    },
  };
}

export type HelpDeskDelegate = ReturnType<typeof createHelpDeskDelegate>;

/**
 * Uygulama BFF'indeki `/api/helpdesk/:op` için çatı-bağımsız aktarıcı. İşlemler: GET policy · POST tickets ·
 * POST attachments?code=&name= (gövde ham dosya) · GET mine. `sub` oturumdan gelir. `locale` kişinin dilidir
 * (BFF: X-Bizmo-Locale başlığı ya da oturumdaki dil; tr | en | de): HelpDesk'e iletilir, aktarıcı iletileri de o dildedir.
 * HelpDesk hataları aynı durum ve iletiyle döner; HelpDesk'e ulaşılamazsa ya da aracı reddedilirse 502.
 */
export async function helpRelay(
  hd: HelpDeskDelegate,
  req: { op: string; method: string; sub: string; query?: Record<string, unknown>; body?: unknown; contentType?: string; locale?: string },
): Promise<{ status: number; body: unknown }> {
  const l = asLocale(req.locale);
  if (!req.sub) return { status: 401, body: { message: say(l, MSG.signIn) } };
  const m = req.method.toUpperCase();
  try {
    if (req.op === "policy" && m === "GET") return { status: 200, body: await hd.policy(req.sub, l) };
    if (req.op === "mine" && m === "GET") return { status: 200, body: { tickets: await hd.mine(req.sub, l) } };
    if (req.op === "tickets" && m === "POST") {
      const b = (req.body ?? {}) as Record<string, unknown>;
      if (String(b.description ?? "").trim().length < 10) return { status: 400, body: { message: say(l, MSG.describe) } };
      return { status: 201, body: await hd.create(req.sub, b, l) };
    }
    if (req.op === "attachments" && m === "POST") {
      const code = String(req.query?.code ?? "");
      const name = String(req.query?.name ?? "dosya");
      if (!/^[A-Z]{2,5}-\d{4}-\d{3,6}$/.test(code)) return { status: 400, body: { message: say(l, MSG.badCode) } };
      const body = req.body;
      const view = body instanceof ArrayBuffer ? new Uint8Array(body) : ArrayBuffer.isView(body) ? new Uint8Array(body.buffer, body.byteOffset, body.byteLength) : null;
      const bytes = view ? Uint8Array.from(view) : null; // kendi ArrayBuffer'ına kopya (paylaşımlı bellek Blob'a girmez)
      const blob = body instanceof Blob ? body : bytes ? new Blob([bytes], { type: req.contentType || "application/octet-stream" }) : null;
      if (!blob || blob.size === 0) return { status: 400, body: { message: say(l, MSG.noFile) } };
      return { status: 201, body: await hd.upload(req.sub, code, blob, name, l) };
    }
    return { status: 404, body: { message: say(l, MSG.unknownOp) } };
  } catch (e) {
    const err = e as HelpDeskError;
    if (!(err instanceof HelpDeskError)) return { status: 502, body: { message: say(l, MSG.unreachable) } };
    if (err.status === 401 || err.status >= 500) return { status: 502, body: { message: say(l, MSG.failed), code: err.code } };
    return { status: err.status, body: { message: err.message, code: err.code } };
  }
}
