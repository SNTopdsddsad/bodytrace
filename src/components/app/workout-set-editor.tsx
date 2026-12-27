"use client";

import { useMemo, useRef, useState } from "react";
import NumberFlow from "@number-flow/react";
import {
  CopyPlus,
  Equal,
  Flame,
  History,
  LoaderCircle,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api, ApiError } from "@/lib/api-client";
import { withRequestTimeout } from "@/lib/request-timeout";
import {
  WORKOUT_INTENSITIES,
  WORKOUT_INTENSITY_LABELS,
  WORKOUT_MAX_CALORIES_KCAL,
  WORKOUT_MAX_DURATION_MINUTES,
  WORKOUT_MAX_SETS,
  WORKOUT_MAX_WEIGHT_KG,
  WORKOUT_MIN_WEIGHT_KG,
  computeWorkoutMetrics,
  formatCaloriesKcal,
  formatDurationMinutes,
  formatKg,
  formatSetsCompact,
  formatSignedKg,
  formatVolumeKg,
  round1,
  round2,
  workoutLogSchemas,
  type WorkoutIntensity,
  type WorkoutLogEntry,
  type WorkoutMode,
  type WorkoutPreviousHint,
  type WorkoutSet,
} from "@/lib/workouts";
import { InlineConfirmButton } from "./inline-confirm-button";

type DraftSetRow = {
  key: string;
  weight: string;
  reps: string;
};

function makeRow(weight = "", reps = ""): DraftSetRow {
  return { key: crypto.randomUUID(), weight, reps };
}

function rowsFromSets(sets: WorkoutSet[]): DraftSetRow[] {
  if (sets.length === 0) return [makeRow()];
  return sets.map((item) => makeRow(String(item.weightKg), String(item.reps)));
}

