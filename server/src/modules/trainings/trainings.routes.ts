import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prisma } from "../../lib/prisma.js";
import { HttpError } from "../../lib/http-error.js";
import { requireRole, ROLE_GROUPS } from "../../middleware/authenticate.js";
import { getTrainingMatrix } from "../../services/training-matrix.js";

/**
 * Eğitim takibi. Kayıt yeri: `/api/personnel/:personnelId/trainings`
 *
 *   GET  /  Birleşik eğitim matrisi (analyze: değerlendirme sonucu içerir)
 *   PUT  /  Bir eğitimin takip bilgisi: durum, eğitmen, tarihler, not (manage)
 */
const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Tarih YYYY-AA-GG biçiminde olmalı")
  .refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
  }, "Geçersiz tarih");
const text = (max: number) =>
  z.string().trim().max(max).nullable().optional().transform((v) => v || null);

const trackSchema = z
  .object({
    name: z.string().min(1).max(100),
    status: z.enum(["NOT_NEEDED", "PLANNED", "IN_PROGRESS", "COMPLETED"]),
    trainer: text(200),
    plannedAt: isoDate.nullable().optional(),
    completedAt: isoDate.nullable().optional(),
    note: text(1000),
  })
  .strict()
  .refine((v) => v.status !== "COMPLETED" || v.completedAt, {
    message: "Tamamlanan eğitim için tamamlanma tarihi girin",
    path: ["completedAt"],
  });

const toDate = (v: string | null | undefined) => (v ? new Date(`${v}T00:00:00Z`) : null);

async function findPersonnel(organizationId: string, id: string) {
  const p = await prisma.personnel.findFirst({
    where: { id, organizationId, deletedAt: null },
    select: { id: true, status: true },
  });
  if (!p) throw new HttpError("Personel bulunamadı", 404, "NOT_FOUND");
  return p;
}

const trainingsRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.addHook("onRequest", fastify.authenticate);

  fastify.get<{ Params: { personnelId: string } }>(
    "/",
    { preHandler: requireRole(ROLE_GROUPS.analyze) },
    async (request, reply) => {
      const orgId = request.user.orgId!;
      const { id } = await findPersonnel(orgId, request.params.personnelId);
      return reply.send({ data: await getTrainingMatrix(orgId, id) });
    },
  );

  fastify.put<{ Params: { personnelId: string } }>(
    "/",
    { preHandler: requireRole(ROLE_GROUPS.manage) },
    async (request, reply) => {
      const orgId = request.user.orgId!;
      const person = await findPersonnel(orgId, request.params.personnelId);
      if (person.status === "TERMINATED") {
        throw new HttpError("İşten ayrılan personelin kaydı salt okunurdur", 409, "PERSONNEL_TERMINATED");
      }
      const body = trackSchema.parse(request.body);
      const { rows } = await getTrainingMatrix(orgId, person.id);
      if (!rows.some((r) => r.name === body.name)) {
        throw new HttpError("Bu eğitim personelin değerlendirmelerinde yok", 404, "TRAINING_NOT_FOUND");
      }

      const data = {
        status: body.status,
        trainer: body.trainer,
        plannedAt: toDate(body.plannedAt),
        // Tamamlanmamış eğitimde tamamlanma tarihi tutulmaz
        completedAt: body.status === "COMPLETED" ? toDate(body.completedAt) : null,
        note: body.note,
        updatedById: request.user.sub,
      };
      await prisma.personnelTraining.upsert({
        where: { personnelId_name: { personnelId: person.id, name: body.name } },
        create: { personnelId: person.id, organizationId: orgId, name: body.name, ...data },
        update: data,
      });
      return reply.send({ data: await getTrainingMatrix(orgId, person.id) });
    },
  );
};

export default trainingsRoutes;
