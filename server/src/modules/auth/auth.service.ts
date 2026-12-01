import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { randomUUID } from "node:crypto";
import { prisma } from "../../lib/prisma.js";
import { hashToken, tokenMatchesHash } from "../../lib/crypto.js";
import { JWT_REFRESH_SECRET } from "../../env.js";
import type { FastifyInstance } from "fastify";

export function refreshSecret(): string {
  return JWT_REFRESH_SECRET;
}

/**
 * Refresh token'ların SHA-256 özetleri kullanıcı kaydında virgülle ayrılmış
 * liste olarak tutulur; böylece aynı hesap birden fazla cihazda açık kalabilir.
 * En eski oturum, sınır aşılınca düşer. Çıkışta yalnızca ilgili token silinir.
 */
const MAX_ACTIVE_SESSIONS = 5;

function parseTokenHashes(stored: string | null | undefined): string[] {
  return stored ? stored.split(",").filter(Boolean) : [];
}

export function addRefreshTokenHash(stored: string | null | undefined, token: string): string {
  const hash = hashToken(token);
  return [hash, ...parseTokenHashes(stored).filter((h) => h !== hash)]
    .slice(0, MAX_ACTIVE_SESSIONS)
    .join(",");
}

export function hasRefreshTokenHash(stored: string | null | undefined, token: string): boolean {
  return parseTokenHashes(stored).some((h) => tokenMatchesHash(token, h));
}

export function removeRefreshTokenHash(
  stored: string | null | undefined,
  token: string,
): string | null {
  const hash = hashToken(token);
  const rest = parseTokenHashes(stored).filter((h) => h !== hash);
  return rest.length > 0 ? rest.join(",") : null;
}

/**
 * Token listesini iyimser kilitle günceller: okunan değer değişmediyse yazar,
 * değiştiyse (eşzamanlı giriş/çıkış) yeniden dener. Böylece aynı anda açılan iki
 * oturumdan biri sessizce düşmez.
 */
export async function updateUserRefreshTokens(
  userId: string,
  change: (stored: string | null) => string | null,
): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await prisma.user.findUnique({
      where: { id: userId },
      select: { refreshToken: true },
    });
    if (!current) return;
    const res = await prisma.user.updateMany({
      where: { id: userId, refreshToken: current.refreshToken },
      data: { refreshToken: change(current.refreshToken) },
    });
    if (res.count === 1) return;
  }
  throw new Error("REFRESH_TOKEN_UPDATE_CONFLICT");
}

export async function updatePersonnelRefreshTokens(
  personnelId: string,
  change: (stored: string | null) => string | null,
): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await prisma.personnel.findUnique({
      where: { id: personnelId },
      select: { portalRefreshToken: true },
    });
    if (!current) return;
    const res = await prisma.personnel.updateMany({
      where: { id: personnelId, portalRefreshToken: current.portalRefreshToken },
      data: { portalRefreshToken: change(current.portalRefreshToken) },
    });
    if (res.count === 1) return;
  }
  throw new Error("REFRESH_TOKEN_UPDATE_CONFLICT");
}

/** Portal access token ömrü (development.md §12.1: 60 dk oturum zaman aşımı) */
export const PORTAL_ACCESS_TTL = "1h";
const PORTAL_REFRESH_TTL_SEC = 60 * 60 * 24;

const BCRYPT_ROUNDS = 12;
/** Kayıtlı olmayan hesaplarda karşılaştırma süresini eşitlemek için (hiçbir şifreye karşılık gelmez) */
const DUMMY_PASSWORD_HASH = bcrypt.hashSync(randomUUID(), BCRYPT_ROUNDS);
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 60 dakika

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

export async function signTokens(
  fastify: FastifyInstance,
  payload: { sub: string; role: string; orgId: string },
  rememberMe = false
): Promise<TokenPair> {
  const accessToken = fastify.jwt.sign(payload, {
    expiresIn: process.env["JWT_EXPIRES_IN"] ?? "15m",
  });

  const refreshTtlSec = rememberMe
    ? 60 * 60 * 24 * 30
    : parseInt(process.env["JWT_REFRESH_EXPIRES_SEC"] ?? `${60 * 60 * 24 * 7}`, 10);

  // jwtid: aynı saniyede verilen token'lar da benzersiz olsun (oturum bazlı iptal için)
  const refreshToken = jwt.sign(
    { sub: payload.sub, type: "refresh" },
    refreshSecret(),
    { expiresIn: refreshTtlSec, jwtid: randomUUID() }
  );

  await updateUserRefreshTokens(payload.sub, (stored) =>
    addRefreshTokenHash(stored, refreshToken),
  );

  return { accessToken, refreshToken };
}

