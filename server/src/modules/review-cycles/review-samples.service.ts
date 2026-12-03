/**
 * İsteğe bağlı örnek veri: CNC yetkinlik ve etik formlarıyla tamamlanmış iki değerlendirme.
 * Gerçek personele dokunmaz; "Örnek" adlı iki kişi ve iki dönem kalıcı kimlikle oluşturulur,
 * silme yalnız bu kimlikleri kaldırır. Kişilerin portal parolası ve telefonu yoktur.
 */
import { Prisma } from "@prisma/client";
import { prisma } from "../../lib/prisma.js";
import { HttpError } from "../../lib/http-error.js";
import { buildQuestionSetSnapshot, type SnapshotQuestion } from "../../services/session-questions.service.js";
import { TRAINING_TAG_PREFIX } from "../../services/training-needs.js";
import { freezeCycleResults } from "./review-cycles.service.js";

/** Madde numarası → verilen cevap; yazılmayan madde OK (A) sayılır */
type SampleAnswers = Record<number, { choice: string; note?: string }>;

const SAMPLES: Array<{ key: string; name: string; formSlug: string; answers: SampleAnswers }> = [
  {
    key: "yetkinlik",
    name: "Örnek: CNC yetkinlik değerlendirmesi",
    formSlug: "form-cnc-seviye-1-2",
    answers: {
      4: { choice: "B", note: "Kumpası doğru kullanıyor, mikrometrede destek alıyor." },
      13: { choice: "B" },
      17: { choice: "C", note: "Ölçüm sonucunu teknik resimle karşılaştırmadan devam etti." },
      23: { choice: "B", note: "Ölçme eğitiminden sonra yeniden değerlendirilecek." },
    },
  },
  {
    key: "etik",
    name: "Örnek: Etik ve disiplin değerlendirmesi",
    formSlug: "form-etik-disiplin",
    answers: {
      13: { choice: "B", note: "Vardiya içinde telefon kullanımı iki kez hatırlatıldı." },
    },
  },
];

const sampleIds = (orgId: string) => ({
  operator: `ornek-operator--${orgId}`,
  manager: `ornek-yonetici--${orgId}`,
  cycles: SAMPLES.map((s) => `ornek-${s.key}--${orgId}`),
});

/** Örnek cevap: madde sırasına göre; seçenek formda kalmadıysa ilk seçenek */
export function sampleAnswer(q: Pick<SnapshotQuestion, "type" | "options">, n: number, answers: SampleAnswers) {
  if (q.type !== "MULTIPLE_CHOICE" || !q.options) return null;
  const wanted = answers[n]?.choice ?? "A";
  const choiceKey = wanted in q.options ? wanted : Object.keys(q.options)[0];
  return choiceKey ? { choiceKey, textAnswer: answers[n]?.note ?? null } : null;
}

export async function areSamplesLoaded(orgId: string): Promise<boolean> {
  const ids = sampleIds(orgId);
  const found = await prisma.personnel.count({
    where: { organizationId: orgId, id: { in: [ids.operator, ids.manager] } },
  });
  return found > 0;
}

