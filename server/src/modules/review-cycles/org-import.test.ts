import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { planOrgImport, type OrgSnapshot } from "./org-import.service.js";

const person = (id: string, employeeId: string, over: Partial<OrgSnapshot["personnel"][number]> = {}) => ({
  id,
  employeeId,
  firstName: "Ad",
  lastName: id,
  email: `${id}@ornek.invalid`,
  phone: null,
  position: "Operatör",
  status: "ACTIVE",
  deletedAt: null,
  managerId: null,
  departmentId: "d-uretim",
  teamId: null,
  hireDate: null,
  ...over,
});

const snapshot = (): OrgSnapshot => ({
  personnel: [
    person("ceo", "P001"),
    person("mud", "P002", { managerId: "ceo" }),
    person("op", "P003", { managerId: "mud" }),
    person("gitti", "P009", { status: "TERMINATED" }),
    person("sil", "P010", { deletedAt: new Date() }),
  ],
  departments: [{ id: "d-uretim", name: "Üretim" }],
  teams: [{ id: "t-cnc", name: "CNC", departmentId: "d-uretim" }],
});

const yeni = (row: number, employeeId: string, extra: Record<string, unknown> = {}) => ({
  row,
  employeeId,
  firstName: "Yeni",
  lastName: employeeId,
  email: `${employeeId.toLowerCase()}@ornek.invalid`,
  position: "Operatör",
  ...extra,
});

const plan = (rows: unknown[], createMissing = false) => planOrgImport(rows, snapshot(), { createMissing }).plan;
const errors = (p: ReturnType<typeof plan>, row: number) =>
  p.rows.find((r) => r.row === row)!.issues.filter((i) => i.level === "error").map((i) => i.field);

