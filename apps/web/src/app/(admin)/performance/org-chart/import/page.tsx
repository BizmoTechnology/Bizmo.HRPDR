"use client";

import { useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  CircleX,
  Download,
  FileSpreadsheet,
  Loader2,
  Minus,
  Network,
  Plus,
  RefreshCw,
  Rows3,
  TriangleAlert,
  Upload,
} from "lucide-react";
import {
  autoMap,
  bizmoDownload,
  decodeText,
  exportFileName,
  parseCsv,
  parseDateTr,
  readXlsx,
  toCsv,
  toXlsx,
  type ListField,
} from "@bizmo/theme/lists";
import { apiErrorMessage } from "@/lib/api";
import { usePermissions } from "@/lib/roles";
import {
  useApplyOrgImport,
  usePreviewOrgImport,
  type OrgImportBody,
  type OrgImportField,
  type OrgImportPlan,
  type OrgImportRow,
} from "@/hooks/use-reviews";

const MAX_ROWS = 5000;
const MAX_BYTES = 10 * 1024 * 1024;
const STEPS = ["Dosya", "Eşleştir", "Doğrula", "Aktar"] as const;

/** Dosya sütunları bu alanlara eşlenir; ad ve takma adlar Türkçe karakter ve boşluk duyarsız tanınır */
const FIELDS: (ListField & { key: OrgImportField; hint: string })[] = [
  { key: "employeeId", label: "Sicil No", required: true, hint: "Anahtar: varsa güncellenir, yoksa yeni personel", aliases: ["Sicil", "Sicil Numarası", "Personel No", "Çalışan No", "Employee ID", "Employee No"] },
  { key: "firstName", label: "Ad", hint: "Yeni personelde zorunlu", aliases: ["Adı", "İsim", "First Name"] },
  { key: "lastName", label: "Soyad", hint: "Yeni personelde zorunlu", aliases: ["Soyadı", "Last Name", "Surname"] },
  { key: "email", label: "E-posta", hint: "Yeni personelde zorunlu, kurumda tekil", aliases: ["Eposta", "E-mail", "Email", "Mail", "E-posta Adresi"] },
  { key: "position", label: "Pozisyon", hint: "Yeni personelde zorunlu", aliases: ["Unvan", "Ünvan", "Görev", "Title", "Kadro"] },
  { key: "department", label: "Departman", hint: "Ad ile eşleşir", aliases: ["Bölüm", "Birim", "Department"] },
  { key: "team", label: "Ekip", hint: "Departman içinde ad ile eşleşir", aliases: ["Takım", "Team", "Grup"] },
  { key: "managerEmployeeId", label: "Yönetici Sicil No", hint: "Boşsa var olan kişinin yöneticisi değişmez", aliases: ["Yönetici Sicil", "Yönetici No", "Amir Sicil No", "Bağlı Olduğu Sicil No", "Manager ID"] },
  { key: "phone", label: "Cep Telefonu", hint: "05XX XXX XX XX", aliases: ["Telefon", "Cep", "GSM", "Phone", "Mobile"] },
  { key: "hireDate", label: "İşe Giriş", hint: "GG.AA.YYYY", aliases: ["İşe Giriş Tarihi", "Giriş Tarihi", "Hire Date"] },
];

interface LoadedFile {
  name: string;
  headers: string[];
  rows: string[][];
}

type Filter = "all" | "skip" | "create" | "update";

