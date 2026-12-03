"use client";

import { useState } from "react";
import Link from "next/link";
import { GraduationCap, Info, Loader2, Pencil } from "lucide-react";
import { toast } from "sonner";
import { Tour } from "@ph/ui";
import { apiErrorMessage } from "@/lib/api";
import { usePermissions } from "@/lib/roles";
import { Dialog } from "@/components/performance/Dialog";
import {
  TRACK_STATUS_LABEL,
  TRAINING_NEED,
  useSaveTraining,
  useTrainingMatrix,
  type TrainingMatrixRow,
  type TrainingRecord,
  type TrainingTrackStatus,
} from "@/hooks/use-trainings";
import { CareerDateField, formatIsoDay, toIsoDay } from "./career/CareerDateField";

/**
 * Eğitim matrisi: yönetici formlarından çıkan ihtiyaç (salt okunur) ve İK'nın takip
 * bilgisi (durum, eğitmen, tarihler).
 */
export function TrainingTab({ personnelId, readOnly }: { personnelId: string; readOnly: boolean }) {
  const { canManage, canAnalyze } = usePermissions();
  const { data, isLoading, isError, error } = useTrainingMatrix(personnelId, canAnalyze);
  const [editing, setEditing] = useState<TrainingMatrixRow | null>(null);
  const editable = canManage && !readOnly;

  if (!canAnalyze) {
    return (
      <div className="bz-empty">
        <p className="bz-empty__title">Eğitim matrisini görme yetkiniz yok</p>
        <p className="bz-empty__text">Değerlendirme sonuçları yalnız İK ve analist rollerine açıktır.</p>
      </div>
    );
  }
  if (isLoading) return <div className="bz-skeleton h-64 w-full rounded-2xl" aria-busy="true" />;
  if (isError || !data) {
    return (
      <div role="alert" className="bz-alert bz-alert--danger">
        <Info aria-hidden="true" />
        <div>
          <p className="bz-alert__title">Eğitim matrisi yüklenemedi</p>
          <p>{apiErrorMessage(error, "Lütfen sayfayı yenileyin.")}</p>
        </div>
      </div>
    );
  }
  if (data.rows.length === 0) {
    return (
      <div className="bz-empty">
        <span className="bz-icon-box" aria-hidden="true">
          <GraduationCap />
        </span>
        <p className="bz-empty__title">Henüz eğitim ihtiyacı yok</p>
        <p className="bz-empty__text">
          Yönetici, personeli bir yetkinlik formuyla (ör. CNC Operatörü Yetkinlik) değerlendirince ihtiyaçlar burada listelenir.
        </p>
        {editable && (
          <Link href="/performance/cycles/new" className="bz-btn bz-btn--soft">
            Değerlendirme başlat
          </Link>
        )}
      </div>
    );
  }

  return (
    <section aria-labelledby="training-title">
      <div className="mb-3 flex flex-wrap items-start gap-2">
        <div className="mr-auto min-w-0">
          <h3 id="training-title" className="text-[15px] font-bold text-foreground">
            Eğitim matrisi
          </h3>
          <p id="training-sources" className="text-xs text-fg3">
            {data.forms.length > 0
              ? `Kaynak: ${data.forms.map((f) => `${f.form} (${formatIsoDay(f.evaluatedAt)})`).join(" · ")}`
              : "Bu eğitimlerin güncel değerlendirmesi yok."}
          </p>
        </div>
        <Tour
          id="egitim-matrisi-1"
          steps={[
            {
              target: "#training-sources",
              title: "İhtiyaç formlardan gelir",
              text: "Her yetkinlik formunun en son sonucu burada birleşir. Yeni değerlendirme yapılınca matris kendiliğinden güncellenir.",
            },
            {
              target: "[data-tour=training-need]",
              title: "Ne yapılması gerektiğini okuyun",
              text: "NOK varsa eğitim zorunlu, yalnız Kısmen varsa eğitim planlanır. Eğitim tamamlanınca “Yeniden değerlendirin” yazar.",
            },
            {
              target: editable ? "[data-tour=training-edit]" : "[data-tour=training-track]",
              title: "Eğitimi takip edin",
              text: editable
                ? "Kalemle durumu, eğitmeni, planlanan ve tamamlanan tarihi girin."
                : "Eğitimin durumu, eğitmeni ve tarihleri burada görünür.",
            },
          ]}
        />
      </div>

      <div className="bz-table-wrap">
        <table className="bz-table">
          <thead>
            <tr>
              <th scope="col">Eğitim</th>
              <th scope="col" className="hidden sm:table-cell">OK / Kısmen / NOK</th>
              <th scope="col">İhtiyaç</th>
              <th scope="col">Takip</th>
              {editable && (
                <th scope="col">
                  <span className="sr-only">İşlem</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {data.rows.map((r, i) => (
              <tr key={r.name}>
                <td className="min-w-[150px] whitespace-normal py-2 font-semibold text-foreground">{r.name}</td>
                <td className="hidden tabular-nums sm:table-cell">
                  {r.total > 0 ? `${r.ok} / ${r.partial} / ${r.nok}` : "—"}
                </td>
                <td data-tour={i === 0 ? "training-need" : undefined}>
                  {r.need ? (
                    <span className={`bz-chip bz-chip--sm ${TRAINING_NEED[r.need].chip}`}>{TRAINING_NEED[r.need].label}</span>
                  ) : (
                    <span className="text-fg3">Ölçüm yok</span>
                  )}
                </td>
                <td data-tour={i === 0 ? "training-track" : undefined} className="min-w-[130px] whitespace-normal py-2">
                  {r.record ? <Track record={r.record} /> : <span className="text-fg3">—</span>}
                </td>
                {editable && (
                  <td className="w-10">
                    <button
                      type="button"
                      data-tour={i === 0 ? "training-edit" : undefined}
                      className="bz-icon-btn bz-icon-btn--sm"
                      aria-label={`${r.name}: takibi düzenle`}
                      title="Takibi düzenle"
                      onClick={() => setEditing(r)}
                    >
                      <Pencil className="h-4 w-4" />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && <TrainingDialog personnelId={personnelId} row={editing} onClose={() => setEditing(null)} />}
    </section>
  );
}

function Track({ record }: { record: TrainingRecord }) {
  const details = [
    record.trainer,
    record.status === "COMPLETED" ? formatIsoDay(record.completedAt) : formatIsoDay(record.plannedAt),
  ].filter(Boolean);
  return (
    <>
      <p className="text-[13px] text-foreground">{TRACK_STATUS_LABEL[record.status]}</p>
      {details.length > 0 && <p className="text-xs text-fg3">{details.join(" · ")}</p>}
      {record.note && <p className="text-xs text-fg2">{record.note}</p>}
    </>
  );
}

function TrainingDialog({ personnelId, row, onClose }: { personnelId: string; row: TrainingMatrixRow; onClose: () => void }) {
  const save = useSaveTraining(personnelId);
  const [form, setForm] = useState<TrainingRecord>(
    row.record ?? { name: row.name, status: "PLANNED", trainer: null, plannedAt: null, completedAt: null, note: null },
  );
  const set = (patch: Partial<TrainingRecord>) => setForm((f) => ({ ...f, ...patch }));

  async function submit() {
    try {
      await save.mutateAsync(form);
      toast.success("Eğitim takibi kaydedildi");
      onClose();
    } catch (err) {
      toast.error(apiErrorMessage(err, "Eğitim takibi kaydedilemedi"));
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={row.name}
      description="Eğitim takibi"
      footer={
        <>
          <button type="button" className="bz-btn" onClick={onClose}>
            Vazgeç
          </button>
          <button
            type="button"
            className="bz-btn bz-btn--primary"
            disabled={save.isPending || (form.status === "COMPLETED" && !form.completedAt)}
            onClick={() => void submit()}
          >
            {save.isPending && <Loader2 className="animate-spin" />}
            Kaydet
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="bz-form-row">
          <label className="bz-label" htmlFor="training-status">
            Eğitim durumu
          </label>
          <select
            id="training-status"
            className="bz-field"
            value={form.status}
            onChange={(e) => {
              const status = e.target.value as TrainingTrackStatus;
              set({ status, completedAt: status === "COMPLETED" ? (form.completedAt ?? toIsoDay(new Date())) : null });
            }}
          >
            {(Object.keys(TRACK_STATUS_LABEL) as TrainingTrackStatus[]).map((s) => (
              <option key={s} value={s}>
                {TRACK_STATUS_LABEL[s]}
              </option>
            ))}
          </select>
        </div>
        <div className="bz-form-row">
          <label className="bz-label" htmlFor="training-trainer">
            Eğitmen
          </label>
          <input
            id="training-trainer"
            className="bz-field"
            maxLength={200}
            value={form.trainer ?? ""}
            onChange={(e) => set({ trainer: e.target.value || null })}
          />
        </div>
        <div className="bz-form-row">
          <span className="bz-label">Planlanan tarih</span>
          <CareerDateField label="Planlanan tarih" placeholder="Tarih seçin" value={form.plannedAt} onChange={(v) => set({ plannedAt: v })} />
        </div>
        {form.status === "COMPLETED" && (
          <div className="bz-form-row">
            <span className="bz-label">Tamamlanma tarihi</span>
            <CareerDateField label="Tamamlanma tarihi" placeholder="Tarih seçin" value={form.completedAt} onChange={(v) => set({ completedAt: v })} />
            {!form.completedAt && <span className="bz-error-text">Tamamlanma tarihini seçin.</span>}
          </div>
        )}
        <div className="bz-form-row">
          <label className="bz-label" htmlFor="training-note">
            Not
          </label>
          <textarea
            id="training-note"
            className="bz-field min-h-[72px] py-2"
            maxLength={1000}
            value={form.note ?? ""}
            onChange={(e) => set({ note: e.target.value || null })}
          />
        </div>
      </div>
    </Dialog>
  );
}
