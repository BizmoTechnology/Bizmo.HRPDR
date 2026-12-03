import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  CreateSupportTicketInput,
  SupportStatus,
  SupportTicketCreated,
  SupportTicketSummary,
} from "@ph/shared";
import { api } from "@/lib/api";

/* Sunucu: server/src/modules/helpdesk (Bizmo.HelpDesk'e talep; anahtar yalnız sunucuda) */

const keys = {
  status: ["helpdesk", "status"] as const,
  tickets: ["helpdesk", "tickets"] as const,
};

export function useSupportStatus() {
  return useQuery({
    queryKey: keys.status,
    queryFn: () => api.get<{ data: SupportStatus }>("/api/helpdesk/status").then((r) => r.data.data),
    staleTime: 5 * 60_000,
  });
}

export function useMySupportTickets() {
  return useQuery({
    queryKey: keys.tickets,
    queryFn: () =>
      api
        .get<{ data: SupportTicketSummary[]; meta: { enabled: boolean; stale: number } }>("/api/helpdesk/tickets")
        .then((r) => r.data),
  });
}

/** `idempotencyKey`: form başına bir anahtar; zaman aşımından sonra yeniden gönderim çift talep açmaz */
export function useCreateSupportTicket() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ input, idempotencyKey }: { input: CreateSupportTicketInput; idempotencyKey: string }) =>
      api
        .post<{ data: SupportTicketCreated }>("/api/helpdesk/tickets", input, {
          headers: { "Idempotency-Key": idempotencyKey },
          // Sunucu HelpDesk'i bir kez yeniden dener (en çok ~13 sn)
          timeout: 25_000,
        })
        .then((r) => r.data.data),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.tickets }),
  });
}
