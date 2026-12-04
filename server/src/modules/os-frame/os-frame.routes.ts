import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { hashToken } from "../../lib/crypto.js";
import { signTokens } from "../auth/auth.service.js";
import { bizmoIdStatus } from "../bizmo-id/config.js";
import {
  SsoError,
  appRolesFromClaims,
  identityFromClaims,
  provisionRoleFromAppRoles,
  resolveAdminUser,
  syncLinkedUserProfile,
} from "../bizmo-id/accounts.js";
import { redeemHandoff } from "../bizmo-id/flow.js";
import { hasAppAccess, OidcError, randomToken } from "../bizmo-id/oidc.js";
import {
  NONCE_RE,
  OS_HANDOFF_TTL_SEC,
  OsHandoffError,
  allowedTopOrigin,
  handoffClients,
  osOrigins,
  verifyOsBearer,
} from "./os-frame.js";

/**
 * Bizmo.OS çerçeve devri (ayrıntı: os-frame.ts, docs/BIZMO_OS.md).
 *
 *  POST /integ/v1/session-handoffs   çatı (Bizmo.OS BFF, iç ağ) → Atlas: { nonce, topOrigin } → { code, expiresIn }
 *  POST /api/auth/handoff/redeem     çerçeve → Atlas: { code, nonce } → oturum (access + refresh token gövdede)
 *
 * Devir kodu Bizmo.ID girişinin devir kodlarıyla aynı tabloda (SsoLoginFlow) durur: yalnız SHA-256 özeti saklanır,
 * tarayıcı bağlama değeri nonce'tur, 60 sn yaşar ve tek kullanımlıktır.
 */

const handoffBody = z.object({
  nonce: z.string().regex(NONCE_RE),
  topOrigin: z.string().max(300),
  // "new-tab": yeni sekmede devirli açılış. Atlas bunu bildirmez (katalogda newTab yok); gelirse yok sayılır.
  purpose: z.string().max(20).optional(),
});
const redeemBody = z.object({ code: z.string().min(20).max(200), nonce: z.string().regex(NONCE_RE) });