export async function loadSamples(orgId: string, createdById: string): Promise<void> {
  if (await areSamplesLoaded(orgId)) throw new HttpError("Örnekler zaten yüklü", 409, "SAMPLES_EXIST");
  const ids = sampleIds(orgId);

  const forms = await Promise.all(
    SAMPLES.map(async (sample) => {
      const set = await prisma.questionSet.findFirst({
        where: { id: `sektor-${sample.formSlug}--${orgId}`, organizationId: orgId },
        select: { id: true },
      });
      if (!set) {
        throw new HttpError("Yönetici formu şablonları bu kurumda yok; örnekler yüklenemedi", 409, "FORMS_MISSING");
      }
      return { ...sample, questionSetId: set.id, snapshot: await buildQuestionSetSnapshot(set.id) };
    }),
  );
  // Örnek takip kaydı: eksik çıkan ilk eğitim planlanmış görünür
  const training = forms[0]!.snapshot.questions
    .filter((_, i) => forms[0]!.answers[i + 1]?.choice === "C")
    .flatMap((q) => q.tags ?? [])
    .find((t) => t.startsWith(TRAINING_TAG_PREFIX))
    ?.slice(TRAINING_TAG_PREFIX.length);

  const now = new Date();
  // Anında bitmiş form raporda "özensiz" işaretlenir
  const startedAt = new Date(now.getTime() - 10 * 60 * 1000);
  const person = (id: string, employeeId: string, lastName: string, position: string) => ({
    id,
    employeeId,
    firstName: "Örnek",
    lastName,
    position,
    // .invalid alan adına e-posta ulaşmaz
    email: `${employeeId.toLowerCase()}@ornek.invalid`,
    organizationId: orgId,
    importSource: "SAMPLE",
  });

  try {
    await prisma.$transaction(async (tx) => {
      await tx.personnel.create({ data: person(ids.manager, "ORNEK-YONETICI", "Yönetici", "Üretim Şefi") });
      await tx.personnel.create({
        data: { ...person(ids.operator, "ORNEK-OPERATOR", "Operatör", "CNC Operatörü"), managerId: ids.manager },
      });
      for (const [i, f] of forms.entries()) {
        const snapshot = f.snapshot as unknown as Prisma.InputJsonValue;
        await tx.reviewCycle.create({
          data: {
            id: ids.cycles[i]!,
            name: f.name,
            description: "Deneme verisidir; 360° dönemleri sayfasından silebilirsiniz.",
            status: "CLOSED",
            raterWeights: { SELF: 0, MANAGER: 100, PEER: 0, SUBORDINATE: 0 },
            includeSelf: false,
            shareWithEmployee: false,
            questionSetId: f.questionSetId,
            questionSetSnapshot: snapshot,
            createdById,
            organizationId: orgId,
            activatedAt: now,
            closedAt: now,
            subjects: {
              create: {
                personnelId: ids.operator,
                assignments: {
                  create: {
                    raterPersonnelId: ids.manager,
                    relation: "MANAGER",
                    status: "COMPLETED",
                    startedAt,
                    completedAt: now,
                    questionSetSnapshot: snapshot,
                    answers: {
                      create: f.snapshot.questions.flatMap((q, n) => {
                        const answer = sampleAnswer(q, n + 1, f.answers);
                        return answer ? [{ questionId: q.id, ...answer }] : [];
                      }),
                    },
                  },
                },
              },
            },
          },
        });
      }
      if (training) {
        const plannedAt = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
        await tx.personnelTraining.create({
          data: {
            personnelId: ids.operator, organizationId: orgId, name: training,
            status: "PLANNED", trainer: "Örnek Eğitmen", plannedAt, updatedById: createdById,
          },
        });
      }
    });
  } catch (err) {
    // Aynı anda iki yükleme ya da aynı sicil no
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      throw new HttpError("Örnekler zaten yüklü ya da ORNEK- sicil numarası kullanılıyor", 409, "SAMPLES_EXIST");
    }
    throw err;
  }
  for (const id of ids.cycles) await freezeCycleResults(orgId, id);
}

export async function removeSamples(orgId: string): Promise<void> {
  const ids = sampleIds(orgId);
  try {
    await prisma.$transaction([
      prisma.reviewCycle.deleteMany({ where: { organizationId: orgId, id: { in: ids.cycles } } }),
      prisma.personnel.deleteMany({ where: { organizationId: orgId, id: { in: [ids.operator, ids.manager] } } }),
    ]);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2003") {
      throw new HttpError(
        "Örnek kişiler başka değerlendirmelerde kullanılıyor; önce onları oradan çıkarın",
        409,
        "SAMPLES_IN_USE",
      );
    }
    throw err;
  }
}
