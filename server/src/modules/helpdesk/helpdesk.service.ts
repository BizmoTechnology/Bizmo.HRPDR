import type { createSupportTicketSchema, SupportDiagnostics } from "@ph/shared";
import type { z } from "zod";
import { BIZMO_ID_PROVIDER } from "../bizmo-id/config.js";
import { STATUS_LABELS, STATUS_VIEW, type Diagnostics, type Requester, type TicketInput } from "../../vendor/helpdesk-sdk/src/server.js";

/**
 * Bizmo.HelpDesk talebi kurma: kimlik oturumdan gelir, tarayıcının gönderdiği kişi bilgisine güvenilmez.
 * Bu dosyadaki işlevler saftır (veritabanı ve ağ yok); rotalar ve testler aynı kuralları kullanır.
 */

export type RequesterKind = "USER" | "PERSONNEL";

/** Oturumdaki kişinin talep için gereken bilgileri (rota veritabanından doldurur) */
export interface HelpdeskIdentity {
  kind: RequesterKind;
  id: string;
  organizationId: string;
  organizationSlug: string;
  name: string;
  email: string | null;
  externalId: string | null;
  externalProvider: string | null;
  /** Yönetici rolü (yalnız USER) */
  role?: string | null;
}

/** Hesap Bizmo.ID'ye bağlıysa HelpDesk'teki kimliği OIDC `sub`'dır; talep kişinin Destek Merkezi'nde de görünür */
export function isBizmoIdLinked(identity: Pick<HelpdeskIdentity, "externalId" | "externalProvider">): boolean {
  return identity.externalProvider === BIZMO_ID_PROVIDER && !!identity.externalId;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * HelpDesk talep sahibi. Bizmo.ID'ye bağlı hesapta `sub` = Bizmo.ID kimliği; değilse Atlas'a özgü yerel kimlik
 * (`atlas:user:<id>` / `atlas:personnel:<id>`). HelpDesk ingest `requester.sub` olarak herhangi bir dizeyi
 * kabul eder (1–200 karakter); yerel kimlikli talep sahibi Destek Merkezi'ne giremez, durumu Atlas'tan izler.
 */
export function requesterFor(identity: HelpdeskIdentity): Requester {
  const sub = isBizmoIdLinked(identity)
    ? identity.externalId!
    : `atlas:${identity.kind === "USER" ? "user" : "personnel"}:${identity.id}`;
  const name = identity.name.trim().slice(0, 120);
  const email = identity.email?.trim();
  return {
    sub: sub.slice(0, 200),
    ...(name ? { name } : {}),
    ...(email && EMAIL.test(email) ? { email } : {}),
  };
}

/** Kimlik benzeri yol parçaları (cuid, uuid, sayı) `:id` olur: talepte kişi/kayıt kimliği kalmasın */
const ID_SEGMENT = /^(c[a-z0-9]{20,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{3,}|[A-Za-z0-9_-]{32,})$/i;

/** Yalnız uygulama içi yol: sorgu dizesi ve parça (sıfırlama bağlantısı, belirteç) atılır, kimlikler gizlenir */
export function sanitizePagePath(value: string | undefined): string | undefined {
  if (!value) return undefined;
  let p = value.trim();
  try {
    // Tam adres geldiyse yalnız yol kalır
    if (/^[a-z][a-z0-9+.-]*:/i.test(p)) p = new URL(p).pathname;
  } catch {
    return undefined;
  }
  p = p.split(/[?#]/)[0] ?? "";
  if (!p.startsWith("/") || p.startsWith("//")) return undefined;
  const out = p
    .split("/")
    .map((seg) => (ID_SEGMENT.test(seg) ? ":id" : seg.replace(/[^\p{L}\p{N}._~:-]/gu, "")))
    .join("/")
    .slice(0, 200);
  return out || "/";
}

/** Tanılama: yalnız bilinen ve biçimi doğru alanlar geçer */
export function sanitizeDiagnostics(d: SupportDiagnostics | undefined, app: "admin" | "portal"): Diagnostics {
  const out: Diagnostics = { source: "sdk" };
  const pagePath = sanitizePagePath(d?.pagePath);
  if (pagePath) out.pagePath = pagePath;
  const ua = d?.userAgent?.replace(/[\r\n\t]+/g, " ").trim();
  if (ua) out.userAgent = ua.slice(0, 300);
  if (d?.viewport && /^\d{2,5}x\d{2,5}$/.test(d.viewport)) out.viewport = d.viewport;
  if (d?.locale && /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(d.locale)) out.locale = d.locale;
  out.pageTitle = app === "admin" ? "Bizmo.Atlas yönetim paneli" : "Bizmo.Atlas personel portalı";
  return out;
}

export interface TicketMeta {
  version: string;
  environment: string;
  app: "admin" | "portal";
  /** HelpDesk `externalRef`: Atlas tarafındaki kayıt; tekrar denemede aynı talep döner (idempotent) */
  externalRef: string;
}

export type SupportTicketForm = z.output<typeof createSupportTicketSchema>;

/** Doğrulanmış form (createSupportTicketSchema) + oturum kimliği → HelpDesk ingest talebi */
export function buildTicketInput(input: SupportTicketForm, identity: HelpdeskIdentity, meta: TicketMeta): TicketInput {
  return {
    type: input.type,
    title: input.title,
    description: input.description,
    urgency: input.urgency,
    channel: "sdk",
    category: meta.app === "admin" ? "yonetim-paneli" : "personel-portali",
    requester: requesterFor(identity),
    version: meta.version,
    environment: meta.environment,
    // Bağlam: kişisel veri yok (ad/e-posta talep sahibinde); HelpDesk ayrıca maskeler
    context: {
      app: meta.app === "admin" ? "atlas-admin" : "atlas-portal",
      organization: identity.organizationSlug,
      requesterKind: identity.kind === "USER" ? "user" : "personnel",
      identity: isBizmoIdLinked(identity) ? "bizmo-id" : "local",
      ...(identity.kind === "USER" && identity.role ? { role: identity.role } : {}),
    },
    diagnostics: sanitizeDiagnostics(input.diagnostics, meta.app),
    externalRef: meta.externalRef,
  };
}

export type StatusTone = "neutral" | "info" | "warning" | "success" | "danger";

/** HelpDesk durumu → Türkçe ad ve ton (SDK tablosundan) */
export function statusView(status: string): { label: string; tone: StatusTone } {
  const label = STATUS_LABELS[status]?.tr ?? STATUS_VIEW[status]?.label ?? status;
  return { label, tone: STATUS_VIEW[status]?.tone ?? "neutral" };
}

/** Kapanmış talepler HelpDesk'ten yeniden sorulmaz */
export const FINAL_STATUSES = new Set(["closed", "merged", "rejected"]);

/** Destek Merkezi bağlantısı: yalnız Bizmo.ID'ye bağlı kişi açabilir (yerel kimlikle Destek Merkezi'ne giriş yok) */
export function ticketUrl(publicUrl: string | null, code: string, linked: boolean): string | null {
  return linked && publicUrl ? `${publicUrl}/tickets/${encodeURIComponent(code)}` : null;
}
