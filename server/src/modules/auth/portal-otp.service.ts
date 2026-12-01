import { createHash, createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { normalizeTrMobile } from "@ph/shared";
import { prisma } from "../../lib/prisma.js";
import { portalSessionWhere } from "../../lib/portal-sessions.js";
import { sendSms } from "../../lib/iletimerkezi.js";
import { JWT_REFRESH_SECRET } from "../../env.js";
import { issuePortalSession } from "./auth.service.js";

/**
 * SMS ile şifresiz portal girişi: personel sicil numarasını girer, kayıtlı cep
 * telefonuna 6 haneli tek kullanımlık kod gider, kodla oturum açılır.
 *
 * Yalnız aktif bir değerlendirmeye atanmış (portalda erişebileceği oturumu olan),
 * aktif ve geçerli TR cep numarası kayıtlı personel kod alabilir.
 *
 * Kayıt sızdırmama: kod isteğine, sicil uygun olsun olmasın aynı yanıt döner (maskeli
 * telefon yok); uygun olmayan sicil için bekleme süresi ve gönderim sınırları bellekte
 * taklit edilir. Doğrulamada hatalı / süresi dolmuş / kilitli kod ayrımı yapılmaz.
 */

export const OTP_TTL_SEC = 5 * 60;
export const OTP_RESEND_COOLDOWN_SEC = 60;
export const OTP_MAX_ATTEMPTS = 5;
/** Personel ve telefon başına gönderim üst sınırları (SMS bombardımanı / maliyet) */
const OTP_LIMITS = [
  { windowSec: 60 * 60, max: 5 },
  { windowSec: 24 * 60 * 60, max: 10 },
] as const;

function positiveIntEnv(name: string, fallback: number): number {
  const n = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/**
 * Kurum başına gönderim üst sınırları: çok sayıda IP'den farklı sicillere istek atılarak
 * SMS faturasının şişirilmesini durdurur. Toplu değerlendirme sabahlarına yetecek kadar
 * yüksek tutulmalı (OTP_ORG_HOURLY_MAX / OTP_ORG_DAILY_MAX).
 */
const ORG_LIMITS = [
  { windowSec: 60 * 60, max: positiveIntEnv("OTP_ORG_HOURLY_MAX", 300) },
  { windowSec: 24 * 60 * 60, max: positiveIntEnv("OTP_ORG_DAILY_MAX", 1500) },
] as const;

/**
 * Uygun olmayan siciller için bekleme ve sınır taklidi (bellekte). Yanıtlar gerçek bir
 * gönderimle aynı akışı izler; böylece tekrar isteyerek de kayıt varlığı anlaşılmaz.
 * Süreç yeniden başlarsa sıfırlanır; bu yalnız taklidi etkiler, gerçek sınırlar veritabanında.
 */
const DECOY_MAX_KEYS = 10_000;
const decoyRequests = new Map<string, number[]>();

function decoyKey(employeeId: string): string {
  return employeeId.trim().toLocaleUpperCase("tr");
}

export function decoyRequest(employeeId: string, now: Date): OtpRequestResult {
  const key = decoyKey(employeeId);
  const longest = Math.max(...OTP_LIMITS.map((l) => l.windowSec)) * 1000;
  const times = (decoyRequests.get(key) ?? []).filter((t) => now.getTime() - t < longest);

  const last = times[times.length - 1];
  if (last !== undefined) {
    const resendAt = new Date(last + OTP_RESEND_COOLDOWN_SEC * 1000);
    if (resendAt > now) {
      return {
        kind: "sent",
        expiresInSec: secondsUntil(new Date(last + OTP_TTL_SEC * 1000), now),
        resendInSec: secondsUntil(resendAt, now),
      };
    }
  }
  for (const { windowSec, max } of OTP_LIMITS) {
    const inWindow = times.filter((t) => now.getTime() - t < windowSec * 1000);
    if (inWindow.length >= max) {
      return { kind: "limited", retryAfterSec: secondsUntil(new Date(inWindow[0]! + windowSec * 1000), now) };
    }
  }

  times.push(now.getTime());
  if (!decoyRequests.has(key) && decoyRequests.size >= DECOY_MAX_KEYS) {
    // En eski anahtar düşer: bellek sınırsız büyümez
    const oldest = decoyRequests.keys().next().value;
    if (oldest !== undefined) decoyRequests.delete(oldest);
  }
  decoyRequests.set(key, times);
  return { kind: "sent", expiresInSec: OTP_TTL_SEC, resendInSec: OTP_RESEND_COOLDOWN_SEC };
}

/** Yalnız testler için */
export function resetOtpDecoysForTest() {
  decoyRequests.clear();
}

/**
 * Kodun kendisi saklanmaz: kayıt kimliğiyle tuzlanmış HMAC özeti tutulur. 6 haneli
 * kodun düz SHA-256'sı veritabanı sızıntısında anında çözülebileceği için sunucu
 * anahtarı gerekir (refresh anahtarından amaç etiketiyle türetilir).
 */
const OTP_HMAC_KEY = createHash("sha256").update(`portal-login-otp:${JWT_REFRESH_SECRET}`).digest();

function hashCode(otpId: string, code: string): string {
  return createHmac("sha256", OTP_HMAC_KEY).update(`${otpId}:${code}`).digest("hex");
}

function codeMatches(otpId: string, code: string, storedHash: string): boolean {
  const a = Buffer.from(hashCode(otpId, code), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Türkçe karakter yok: ı/ş gibi harfler mesajı Unicode'a çevirip tek SMS'i 160'tan 70 karaktere düşürür */
function otpMessage(code: string): string {
  return `Bizmo.Atlas giris kodunuz: ${code}. Kod 5 dakika gecerlidir, kimseyle paylasmayin.`;
}

const secondsUntil = (date: Date, now: Date) => Math.max(1, Math.ceil((date.getTime() - now.getTime()) / 1000));

type OtpCandidate = {
  id: string;
  organizationId: string;
  employeeId: string;
  firstName: string;
  lastName: string;
  preferredLanguage: string;
  phone: string;
};

/**
 * Sicil numarasına göre kod alabilecek personeli bulur. Uygun kişi yoksa (kayıt yok,
 * pasif, telefonu yok/geçersiz, aktif ataması yok) ya da sicil numarası birden fazla
 * kurumda uygun kişiye denk geliyorsa `null` döner; çağıran tek bir genel yanıt verir.
 */
async function findOtpCandidate(employeeId: string, now: Date): Promise<OtpCandidate | null> {
  const people = await prisma.personnel.findMany({
    where: {
      employeeId: { equals: employeeId.trim(), mode: "insensitive" },
      deletedAt: null,
      status: "ACTIVE",
    },
    select: {
      id: true,
      organizationId: true,
      employeeId: true,
      firstName: true,
      lastName: true,
      preferredLanguage: true,
      phone: true,
    },
    take: 5,
  });

  const eligible: OtpCandidate[] = [];
  for (const p of people) {
    const phone = normalizeTrMobile(p.phone);
    if (!phone) continue;
    const session = await prisma.assessmentSession.findFirst({
      where: portalSessionWhere(p.id, now),
      select: { id: true },
    });
    if (session) eligible.push({ ...p, phone });
  }
  return eligible.length === 1 ? eligible[0]! : null;
}

export type OtpRequestResult =
  /** Gerçek gönderim, geçerli kodun hatırlatması ya da uygun olmayan sicil: dışarıdan ayırt edilmez */
  | { kind: "sent"; expiresInSec: number; resendInSec: number }
  | { kind: "limited"; retryAfterSec: number }
  /** Kurumun saatlik/günlük SMS sınırı doldu */
  | { kind: "org_limited"; retryAfterSec: number };

/**
 * Kod üretir ve SMS'i arka planda gönderir. Bekleme süresi içindeki ikinci istekte yeni SMS
 * gönderilmez; aynı biçimde kalan süreler döner (sayfa yenilense de kalınan yerden
 * devam edilir). Sağlayıcı hatası yanıtı etkilemez: kayıt silinir ve loglanır.
 */
export async function requestPortalOtp(
  employeeId: string,
  ipAddress: string | null,
  log?: OtpLogger,
): Promise<OtpRequestResult> {
  const now = new Date();
  const candidate = await findOtpCandidate(employeeId, now);
  if (!candidate) return decoyRequest(employeeId, now);

  const otpId = randomUUID();
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");

  // Aynı personel için eşzamanlı iki istek iki SMS göndermesin: denetim + kayıt tek kilit altında
  const decision = await prisma.$transaction(async (tx): Promise<OtpRequestResult | null> => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${`portal-otp:${candidate.id}`}))`;

    const latest = await tx.portalLoginOtp.findFirst({
      where: { personnelId: candidate.id },
      orderBy: { createdAt: "desc" },
    });
    if (latest) {
      const resendAt = new Date(latest.createdAt.getTime() + OTP_RESEND_COOLDOWN_SEC * 1000);
      if (resendAt > now) {
        const stillUsable =
          !latest.consumedAt &&
          latest.expiresAt > now &&
          latest.attempts < OTP_MAX_ATTEMPTS &&
          latest.phone === candidate.phone;
        // Bekleme süresinde yeni SMS yok; yanıt ilk gönderimle aynı biçimde (geçerli kod
        // yoksa da: kilitli ya da tüketilmiş kodun varlığı dışarıdan anlaşılmasın)
        return {
          kind: "sent",
          expiresInSec: stillUsable ? secondsUntil(latest.expiresAt, now) : secondsUntil(resendAt, now),
          resendInSec: secondsUntil(resendAt, now),
        };
      }
    }

    for (const { windowSec, max } of OTP_LIMITS) {
      const since = new Date(now.getTime() - windowSec * 1000);
      for (const where of [
        { personnelId: candidate.id, createdAt: { gt: since } },
        { phone: candidate.phone, createdAt: { gt: since } },
      ]) {
        const recent = await tx.portalLoginOtp.findMany({
          where,
          orderBy: { createdAt: "desc" },
          take: max,
          select: { createdAt: true },
        });
        if (recent.length >= max) {
          // En eski kayıt pencereden çıkınca yeni kod istenebilir
          const oldest = recent[recent.length - 1]!.createdAt;
          return { kind: "limited", retryAfterSec: secondsUntil(new Date(oldest.getTime() + windowSec * 1000), now) };
        }
      }
    }

    // Kurum geneli sınır (tüm personelin gönderimleri)
    for (const { windowSec, max } of ORG_LIMITS) {
      const since = new Date(now.getTime() - windowSec * 1000);
      const recent = await tx.portalLoginOtp.findMany({
        where: { personnel: { organizationId: candidate.organizationId }, createdAt: { gt: since } },
        orderBy: { createdAt: "desc" },
        take: max,
        select: { createdAt: true },
      });
      if (recent.length >= max) {
        const oldest = recent[recent.length - 1]!.createdAt;
        return {
          kind: "org_limited",
          retryAfterSec: secondsUntil(new Date(oldest.getTime() + windowSec * 1000), now),
        };
      }
    }

    await tx.portalLoginOtp.create({
      data: {
        id: otpId,
        personnelId: candidate.id,
        codeHash: hashCode(otpId, code),
        phone: candidate.phone,
        expiresAt: new Date(now.getTime() + OTP_TTL_SEC * 1000),
        ipAddress,
      },
    });
    return null;
  });
  if (decision) return decision;

  // SMS yanıttan sonra, arka planda gönderilir: yanıt süresi ve sağlayıcı hatası, uygun
  // olmayan sicile verilen yanıttan ayırt edilemez. Gönderilemezse kayıt silinir (kod
  // kullanılamaz, bekleme süresini ve sınırları doldurmaz); kişi hemen yeniden isteyebilir.
  void deliverOtp(otpId, candidate.phone, code, log);

  return { kind: "sent", expiresInSec: OTP_TTL_SEC, resendInSec: OTP_RESEND_COOLDOWN_SEC };
}

/** Numara ve kod log'a yazılmaz; yalnız sağlayıcının durum kodu */
export type OtpLogger = { error: (obj: Record<string, unknown>, msg: string) => void };

async function deliverOtp(otpId: string, phone: string, code: string, log: OtpLogger | undefined) {
  try {
    const { orderId } = await sendSms(phone, otpMessage(code));
    await prisma.portalLoginOtp.update({ where: { id: otpId }, data: { providerOrderId: orderId } });
  } catch (err) {
    await prisma.portalLoginOtp.delete({ where: { id: otpId } }).catch(() => undefined);
    const e = err as { providerCode?: string | null; message?: string };
    log?.error(
      { providerCode: e.providerCode ?? null, providerMessage: e.message ?? String(err) },
      "portal OTP SMS gönderilemedi",
    );
  }
}

/**
 * Hatalı, süresi dolmuş, kilitli ya da hiç gönderilmemiş kod aynı sonucu verir: kalan
 * deneme sayısı da söylenmez (kayıtlı sicilde azalır, kayıtsızda azalmazdı).
 */
export type OtpVerifyResult =
  | { kind: "ok"; session: Awaited<ReturnType<typeof issuePortalSession>> }
  | { kind: "invalid" };

/**
 * Kodu doğrular; doğruysa kodu tüketip portal oturumu açar. Yalnız son gönderilen kod
 * geçerlidir; yeni kod istenince öncekiler kullanılamaz. Telefon numarası kod
 * gönderildikten sonra değiştiyse (ör. kayıp telefon) kod geçersiz sayılır.
 */
export async function verifyPortalOtp(
  fastify: FastifyInstance,
  employeeId: string,
  code: string,
): Promise<OtpVerifyResult> {
  const now = new Date();
  const candidate = await findOtpCandidate(employeeId, now);
  if (!candidate) return { kind: "invalid" };

  const otp = await prisma.portalLoginOtp.findFirst({
    where: { personnelId: candidate.id },
    orderBy: { createdAt: "desc" },
  });
  if (!otp || otp.consumedAt || otp.expiresAt <= now || otp.phone !== candidate.phone) {
    return { kind: "invalid" };
  }
  if (otp.attempts >= OTP_MAX_ATTEMPTS) return { kind: "invalid" };

  // Deneme hakkı karşılaştırmadan önce düşülür: eşzamanlı istekler sınırı aşamaz
  const counted = await prisma.portalLoginOtp.updateMany({
    where: { id: otp.id, consumedAt: null, attempts: { lt: OTP_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count !== 1) return { kind: "invalid" };

  if (!codeMatches(otp.id, code, otp.codeHash)) {
    return { kind: "invalid" };
  }

  // Tek kullanımlık: aynı kodla eşzamanlı ikinci giriş açılmaz
  const consumed = await prisma.portalLoginOtp.updateMany({
    where: { id: otp.id, consumedAt: null },
    data: { consumedAt: now },
  });
  if (consumed.count !== 1) return { kind: "invalid" };

  return { kind: "ok", session: await issuePortalSession(fastify, candidate) };
}