export const osFrameRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.post(
    "/integ/v1/session-handoffs",
    { config: { rateLimit: { max: 120, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const cfg = bizmoIdStatus().config;
      const origins = osOrigins();
      if (!cfg || origins.length === 0) {
        return reply.status(404).send({ code: "NOT_CONFIGURED", message: "Bizmo.OS oturum devri yapılandırılmamış", traceId: request.traceId });
      }
      const body = handoffBody.safeParse(request.body);
      if (!body.success) {
        return reply.status(400).send({ code: "VALIDATION_ERROR", message: "Geçersiz istek", traceId: request.traceId });
      }
      const top = allowedTopOrigin(body.data.topOrigin, origins);
      if (!top) {
        return reply.status(403).send({ code: "ORIGIN_NOT_ALLOWED", message: "Çatı kökeni izinli değil", traceId: request.traceId });
      }
      const token = String(request.headers.authorization ?? "").replace(/^Bearer\s+/i, "").trim();
      if (!token) {
        return reply.status(401).send({ code: "UNAUTHORIZED", message: "Kimlik doğrulaması başarısız", traceId: request.traceId });
      }

      let user;
      let claims;
      try {
        claims = await verifyOsBearer(cfg, token, handoffClients());
        // Erişim Bizmo.ID'de yönetilir (bizmo-atlas:access); çatı zaten süzer, burada derinlemesine savunma
        if (!hasAppAccess(claims, cfg.clientId)) throw new SsoError("ACCESS_DENIED", "Uygulama erişim rolü yok");
        const identity = identityFromClaims(claims);
        // Bizmo.ID girişindeki gibi: hesap yoksa Bizmo.ID uygulama rolüyle (admin, hr_manager, ...) açılır (JIT);
        // eşleşen rol yoksa NO_ACCOUNT
        const provisionRole = provisionRoleFromAppRoles(appRolesFromClaims(cfg.clientId, claims));
        user = await resolveAdminUser(cfg, identity, provisionRole);
        await syncLinkedUserProfile(user.id, { name: identity.name, email: identity.emailVerified ? identity.email : null });
      } catch (err) {
        if (err instanceof OsHandoffError) {
          request.log.warn({ code: err.code }, "bizmo_os.handoff_rejected");
          return reply.status(err.status).send({ code: err.code, message: err.message, traceId: request.traceId });
        }
        if (err instanceof OidcError) {
          request.log.error({ code: err.code }, "bizmo_os.handoff_idp_unavailable");
          return reply.status(503).send({ code: "IDP_UNAVAILABLE", message: "Bizmo.ID'ye ulaşılamadı", traceId: request.traceId });
        }
        if (err instanceof SsoError) {
          request.log.warn({ code: err.code, reason: err.message }, "bizmo_os.handoff_rejected");
          return reply.status(403).send({ code: err.code, message: "Bu hesapla Atlas'a erişilemiyor", traceId: request.traceId });
        }
        throw err;
      }

      const code = randomToken(32);
      void prisma.ssoLoginFlow.deleteMany({ where: { expiresAt: { lt: new Date() } } }).catch(() => undefined);
      await prisma.ssoLoginFlow.create({
        data: {
          // Bu satırın state'i yoktur (callback'e girmez); benzersiz sütun için rastgele değer
          stateHash: hashToken(randomToken(32)),
          bindingHash: hashToken(body.data.nonce),
          nonce: "",
          codeVerifier: "",
          app: "admin",
          returnTo: "/dashboard",
          rememberMe: false,
          expiresAt: new Date(Date.now() + OS_HANDOFF_TTL_SEC * 1000),
          handoffHash: hashToken(code),
          subjectId: user.id,
          authMeta: {
            via: "bizmo-os",
            topOrigin: top,
            azp: typeof claims["azp"] === "string" ? claims["azp"] : null,
            sub: claims.sub,
            sid: typeof claims.sid === "string" ? claims.sid : null,
          },
        },
      });
      request.log.info({ subjectId: user.id, topOrigin: top }, "bizmo_os.handoff_issued");
      return reply.header("cache-control", "no-store").send({ code, expiresIn: OS_HANDOFF_TTL_SEC });
    },
  );

  fastify.post(
    "/api/auth/handoff/redeem",
    { config: { rateLimit: { max: 30, timeWindow: "1 minute" } } },
    async (request, reply) => {
      const body = redeemBody.safeParse(request.body);
      if (!body.success || !bizmoIdStatus().config) {
        return reply.status(400).send({ code: "INVALID_FLOW", message: "Geçersiz istek", traceId: request.traceId });
      }
      let handoff;
      try {
        handoff = await redeemHandoff(body.data.code, body.data.nonce, "admin");
      } catch {
        return reply.status(400).send({ code: "INVALID_FLOW", message: "Oturum devrinin süresi doldu", traceId: request.traceId });
      }
      const user = await prisma.user.findUnique({ where: { id: handoff.subjectId }, include: { organization: true } });
      if (!user || !user.isActive || user.deletedAt) {
        return reply.status(403).send({ code: "ACCOUNT_DISABLED", message: "Hesap etkin değil", traceId: request.traceId });
      }
      await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
      const tokens = await signTokens(fastify, { sub: user.id, role: user.role, orgId: user.organizationId });
      request.log.info({ subjectId: user.id }, "bizmo_os.handoff_redeemed");
      // Çerez yazılmaz: farklı sitedeki çerçevede SameSite=Strict çerez saklanmaz/gönderilmez. Yenileme token'ı
      // çerçevenin belleğinde tutulur ve /api/auth/refresh'e gövdede gönderilir; sayfa yenilenince devir tekrarlanır.
      return reply.header("cache-control", "no-store").send({
        data: {
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            organizationId: user.organizationId,
            organization: { id: user.organization.id, name: user.organization.name },
          },
          idp: "bizmo-id",
        },
      });
    },
  );
};
