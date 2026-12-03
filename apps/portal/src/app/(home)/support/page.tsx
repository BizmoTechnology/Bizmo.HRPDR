"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { motion } from "framer-motion";
import { AlertTriangle, ArrowLeft, CheckCircle2, ExternalLink, Loader2, RotateCcw, Send } from "lucide-react";
import { GlassCard } from "@ph/ui";
import {
  createSupportTicketSchema,
  SUPPORT_DESCRIPTION_MAX,
  SUPPORT_TICKET_TYPE_HINTS,
  SUPPORT_TICKET_TYPE_LABELS,
  SUPPORT_TICKET_TYPES,
  SUPPORT_TITLE_MAX,
  SUPPORT_URGENCIES,
  SUPPORT_URGENCY_LABELS,
  type SupportStatus,
  type SupportTicketCreated,
  type SupportTicketSummary,
  type SupportTicketType,
  type SupportUrgency,
} from "@ph/shared";
import { AppMark } from "@/components/AppMark";
import { errorMessage, getPersonnel, hasToken } from "@/lib/api";
import { createSupportTicket, getMySupportTickets, getSupportStatus, newIdempotencyKey } from "@/lib/helpdesk";
import { cn } from "@/lib/utils";

const TONE_CHIP: Record<SupportTicketSummary["statusTone"], string> = {
  success: "bz-chip--success",
  warning: "bz-chip--warning",
  danger: "bz-chip--danger",
  info: "bz-chip--info",
  neutral: "",
};

type FieldErrors = Partial<Record<"type" | "title" | "description" | "urgency", string>>;

