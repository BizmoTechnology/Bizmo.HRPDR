import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

/* Tipler: server/src/services/training-matrix.ts */

export type TrainingTrackStatus = "NOT_NEEDED" | "PLANNED" | "IN_PROGRESS" | "COMPLETED";
export type TrainingNeedStatus = "REQUIRED" | "PLAN" | "IN_PROGRESS" | "NOT_NEEDED" | "REASSESS";

export interface TrainingRecord {
  name: string;
  status: TrainingTrackStatus;
  trainer: string | null;
  plannedAt: string | null;
  completedAt: string | null;
  note: string | null;
}

export interface TrainingMatrixRow {
  name: string;
  total: number;
  ok: number;
  partial: number;
  nok: number;
  need: TrainingNeedStatus | null;
  record: TrainingRecord | null;
}

export interface TrainingMatrix {
  forms: Array<{ form: string; evaluatedAt: string }>;
  rows: TrainingMatrixRow[];
}

export const TRAINING_NEED: Record<TrainingNeedStatus, { label: string; chip: string }> = {
  REQUIRED: { label: "Eğitim zorunlu", chip: "bz-chip--danger" },
  PLAN: { label: "Eğitim planlayın", chip: "bz-chip--warning" },
  REASSESS: { label: "Yeniden değerlendirin", chip: "bz-chip--info" },
  IN_PROGRESS: { label: "Değerlendirme sürüyor", chip: "" },
  NOT_NEEDED: { label: "Eğitim gerekmiyor", chip: "bz-chip--success" },
};

export const TRACK_STATUS_LABEL: Record<TrainingTrackStatus, string> = {
  NOT_NEEDED: "Gerekmiyor",
  PLANNED: "Planlandı",
  IN_PROGRESS: "Devam ediyor",
  COMPLETED: "Tamamlandı",
};

const key = (personnelId: string) => ["personnel", "trainings", personnelId] as const;

export function useTrainingMatrix(personnelId: string, enabled: boolean) {
  return useQuery({
    queryKey: key(personnelId),
    queryFn: () =>
      api.get<{ data: TrainingMatrix }>(`/api/personnel/${personnelId}/trainings`).then((r) => r.data.data),
    enabled: !!personnelId && enabled,
  });
}

export function useSaveTraining(personnelId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: TrainingRecord) =>
      api.put<{ data: TrainingMatrix }>(`/api/personnel/${personnelId}/trainings`, data).then((r) => r.data.data),
    onSuccess: (data) => qc.setQueryData(key(personnelId), data),
  });
}
