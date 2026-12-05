import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";
import { normalizeTrMobile } from "@ph/shared";

/**
 * Organizasyon şeması içe aktarma (XLSX / CSV). Dosyayı tarayıcı okur ve sütunları eşler;
 * sunucu satırları kesin olarak doğrular (deneme çalıştırması), sonra tek işlemde yazar.
 *
 * Kurallar:
 * - Anahtar sicil numarasıdır: kayıt varsa güncellenir, yoksa yeni personel oluşur.
 * - Var olan kayıtta boş hücre değeri değiştirmez (kısmi dosya kimseyi silmez).
 * - Yönetici, sicil numarasıyla dosyadaki bir satıra ya da şemadaki bir kişiye bağlanır.
 * - Hatalı satır atlanır; yöneticisi atlanan satır da atlanır (yarım şema yazılmaz).
 * - Döngü (A → B → A) hatadır.
 */

export const ORG_IMPORT_MAX_ROWS = 5000;
export const ORG_IMPORT_SOURCE = "ORG_IMPORT";

/** Şemada yer alan durumlar (ayrılan/silinen kişi yönetici olamaz) */
const CHART_STATUSES = new Set(["ACTIVE", "ON_LEAVE", "INACTIVE"]);

const text = (max: number) =>
  z.preprocess(
    (v) => (typeof v === "string" ? v.trim() || null : v === undefined ? null : v),
    z.string().max(max, `en çok ${max} karakter`).nullable(),
  );

export const orgImportRowSchema = z.object({
  /** Dosyadaki satır numarası (başlık 1. satır) */
  row: z.number().int().min(2),
  employeeId: text(50),
  firstName: text(100),
  lastName: text(100),
  email: text(255),
  phone: text(30),
  position: text(200),
  department: text(100),
  team: text(100),
  managerEmployeeId: text(50),
  /** YYYY-AA-GG (tarayıcı GG.AA.YYYY'yi çevirir) */
  hireDate: text(10),
});
export type OrgImportRowInput = z.input<typeof orgImportRowSchema>;

export const orgImportBodySchema = z.object({
  fileName: z.string().trim().max(255).optional(),
  createMissing: z.boolean().default(false),
  rows: z
    .array(z.unknown())
    .min(1, "Dosyada satır yok")
    .max(ORG_IMPORT_MAX_ROWS, `En çok ${ORG_IMPORT_MAX_ROWS} satır aktarılabilir`),
});

export type OrgImportField = keyof Omit<z.output<typeof orgImportRowSchema>, "row">;

export interface OrgImportIssue {
  level: "error" | "warning";
  field?: OrgImportField;
  message: string;
}

export interface OrgImportPlanRow {
  row: number;
  employeeId: string | null;
  name: string;
  action: "create" | "update" | "unchanged" | "skip";
  /** Güncellenecek alanların etiketleri */
  changes: string[];
  issues: OrgImportIssue[];
}

export interface OrgImportPlan {
  rows: OrgImportPlanRow[];
  newDepartments: string[];
  newTeams: { department: string; team: string }[];
  summary: { total: number; create: number; update: number; unchanged: number; error: number; warning: number };
}

/** Planı yazmak için gereken çözülmüş değerler (yanıtta dönmez) */
interface ResolvedRow {
  personnelId: string | null;
  data: {
    employeeId: string;
    firstName?: string;
    lastName?: string;
    email?: string;
    phone?: string;
    position?: string;
    hireDate?: Date;
  };
  department: { id: string | null; name: string } | null;
  team: { id: string | null; name: string } | null;
  /** Yöneticinin sicil numarası (küçük harf anahtar) ya da var olan kişinin id'si */
  manager: { kind: "file"; key: string } | { kind: "existing"; id: string } | null;
}

export interface OrgSnapshot {
  personnel: {
    id: string;
    employeeId: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string | null;
    position: string;
    status: string;
    deletedAt: Date | null;
    managerId: string | null;
    departmentId: string | null;
    teamId: string | null;
    hireDate: Date | null;
  }[];
  departments: { id: string; name: string }[];
  teams: { id: string; name: string; departmentId: string }[];
}