/** Personel portalı: Bizmo.Atlas ile ilgili sorun ve soruları Bizmo Destek Merkezi’ne iletme */
export default function PortalSupportPage() {
  const router = useRouter();
  const [status, setStatus] = useState<SupportStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [tickets, setTickets] = useState<SupportTicketSummary[] | null>(null);
  const [stale, setStale] = useState(0);
  const [ticketsError, setTicketsError] = useState<string | null>(null);

  const [idempotencyKey, setIdempotencyKey] = useState(newIdempotencyKey);
  const [type, setType] = useState<SupportTicketType>("bug");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [urgency, setUrgency] = useState<SupportUrgency>("medium");
  const [withDiagnostics, setWithDiagnostics] = useState(true);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [created, setCreated] = useState<SupportTicketCreated | null>(null);

  const loadTickets = useCallback(async () => {
    setTicketsError(null);
    try {
      const r = await getMySupportTickets();
      setTickets(r.items);
      setStale(r.stale);
    } catch (err) {
      setTicketsError(errorMessage(err, "Talepler yüklenemedi"));
    }
  }, []);

  useEffect(() => {
    if (!getPersonnel() || !hasToken()) {
      router.replace("/login");
      return;
    }
    getSupportStatus()
      .then(setStatus)
      .catch((err) => setStatusError(errorMessage(err, "Destek bağlantısının durumu alınamadı")));
    void loadTickets();
  }, [router, loadTickets]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSendError(null);
    const input = {
      type,
      title,
      description,
      urgency,
      ...(withDiagnostics
        ? {
            diagnostics: {
              userAgent: navigator.userAgent.slice(0, 500),
              viewport: `${window.innerWidth}x${window.innerHeight}`,
              locale: navigator.language,
            },
          }
        : {}),
    };
    const parsed = createSupportTicketSchema.safeParse(input);
    if (!parsed.success) {
      const next: FieldErrors = {};
      for (const issue of parsed.error.issues) {
        const k = issue.path[0] as keyof FieldErrors;
        if (k && !next[k]) next[k] = issue.message;
      }
      setErrors(next);
      return;
    }
    setErrors({});
    setSending(true);
    try {
      setCreated(await createSupportTicket(input, idempotencyKey));
      void loadTickets();
    } catch (err) {
      setSendError(errorMessage(err, "Talep gönderilemedi. Yeniden deneyin."));
    } finally {
      setSending(false);
    }
  };

  const startNew = () => {
    setCreated(null);
    setTitle("");
    setDescription("");
    setType("bug");
    setUrgency("medium");
    setIdempotencyKey(newIdempotencyKey());
  };

  return (
    <main className="bz-aurora flex min-h-dvh w-full justify-center px-4 py-8 sm:py-12">
      <motion.div
        className="w-full max-w-[560px]"
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: [0.25, 0.46, 0.45, 0.94] }}
      >
        <div className="mb-5 flex items-center justify-between gap-2">
          <Link href="/home" className="bz-btn bz-btn--ghost bz-btn--sm text-fg2">
            <ArrowLeft />
            Panelim
          </Link>
          <div className="flex items-center gap-2">
            <AppMark size="sm" />
            <span className="font-display text-[15px] font-extrabold tracking-[-0.01em] text-foreground">
              Bizmo.Atlas
            </span>
          </div>
        </div>

        <GlassCard className="rounded-3xl p-5 shadow-2 sm:p-7">
          <h1 className="font-display text-[24px] font-extrabold leading-tight tracking-[-0.02em] text-foreground">
            Destek talebi
          </h1>
          <p className="mt-1 text-[14px] text-muted-foreground">
            Bir sorun mu yaşıyorsunuz ya da sorunuz mu var? Bizmo Destek Merkezi’ne iletin.
          </p>

          <div className="mt-5">
            {!status && !statusError ? (
              <div className="space-y-3" aria-busy="true">
                <div className="bz-skeleton h-16 w-full" />
                <div className="bz-skeleton h-32 w-full" />
              </div>
            ) : statusError || !status ? (
              <p className="text-[13px] text-muted-foreground">{statusError}</p>
            ) : !status.enabled ? (
              <div role="status" className="bz-alert bz-alert--warning">
                <AlertTriangle aria-hidden="true" />
                <div>
                  <p className="bz-alert__title">Destek talebi şu an oluşturulamıyor</p>
                  <p>Destek bağlantısı kurulmamış. Sorununuzu İK birimine iletin.</p>
                </div>
              </div>
            ) : created ? (
              <div className="space-y-4">
                <div role="status" className="bz-alert bz-alert--success">
                  <CheckCircle2 aria-hidden="true" />
                  <div>
                    <p className="bz-alert__title">Talebiniz alındı</p>
                    <p>
                      Talep numaranız{" "}
                      <strong className="font-mono text-[13px] tabular-nums" data-testid="support-ticket-code">
                        {created.code}
                      </strong>
                      . Durumunu aşağıdaki listeden izleyebilirsiniz.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {created.url && (
                    <a href={created.url} target="_blank" rel="noopener noreferrer" className="bz-btn bz-btn--soft">
                      <ExternalLink />
                      Destek Merkezi’nde aç
                    </a>
                  )}
                  <button type="button" className="bz-btn bz-btn--ghost" onClick={startNew}>
                    Yeni talep oluştur
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={submit} noValidate className="space-y-4">
                <fieldset className="bz-form-row">
                  <legend className="bz-label mb-1.5">
                    Talep türü <span className="bz-req">*</span>
                  </legend>
                  <div className="grid gap-2">
                    {SUPPORT_TICKET_TYPES.map((t) => (
                      <label key={t} className="bz-choice-card min-h-11 items-start">
                        <input type="radio" name="support-type" checked={type === t} onChange={() => setType(t)} />
                        <span className="min-w-0">
                          <span className="block text-[14px] font-semibold">{SUPPORT_TICKET_TYPE_LABELS[t]}</span>
                          <span className="block text-[12.5px] text-muted-foreground">{SUPPORT_TICKET_TYPE_HINTS[t]}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>

                <div className="bz-form-row">
                  <label className="bz-label" htmlFor="support-title">
                    Başlık <span className="bz-req">*</span>
                  </label>
                  <input
                    id="support-title"
                    className="bz-field"
                    value={title}
                    maxLength={SUPPORT_TITLE_MAX}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Ör. Değerlendirme açılmıyor"
                    aria-invalid={!!errors.title}
                  />
                  {errors.title && <span className="bz-error-text">{errors.title}</span>}
                </div>

                <div className="bz-form-row">
                  <label className="bz-label" htmlFor="support-desc">
                    Açıklama <span className="bz-req">*</span>
                  </label>
                  <textarea
                    id="support-desc"
                    className="bz-field min-h-[130px] py-2"
                    value={description}
                    maxLength={SUPPORT_DESCRIPTION_MAX}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Ne yapıyordunuz, ne oldu? Ekranda bir hata iletisi varsa yazın."
                    aria-invalid={!!errors.description}
                  />
                  {errors.description && <span className="bz-error-text">{errors.description}</span>}
                </div>

                <div className="bz-form-row">
                  <label className="bz-label" htmlFor="support-urgency">
                    Aciliyet
                  </label>
                  <select
                    id="support-urgency"
                    className="bz-field"
                    value={urgency}
                    onChange={(e) => setUrgency(e.target.value as SupportUrgency)}
                  >
                    {SUPPORT_URGENCIES.map((u) => (
                      <option key={u} value={u}>
                        {SUPPORT_URGENCY_LABELS[u]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="bz-form-row">
                  <label className="bz-check text-[13px]">
                    <input type="checkbox" checked={withDiagnostics} onChange={(e) => setWithDiagnostics(e.target.checked)} />
                    Teknik bilgileri ekle
                  </label>
                  <span className="bz-hint">Tarayıcı, ekran boyutu ve dil. Yalnız destek ekibi görür.</span>
                </div>

                {sendError && (
                  <div role="alert" className="bz-alert bz-alert--danger">
                    <AlertTriangle aria-hidden="true" />
                    <div>
                      <p className="bz-alert__title">Talep gönderilemedi</p>
                      <p>{sendError}</p>
                    </div>
                  </div>
                )}

                <button type="submit" className="bz-btn bz-btn--primary bz-btn--block min-h-11" disabled={sending}>
                  {sending ? <Loader2 className="animate-spin" /> : <Send />}
                  {sending ? "Gönderiliyor" : "Talebi gönder"}
                </button>
              </form>
            )}
          </div>
        </GlassCard>

        <GlassCard className="mt-4 rounded-3xl p-5 shadow-2 sm:p-7">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-[16px] font-bold text-foreground">Taleplerim</h2>
            <button
              type="button"
              className="bz-icon-btn"
              onClick={() => void loadTickets()}
              aria-label="Durumları yenile"
              title="Durumları yenile"
            >
              <RotateCcw />
            </button>
          </div>
          {ticketsError ? (
            <p className="text-[13px] text-muted-foreground">{ticketsError}</p>
          ) : tickets === null ? (
            <div className="bz-skeleton h-12 w-full" aria-busy="true" />
          ) : tickets.length === 0 ? (
            <p className="text-[13px] text-muted-foreground">Henüz talebiniz yok.</p>
          ) : (
            <ul className="bz-list">
              {tickets.map((t) => (
                <li key={t.code} className="bz-list-item">
                  <div className="bz-list-item__main min-w-0">
                    <p className="bz-list-item__title line-clamp-2 whitespace-normal break-words">{t.title}</p>
                    <p className="bz-list-item__sub whitespace-normal tabular-nums">
                      <span className="font-mono">{t.code}</span> · {SUPPORT_TICKET_TYPE_LABELS[t.type] ?? t.type} ·{" "}
                      {new Date(t.createdAt).toLocaleDateString("tr-TR", { day: "2-digit", month: "short" })}
                    </p>
                  </div>
                  <span className="bz-list-item__end">
                    <span className={cn("bz-chip", TONE_CHIP[t.statusTone])}>{t.statusLabel}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
          {stale > 0 && <p className="bz-hint mt-3">Destek Merkezi’ne ulaşılamadı; son bilinen durumlar gösteriliyor.</p>}
        </GlassCard>
      </motion.div>
    </main>
  );
}
