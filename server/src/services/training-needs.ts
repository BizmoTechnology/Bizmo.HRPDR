/**
 * Eğitim ihtiyacı: yönetici formundaki OK / Kısmen / NOK sonuçlarından çıkar
 * (kaynak formdaki "Eğitim Matrisi" ile aynı kural). Maddenin eğitimi
 * `egitim:<eğitim adı>` etiketiyle belirlenir.
 */
export const TRAINING_TAG_PREFIX = "egitim:";

export type TrainingStatus = "REQUIRED" | "PLAN" | "NOT_NEEDED" | "IN_PROGRESS";

export interface TrainingNeed {
  name: string;
  /** Bu formda eğitime bağlı madde sayısı */
  total: number;
  ok: number;
  partial: number;
  nok: number;
  /** REQUIRED: NOK var · PLAN: Kısmen var · NOT_NEEDED: hepsi OK · IN_PROGRESS: eksik madde var */
  status: TrainingStatus;
}

/**
 * @param questions Formun soruları (etiketleriyle)
 * @param scores Madde → diğerlerinin 0–10 puanı; görünür puanı olmayan madde yer almaz
 */
export function computeTrainingNeeds(
  questions: Array<{ id: string; tags?: string[] }>,
  scores: ReadonlyMap<string, number>,
): TrainingNeed[] {
  const byName = new Map<string, Omit<TrainingNeed, "name" | "status">>();
  for (const q of questions) {
    for (const tag of q.tags ?? []) {
      if (!tag.startsWith(TRAINING_TAG_PREFIX)) continue;
      const name = tag.slice(TRAINING_TAG_PREFIX.length);
      const row = byName.get(name) ?? { total: 0, ok: 0, partial: 0, nok: 0 };
      row.total += 1;
      const score = scores.get(q.id);
      if (score !== undefined) {
        if (score >= 10) row.ok += 1;
        else if (score <= 0) row.nok += 1;
        else row.partial += 1;
      }
      byName.set(name, row);
    }
  }

  return [...byName]
    .filter(([, r]) => r.ok + r.partial + r.nok > 0)
    .map(([name, r]) => ({
      name,
      ...r,
      status: r.nok > 0 ? "REQUIRED" : r.partial > 0 ? "PLAN" : r.ok === r.total ? "NOT_NEEDED" : "IN_PROGRESS",
    }));
}
