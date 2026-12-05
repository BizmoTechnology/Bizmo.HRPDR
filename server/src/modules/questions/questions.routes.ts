import type { FastifyPluginAsync } from "fastify";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { isHttpError } from "../../lib/http-error.js";
import { normalizeQuestionOptions } from "../../lib/question-options.js";
import { questionScoringInputSchema, questionScoringIssue } from "../../lib/question-scoring.js";
import { requireRoleForWrites, ROLE_GROUPS } from "../../middleware/authenticate.js";
import { generateAiQuestions } from "../../services/question-ai-generate.service.js";
import { aiRateLimit } from "../../lib/rate-limit.js";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

const dimensionEnum = z.enum([
  "LOGICAL_ALGORITHMIC",
  "LEADERSHIP",
  "SOCIAL_INTELLIGENCE",
  "GROWTH_POTENTIAL",
  "DOMAIN_ALIGNMENT",
]);

const typeEnum = z.enum([
  "OPEN_ENDED",
  "SITUATIONAL",
  "BEHAVIORAL",
  "SCALE",
  "MULTIPLE_CHOICE",
]);

const phaseEnum = z.enum(["ICEBREAKER", "CORE", "CLOSING"]);

const createSchema = z.object({
  text: z.string().min(1).max(2000),
  subText: z.string().max(1000).optional(),
  dimension: dimensionEnum,
  type: typeEnum,
  phase: phaseEnum,
  weight: z.number().min(0).default(1.0),
  followUpPrompt: z.string().max(2000).optional(),
  options: z.any().optional(),
  /** Ters madde (SCALE) veya puan anahtarı (MULTIPLE_CHOICE); null kuralı kaldırır */
  scoring: questionScoringInputSchema.nullable().optional(),
  minScale: z.number().int().optional(),
  maxScale: z.number().int().optional(),
  isActive: z.boolean().default(true),
  isAiGenerated: z.boolean().default(false),
  aiModel: z.string().max(100).optional(),
  tags: z.array(z.string().max(100)).default([]),
  language: z.string().max(10).default("tr"),
});

const scaleRangeOk = (v: { minScale?: number; maxScale?: number }) =>
  v.minScale == null || v.maxScale == null || v.minScale < v.maxScale;
const scaleRangeError = { message: "minScale, maxScale değerinden küçük olmalı", path: ["minScale"] };

const updateSchema = createSchema.partial().refine(scaleRangeOk, scaleRangeError);

const aiGenerateSchema = z.object({
  dimension: dimensionEnum,
  questionTypes: z.array(typeEnum).max(5).optional(),
  count: z.coerce.number().int().min(1).max(10).default(5),
  context: z.string().max(2000).optional(),
});

/** Puanlama kuralını soru tipi ve seçeneklerle doğrular; Json null'ı Prisma'ya çevirir. */
function scoringData(
  scoring: z.infer<typeof questionScoringInputSchema> | null | undefined,
  type: string,
  options: unknown,
) {
  if (scoring === undefined) return undefined;
  const issue = questionScoringIssue(type, scoring, normalizeQuestionOptions(options));
  if (issue) throw new z.ZodError([{ code: "custom", path: ["scoring"], message: issue }]);
  return scoring === null ? Prisma.DbNull : scoring;
}

function parsePagination(query: { page?: string; pageSize?: string }) {
  const page = Math.max(1, parseInt(query.page ?? "1", 10) || 1);
  const raw = parseInt(query.pageSize ?? String(DEFAULT_PAGE_SIZE), 10) || DEFAULT_PAGE_SIZE;
  const pageSize = Math.min(Math.max(1, raw), MAX_PAGE_SIZE);
  return { page, pageSize, skip: (page - 1) * pageSize };
}

const questionRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("onRequest", fastify.authenticate);
  fastify.addHook("preHandler", requireRoleForWrites(ROLE_GROUPS.manage));

  // GET / — list questions (paginated)
  fastify.get<{
    Querystring: {
      dimension?: string;
      type?: string;
      phase?: string;
      search?: string;
      page?: string;
      pageSize?: string;
    };
  }>("/", async (request, reply) => {
    const orgId = request.user.orgId!;
    const { dimension, type, phase, search } = request.query;
    const { page, pageSize, skip } = parsePagination(request.query);

    try {
      const where: Record<string, unknown> = {
        organizationId: orgId,
        deletedAt: null,
      };

      if (dimension) where.dimension = dimension;
      if (type) where.type = type;
      if (phase) where.phase = phase;
      if (search) {
        where.OR = [
          { text: { contains: search, mode: "insensitive" } },
          { subText: { contains: search, mode: "insensitive" } },
        ];
      }

      const [data, total] = await Promise.all([
        prisma.question.findMany({
          where,
          skip,
          take: pageSize,
          orderBy: { createdAt: "desc" },
        }),
        prisma.question.count({ where }),
      ]);

      return reply.send({
        data,
        meta: { total, page, pageSize },
      });
    } catch (err) {
      request.log.error(err, "questions.list failed");
      return reply.status(500).send({
        code: "INTERNAL_ERROR",
        message: "Sorular listelenirken hata oluştu",
        traceId: request.traceId,
      });
    }
  });

  // POST /ai-generate — AI ile soru üret
  fastify.post("/ai-generate", { config: aiRateLimit("ai-generate") }, async (request, reply) => {
    const orgId = request.user.orgId!;

    try {
      const parsed = aiGenerateSchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send({
          code: "VALIDATION_ERROR",
          message:
            "Geçerli bir boyut (" + dimensionEnum.options.join(", ") + ") ve en çok 10 soru seçin",
          traceId: request.traceId,
        });
      }
      const { dimension, questionTypes, count: clampedCount, context } = parsed.data;

      const questions = await generateAiQuestions({
        organizationId: orgId,
        dimension,
        questionTypes,
        count: clampedCount,
        context,
      });

      return reply.send({ data: questions });
    } catch (err) {
      if (isHttpError(err)) {
        return reply.status(err.statusCode).send({
          code: err.code ?? "REQUEST_ERROR",
          message: err.message,
          traceId: request.traceId,
        });
      }
      request.log.error(err, "questions.aiGenerate failed");
      return reply.status(500).send({
        code: "AI_GENERATE_ERROR",
        message: "AI soru üretimi sırasında hata oluştu. Lütfen biraz sonra tekrar deneyin.",
        traceId: request.traceId,
      });
    }
  });

  // POST / — create question
  fastify.post("/", async (request, reply) => {
    const orgId = request.user.orgId!;

    try {
      const body = createSchema.refine(scaleRangeOk, scaleRangeError).parse(request.body);
      const scoring = scoringData(body.scoring, body.type, body.options);

      const question = await prisma.question.create({
        data: {
          ...body,
          scoring,
          organizationId: orgId,
        },
      });

      return reply.status(201).send({ data: question });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return reply.status(400).send({
          code: "VALIDATION_ERROR",
          message: err.issues.map((e) => e.message).join(", "),
          traceId: request.traceId,
        });
      }
      request.log.error(err, "questions.create failed");
      return reply.status(500).send({
        code: "INTERNAL_ERROR",
        message: "Soru oluşturulurken hata oluştu",
        traceId: request.traceId,
      });
    }
  });

  // PUT /:id — update question
  fastify.put<{ Params: { id: string } }>("/:id", async (request, reply) => {
    const orgId = request.user.orgId!;
    const { id } = request.params;

    try {
      const body = updateSchema.parse(request.body);

      const existing = await prisma.question.findFirst({
        where: { id, organizationId: orgId, deletedAt: null },
      });

      if (!existing) {
        return reply.status(404).send({
          code: "NOT_FOUND",
          message: "Soru bulunamadı",
          traceId: request.traceId,
        });
      }

      // Kural yalnız gönderildiğinde doğrulanır; tipe uymayan eski kural skorlamada yok sayılır
      const scoring = scoringData(
        body.scoring,
        body.type ?? existing.type,
        body.options !== undefined ? body.options : existing.options,
      );

      const updated = await prisma.question.update({
        where: { id },
        data: { ...body, scoring },
      });

      return reply.send({ data: updated });
    } catch (err) {
      if (err instanceof z.ZodError) {
        return reply.status(400).send({
          code: "VALIDATION_ERROR",
          message: err.issues.map((e) => e.message).join(", "),
          traceId: request.traceId,
        });
      }
      request.log.error(err, "questions.update failed");
      return reply.status(500).send({
        code: "INTERNAL_ERROR",
        message: "Soru güncellenirken hata oluştu",
        traceId: request.traceId,
      });
    }
  });

  // DELETE /:id — soft delete
  fastify.delete<{ Params: { id: string } }>(
    "/:id",
    async (request, reply) => {
      const orgId = request.user.orgId!;
      const { id } = request.params;

      try {
        const existing = await prisma.question.findFirst({
          where: { id, organizationId: orgId, deletedAt: null },
        });

        if (!existing) {
          return reply.status(404).send({
            code: "NOT_FOUND",
            message: "Soru bulunamadı",
            traceId: request.traceId,
          });
        }

        await prisma.question.update({
          where: { id },
          data: { deletedAt: new Date() },
        });

        return reply.send({ data: { ok: true } });
      } catch (err) {
        request.log.error(err, "questions.delete failed");
        return reply.status(500).send({
          code: "INTERNAL_ERROR",
          message: "Soru silinirken hata oluştu",
          traceId: request.traceId,
        });
      }
    },
  );
};

export default questionRoutes;
