"use client";

import { useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Inbox,
  LifeBuoy,
  Loader2,
  RotateCw,
  Send,
} from "lucide-react";
import {
  createSupportTicketSchema,
  SUPPORT_DESCRIPTION_MAX,
  SUPPORT_TICKET_TYPE_HINTS,
  SUPPORT_TICKET_TYPE_LABELS,
  SUPPORT_TICKET_TYPES,
  SUPPORT_TITLE_MAX,
  SUPPORT_URGENCIES,
  SUPPORT_URGENCY_LABELS,
  type SupportTicketCreated,
  type SupportTicketSummary,
  type SupportTicketType,
  type SupportUrgency,
} from "@ph/shared";
import { apiErrorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import { usePermissions } from "@/lib/roles";
import { useCreateSupportTicket, useMySupportTickets, useSupportStatus } from "@/hooks/use-helpdesk";

const TONE_CHIP: Record<SupportTicketSummary["statusTone"], string> = {
  success: "bz-chip--success",
  warning: "bz-chip--warning",
  danger: "bz-chip--danger",
  info: "bz-chip--info",
  neutral: "",
};

function newKey() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** Üst bardaki destek düğmesi `?from=<sayfa>` ile gelir: talep hangi ekranda yaşandığını taşır */
function useFromPath() {
  const [from, setFrom] = useState<string | undefined>();
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("from");
    if (v && v.startsWith("/") && !v.startsWith("//") && !v.startsWith("/support")) setFrom(v);
  }, []);
  return from;
}

type FieldErrors = Partial<Record<"type" | "title" | "description" | "urgency", string>>;

