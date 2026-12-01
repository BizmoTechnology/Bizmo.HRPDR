import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decoyRequest,
  OTP_RESEND_COOLDOWN_SEC,
  OTP_TTL_SEC,
  resetOtpDecoysForTest,
} from "./portal-otp.service.js";

const at = (sec: number) => new Date(Date.UTC(2026, 11, 1, 8, 0, 0) + sec * 1000);

test("kayıtsız sicil: ilk istek gerçek gönderimle aynı yanıtı verir", () => {
  resetOtpDecoysForTest();
  assert.deepEqual(decoyRequest("X123", at(0)), {
    kind: "sent",
    expiresInSec: OTP_TTL_SEC,
    resendInSec: OTP_RESEND_COOLDOWN_SEC,
  });
});

test("kayıtsız sicil: bekleme süresinde geri sayım gerçek akıştaki gibi azalır", () => {
  resetOtpDecoysForTest();
  decoyRequest("X123", at(0));
  assert.deepEqual(decoyRequest("x123 ", at(20)), {
    kind: "sent",
    expiresInSec: OTP_TTL_SEC - 20,
    resendInSec: OTP_RESEND_COOLDOWN_SEC - 20,
  });
});

test("kayıtsız sicil: saatlik sınır gerçek akıştaki gibi 6. istekte devreye girer", () => {
  resetOtpDecoysForTest();
  for (let i = 0; i < 5; i++) {
    const r = decoyRequest("X123", at(i * (OTP_RESEND_COOLDOWN_SEC + 1)));
    assert.equal(r.kind, "sent");
    if (r.kind === "sent") assert.equal(r.resendInSec, OTP_RESEND_COOLDOWN_SEC);
  }
  const sixth = decoyRequest("X123", at(5 * (OTP_RESEND_COOLDOWN_SEC + 1)));
  assert.equal(sixth.kind, "limited");
});
