import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Bizmo.HelpDesk bağlantı ayarları (yalnız sunucuda; tarayıcıya gitmez).
 *
 *   HELPDESK_URL          HelpDesk API kökü (ör. https://helpdesk.bizmo.work)
 *   HELPDESK_KEY          `ingest` kapsamlı ürün anahtarı (hdk_…); Destek Merkezi › Ürünler › Bizmo.Atlas › Entegrasyon
 *   HELPDESK_PUBLIC_URL   Talep bağlantıları için Destek Merkezi adresi (boşsa HELPDESK_URL)
 *   HELPDESK_ENVIRONMENT  Talepte görünen ortam adı (boşsa NODE_ENV'den: prod / development / test)
 *   APP_VERSION           Talepte görünen sürüm (boşsa server/package.json sürümü)
 *
 * URL ya da anahtar boşsa özellik kapalıdır: uçlar 503 HELPDESK_DISABLED döner, arayüz bunu anlatır.
 */
export interface HelpdeskConfig {
  enabled: boolean;
  baseUrl: string | null;
  apiKey: string | null;
  publicUrl: string | null;
  environment: string;
  version: string;
  /** Kapalıysa nedeni (günlüğe yazılır; arayüze gitmez) */
  problems: string[];
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** src/modules/helpdesk ve dist/modules/helpdesk'ten üç üst klasör: server/package.json */
function packageVersion(): string {
  try {
    const raw = fs.readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8");
    const v = (JSON.parse(raw) as { version?: unknown }).version;
    return typeof v === "string" && v ? v : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function cleanUrl(value: string | undefined): { url: string | null; problem?: string } {
  const v = value?.trim();
  if (!v) return { url: null };
  try {
    const u = new URL(v);
    if (u.protocol !== "https:" && u.protocol !== "http:") return { url: null, problem: "HELPDESK_URL http(s) olmalı" };
    return { url: v.replace(/\/+$/, "") };
  } catch {
    return { url: null, problem: "HELPDESK_URL geçerli bir adres değil" };
  }
}

export function helpdeskConfig(env: NodeJS.ProcessEnv = process.env): HelpdeskConfig {
  const problems: string[] = [];
  const base = cleanUrl(env["HELPDESK_URL"]);
  if (base.problem) problems.push(base.problem);
  else if (!base.url) problems.push("HELPDESK_URL tanımlı değil");
  const apiKey = env["HELPDESK_KEY"]?.trim() || null;
  if (!apiKey) problems.push("HELPDESK_KEY tanımlı değil");

  const pub = cleanUrl(env["HELPDESK_PUBLIC_URL"]);
  const nodeEnv = env["NODE_ENV"] ?? "";
  const environment =
    env["HELPDESK_ENVIRONMENT"]?.trim() || (nodeEnv === "production" ? "prod" : nodeEnv || "development");

  return {
    enabled: problems.length === 0,
    baseUrl: base.url,
    apiKey,
    publicUrl: pub.url ?? base.url,
    environment: environment.slice(0, 60),
    version: (env["APP_VERSION"]?.trim() || packageVersion()).slice(0, 60),
    problems,
  };
}
