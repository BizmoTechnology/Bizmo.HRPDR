/**
 * Bizmo.HelpDesk destek talebi uçları (veritabanı ve ağ gerektirmez).
 * Çalıştırma: npm test -w server
 *
 * HelpDesk'e giden istekler sahte bir fetch ile yakalanır; Taleplerim izi bellek içinde tutulur.
 * Kimlik doğrulama, isteğin `x-test-sub` başlığından kişiyi kuran bir taklitle yapılır.
 */
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import { registerErrorHandlers } from "../../plugins/error-handler.js";
import helpdeskRoutes from "./helpdesk.routes.js";
import { helpdeskConfig, type HelpdeskConfig } from "./config.js";
import { requesterFor, sanitizeDiagnostics, sanitizePagePath, statusView, type HelpdeskIdentity } from "./helpdesk.service.js";
import type { HelpdeskStore, HelpdeskTicketRow } from "./helpdesk.store.js";

const KEY = "hdk_atlas_test_" + "x".repeat(24);
const BASE = "http://helpdesk.test";

const ENABLED: HelpdeskConfig = {
  enabled: true,
  baseUrl: BASE,
  apiKey: KEY,
  publicUrl: "https://helpdesk.example",
  environment: "test",
  version: "1.2.3",
  problems: [],
};
const DISABLED: HelpdeskConfig = { ...ENABLED, enabled: false, baseUrl: null, apiKey: null, problems: ["HELPDESK_URL tanımlı değil"] };

const PEOPLE: Record<string, HelpdeskIdentity> = {
  u1: {
    kind: "USER",
    id: "u1",
    organizationId: "org1",
    organizationSlug: "acme",
    name: "Ayşe Yılmaz",
    email: "ayse@acme.test",
    role: "HR_MANAGER",
    externalId: null,
    externalProvider: null,
  },
  u2: {
    kind: "USER",
    id: "u2",
    organizationId: "org1",
    organizationSlug: "acme",
    name: "Mehmet Kaya",
    email: "mehmet@acme.test",
    role: "ADMIN",
    externalId: "6f1c2d3e-bizmo-id-sub",
    externalProvider: "bizmo-id",
  },
  p1: {
    kind: "PERSONNEL",
    id: "p1",
    organizationId: "org1",
    organizationSlug: "acme",
    name: "Can Demir",
    email: "can@acme.test",
    externalId: null,
    externalProvider: null,
  },
};

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown> | null;
}

type Handler = (call: Call, attempt: number) => Response | Promise<Response>;

function json(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
}

function mockFetch(handler: Handler) {
  const calls: Call[] = [];
  const fn = (async (input: Parameters<typeof fetch>[0] | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: { ...(init?.headers as Record<string, string>) },
      body: typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : null,
    };
    calls.push(call);
    return handler(call, calls.length);
  }) as typeof fetch;
  return { fn, calls };
}

function memoryStore(seed: (HelpdeskTicketRow & { requesterId: string; requesterKind: string; organizationId: string })[] = []) {
  const rows = [...seed];
  const store: HelpdeskStore = {
    async record(t) {
      const found = rows.find((r) => r.code === t.code);
      if (found) found.status = t.status;
      else rows.push({ ...t, createdAt: new Date() });
    },
    async listMine(q) {
      return rows
        .filter((r) => r.organizationId === q.organizationId && r.requesterKind === q.requesterKind && r.requesterId === q.requesterId)
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, q.limit)
        .map((r) => ({ ...r }));
    },
    async updateStatus(code, status) {
      const r = rows.find((x) => x.code === code);
      if (r) r.status = status;
    },
  };
  return { store, rows };
}

