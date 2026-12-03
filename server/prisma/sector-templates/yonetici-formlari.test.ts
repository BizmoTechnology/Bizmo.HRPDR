import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { questionScoringIssue } from "../../src/lib/question-scoring.js";
import { computeOverallScore, computeScaleScores, dimensionWeightMap } from "../../src/services/scoring.service.js";
import { MANAGER_FORM_TEMPLATES, templateQuestionFields, templateQuestionId } from "./index.js";
import { MANAGER_FORM_TAG } from "./yonetici-formlari.js";

const trainingsOf = (slug: string) => {
  const counts: Record<string, number> = {};
  for (const q of MANAGER_FORM_TEMPLATES.find((t) => t.slug === slug)!.questions)
    for (const tag of q.tags) if (tag.startsWith("egitim:")) counts[tag.slice(7)] = (counts[tag.slice(7)] ?? 0) + 1;
  return counts;
};

describe("yönetici formları", () => {
  it("madde sayıları kaynak formlarla aynı (+1 sonuç sorusu)", () => {
    assert.deepEqual(
      MANAGER_FORM_TEMPLATES.map((t) => [t.slug, t.questions.length]),
      [["form-cnc-seviye-1-2", 23], ["form-cnc-seviye-3", 13], ["form-cnc-seviye-4", 13], ["form-etik-disiplin", 16]],
    );
  });

  it("eğitim eşlemesi Eğitim Matrisi'ndeki madde sayılarını verir", () => {
    const total: Record<string, number> = {};
    for (const t of MANAGER_FORM_TEMPLATES)
      for (const [name, n] of Object.entries(trainingsOf(t.slug))) total[name] = (total[name] ?? 0) + n;
    assert.deepEqual(total, {
      "İş Sağlığı ve Güvenliği": 1,
      "Tezgâh Tanıma, Kullanım ve Temel Bakım": 3,
      "Parça Bağlama, Ayna Ayağı ve Fikstür": 6,
      "Ölçme ve Kontrol (Kumpas, Mikrometre, Komparatör, CMM)": 4,
      "Teknik Resim Okuma": 2,
      "CNC Program ve Offset": 5,
      "Takım ve Insert Bilgisi": 7,
      "Work Sıfırı ve Setup": 3,
      "Kesme Parametreleri ve Optimizasyon": 3,
      "Problem Çözme, Hata ve Proses Analizi": 3,
      "Tezgâh İleri Fonksiyonlar ve Arıza Bildirimi": 2,
      "İşleme Planlama ve Strateji": 3,
      "Malzeme Bilgisi ve İşlenebilirlik": 1,
      "Liderlik ve Ekip Yönetimi": 2,
    });
  });

  for (const t of MANAGER_FORM_TEMPLATES) {
    it(`${t.name}: geçerli alanlar, ağırlık 100, hepsi OK → 10, hepsi NOK → 0`, () => {
      assert.equal(Object.values(t.weights).reduce((a, b) => a + b, 0), 100);
      const questions = t.questions.map((q) => ({ id: templateQuestionId(t, q, "org"), ...templateQuestionFields(t, q) }));
      assert.equal(new Set(questions.map((q) => q.id)).size, questions.length);
      for (const q of questions) {
        assert.equal(questionScoringIssue(q.type, q.scoring, q.options), null, q.id);
        assert.ok(q.tags.includes(MANAGER_FORM_TAG));
        for (const tag of q.tags) assert.ok(tag.length <= 100, tag);
      }
      const overall = (pick: (keys: string[]) => string) =>
        computeOverallScore(
          computeScaleScores(
            questions,
            questions.map((q) => ({ questionId: q.id, scaleValue: null, choiceKey: pick(Object.keys(q.options!)) })),
          ),
          dimensionWeightMap(t.weights),
        );
      assert.equal(overall((k) => k[0]!), 10);
      assert.equal(overall((k) => k[k.length - 1]!), 0);
    });
  }
});
