"use client";

import { ArrowDownRight, ArrowUpRight, Minus, Sparkles, Trophy } from "lucide-react";
import {
  formatKg,
  formatSignedInt,
  formatSignedKg,
  type WorkoutComparison,
  type WorkoutMode,
} from "@/lib/workouts";

export function WorkoutPrBadges({
  comparison,
  showFirstBadge = false,
}: {
  comparison: WorkoutComparison;
  showFirstBadge?: boolean;
}) {
  if (comparison.isFirstRecord) {
    if (!showFirstBadge) return null;
    return (
      <span className="inline-flex items-center gap-1 rounded-full border bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
        首次记录
      </span>
    );
  }

  if (!comparison.isVolumePr && !comparison.isMaxWeightPr) return null;

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {comparison.isVolumePr && (
        <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-secondary px-2 py-0.5 text-[11px] font-semibold text-primary">
          <Trophy className="size-3" aria-hidden />
          容量新高
        </span>
      )}
      {comparison.isMaxWeightPr && (
        <span className="inline-flex items-center gap-1 rounded-full border border-chart-3/35 bg-chart-3/12 px-2 py-0.5 text-[11px] font-semibold text-foreground">
          <Sparkles className="size-3 text-chart-3" aria-hidden />
          重量新高
        </span>
      )}
    </span>
  );
}

export function WorkoutComparisonSummary({
  comparison,
  mode = "sets",
  compact = false,
}: {
  comparison: WorkoutComparison;
  mode?: WorkoutMode;
  compact?: boolean;
}) {
  if (comparison.isFirstRecord) {
    return (
      <span className="text-xs text-muted-foreground">
        首次记录，后续打卡将自动与本次对比
      </span>
    );
  }

  if (mode === "duration") {
    const delta = comparison.durationDeltaMinutes ?? 0;
    return (
      <div
        className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 tabular-nums ${
          compact ? "text-[11px]" : "text-xs"
        }`}
      >
        {comparison.previousDate && (
          <span className="text-muted-foreground">
            较上次（{comparison.previousDate.slice(5)}）
          </span>
        )}
        <span className={delta > 0 ? "font-semibold text-primary" : "text-muted-foreground"}>
          时长 {formatSignedInt(delta, "分钟")}
        </span>
      </div>
    );
  }

  const volDelta = comparison.volumeDeltaKg ?? 0;
  const volPct = comparison.volumeDeltaPct;
  const maxDelta = comparison.maxWeightDeltaKg ?? 0;

  const volTone =
    volDelta > 0
      ? "text-primary font-semibold"
      : volDelta < 0
        ? "text-destructive font-medium"
        : "text-muted-foreground";
  const VolIcon = volDelta > 0 ? ArrowUpRight : volDelta < 0 ? ArrowDownRight : Minus;

  const maxTone =
    maxDelta > 0
      ? "text-primary font-medium"
      : maxDelta < 0
        ? "text-destructive"
        : "text-muted-foreground";

  return (
    <div
      className={`flex flex-wrap items-center gap-x-2.5 gap-y-1 tabular-nums ${
        compact ? "text-[11px]" : "text-xs"
      }`}
    >
      {comparison.previousDate && (
        <span className="text-muted-foreground">
          较上次（{comparison.previousDate.slice(5)}）
        </span>
      )}
      <span className={`inline-flex items-center gap-0.5 ${volTone}`}>
        <VolIcon className="size-3.5 shrink-0" aria-hidden />
        <span>
          容量 {formatSignedKg(volDelta)}
          {volPct !== null && volDelta !== 0
            ? `（${volPct > 0 ? "+" : ""}${volPct}%）`
            : ""}
        </span>
      </span>
      <span className={maxTone}>
        最大重量 {maxDelta === 0 ? "持平" : formatSignedKg(maxDelta)}
      </span>
      {!compact && comparison.previousVolumeKg !== null && (
        <span className="text-muted-foreground">
          上次 {formatKg(comparison.previousVolumeKg)} kg
        </span>
      )}
    </div>
  );
}
