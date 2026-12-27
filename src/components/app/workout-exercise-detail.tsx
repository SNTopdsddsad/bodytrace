"use client";

import { useState } from "react";
import Link from "next/link";
import NumberFlow from "@number-flow/react";
import {
  Archive,
  ArrowLeft,
  Calendar,
  Clock,
  Dumbbell,
  Flame,
  Pencil,
  Sparkles,
  Trophy,
} from "lucide-react";
import { formatDateCn } from "@/lib/date";
import {
  formatCaloriesKcal,
  formatDurationMinutes,
  formatIntensityCn,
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
  const isDuration = exercise.mode === "duration";

  return (
    <div className="space-y-5 pb-20 md:pb-6">
      <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
        {/* 左 4 列（sticky）：森林绿成就主卡 + 摘要统计 */}
        <aside className="space-y-4 lg:sticky lg:top-24 lg:col-span-5 xl:col-span-4">
          <section className="space-y-4 rounded-2xl bg-[var(--brand-deep)] p-5 text-white shadow-[0_10px_28px_-16px_#1d3b2980]">
            <div className="flex items-center justify-between gap-2">
              <Link
                href={backHref}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-white/80 transition-colors hover:text-white"
              >
                <ArrowLeft className="size-3.5" aria-hidden />
                返回运动训练
              </Link>
              <button
                type="button"
                onClick={() => setEditOpen(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 text-xs font-medium text-white/90 transition-colors hover:bg-white/18"
              >
                <Pencil className="size-3" aria-hidden />
                编辑项目
              </button>
            </div>

            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-2xl font-bold tracking-tight">{exercise.name}</h1>
                <span className="rounded-full bg-white/14 px-2 py-0.5 text-[11px] font-medium text-white/90">
                  {isDuration ? "按时长" : "力量逐组"}
                </span>
                {exercise.status === "archived" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[11px] font-medium text-white/85">
                    <Archive className="size-3" aria-hidden />
                    已归档
                  </span>
                )}
              </div>
              {exercise.note && (
                <p className="text-xs text-white/75">{exercise.note}</p>
              )}
            </div>

            {isDuration ? (
              <>
                <div className="rounded-xl bg-white/10 p-4">
                  <div className="flex items-center justify-between text-xs text-white/75">
                    <span>单次最长时长</span>
                    <Clock className="size-4 text-[var(--brand-light)]" aria-hidden />
                  </div>
                  <p className="mt-1 font-mono text-3xl font-bold tracking-tight tabular-nums">
                    {summary.bestDuration ? (
                      <>
                        <NumberFlow value={summary.bestDuration.valueMinutes} />{" "}
                        <span className="text-xs font-normal text-white/70">分钟</span>
                      </>
                    ) : (
                      "—"
                    )}
                  </p>
                  <p className="mt-1 text-[11px] text-white/70">
                    {summary.bestDuration ? `达成于 ${summary.bestDuration.date}` : "尚无打卡记录"}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl bg-white/8 p-3">
                    <div className="flex items-center justify-between text-[11px] text-white/70">
                      <span>累计练习</span>
                      <Calendar className="size-3.5 text-white/75" aria-hidden />
                    </div>
                    <p className="mt-1 font-mono text-lg font-bold tabular-nums">
                      {summary.totalSessions} 次
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-white/65">
                      累计 {summary.totalDurationMinutes} 分钟
                    </p>
                  </div>

                  <div className="rounded-xl bg-white/8 p-3">
                    <div className="flex items-center justify-between text-[11px] text-white/70">
                      <span>累计手动消耗</span>
                      <Flame className="size-3.5 text-[var(--brand-light)]" aria-hidden />
                    </div>
                    <p className="mt-1 font-mono text-lg font-bold tabular-nums">
                      {summary.totalCaloriesKcal !== null
                        ? formatCaloriesKcal(summary.totalCaloriesKcal)
                        : "—"}
                    </p>
                    <p className="mt-0.5 text-[10px] text-white/65">未填热量不计零</p>
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="rounded-xl bg-white/10 p-4">
                  <div className="flex items-center justify-between text-xs text-white/75">
                    <span>历史最高单次容量</span>
                    <Trophy className="size-4 text-[var(--brand-light)]" aria-hidden />
                  </div>
                  <p className="mt-1 font-mono text-3xl font-bold tracking-tight tabular-nums">
                    {summary.bestVolume ? (
                      <>
                        <NumberFlow value={summary.bestVolume.valueKg} />{" "}
                        <span className="text-xs font-normal text-white/70">kg</span>
                      </>
                    ) : (
                      "—"
                    )}
                  </p>
                  <p className="mt-1 text-[11px] text-white/70">
                    {summary.bestVolume ? `达成于 ${summary.bestVolume.date}` : "尚无打卡记录"}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="rounded-xl bg-white/8 p-3">
                    <div className="flex items-center justify-between text-[11px] text-white/70">
                      <span>历史最大重量</span>
                      <Sparkles className="size-3.5 text-[var(--brand-light)]" aria-hidden />
                    </div>
                    <p className="mt-1 font-mono text-lg font-bold tabular-nums">
                      {summary.bestMaxWeight ? `${formatKg(summary.bestMaxWeight.valueKg)} kg` : "—"}
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-white/65">
                      {summary.bestMaxWeight ? summary.bestMaxWeight.date : "—"}
                    </p>
                  </div>

                  <div className="rounded-xl bg-white/8 p-3">
                    <div className="flex items-center justify-between text-[11px] text-white/70">
                      <span>累计打卡</span>
                      <Calendar className="size-3.5 text-white/75" aria-hidden />
                    </div>
                    <p className="mt-1 font-mono text-lg font-bold tabular-nums">
                      {summary.totalSessions} 次
                    </p>
                    <p className="mt-0.5 font-mono text-[10px] text-white/65">
                      共 {summary.totalSets} 组
                      {summary.totalCaloriesKcal !== null ? ` · ${summary.totalCaloriesKcal} kcal` : ""}
                    </p>
                  </div>
                </div>
              </>
            )}

            <Link
              href="/workouts"
              className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--brand-light)] px-4 py-2.5 text-xs font-bold text-[#1f3b2a] transition-opacity hover:opacity-90"
            >
              <Dumbbell className="size-3.5" aria-hidden />
              去今日打卡记录
            </Link>
          </section>

          {/* 最近一次对比摘要卡 */}
          <section className="rounded-2xl border bg-card p-5 shadow-[0_2px_12px_-8px_#233e2e26]">
            <p className="text-xs font-semibold text-muted-foreground">最近一次表现</p>
            {history[0] ? (
              <div className="mt-2.5 space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-mono text-2xl font-bold tabular-nums text-foreground">
                    {isDuration && history[0].durationMinutes !== null ? (
                      <>
                        {history[0].durationMinutes}
                        <span className="ml-1 text-xs font-normal text-muted-foreground">分钟</span>
                      </>
                    ) : (
                      <>
                        {formatVolumeKg(history[0].totalVolumeKg)}
                        <span className="ml-1 text-xs font-normal text-muted-foreground">kg</span>
                      </>
                    )}
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {history[0].date}
                  </span>
                </div>
                {!isDuration && <WorkoutPrBadges comparison={history[0].comparison} showFirstBadge />}
                <WorkoutComparisonSummary comparison={history[0].comparison} mode={exercise.mode} />
              </div>
            ) : (
              <p className="mt-2 text-xs text-muted-foreground">
                完成首次打卡后，这里会展示最近一次表现及变化。
              </p>
            )}
          </section>
        </aside>

        {/* 右 8 列：渐变面积走势图 + 历次打卡明细 */}
        <div className="min-w-0 space-y-5 lg:col-span-7 xl:col-span-8">
          <section className="rounded-2xl border bg-card p-5 shadow-[0_2px_12px_-8px_#233e2e26]">
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <div>
                <h2 className="text-base font-bold text-foreground">单项目进步走势</h2>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {isDuration
                    ? "按每次练习时长（分钟）记录节奏与坚持趋势。"
                    : "按每次实际录入的各组重量 × 次数汇总单次总容量，同一动作跨次纵向对比。"}
                </p>
              </div>
            </div>
            <WorkoutExerciseChart
              exerciseName={exercise.name}
              mode={exercise.mode}
              historyDesc={history}
              today={today}
            />
          </section>

          <section className="overflow-hidden rounded-2xl border bg-card shadow-[0_2px_12px_-8px_#233e2e26]">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-background/60 px-5 py-3.5">
              <h2 className="text-sm font-bold text-foreground">
                历次打卡对比（{history.length} 次）
              </h2>
              <span className="text-[11px] text-muted-foreground">
                点击日期可返回当天补改记录
              </span>
            </div>

            {history.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <p className="text-sm font-medium">还没有「{exercise.name}」的训练记录</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  练完去打卡页记下本次训练，每次记录都会自动汇总到这里。
                </p>
                <Link
                  href="/workouts"
                  className="mt-4 inline-flex h-8 items-center justify-center rounded-xl bg-primary px-4 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90"
                >
                  去打卡记录
                </Link>
              </div>
            ) : (
              <div className="divide-y">
                {history.map((entry) => {
                  const intensityLabel = formatIntensityCn(entry.intensity);
                  return (
                    <div
                      key={entry.id}
                      className="flex flex-col gap-2.5 p-4 sm:flex-row sm:items-start sm:justify-between sm:px-5"
                    >
                      <div className="min-w-0 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            href={`/workouts?date=${entry.date}`}
                            className="font-mono text-sm font-bold text-foreground underline-offset-4 hover:text-primary hover:underline"
                          >
                            {entry.date}
                          </Link>
                          <span className="text-xs text-muted-foreground">
                            {formatDateCn(entry.date)}
                          </span>
                          {entry.mode === "duration" ? (
                            <>
                              {intensityLabel && (
                                <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-primary">
                                  {intensityLabel}
                                </span>
                              )}
                            </>
                          ) : (
                            <WorkoutPrBadges comparison={entry.comparison} showFirstBadge />
                          )}
                          {entry.caloriesKcal !== null && (
                            <span className="rounded-full bg-chart-3/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-foreground">
                              {formatCaloriesKcal(entry.caloriesKcal)}
                            </span>
                          )}
                        </div>

                        {entry.mode === "sets" && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {entry.sets.map((s, idx) => (
                              <span
                                key={idx}
                                className="rounded-lg border bg-background px-2 py-0.5 font-mono text-xs tabular-nums text-foreground"
                              >
                                {s.weightKg === 0 ? "自重" : formatKg(s.weightKg)}×{s.reps}
                              </span>
                            ))}
                          </div>
                        )}

                        <WorkoutComparisonSummary comparison={entry.comparison} mode={entry.mode} />

                        {entry.note && (
                          <p className="text-xs text-muted-foreground">备注：{entry.note}</p>
                        )}
                      </div>

                      <div className="flex shrink-0 items-baseline gap-4 sm:flex-col sm:items-end sm:gap-1">
                        {entry.mode === "duration" && entry.durationMinutes !== null ? (
                          <div className="text-right">
                            <span className="font-mono text-lg font-bold tabular-nums text-foreground">
                              {formatDurationMinutes(entry.durationMinutes)}
                            </span>
                          </div>
                        ) : (
                          <>
                            <div className="text-right">
                              <span className="text-[11px] text-muted-foreground">单次总容量 </span>
                              <span className="font-mono text-lg font-bold tabular-nums text-foreground">
                                {formatVolumeKg(entry.totalVolumeKg)}
                                <span className="ml-0.5 text-xs font-normal text-muted-foreground">
                                  kg
                                </span>
                              </span>
                            </div>
                            <div className="font-mono text-[11px] text-muted-foreground tabular-nums">
                              最大 {formatKg(entry.maxWeightKg)} kg · {entry.setCount} 组 · 共{" "}
                              {entry.totalReps} 次
                            </div>
                            <span className="sr-only">{formatSetsCompact(entry.sets)}</span>
                          </>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>

      <WorkoutExerciseDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        editing={exercise}
      />
    </div>
  );
}
