"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Archive,
  ArrowLeft,
  Calendar,
  Dumbbell,
  Pencil,
  Sparkles,
  Trophy,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatDateCn } from "@/lib/date";
import {
  formatKg,
  formatSetsCompact,
  formatVolumeKg,
  type WorkoutExerciseDetail as WorkoutExerciseDetailData,
} from "@/lib/workouts";
import {
  WorkoutComparisonSummary,
  WorkoutPrBadges,
} from "./workout-comparison-badges";
import { WorkoutExerciseChart } from "./workout-exercise-chart";
import { WorkoutExerciseDialog } from "./workout-exercise-dialog";

export function WorkoutExerciseDetail({
  detail,
  today,
  backHref,
}: {
  detail: WorkoutExerciseDetailData;
  today: string;
  backHref: string;
}) {
  const { exercise, summary, history } = detail;
  const [editOpen, setEditOpen] = useState(false);

  return (
    <div className="mx-auto w-full max-w-[1160px] space-y-6 pb-20 md:pb-10">
      {/* 顶部返回与标题 */}
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-3xl border bg-card p-5 shadow-[0_6px_28px_-20px_#233e2e33] sm:p-6">
        <div className="min-w-0 space-y-2">
          <Link
            href={backHref}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground transition-colors hover:text-primary"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            返回力量训练
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
              {exercise.name}
            </h1>
            {exercise.status === "archived" && (
              <span className="inline-flex items-center gap-1 rounded-full border bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">
                <Archive className="size-3" aria-hidden />
                已归档
              </span>
            )}
          </div>
          {exercise.note && (
            <p className="text-sm text-muted-foreground">{exercise.note}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setEditOpen(true)}
            className="rounded-xl"
          >
            <Pencil className="size-3.5" aria-hidden />
            编辑动作
          </Button>
          <Link
            href="/workouts"
            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-primary px-3 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90"
          >
            <Dumbbell className="size-3.5" aria-hidden />
            去今日打卡
          </Link>
        </div>
      </div>

      {/* 历史成就摘要 4 卡 */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="rounded-2xl">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>历史最高单次容量</span>
              <Trophy className="size-4 text-primary" aria-hidden />
            </div>
            <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-foreground">
              {summary.bestVolume ? `${formatVolumeKg(summary.bestVolume.valueKg)} kg` : "—"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {summary.bestVolume ? `达成于 ${summary.bestVolume.date}` : "尚无打卡记录"}
            </p>
          </CardContent>
        </Card>

        <Card className="rounded-2xl">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>历史最大重量</span>
              <Sparkles className="size-4 text-chart-3" aria-hidden />
            </div>
            <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-foreground">
              {summary.bestMaxWeight ? `${formatKg(summary.bestMaxWeight.valueKg)} kg` : "—"}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {summary.bestMaxWeight ? `达成于 ${summary.bestMaxWeight.date}` : "尚无打卡记录"}
            </p>
          </CardContent>
        </Card>

        <Card className="rounded-2xl">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>累计打卡</span>
              <Calendar className="size-4 text-primary" aria-hidden />
            </div>
            <p className="mt-2 font-mono text-2xl font-bold tabular-nums text-foreground">
              {summary.totalSessions} 次
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              累计 {summary.totalSets} 组有效训练
            </p>
          </CardContent>
        </Card>

        <Card className="rounded-2xl">
          <CardContent className="p-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>最近一次对比</span>
              <Dumbbell className="size-4 text-primary" aria-hidden />
            </div>
            {history[0] ? (
              <div className="mt-2 space-y-1">
                <p className="font-mono text-lg font-bold tabular-nums text-foreground">
                  {formatVolumeKg(history[0].totalVolumeKg)} kg
                </p>
                <WorkoutComparisonSummary comparison={history[0].comparison} compact />
              </div>
            ) : (
              <>
                <p className="mt-2 font-mono text-2xl font-bold text-muted-foreground">—</p>
                <p className="mt-1 text-xs text-muted-foreground">等待首次打卡</p>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      {/* 走势折线图 */}
      <Card className="rounded-3xl">
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-bold">动作走势</CardTitle>
          <p className="text-xs text-muted-foreground">
            每次打卡按实际录入的各组重量 × 次数汇总单次总容量，同一动作跨次纵向对比。
          </p>
        </CardHeader>
        <CardContent>
          <WorkoutExerciseChart
            exerciseName={exercise.name}
            historyDesc={history}
            today={today}
          />
        </CardContent>
      </Card>

      {/* 历次记录对比明细 */}
      <Card className="rounded-3xl">
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-bold">
            历次打卡对比（{history.length} 次）
          </CardTitle>
        </CardHeader>
        <CardContent>
          {history.length === 0 ? (
            <div className="rounded-2xl border border-dashed bg-muted/25 px-4 py-10 text-center">
              <p className="text-sm font-medium">还没有「{exercise.name}」的训练记录</p>
              <p className="mt-1 text-xs text-muted-foreground">
                练完回家后去打卡页记录重量和组数，每次进步都会自动汇总到这里。
              </p>
            </div>
          ) : (
            <div className="divide-y">
              {history.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-col gap-2 py-4 first:pt-1 last:pb-1 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link
                        href={`/workouts?date=${entry.date}`}
                        className="font-mono text-sm font-semibold text-foreground underline-offset-4 hover:text-primary hover:underline"
                      >
                        {entry.date}
                      </Link>
                      <span className="text-xs text-muted-foreground">
                        {formatDateCn(entry.date)}
                      </span>
                      <WorkoutPrBadges comparison={entry.comparison} showFirstBadge />
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {entry.sets.map((s, idx) => (
                        <span
                          key={idx}
                          className="rounded-lg border bg-background px-2 py-0.5 font-mono text-xs tabular-nums text-foreground"
                        >
                          {formatKg(s.weightKg)}×{s.reps}
                        </span>
                      ))}
                    </div>

                    <WorkoutComparisonSummary comparison={entry.comparison} />

                    {entry.note && (
                      <p className="text-xs text-muted-foreground">备注：{entry.note}</p>
                    )}
                  </div>

                  <div className="flex shrink-0 items-baseline gap-4 sm:flex-col sm:items-end sm:gap-1">
                    <div className="text-right">
                      <span className="text-[11px] text-muted-foreground">单次总容量 </span>
                      <span className="font-mono text-base font-bold tabular-nums text-foreground">
                        {formatVolumeKg(entry.totalVolumeKg)} kg
                      </span>
                    </div>
                    <div className="font-mono text-xs text-muted-foreground tabular-nums">
                      最大 {formatKg(entry.maxWeightKg)} kg · {entry.setCount} 组 · 共{" "}
                      {entry.totalReps} 次
                    </div>
                    <span className="sr-only">{formatSetsCompact(entry.sets)}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <WorkoutExerciseDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        editing={exercise}
      />
    </div>
  );
}