async function buildApp(opts: { config?: HelpdeskConfig; handler?: Handler; store?: HelpdeskStore } = {}) {
  const app = Fastify();
  registerErrorHandlers(app);
  const fetchMock = mockFetch(opts.handler ?? (() => json(202, { id: "t1", code: "DST-2026-00001", status: "new", url: "/tickets/DST-2026-00001" })));
  const mem = memoryStore();
  const store = opts.store ?? mem.store;
  app.decorateRequest("user", null as never);
  const fakeAuth = (type?: string) => async (request: { headers: Record<string, unknown>; user: unknown }) => {
    request.user = { sub: String(request.headers["x-test-sub"] ?? "u1"), orgId: "org1", role: "ADMIN", type };
  };
  app.decorate("authenticate", fakeAuth());
  app.decorate("authenticatePortal", fakeAuth("portal"));
  await app.register(rateLimit, { global: false, hook: "preHandler" });
  const common = {
    config: opts.config ?? ENABLED,
    fetch: fetchMock.fn,
    store,
    loadIdentity: async (_kind: string, id: string) => PEOPLE[id] ?? null,
  };
  await app.register(helpdeskRoutes, { prefix: "/api/helpdesk", audience: "admin", ...common });
  await app.register(helpdeskRoutes, { prefix: "/api/portal/helpdesk", audience: "portal", ...common });
  await app.ready();
  return { app, calls: fetchMock.calls, rows: mem.rows };
}

const VALID = {
  type: "bug",
  title: "Rapor indirilemiyor",
  description: "Raporlar sayfasında PDF indir düğmesine basınca hiçbir şey olmuyor.",
  urgency: "high",
  diagnostics: {
    pagePath: "/personnel/clx1a2b3c4d5e6f7g8h9i0j1k/edit?token=secret#x",
    userAgent: "Mozilla/5.0 Test",
    viewport: "1440x900",
    locale: "tr-TR",
  },
};

