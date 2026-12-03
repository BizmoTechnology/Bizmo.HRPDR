/**
 * @bizmo/helpdesk-sdk — tarayıcı tarafı (Development.md §6.5).
 *
 *   import { createHelpDesk } from "@bizmo/helpdesk-sdk";
 *   const hd = createHelpDesk({ product: "loop", version: __APP_VERSION__, endpoint: "/api/helpdesk" });
 *   hd.mountHelpButton();          // "Yardım / Hata bildir" düğmesi
 *   hd.reportIssue({ title });     // ekran bağlamı + sürüm otomatik eklenir
 *   hd.showWhatsNew();             // yeni sürümde bir kez "Yenilikler" penceresi
 *   hd.feedback({ feature: "çağrı.görüntülü", score: 4 });
 *
 * Tarayıcı token tutmaz: çağrılar uygulamanın kendi BFF'ine (endpoint) gider, BFF sunucu SDK'sının
 * `relay()` yardımcısıyla HelpDesk'e aktarır. Görünüm UniversalTheme sınıflarıyla çizilir (bz-*);
 * tema CSS'i uygulamada zaten yüklüdür. Bağlamdaki kişisel veri (e-posta, telefon) gönderilmeden maskelenir.
 */

export interface HelpDeskOptions {
  product: string;
  version?: string;
  /** Uygulamanın BFF'indeki aktarıcı kökü (ör. /api/helpdesk) */
  endpoint: string;
  /** Ek bağlam (ör. modül adı); kişisel veri koymayın */
  context?: () => Record<string, unknown>;
  /** tr | en | de (tr-TR, de-DE gibi değerler kısaltılır). Verilmezse sayfanın <html lang> değeri; o da yoksa tr */
  locale?: string;
  /**
   * Konsol hata/uyarı ve yakalanmamış hata tamponu (son 100 kayıt). Talep açılırken tanılama olarak gider;
   * yalnız destek ekibi görür, sunucuda maskelenir. Varsayılan açık.
   */
  captureConsole?: boolean;
}

type ConsoleEntry = { level: "error" | "warn"; message: string; at: string };
const BUFFER_MAX = 100;

/** Uygulama başına bir kez kurulur; console.error/warn ve window hataları tampona yazılır */
function installConsoleBuffer(): ConsoleEntry[] {
  const w = window as unknown as { __bizmoHelpDeskConsole?: ConsoleEntry[] };
  if (w.__bizmoHelpDeskConsole) return w.__bizmoHelpDeskConsole;
  const buf: ConsoleEntry[] = (w.__bizmoHelpDeskConsole = []);
  const push = (level: ConsoleEntry["level"], args: unknown[]) => {
    const message = args
      .map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === "string" ? a : (() => { try { return JSON.stringify(a); } catch { return String(a); } })()))
      .join(" ")
      .slice(0, 2000);
    buf.push({ level, message, at: new Date().toISOString() });
    if (buf.length > BUFFER_MAX) buf.shift();
  };
  for (const level of ["error", "warn"] as const) {
    const orig = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      push(level, args);
      orig(...args);
    };
  }
  window.addEventListener("error", (e) => push("error", [e.error ?? e.message]));
  window.addEventListener("unhandledrejection", (e) => push("error", [e.reason]));
  return buf;
}

/** Dil kodu (I18N.md §2): tr varsayılan; en ve de. Dosya kendi başına kopyalanabilsin diye yardımcılar burada */
export type SdkLocale = "tr" | "en" | "de";

/** "de-DE", "EN", "en_US" → "de" / "en"; tanınmayan → "tr" (I18N-01, I18N-02) */
export function asLocale(v: unknown): SdkLocale {
  const s = typeof v === "string" ? v.trim().slice(0, 2).toLowerCase() : "";
  return s === "en" || s === "de" ? s : "tr";
}

const fill = (s: string, ...args: unknown[]) => s.replace(/\{(\d+)\}/g, (m, i) => (Number(i) < args.length ? String(args[Number(i)]) : m));