export default function OrgChartImportPage() {
  const { canManage } = usePermissions();
  const [step, setStep] = useState(0);
  const [file, setFile] = useState<LoadedFile | null>(null);
  const [mapping, setMapping] = useState<(string | null)[]>([]);
  const [autoMapping, setAutoMapping] = useState<(string | null)[]>([]);
  const [createMissing, setCreateMissing] = useState(false);
  const [plan, setPlan] = useState<OrgImportPlan | null>(null);
  const [result, setResult] = useState<OrgImportPlan | null>(null);
  const preview = usePreviewOrgImport();
  const apply = useApplyOrgImport();

  if (!canManage) {
    return (
      <div className="bz-card">
        <div className="bz-empty">
          <span className="bz-icon-box">
            <Network />
          </span>
          <p className="bz-empty__title">İçe aktarma yetkiniz yok</p>
          <p className="bz-empty__text">Org şemasını yalnız İK yöneticileri içe aktarabilir.</p>
          <Link href="/performance/org-chart" className="bz-btn bz-btn--soft mt-2">
            Org şemasına dön
          </Link>
        </div>
      </div>
    );
  }

  function buildBody(withCreateMissing = createMissing): OrgImportBody {
    const rows: OrgImportRow[] = file!.rows.map((cells, i) => {
      const r: OrgImportRow = { row: i + 2 };
      mapping.forEach((key, ci) => {
        if (!key) return;
        const raw = (cells[ci] ?? "").trim();
        if (!raw) return;
        // Tarih GG.AA.YYYY → YYYY-AA-GG; anlaşılmazsa olduğu gibi gider, sunucu satırı hatalı işaretler
        r[key as OrgImportField] = key === "hireDate" ? (parseDateTr(raw) ?? raw) : raw;
      });
      return r;
    });
    return { fileName: file!.name, createMissing: withCreateMissing, rows };
  }

  async function runPreview(withCreateMissing = createMissing) {
    try {
      setPlan(await preview.mutateAsync(buildBody(withCreateMissing)));
      setStep(2);
    } catch {
      /* hata kartı preview.error ile gösterilir */
    }
  }

  async function runImport() {
    setStep(3);
    try {
      setResult(await apply.mutateAsync(buildBody()));
    } catch {
      /* hata kartı apply.error ile gösterilir */
    }
  }

  function reset() {
    setStep(0);
    setFile(null);
    setPlan(null);
    setResult(null);
    preview.reset();
    apply.reset();
  }

  return (
    <div className="mx-auto w-full max-w-5xl">
      <div className="bz-page-header">
        <div className="bz-page-header__text">
          <h1 className="bz-page-header__title">Org şemasını içe aktar</h1>
          <p className="bz-page-header__sub">
            Excel (XLSX) ya da CSV dosyasından personeli ve kimin kime bağlı olduğunu toplu aktarın. Önce deneme yapılır;
            sonuçları görmeden hiçbir şey yazılmaz.
          </p>
        </div>
        <Link href="/performance/org-chart" className="bz-btn bz-btn--ghost">
          <ArrowLeft />
          Org şeması
        </Link>
      </div>

      <div className="bz-card p-4 sm:p-5">
        <div className="bz-import">
          <ol className="bz-stepper" aria-label="Adımlar">
            {STEPS.map((s, i) => (
              <li
                key={s}
                className="bz-step"
                data-state={i < step ? "done" : i === step ? "current" : "todo"}
                aria-current={i === step ? "step" : undefined}
              >
                <span className="bz-step__bar" />
                <span className="bz-step__label">{s}</span>
              </li>
            ))}
          </ol>

          {step === 0 && (
            <FileStep
              onLoaded={(f) => {
                const m = autoMap(f.headers, FIELDS);
                setFile(f);
                setMapping(m);
                setAutoMapping(m);
                setPlan(null);
                setStep(1);
              }}
            />
          )}

          {step === 1 && file && (
            <MapStep
              file={file}
              mapping={mapping}
              autoMapping={autoMapping}
              onChange={setMapping}
              busy={preview.isPending}
              error={preview.isError ? apiErrorMessage(preview.error, "Doğrulama yapılamadı") : null}
              onBack={reset}
              onNext={() => void runPreview()}
            />
          )}

          {step === 2 && file && plan && (
            <ValidateStep
              file={file}
              mapping={mapping}
              plan={plan}
              createMissing={createMissing}
              busy={preview.isPending}
              onCreateMissing={(v) => {
                setCreateMissing(v);
                void runPreview(v);
              }}
              onBack={() => setStep(1)}
              onRun={() => void runImport()}
            />
          )}

          {step === 3 && (
            <RunStep
              pending={apply.isPending}
              error={apply.isError ? apiErrorMessage(apply.error, "İçe aktarma yapılamadı") : null}
              result={result}
              onRetry={() => setStep(2)}
              onAgain={reset}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/* ───────────── 1 · Dosya ───────────── */

function FileStep({ onLoaded }: { onLoaded: (f: LoadedFile) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState(false);

  async function load(f: File) {
    setError(null);
    if (f.size > MAX_BYTES) return setError("Dosya 10 MB'tan büyük.");
    setReading(true);
    try {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const isXlsx = /\.xlsx$/i.test(f.name) || (bytes[0] === 0x50 && bytes[1] === 0x4b);
      if (/\.xls$/i.test(f.name) && !isXlsx) throw new Error("Eski .xls biçimi desteklenmiyor; Excel'de “XLSX olarak kaydet” deyin.");
      const t = isXlsx ? await readXlsx(bytes) : parseCsv(decodeText(bytes));
      if (!t.headers.some(Boolean)) throw new Error("Dosyada başlık satırı yok.");
      if (t.rows.length === 0) throw new Error("Başlığın altında satır yok.");
      if (t.rows.length > MAX_ROWS) throw new Error(`En çok ${MAX_ROWS} satır aktarılabilir (dosyada ${t.rows.length}).`);
      onLoaded({ name: f.name, headers: t.headers, rows: t.rows });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Dosya okunamadı.");
    } finally {
      setReading(false);
      if (input.current) input.current.value = "";
    }
  }

  function template(kind: "xlsx" | "csv") {
    const cols = FIELDS.map((f) => ({ key: f.key, label: f.label }));
    const name = exportFileName("org şeması şablonu", kind);
    bizmoDownload(kind === "xlsx" ? toXlsx([], cols, { sheet: "Org şeması" }) : toCsv([], cols), name);
  }

  return (
    <>
      <label
        className="bz-dropzone"
        data-dragging={dragging || undefined}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer.files[0];
          if (f) void load(f);
        }}
      >
        {reading ? <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" /> : <Upload className="h-6 w-6" aria-hidden="true" />}
        <b>{reading ? "Dosya okunuyor…" : "Dosyayı bırakın ya da seçin"}</b>
        <span className="bz-hint">XLSX ya da CSV (UTF-8 veya Türkçe Windows) · ilk sayfa · en çok {MAX_ROWS} satır</span>
        <input
          ref={input}
          type="file"
          accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="sr-only"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void load(f);
          }}
        />
      </label>

      {error && (
        <div className="bz-callout" data-tone="danger" role="alert">
          <b>Dosya okunamadı:</b> {error}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="button" className="bz-btn bz-btn--sm" onClick={() => template("xlsx")}>
          <FileSpreadsheet />
          Boş şablon (XLSX)
        </button>
        <button type="button" className="bz-btn bz-btn--sm bz-btn--ghost" onClick={() => template("csv")}>
          <Download />
          Boş şablon (CSV)
        </button>
      </div>

      <div>
        <p className="bz-label mb-2">Sütunlar</p>
        <ul className="grid gap-x-6 gap-y-1.5 text-[13px] sm:grid-cols-2">
          {FIELDS.map((f) => (
            <li key={f.key} className="flex gap-2">
              <b className="min-w-[132px] text-foreground">
                {f.label}
                {f.required && " *"}
              </b>
              <span className="text-fg2">{f.hint}</span>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-xs text-fg3">
          Sütun adları farklı olabilir (ör. “Unvan”, “Bölüm”, “Amir Sicil No”); sonraki adımda eşleştirirsiniz. En üst
          yöneticinin Yönetici Sicil No hücresi boş bırakılır.
        </p>
      </div>
    </>
  );
}

/* ───────────── 2 · Eşleştir ───────────── */

function MapStep({
  file,
  mapping,
  autoMapping,
  onChange,
  busy,
  error,
  onBack,
  onNext,
}: {
  file: LoadedFile;
  mapping: (string | null)[];
  autoMapping: (string | null)[];
  onChange: (m: (string | null)[]) => void;
  busy: boolean;
  error: string | null;
  onBack: () => void;
  onNext: () => void;
}) {
  const missing = FIELDS.filter((f) => f.required && !mapping.includes(f.key));
  const hasManager = mapping.includes("managerEmployeeId");

  return (
    <>
      <div className="bz-import__file">
        <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
        <b>{file.name}</b>
        <span>
          {file.rows.length} satır · {file.headers.length} sütun
        </span>
      </div>

      <ul className="bz-map">
        {file.headers.map((h, i) => {
          const k = mapping[i] ?? null;
          const state = !k ? "ignored" : autoMapping[i] === k ? "auto" : "manual";
          const sample = file.rows
            .slice(0, 3)
            .map((r) => r[i])
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={i} className="bz-map__row" data-state={state}>
              <div className="bz-map__source">
                <div className="bz-map__name">{h || `Sütun ${i + 1}`}</div>
                <div className="bz-map__sample">{sample || "boş"}</div>
              </div>
              <ArrowRight className="bz-map__arrow" aria-hidden="true" />
              <select
                className="bz-field bz-field--sm"
                aria-label={`${h || `Sütun ${i + 1}`} sütununun alanı`}
                value={k ?? ""}
                onChange={(e) => {
                  const next = [...mapping];
                  next[i] = e.target.value || null;
                  onChange(next);
                }}
              >
                <option value="">Yok say</option>
                {FIELDS.map((f) => (
                  <option key={f.key} value={f.key} disabled={mapping.includes(f.key) && f.key !== k}>
                    {f.label}
                    {f.required ? " *" : ""}
                  </option>
                ))}
              </select>
              <span className="bz-map__state">
                {state === "auto" ? (
                  <span className="bz-chip bz-chip--success bz-chip--sm">Otomatik</span>
                ) : state === "manual" ? (
                  <span className="bz-chip bz-chip--info bz-chip--sm">Elle</span>
                ) : (
                  <span className="bz-chip bz-chip--outline bz-chip--sm">Yok sayılır</span>
                )}
              </span>
            </li>
          );
        })}
      </ul>

      {missing.length > 0 && (
        <div className="bz-callout" data-tone="danger">
          <b>Zorunlu alan eşleşmedi:</b> {missing.map((f) => f.label).join(", ")}. Bir sütunu bu alana bağlayın.
        </div>
      )}
      {missing.length === 0 && !hasManager && (
        <div className="bz-callout" data-tone="warning">
          <b>Yönetici Sicil No eşleşmedi.</b> Personel aktarılır ama kimin kime bağlı olduğu değişmez.
        </div>
      )}
      {error && (
        <div className="bz-callout" data-tone="danger" role="alert">
          {error}
        </div>
      )}

      <div className="bz-import__actions">
        <button type="button" className="bz-btn" onClick={onBack}>
          Başka dosya
        </button>
        <button type="button" className="bz-btn bz-btn--primary" disabled={missing.length > 0 || busy} onClick={onNext}>
          {busy && <Loader2 className="animate-spin" />}
          Doğrula
        </button>
      </div>
    </>
  );
}

/* ───────────── 3 · Doğrula ───────────── */

const SHOWN_ROWS = 200;

function ValidateStep({
  file,
  mapping,
  plan,
  createMissing,
  busy,
  onCreateMissing,
  onBack,
  onRun,
}: {
  file: LoadedFile;
  mapping: (string | null)[];
  plan: OrgImportPlan;
  createMissing: boolean;
  busy: boolean;
  onCreateMissing: (v: boolean) => void;
  onBack: () => void;
  onRun: () => void;
}) {
  const s = plan.summary;
  const [filter, setFilter] = useState<Filter>(s.error > 0 ? "skip" : "all");
  const rows = useMemo(() => plan.rows.filter((r) => filter === "all" || r.action === filter), [plan.rows, filter]);
  const raw = (rowNo: number, key: OrgImportField) => {
    const ci = mapping.indexOf(key);
    return ci < 0 ? "" : (file.rows[rowNo - 2]?.[ci] ?? "");
  };
  const missingRefs = plan.rows.some((r) => r.issues.some((i) => i.field === "department" || i.field === "team"));
  const writes = s.create + s.update;

  function downloadErrors() {
    const bad = plan.rows.filter((r) => r.action === "skip");
    const cols = [...file.headers.map((h, i) => ({ key: String(i), label: h || `Sütun ${i + 1}` })), { key: "err", label: "Hata" }];
    const data = bad.map((r) => ({
      ...Object.fromEntries((file.rows[r.row - 2] ?? []).map((v, i) => [String(i), v])),
      err: r.issues.map((i) => i.message).join("; "),
    }));
    bizmoDownload(toCsv(data, cols), exportFileName("org şeması hatalı satırlar", "csv"));
  }

  const tabs: { key: Filter; label: string; n: number }[] = [
    { key: "all", label: "Tümü", n: s.total },
    { key: "skip", label: "Hatalı", n: s.error },
    { key: "create", label: "Yeni", n: s.create },
    { key: "update", label: "Güncellenecek", n: s.update },
  ];

  return (
    <>
      <div className="bz-import__summary">
        <Stat tone="success" n={s.create} label="yeni personel" icon={<Plus />} />
        <Stat tone="info" n={s.update} label="güncellenecek" icon={<RefreshCw />} />
        <Stat tone="neutral" n={s.unchanged} label="değişmeyecek" icon={<Minus />} />
        <Stat tone="danger" n={s.error} label="hatalı · atlanır" icon={<CircleX />} />
        <Stat tone="neutral" n={s.total} label="toplam satır" icon={<Rows3 />} />
      </div>

      {(missingRefs || createMissing) && (
        <label className="bz-check">
          <input type="checkbox" checked={createMissing} disabled={busy} onChange={(e) => onCreateMissing(e.target.checked)} />
          Bulunamayan departman ve ekipleri oluştur
          {busy && <Loader2 className="ml-1 h-4 w-4 animate-spin" aria-hidden="true" />}
        </label>
      )}
      {(plan.newDepartments.length > 0 || plan.newTeams.length > 0) && (
        <div className="bz-callout" data-tone="info">
          {plan.newDepartments.length > 0 && (
            <p>
              <b>Oluşturulacak departmanlar:</b> {plan.newDepartments.join(", ")}
            </p>
          )}
          {plan.newTeams.length > 0 && (
            <p>
              <b>Oluşturulacak ekipler:</b> {plan.newTeams.map((t) => `${t.team} (${t.department})`).join(", ")}
            </p>
          )}
        </div>
      )}

      <div className="bz-tabs bz-tabs--pill max-w-full self-start" role="tablist" aria-label="Satırları süz">
        {tabs.map((t) => (
          <button key={t.key} type="button" role="tab" aria-selected={filter === t.key} className="bz-tab" onClick={() => setFilter(t.key)}>
            {t.label} <span className="tabular-nums text-fg3">{t.n}</span>
          </button>
        ))}
      </div>

      <div className="bz-table-wrap">
        <table className="bz-table">
          <thead>
            <tr>
              <th scope="col">Satır</th>
              <th scope="col">İşlem</th>
              <th scope="col">Sicil No</th>
              <th scope="col">Ad Soyad</th>
              <th scope="col" className="hidden md:table-cell">
                Yönetici
              </th>
              <th scope="col">Ayrıntı</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, SHOWN_ROWS).map((r) => {
              const bad = new Set(r.issues.filter((i) => i.level === "error").map((i) => i.field));
              return (
                <tr key={r.row}>
                  <td className="bz-import__rowno">{r.row}</td>
                  <td>
                    <ActionChip action={r.action} />
                  </td>
                  <td className={bad.has("employeeId") ? "bz-cell-invalid" : undefined}>{r.employeeId ?? raw(r.row, "employeeId")}</td>
                  <td className={bad.has("firstName") || bad.has("lastName") ? "bz-cell-invalid" : undefined}>
                    {r.name || <span className="text-fg3">—</span>}
                  </td>
                  <td className={`hidden md:table-cell ${bad.has("managerEmployeeId") ? "bz-cell-invalid" : ""}`}>
                    {raw(r.row, "managerEmployeeId") || <span className="text-fg3">—</span>}
                  </td>
                  <td className="min-w-[220px] whitespace-normal py-2 text-[12.5px]">
                    {r.issues.length > 0 ? (
                      <ul className="bz-import__issues">
                        {r.issues.map((i, k) => (
                          <li key={k} data-level={i.level}>
                            {i.level === "error" ? (
                              <CircleX className="mt-0.5 h-3.5 w-3.5 flex-none text-danger" aria-label="Hata" />
                            ) : (
                              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 flex-none text-warning" aria-label="Uyarı" />
                            )}
                            <span>{i.message}</span>
                          </li>
                        ))}
                      </ul>
                    ) : r.changes.length > 0 ? (
                      <span className="text-fg2">{r.changes.join(", ")}</span>
                    ) : (
                      <span className="text-fg3">{r.action === "create" ? "Yeni kayıt" : "Değişiklik yok"}</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={6} className="py-6 text-center text-fg3">
                  Bu süzgeçte satır yok.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {rows.length > SHOWN_ROWS && (
        <p className="text-xs text-fg3">
          İlk {SHOWN_ROWS} satır gösteriliyor ({rows.length} satırdan). Hatalı satırların tamamını CSV olarak indirebilirsiniz.
        </p>
      )}

      <div className="bz-import__actions">
        <button type="button" className="bz-btn mr-auto" onClick={onBack}>
          <ArrowLeft />
          Eşleştirmeye dön
        </button>
        {s.error > 0 && (
          <button type="button" className="bz-btn" onClick={downloadErrors}>
            <Download />
            Hatalı satırları indir (CSV)
          </button>
        )}
        <button type="button" className="bz-btn bz-btn--primary" disabled={writes === 0 || busy} onClick={onRun}>
          {writes > 0 ? `${writes} kaydı aktar` : "Aktarılacak değişiklik yok"}
        </button>
      </div>
    </>
  );
}

function Stat({ tone, n, label, icon }: { tone: string; n: number; label: string; icon: ReactNode }) {
  return (
    <div className="bz-import__stat" data-tone={tone}>
      <b>{n}</b>
      <span>
        {icon}
        {label}
      </span>
    </div>
  );
}

function ActionChip({ action }: { action: OrgImportPlan["rows"][number]["action"] }) {
  if (action === "skip") return <span className="bz-chip bz-chip--danger bz-chip--sm">Atla</span>;
  if (action === "update") return <span className="bz-chip bz-chip--info bz-chip--sm">Güncelle</span>;
  if (action === "unchanged") return <span className="bz-chip bz-chip--outline bz-chip--sm">Aynı</span>;
  return <span className="bz-chip bz-chip--success bz-chip--sm">Yeni</span>;
}

/* ───────────── 4 · Aktar ───────────── */

function RunStep({
  pending,
  error,
  result,
  onRetry,
  onAgain,
}: {
  pending: boolean;
  error: string | null;
  result: OrgImportPlan | null;
  onRetry: () => void;
  onAgain: () => void;
}) {
  if (pending) {
    return (
      <div className="flex items-center gap-3 py-6" aria-live="polite">
        <Loader2 className="h-5 w-5 animate-spin text-accent" aria-hidden="true" />
        <b>Aktarılıyor…</b>
        <span className="text-[13px] text-fg2">Tüm satırlar tek işlemde yazılır; yarıda kalırsa hiçbiri yazılmaz.</span>
      </div>
    );
  }
  if (error || !result) {
    return (
      <>
        <div className="bz-callout" data-tone="danger" role="alert">
          <AlertCircle className="mr-1 inline h-4 w-4 align-[-3px]" aria-hidden="true" />
          <b>İçe aktarma yapılamadı:</b> {error ?? "Bilinmeyen hata"}. Hiçbir değişiklik yazılmadı.
        </div>
        <div className="bz-import__actions">
          <button type="button" className="bz-btn" onClick={onRetry}>
            Doğrulamaya dön
          </button>
        </div>
      </>
    );
  }
  const s = result.summary;
  return (
    <>
      <div className="bz-callout" data-tone="success" aria-live="polite">
        <CheckCircle2 className="mr-1 inline h-4 w-4 align-[-3px]" aria-hidden="true" />
        <b>
          {s.create} personel eklendi, {s.update} güncellendi.
        </b>{" "}
        {s.error > 0 && `${s.error} hatalı satır atlandı. `}
        {result.newDepartments.length > 0 && `${result.newDepartments.length} departman oluşturuldu. `}
        {result.newTeams.length > 0 && `${result.newTeams.length} ekip oluşturuldu. `}
        Yeni personelin portal şifresi yoktur; gerekirse personel kaydından verin.
      </div>
      <div className="bz-import__actions">
        <button type="button" className="bz-btn mr-auto" onClick={onAgain}>
          Başka dosya aktar
        </button>
        <Link href="/personnel" className="bz-btn">
          Personel listesi
        </Link>
        <Link href="/performance/org-chart" className="bz-btn bz-btn--primary">
          <Network />
          Org şemasını gör
        </Link>
      </div>
    </>
  );
}