describe("POST /api/helpdesk/tickets", () => {
  it("yerel hesap: talebi ingest'e oturumdaki kişi adına açar, izi yazar, kodu döndürür", async () => {
    const { app, calls, rows } = await buildApp();
    const res = await app.inject({
      method: "POST",
      url: "/api/helpdesk/tickets",
      headers: { "idempotency-key": "form-1234abcd" },
      payload: VALID,
    });
    assert.equal(res.statusCode, 201, res.body);
    const data = res.json().data;
    assert.deepEqual(data, { code: "DST-2026-00001", status: "new", statusLabel: "Alındı", url: null });

    assert.equal(calls.length, 1);
    const call = calls[0]!;
    assert.equal(call.url, `${BASE}/ingest/v1/tickets`);
    assert.equal(call.method, "POST");
    assert.equal(call.headers["authorization"], `Bearer ${KEY}`);
    assert.equal(call.headers["idempotency-key"], "ticket:atlas:admin:u1:form-1234abcd");
    const body = call.body!;
    assert.deepEqual(body["requester"], { sub: "atlas:user:u1", name: "Ayşe Yılmaz", email: "ayse@acme.test" });
    assert.equal(body["type"], "bug");
    assert.equal(body["urgency"], "high");
    assert.equal(body["channel"], "sdk");
    assert.equal(body["version"], "1.2.3");
    assert.equal(body["environment"], "test");
    assert.equal(body["externalRef"], "atlas:admin:u1:form-1234abcd");
    assert.deepEqual(body["context"], { app: "atlas-admin", organization: "acme", requesterKind: "user", identity: "local", role: "HR_MANAGER" });
    const diag = body["diagnostics"] as Record<string, unknown>;
    assert.equal(diag["pagePath"], "/personnel/:id/edit", "sorgu dizesi ve kimlik talebe gitmemeli");
    assert.equal(diag["viewport"], "1440x900");
    assert.equal(diag["source"], "sdk");
    assert.ok(!JSON.stringify(body).includes("secret"));

    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.code, "DST-2026-00001");
    assert.equal((rows[0] as unknown as { requesterKind: string }).requesterKind, "USER");
    assert.ok(!res.body.includes(KEY), "anahtar yanıta sızmamalı");
  });

  it("Bizmo.ID'ye bağlı hesap: requester.sub = Bizmo.ID kimliği, Destek Merkezi bağlantısı döner", async () => {
    const { app, calls } = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/helpdesk/tickets", headers: { "x-test-sub": "u2" }, payload: VALID });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(res.json().data.url, "https://helpdesk.example/tickets/DST-2026-00001");
    const body = calls[0]!.body!;
    assert.equal((body["requester"] as { sub: string }).sub, "6f1c2d3e-bizmo-id-sub");
    assert.equal((body["context"] as { identity: string }).identity, "bizmo-id");
  });

  it("anahtar yoksa özellik kapalı: 503 HELPDESK_DISABLED, HelpDesk'e istek gitmez", async () => {
    const { app, calls } = await buildApp({ config: DISABLED });
    const res = await app.inject({ method: "POST", url: "/api/helpdesk/tickets", payload: VALID });
    assert.equal(res.statusCode, 503);
    assert.equal(res.json().code, "HELPDESK_DISABLED");
    assert.equal(calls.length, 0);
  });

  it("form doğrulaması: kısa açıklama, bilinmeyen tür ve tarayıcıdan gelen requester reddedilir", async () => {
    const { app, calls } = await buildApp();
    for (const payload of [
      { ...VALID, description: "kısa" },
      { ...VALID, type: "incident" },
      { ...VALID, title: "ab" },
      { ...VALID, requester: { sub: "baskasi" } },
    ]) {
      const res = await app.inject({ method: "POST", url: "/api/helpdesk/tickets", payload });
      assert.equal(res.statusCode, 400, JSON.stringify(payload));
      assert.equal(res.json().code, "VALIDATION_ERROR");
    }
    assert.equal(calls.length, 0);
  });

  it("aciliyet verilmezse orta; teknik bilgi verilmezse yalnız kaynak gider", async () => {
    const { app, calls } = await buildApp();
    const { diagnostics: _d, urgency: _u, ...rest } = VALID;
    const res = await app.inject({ method: "POST", url: "/api/helpdesk/tickets", payload: rest });
    assert.equal(res.statusCode, 201, res.body);
    assert.equal(calls[0]!.body!["urgency"], "medium");
    const diag = calls[0]!.body!["diagnostics"] as Record<string, unknown>;
    assert.equal(diag["pagePath"], undefined);
    assert.equal(diag["source"], "sdk");
  });

  it("HelpDesk 5xx: aynı Idempotency-Key ile bir kez yeniden dener, sonra 502 HELPDESK_UNAVAILABLE", async () => {
    const { app, calls, rows } = await buildApp({ handler: () => json(503, { code: "HD-DOWN", message: "bakım" }) });
    const res = await app.inject({ method: "POST", url: "/api/helpdesk/tickets", payload: VALID });
    assert.equal(res.statusCode, 502);
    assert.equal(res.json().code, "HELPDESK_UNAVAILABLE");
    assert.equal(calls.length, 2);
    assert.equal(calls[0]!.headers["idempotency-key"], calls[1]!.headers["idempotency-key"]);
    assert.equal(rows.length, 0);
  });

  it("HelpDesk'e ulaşılamıyor (ağ hatası): 502", async () => {
    const { app } = await buildApp({
      handler: () => {
        throw new TypeError("fetch failed");
      },
    });
    const res = await app.inject({ method: "POST", url: "/api/helpdesk/tickets", payload: VALID });
    assert.equal(res.statusCode, 502);
    assert.equal(res.json().code, "HELPDESK_UNAVAILABLE");
  });

  it("anahtar geçersiz (401): 502 HELPDESK_AUTH; HelpDesk iletisi kişiye gitmez", async () => {
    const { app } = await buildApp({ handler: () => json(401, { code: "HD-AUTH-001", message: "invalid key hdk_..." }) });
    const res = await app.inject({ method: "POST", url: "/api/helpdesk/tickets", payload: VALID });
    assert.equal(res.statusCode, 502);
    assert.equal(res.json().code, "HELPDESK_AUTH");
    assert.ok(!res.body.includes("hdk_"));
  });

  it("HelpDesk doğrulama hatası (422): 400 HELPDESK_REJECTED", async () => {
    const { app } = await buildApp({ handler: () => json(422, { code: "HD-CUSTOM-001", message: "Zorunlu alan eksik: modül" }) });
    const res = await app.inject({ method: "POST", url: "/api/helpdesk/tickets", payload: VALID });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().code, "HELPDESK_REJECTED");
    assert.match(res.json().message, /Zorunlu alan eksik/);
  });

  it("kişi başına saatte 10 talep sınırı", async () => {
    const { app } = await buildApp();
    let last = 0;
    for (let i = 0; i < 11; i++) {
      const res = await app.inject({ method: "POST", url: "/api/helpdesk/tickets", payload: VALID });
      last = res.statusCode;
      if (i < 10) assert.equal(res.statusCode, 201);
      else assert.equal(res.json().code, "HELPDESK_RATE_LIMITED");
    }
    assert.equal(last, 429);
  });
});

