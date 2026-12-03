import { z } from "zod";

/**
 * Bizmo.HelpDesk destek talebi (yönetim paneli ve personel portalı ortak).
 * Sunucu bu şemayla doğrular; arayüz aynı etiket ve sınırları kullanır.
 * Değerler HelpDesk ingest sözleşmesindeki karşılıklarıdır (`/ingest/v1/tickets`).
 */

export const SUPPORT_TICKET_TYPES = ["bug", "feature", "question"] as const;
export type SupportTicketType = (typeof SUPPORT_TICKET_TYPES)[number];

export const SUPPORT_TICKET_TYPE_LABELS: Record<SupportTicketType, string> = {
  bug: "Hata",
  feature: "Öneri",
  question: "Soru",
};

export const SUPPORT_TICKET_TYPE_HINTS: Record<SupportTicketType, string> = {
  bug: "Bir şey beklendiği gibi çalışmıyor",
  feature: "Yeni bir özellik ya da iyileştirme",
  question: "Kullanımla ilgili bir sorum var",
};

export const SUPPORT_URGENCIES = ["low", "medium", "high", "critical"] as const;
export type SupportUrgency = (typeof SUPPORT_URGENCIES)[number];

export const SUPPORT_URGENCY_LABELS: Record<SupportUrgency, string> = {
  low: "Düşük",
  medium: "Orta",
  high: "Yüksek",
  critical: "Kritik",
};

export const SUPPORT_TITLE_MIN = 4;
export const SUPPORT_TITLE_MAX = 200;
export const SUPPORT_DESCRIPTION_MIN = 10;
export const SUPPORT_DESCRIPTION_MAX = 10_000;

/** Kişinin isteğe bağlı eklediği teknik bilgiler; sunucu ayrıca temizler (sorgu dizesi, kimlikler) */
export const supportDiagnosticsSchema = z
  .object({
    pagePath: z.string().max(500).optional(),
    userAgent: z.string().max(500).optional(),
    viewport: z.string().max(20).optional(),
    locale: z.string().max(20).optional(),
  })
  .strict();

export const createSupportTicketSchema = z
  .object({
    type: z.enum(SUPPORT_TICKET_TYPES, { errorMap: () => ({ message: "Talep türünü seçin" }) }),
    title: z
      .string()
      .trim()
      .min(SUPPORT_TITLE_MIN, `Başlık en az ${SUPPORT_TITLE_MIN} karakter olmalı`)
      .max(SUPPORT_TITLE_MAX, `Başlık en çok ${SUPPORT_TITLE_MAX} karakter olabilir`),
    description: z
      .string()
      .trim()
      .min(SUPPORT_DESCRIPTION_MIN, `Açıklama en az ${SUPPORT_DESCRIPTION_MIN} karakter olmalı`)
      .max(SUPPORT_DESCRIPTION_MAX, `Açıklama en çok ${SUPPORT_DESCRIPTION_MAX.toLocaleString("tr-TR")} karakter olabilir`),
    urgency: z.enum(SUPPORT_URGENCIES, { errorMap: () => ({ message: "Aciliyeti seçin" }) }).default("medium"),
    diagnostics: supportDiagnosticsSchema.optional(),
  })
  .strict();

export type CreateSupportTicketInput = z.input<typeof createSupportTicketSchema>;
export type SupportDiagnostics = z.infer<typeof supportDiagnosticsSchema>;

/** Taleplerim satırı (sunucu yanıtı) */
export interface SupportTicketSummary {
  code: string;
  title: string;
  type: SupportTicketType;
  urgency: SupportUrgency | null;
  /** HelpDesk durumu (new, in_progress, resolved…) */
  status: string;
  statusLabel: string;
  statusTone: "neutral" | "info" | "warning" | "success" | "danger";
  createdAt: string;
  /** Destek Merkezi'nde açma bağlantısı; yalnız Bizmo.ID'ye bağlı hesaplarda */
  url: string | null;
}

/** GET /helpdesk/status */
export interface SupportStatus {
  enabled: boolean;
  /** Hesap Bizmo.ID'ye bağlı: talep HelpDesk'te kişinin kendi kimliğiyle görünür ve izlenebilir */
  linked: boolean;
}

/** POST /helpdesk/tickets */
export interface SupportTicketCreated {
  code: string;
  status: string;
  statusLabel: string;
  url: string | null;
}