export function WorkoutSetEditor({
  exerciseId,
  exerciseName,
  mode,
  date,
  today,
  existingLog,
  previousHint,
  onSaved,
  onCancel,
  onRefreshSync,
}: {
  exerciseId: string | null;
  exerciseName: string;
  mode: WorkoutMode;
  date: string;
  today: string;
  existingLog: WorkoutLogEntry | null;
  previousHint: WorkoutPreviousHint | null;
  onSaved: () => void;
  onCancel: () => void;
  onRefreshSync: () => void;
}) {
  const effectiveMode: WorkoutMode = existingLog?.mode ?? mode;
  const prefilledFromPrevious = !existingLog && Boolean(previousHint);

  const [rows, setRows] = useState<DraftSetRow[]>(() => {
    if (existingLog) return rowsFromSets(existingLog.sets);
    if (previousHint && previousHint.mode === "sets") return rowsFromSets(previousHint.sets);
    return [makeRow("", "10"), makeRow("", "10"), makeRow("", "10")];
  });
  const [durationMinutes, setDurationMinutes] = useState<string>(() => {
    if (existingLog?.durationMinutes) return String(existingLog.durationMinutes);
    if (previousHint?.durationMinutes) return String(previousHint.durationMinutes);
    return "30";
  });
  const [intensity, setIntensity] = useState<WorkoutIntensity | null>(() => {
    if (existingLog) return existingLog.intensity;
    if (previousHint?.mode === "duration") return previousHint.intensity;
    return null;
  });
  const [caloriesInput, setCaloriesInput] = useState<string>(() =>
    existingLog?.caloriesKcal ? String(existingLog.caloriesKcal) : "",
  );
  const [note, setNote] = useState(existingLog?.note ?? "");
  const [error, setError] = useState("");
  const [unknownOutcome, setUnknownOutcome] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const pendingRequestIdRef = useRef<string | null>(null);

  function markDirty() {
    pendingRequestIdRef.current = null;
    setUnknownOutcome(false);
    setError("");
  }

  function updateRow(key: string, field: "weight" | "reps", value: string) {
    markDirty();
    setRows((prev) =>
      prev.map((row) => (row.key === key ? { ...row, [field]: value } : row)),
    );
  }

  function removeRow(key: string) {
    if (rows.length <= 1) return;
    markDirty();
    setRows((prev) => prev.filter((row) => row.key !== key));
  }

  function addBlankRow() {
    if (rows.length >= WORKOUT_MAX_SETS) return;
    markDirty();
    setRows((prev) => [...prev, makeRow("", prev[prev.length - 1]?.reps ?? "10")]);
  }

  function duplicateLastRow() {
    if (rows.length >= WORKOUT_MAX_SETS) return;
    markDirty();
    setRows((prev) => {
      const last = prev[prev.length - 1];
      return [...prev, makeRow(last?.weight ?? "", last?.reps ?? "10")];
    });
  }

  function applyPrevious() {
    if (!previousHint) return;
    markDirty();
    if (effectiveMode === "duration") {
      if (previousHint.durationMinutes) setDurationMinutes(String(previousHint.durationMinutes));
      setIntensity(previousHint.intensity);
      toast.success(`已带入上次（${previousHint.date.slice(5)}）的时长设置`);
    } else {
      setRows(rowsFromSets(previousHint.sets));
      toast.success(`已带入上次（${previousHint.date.slice(5)}）的 ${previousHint.setCount} 组`);
    }
  }

  function stepDuration(delta: number) {
    markDirty();
    const current = Number(durationMinutes.trim());
    const base = Number.isFinite(current) && current > 0 ? Math.trunc(current) : 30;
    const next = Math.max(1, Math.min(WORKOUT_MAX_DURATION_MINUTES, base + delta));
    setDurationMinutes(String(next));
  }

  function shiftAllWeights(delta: number) {
    const hasAnyWeight = rows.some((r) => {
      if (!r.weight.trim()) return false;
      const num = Number(r.weight);
      return Number.isFinite(num) && num >= 0;
    });
    if (!hasAnyWeight) return;
    markDirty();
    setRows((prev) =>
      prev.map((row) => {
        if (!row.weight.trim()) return row;
        const num = Number(row.weight);
        if (!Number.isFinite(num) || num < 0) return row;
        const next = Math.max(WORKOUT_MIN_WEIGHT_KG, Math.min(WORKOUT_MAX_WEIGHT_KG, round2(num + delta)));
        return { ...row, weight: String(next) };
      }),
    );
  }

  function syncFirstWeightToAll() {
    const first = rows[0]?.weight.trim();
    const num = Number(first);
    if (!first || !Number.isFinite(num) || num < 0) return;
    markDirty();
    setRows((prev) => prev.map((row) => ({ ...row, weight: first })));
  }

  const firstWeightValid = useMemo(() => {
    const first = rows[0]?.weight.trim();
    if (!first) return false;
    const num = Number(first);
    return Number.isFinite(num) && num >= 0;
  }, [rows]);

  const hasMixedOrEmptyWeights = useMemo(() => {
    if (rows.length <= 1 || !firstWeightValid) return false;
    const first = rows[0].weight.trim();
    return rows.some((r) => r.weight.trim() !== first);
  }, [rows, firstWeightValid]);

  const livePreview = useMemo(() => {
    if (effectiveMode !== "sets") return null;
    const validSets: WorkoutSet[] = [];
    for (const row of rows) {
      if (!row.weight.trim() || !row.reps.trim()) continue;
      const w = Number(row.weight);
      const r = Number(row.reps);
      if (Number.isFinite(w) && w >= 0 && Number.isInteger(r) && r >= 1) {
        validSets.push({ weightKg: round2(w), reps: r });
      }
    }
    if (validSets.length === 0) return null;
    return computeWorkoutMetrics(validSets);
  }, [rows, effectiveMode]);

  const previewDelta = useMemo(() => {
    if (!livePreview || !previousHint || previousHint.mode !== "sets") return null;
    const diff = round2(livePreview.totalVolumeKg - previousHint.totalVolumeKg);
    const pct =
      previousHint.totalVolumeKg > 0
        ? round1((diff / previousHint.totalVolumeKg) * 100)
        : null;
    return { diff, pct };
  }, [livePreview, previousHint]);

  function parseCalories(): { ok: true; value: number | null } | { ok: false; message: string } {
    const trimmed = caloriesInput.trim();
    if (!trimmed) return { ok: true, value: null };
    const value = Number(trimmed);
    if (!Number.isInteger(value) || value < 1 || value > WORKOUT_MAX_CALORIES_KCAL) {
      return { ok: false, message: `消耗热量须为 1–${WORKOUT_MAX_CALORIES_KCAL} 的整数（留空表示不记录）` };
    }
    return { ok: true, value };
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (busyRef.current) return;

    const parsedCalories = parseCalories();
    if (!parsedCalories.ok) {
      setError(parsedCalories.message);
      return;
    }

    const schemas = workoutLogSchemas(today);
    const trimmedNote = note.trim() ? note.trim() : null;
    let bodyLog: Record<string, unknown>;

    if (effectiveMode === "duration") {
      const mins = Number(durationMinutes.trim());
      if (!durationMinutes.trim() || !Number.isInteger(mins) || mins < 1 || mins > WORKOUT_MAX_DURATION_MINUTES) {
        setError(`请填写 1–${WORKOUT_MAX_DURATION_MINUTES} 的整数分钟数`);
        return;
      }
      bodyLog = {
        mode: "duration",
        durationMinutes: mins,
        intensity,
        caloriesKcal: parsedCalories.value,
        note: trimmedNote,
      };
    } else {
      const sets: WorkoutSet[] = [];
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        const weightKg = Number(row.weight.trim());
        const reps = Number(row.reps.trim());
        if (!row.weight.trim() || !Number.isFinite(weightKg) || weightKg < 0) {
          setError(`第 ${i + 1} 组请填写不小于 0 的重量（kg，自重填 0）`);
          return;
        }
        if (!row.reps.trim() || !Number.isInteger(reps) || reps < 1) {
          setError(`第 ${i + 1} 组请填写大于 0 的整数次数`);
          return;
        }
        sets.push({ weightKg, reps });
      }
      bodyLog = {
        mode: "sets",
        sets,
        caloriesKcal: parsedCalories.value,
        note: trimmedNote,
      };
    }

    if (existingLog) {
      const parsed = schemas.update.safeParse({
        version: existingLog.version,
        log: bodyLog,
      });
      if (!parsed.success) {
        setError(parsed.error.issues[0]?.message ?? "请检查输入内容");
        return;
      }

      busyRef.current = true;
      setBusy(true);
      setError("");
      setUnknownOutcome(false);
      try {
        const { entry } = await withRequestTimeout((signal) =>
          api<{ entry: WorkoutLogEntry }>(`/api/v1/workouts/logs/${existingLog.id}`, {
            method: "PATCH",
            signal,
            body: JSON.stringify(parsed.data),
          }),
        );
        const summaryText =
          entry.mode === "duration" && entry.durationMinutes !== null
            ? formatDurationMinutes(entry.durationMinutes)
            : entry.totalVolumeKg === 0
              ? `自重共 ${entry.totalReps} 次`
              : `总容量 ${formatVolumeKg(entry.totalVolumeKg)} kg`;
        toast.success(`已更新「${exerciseName}」· ${summaryText}`);
        onSaved();
      } catch (err) {
        if (err instanceof ApiError && err.status === 409) {
          setError("这条记录已在别处更新，请点击「刷新核对」同步后再修改。");
          setUnknownOutcome(true);
        } else {
          setError(err instanceof Error ? err.message : "保存未完成，请核对后重试");
          if (!(err instanceof ApiError)) setUnknownOutcome(true);
        }
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
      return;
    }

    if (!exerciseId) {
      setError("原项目已删除，无法新建打卡");
      return;
    }

    const requestId = pendingRequestIdRef.current ?? crypto.randomUUID();
    pendingRequestIdRef.current = requestId;
    const parsed = schemas.create.safeParse({
      requestId,
      log: {
        exerciseId,
        date,
        ...bodyLog,
      },
    });
    if (!parsed.success) {
      pendingRequestIdRef.current = null;
      setError(parsed.error.issues[0]?.message ?? "请检查输入内容");
      return;
    }

    busyRef.current = true;
    setBusy(true);
    setError("");
    setUnknownOutcome(false);
    try {
      const { entry } = await withRequestTimeout((signal) =>
        api<{ entry: WorkoutLogEntry }>("/api/v1/workouts/logs", {
          method: "POST",
          signal,
          body: JSON.stringify(parsed.data),
        }),
      );
      pendingRequestIdRef.current = null;
      if (entry.mode === "duration" && entry.durationMinutes !== null) {
        const calText = entry.caloriesKcal ? ` · ${formatCaloriesKcal(entry.caloriesKcal)}` : "";
        toast.success(`已完成「${exerciseName}」· ${formatDurationMinutes(entry.durationMinutes)}${calText}`);
      } else {
        const prNote =
          entry.comparison.isVolumePr && entry.comparison.isMaxWeightPr
            ? " · 刷新容量与重量新高！"
            : entry.comparison.isVolumePr
              ? " · 刷新容量新高！"
              : entry.comparison.isMaxWeightPr
                ? " · 刷新重量新高！"
                : "";
        const summaryText =
          entry.totalVolumeKg === 0
            ? `自重共 ${entry.totalReps} 次`
            : `总容量 ${formatVolumeKg(entry.totalVolumeKg)} kg`;
        toast.success(`已完成「${exerciseName}」打卡 · ${summaryText}${prNote}`);
      }
      onSaved();
    } catch (err) {
      if (err instanceof ApiError && (err.status === 400 || err.status === 404 || err.status === 409)) {
        pendingRequestIdRef.current = null;
      }
      setError(err instanceof Error ? err.message : "保存结果未知，可先刷新核对或直接重试");
      if (!(err instanceof ApiError)) setUnknownOutcome(true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!existingLog || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await withRequestTimeout((signal) =>
        api(`/api/v1/workouts/logs/${existingLog.id}`, {
          method: "DELETE",
          signal,
          body: JSON.stringify({ version: existingLog.version }),
        }),
      );
      toast.success(`已撤销「${exerciseName}」当天打卡`);
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "撤销失败，请刷新核对");
      setUnknownOutcome(true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mt-3.5 space-y-3.5 rounded-2xl border bg-background/90 p-3.5 sm:p-4"
    >
      {/* 上次参考提示 */}
      {previousHint && previousHint.mode === effectiveMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-3 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
            <History className="size-3.5 shrink-0 text-primary" aria-hidden />
            <span className="truncate">
              {prefilledFromPrevious ? "已预填上次" : "上次参考"}（{previousHint.date.slice(5)}）：
              {effectiveMode === "duration" && previousHint.durationMinutes !== null ? (
                <span className="font-mono text-foreground">
                  {formatDurationMinutes(previousHint.durationMinutes)}
                  {previousHint.intensity ? ` · ${WORKOUT_INTENSITY_LABELS[previousHint.intensity]}` : ""}
                </span>
              ) : (
                <>
                  <span className="font-mono text-foreground">
                    {formatSetsCompact(previousHint.sets)}
                  </span>
                  {" · "}
                  <span className="font-mono">{formatVolumeKg(previousHint.totalVolumeKg)} kg</span>
                </>
              )}
            </span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={applyPrevious}
            className="h-7 shrink-0 rounded-lg px-2 text-[11px] text-primary hover:bg-secondary/70"
          >
            <RotateCcw className="size-3" aria-hidden />
            {prefilledFromPrevious ? "重置为上次" : "带入上次"}
          </Button>
        </div>
      )}

      {effectiveMode === "duration" ? (
        /* ── 时长模式录入区（无重量/次数/组间歇） ── */
        <div className="space-y-3">
          <div className="space-y-2 rounded-xl border bg-card p-3.5">
            <div className="flex items-center justify-between gap-2">
              <Label htmlFor={`duration-min-${exerciseId ?? existingLog?.id}`} className="text-xs font-semibold">
                训练时长（分钟）
              </Label>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => stepDuration(-5)}
                  className="inline-flex h-7 items-center rounded-lg border bg-background px-2 font-mono text-xs hover:border-primary/40"
                >
                  −5
                </button>
                <Input
                  id={`duration-min-${exerciseId ?? existingLog?.id}`}
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={WORKOUT_MAX_DURATION_MINUTES}
                  step={1}
                  disabled={busy}
                  value={durationMinutes}
                  onChange={(e) => {
                    markDirty();
                    setDurationMinutes(e.target.value);
                  }}
                  className="h-8 w-20 rounded-xl bg-background text-center font-mono text-sm font-bold tabular-nums"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => stepDuration(5)}
                  className="inline-flex h-7 items-center rounded-lg border bg-background px-2 font-mono text-xs hover:border-primary/40"
                >
                  +5
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[15, 30, 45, 60, 90].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    markDirty();
                    setDurationMinutes(String(mins));
                  }}
                  className={`rounded-lg px-2.5 py-1 font-mono text-xs transition-colors ${
                    Number(durationMinutes) === mins
                      ? "bg-primary font-semibold text-primary-foreground"
                      : "border bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground"
                  }`}
                >
                  {mins} 分
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-[11px] text-muted-foreground">体感强度（可选，再点取消）</Label>
            <div className="grid grid-cols-3 gap-2">
              {WORKOUT_INTENSITIES.map((item) => {
                const selected = intensity === item;
                return (
                  <button
                    key={item}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      markDirty();
                      setIntensity(selected ? null : item);
                    }}
                    className={`rounded-xl border py-2 text-xs font-medium transition-colors ${
                      selected
                        ? "border-primary bg-secondary text-primary font-semibold"
                        : "bg-card text-muted-foreground hover:border-primary/40 hover:text-foreground"
                    }`}
                  >
                    {WORKOUT_INTENSITY_LABELS[item]}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : (
        /* ── 力量逐组录入区 ── */
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy || !livePreview}
                onClick={() => shiftAllWeights(-2.5)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border bg-card px-2 font-mono text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-40"
                title="全部组减轻 2.5 kg"
                aria-label="全部组减轻 2.5 kg"
              >
                <Minus className="size-3" aria-hidden />
                全组 2.5kg
              </button>
              <button
                type="button"
                disabled={busy || !livePreview}
                onClick={() => shiftAllWeights(2.5)}
                className="inline-flex h-7 items-center gap-1 rounded-lg border border-primary/25 bg-secondary/70 px-2 font-mono text-[11px] font-semibold text-primary transition-colors hover:bg-secondary disabled:opacity-40"
                title="全部组加重 2.5 kg"
                aria-label="全部组加重 2.5 kg"
              >
                <Plus className="size-3" aria-hidden />
                全组 2.5kg
              </button>
              {hasMixedOrEmptyWeights && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={syncFirstWeightToAll}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border bg-card px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-40"
                  title="将第 1 组重量应用到所有组"
                >
                  <Equal className="size-3 text-primary" aria-hidden />
                  全组同第 1 组重
                </button>
              )}
            </div>

            <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
              {rows.length}/{WORKOUT_MAX_SETS} 组
            </span>
          </div>

          <div className="space-y-2">
            <div className="grid grid-cols-[2rem_1fr_auto_1fr_auto_auto] items-center gap-2 px-1 text-[11px] font-medium text-muted-foreground">
              <span className="text-center">组</span>
              <span>重量 (kg)</span>
              <span aria-hidden />
              <span>次数</span>
              <span className="hidden min-w-16 text-right sm:inline">单组容量</span>
              <span className="sr-only">删除组</span>
            </div>

            {rows.map((row, index) => {
              const hasWeight = row.weight.trim().length > 0;
              const w = Number(row.weight);
              const r = Number(row.reps);
              const setVol =
                hasWeight && Number.isFinite(w) && w >= 0 && Number.isInteger(r) && r > 0
                  ? round2(w * r)
                  : null;

              return (
                <div
                  key={row.key}
                  className="grid grid-cols-[2rem_1fr_auto_1fr_auto_auto] items-center gap-2"
                >
                  <span className="flex size-8 items-center justify-center rounded-lg bg-secondary/80 font-mono text-xs font-semibold text-secondary-foreground tabular-nums">
                    {index + 1}
                  </span>
                  <Input
                    type="number"
                    inputMode="decimal"
                    step="any"
                    min={WORKOUT_MIN_WEIGHT_KG}
                    max={WORKOUT_MAX_WEIGHT_KG}
                    placeholder="kg（自重填 0）"
                    aria-label={`第 ${index + 1} 组重量（kg）`}
                    disabled={busy}
                    value={row.weight}
                    onChange={(e) => updateRow(row.key, "weight", e.target.value)}
                    className="h-9 rounded-xl bg-card font-mono text-sm tabular-nums"
                  />
                  <span className="text-xs font-medium text-muted-foreground" aria-hidden>
                    ×
                  </span>
                  <Input
                    type="number"
                    inputMode="numeric"
                    step="1"
                    min="1"
                    max="200"
                    placeholder="次数"
                    aria-label={`第 ${index + 1} 组次数`}
                    disabled={busy}
                    value={row.reps}
                    onChange={(e) => updateRow(row.key, "reps", e.target.value)}
                    className="h-9 rounded-xl bg-card font-mono text-sm tabular-nums"
                  />
                  <span className="hidden min-w-16 text-right font-mono text-xs text-muted-foreground tabular-nums sm:inline">
                    {setVol === null ? "—" : w === 0 ? "自重" : `${formatVolumeKg(setVol)}`}
                  </span>
                  <button
                    type="button"
                    disabled={busy || rows.length <= 1}
                    onClick={() => removeRow(row.key)}
                    aria-label={`删除第 ${index + 1} 组`}
                    title="删除这一组"
                    className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-card hover:text-destructive disabled:opacity-25"
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </button>
                </div>
              );
            })}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy || rows.length >= WORKOUT_MAX_SETS}
                onClick={duplicateLastRow}
                className="h-8 rounded-xl bg-card text-xs"
              >
                <CopyPlus className="size-3.5 text-primary" aria-hidden />
                复制上一组
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy || rows.length >= WORKOUT_MAX_SETS}
                onClick={addBlankRow}
                className="h-8 rounded-xl text-xs text-muted-foreground hover:text-foreground"
              >
                <Plus className="size-3.5" aria-hidden />
                添加空白组
              </Button>
            </div>
          </div>

          {livePreview && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-primary/15 bg-secondary/50 px-3.5 py-2.5 text-xs tabular-nums">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="inline-flex items-baseline gap-1">
                  <span className="text-muted-foreground">单次总容量</span>
                  <strong className="font-mono text-base font-bold text-primary">
                    <NumberFlow value={livePreview.totalVolumeKg} />
                  </strong>
                  <span className="text-[11px] text-muted-foreground">kg</span>
                </span>
                <span className="font-mono text-[11px] text-muted-foreground">
                  最大 {formatKg(livePreview.maxWeightKg)} kg · {livePreview.setCount} 组共{" "}
                  {livePreview.totalReps} 次
                </span>
              </div>
              {previewDelta && (
                <span
                  className={`rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${
                    previewDelta.diff > 0
                      ? "bg-primary/12 text-primary"
                      : previewDelta.diff < 0
                        ? "bg-destructive/10 text-destructive"
                        : "bg-card text-muted-foreground"
                  }`}
                >
                  较上次 {formatSignedKg(previewDelta.diff)}
                  {previewDelta.pct !== null && previewDelta.diff !== 0
                    ? ` (${previewDelta.pct > 0 ? "+" : ""}${previewDelta.pct}%)`
                    : ""}
                </span>
              )}
            </div>
          )}
        </>
      )}

      {/* 双模式通用：可选手动消耗热量（kcal） */}
      <div className="space-y-1.5">
        <Label
          htmlFor={`log-kcal-${exerciseId ?? existingLog?.id}`}
          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"
        >
          <Flame className="size-3 text-chart-3" aria-hidden />
          手动消耗热量（可选，独立统计不叠加 Apple 健康）
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-36">
            <Input
              id={`log-kcal-${exerciseId ?? existingLog?.id}`}
              type="number"
              inputMode="numeric"
              min={1}
              max={WORKOUT_MAX_CALORIES_KCAL}
              step={1}
              placeholder="留空表示不记录"
              disabled={busy}
              value={caloriesInput}
              onChange={(e) => {
                markDirty();
                setCaloriesInput(e.target.value);
              }}
              className="h-9 rounded-xl bg-card pr-12 font-mono text-xs tabular-nums"
            />
            <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 font-mono text-[11px] text-muted-foreground">
              kcal
            </span>
          </div>
          <div className="flex items-center gap-1">
            {[100, 180, 250, 350].map((val) => (
              <button
                key={val}
                type="button"
                disabled={busy}
                onClick={() => {
                  markDirty();
                  setCaloriesInput(String(val));
                }}
                className={`rounded-lg border px-2 py-1 font-mono text-[11px] transition-colors ${
                  caloriesInput === String(val)
                    ? "border-primary bg-secondary font-semibold text-primary"
                    : "bg-card text-muted-foreground hover:border-primary/40"
                }`}
              >
                {val}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 可选备注 */}
      <div className="space-y-1">
        <Label
          htmlFor={`log-note-${exerciseId ?? existingLog?.id}`}
          className="text-[11px] text-muted-foreground"
        >
          本次备注（可选）
        </Label>
        <Input
          id={`log-note-${exerciseId ?? existingLog?.id}`}
          placeholder={
            effectiveMode === "duration"
              ? "例如：开肩开髋、呼吸顺畅 / 跟练视频名称"
              : "例如：最后一组力竭 / 放慢离心"
          }
          maxLength={300}
          disabled={busy}
          value={note}
          onChange={(e) => {
            markDirty();
            setNote(e.target.value);
          }}
          className="h-9 rounded-xl bg-card text-xs"
        />
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/25 bg-destructive/8 px-3 py-2 text-xs text-destructive"
        >
          <span>{error}</span>
          {unknownOutcome && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={onRefreshSync}
              className="h-7 rounded-lg bg-card px-2 text-[11px]"
            >
              <RefreshCw className="size-3" aria-hidden />
              刷新核对
            </Button>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div>
          {existingLog && (
            <InlineConfirmButton
              disabled={busy}
              onConfirm={handleDelete}
              ariaLabel={`撤销「${exerciseName}」当天打卡`}
              confirmText="确认撤销"
              title="撤销当天打卡"
              className="inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs text-muted-foreground hover:bg-card hover:text-destructive"
              icon={
                <span className="inline-flex items-center gap-1">
                  <Trash2 className="size-3.5" aria-hidden />
                  撤销打卡
                </span>
              }
            />
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={onCancel}
            className="h-9 rounded-xl px-3.5"
          >
            收起
          </Button>
          <Button type="submit" size="sm" disabled={busy} className="h-9 rounded-xl px-4">
            {busy && <LoaderCircle className="size-3.5 animate-spin" aria-hidden />}
            {existingLog ? "保存修改" : "完成打卡"}
          </Button>
        </div>
      </div>
    </form>
  );
}