const FIELD_LABEL: Record<OrgImportField, string> = {
  employeeId: "Sicil No",
  firstName: "Ad",
  lastName: "Soyad",
  email: "E-posta",
  phone: "Cep telefonu",
  position: "Pozisyon",
  department: "Departman",
  team: "Ekip",
  managerEmployeeId: "Yönetici sicil no",
  hireDate: "İşe giriş",
};

/** Türkçe karakter ve büyük/küçük harf duyarsız ad karşılaştırması */
export const foldName = (s: string) =>
  s
    .toLocaleLowerCase("tr-TR")
    .replace(/[çğıöşüâîû]/g, (c) => ({ ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", â: "a", î: "i", û: "u" })[c]!)
    .replace(/\s+/g, " ")
    .trim();
const keyOf = (employeeId: string) => employeeId.trim().toLocaleLowerCase("tr-TR");
const EMAIL = z.string().email();
const dayIso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

function parseDay(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]! ? d : null;
}

/**
 * Deneme çalıştırması: hiçbir şey yazmaz. Saf fonksiyon; veritabanı görüntüsü dışarıdan gelir.
 */
export function planOrgImport(
  rawRows: unknown[],
  snapshot: OrgSnapshot,
  opts: { createMissing: boolean },
): { plan: OrgImportPlan; resolved: Map<number, ResolvedRow> } {
  const out: OrgImportPlanRow[] = [];
  const resolved = new Map<number, ResolvedRow>();
  const parsed: (z.output<typeof orgImportRowSchema> | null)[] = [];

  const byEmp = new Map(snapshot.personnel.map((p) => [keyOf(p.employeeId), p]));
  const byEmail = new Map(snapshot.personnel.map((p) => [p.email.toLowerCase(), p]));
  const byId = new Map(snapshot.personnel.map((p) => [p.id, p]));
  const deptByName = new Map(snapshot.departments.map((d) => [foldName(d.name), d]));
  const teamByName = new Map(snapshot.teams.map((t) => [`${t.departmentId}|${foldName(t.name)}`, t]));
  const newDepts = new Map<string, string>();
  const newTeams = new Map<string, { department: string; team: string }>();

  // 1 · Biçim ve dosya içi tekrar
  const seenEmp = new Map<string, number>();
  const seenEmail = new Map<string, number>();
  rawRows.forEach((raw, i) => {
    const res = orgImportRowSchema.safeParse(raw);
    const rowNo = typeof (raw as { row?: unknown })?.row === "number" ? (raw as { row: number }).row : i + 2;
    if (!res.success) {
      parsed.push(null);
      out.push({
        row: rowNo,
        employeeId: null,
        name: "",
        action: "skip",
        changes: [],
        issues: res.error.issues.map((iss) => {
          const field = iss.path[0] as OrgImportField | undefined;
          return {
            level: "error" as const,
            field: field && field in FIELD_LABEL ? field : undefined,
            message: field && field in FIELD_LABEL ? `${FIELD_LABEL[field]}: ${iss.message}` : iss.message,
          };
        }),
      });
      return;
    }
    const r = res.data;
    parsed.push(r);
    const issues: OrgImportIssue[] = [];
    const err = (field: OrgImportField, message: string) => issues.push({ level: "error", field, message });
    const name = [r.firstName, r.lastName].filter(Boolean).join(" ");
    out.push({ row: r.row, employeeId: r.employeeId, name, action: "skip", changes: [], issues });

    if (!r.employeeId) return err("employeeId", "Sicil No: zorunlu alan boş");
    const k = keyOf(r.employeeId);
    const prev = seenEmp.get(k);
    if (prev) err("employeeId", `Sicil No: dosyada tekrar (satır ${prev} ile aynı)`);
    else seenEmp.set(k, r.row);
    if (r.email) {
      const e = r.email.toLowerCase();
      const pe = seenEmail.get(e);
      if (pe) err("email", `E-posta: dosyada tekrar (satır ${pe} ile aynı)`);
      else seenEmail.set(e, r.row);
    }
  });

  // 2 · Satır başına alan doğrulaması ve çözümleme
  parsed.forEach((r, i) => {
    const plan = out[i]!;
    if (!r || !r.employeeId) return;
    const err = (field: OrgImportField, message: string) => plan.issues.push({ level: "error", field, message });

    const existing = byEmp.get(keyOf(r.employeeId));
    if (existing?.deletedAt) err("employeeId", "Sicil No: arşivdeki (silinmiş) bir kayda ait; yeni sicil verin");
    else if (existing?.status === "TERMINATED")
      err("employeeId", "Sicil No: işten ayrılmış personele ait; önce kaydı yeniden etkinleştirin");
    if (!existing) {
      if (!r.firstName) err("firstName", "Ad: yeni personel için zorunlu");
      if (!r.lastName) err("lastName", "Soyad: yeni personel için zorunlu");
      if (!r.email) err("email", "E-posta: yeni personel için zorunlu");
      if (!r.position) err("position", "Pozisyon: yeni personel için zorunlu");
    }
    if (!plan.name && existing) plan.name = `${existing.firstName} ${existing.lastName}`;

    const data: ResolvedRow["data"] = { employeeId: existing?.employeeId ?? r.employeeId };
    if (r.firstName) data.firstName = r.firstName;
    if (r.lastName) data.lastName = r.lastName;
    if (r.position) data.position = r.position;
    if (r.email) {
      if (!EMAIL.safeParse(r.email).success) err("email", `E-posta: geçerli değil ("${r.email}")`);
      else {
        const other = byEmail.get(r.email.toLowerCase());
        if (other && other.id !== existing?.id) {
          err("email", `E-posta: başka bir personelde kayıtlı (${other.employeeId})`);
        } else data.email = r.email;
      }
    }
    if (r.phone) {
      const phone = normalizeTrMobile(r.phone);
      if (!phone) err("phone", `Cep telefonu: geçerli değil ("${r.phone}" · 05XX XXX XX XX)`);
      else data.phone = phone;
    }
    if (r.hireDate) {
      const d = parseDay(r.hireDate);
      if (!d) err("hireDate", `İşe giriş: tarih anlaşılmadı ("${r.hireDate}")`);
      else data.hireDate = d;
    }

    // Departman ve ekip (ad ile; yoksa izinle oluşturulur)
    let department: ResolvedRow["department"] = null;
    if (r.department) {
      const d = deptByName.get(foldName(r.department));
      if (d) department = { id: d.id, name: d.name };
      else if (opts.createMissing) {
        const f = foldName(r.department);
        if (!newDepts.has(f)) newDepts.set(f, r.department);
        department = { id: null, name: newDepts.get(f)! };
      } else err("department", `Departman: "${r.department}" bulunamadı (eksikleri oluştur seçeneğini açın)`);
    }
    let team: ResolvedRow["team"] = null;
    if (r.team) {
      const deptId = department ? department.id : r.department ? undefined : (existing?.departmentId ?? null);
      if (!department && !r.department && !deptId) {
        err("team", "Ekip: departmanı olmadan ekip verilemez");
      } else if (deptId) {
        const t = teamByName.get(`${deptId}|${foldName(r.team)}`);
        if (t) team = { id: t.id, name: t.name };
        else if (opts.createMissing) team = { id: null, name: r.team };
        else err("team", `Ekip: "${r.team}" bu departmanda bulunamadı`);
      } else if (department) {
        // Yeni oluşturulacak departman: ekibi de yeni
        team = { id: null, name: r.team };
      }
      if (team && !team.id) {
        const deptName = department?.name ?? snapshot.departments.find((d) => d.id === deptId)?.name ?? "";
        newTeams.set(`${foldName(deptName)}|${foldName(team.name)}`, { department: deptName, team: team.name });
      }
    }

    // Yönetici
    let manager: ResolvedRow["manager"] = null;
    if (r.managerEmployeeId) {
      const mk = keyOf(r.managerEmployeeId);
      if (mk === keyOf(r.employeeId)) err("managerEmployeeId", "Yönetici sicil no: kişi kendisinin yöneticisi olamaz");
      else if (seenEmp.has(mk)) manager = { kind: "file", key: mk };
      else {
        const m = byEmp.get(mk);
        if (m && !m.deletedAt && CHART_STATUSES.has(m.status)) manager = { kind: "existing", id: m.id };
        else if (m) err("managerEmployeeId", `Yönetici sicil no: ${r.managerEmployeeId} şemada değil (ayrılmış ya da arşivde)`);
        else err("managerEmployeeId", `Yönetici sicil no: ${r.managerEmployeeId} bulunamadı`);
      }
    }

    // Değişiklik listesi (var olan kayıt)
    if (existing) {
      const ch: string[] = [];
      if (data.firstName && data.firstName !== existing.firstName) ch.push("Ad");
      if (data.lastName && data.lastName !== existing.lastName) ch.push("Soyad");
      if (data.email && data.email !== existing.email) ch.push("E-posta");
      if (data.phone && data.phone !== existing.phone) ch.push("Cep telefonu");
      if (data.position && data.position !== existing.position) ch.push("Pozisyon");
      if (data.hireDate && dayIso(data.hireDate) !== dayIso(existing.hireDate)) ch.push("İşe giriş");
      if (department && department.id !== existing.departmentId) ch.push("Departman");
      if (team && team.id !== existing.teamId) ch.push("Ekip");
      if (manager) {
        const mid = manager.kind === "existing" ? manager.id : byEmp.get(manager.key)?.id;
        if (mid !== existing.managerId) ch.push("Yönetici");
      }
      plan.changes = ch;
    }

    resolved.set(i, { personnelId: existing?.id ?? null, data, department, team, manager });
  });

  // 3 · Yönetici bağımlılığı ve döngü: kararlı hale gelene kadar
  const indexByKey = new Map<string, number>();
  parsed.forEach((r, i) => {
    if (r?.employeeId && !indexByKey.has(keyOf(r.employeeId))) indexByKey.set(keyOf(r.employeeId), i);
  });
  const hasError = (i: number) => out[i]!.issues.some((x) => x.level === "error");

  for (let changed = true; changed; ) {
    changed = false;
    // Yöneticisi atlanan satır da atlanır
    resolved.forEach((res, i) => {
      if (hasError(i) || res.manager?.kind !== "file") return;
      const mi = indexByKey.get(res.manager.key);
      if (mi === undefined || hasError(mi)) {
        // Yönetici şemada zaten varsa (yalnız kendi satırı hatalı) mevcut kişiye bağlanır
        const m = byEmp.get(res.manager.key);
        if (m && !m.deletedAt && CHART_STATUSES.has(m.status)) {
          res.manager = { kind: "existing", id: m.id };
          out[i]!.issues.push({
            level: "warning",
            field: "managerEmployeeId",
            message: `Yönetici sicil no: yöneticinin satırı hatalı (satır ${mi !== undefined ? out[mi]!.row : "?"}); mevcut kaydına bağlanır`,
          });
          changed = true;
          return;
        }
        out[i]!.issues.push({
          level: "error",
          field: "managerEmployeeId",
          message: `Yönetici sicil no: yöneticinin satırı hatalı (satır ${mi !== undefined ? out[mi]!.row : "?"}); önce onu düzeltin`,
        });
        changed = true;
      }
    });
    // Döngü: son durumda yönetici zinciri kişinin kendisine dönmemeli
    const parentOf = (id: string): string | null => {
      // id: "p:<personnelId>" ya da "f:<key>"
      if (id.startsWith("f:")) {
        const i = indexByKey.get(id.slice(2))!;
        const res = resolved.get(i);
        if (res && !hasError(i)) {
          if (res.manager) return res.manager.kind === "file" ? `f:${res.manager.key}` : nodeOfPersonnel(res.manager.id);
          if (res.personnelId) {
            const cur = byId.get(res.personnelId)?.managerId;
            return cur ? nodeOfPersonnel(cur) : null;
          }
          return null;
        }
        return null;
      }
      const p = byId.get(id.slice(2));
      return p?.managerId ? nodeOfPersonnel(p.managerId) : null;
    };
    const nodeOfPersonnel = (pid: string) => {
      const p = byId.get(pid);
      // Dosyada güncellenen kişi dosyadaki düğümle temsil edilir
      if (p) {
        const fi = indexByKey.get(keyOf(p.employeeId));
        if (fi !== undefined && resolved.get(fi)?.personnelId === pid && !hasError(fi)) return `f:${keyOf(p.employeeId)}`;
      }
      return `p:${pid}`;
    };
    resolved.forEach((res, i) => {
      if (hasError(i) || !res.manager) return;
      const start = `f:${keyOf(res.data.employeeId)}`;
      const guard = new Set<string>([start]);
      let cur = parentOf(start);
      while (cur) {
        if (cur === start) {
          out[i]!.issues.push({
            level: "error",
            field: "managerEmployeeId",
            message: "Yönetici sicil no: döngü oluşuyor (yönetici zinciri bu kişiye geri dönüyor)",
          });
          changed = true;
          break;
        }
        if (guard.has(cur)) break;
        guard.add(cur);
        cur = parentOf(cur);
      }
    });
  }

  // 4 · Sonuç
  out.forEach((p, i) => {
    if (hasError(i)) p.action = "skip";
    else {
      const res = resolved.get(i)!;
      p.action = !res.personnelId ? "create" : p.changes.length ? "update" : "unchanged";
    }
  });
  // Yalnız gerçekten kullanılacak yeni departman / ekipler
  const usedDepts = new Set<string>();
  const usedTeams = new Set<string>();
  resolved.forEach((res, i) => {
    if (hasError(i)) return;
    if (res.department && !res.department.id) usedDepts.add(foldName(res.department.name));
    if (res.team && !res.team.id) {
      const deptName =
        res.department?.name ??
        snapshot.departments.find((d) => d.id === byId.get(res.personnelId ?? "")?.departmentId)?.name ??
        "";
      usedTeams.add(`${foldName(deptName)}|${foldName(res.team.name)}`);
    }
  });

  const summary = {
    total: out.length,
    create: out.filter((r) => r.action === "create").length,
    update: out.filter((r) => r.action === "update").length,
    unchanged: out.filter((r) => r.action === "unchanged").length,
    error: out.filter((r) => r.action === "skip").length,
    warning: out.filter((r) => r.action !== "skip" && r.issues.some((x) => x.level === "warning")).length,
  };
  return {
    plan: {
      rows: out,
      newDepartments: [...newDepts].filter(([k]) => usedDepts.has(k)).map(([, v]) => v),
      newTeams: [...newTeams].filter(([k]) => usedTeams.has(k)).map(([, v]) => v),
      summary,
    },
    resolved,
  };
}

type Db = Pick<PrismaClient, "personnel" | "department" | "team">;

export async function loadOrgSnapshot(organizationId: string, db: Db): Promise<OrgSnapshot> {
  const [personnel, departments, teams] = await Promise.all([
    db.personnel.findMany({
      where: { organizationId },
      select: {
        id: true,
        employeeId: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        position: true,
        status: true,
        deletedAt: true,
        managerId: true,
        departmentId: true,
        teamId: true,
        hireDate: true,
      },
    }),
    db.department.findMany({ where: { organizationId, deletedAt: null }, select: { id: true, name: true } }),
    db.team.findMany({ where: { organizationId, deletedAt: null }, select: { id: true, name: true, departmentId: true } }),
  ]);
  return { personnel, departments, teams };
}

/**
 * Planı yazar (çağıran, işlemi ve kurum kilidini sağlar). Planı işlemin içinde yeniden
 * kurar: deneme ile aktarma arasında değişen veri yanlış yazılmaz.
 */
export async function applyOrgImport(
  organizationId: string,
  rawRows: unknown[],
  opts: { createMissing: boolean },
  tx: Prisma.TransactionClient,
): Promise<OrgImportPlan> {
  const snapshot = await loadOrgSnapshot(organizationId, tx);
  const { plan, resolved } = planOrgImport(rawRows, snapshot, opts);

  // Departman ve ekipler
  const deptIds = new Map(snapshot.departments.map((d) => [foldName(d.name), d.id]));
  for (const name of plan.newDepartments) {
    const d = await tx.department.create({ data: { name, organizationId }, select: { id: true } });
    deptIds.set(foldName(name), d.id);
  }
  const teamIds = new Map(snapshot.teams.map((t) => [`${t.departmentId}|${foldName(t.name)}`, t.id]));
  const ensureTeam = async (departmentId: string, name: string) => {
    const k = `${departmentId}|${foldName(name)}`;
    let id = teamIds.get(k);
    if (!id) {
      id = (await tx.team.create({ data: { name, departmentId, organizationId }, select: { id: true } })).id;
      teamIds.set(k, id);
    }
    return id;
  };

  const personnelByKey = new Map<string, string>();
  const write = plan.rows
    .map((p, i) => ({ p, res: resolved.get(i) }))
    .filter((x): x is { p: OrgImportPlanRow; res: ResolvedRow } => !!x.res && (x.p.action === "create" || x.p.action === "update" || x.p.action === "unchanged"));

  // 1 · Kişiler (yönetici sonra: dosyadaki yöneticinin id'si henüz yok)
  for (const { p, res } of write) {
    const existing = res.personnelId ? snapshot.personnel.find((x) => x.id === res.personnelId) : undefined;
    const departmentId = res.department ? (res.department.id ?? deptIds.get(foldName(res.department.name))!) : undefined;
    const teamDept = departmentId ?? existing?.departmentId ?? null;
    const teamId = res.team && teamDept ? (res.team.id ?? (await ensureTeam(teamDept, res.team.name))) : undefined;
    const rel = {
      ...(departmentId !== undefined && { departmentId }),
      // Departman değişip ekip verilmediyse eski ekip yeni departmana ait olmaz: boşaltılır
      ...(teamId !== undefined ? { teamId } : departmentId !== undefined && existing && departmentId !== existing.departmentId ? { teamId: null } : {}),
    };
    if (p.action === "create") {
      const created = await tx.personnel.create({
        data: {
          organizationId,
          employeeId: res.data.employeeId,
          firstName: res.data.firstName!,
          lastName: res.data.lastName!,
          email: res.data.email!,
          position: res.data.position!,
          phone: res.data.phone ?? null,
          hireDate: res.data.hireDate ?? null,
          importSource: ORG_IMPORT_SOURCE,
          ...rel,
        },
        select: { id: true },
      });
      personnelByKey.set(keyOf(res.data.employeeId), created.id);
    } else {
      personnelByKey.set(keyOf(res.data.employeeId), res.personnelId!);
      if (p.action === "update") {
        const { employeeId: _e, ...fields } = res.data;
        await tx.personnel.update({ where: { id: res.personnelId! }, data: { ...fields, ...rel } });
      }
    }
  }

  // 2 · Yöneticiler
  for (const { p, res } of write) {
    if (!res.manager || p.action === "unchanged") continue;
    const managerId = res.manager.kind === "existing" ? res.manager.id : personnelByKey.get(res.manager.key)!;
    await tx.personnel.update({ where: { id: personnelByKey.get(keyOf(res.data.employeeId))! }, data: { managerId } });
  }

  return plan;
}
