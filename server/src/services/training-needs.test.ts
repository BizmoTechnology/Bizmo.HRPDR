import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { computeTrainingNeeds } from "./training-needs.js";

const q = (id: string, training?: string) => ({ id, tags: training ? [`egitim:${training}`] : ["rol:cnc"] });

describe("eğitim ihtiyacı", () => {
  const questions = [q("1", "A"), q("2", "A"), q("3", "B"), q("4", "C"), q("5", "C"), q("6", "D"), q("7")];

  it("NOK → zorunlu, Kısmen → planla, hepsi OK → gerekmiyor, eksik → sürüyor", () => {
    const needs = computeTrainingNeeds(
      questions,
      new Map([["1", 0], ["2", 5], ["3", 5], ["4", 10], ["6", 10], ["7", 0]]),
    );
    assert.deepEqual(
      needs.map((n) => [n.name, n.status]),
      [["A", "REQUIRED"], ["B", "PLAN"], ["C", "IN_PROGRESS"], ["D", "NOT_NEEDED"]],
    );
    assert.deepEqual(needs[0], { name: "A", total: 2, ok: 0, partial: 1, nok: 1, status: "REQUIRED" });
  });

  it("değerlendirilmemiş eğitim ve etiketsiz eski form listelenmez", () => {
    assert.deepEqual(computeTrainingNeeds(questions, new Map()), []);
    assert.deepEqual(computeTrainingNeeds([{ id: "1" }], new Map([["1", 0]])), []);
  });
});
