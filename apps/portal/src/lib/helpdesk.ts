import type { CreateSupportTicketInput, SupportStatus, SupportTicketCreated, SupportTicketSummary } from "@ph/shared";
import { api } from "./api";

/* Sunucu: server/src/modules/helpdesk (/api/portal/helpdesk; talep sahibi oturumdaki personel) */

export async function getSupportStatus(): Promise<SupportStatus> {
  const { data } = await api.get<{ data: SupportStatus }>("/api/portal/helpdesk/status");
  return data.data;
}

export async function getMySupportTickets(): Promise<{ items: SupportTicketSummary[]; stale: number }> {
  const { data } = await api.get<{ data: SupportTicketSummary[]; meta: { stale: number } }>("/api/portal/helpdesk/tickets");
  return { items: data.data, stale: data.meta.stale };
}

/** `idempotencyKey`: form başına bir anahtar; yeniden gönderim çift talep açmaz */
export async function createSupportTicket(input: CreateSupportTicketInput, idempotencyKey: string): Promise<SupportTicketCreated> {
  const { data } = await api.post<{ data: SupportTicketCreated }>("/api/portal/helpdesk/tickets", input, {
    headers: { "Idempotency-Key": idempotencyKey },
    timeout: 25_000,
  });
  return data.data;
}

export function newIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}