describe("personel portalı", () => {
  it("POST /api/portal/helpdesk/tickets: talep sahibi personel, kategori personel portalı", async () => {
    const { app, calls, rows } = await buildApp();
    const res = await app.inject({ method: "POST", url: "/api/portal/helpdesk/tickets", headers: { "x-test-sub": "p1" }, payload: VALID });
    assert.equal(res.statusCode, 201, res.body);
    const body = calls[0]!.body!;
    assert.equal((body["requester"] as { sub: string }).sub, "atlas:personnel:p1");
    assert.equal(body["category"], "personel-portali");
    assert.equal((body["context"] as Record<string, unknown>)["role"], undefined);
    assert.equal((rows[0] as unknown as { requesterKind: string }).requesterKind, "PERSONNEL");
  });
});

describe("GET /tickets ve /status", () => {
  const seed = () =>
    memoryStore([
      { organizationId: "org1", requesterKind: "USER", requesterId: "u1", code: "DST-2026-00010", type: "bug", urgency: "high", title: "Açık talep", status: "new", createdAt: new Date("2026-12-01T10:00:00Z") },
      { organizationId: "org1", requesterKind: "USER", requesterId: "u1", code: "DST-2026-00009", type: "question", urgency: null, title: "Kapanmış talep", status: "closed", createdAt: new Date("2026-11-30T10:00:00Z") },
      { organizationId: "org1", requesterKind: "USER", requesterId: "u2", code: "DST-2026-00011", type: "bug", urgency: "low", title: "Başkasının talebi", status: "new", createdAt: new Date("2026-12-02T10:00:00Z") },
    ]);

  it("yalnız kişinin talepleri; açık olanın durumu HelpDesk'ten yenilenir ve yazılır", async () => {
    const mem = seed();
    const { app, calls } = await buildApp({
      store: mem.store,
      handler: (call) => json(200, { code: call.url.split("/").pop(), status: "in_progress", priority: "p2", title: "x", messages: [] }),
    });
    const res = await app.inject({ method: "GET", url: "/api/helpdesk/tickets" });
    assert.equal(res.statusCode, 200, res.body);
    const { data, meta } = res.json();
    assert.deepEqual(data.map((t: { code: string }) => t.code), ["DST-2026-00010", "DST-2026-00009"]);
    assert.equal(data[0].status, "in_progress");
    assert.equal(data[0].statusLabel, "İşlemde");
    assert.equal(data[0].url, null);
    assert.equal(data[1].statusLabel, "Kapandı");
    assert.equal(meta.stale, 0);
    assert.equal(calls.length, 1, "kapanmış talep yeniden sorulmaz");
    assert.equal(calls[0]!.url, `${BASE}/ingest/v1/tickets/DST-2026-00010`);
    assert.equal(mem.rows.find((r) => r.code === "DST-2026-00010")!.status, "in_progress");
  });

  it("HelpDesk'e ulaşılamazsa son bilinen durum gösterilir", async () => {
    const mem = seed();
    const { app } = await buildApp({ store: mem.store, handler: () => json(500, {}) });
    const res = await app.inject({ method: "GET", url: "/api/helpdesk/tickets" });
    assert.equal(res.statusCode, 200);
    const { data, meta } = res.json();
    assert.equal(data[0].statusLabel, "Alındı");
    assert.equal(meta.stale, 1);
  });

  it("/status: bağlantı ve Bizmo.ID bağı", async () => {
    const off = await buildApp({ config: DISABLED });
    assert.deepEqual((await off.app.inject({ method: "GET", url: "/api/helpdesk/status" })).json().data, { enabled: false, linked: false });
    const on = await buildApp();
    assert.deepEqual(
      (await on.app.inject({ method: "GET", url: "/api/helpdesk/status", headers: { "x-test-sub": "u2" } })).json().data,
      { enabled: true, linked: true },
    );
  });

  it("oturumdaki kişi bulunamazsa 401", async () => {
    const { app } = await buildApp();
    const res = await app.inject({ method: "GET", url: "/api/helpdesk/status", headers: { "x-test-sub": "yok" } });
    assert.equal(res.statusCode, 401);
  });
});