describe("org şeması içe aktarma planı", () => {
  test("yeni kişi dosyadaki yöneticiye, var olan kişi şemadaki yöneticiye bağlanır", () => {
    const p = plan([
      yeni(2, "P100", { managerEmployeeId: "P002" }),
      yeni(3, "P101", { managerEmployeeId: "p100" }), // büyük/küçük harf duyarsız
    ]);
    assert.deepEqual(p.rows.map((r) => r.action), ["create", "create"]);
    assert.equal(p.summary.create, 2);
  });

  test("var olan kayıtta boş hücre değeri değiştirmez; aynı değer 'değişmedi' sayılır", () => {
    const p = plan([
      { row: 2, employeeId: "P003", managerEmployeeId: "P002" },
      { row: 3, employeeId: "P002", position: "Vardiya amiri" },
    ]);
    assert.equal(p.rows[0]!.action, "unchanged");
    assert.equal(p.rows[1]!.action, "update");
    assert.deepEqual(p.rows[1]!.changes, ["Pozisyon"]);
  });

  test("yönetici değişikliği listelenir", () => {
    const p = plan([{ row: 2, employeeId: "P003", managerEmployeeId: "P001" }]);
    assert.deepEqual(p.rows[0]!.changes, ["Yönetici"]);
  });

  test("yeni kişide ad, soyad, e-posta ve pozisyon zorunlu", () => {
    const p = plan([{ row: 2, employeeId: "P200" }]);
    assert.deepEqual(errors(p, 2), ["firstName", "lastName", "email", "position"]);
    assert.equal(p.summary.error, 1);
  });

  test("dosya içi tekrar sicil ve e-posta hatadır", () => {
    const p = plan([yeni(2, "P300"), yeni(3, "p300", { email: "baska@ornek.invalid" }), yeni(4, "P301", { email: "p300@ornek.invalid" })]);
    assert.equal(p.rows[0]!.action, "create");
    assert.deepEqual(errors(p, 3), ["employeeId"]);
    assert.deepEqual(errors(p, 4), ["email"]);
  });

  test("başka personelin e-postası, geçersiz telefon ve tarih hatadır", () => {
    const p = plan([yeni(2, "P400", { email: "ceo@ornek.invalid", phone: "123", hireDate: "2026-02-30" })]);
    assert.deepEqual(errors(p, 2), ["email", "phone", "hireDate"]);
  });

  test("ayrılmış ya da arşivdeki sicil güncellenemez; ayrılmış kişi yönetici olamaz", () => {
    const p = plan([
      { row: 2, employeeId: "P009", position: "X" },
      yeni(3, "P010"),
      yeni(4, "P500", { managerEmployeeId: "P009" }),
      yeni(5, "P501", { managerEmployeeId: "P999" }),
    ]);
    assert.deepEqual(errors(p, 2), ["employeeId"]);
    assert.deepEqual(errors(p, 3), ["employeeId"]);
    assert.deepEqual(errors(p, 4), ["managerEmployeeId"]);
    assert.deepEqual(errors(p, 5), ["managerEmployeeId"]);
  });

  test("yöneticisinin satırı hatalı yeni kişi de atlanır (yarım şema yazılmaz)", () => {
    const p = plan([{ row: 2, employeeId: "P600" }, yeni(3, "P601", { managerEmployeeId: "P600" })]);
    assert.equal(p.rows[1]!.action, "skip");
    assert.match(p.rows[1]!.issues[0]!.message, /satır 2/);
  });

  test("yöneticinin satırı hatalı ama kişi şemadaysa mevcut kaydına bağlanır (uyarı)", () => {
    const p = plan([{ row: 2, employeeId: "P002", phone: "abc" }, yeni(3, "P700", { managerEmployeeId: "P002" })]);
    assert.equal(p.rows[0]!.action, "skip");
    assert.equal(p.rows[1]!.action, "create");
    assert.equal(p.rows[1]!.issues[0]!.level, "warning");
  });

  test("döngü (dosya içinde ve şemayla birlikte) hatadır", () => {
    const icinde = plan([yeni(2, "A1", { managerEmployeeId: "A2" }), yeni(3, "A2", { managerEmployeeId: "A1" })]);
    assert.equal(icinde.summary.create, 0);
    assert.ok(icinde.rows.every((r) => r.action === "skip"));

    // CEO'yu kendi astının astına bağlamak: P001 → P003 → P002 → P001
    const semayla = plan([{ row: 2, employeeId: "P001", managerEmployeeId: "P003" }]);
    assert.equal(semayla.rows[0]!.action, "skip");
    assert.match(semayla.rows[0]!.issues[0]!.message, /döngü/);

    // Zinciri dosyada kırmak döngü değildir: P002 en üste alınıp CEO onun altına
    const kirik = plan([
      { row: 2, employeeId: "P001", managerEmployeeId: "P003" },
      { row: 3, employeeId: "P002", managerEmployeeId: "P004" },
      yeni(4, "P004"),
    ]);
    assert.deepEqual(kirik.rows.map((r) => r.action), ["update", "update", "create"]);
  });

  test("eksik departman ve ekip: izin yoksa hata, izinle oluşturulacaklar listesine girer", () => {
    const rows = [yeni(2, "P800", { department: "Kalite", team: "Ölçüm" }), yeni(3, "P801", { department: "uretim", team: "cnc" })];
    const kapali = plan(rows);
    assert.deepEqual(errors(kapali, 2), ["department"]);
    assert.equal(kapali.rows[1]!.action, "create"); // "uretim" = "Üretim", "cnc" = "CNC"

    const acik = plan(rows, true);
    assert.deepEqual(acik.newDepartments, ["Kalite"]);
    assert.deepEqual(acik.newTeams, [{ department: "Kalite", team: "Ölçüm" }]);
    assert.equal(acik.summary.create, 2);
  });

  test("biçim hatası satırı atlatır, diğerleri etkilenmez", () => {
    const p = plan([{ row: 2, employeeId: "x".repeat(51) }, yeni(3, "P900")]);
    assert.equal(p.rows[0]!.action, "skip");
    assert.equal(p.rows[1]!.action, "create");
  });
});