export async function adminLogin(
  fastify: FastifyInstance,
  email: string,
  password: string,
  rememberMe: boolean,
  /** Merkezi Bizmo.ID modunda yerel girişe izin verilen roller (yoksa herkes) */
  localLoginRoles?: readonly string[],
) {
  // E-posta yalnız kurum içinde benzersiz (@@unique([organizationId, email])): şifresi
  // eşleşen tek aktif hesap kabul edilir; birden fazla eşleşmede genel hata döner.
  const candidates = await prisma.user.findMany({
    where: { email: { equals: email.trim(), mode: "insensitive" }, deletedAt: null, isActive: true },
    include: { organization: true },
    orderBy: { id: "asc" },
    take: 10,
  });

  // Hesap yokken de bcrypt çalışır: yanıt süresinden e-postanın kayıtlı olup olmadığı anlaşılmasın
  if (candidates.length === 0) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    throw new Error("INVALID_CREDENTIALS");
  }

  let user: (typeof candidates)[number] | null = null;
  for (const candidate of candidates) {
    if (!(await bcrypt.compare(password, candidate.password))) continue;
    if (user) throw new Error("INVALID_CREDENTIALS");
    user = candidate;
  }
  if (!user) throw new Error("INVALID_CREDENTIALS");
  // Şifre doğrulandıktan sonra denetlenir: önce denetlemek hesabın rolünü sızdırırdı
  if (localLoginRoles && !localLoginRoles.includes(user.role)) {
    throw new Error("LOCAL_LOGIN_DISABLED");
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
  });

  const tokens = await signTokens(
    fastify,
    { sub: user.id, role: user.role, orgId: user.organizationId },
    rememberMe
  );

  return {
    tokens,
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      organizationId: user.organizationId,
      organization: { id: user.organization.id, name: user.organization.name },
    },
  };
}

/** Aynı sicilin eşleşebileceği en fazla kurum sayısı (her aday bir bcrypt karşılaştırması) */
const MAX_PORTAL_LOGIN_CANDIDATES = 5;

export async function portalLogin(
  fastify: FastifyInstance,
  employeeId: string,
  password: string
) {
  // Sicil numarası yalnız kurum içinde benzersiz (@@unique([organizationId, employeeId])),
  // aynı sicil başka kurumlarda da olabilir. Şifresi eşleşen tek kayıt kabul edilir; hiç
  // ya da birden fazla eşleşme varsa genel hata döner (kaydın hangi kurumda olduğu sızmaz).
  const candidates = await prisma.personnel.findMany({
    where: { employeeId, deletedAt: null, status: "ACTIVE", portalPasswordHash: { not: null } },
    select: {
      id: true,
      organizationId: true,
      employeeId: true,
      firstName: true,
      lastName: true,
      preferredLanguage: true,
      portalPasswordHash: true,
    },
    orderBy: { id: "asc" },
    // Her aday bir bcrypt karşılaştırması: üst sınır, tek istekte CPU tüketimini sınırlar
    take: MAX_PORTAL_LOGIN_CANDIDATES,
  });

  let personnel: (typeof candidates)[number] | null = null;
  for (const candidate of candidates) {
    if (!candidate.portalPasswordHash) continue;
    if (!(await bcrypt.compare(password, candidate.portalPasswordHash))) continue;
    if (personnel) throw new Error("INVALID_CREDENTIALS");
    personnel = candidate;
  }
  if (!personnel) throw new Error("INVALID_CREDENTIALS");

  return issuePortalSession(fastify, personnel);
}

/**
 * Doğrulanmış personel için portal oturumu açar (şifre ve SMS kodu girişi ortak):
 * access + refresh token üretir, refresh özetini kayda ekler, son girişi işler.
 */
export async function issuePortalSession(
  fastify: FastifyInstance,
  personnel: {
    id: string;
    organizationId: string;
    employeeId: string;
    firstName: string;
    lastName: string;
    preferredLanguage: string;
  },
) {
  await prisma.personnel.update({
    where: { id: personnel.id },
    data: { lastPortalLogin: new Date() },
  });

  const accessToken = fastify.jwt.sign(
    { sub: personnel.id, type: "portal", orgId: personnel.organizationId },
    { expiresIn: PORTAL_ACCESS_TTL }
  );

  const portalRefreshToken = jwt.sign(
    { sub: personnel.id, type: "portal_refresh" },
    refreshSecret(),
    { expiresIn: PORTAL_REFRESH_TTL_SEC, jwtid: randomUUID() }
  );

  await updatePersonnelRefreshTokens(personnel.id, (stored) =>
    addRefreshTokenHash(stored, portalRefreshToken),
  );

  return {
    accessToken,
    refreshToken: portalRefreshToken,
    personnel: {
      id: personnel.id,
      employeeId: personnel.employeeId,
      firstName: personnel.firstName,
      lastName: personnel.lastName,
      preferredLanguage: personnel.preferredLanguage,
    },
  };
}

export async function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

export async function createPasswordResetToken(
  userId?: string,
  personnelId?: string
): Promise<string> {
  const { randomBytes } = await import("crypto");
  const token = randomBytes(32).toString("hex");
  const tokenHash = hashToken(token);

  await prisma.passwordResetToken.create({
    data: {
      tokenHash,
      expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      adminUserId: userId,
      personnelId,
    },
  });

  return token;
}

export async function validateAndConsumeResetToken(token: string) {
  const tokenHash = hashToken(token);
  const record = await prisma.passwordResetToken.findUnique({
    where: { tokenHash },
  });

  if (!record || record.usedAt || record.expiresAt < new Date()) {
    throw new Error("INVALID_OR_EXPIRED_TOKEN");
  }

  // Aynı token'ın eşzamanlı iki istekte kullanılmasını engelle
  const consumed = await prisma.passwordResetToken.updateMany({
    where: { id: record.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (consumed.count !== 1) {
    throw new Error("INVALID_OR_EXPIRED_TOKEN");
  }

  return record;
}
