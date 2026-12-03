/**
 * Personelin eğitim matrisi: yönetici formlarından (ör. CNC Seviye 1-2, 3, 4) çıkan
 * ihtiyaçlar eğitim bazında birleştirilir, İK'nın takip kaydıyla eşleştirilir.
 * İhtiyaç hesaplanır, saklanmaz; saklanan yalnız takip bilgisidir (PersonnelTraining).
 */
import type { TrainingTrackStatus } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { getSubjectResults } from "./review-results.service.js";
import { parseSnapshot } from "./session-questions.service.js";
import { TRAINING_TAG_PREFIX, type TrainingNeed, type TrainingStatus } from "./training-needs.js";

export interface TrainingRecord {
  name: string;
  status: TrainingTrackStatus;
  trainer: string | null;
  /** YYYY-AA-GG */
  plannedAt: string | null;
  completedAt: string | null;
  note: string | null;
}

/** Tek formun en son değerlendirmesinden çıkan ihtiyaçlar */
export interface FormNeeds {
  form: string;
  /** Değerlendirmenin tamamlandığı gün (YYYY-AA-GG) */
  evaluatedAt: string;
  trainings: TrainingNeed[];
}

export interface TrainingMatrixRow {
  name: string;
  total: number;
  ok: number;
  partial: number;
  nok: number;
  /** REASSESS: eksik görülen maddelerden sonra eğitim tamamlandı, yeniden değerlendirin. null: ölçüm yok */
  need: TrainingStatus | "REASSESS" | null;
  record: TrainingRecord | null;
}

export function combineTrainingMatrix(forms: FormNeeds[], records: TrainingRecord[]): TrainingMatrixRow[] {
  const recordByName = new Map(records.map((r) => [r.name, r]));
  const rows = new Map<string, TrainingMatrixRow & { failedAt: string | null }>();

  for (const f of forms) {
    for (const t of f.trainings) {
      const row = rows.get(t.name) ?? {
        name: t.name, total: 0, ok: 0, partial: 0, nok: 0, need: null, failedAt: null,
        record: recordByName.get(t.name) ?? null,
      };
      row.total += t.total;
      row.ok += t.ok;
      row.partial += t.partial;
      row.nok += t.nok;
      if (t.partial + t.nok > 0 && (row.failedAt === null || f.evaluatedAt > row.failedAt)) row.failedAt = f.evaluatedAt;
      rows.set(t.name, row);
    }
  }
  // Takip kaydı olan ama artık ölçümü bulunmayan eğitim listeden düşmez
  for (const record of records) {
    if (!rows.has(record.name)) {
      rows.set(record.name, { name: record.name, total: 0, ok: 0, partial: 0, nok: 0, need: null, failedAt: null, record });
    }
  }

  return [...rows.values()].map(({ failedAt, ...row }) => {
    const done = row.record?.status === "COMPLETED" ? row.record.completedAt : null;
    let need: TrainingMatrixRow["need"] = null;
    if (failedAt) need = done && done >= failedAt ? "REASSESS" : row.nok > 0 ? "REQUIRED" : "PLAN";
    else if (row.total > 0) need = row.ok === row.total ? "NOT_NEEDED" : "IN_PROGRESS";
    return { ...row, need };
  });
}

const localDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Istanbul" }).format(d);
const dbDay = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

/** Rol kontrolü çağıranındır (ROLE_GROUPS.analyze): matris değerlendirme sonucu içerir. */
export async function getTrainingMatrix(
  organizationId: string,
  personnelId: string,
): Promise<{ forms: Array<{ form: string; evaluatedAt: string }>; rows: TrainingMatrixRow[] }> {
  const subjects = await prisma.reviewSubject.findMany({
    where: {
      personnelId,
      cycle: { organizationId, status: { not: "DRAFT" } },
      assignments: { some: { status: "COMPLETED", relation: { not: "SELF" } } },
    },
    select: {
      id: true,
      cycle: { select: { questionSetId: true, questionSetSnapshot: true, questionSet: { select: { name: true } } } },
      assignments: {
        where: { status: "COMPLETED", relation: { not: "SELF" } },
        orderBy: { completedAt: "desc" },
        take: 1,
        select: { completedAt: true },
      },
    },
  });

  const latestFirst = subjects
    .flatMap((s) => (s.assignments[0]?.completedAt ? [{ ...s, at: s.assignments[0].completedAt }] : []))
    .filter((s) =>
      parseSnapshot(s.cycle.questionSetSnapshot)?.questions.some((q) =>
        q.tags?.some((t) => t.startsWith(TRAINING_TAG_PREFIX)),
      ),
    )
    .sort((a, b) => b.at.getTime() - a.at.getTime());

  // Aynı formun yalnız son sonucu geçerlidir
  const bySet = new Map<string, FormNeeds>();
  for (const s of latestFirst) {
    if (bySet.has(s.cycle.questionSetId)) continue;
    const { trainings } = await getSubjectResults(s.id, {
      viewer: { kind: "admin", organizationId, role: "ANALYST" },
    });
    if (trainings.length === 0) continue;
    bySet.set(s.cycle.questionSetId, { form: s.cycle.questionSet.name, evaluatedAt: localDay(s.at), trainings });
  }
  const forms = [...bySet.values()].sort((a, b) => a.form.localeCompare(b.form, "tr"));

  const records = await prisma.personnelTraining.findMany({ where: { organizationId, personnelId }, orderBy: { name: "asc" } });
  return {
    forms: forms.map(({ form, evaluatedAt }) => ({ form, evaluatedAt })),
    rows: combineTrainingMatrix(
      forms,
      records.map((r) => ({
        name: r.name,
        status: r.status,
        trainer: r.trainer,
        plannedAt: dbDay(r.plannedAt),
        completedAt: dbDay(r.completedAt),
        note: r.note,
      })),
    ),
  };
}