function SupportForm({ linked, onCreated }: { linked: boolean; onCreated: (t: SupportTicketCreated) => void }) {
  const from = useFromPath();
  const create = useCreateSupportTicket();
  const [idempotencyKey] = useState(newKey);
  const [type, setType] = useState<SupportTicketType>("bug");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [urgency, setUrgency] = useState<SupportUrgency>("medium");
  const [withDiagnostics, setWithDiagnostics] = useState(true);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setServerError(null);
    const input = {
      type,
      title,
      description,
      urgency,
      ...(withDiagnostics
        ? {
            diagnostics: {
              ...(from ? { pagePath: from } : {}),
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
    create.mutate(
      { input, idempotencyKey },
      {
        onSuccess: onCreated,
        onError: (err) => setServerError(apiErrorMessage(err, "Talep gönderilemedi. Yeniden deneyin.")),
      },
    );
  };

  return (
    <form onSubmit={submit} noValidate className="space-y-4">
      <fieldset className="bz-form-row">
        <legend className="bz-label mb-1.5">
          Talep türü <span className="bz-req">*</span>
        </legend>
        <div className="grid gap-2">
          {SUPPORT_TICKET_TYPES.map((t) => (
            <label key={t} className="bz-choice-card">
              <input type="radio" name="support-type" checked={type === t} onChange={() => setType(t)} />
              <span className="min-w-0 text-[13px]">
                <span className="font-semibold">{SUPPORT_TICKET_TYPE_LABELS[t]}</span>
                <span className="text-muted-foreground"> · {SUPPORT_TICKET_TYPE_HINTS[t]}</span>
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
          placeholder="Ör. Rapor PDF’i indirilemiyor"
          aria-invalid={!!errors.title}
          aria-describedby={errors.title ? "support-title-err" : undefined}
        />
        {errors.title && (
          <span id="support-title-err" className="bz-error-text">
            {errors.title}
          </span>
        )}
      </div>

      <div className="bz-form-row">
        <label className="bz-label" htmlFor="support-desc">
          Açıklama <span className="bz-req">*</span>
        </label>
        <textarea
          id="support-desc"
          className="bz-field min-h-[140px] py-2"
          value={description}
          maxLength={SUPPORT_DESCRIPTION_MAX}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="Ne yapıyordunuz, ne bekliyordunuz, ne oldu? Hata iletisi varsa olduğu gibi yazın."
          aria-invalid={!!errors.description}
          aria-describedby={errors.description ? "support-desc-err" : "support-desc-hint"}
        />
        {errors.description ? (
          <span id="support-desc-err" className="bz-error-text">
            {errors.description}
          </span>
        ) : (
          <span id="support-desc-hint" className="bz-hint">
            Personelin adını, T.C. kimlik numarasını ya da değerlendirme sonuçlarını yazmayın.
          </span>
        )}
      </div>

      <div className="bz-form-row max-w-xs">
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
        <span className="bz-hint">
          {from ? "Geldiğiniz sayfa (kayıt kimlikleri gizlenir), " : ""}tarayıcı, ekran boyutu ve dil. Yalnız destek
          ekibi görür; sorunu daha hızlı bulmaya yarar.
        </span>
      </div>

      {serverError && (
        <div role="alert" className="bz-alert bz-alert--danger">
          <AlertTriangle aria-hidden="true" />
          <div>
            <p className="bz-alert__title">Talep gönderilemedi</p>
            <p>{serverError}</p>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <p className="text-[12.5px] text-muted-foreground">
          {linked
            ? "Talebiniz Bizmo Destek Merkezi’ne Bizmo.ID hesabınızla iletilir; oradan da izleyebilirsiniz."
            : "Talebiniz Bizmo Destek Merkezi’ne iletilir; durumunu Taleplerim listesinden izleyebilirsiniz."}
        </p>
        <button type="submit" className="bz-btn bz-btn--primary" disabled={create.isPending}>
          {create.isPending ? <Loader2 className="animate-spin" /> : <Send />}
          {create.isPending ? "Gönderiliyor" : "Talebi gönder"}
        </button>
      </div>
    </form>
  );
}

function CreatedNotice({ ticket, onNew }: { ticket: SupportTicketCreated; onNew: () => void }) {
  return (
    <div className="space-y-4">
      <div role="status" className="bz-alert bz-alert--success">
        <CheckCircle2 aria-hidden="true" />
        <div>
          <p className="bz-alert__title">Talebiniz alındı</p>
          <p>
            Talep numaranız{" "}
            <strong className="font-mono text-[13px] tabular-nums" data-testid="support-ticket-code">
              {ticket.code}
            </strong>
            . Destek ekibi inceleyip size dönecek; durumunu Taleplerim listesinden izleyebilirsiniz.
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {ticket.url && (
          <a href={ticket.url} target="_blank" rel="noopener noreferrer" className="bz-btn bz-btn--soft">
            <ExternalLink />
            Destek Merkezi’nde aç
          </a>
        )}
        <button type="button" className="bz-btn bz-btn--ghost" onClick={onNew}>
          Yeni talep oluştur
        </button>
      </div>
    </div>
  );
}

function MyTickets() {
  const { data, isLoading, isError, refetch, isFetching } = useMySupportTickets();
  const items = data?.data ?? [];

  return (
    <section className="bz-card p-5" aria-labelledby="my-tickets">
      <div className="mb-4 flex items-center gap-3">
        <span className="bz-icon-box" aria-hidden="true">
          <Inbox />
        </span>
        <h2 id="my-tickets" className="min-w-0 flex-1 text-[15px] font-bold text-foreground">
          Taleplerim
        </h2>
        <button
          type="button"
          className="bz-icon-btn bz-icon-btn--sm"
          onClick={() => refetch()}
          disabled={isFetching}
          aria-label="Durumları yenile"
          title="Durumları yenile"
        >
          <RotateCw className={cn(isFetching && "animate-spin")} />
        </button>
      </div>

      {isLoading ? (
        <div className="space-y-3" aria-busy="true">
          <div className="bz-skeleton h-10 w-full" />
          <div className="bz-skeleton h-10 w-full" />
        </div>
      ) : isError ? (
        <p className="text-[13px] text-muted-foreground">Talepler yüklenemedi. Yenilemeyi deneyin.</p>
      ) : items.length === 0 ? (
        <div className="bz-empty py-6">
          <p className="bz-empty__title">Henüz talebiniz yok</p>
          <p className="bz-empty__text">Oluşturduğunuz talepler ve durumları burada görünür.</p>
        </div>
      ) : (
        <>
          <ul className="bz-list">
            {items.map((t) => (
              <li key={t.code} className="bz-list-item">
                <div className="bz-list-item__main min-w-0">
                  <p className="bz-list-item__title line-clamp-2 whitespace-normal break-words">
                    {t.url ? (
                      <a href={t.url} target="_blank" rel="noopener noreferrer" className="bz-link">
                        {t.title}
                      </a>
                    ) : (
                      t.title
                    )}
                  </p>
                  <p className="bz-list-item__sub whitespace-normal tabular-nums">
                    <span className="font-mono">{t.code}</span> · {SUPPORT_TICKET_TYPE_LABELS[t.type] ?? t.type} ·{" "}
                    {new Date(t.createdAt).toLocaleDateString("tr-TR", { day: "2-digit", month: "short", year: "numeric" })}
                  </p>
                </div>
                <span className="bz-list-item__end">
                  <span className={cn("bz-chip", TONE_CHIP[t.statusTone])}>{t.statusLabel}</span>
                </span>
              </li>
            ))}
          </ul>
          {(data?.meta.stale ?? 0) > 0 && (
            <p className="bz-hint mt-3">Destek Merkezi’ne ulaşılamadı; son bilinen durumlar gösteriliyor.</p>
          )}
        </>
      )}
    </section>
  );
}

export default function SupportPage() {
  const { data: status, isLoading, isError } = useSupportStatus();
  const { canConfigureAi: isSystemAdmin } = usePermissions();
  const [created, setCreated] = useState<SupportTicketCreated | null>(null);
  const [formKey, setFormKey] = useState(0);

  return (
    <div className="w-full">
      <motion.div
        className="bz-page-header"
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
      >
        <div className="bz-page-header__text">
          <h1 className="bz-page-header__title">Destek</h1>
          <p className="bz-page-header__sub">
            Hata, öneri ve sorularınızı Bizmo Destek Merkezi’ne iletin; durumunu buradan izleyin.
          </p>
        </div>
      </motion.div>

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="bz-card p-5" aria-labelledby="new-ticket">
          <div className="mb-5 flex items-center gap-3">
            <span className="bz-icon-box" aria-hidden="true">
              <LifeBuoy />
            </span>
            <h2 id="new-ticket" className="text-[15px] font-bold text-foreground">
              Destek talebi oluştur
            </h2>
          </div>

          {isLoading ? (
            <div className="space-y-3" aria-busy="true">
              <div className="bz-skeleton h-16 w-full" />
              <div className="bz-skeleton h-9 w-full" />
              <div className="bz-skeleton h-32 w-full" />
            </div>
          ) : isError || !status ? (
            <p className="text-[13px] text-muted-foreground">Destek bağlantısının durumu alınamadı. Sayfayı yenileyin.</p>
          ) : !status.enabled ? (
            <div role="status" className="bz-alert bz-alert--warning">
              <AlertTriangle aria-hidden="true" />
              <div>
                <p className="bz-alert__title">Destek Merkezi bağlantısı kurulmamış</p>
                {isSystemAdmin ? (
                  <p>
                    Uygulama içinden talep oluşturmak için sunucu ortamında{" "}
                    <code className="font-mono text-[12px]">HELPDESK_URL</code> ve{" "}
                    <code className="font-mono text-[12px]">HELPDESK_KEY</code> (Destek Merkezi › Ürünler › Bizmo.Atlas ›
                    Entegrasyon’dan alınan ingest anahtarı) tanımlanmalı.
                  </p>
                ) : (
                  <p>Uygulama içinden talep oluşturma şu an kapalı. Sistem yöneticinize bildirin.</p>
                )}
              </div>
            </div>
          ) : created ? (
            <CreatedNotice
              ticket={created}
              onNew={() => {
                setCreated(null);
                setFormKey((k) => k + 1);
              }}
            />
          ) : (
            <SupportForm key={formKey} linked={status.linked} onCreated={setCreated} />
          )}
        </section>

        <MyTickets />
      </div>
    </div>
  );
}