/** Metinler: değişkenler {0} yer tutucusuyla (I18N-10). Almanca "Sie" hitabıyla (I18N-82) */
// i18n-ignore-start — SDK kendi tr/en/de sözlüğünü taşır (I18N-15; kopyalanan bağımsız dosya)
const T: Record<SdkLocale, Record<"help" | "title" | "type" | "bug" | "question" | "feature" | "subject" | "detail" | "detailHint" | "send" | "cancel" | "sent" | "failed" | "whatsNew" | "ok" | "short", string>> = {
  tr: {
    help: "Yardım",
    title: "Hata bildir veya yardım iste",
    type: "Ne yaşıyorsunuz?",
    bug: "Bir şey çalışmıyor",
    question: "Sorum var",
    feature: "Önerim var",
    subject: "Kısaca konu",
    detail: "Ayrıntı",
    detailHint: "Ne yaptınız, ne bekliyordunuz, ne oldu?",
    send: "Gönder",
    cancel: "Vazgeç",
    sent: "Talebiniz alındı: {0}. Destek Merkezi'nden izleyebilirsiniz.",
    failed: "Gönderilemedi. Bağlantınızı kontrol edip yeniden deneyin.",
    whatsNew: "{0} sürümünde neler var?",
    ok: "Anladım",
    short: "Konu en az 4 karakter olmalı.",
  },
  en: {
    help: "Help",
    title: "Report a problem or ask for help",
    type: "What happened?",
    bug: "Something is broken",
    question: "I have a question",
    feature: "I have a suggestion",
    subject: "Subject",
    detail: "Details",
    detailHint: "What did you do, expect and see?",
    send: "Send",
    cancel: "Cancel",
    sent: "Request received: {0}. You can track it in the Support Center.",
    failed: "Could not send. Check your connection and retry.",
    whatsNew: "What's new in {0}",
    ok: "Got it",
    short: "Subject must be at least 4 characters.",
  },
  de: {
    help: "Hilfe",
    title: "Problem melden oder Hilfe anfordern",
    type: "Was ist passiert?",
    bug: "Etwas funktioniert nicht",
    question: "Ich habe eine Frage",
    feature: "Ich habe einen Vorschlag",
    subject: "Betreff",
    detail: "Details",
    detailHint: "Was haben Sie getan, was haben Sie erwartet, was ist passiert?",
    send: "Senden",
    cancel: "Abbrechen",
    sent: "Ihre Anfrage ist eingegangen: {0}. Sie können sie im Support Center verfolgen.",
    failed: "Senden fehlgeschlagen. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.",
    whatsNew: "Neu in Version {0}",
    ok: "Verstanden",
    short: "Der Betreff muss mindestens 4 Zeichen lang sein.",
  },
};

// i18n-ignore-end

/** Transport hata iletisi (sunucu iletisi yoksa) */
const REQUEST_FAILED: Record<SdkLocale, string> = {
  tr: "İstek tamamlanamadı. Bağlantınızı kontrol edip yeniden deneyin.",
  en: "The request could not be completed. Check your connection and try again.",
  de: "Die Anfrage konnte nicht abgeschlossen werden. Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.",
};

/** Sayfanın dili: <html lang> (OS köprüsü ve uygulama ayarlar, I18N-32) */
const pageLocale = (): SdkLocale => asLocale(typeof document !== "undefined" ? document.documentElement.lang : "");

const maskText = (s: string) =>
  s
    .replace(/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/gu, "***@***")
    .replace(/(?:\+90[ -]?|\b0)5\d{2}[ -]?\d{3}[ -]?\d{2}[ -]?\d{2}\b/g, "*** *** ****");

function mask(v: unknown): unknown {
  if (typeof v === "string") return maskText(v);
  if (Array.isArray(v)) return v.map(mask);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mask(x)]));
  return v;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Sürüm notu için küçük Markdown: başlık, liste, kalın */
