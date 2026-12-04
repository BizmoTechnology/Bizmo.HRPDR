import { jwtVerify, type JWTPayload } from "jose";
import type { BizmoIdConfig } from "../bizmo-id/config.js";
import { ALLOWED_ALGS, getProvider, type IdClaims } from "../bizmo-id/oidc.js";

/**
 * Bizmo.OS çerçevesinde oturum devri (Bizmo.OS API-Guide §2.4 "auth.handoff.request", docs/BIZMO_OS.md).
 *
 * Çatı os.bizmo.works'te, Atlas bizmo.work'te: farklı sitedir, Atlas'ın SameSite=Strict yenileme çerezi çerçevede
 * gönderilmez. Bu yüzden çerçevedeki panel oturumu çerezle değil, çatının Bizmo.ID imzalı devriyle kurar:
 *  1. Çerçeve rastgele bir nonce üretir, çatıya `auth.handoff.request { nonce }` gönderir.
 *  2. Çatı (Bizmo.OS BFF) kullanıcının token'ını `bizmo-atlas` audience'ına çevirir ve
 *     POST /integ/v1/session-handoffs { nonce, topOrigin } çağırır. Atlas tek kullanımlık, 60 sn'lik bir kod döner.
 *  3. Çatı kodu yalnız çerçevenin kökenine iletir; çerçeve kodu nonce ile birlikte kendi kökeninde bozdurur
 *     (POST /api/auth/handoff/redeem). Kod nonce'a bağlıdır: başka bir çerçeveye ya da sekmeye verilemez.
 */

/** Çatının ürettiği nonce biçimi (Bizmo.OS session-handoff.ts NONCE_RE ile aynı) */
export const NONCE_RE = /^[A-Za-z0-9_-]{16,100}$/;
export const OS_HANDOFF_TTL_SEC = 60;

/**
 * OS_ORIGINS: Atlas'ı çerçeveleyebilen Bizmo.OS kökenleri (web'in frame-ancestors listesiyle aynı değer).
 * Yalnız https; geliştirmede localhost http. Boşsa çerçeve devri kapalıdır.
 */
export function osOrigins(raw = process.env["OS_ORIGINS"] ?? ""): string[] {
  const out = new Set<string>();
  for (const item of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    try {
      const u = new URL(item);
      const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
      if (u.protocol === "https:" || (local && u.protocol === "http:")) out.add(u.origin);
    } catch {
      // geçersiz köken yok sayılır
    }
  }
  return [...out];
}

/** Devir isteyebilecek Bizmo.ID istemcileri (token'daki azp). Varsayılan yalnız Bizmo.OS. */
export function handoffClients(raw = process.env["OS_HANDOFF_CLIENTS"] ?? ""): string[] {
  const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
  return list.length ? list : ["bizmo-os"];
}

/** topOrigin izinli bir çatı kökeni mi? Karşılaştırma köken düzeyinde yapılır (yol, sorgu yok sayılır). */
export function allowedTopOrigin(topOrigin: unknown, origins: string[]): string | null {
  if (typeof topOrigin !== "string" || topOrigin.length > 300) return null;
  try {
    const o = new URL(topOrigin).origin;
    return origins.includes(o) ? o : null;
  } catch {
    return null;
  }
}

export class OsHandoffError extends Error {
  constructor(
    public readonly status: 401 | 403,
    public readonly code: "UNAUTHORIZED" | "CLIENT_NOT_ALLOWED",
    message: string,
  ) {
    super(message);
  }
}

/**
 * Çatının gönderdiği Bearer token: Bizmo.ID imzası, issuer, audience = Atlas istemcisi ve azp = izinli çatı istemcisi.
 * Atlas'ın kendi verifyAccessToken'ı azp = Atlas ister; burada token çatıya verilmiş ve Atlas'a çevrilmiştir.
 */
export async function verifyOsBearer(
  cfg: BizmoIdConfig,
  token: string,
  clients: string[],
): Promise<IdClaims> {
  const { doc, keys } = await getProvider(cfg);
  let payload: JWTPayload;
  try {
    ({ payload } = await jwtVerify(token, keys, {
      issuer: doc.issuer,
      audience: cfg.clientId,
      algorithms: ALLOWED_ALGS,
      clockTolerance: 30,
      requiredClaims: ["sub", "exp"],
    }));
  } catch {
    throw new OsHandoffError(401, "UNAUTHORIZED", "Token doğrulanamadı");
  }
  const azp = typeof payload["azp"] === "string" ? payload["azp"] : "";
  if (!clients.includes(azp)) {
    throw new OsHandoffError(403, "CLIENT_NOT_ALLOWED", "Bu uygulama Atlas oturumu devredemez");
  }
  if (typeof payload.sub !== "string" || !payload.sub) throw new OsHandoffError(401, "UNAUTHORIZED", "sub yok");
  return payload as IdClaims;
}