describe("yardımcılar", () => {
  it("sanitizePagePath: sorgu, parça ve kimlikler atılır; dış adres yalnız yola iner", () => {
    assert.equal(sanitizePagePath("/reports/123456?download=1"), "/reports/:id");
    assert.equal(sanitizePagePath("/performance/cycles/clx1a2b3c4d5e6f7g8h9i0j1k/subjects/clz9y8x7w6v5u4t3s2r1q0p9o"), "/performance/cycles/:id/subjects/:id");
    assert.equal(sanitizePagePath("https://atlas.example/reset-password?token=abc"), "/reset-password");
    assert.equal(sanitizePagePath("/assessments/0b9f5c1e-3a4d-4c2b-9f8e-1a2b3c4d5e6f"), "/assessments/:id");
    assert.equal(sanitizePagePath("//evil.example/x"), undefined);
    assert.equal(sanitizePagePath("javascript:alert(1)"), undefined);
    assert.equal(sanitizePagePath(""), undefined);
    assert.equal(sanitizePagePath("/a<script>b"), "/ascriptb");
  });

  it("sanitizeDiagnostics: biçimi bozuk alanlar düşer", () => {
    const d = sanitizeDiagnostics({ viewport: "çok büyük", locale: "tr-TR\nX", userAgent: "UA\r\nInjected: 1" }, "portal");
    assert.equal(d.viewport, undefined);
    assert.equal(d.locale, undefined);
    assert.equal(d.userAgent, "UA Injected: 1");
    assert.equal(d.pageTitle, "Bizmo.Atlas personel portalı");
  });

  it("requesterFor: geçersiz e-posta gönderilmez", () => {
    const r = requesterFor({ ...PEOPLE["u1"]!, email: "sicil-1234" });
    assert.deepEqual(r, { sub: "atlas:user:u1", name: "Ayşe Yılmaz" });
  });

  it("statusView: bilinmeyen durum olduğu gibi, nötr", () => {
    assert.deepEqual(statusView("waiting_requester"), { label: "Yanıtınız bekleniyor", tone: "warning" });
    assert.deepEqual(statusView("tuhaf"), { label: "tuhaf", tone: "neutral" });
  });

  it("helpdeskConfig: URL ve anahtar birlikte gerekir; ortam ve sürüm türetilir", () => {
    assert.equal(helpdeskConfig({}).enabled, false);
    assert.equal(helpdeskConfig({ HELPDESK_URL: "https://hd.example" }).enabled, false);
    assert.deepEqual(helpdeskConfig({ HELPDESK_URL: "ftp://hd", HELPDESK_KEY: "k" }).problems, ["HELPDESK_URL http(s) olmalı"]);
    const c = helpdeskConfig({ HELPDESK_URL: "https://hd.example/", HELPDESK_KEY: " hdk_x ", NODE_ENV: "production" });
    assert.equal(c.enabled, true);
    assert.equal(c.baseUrl, "https://hd.example");
    assert.equal(c.apiKey, "hdk_x");
    assert.equal(c.publicUrl, "https://hd.example");
    assert.equal(c.environment, "prod");
    assert.match(c.version, /^\d+\.\d+\.\d+/);
    const d = helpdeskConfig({ HELPDESK_URL: "http://127.0.0.1:8501", HELPDESK_KEY: "k", HELPDESK_PUBLIC_URL: "https://helpdesk.bizmo.work", HELPDESK_ENVIRONMENT: "demo", APP_VERSION: "2026.12.1" });
    assert.equal(d.publicUrl, "https://helpdesk.bizmo.work");
    assert.equal(d.environment, "demo");
    assert.equal(d.version, "2026.12.1");
  });
});
