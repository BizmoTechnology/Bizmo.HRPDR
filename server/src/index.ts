import { JWT_ACCESS_SECRET } from "./env.js";
import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import fp from "fastify-plugin";

import traceIdPlugin from "./plugins/traceId.js";
import jwtPlugin from "./plugins/jwt.js";
import { registerErrorHandlers } from "./plugins/error-handler.js";
import { authenticate, authenticatePortal } from "./middleware/authenticate.js";
import authRoutes from "./modules/auth/auth.routes.js";
import bizmoIdRoutes from "./modules/bizmo-id/bizmo-id.routes.js";
import scimRoutes from "./modules/bizmo-id/scim.routes.js";
import { osFrameRoutes } from "./modules/os-frame/os-frame.routes.js";
import { bizmoIdStatus } from "./modules/bizmo-id/config.js";
import departmentsRoutes from "./modules/departments/departments.routes.js";
import teamsRoutes from "./modules/teams/teams.routes.js";
import personnelRoutes from "./modules/personnel/personnel.routes.js";
import questionsRoutes from "./modules/questions/questions.routes.js";
import questionSetsRoutes from "./modules/question-sets/question-sets.routes.js";
import assessmentsRoutes from "./modules/assessments/assessments.routes.js";
import sessionAdminRoutes, {
  sessionPortalRoutes,
} from "./modules/sessions/sessions.routes.js";
import analyticsRoutes from "./modules/analytics/analytics.routes.js";
import reportsRoutes from "./modules/reports/reports.routes.js";
import aiConfigRoutes, { aiStatusRoutes } from "./modules/ai-config/ai-config.routes.js";
import notificationsRoutes from "./modules/notifications/notifications.routes.js";
import aiChatRoutes from "./modules/ai-chat/ai-chat.routes.js";
import smsStatusRoutes from "./modules/sms/sms.routes.js";
import performanceRoutes from "./modules/review-cycles/index.js";
import careerPlansRoutes from "./modules/career-plans/career-plans.routes.js";
import trainingsRoutes from "./modules/trainings/trainings.routes.js";
import orgSettingsRoutes from "./modules/org-settings/org-settings.routes.js";
import portalMeRoutes from "./modules/portal-me/portal-me.routes.js";
import helpdeskRoutes from "./modules/helpdesk/helpdesk.routes.js";
import { requeueStaleAnalyses } from "./services/session-analysis.service.js";

/** TRUST_PROXY: boş/false → güvenme, sayı → proxy atlama sayısı (nginx için 1), aksi halde IP/CIDR listesi */
function parseTrustProxy(value: string | undefined): boolean | string[] | ((addr: string, hop: number) => boolean) {
  if (!value || value === "false") return false;
  if (value === "true") return true;
  if (/^\d+$/.test(value)) {
    // Sayı: en yakın n proxy'ye güvenilir (Fastify 5 tipleri sayıyı kabul etmiyor; proxy-addr ile aynı kural)
    const hops = parseInt(value, 10);
    return (_addr, hop) => hop < hops;
  }
  return value.split(",").map((v) => v.trim()).filter(Boolean);
}

const app = Fastify({
  logger: {
    level: process.env["NODE_ENV"] === "production" ? "info" : "debug",
    transport:
      process.env["NODE_ENV"] === "development"
        ? { target: "pino-pretty", options: { colorize: true } }
        : undefined,
  },
  // X-Forwarded-For yalnızca güvenilen proxy'lerden kabul edilir; aksi halde
  // istemci IP'sini taklit ederek hız sınırlarını aşabilir.
  trustProxy: parseTrustProxy(process.env["TRUST_PROXY"]),
});

// ── Plugins ───────────────────────────────────────

