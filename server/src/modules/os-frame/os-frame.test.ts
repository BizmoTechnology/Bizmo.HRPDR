/**
 * Bizmo.OS çerçeve devri birim testleri (veritabanı gerektirmez).
 * Token'lar testte üretilen anahtarla imzalanır; discovery yerel sunucudan gelir, gerçek Bizmo.ID'ye istek gitmez.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { SignJWT, exportJWK, generateKeyPair, createLocalJWKSet, type JWK } from "jose";
import type { BizmoIdConfig } from "../bizmo-id/config.js";
import { hasAppAccess, setOidcTestOverrides } from "../bizmo-id/oidc.js";
import { NONCE_RE, OsHandoffError, allowedTopOrigin, handoffClients, osOrigins, verifyOsBearer } from "./os-frame.js";

type CryptoKey = import("node:crypto").webcrypto.CryptoKey;

describe("OS_ORIGINS ve çatı kökeni", () => {
  it("yalnız https kökenlerini (geliştirmede localhost http) alır", () => {
    assert.deepEqual(
      osOrigins("https://os.bizmo.works, https://os.bizmo.work/ ,http://evil.example,javascript:x,http://localhost:3000,,bozuk"),
      ["https://os.bizmo.works", "https://os.bizmo.work", "http://localhost:3000"],
    );
    assert.deepEqual(osOrigins(""), []);
  });

  it("topOrigin köken düzeyinde ve yalnız listedeyse kabul edilir", () => {
    const origins = ["https://os.bizmo.works", "https://os.bizmo.work"];
    assert.equal(allowedTopOrigin("https://os.bizmo.works", origins), "https://os.bizmo.works");
    assert.equal(allowedTopOrigin("https://os.bizmo.work/x?y=1", origins), "https://os.bizmo.work");
    for (const bad of ["https://os.bizmo.works.evil.example", "http://os.bizmo.works", "https://evil.example", "", "x", 42, null, "https://os.bizmo.works/" + "a".repeat(400)]) {
      assert.equal(allowedTopOrigin(bad, origins), null, `kabul edildi: ${String(bad)}`);
    }
  });

  it("devir istemcisi varsayılan olarak yalnız bizmo-os", () => {
    assert.deepEqual(handoffClients(""), ["bizmo-os"]);
    assert.deepEqual(handoffClients("bizmo-os, bizmo-os-demo"), ["bizmo-os", "bizmo-os-demo"]);
  });

  it("nonce biçimi çatınınkiyle aynı", () => {
    assert.ok(NONCE_RE.test("a".repeat(16)));
    assert.ok(!NONCE_RE.test("a".repeat(15)));
    assert.ok(!NONCE_RE.test("a".repeat(101)));
    assert.ok(!NONCE_RE.test("abc+def/ghi=jklmnop"));
  });
});

describe("çatının Bearer token'ı (verifyOsBearer)", () => {
  const clientId = "bizmo-atlas";
  let server: Server;
  let cfg: BizmoIdConfig;
  let key: CryptoKey;
  let otherKey: CryptoKey;

  before(async () => {
    const pair = await generateKeyPair("RS256", { extractable: true });
    key = pair.privateKey as CryptoKey;
    otherKey = (await generateKeyPair("RS256")).privateKey as CryptoKey;
    const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
    setOidcTestOverrides(createLocalJWKSet({ keys: [jwk] }));
    server = createServer((req, res) => {
      const { port } = server.address() as AddressInfo;
      const issuer = `http://127.0.0.1:${port}/realms/bizmo`;
      if (req.url === "/realms/bizmo/.well-known/openid-configuration") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({
          issuer,
          authorization_endpoint: `${issuer}/protocol/openid-connect/auth`,
          token_endpoint: `${issuer}/protocol/openid-connect/token`,
          jwks_uri: `${issuer}/protocol/openid-connect/certs`,
        }));
        return;
      }
      res.statusCode = 404;
      res.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    cfg = {
      issuer: `http://127.0.0.1:${port}/realms/bizmo`,
      clientId,
      clientSecret: "test-secret",
      orgSlug: "test",
      apiPublicUrl: "http://localhost:3111",
      appUrl: "http://localhost:3110",
      portalUrl: "http://localhost:3115",
      portalEnabled: false,
      webhookSecret: null,
      scimToken: null,
      allowHttp: true,
    };
  });

  after(() => {
    setOidcTestOverrides(null);
    server.close();
  });

  const token = (claims: Record<string, unknown>, opts: { aud?: string | string[]; iss?: string; k?: CryptoKey; exp?: string } = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(opts.iss ?? cfg.issuer)
      .setAudience(opts.aud ?? clientId)
      .setSubject("sub-1")
      .setIssuedAt()
      .setExpirationTime(opts.exp ?? "5m")
      .sign(opts.k ?? key);

  const rejects = async (p: Promise<unknown>, status: number) => {
    await assert.rejects(p, (e: unknown) => e instanceof OsHandoffError && e.status === status);
  };

  it("çatıya verilip Atlas'a çevrilmiş token'ı kabul eder; erişim rolü ayrıca denetlenir", async () => {
    const claims = await verifyOsBearer(
      cfg,
      await token({ azp: "bizmo-os", resource_access: { "bizmo-atlas": { roles: ["access"] } } }),
      ["bizmo-os"],
    );
    assert.equal(claims.sub, "sub-1");
    assert.equal(hasAppAccess(claims, clientId), true);
    const noRole = await verifyOsBearer(cfg, await token({ azp: "bizmo-os" }), ["bizmo-os"]);
    assert.equal(hasAppAccess(noRole, clientId), false);
  });

  it("izinsiz istemciyi (azp) 403 ile reddeder", async () => {
    await rejects(verifyOsBearer(cfg, await token({ azp: "bizmo-mail" }), ["bizmo-os"]), 403);
    await rejects(verifyOsBearer(cfg, await token({}), ["bizmo-os"]), 403);
  });

  it("başka audience'ı, issuer'ı, imzayı ve süresi dolmuşu 401 ile reddeder", async () => {
    await rejects(verifyOsBearer(cfg, await token({ azp: "bizmo-os" }, { aud: "bizmo-os" }), ["bizmo-os"]), 401);
    await rejects(verifyOsBearer(cfg, await token({ azp: "bizmo-os" }, { iss: "https://evil.example/realms/bizmo" }), ["bizmo-os"]), 401);
    await rejects(verifyOsBearer(cfg, await token({ azp: "bizmo-os" }, { k: otherKey }), ["bizmo-os"]), 401);
    await rejects(verifyOsBearer(cfg, await token({ azp: "bizmo-os" }, { exp: "-5m" }), ["bizmo-os"]), 401);
    await rejects(verifyOsBearer(cfg, "bozuk.token.degeri", ["bizmo-os"]), 401);
  });
});