function md(src: string) {
  return src
    .split(/\r?\n/)
    .map((l) => {
      const e = esc(l).replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
      if (/^#{1,3}\s/.test(l)) return `<h3 class="bz-h4">${e.replace(/^#{1,3}\s/, "")}</h3>`;
      if (/^\s*-\s/.test(l)) return `<li>${e.replace(/^\s*-\s/, "")}</li>`;
      return e.trim() ? `<p>${e}</p>` : "";
    })
    .join("")
    .replace(/(<li>.*?<\/li>)+/g, (m) => `<ul>${m}</ul>`);
}

export function createHelpDesk(o: HelpDeskOptions) {
  // Dil her çağrıda okunur: OS çerçevesinde köprü <html lang>'ı değiştirebilir
  const loc = (): SdkLocale => (o.locale ? asLocale(o.locale) : pageLocale());
  const tx = () => T[loc()];
  const base = o.endpoint.replace(/\/$/, "");

  async function call<R>(op: string, body?: unknown, method: "GET" | "POST" = "POST"): Promise<R> {
    const res = await fetch(`${base}/${op}`, {
      method,
      credentials: "same-origin",
      headers: { "x-bizmo-locale": loc(), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.message ?? tx().failed);
    return data as R;
  }

  const context = () =>
    mask({
      page: location.pathname,
      product: o.product,
      version: o.version ?? null,
      locale: navigator.language,
      viewport: `${innerWidth}x${innerHeight}`,
      userAgent: navigator.userAgent,
      theme: document.documentElement.dataset.theme ?? "system",
      ...(o.context?.() ?? {}),
    }) as Record<string, unknown>;

  const consoleBuf = o.captureConsole === false ? null : installConsoleBuffer();

  const diagnostics = () => ({
    source: "sdk" as const,
    pageUrl: location.origin + location.pathname,
    pagePath: location.pathname,
    pageTitle: document.title.slice(0, 300),
    userAgent: navigator.userAgent,
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    locale: navigator.language,
    ...(consoleBuf?.length ? { consoleLogs: consoleBuf.map((e) => ({ ...e, message: maskText(e.message) })) } : {}),
  });

  async function reportIssue(i: { title: string; description?: string; type?: "bug" | "question" | "feature" }) {
    return call<{ code: string }>("tickets", { type: i.type ?? "bug", title: i.title, description: maskText(i.description ?? ""), version: o.version, context: context(), diagnostics: diagnostics() });
  }

  function dialog(html: string, onMount: (root: HTMLElement, close: () => void) => void) {
    const scrim = document.createElement("div");
    scrim.className = "bz-scrim";
    const box = document.createElement("div");
    box.className = "bz-dialog";
    box.setAttribute("role", "dialog");
    box.setAttribute("aria-modal", "true");
    box.innerHTML = html;
    const opener = document.activeElement as HTMLElement | null;
    const close = () => {
      scrim.remove();
      box.remove();
      document.removeEventListener("keydown", onKey);
      opener?.focus?.();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    scrim.addEventListener("click", close);
    document.addEventListener("keydown", onKey);
    document.body.append(scrim, box);
    onMount(box, close);
    (box.querySelector("input, textarea, button") as HTMLElement | null)?.focus();
    return close;
  }

  function openReport() {
    const t = tx();
    dialog(
      `<div class="bz-dialog__header"><h2 class="bz-dialog__title" id="hd-sdk-t">${t.title}</h2></div>
       <form class="bz-dialog__body bz-stack" novalidate>
         <fieldset class="bz-fieldset"><legend class="bz-label">${t.type}</legend>
           <div class="bz-segmented" role="radiogroup">
             ${(["bug", "question", "feature"] as const).map((k, i) => `<label><input type="radio" name="type" value="${k}" ${i === 0 ? "checked" : ""}/> ${t[k]}</label>`).join("")}
           </div></fieldset>
         <div class="bz-form-row"><label class="bz-label" for="hd-sdk-s">${t.subject}</label><input class="bz-field" id="hd-sdk-s" name="title" maxlength="200" required /></div>
         <div class="bz-form-row"><label class="bz-label" for="hd-sdk-d">${t.detail}</label><textarea class="bz-field" id="hd-sdk-d" name="description" rows="5" placeholder="${t.detailHint}"></textarea></div>
         <div class="bz-error-text" role="alert" hidden></div>
       </form>
       <div class="bz-dialog__footer"><button type="button" class="bz-btn" data-cancel>${t.cancel}</button><button type="button" class="bz-btn bz-btn--primary" data-send>${t.send}</button></div>`,
      (root, close) => {
        root.setAttribute("aria-labelledby", "hd-sdk-t");
        const form = root.querySelector("form")!;
        const err = root.querySelector<HTMLElement>(".bz-error-text")!;
        root.querySelector("[data-cancel]")!.addEventListener("click", close);
        root.querySelector("[data-send]")!.addEventListener("click", async () => {
          const fd = new FormData(form);
          const title = String(fd.get("title") ?? "").trim();
          if (title.length < 4) {
            err.hidden = false;
            err.textContent = t.short;
            return;
          }
          try {
            const r = await reportIssue({ title, description: String(fd.get("description") ?? ""), type: fd.get("type") as "bug" });
            close();
            toast(fill(t.sent, r.code));
          } catch (e) {
            err.hidden = false;
            err.textContent = (e as Error).message || t.failed;
          }
        });
      },
    );
  }

  function toast(text: string) {
    let region = document.querySelector<HTMLElement>(".bz-toast-region");
    if (!region) {
      region = document.createElement("div");
      region.className = "bz-toast-region";
      region.setAttribute("role", "status");
      document.body.append(region);
    }
    const el = document.createElement("div");
    el.className = "bz-toast bz-toast--success";
    el.textContent = text;
    region.append(el);
    setTimeout(() => el.remove(), 6000);
  }

  return {
    reportIssue,
    openReport,
    /** Sağ alt köşede "Yardım" düğmesi; kapatma fonksiyonu döner */
    mountHelpButton(opts: { label?: string; target?: HTMLElement } = {}) {
      const t = tx();
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "bz-fab";
      btn.textContent = opts.label ?? t.help;
      btn.setAttribute("aria-label", t.title);
      btn.addEventListener("click", openReport);
      (opts.target ?? document.body).append(btn);
      return () => btn.remove();
    },
    /** Yeni sürümde bir kez "Yenilikler" (görülen sürüm tarayıcıda hatırlanır) */
    async showWhatsNew(opts: { force?: boolean } = {}) {
      const key = `hd-whats-new:${o.product}`;
      const latest = await call<{ version: string | null; notes?: { tr?: string; en?: string; de?: string } }>("whats-new", undefined, "GET").catch(() => null);
      if (!latest?.version) return false;
      let seen: string | null = null;
      try {
        seen = localStorage.getItem(key);
      } catch {
        /* özel pencere */
      }
      if (!opts.force && seen === latest.version) return false;
      const l = loc();
      const t = T[l];
      // Not o dilde yoksa İngilizce, o da yoksa Türkçe (I18N-02)
      const text = latest.notes?.[l] || latest.notes?.en || latest.notes?.tr || "";
      dialog(
        `<div class="bz-dialog__header"><h2 class="bz-dialog__title">${esc(fill(t.whatsNew, latest.version))}</h2></div>
         <div class="bz-dialog__body">${md(text.replace(/^#.*\n?/, ""))}</div>
         <div class="bz-dialog__footer"><button type="button" class="bz-btn bz-btn--primary" data-ok>${t.ok}</button></div>`,
        (root, close) => root.querySelector("[data-ok]")!.addEventListener("click", close),
      );
      try {
        localStorage.setItem(key, latest.version);
      } catch {
        /* özel pencere */
      }
      return true;
    },
    feedback: (f: { feature: string; score: number }) => call("events", { kind: "feedback.given", feature: f.feature, score: f.score, version: o.version }),
    track: (feature: string) => call("events", { kind: "feature.used", feature, version: o.version }).catch(() => undefined),
  };
}

export type HelpDesk = ReturnType<typeof createHelpDesk>;

// ───────────────────────── Tema yardım düğmesinin taşıyıcısı ─────────────────────────

/**
 * UniversalTheme `bizmoHelp` / `<HelpButton>` için taşıyıcı (HelpTransport). Çağrılar uygulamanın kendi BFF'ine gider
 * (`/api/helpdesk/*`, sunucuda `helpRelay`); tarayıcı token tutmaz, çerezle aynı kökene gider.
 *
 *   import { createHelpTransport } from "@bizmo/helpdesk-sdk";
 *   <HelpButton product="todo" transport={createHelpTransport({ endpoint: "/api/helpdesk", headers: csrfHeaders })} … />
 *
 * Ek yükleme gövdesi ham dosyadır (multipart değil): POST attachments?code=&name=.
 */
export function createHelpTransport(o: { endpoint: string; headers?: () => Record<string, string>; fetch?: typeof fetch; locale?: () => string }) {
  const loc = (): SdkLocale => (o.locale ? asLocale(o.locale()) : pageLocale());
  const base = o.endpoint.replace(/\/$/, "");
  const f = o.fetch ?? fetch;
  async function req<T>(method: "GET" | "POST", path: string, body?: BodyInit, contentType?: string): Promise<T> {
    const res = await f(`${base}${path}`, {
      method,
      credentials: "same-origin",
      // İsteğin dili BFF'e ve oradan HelpDesk'e gider (I18N-34): hata iletileri kullanıcının dilinde döner
      headers: { accept: "application/json", "x-bizmo-locale": loc(), ...(contentType ? { "content-type": contentType } : {}), ...(o.headers?.() ?? {}) },
      body,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      // Uygulamaların hata gövdesi farklı olabilir: { message } ya da { error: { message } }
      const inner = data.error as { message?: unknown } | undefined;
      const msg = typeof data.message === "string" ? data.message : typeof inner?.message === "string" ? inner.message : "";
      throw new Error(msg || REQUEST_FAILED[loc()]);
    }
    return data as T;
  }
  return {
    policy: () => req<{ maxUploadMb?: number }>("GET", "/policy"),
    create: (report: unknown) => req<{ code: string; url?: string }>("POST", "/tickets", JSON.stringify(report), "application/json"),
    upload: (code: string, file: File) => req<{ id: string }>("POST", `/attachments?code=${encodeURIComponent(code)}&name=${encodeURIComponent(file.name)}`, file, file.type || "application/octet-stream"),
    mine: () =>
      req<{ tickets: { code: string; title: string; status: string; tone?: "neutral" | "info" | "warning" | "success" | "danger"; updatedAt: string; url?: string }[] }>("GET", "/mine").then((r) => r.tickets),
  };
}
