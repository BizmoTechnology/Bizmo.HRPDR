import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { combineTrainingMatrix, type FormNeeds, type TrainingRecord } from "./training-matrix.js";

const form = (name: string, evaluatedAt: string, ok: number, partial: number, nok: number): FormNeeds => ({
  form: name,
  evaluatedAt,
  trainings: [{ name: "Ölçme", total: ok + partial + nok, ok, partial, nok, status: "REQUIRED" }],
});
const done = (completedAt: string): TrainingRecord => ({
  name: "Ölçme", status: "COMPLETED", trainer: null, plannedAt: null, completedAt, note: null,
});
const need = (forms: FormNeeds[], records: TrainingRecord[] = []) => combineTrainingMatrix(forms, records)[0]?.need;

describe("eğitim matrisi", () => {
  it("seviye formlarını eğitim bazında toplar", () => {
    const [row] = combineTrainingMatrix([form("S1-2", "2026-01-10", 1, 1, 0), form("S3", "2026-02-10", 0, 0, 1)], []);
    assert.deepEqual([row!.total, row!.ok, row!.partial, row!.nok, row!.need], [3, 1, 1, 1, "REQUIRED"]);
    assert.equal(need([form("S1-2", "2026-01-10", 1, 1, 0)]), "PLAN");
    assert.equal(need([form("S1-2", "2026-01-10", 2, 0, 0)]), "NOT_NEEDED");
  });

  it("eğitim tamamlanınca yeniden değerlendirme ister; sonra yine NOK çıkarsa eğitim yine zorunludur", () => {
    assert.equal(need([form("S1-2", "2026-01-10", 1, 0, 1)], [done("2026-01-20")]), "REASSESS");
    assert.equal(need([form("S1-2", "2026-02-10", 1, 0, 1)], [done("2026-01-20")]), "REQUIRED");
  });

  it("başka formdaki yeni OK sonucu, eksik maddenin yeniden değerlendirilmesi sayılmaz", () => {
    assert.equal(
      need([form("S1-2", "2026-01-10", 1, 0, 1), form("S3", "2026-03-10", 1, 0, 0)], [done("2026-01-20")]),
      "REASSESS",
    );
  });

  it("ölçümü kalmayan takip kaydı listede kalır", () => {
    assert.equal(need([], [done("2026-01-20")]), null);
    assert.equal(combineTrainingMatrix([], [done("2026-01-20")]).length, 1);
  });
});