const corsOrigins = (process.env["CORS_ORIGINS"] ?? "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
if (corsOrigins.length === 0) {
  corsOrigins.push(
    process.env["APP_URL"] ?? "http://localhost:3000",
    process.env["PORTAL_URL"] ?? "http://localhost:3002",
  );
}

await app.register(cors, {
  origin: corsOrigins,
  credentials: true,
});

await app.register(helmet, {
  contentSecurityPolicy: false,
});

await app.register(cookie);

await app.register(fp(jwtPlugin), {
  secret: JWT_ACCESS_SECRET,
  expiresIn: process.env["JWT_EXPIRES_IN"] ?? "15m",
});

await app.register(rateLimit, {
  global: false,
  // Gövde ayrıştırıldıktan sonra çalışsın (giriş anahtarı e-posta/sicil içerir)
  hook: "preHandler",
});

// API dokümantasyonu (tüm uç noktaların haritası) yalnızca geliştirmede ya da
// ENABLE_API_DOCS=true ile açılır.
const apiDocsEnabled =
  process.env["NODE_ENV"] === "development" || process.env["ENABLE_API_DOCS"] === "true";

if (apiDocsEnabled) {
  await app.register(swagger, {
    openapi: {
      info: { title: "Bizmo.Atlas API", version: "1.1.0" },
      components: {
        securitySchemes: {
          bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
        },
      },
    },
  });

  await app.register(swaggerUi, {
    routePrefix: "/api/docs",
  });
}

await app.register(fp(traceIdPlugin));

registerErrorHandlers(app);

// ── Decorators ────────────────────────────────────

app.decorate("authenticate", authenticate);
app.decorate("authenticatePortal", authenticatePortal);

// ── Health ────────────────────────────────────────

app.get("/health", async () => ({ status: "ok" }));

app.get("/health/ready", async (_request, reply) => {
  try {
    const { prisma } = await import("./lib/prisma.js");
    await prisma.$queryRaw`SELECT 1`;
    return reply.send({ status: "ok", db: "connected" });
  } catch {
    return reply.status(503).send({ status: "error", db: "disconnected" });
  }
});

// ── Routes ────────────────────────────────────────

await app.register(authRoutes, { prefix: "/api/auth" });
await app.register(bizmoIdRoutes, { prefix: "/api/auth" });
await app.register(scimRoutes, { prefix: "/scim/v2" });
// Bizmo.OS çerçeve devri: /integ/v1/session-handoffs (yalnız iç ağ; kenar vekil /integ/ açmaz) ve /api/auth/handoff/redeem
await app.register(osFrameRoutes);
await app.register(departmentsRoutes, { prefix: "/api/departments" });
await app.register(teamsRoutes, { prefix: "/api/teams" });
await app.register(personnelRoutes, { prefix: "/api/personnel" });
await app.register(questionsRoutes, { prefix: "/api/questions" });
await app.register(questionSetsRoutes, { prefix: "/api/question-sets" });
await app.register(assessmentsRoutes, { prefix: "/api/assessments" });
await app.register(sessionPortalRoutes, { prefix: "/api/sessions" });
await app.register(sessionAdminRoutes, { prefix: "/api/sessions" });
await app.register(analyticsRoutes, { prefix: "/api/analytics" });
await app.register(reportsRoutes, { prefix: "/api/reports" });
await app.register(aiConfigRoutes, { prefix: "/api/ai-config" });
await app.register(aiStatusRoutes, { prefix: "/api/ai-status" });
await app.register(notificationsRoutes, { prefix: "/api/notifications" });
await app.register(aiChatRoutes, { prefix: "/api/ai-chat" });
await app.register(smsStatusRoutes, { prefix: "/api/sms-status" });
await app.register(performanceRoutes, { prefix: "/api" });
await app.register(careerPlansRoutes, { prefix: "/api/personnel/:personnelId/career-plans" });
await app.register(trainingsRoutes, { prefix: "/api/personnel/:personnelId/trainings" });
await app.register(orgSettingsRoutes, { prefix: "/api/org-settings" });
await app.register(portalMeRoutes, { prefix: "/api/portal/me" });
await app.register(helpdeskRoutes, { prefix: "/api/helpdesk", audience: "admin" });
await app.register(helpdeskRoutes, { prefix: "/api/portal/helpdesk", audience: "portal" });

// ── Start ─────────────────────────────────────────

const PORT = parseInt(process.env["PORT"] ?? "3001", 10);

try {
  await app.listen({ port: PORT, host: "0.0.0.0" });
  app.log.info(`🚀 API sunucusu http://0.0.0.0:${PORT} adresinde çalışıyor`);

  const sso = bizmoIdStatus();
  if (sso.mode !== "local") {
    if (sso.configured) app.log.info({ mode: sso.mode }, "Bizmo.ID ile giriş açık");
    else app.log.warn({ mode: sso.mode, problems: sso.problems }, "Bizmo.ID bağlı değil: yapılandırma eksik");
  }

  // Yarıda kalan AI analizlerini başlangıçta ve periyodik olarak yeniden kuyruğa al
  const sweep = () =>
    requeueStaleAnalyses(app.log).catch((err) =>
      app.log.error({ err }, "stale analysis sweep failed"),
    );
  void sweep();
  setInterval(sweep, 10 * 60 * 1000).unref();
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
