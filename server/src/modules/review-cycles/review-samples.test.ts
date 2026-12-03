import assert from "node:assert/strict";
import { test } from "node:test";
import { sampleAnswer } from "./review-samples.service.js";

const q = { type: "MULTIPLE_CHOICE" as const, options: { A: "OK", B: "NOK" } };

test("yazılan madde kendi cevabını ve notunu, diğerleri OK alır", () => {
  assert.deepEqual(sampleAnswer(q, 2, { 2: { choice: "B", note: "not" } }), { choiceKey: "B", textAnswer: "not" });
  assert.deepEqual(sampleAnswer(q, 1, {}), { choiceKey: "A", textAnswer: null });
});

test("İK formu değiştirdiyse geçersiz seçenek yazılmaz", () => {
  assert.equal(sampleAnswer(q, 1, { 1: { choice: "C" } })?.choiceKey, "A");
  assert.equal(sampleAnswer({ type: "OPEN_ENDED", options: null }, 1, {}), null);
});
