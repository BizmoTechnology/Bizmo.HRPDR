import { randomUUID } from "node:crypto";
import type { FastifyBaseLogger, FastifyPluginAsync, FastifyRequest } from "fastify";
import {
  createSupportTicketSchema,
  type SupportStatus,
  type SupportTicketCreated,
  type SupportTicketSummary,
  type SupportTicketType,
  type SupportUrgency,
} from "@ph/shared";
import { HttpError } from "../../lib/http-error.js";
import { createHelpDeskClient, HelpDeskError, type HelpDeskClient } from "../../vendor/helpdesk-sdk/src/server.js";
import { helpdeskConfig, type HelpdeskConfig } from "./config.js";
import {
  buildTicketInput,
  FINAL_STATUSES,
  isBizmoIdLinked,
  statusView,
  ticketUrl,
  type HelpdeskIdentity,
  type RequesterKind,
} from "./helpdesk.service.js";
import { prismaHelpdeskStore, prismaIdentityLoader, type HelpdeskStore, type IdentityLoader } from "./helpdesk.store.js";

/**
 * Bizmo.HelpDesk destek talepleri. Kayıt yerleri:
 *   /api/helpdesk         yönetim paneli (authenticate, her rol)
 *   /api/portal/helpdesk  personel portalı (authenticatePortal)
 *
 *   GET  /status   { enabled, linked }: bağlantı açık mı, hesap Bizmo.ID'ye bağlı mı
 *   POST /tickets  Talep oluşturur (202 → 201 { code, status, statusLabel, url }); kişi başına saatte 10
 *   GET  /tickets  Taleplerim: son 20 talep; açık olanların durumu HelpDesk'ten yenilenir
 *
 * Ingest anahtarı yalnız sunucudadır. Talep sahibi oturumdaki kişidir (Bizmo.ID `sub` ya da yerel kimlik);
 * tarayıcı yalnız tür, başlık, açıklama, aciliyet ve isteğe bağlı teknik bilgileri gönderir.
 */

export interface HelpdeskRouteOptions {
  audience: "admin" | "portal";
  /** Testler için: verilmezse ortamdan ve Prisma'dan kurulur */
  config?: HelpdeskConfig;
  fetch?: typeof fetch;
  store?: HelpdeskStore;
  loadIdentity?: IdentityLoader;
}

const LIST_LIMIT = 20;
/** Liste açılışında HelpDesk'e sorulan en çok talep (ürün başına dakikada 600 istek sınırı var) */
const REFRESH_LIMIT = 10;
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,64}$/;

/** HelpDesk hatası → kullanıcıya gösterilecek Türkçe hata (anahtar, iç adres ve HelpDesk ayrıntısı sızmaz) */
function toHttpError(err: unknown, log: FastifyBaseLogger): HttpError {
  if (err instanceof HelpDeskError) {
    log.warn({ status: err.status, code: err.code, requestId: err.requestId }, "HelpDesk isteği reddedildi");
    if (err.status === 429) {
      return new HttpError("Destek Merkezi şu an yoğun. Bir dakika sonra yeniden deneyin.", 429, "HELPDESK_BUSY");
    }
    if (err.status === 400 || err.status === 409 || err.status === 422) {
      return new HttpError(
        `Destek Merkezi talebi kabul etmedi: ${err.message}`.slice(0, 300),
        400,
        "HELPDESK_REJECTED",
      );
    }
    if (err.status === 401 || err.status === 403) {
      return new HttpError(
        "Destek Merkezi bağlantısı reddedildi. Sistem yöneticinize bildirin.",
        502,
        "HELPDESK_AUTH",
      );
    }
  } else {
    log.warn({ err: (err as Error)?.name }, "HelpDesk'e ulaşılamadı");
  }
  return new HttpError(
    "Destek Merkezi'ne şu an ulaşılamıyor. Birkaç dakika sonra yeniden deneyin.",
    502,
    "HELPDESK_UNAVAILABLE",
  );
}

const helpdeskRoutes: FastifyPluginAsync<HelpdeskRouteOptions> = async (fastify, opts) => {
  const app = opts.audience;
  const kind: RequesterKind = app === "admin" ? "USER" : "PERSONNEL";
  const config = opts.config ?? helpdeskConfig();
  const store = opts.store ?? prismaHelpdeskStore;
  const loadIdentity = opts.loadIdentity ?? prismaIdentityLoader;

  // Yazma: kısa zaman aşımı + bir yeniden deneme (aynı Idempotency-Key ile; çift talep olmaz).
  // Okuma (liste): yeniden deneme yok, liste beklemesin.
  const writer: HelpDeskClient | null = config.enabled
    ? createHelpDeskClient({ baseUrl: config.baseUrl!, apiKey: config.apiKey!, timeoutMs: 6_000, retries: 1, fetch: opts.fetch })
    : null;
  const reader: HelpDeskClient | null = config.enabled
    ? createHelpDeskClient({ baseUrl: config.baseUrl!, apiKey: config.apiKey!, timeoutMs: 4_000, retries: 0, fetch: opts.fetch })
    : null;

  if (!config.enabled && app === "admin") {
    fastify.log.info({ problems: config.problems }, "Bizmo.HelpDesk bağlı değil: destek talepleri kapalı");
  }

  fastify.addHook("onRequest", app === "admin" ? fastify.authenticate : fastify.authenticatePortal);

  async function identityOf(request: FastifyRequest): Promise<HelpdeskIdentity> {
    const identity = await loadIdentity(kind, request.user.sub, request.user.orgId!);
    if (!identity) throw new HttpError("Kimlik doğrulaması başarısız", 401, "UNAUTHORIZED");
    return identity;
  }

  fastify.get("/status", async (request) => {
    const identity = await identityOf(request);
    const data: SupportStatus = { enabled: config.enabled, linked: isBizmoIdLinked(identity) };
    return { data };
  });

  fastify.post(
    "/tickets",
    {
      config: {
        rateLimit: {
          max: 10,
          timeWindow: "1 hour",
          keyGenerator: (request: { user?: { sub?: string } | null; ip: string }) =>
            `helpdesk:${app}:${request.user?.sub ?? request.ip}`,
          // HttpError: hata işleyicinin genel "bir dakika sonra" 429 iletisi yerine saatlik sınır anlatılır
          errorResponseBuilder: () =>
            new HttpError(
              "Bir saatte en çok 10 destek talebi oluşturabilirsiniz. Biraz sonra yeniden deneyin.",
              429,
              "HELPDESK_RATE_LIMITED",
            ),
        },
      },
    },
    async (request, reply) => {
      if (!writer) {
        throw new HttpError(
          "Destek Merkezi bağlantısı kurulmamış. Sistem yöneticinize bildirin.",
          503,
          "HELPDESK_DISABLED",
        );
      }
      const form = createSupportTicketSchema.parse(request.body);
      const identity = await identityOf(request);

      // Tarayıcı form başına bir anahtar gönderir: zaman aşımından sonra yeniden gönderim aynı talebi döndürür
      const header = request.headers["idempotency-key"];
      const clientKey = typeof header === "string" && IDEMPOTENCY_KEY.test(header) ? header : randomUUID();
      const externalRef = `atlas:${app}:${identity.id}:${clientKey}`;

      const input = buildTicketInput(form, identity, {
        app,
        version: config.version,
        environment: config.environment,
        externalRef,
      });

      let created: { code: string; status: string };
      try {
        created = await writer.tickets.create(input);
      } catch (err) {
        throw toHttpError(err, request.log);
      }

      try {
        await store.record({
          organizationId: identity.organizationId,
          requesterKind: kind,
          requesterId: identity.id,
          code: created.code,
          type: form.type,
          urgency: form.urgency,
          title: form.title,
          status: created.status || "new",
        });
      } catch (err) {
        // Talep HelpDesk'te açıldı; yalnız Taleplerim izi yazılamadı. Kişiye kodu yine de göster.
        request.log.error({ err, code: created.code }, "Destek talebi izi kaydedilemedi");
      }

      const view = statusView(created.status || "new");
      const data: SupportTicketCreated = {
        code: created.code,
        status: created.status || "new",
        statusLabel: view.label,
        url: ticketUrl(config.publicUrl, created.code, isBizmoIdLinked(identity)),
      };
      return reply.status(201).send({ data });
    },
  );

  fastify.get("/tickets", async (request) => {
    const identity = await identityOf(request);
    const rows = await store.listMine({
      organizationId: identity.organizationId,
      requesterKind: kind,
      requesterId: identity.id,
      limit: LIST_LIMIT,
    });

    // Açık taleplerin durumu HelpDesk'ten yenilenir; ulaşılamazsa son bilinen durum gösterilir
    let stale = 0;
    if (reader) {
      const open = rows.filter((r) => !FINAL_STATUSES.has(r.status)).slice(0, REFRESH_LIMIT);
      const results = await Promise.allSettled(open.map((r) => reader.tickets.get(r.code)));
      await Promise.all(
        results.map(async (res, i) => {
          const row = open[i]!;
          if (res.status === "rejected") {
            stale++;
            return;
          }
          const next = res.value.status;
          if (next && next !== row.status) {
            row.status = next;
            await store.updateStatus(row.code, next).catch((err) => request.log.warn({ err }, "Talep durumu yazılamadı"));
          }
        }),
      );
      if (stale > 0) request.log.warn({ stale }, "Bazı talep durumları HelpDesk'ten alınamadı");
    }

    const linked = isBizmoIdLinked(identity);
    const data: SupportTicketSummary[] = rows.map((r) => {
      const view = statusView(r.status);
      return {
        code: r.code,
        title: r.title,
        type: r.type as SupportTicketType,
        urgency: (r.urgency as SupportUrgency | null) ?? null,
        status: r.status,
        statusLabel: view.label,
        statusTone: view.tone,
        createdAt: r.createdAt.toISOString(),
        url: ticketUrl(config.publicUrl, r.code, linked),
      };
    });
    return { data, meta: { enabled: config.enabled, stale } };
  });
};

export default helpdeskRoutes;
