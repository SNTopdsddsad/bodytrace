"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import NumberFlow from "@number-flow/react";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowDownRight,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  CalendarRange,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  LineChart,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trophy,
} from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api-client";
import { formatDateCn, shiftDate } from "@/lib/date";
import { withRequestTimeout } from "@/lib/request-timeout";
import {
  WORKOUT_EXERCISE_TEMPLATES,
  formatCaloriesKcal,
  formatDurationMinutes,
  formatIntensityCn,
  formatKg,
  formatSignedInt,
  formatSignedKg,
  formatVolumeKg,
  formatWeekRangeCn,
  getWeekRange,
  round1,
  round2,
  type WorkoutDashboard,
  type WorkoutExercise,
  type WorkoutExerciseTemplate,
  type WorkoutLogEntry,
} from "@/lib/workouts";
import { InlineConfirmButton } from "./inline-confirm-button";
import { SOFT_SPRING, TAB_SPRING, TAP_SPRING } from "./motion-provider";
import {
  WorkoutComparisonSummary,
  WorkoutPrBadges,
} from "./workout-comparison-badges";
import { WorkoutExerciseDialog } from "./workout-exercise-dialog";
import { WorkoutSetEditor } from "./workout-set-editor";

type ActiveTab = "checkin" | "weekly" | "manage";

const WEEKDAY_SHORT = ["一", "二", "三", "四", "五", "六", "日"] as const;

function buildWorkoutsHref({
  date,
  today,
  tab,
  weekStart,
}: {
  date: string;
  today: string;
  tab: ActiveTab;
  weekStart?: string;
}): string {
  const params = new URLSearchParams();
  if (date !== today) params.set("date", date);
  if (tab === "weekly") {
    params.set("tab", "weekly");
    if (weekStart) params.set("week", weekStart);
  } else if (tab === "manage") {
    params.set("tab", "manage");
  }
  const qs = params.toString();
  return qs ? `/workouts?${qs}` : "/workouts";
}

function DeltaPill({
  text,
  positive,
  negative,
  inverted = false,
}: {
  text: string;
  positive?: boolean;
  negative?: boolean;
  inverted?: boolean;
}) {
  const tone = inverted
    ? positive
      ? "bg-white/14 text-[var(--brand-light)]"
      : negative
        ? "bg-white/12 text-amber-200"
        : "bg-white/10 text-white/75"
    : positive
      ? "text-primary"
      : negative
        ? "text-destructive"
        : "text-muted-foreground";

  return (
    <span
      className={`inline-flex items-center gap-0.5 font-mono text-[11px] tabular-nums ${
        inverted ? "rounded-full px-2 py-0.5 font-medium" : ""
      } ${tone}`}
    >
      {positive && <ArrowUpRight className="size-3" aria-hidden />}
      {negative && <ArrowDownRight className="size-3" aria-hidden />}
      {text}
    </span>
  );
}

/** 周一～周日 7 天打卡节奏条（供右栏常驻卡和周复盘复用）。 */
function WeekDaysStrip({
  weekStart,
  today,
  selectedDate,
  entries,
  inverted = false,
}: {
  weekStart: string;
  today: string;
  selectedDate: string;
  entries: WorkoutLogEntry[];
  inverted?: boolean;
}) {
  const countByDate = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of entries) {
      map.set(item.date, (map.get(item.date) ?? 0) + 1);
    }
    return map;
  }, [entries]);

  const days = useMemo(
    () =>
      WEEKDAY_SHORT.map((label, idx) => {
        const date = shiftDate(weekStart, idx);
        return {
          label,
          date,
          dayNum: Number(date.slice(8, 10)),
          count: countByDate.get(date) ?? 0,
          isToday: date === today,
          isSelected: date === selectedDate,
          isFuture: date > today,
        };
      }),
    [weekStart, today, selectedDate, countByDate],
  );

  return (
    <div className="grid grid-cols-7 gap-1.5" aria-label="本周每日训练节奏">
      {days.map((d) => {
        const done = d.count > 0;
        const baseCls = inverted
          ? done
            ? "bg-[var(--brand-light)] text-[#1f3b2a] font-semibold"
            : d.isFuture
              ? "bg-white/5 text-white/35"
              : "bg-white/10 text-white/75 hover:bg-white/18"
          : done
            ? "border-primary/25 bg-primary text-primary-foreground font-semibold"
            : d.isFuture
              ? "border-transparent bg-muted/45 text-muted-foreground/45"
              : "border bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground";

        const ringCls = d.isSelected
          ? inverted
            ? "ring-2 ring-white/80"
            : "ring-2 ring-primary/50"
          : d.isToday
            ? inverted
              ? "ring-1 ring-white/45"
              : "ring-1 ring-primary/30"
            : "";

        const content = (
          <>
            <span className="text-[10px] opacity-80">周{d.label}</span>
            <span className="font-mono text-xs tabular-nums">
              {done ? `${d.count}项` : d.dayNum}
            </span>
          </>
        );

        if (d.isFuture) {
          return (
            <div
              key={d.date}
              className={`flex flex-col items-center justify-center gap-0.5 rounded-xl py-2 text-center ${baseCls}`}
              title={`${d.date}（未来日期）`}
            >
              {content}
            </div>
          );
        }

        return (
          <Link
            key={d.date}
            href={d.date === today ? "/workouts" : `/workouts?date=${d.date}`}
            className={`flex flex-col items-center justify-center gap-0.5 rounded-xl border py-2 text-center transition-colors ${
              inverted ? "border-transparent" : ""
            } ${baseCls} ${ringCls}`}
            title={done ? `${d.date} 已练 ${d.count} 个动作` : `${d.date} 点击补录或查看`}
          >
            {content}
          </Link>
        );
      })}
    </div>
  );
}

export function WorkoutsManager({
  data,
  initialTab,
}: {
  data: WorkoutDashboard;
  initialTab: ActiveTab;
}) {
  const router = useRouter();
  const [navPending, startTransition] = useTransition();
  const [activeTab, setActiveTab] = useState<ActiveTab>(initialTab);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [reordering, setReordering] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingExercise, setEditingExercise] = useState<WorkoutExercise | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const busyRef = useRef(false);
  const templateRequests = useRef(new Map<string, string>());
  const [templateNotice, setTemplateNotice] = useState<{ name: string; message: string } | null>(null);

  const isToday = data.date === data.today;
  const currentWeekRange = getWeekRange(data.today);
  const isCurrentWeek = data.weekReview.weekStart === currentWeekRange.weekStart;
  const weekLabel = isCurrentWeek ? "本周" : "所选周";

  const activeExercises = useMemo(
    () => data.exercises.filter((item) => item.status === "active"),
    [data.exercises],
  );
  const archivedExercises = useMemo(
    () => data.exercises.filter((item) => item.status === "archived"),
    [data.exercises],
  );
  const existingKeys = useMemo(
    () => new Set(data.exercises.map((e) => `${e.mode}|${e.name.trim().toLowerCase()}`)),
    [data.exercises],
  );
  const visibleTemplateNotice =
    templateNotice && !existingKeys.has(templateNotice.name) ? templateNotice : null;
  useEffect(() => {
    // 刷新已确认创建成功后，允许用户将来改名或删除后再次从同一模板创建。
    for (const key of templateRequests.current.keys()) {
      if (existingKeys.has(key)) templateRequests.current.delete(key);
    }
  }, [existingKeys]);

  const dayLogByExercise = useMemo(() => {
    const map = new Map<string, WorkoutLogEntry>();
    for (const log of data.dayLogs) {
      if (log.exerciseId) map.set(log.exerciseId, log);
    }
    return map;
  }, [data.dayLogs]);

  // 当天关联到已删除或已归档动作的历史打卡
  const extraDayLogs = useMemo(() => {
    const activeIds = new Set(activeExercises.map((e) => e.id));
    return data.dayLogs.filter((log) => !log.exerciseId || !activeIds.has(log.exerciseId));
  }, [data.dayLogs, activeExercises]);

  const filteredActiveExercises = useMemo(() => {
    const keyword = search.trim().toLowerCase();
    if (!keyword) return activeExercises;
    return activeExercises.filter(
      (item) =>
        item.name.toLowerCase().includes(keyword) ||
        (item.note?.toLowerCase().includes(keyword) ?? false),
    );
  }, [activeExercises, search]);

  const daySummary = useMemo(() => {
    let totalSets = 0;
    let totalVolumeKg = 0;
    let totalDurationMinutes = 0;
    let totalCalories = 0;
    let hasCalories = false;
    let prCount = 0;
    for (const log of data.dayLogs) {
      if (log.mode === "duration") {
        totalDurationMinutes += log.durationMinutes ?? 0;
      } else {
        totalSets += log.setCount;
        totalVolumeKg += log.totalVolumeKg;
        if (log.comparison.isVolumePr || log.comparison.isMaxWeightPr) {
          prCount += 1;
        }
      }
      if (log.caloriesKcal !== null) {
        totalCalories += log.caloriesKcal;
        hasCalories = true;
      }
    }
    return {
      exerciseCount: data.dayLogs.length,
      totalSets,
      totalVolumeKg: round2(totalVolumeKg),
      totalDurationMinutes,
      totalCaloriesKcal: hasCalories ? totalCalories : null,
      prCount,
    };
  }, [data.dayLogs]);

  const weekEntriesByDate = useMemo(() => {
    const groups: { date: string; entries: WorkoutLogEntry[] }[] = [];
    for (const entry of data.weekReview.entries) {
      const last = groups[groups.length - 1];
      if (last && last.date === entry.date) {
        last.entries.push(entry);
      } else {
        groups.push({ date: entry.date, entries: [entry] });
      }
    }
    return groups;
  }, [data.weekReview.entries]);

  // 右栏常驻卡的本周亮点：兼顾力量新高、时长新高与正向进步，最多 5 条
  const weekHighlights = useMemo(() => {
    const score = (entry: WorkoutLogEntry) => {
      if (entry.mode === "duration") {
        const pr = entry.comparison.isDurationPr ? 1 : 0;
        const delta = entry.comparison.durationDeltaMinutes ?? 0;
        return [pr, delta > 0 ? 1 : 0, delta] as const;
      }
      const pr = Number(entry.comparison.isVolumePr) + Number(entry.comparison.isMaxWeightPr);
      const delta = entry.comparison.volumeDeltaKg ?? 0;
      return [pr, delta > 0 ? 1 : 0, delta] as const;
    };
    const sorted = [...data.weekReview.entries].sort((a, b) => {
      const sa = score(a);
      const sb = score(b);
      if (sa[0] !== sb[0]) return sb[0] - sa[0];
      if (sa[1] !== sb[1]) return sb[1] - sa[1];
      if (sa[2] !== sb[2]) return sb[2] - sa[2];
      return b.date.localeCompare(a.date);
    });
    return sorted.slice(0, 5);
  }, [data.weekReview.entries]);

  const currentUrl = buildWorkoutsHref({
    date: data.date,
    today: data.today,
    tab: activeTab,
    weekStart: activeTab === "weekly" ? data.weekReview.weekStart : undefined,
  });

  function switchTab(next: ActiveTab) {
    setActiveTab(next);
    setExpandedKey(null);
    const href = buildWorkoutsHref({
      date: data.date,
      today: data.today,
      tab: next,
      weekStart: next === "weekly" ? data.weekReview.weekStart : undefined,
    });
    startTransition(() => {
      router.replace(href, { scroll: false });
    });
  }

  function navigateWeek(nextWeekStart: string) {
    if (nextWeekStart > currentWeekRange.weekStart) return;
    const href = buildWorkoutsHref({
      date: data.date,
      today: data.today,
      tab: "weekly",
      weekStart: nextWeekStart,
    });
    startTransition(() => {
      router.push(href, { scroll: false });
    });
  }

  async function addFromTemplate(template: WorkoutExerciseTemplate) {
    const tplKey = `${template.mode}|${template.name.toLowerCase()}`;
    if (busyRef.current || navPending || existingKeys.has(tplKey)) return;
    busyRef.current = true;
    setBusyId(`tpl:${tplKey}`);
    setTemplateNotice(null);
    const requestId = templateRequests.current.get(tplKey) ?? crypto.randomUUID();
    templateRequests.current.set(tplKey, requestId);
    try {
      const { exercise } = await withRequestTimeout((signal) =>
        api<{ exercise: WorkoutExercise }>("/api/v1/workouts/exercises", {
          method: "POST",
          signal,
          body: JSON.stringify({
            requestId,
            name: template.name,
            note: template.note,
            mode: template.mode,
          }),
        }),
      );
      toast.success(`已添加「${exercise.name}」`);
      startTransition(() => router.refresh());
    } catch (err) {
      if (err instanceof ApiError && [400, 401, 404, 409].includes(err.status)) {
        templateRequests.current.delete(tplKey);
        setTemplateNotice({ name: tplKey, message: err.message });
      } else {
        startTransition(() => router.refresh());
        setTemplateNotice({ name: tplKey, message: `正在核对「${template.name}」。若刷新后仍未出现在清单中，可再次点击该模板重试。` });
      }
    } finally {
      busyRef.current = false;
      setBusyId(null);
    }
  }

  async function toggleArchive(exercise: WorkoutExercise) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyId(exercise.id);
    const nextStatus = exercise.status === "active" ? "archived" : "active";
    try {
      await withRequestTimeout((signal) =>
        api(`/api/v1/workouts/exercises/${exercise.id}`, {
          method: "PATCH",
          signal,
          body: JSON.stringify({ status: nextStatus }),
        }),
      );
      toast.success(
        nextStatus === "archived"
          ? `已归档「${exercise.name}」（历史记录保留）`
          : `已恢复「${exercise.name}」到打卡清单`,
      );
      if (expandedKey === exercise.id) setExpandedKey(null);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败，请重试");
    } finally {
      busyRef.current = false;
      setBusyId(null);
    }
  }

  async function removeExercise(exercise: WorkoutExercise) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusyId(exercise.id);
    try {
      await withRequestTimeout((signal) =>
        api(`/api/v1/workouts/exercises/${exercise.id}`, { method: "DELETE", signal }),
      );
      toast.success(`已删除「${exercise.name}」，历史打卡快照已保留`);
      if (expandedKey === exercise.id) setExpandedKey(null);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败，请重试");
    } finally {
      busyRef.current = false;
      setBusyId(null);
    }
  }

  async function moveExercise(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= activeExercises.length || busyRef.current) return;
    const nextOrder = activeExercises.map((e) => e.id);
    const [moved] = nextOrder.splice(index, 1);
    nextOrder.splice(target, 0, moved);

    busyRef.current = true;
    setBusyId(moved);
    try {
      await withRequestTimeout((signal) =>
        api("/api/v1/workouts/exercises/reorder", {
          method: "POST",
          signal,
          body: JSON.stringify({ exerciseIds: nextOrder }),
        }),
      );
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "调整顺序失败，请重试");
    } finally {
      busyRef.current = false;
      setBusyId(null);
    }
  }

  function exerciseDetailHref(exerciseId: string): string {
    return `/workouts/exercises/${exerciseId}?from=${encodeURIComponent(currentUrl)}`;
  }

  const weekCurrent = data.weekReview.current;
  const weekPrev = data.weekReview.previous;
  const weekDaysDelta = weekCurrent.trainingDays - weekPrev.trainingDays;
  const weekSetsDelta = weekCurrent.totalSets - weekPrev.totalSets;
  const weekDurationDelta = weekCurrent.totalDurationMinutes - weekPrev.totalDurationMinutes;
  const weekVolDelta = round2(weekCurrent.totalVolumeKg - weekPrev.totalVolumeKg);
  const weekVolPct =
    weekPrev.totalVolumeKg > 0
      ? round1(((weekCurrent.totalVolumeKg - weekPrev.totalVolumeKg) / weekPrev.totalVolumeKg) * 100)
      : null;
  const durationDominantWeek =
    weekCurrent.totalDurationMinutes > 0 && weekCurrent.totalVolumeKg === 0;

  return (
    <div className="space-y-5 pb-20 md:pb-6">
      {/* 顶部摘要与视图切换条（与补剂页一致的 Warm Bento Editorial 格局） */}
      <section className="rounded-2xl border bg-card p-5 shadow-[0_2px_12px_-8px_#233e2e26]">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-primary/15 bg-secondary px-2.5 py-0.5 text-xs font-medium text-secondary-foreground">
                <Dumbbell className="size-3.5 text-primary" aria-hidden />
                {formatDateCn(data.date)}
              </span>
              {!isToday && (
                <>
                  <span className="rounded-full border bg-background px-2.5 py-0.5 text-xs text-muted-foreground">
                    历史补录
                  </span>
                  <Link
                    href="/workouts"
                    className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                  >
                    <RotateCcw className="size-3" aria-hidden />
                    回到今天
                  </Link>
                </>
              )}
              {daySummary.prCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full border border-primary/25 bg-secondary px-2.5 py-0.5 text-xs font-semibold text-primary">
                  <Trophy className="size-3" aria-hidden />
                  当日 {daySummary.prCount} 项新高
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h1 className="text-xl font-bold tracking-tight sm:text-2xl">运动训练</h1>
              <p className="font-mono text-xs text-muted-foreground tabular-nums">
                {daySummary.exerciseCount > 0 ? (
                  <>
                    已练 <strong className="text-foreground">{daySummary.exerciseCount}</strong> 项
                    {daySummary.totalDurationMinutes > 0 && (
                      <>
                        {" · "}
                        <strong className="text-foreground">{daySummary.totalDurationMinutes}</strong> 分钟
                      </>
                    )}
                    {daySummary.totalSets > 0 && (
                      <>
                        {" · "}
                        <strong className="text-foreground">{daySummary.totalSets}</strong> 组
                        {daySummary.totalVolumeKg > 0 && (
                          <>
                            {" · "}总容量{" "}
                            <strong className="text-foreground">
                              <NumberFlow value={daySummary.totalVolumeKg} /> kg
                            </strong>
                          </>
                        )}
                      </>
                    )}
                    {daySummary.totalCaloriesKcal !== null && (
                      <>
                        {" · "}手动消耗{" "}
                        <strong className="text-foreground">
                          {formatCaloriesKcal(daySummary.totalCaloriesKcal)}
                        </strong>
                      </>
                    )}
                  </>
                ) : (
                  "点击下方项目展开记录时长（瑜伽/有氧）或力量逐组"
                )}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="min-h-10 rounded-xl px-4"
              onClick={() => {
                setEditingExercise(null);
                setDialogOpen(true);
              }}
            >
              <Plus className="size-4" aria-hidden />
              新建项目
            </Button>
          </div>
        </div>

        {/* 三个清爽页签：打卡 / 周复盘 / 管理项目 */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t pt-3.5">
          <div
            className="inline-flex items-center gap-1 rounded-xl border bg-background p-1 text-xs"
            role="tablist"
            aria-label="训练视图切换"
          >
            {(
              [
                { id: "checkin", label: isToday ? "今日打卡" : "当日打卡" },
                { id: "weekly", label: "周复盘" },
                { id: "manage", label: `管理项目 (${data.exercises.length})` },
              ] as const
            ).map((tab) => {
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => switchTab(tab.id)}
                  className={`relative min-h-9 rounded-lg px-3.5 py-1.5 font-medium transition-colors ${
                    active
                      ? "font-semibold text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="workout-view-tab"
                      transition={TAB_SPRING}
                      className="absolute inset-0 rounded-lg bg-primary shadow-xs"
                      aria-hidden
                    />
                  )}
                  <span className="relative z-10">{tab.label}</span>
                </button>
              );
            })}
          </div>

          <p className="hidden text-xs text-muted-foreground sm:block">
            {activeTab === "checkin"
              ? "点任意动作卡片直接展开填组数；点动作名或折线图标查看单动作走势。"
              : activeTab === "weekly"
                ? "按自然周（周一～周日）自动汇总容量并与上一次同动作对比。"
                : "在这里改名、调整清单顺序、归档或从常见模板补充动作。"}
          </p>
        </div>
      </section>

      {visibleTemplateNotice && (
        <p role="alert" className="text-sm text-destructive">{visibleTemplateNotice.message}</p>
      )}

      {/* ==================== 视图 1：打卡（12 列双栏 Bento） ==================== */}
      {activeTab === "checkin" && (
        <>
          {data.exercises.length === 0 && extraDayLogs.length === 0 ? (
            <section className="rounded-2xl border bg-card p-6 shadow-[0_2px_12px_-8px_#233e2e26]">
              <div className="mx-auto max-w-3xl space-y-5">
                <div className="space-y-1.5">
                  <p className="inline-flex items-center gap-1.5 text-xs font-medium text-primary">
                    <Sparkles className="size-3.5" aria-hidden />
                    30 秒建好你的常练动作清单
                  </p>
                  <h2 className="text-lg font-bold">
                    先选几个常练动作，练完回家就像打卡一样改重量和组数
                  </h2>
                  <p className="text-xs leading-6 text-muted-foreground">
                    动作不强制分组，按你自己的习惯维护；同一动作跨次自动计算单次总容量、较上次变化与历史新高。
                  </p>
                </div>

                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                  {WORKOUT_EXERCISE_TEMPLATES.map((tpl) => {
                    const tplKey = `${tpl.mode}|${tpl.name.toLowerCase()}`;
                    const loading = busyId === `tpl:${tplKey}`;
                    return (
                      <button
                        key={tplKey}
                        type="button"
                        disabled={busyId !== null || navPending}
                        onClick={() => void addFromTemplate(tpl)}
                        className="flex items-center justify-between gap-3 rounded-xl border bg-background px-3.5 py-3 text-left transition-colors hover:border-primary/50 hover:bg-secondary/45 disabled:opacity-55"
                      >
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-foreground">
                            {tpl.name}
                          </p>
                          {tpl.note && (
                            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                              {tpl.note}
                            </p>
                          )}
                        </div>
                        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-secondary text-primary">
                          {loading ? (
                            <LoaderCircle className="size-3.5 animate-spin" aria-hidden />
                          ) : (
                            <Plus className="size-4" aria-hidden />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                  <Button
                    type="button"
                    onClick={() => {
                      setEditingExercise(null);
                      setDialogOpen(true);
                    }}
                  >
                    <Plus className="size-4" aria-hidden />
                    自定义新建动作
                  </Button>
                </div>
              </div>
            </section>
          ) : (
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
              {/* 左 8 列：清爽的动作打卡流 */}
              <div className="min-w-0 space-y-3.5 lg:col-span-7 xl:col-span-8">
                {activeExercises.length >= 6 && (
                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                      aria-hidden
                    />
                    <Input
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="按动作名称或备注快速筛选…"
                      aria-label="筛选动作"
                      className="h-10 rounded-xl bg-card pl-10 text-xs shadow-[0_2px_12px_-8px_#233e2e26]"
                    />
                  </div>
                )}

                {filteredActiveExercises.length === 0 ? (
                  <div className="rounded-2xl border border-dashed bg-card px-5 py-10 text-center">
                    <p className="text-sm font-medium">
                      {search.trim() ? "没有找到匹配的动作" : "当前在练动作清单为空"}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {search.trim()
                        ? "换个关键词，或者直接新建这个动作。"
                        : "点击右上角「新建动作」，或切到「管理动作」从常见模板快速添加。"}
                    </p>
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-2xl border bg-card shadow-[0_2px_12px_-8px_#233e2e26]">
                    <div className="divide-y">
                      {filteredActiveExercises.map((exercise) => {
                        const log = dayLogByExercise.get(exercise.id) ?? null;
                        const previousHint = data.previousByExercise[exercise.id] ?? null;
                        const expanded = expandedKey === exercise.id;

                        return (
                          <div
                            key={exercise.id}
                            className={`p-4 transition-colors sm:px-5 ${
                              expanded
                                ? "bg-secondary/20"
                                : log
                                  ? "bg-card"
                                  : "hover:bg-background/70"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-3">
                              {/* 左侧主体：点击整块区域即可展开/收起编辑器 */}
                              <div className="flex min-w-0 flex-1 items-start gap-3">
                                <motion.button
                                  type="button"
                                  whileTap={{ scale: 0.9 }}
                                  transition={TAP_SPRING}
                                  onClick={() => setExpandedKey(expanded ? null : exercise.id)}
                                  aria-label={
                                    log
                                      ? `展开编辑「${exercise.name}」当天打卡`
                                      : `展开「${exercise.name}」打卡`
                                  }
                                  aria-expanded={expanded}
                                  className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                                    log
                                      ? "border-primary bg-primary text-primary-foreground shadow-xs"
                                      : "border-input bg-background text-muted-foreground hover:border-primary hover:text-primary"
                                  }`}
                                >
                                  {log ? (
                                    <Check className="size-4" aria-hidden />
                                  ) : (
                                    <Plus className="size-4" aria-hidden />
                                  )}
                                </motion.button>

                                <div className="min-w-0 flex-1 space-y-1.5">
                                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                                    <Link
                                      href={exerciseDetailHref(exercise.id)}
                                      className="text-base font-bold text-foreground transition-colors hover:text-primary"
                                    >
                                      {exercise.name}
                                    </Link>
                                    {exercise.mode === "duration" && (
                                      <span className="rounded-md bg-secondary px-1.5 py-0.5 text-[11px] font-medium text-primary">
                                        按时长
                                      </span>
                                    )}
                                    {exercise.note && (
                                      <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                        {exercise.note}
                                      </span>
                                    )}
                                    {log && log.mode === "sets" && (
                                      <WorkoutPrBadges
                                        comparison={log.comparison}
                                        showFirstBadge
                                      />
                                    )}
                                    {log && log.caloriesKcal !== null && (
                                      <span className="rounded-full bg-chart-3/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-foreground">
                                        {formatCaloriesKcal(log.caloriesKcal)}
                                      </span>
                                    )}
                                  </div>

                                  {log ? (
                                    <button
                                      type="button"
                                      onClick={() => setExpandedKey(expanded ? null : exercise.id)}
                                      className="block w-full space-y-1.5 text-left"
                                    >
                                      {log.mode === "duration" ? (
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          {log.durationMinutes !== null && (
                                            <span className="rounded-lg border bg-secondary/45 px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-foreground">
                                              {formatDurationMinutes(log.durationMinutes)}
                                            </span>
                                          )}
                                          {formatIntensityCn(log.intensity) && (
                                            <span className="rounded-lg border bg-background px-2 py-0.5 text-xs text-muted-foreground">
                                              {formatIntensityCn(log.intensity)}
                                            </span>
                                          )}
                                        </div>
                                      ) : (
                                        <div className="flex flex-wrap items-center gap-1.5">
                                          {log.sets.map((s, idx) => (
                                            <span
                                              key={idx}
                                              className="rounded-lg border bg-background px-2 py-0.5 font-mono text-xs tabular-nums text-foreground"
                                            >
                                              {s.weightKg === 0 ? "自重" : formatKg(s.weightKg)}×{s.reps}
                                            </span>
                                          ))}
                                        </div>
                                      )}
                                      <WorkoutComparisonSummary
                                        comparison={log.comparison}
                                        mode={log.mode}
                                        compact
                                      />
                                      {log.note && (
                                        <p className="text-[11px] text-muted-foreground">
                                          备注：{log.note}
                                        </p>
                                      )}
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setExpandedKey(expanded ? null : exercise.id)}
                                      className="block w-full text-left"
                                    >
                                      {previousHint ? (
                                        previousHint.mode === "duration" && previousHint.durationMinutes !== null ? (
                                          <p className="text-xs text-muted-foreground tabular-nums">
                                            上次（{previousHint.date.slice(5)}）：
                                            <span className="font-mono text-foreground/85">
                                              {formatDurationMinutes(previousHint.durationMinutes)}
                                            </span>
                                            {formatIntensityCn(previousHint.intensity)
                                              ? ` · ${formatIntensityCn(previousHint.intensity)}`
                                              : ""}
                                          </p>
                                        ) : (
                                          <p className="text-xs text-muted-foreground tabular-nums">
                                            上次（{previousHint.date.slice(5)}）：
                                            <span className="font-mono text-foreground/85">
                                              {previousHint.setCount} 组 ·{" "}
                                              {formatVolumeKg(previousHint.totalVolumeKg)} kg
                                            </span>
                                            {" · "}最大 {formatKg(previousHint.maxWeightKg)} kg
                                          </p>
                                        )
                                      ) : (
                                        <p className="text-xs text-muted-foreground">
                                          {exercise.mode === "duration"
                                            ? "截至当天暂无记录 · 点开填写时长与体感"
                                            : "截至当天暂无记录 · 点开填写重量和组数"}
                                        </p>
                                      )}
                                    </button>
                                  )}
                                </div>
                              </div>

                              {/* 右侧精简操作区：仅保留数据读数 / 打卡展开 + 单项目走势 */}
                              <div className="flex shrink-0 items-center gap-2">
                                {log ? (
                                  <button
                                    type="button"
                                    onClick={() => setExpandedKey(expanded ? null : exercise.id)}
                                    className="group flex flex-col items-end rounded-xl px-2 py-1 text-right transition-colors hover:bg-secondary/60"
                                    title="点击编辑当天记录"
                                  >
                                    {log.mode === "duration" && log.durationMinutes !== null ? (
                                      <>
                                        <span className="font-mono text-base font-bold tabular-nums text-foreground">
                                          {log.durationMinutes}
                                          <span className="ml-0.5 text-[11px] font-normal text-muted-foreground">
                                            分钟
                                          </span>
                                        </span>
                                        <span className="inline-flex items-center gap-0.5 text-[11px] text-muted-foreground group-hover:text-primary">
                                          {formatIntensityCn(log.intensity) ?? "按时长"}
                                          <ChevronDown
                                            className={`size-3 transition-transform ${
                                              expanded ? "rotate-180" : ""
                                            }`}
                                            aria-hidden
                                          />
                                        </span>
                                      </>
                                    ) : (
                                      <>
                                        <span className="font-mono text-base font-bold tabular-nums text-foreground">
                                          {formatVolumeKg(log.totalVolumeKg)}
                                          <span className="ml-0.5 text-[11px] font-normal text-muted-foreground">
                                            kg
                                          </span>
                                        </span>
                                        <span className="inline-flex items-center gap-0.5 font-mono text-[11px] text-muted-foreground tabular-nums group-hover:text-primary">
                                          {log.setCount}组 · 最大{formatKg(log.maxWeightKg)}
                                          <ChevronDown
                                            className={`size-3 transition-transform ${
                                              expanded ? "rotate-180" : ""
                                            }`}
                                            aria-hidden
                                          />
                                        </span>
                                      </>
                                    )}
                                  </button>
                                ) : (
                                  <Button
                                    type="button"
                                    variant={expanded ? "secondary" : "outline"}
                                    size="sm"
                                    onClick={() => setExpandedKey(expanded ? null : exercise.id)}
                                    className="h-8 rounded-xl px-3 text-xs font-semibold"
                                  >
                                    {expanded ? "收起" : "打卡"}
                                  </Button>
                                )}

                                <Link
                                  href={exerciseDetailHref(exercise.id)}
                                  aria-label={`查看「${exercise.name}」单动作走势与详情`}
                                  title="单动作详情与走势"
                                  className="flex size-8 items-center justify-center rounded-xl border bg-background text-muted-foreground transition-colors hover:border-primary/40 hover:bg-secondary/60 hover:text-primary"
                                >
                                  <LineChart className="size-4" aria-hidden />
                                </Link>
                              </div>
                            </div>

                            {/* 平滑展开的逐组编辑器 */}
                            <AnimatePresence initial={false}>
                              {expanded && (
                                <motion.div
                                  initial={{ opacity: 0, height: 0 }}
                                  animate={{ opacity: 1, height: "auto" }}
                                  exit={{ opacity: 0, height: 0 }}
                                  transition={SOFT_SPRING}
                                  className="overflow-hidden"
                                >
                                  <WorkoutSetEditor
                                    key={`${exercise.id}-${data.date}-${log?.version ?? 0}`}
                                    exerciseId={exercise.id}
                                    exerciseName={exercise.name}
                                    mode={exercise.mode}
                                    date={data.date}
                                    today={data.today}
                                    existingLog={log}
                                    previousHint={previousHint}
                                    onSaved={() => {
                                      setExpandedKey(null);
                                      router.refresh();
                                    }}
                                    onCancel={() => setExpandedKey(null)}
                                    onRefreshSync={() => router.refresh()}
                                  />
                                </motion.div>
                              )}
                            </AnimatePresence>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* 当天关联到已归档或已删除动作的历史记录 */}
                {extraDayLogs.length > 0 && (
                  <div className="space-y-2 pt-1">
                    <p className="px-1 text-xs font-semibold text-muted-foreground">
                      当日其他记录（对应动作已归档或已删除）
                    </p>
                    <div className="overflow-hidden rounded-2xl border bg-card shadow-[0_2px_12px_-8px_#233e2e26]">
                      <div className="divide-y">
                        {extraDayLogs.map((log) => {
                          const key = `log:${log.id}`;
                          const expanded = expandedKey === key;
                          return (
                            <div key={log.id} className="p-4 sm:px-5">
                              <div className="flex flex-wrap items-start justify-between gap-3">
                                <div className="min-w-0 space-y-1.5">
                                  <div className="flex flex-wrap items-center gap-2">
                                    {log.exerciseId ? (
                                      <Link
                                        href={exerciseDetailHref(log.exerciseId)}
                                        className="text-sm font-bold text-foreground hover:text-primary"
                                      >
                                        {log.exerciseName}
                                      </Link>
                                    ) : (
                                      <span className="text-sm font-bold text-foreground">
                                        {log.exerciseName}
                                      </span>
                                    )}
                                    <span className="rounded-full border bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                                      {log.exerciseId ? "已归档" : "动作已删（保留快照）"}
                                    </span>
                                    {log.mode === "sets" && (
                                      <WorkoutPrBadges comparison={log.comparison} showFirstBadge />
                                    )}
                                  </div>
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {log.mode === "duration" && log.durationMinutes !== null ? (
                                      <>
                                        <span className="rounded-lg border bg-secondary/45 px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums">
                                          {formatDurationMinutes(log.durationMinutes)}
                                        </span>
                                        {formatIntensityCn(log.intensity) && (
                                          <span className="rounded-lg border bg-background px-2 py-0.5 text-xs text-muted-foreground">
                                            {formatIntensityCn(log.intensity)}
                                          </span>
                                        )}
                                      </>
                                    ) : (
                                      <>
                                        {log.sets.map((s, idx) => (
                                          <span
                                            key={idx}
                                            className="rounded-lg border bg-background px-2 py-0.5 font-mono text-xs tabular-nums"
                                          >
                                            {s.weightKg === 0 ? "自重" : formatKg(s.weightKg)}×{s.reps}
                                          </span>
                                        ))}
                                        <span className="font-mono text-xs font-semibold tabular-nums">
                                          {formatVolumeKg(log.totalVolumeKg)} kg
                                        </span>
                                      </>
                                    )}
                                    {log.caloriesKcal !== null && (
                                      <span className="rounded-full bg-chart-3/12 px-2 py-0.5 font-mono text-[11px] font-semibold">
                                        {formatCaloriesKcal(log.caloriesKcal)}
                                      </span>
                                    )}
                                  </div>
                                  <WorkoutComparisonSummary comparison={log.comparison} mode={log.mode} compact />
                                </div>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => setExpandedKey(expanded ? null : key)}
                                  className="h-8 rounded-xl text-xs"
                                >
                                  {expanded ? "收起" : "编辑记录"}
                                </Button>
                              </div>

                              <AnimatePresence initial={false}>
                                {expanded && (
                                  <motion.div
                                    initial={{ opacity: 0, height: 0 }}
                                    animate={{ opacity: 1, height: "auto" }}
                                    exit={{ opacity: 0, height: 0 }}
                                    transition={SOFT_SPRING}
                                    className="overflow-hidden"
                                  >
                                    <WorkoutSetEditor
                                      key={`${log.id}-${log.version}`}
                                      exerciseId={log.exerciseId}
                                      exerciseName={log.exerciseName}
                                      mode={log.mode}
                                      date={log.date}
                                      today={data.today}
                                      existingLog={log}
                                      previousHint={
                                        log.exerciseId
                                          ? (data.previousByExercise[log.exerciseId] ?? null)
                                          : null
                                      }
                                      onSaved={() => {
                                        setExpandedKey(null);
                                        router.refresh();
                                      }}
                                      onCancel={() => setExpandedKey(null)}
                                      onRefreshSync={() => router.refresh()}
                                    />
                                  </motion.div>
                                )}
                              </AnimatePresence>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* 右 4 列（sticky 常驻）：本周节奏与亮点 Bento 面板 */}
              <aside className="space-y-4 lg:sticky lg:top-24 lg:col-span-5 xl:col-span-4">
                {/* 森林松绿反白主卡：本周训练节奏与总量 */}
                <div className="space-y-4 rounded-2xl bg-[var(--brand-deep)] p-5 text-white shadow-[0_10px_28px_-16px_#1d3b2980]">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-white/85">
                      <CalendarRange className="size-3.5 text-[var(--brand-light)]" aria-hidden />
                      <span>
                        {isCurrentWeek ? "本周节奏" : "所选周节奏"} ·{" "}
                        {formatWeekRangeCn(data.weekReview.weekStart, data.weekReview.weekEnd)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => switchTab("weekly")}
                      className="inline-flex items-center gap-0.5 text-xs font-medium text-[var(--brand-light)] transition-opacity hover:opacity-85"
                    >
                      完整周复盘
                      <ArrowRight className="size-3" aria-hidden />
                    </button>
                  </div>

                  <div>
                    <p className="text-[11px] text-white/70">
                      {durationDominantWeek ? `${weekLabel}累计运动时长` : `${weekLabel}累计力量容量`}
                    </p>
                    {durationDominantWeek ? (
                      <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
                        <span className="font-mono text-3xl font-bold tracking-tight tabular-nums">
                          <NumberFlow value={weekCurrent.totalDurationMinutes} />
                        </span>
                        <span className="text-xs text-white/70">分钟</span>
                        <DeltaPill
                          inverted
                          text={`较上周 ${formatSignedInt(weekDurationDelta, "分钟")}`}
                          positive={weekDurationDelta > 0}
                          negative={weekDurationDelta < 0}
                        />
                      </div>
                    ) : (
                      <div className="mt-0.5 flex flex-wrap items-baseline gap-2">
                        <span className="font-mono text-3xl font-bold tracking-tight tabular-nums">
                          <NumberFlow value={weekCurrent.totalVolumeKg} />
                        </span>
                        <span className="text-xs text-white/70">kg</span>
                        <DeltaPill
                          inverted
                          text={
                            weekPrev.totalVolumeKg === 0 && weekCurrent.totalVolumeKg === 0
                              ? "上周无记录"
                              : `较上周 ${formatSignedKg(weekVolDelta)}${
                                  weekVolPct !== null && weekVolDelta !== 0
                                    ? ` (${weekVolPct > 0 ? "+" : ""}${weekVolPct}%)`
                                    : ""
                                }`
                          }
                          positive={weekVolDelta > 0}
                          negative={weekVolDelta < 0}
                        />
                      </div>
                    )}
                    {weekCurrent.totalCaloriesKcal !== null && (
                      <p className="mt-1 font-mono text-[11px] text-[var(--brand-light)] tabular-nums">
                        手动记录消耗 {formatCaloriesKcal(weekCurrent.totalCaloriesKcal)}
                      </p>
                    )}
                  </div>

                  <div className="grid grid-cols-3 gap-2 rounded-xl bg-white/8 p-3 text-center">
                    <div>
                      <p className="font-mono text-lg font-bold tabular-nums">
                        {weekCurrent.trainingDays}
                        <span className="ml-0.5 text-[11px] font-normal text-white/70">天</span>
                      </p>
                      <p className="text-[11px] text-white/65">已练天数</p>
                    </div>
                    <div className="border-x border-white/10">
                      <p className="font-mono text-lg font-bold tabular-nums">
                        {weekCurrent.totalDurationMinutes > 0 ? weekCurrent.totalDurationMinutes : "—"}
                        {weekCurrent.totalDurationMinutes > 0 && (
                          <span className="ml-0.5 text-[11px] font-normal text-white/70">分</span>
                        )}
                      </p>
                      <p className="text-[11px] text-white/65">运动时长</p>
                    </div>
                    <div>
                      <p className="font-mono text-lg font-bold tabular-nums text-[var(--brand-light)]">
                        {weekCurrent.totalSets > 0 ? weekCurrent.totalSets : "—"}
                        {weekCurrent.totalSets > 0 && (
                          <span className="ml-0.5 text-[11px] font-normal text-white/70">组</span>
                        )}
                      </p>
                      <p className="text-[11px] text-white/65">力量组数</p>
                    </div>
                  </div>

                  <WeekDaysStrip
                    weekStart={data.weekReview.weekStart}
                    today={data.today}
                    selectedDate={data.date}
                    entries={data.weekReview.entries}
                    inverted
                  />
                </div>

                {/* 本周动作对比速览卡 */}
                <div className="rounded-2xl border bg-card p-5 shadow-[0_2px_12px_-8px_#233e2e26]">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-bold text-foreground">{weekLabel}动作对比速览</h2>
                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                      共 {weekCurrent.exerciseCheckins} 次打卡
                    </span>
                  </div>

                  {weekHighlights.length === 0 ? (
                    <p className="mt-3 rounded-xl border border-dashed bg-background/60 px-3.5 py-6 text-center text-xs text-muted-foreground">
                      这一周还没有打卡记录，完成第一个动作后这里会自动亮出对比结果。
                    </p>
                  ) : (
                    <div className="mt-3 divide-y">
                      {weekHighlights.map((entry) => {
                        const volDelta = entry.comparison.volumeDeltaKg;
                        const rowInner = (
                          <div className="flex items-center justify-between gap-3 py-2.5">
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate text-xs font-semibold text-foreground">
                                  {entry.exerciseName}
                                </span>
                                {(entry.comparison.isVolumePr || entry.comparison.isMaxWeightPr) && (
                                  <span className="inline-flex items-center gap-0.5 rounded-full bg-secondary px-1.5 py-0.2 text-[10px] font-semibold text-primary">
                                    <Trophy className="size-2.5" aria-hidden />
                                    新高
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                                {entry.mode === "duration" && entry.durationMinutes !== null
                                  ? `${entry.date.slice(5)} · ${formatDurationMinutes(entry.durationMinutes)}${
                                      entry.caloriesKcal !== null ? ` · ${entry.caloriesKcal} kcal` : ""
                                    }`
                                  : `${entry.date.slice(5)} · ${entry.setCount} 组 · 最大 ${formatKg(entry.maxWeightKg)} kg`}
                              </p>
                            </div>
                            <div className="shrink-0 text-right font-mono tabular-nums">
                              {entry.mode === "duration" && entry.durationMinutes !== null ? (
                                <>
                                  <p className="text-xs font-bold text-foreground">
                                    {entry.durationMinutes} 分
                                  </p>
                                  <p className="text-[10px] text-muted-foreground">
                                    {formatIntensityCn(entry.intensity) ?? "按时长"}
                                  </p>
                                </>
                              ) : (
                                <>
                                  <p className="text-xs font-bold text-foreground">
                                    {formatVolumeKg(entry.totalVolumeKg)} kg
                                  </p>
                                  {entry.comparison.isFirstRecord ? (
                                    <p className="text-[10px] text-muted-foreground">首次基准</p>
                                  ) : (
                                    <p
                                      className={`text-[10px] ${
                                        (volDelta ?? 0) > 0
                                          ? "font-semibold text-primary"
                                          : (volDelta ?? 0) < 0
                                            ? "text-destructive"
                                            : "text-muted-foreground"
                                      }`}
                                    >
                                      {formatSignedKg(volDelta ?? 0)}
                                    </p>
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                        );

                        return entry.exerciseId ? (
                          <Link
                            key={entry.id}
                            href={exerciseDetailHref(entry.exerciseId)}
                            className="block transition-colors hover:bg-background/60"
                          >
                            {rowInner}
                          </Link>
                        ) : (
                          <div key={entry.id}>{rowInner}</div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </aside>
            </div>
          )}
        </>
      )}

      {/* ==================== 视图 2：自然周复盘 ==================== */}
      {activeTab === "weekly" && (
        <section className={`space-y-5 transition-opacity ${navPending ? "opacity-75" : ""}`}>
          {/* 自然周切换器 + 7 天点亮条 */}
          <div className="space-y-4 rounded-2xl border bg-card p-4 shadow-[0_2px_12px_-8px_#233e2e26] sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={navPending}
                onClick={() => navigateWeek(shiftDate(data.weekReview.weekStart, -7))}
                className="rounded-xl text-xs"
              >
                <ChevronLeft className="size-4" aria-hidden />
                上一周
              </Button>

              <div className="flex items-center gap-2 text-center">
                <CalendarRange className="size-4 text-primary" aria-hidden />
                <span className="font-mono text-sm font-bold text-foreground">
                  {formatWeekRangeCn(data.weekReview.weekStart, data.weekReview.weekEnd)}
                </span>
                {isCurrentWeek && (
                  <span className="rounded-full border border-primary/20 bg-secondary px-2 py-0.5 text-[11px] font-semibold text-primary">
                    本周
                  </span>
                )}
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={navPending || isCurrentWeek}
                onClick={() => navigateWeek(shiftDate(data.weekReview.weekStart, 7))}
                className="rounded-xl text-xs"
              >
                下一周
                <ChevronRight className="size-4" aria-hidden />
              </Button>
            </div>

            <WeekDaysStrip
              weekStart={data.weekReview.weekStart}
              today={data.today}
              selectedDate={data.date}
              entries={data.weekReview.entries}
            />
          </div>

          {/* 4 张主次分明的周统计卡 */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-2xl bg-[var(--brand-deep)] p-5 text-white shadow-[0_10px_28px_-16px_#1d3b2980]">
              <p className="text-xs text-white/75">{weekLabel}运动时长</p>
              <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums">
                {weekCurrent.totalDurationMinutes > 0 ? (
                  <>
                    <NumberFlow value={weekCurrent.totalDurationMinutes} />{" "}
                    <span className="text-xs font-normal text-white/70">分钟</span>
                  </>
                ) : (
                  "—"
                )}
              </p>
              <div className="mt-2">
                <DeltaPill
                  inverted
                  text={
                    weekPrev.totalDurationMinutes === 0 && weekCurrent.totalDurationMinutes === 0
                      ? "瑜伽 / 拉伸 / 有氧"
                      : `较上周 ${formatSignedInt(weekDurationDelta, "分钟")}`
                  }
                  positive={weekDurationDelta > 0}
                  negative={weekDurationDelta < 0}
                />
              </div>
            </div>

            <div className="rounded-2xl border bg-card p-5 shadow-[0_2px_12px_-8px_#233e2e26]">
              <p className="text-xs text-muted-foreground">{weekLabel}训练天数</p>
              <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-foreground">
                {weekCurrent.trainingDays} 天
              </p>
              <div className="mt-2 flex items-center justify-between gap-2">
                <DeltaPill
                  text={
                    weekPrev.trainingDays === 0 && weekCurrent.trainingDays === 0
                      ? "上周无记录"
                      : `较上周 ${formatSignedInt(weekDaysDelta, "天")}`
                  }
                  positive={weekDaysDelta > 0}
                  negative={weekDaysDelta < 0}
                />
                <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                  {weekCurrent.exerciseCheckins} 次打卡
                </span>
              </div>
            </div>

            <div className="rounded-2xl border bg-card p-5 shadow-[0_2px_12px_-8px_#233e2e26]">
              <p className="text-xs text-muted-foreground">力量组数 / 总容量</p>
              <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-foreground">
                {weekCurrent.totalSets > 0 ? `${weekCurrent.totalSets} 组` : "—"}
              </p>
              <div className="mt-2 flex items-center justify-between gap-2">
                <DeltaPill
                  text={`较上周 ${formatSignedInt(weekSetsDelta, "组")}`}
                  positive={weekSetsDelta > 0}
                  negative={weekSetsDelta < 0}
                />
                {weekCurrent.totalVolumeKg > 0 && (
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {formatVolumeKg(weekCurrent.totalVolumeKg)} kg
                  </span>
                )}
              </div>
            </div>

            <div className="rounded-2xl border bg-card p-5 shadow-[0_2px_12px_-8px_#233e2e26]">
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>手动消耗 / 新高</span>
                <Trophy className="size-4 text-primary" aria-hidden />
              </div>
              <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-foreground">
                {weekCurrent.totalCaloriesKcal !== null
                  ? formatCaloriesKcal(weekCurrent.totalCaloriesKcal)
                  : "—"}
              </p>
              <p className="mt-2 text-[11px] text-muted-foreground">
                {weekCurrent.prCount > 0
                  ? `本周力量刷新 ${weekCurrent.prCount} 项新高`
                  : "未填热量不计零，独立统计"}
              </p>
            </div>
          </div>

          {/* 本周动作对比明细 */}
          {weekEntriesByDate.length === 0 ? (
            <div className="flex flex-col items-center rounded-2xl border border-dashed bg-card px-6 py-12 text-center">
              <span className="mb-3 flex size-11 items-center justify-center rounded-full bg-secondary text-primary">
                <Sparkles className="size-5" aria-hidden />
              </span>
              <p className="text-sm font-semibold text-foreground">这一周还没有训练打卡</p>
              <p className="mt-1 text-xs text-muted-foreground">
                练完回家切回「打卡」记下重量和组数，周末来这里一眼对比每个动作的进步。
              </p>
              <Button
                type="button"
                size="sm"
                onClick={() => switchTab("checkin")}
                className="mt-4 rounded-xl"
              >
                去打卡记录
              </Button>
            </div>
          ) : (
            <div className="space-y-4">
              {weekEntriesByDate.map((group) => (
                <section
                  key={group.date}
                  className="overflow-hidden rounded-2xl border bg-card shadow-[0_2px_12px_-8px_#233e2e26]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-background/60 px-4 py-3 sm:px-5">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-sm font-bold text-foreground">
                        {group.date}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {formatDateCn(group.date)}
                      </span>
                      <span className="rounded-full border bg-card px-2 py-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
                        {group.entries.length} 项
                      </span>
                    </div>
                    <Link
                      href={`/workouts?date=${group.date}`}
                      className="text-xs font-medium text-primary hover:underline"
                    >
                      去当天补录 / 编辑 →
                    </Link>
                  </div>

                  <div className="divide-y">
                    {group.entries.map((entry) => (
                      <div
                        key={entry.id}
                        className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between sm:px-5"
                      >
                        <div className="min-w-0 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {entry.exerciseId ? (
                              <Link
                                href={exerciseDetailHref(entry.exerciseId)}
                                className="text-base font-bold text-foreground transition-colors hover:text-primary"
                              >
                                {entry.exerciseName}
                              </Link>
                            ) : (
                              <span className="text-base font-bold text-foreground">
                                {entry.exerciseName}
                              </span>
                            )}
                            {entry.exerciseArchived && (
                              <span className="rounded-full border bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                                已归档
                              </span>
                            )}
                            {entry.mode === "sets" && (
                              <WorkoutPrBadges
                                comparison={entry.comparison}
                                showFirstBadge
                              />
                            )}
                            {entry.caloriesKcal !== null && (
                              <span className="rounded-full bg-chart-3/12 px-2 py-0.5 font-mono text-[11px] font-semibold text-foreground">
                                {formatCaloriesKcal(entry.caloriesKcal)}
                              </span>
                            )}
                          </div>

                          {entry.mode === "duration" ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              {entry.durationMinutes !== null && (
                                <span className="rounded-lg border bg-secondary/45 px-2.5 py-0.5 font-mono text-xs font-semibold tabular-nums text-foreground">
                                  {formatDurationMinutes(entry.durationMinutes)}
                                </span>
                              )}
                              {formatIntensityCn(entry.intensity) && (
                                <span className="rounded-lg border bg-background px-2 py-0.5 text-xs text-muted-foreground">
                                  {formatIntensityCn(entry.intensity)}
                                </span>
                              )}
                            </div>
                          ) : (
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
                            <p className="text-xs text-muted-foreground">
                              备注：{entry.note}
                            </p>
                          )}
                        </div>

                        <div className="flex shrink-0 items-center justify-between gap-3 sm:flex-col sm:items-end sm:gap-1.5">
                          <div className="sm:text-right">
                            {entry.mode === "duration" && entry.durationMinutes !== null ? (
                              <>
                                <p className="font-mono text-lg font-bold tabular-nums text-foreground">
                                  {entry.durationMinutes}
                                  <span className="ml-0.5 text-xs font-normal text-muted-foreground">
                                    分钟
                                  </span>
                                </p>
                                <p className="text-[11px] text-muted-foreground">
                                  {formatIntensityCn(entry.intensity) ?? "按时长"}
                                </p>
                              </>
                            ) : (
                              <>
                                <p className="font-mono text-lg font-bold tabular-nums text-foreground">
                                  {formatVolumeKg(entry.totalVolumeKg)}
                                  <span className="ml-0.5 text-xs font-normal text-muted-foreground">
                                    kg
                                  </span>
                                </p>
                                <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                                  最大 {formatKg(entry.maxWeightKg)} kg · {entry.setCount} 组
                                </p>
                              </>
                            )}
                          </div>
                          {entry.exerciseId && (
                            <Link
                              href={exerciseDetailHref(entry.exerciseId)}
                              className="inline-flex items-center gap-1 rounded-xl border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
                            >
                              <LineChart className="size-3.5 text-primary" aria-hidden />
                              单动作走势
                            </Link>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          )}
        </section>
      )}

      {/* ==================== 视图 3：管理动作（网格卡片 + 模板补充） ==================== */}
      {activeTab === "manage" && (
        <div className="space-y-6">
          {data.exercises.length === 0 ? (
            <div className="rounded-2xl border border-dashed bg-card px-6 py-12 text-center">
              <Dumbbell className="mx-auto mb-3 size-7 text-primary/50" aria-hidden />
              <p className="text-sm font-medium">动作清单还是空的</p>
              <p className="mt-1 text-xs text-muted-foreground">
                从下方常见模板快选，或点击右上角新建你常练的动作。
              </p>
            </div>
          ) : (
            <>
              {/* 在练动作网格 */}
              <section className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold">
                      在练动作清单{" "}
                      <span className="font-mono text-xs font-normal text-muted-foreground">
                        ({activeExercises.length})
                      </span>
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      按这里的顺序出现在每日打卡页；改名不会切断历史曲线，删除会保留历史快照。
                    </p>
                  </div>
                  {activeExercises.length > 1 && (
                    <Button
                      type="button"
                      variant={reordering ? "default" : "outline"}
                      size="sm"
                      onClick={() => setReordering((prev) => !prev)}
                      className="rounded-xl text-xs"
                    >
                      <ArrowUpDown className="size-3.5" aria-hidden />
                      {reordering ? "完成排序" : "调整顺序"}
                    </Button>
                  )}
                </div>

                {activeExercises.length === 0 ? (
                  <p className="rounded-2xl border border-dashed bg-card p-6 text-center text-xs text-muted-foreground">
                    暂无在练动作，可从下方已归档列表中恢复或新增动作。
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
                    {activeExercises.map((exercise, index) => {
                      const isBusy = busyId === exercise.id;
                      const latestHint = dayLogByExercise.get(exercise.id) ?? data.previousByExercise[exercise.id];

                      return (
                        <div
                          key={exercise.id}
                          className="flex flex-col justify-between gap-3 rounded-2xl border bg-card p-4 shadow-[0_2px_12px_-8px_#233e2e26]"
                        >
                          <div className="space-y-2">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <Link
                                    href={exerciseDetailHref(exercise.id)}
                                    className="block truncate text-sm font-bold text-foreground hover:text-primary"
                                  >
                                    {exercise.name}
                                  </Link>
                                  <span className="shrink-0 rounded-md bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                    {exercise.mode === "duration" ? "按时长" : "力量"}
                                  </span>
                                </div>
                                {exercise.note ? (
                                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                    {exercise.note}
                                  </p>
                                ) : (
                                  <p className="mt-0.5 text-xs text-muted-foreground/70">
                                    未填写备注
                                  </p>
                                )}
                              </div>

                              {reordering ? (
                                <div className="flex shrink-0 items-center gap-1">
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    disabled={index === 0 || busyId !== null}
                                    onClick={() => void moveExercise(index, -1)}
                                    aria-label={`上移「${exercise.name}」`}
                                    className="size-7 rounded-lg"
                                  >
                                    <ArrowUp className="size-3.5" aria-hidden />
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    disabled={
                                      index === activeExercises.length - 1 || busyId !== null
                                    }
                                    onClick={() => void moveExercise(index, 1)}
                                    aria-label={`下移「${exercise.name}」`}
                                    className="size-7 rounded-lg"
                                  >
                                    <ArrowDown className="size-3.5" aria-hidden />
                                  </Button>
                                </div>
                              ) : (
                                <Link
                                  href={exerciseDetailHref(exercise.id)}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border bg-background px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary"
                                >
                                  <LineChart className="size-3" aria-hidden />
                                  走势
                                </Link>
                              )}
                            </div>

                            <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                              {latestHint
                                ? latestHint.mode === "duration" && latestHint.durationMinutes !== null
                                  ? `${isToday ? "最近" : "截至所选日最近一次"} ${latestHint.date} · ${formatDurationMinutes(latestHint.durationMinutes)}`
                                  : `${isToday ? "最近" : "截至所选日最近一次"} ${latestHint.date} · ${latestHint.setCount} 组 · 容量 ${formatVolumeKg(
                                      latestHint.totalVolumeKg,
                                    )} kg`
                                : `截至 ${data.date} 暂无打卡记录`}
                            </p>
                          </div>

                          <div className="flex items-center justify-end gap-1.5 border-t pt-3 text-xs">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setEditingExercise(exercise);
                                setDialogOpen(true);
                              }}
                              className="inline-flex min-h-8 items-center gap-1 rounded-lg border bg-background px-2.5 py-1 font-medium text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
                            >
                              <Pencil className="size-3" aria-hidden />
                              编辑
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void toggleArchive(exercise)}
                              className="inline-flex min-h-8 items-center gap-1 rounded-lg border bg-background px-2.5 py-1 font-medium text-muted-foreground transition-colors hover:border-primary hover:text-foreground"
                            >
                              <Archive className="size-3" aria-hidden />
                              归档
                            </button>
                            <InlineConfirmButton
                              disabled={isBusy}
                              onConfirm={() => removeExercise(exercise)}
                              ariaLabel={`删除动作 ${exercise.name}`}
                              confirmText="确认删除"
                              className="min-h-8 rounded-lg border bg-background px-2 py-1 hover:border-destructive"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {/* 已归档动作 */}
              {archivedExercises.length > 0 && (
                <section className="space-y-3">
                  <div>
                    <h2 className="text-sm font-bold">
                      已归档{" "}
                      <span className="font-mono text-xs font-normal text-muted-foreground">
                        ({archivedExercises.length})
                      </span>
                    </h2>
                    <p className="text-xs text-muted-foreground">
                      暂时不出现在打卡清单，历史曲线完好保留，随时可恢复。
                    </p>
                  </div>
                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
                    {archivedExercises.map((exercise) => {
                      const isBusy = busyId === exercise.id;
                      return (
                        <div
                          key={exercise.id}
                          className="flex flex-col justify-between gap-3 rounded-2xl border border-dashed bg-card/75 p-4 opacity-85"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <Link
                                  href={exerciseDetailHref(exercise.id)}
                                  className="block truncate text-sm font-bold text-foreground hover:text-primary"
                                >
                                  {exercise.name}
                                </Link>
                                <span className="shrink-0 rounded-md bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                  {exercise.mode === "duration" ? "按时长" : "力量"}
                                </span>
                              </div>
                              {exercise.note && (
                                <p className="mt-0.5 truncate text-xs text-muted-foreground">
                                  {exercise.note}
                                </p>
                              )}
                            </div>
                            <Link
                              href={exerciseDetailHref(exercise.id)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-lg border bg-background px-2 py-1 text-[11px] font-medium text-muted-foreground hover:text-primary"
                            >
                              <LineChart className="size-3" aria-hidden />
                              走势
                            </Link>
                          </div>

                          <div className="flex items-center justify-end gap-1.5 border-t pt-3 text-xs">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void toggleArchive(exercise)}
                              className="inline-flex min-h-8 items-center gap-1 rounded-lg border bg-background px-2.5 py-1 font-medium text-primary transition-colors hover:border-primary"
                            >
                              <ArchiveRestore className="size-3" aria-hidden />
                              恢复
                            </button>
                            <InlineConfirmButton
                              disabled={isBusy}
                              onConfirm={() => removeExercise(exercise)}
                              ariaLabel={`删除已归档动作 ${exercise.name}`}
                              confirmText="确认删除"
                              className="min-h-8 rounded-lg border bg-background px-2 py-1 hover:border-destructive"
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}
            </>
          )}

          {/* 常驻常用运动模板补充条 */}
          <section className="space-y-2.5 rounded-2xl border bg-card p-5 shadow-[0_2px_12px_-8px_#233e2e26]">
            <p className="text-xs font-medium text-muted-foreground">
              从常用运动项目快速补充（瑜伽/有氧按时长，力量按组次，点击即加入清单）
            </p>
            <div className="flex flex-wrap gap-2">
              {WORKOUT_EXERCISE_TEMPLATES.map((tpl) => {
                const tplKey = `${tpl.mode}|${tpl.name.toLowerCase()}`;
                const exists = existingKeys.has(tplKey);
                const loading = busyId === `tpl:${tplKey}`;
                return (
                  <button
                    key={tplKey}
                    type="button"
                    disabled={busyId !== null || navPending || exists}
                    onClick={() => void addFromTemplate(tpl)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors ${
                      exists
                        ? "border-transparent bg-muted text-muted-foreground opacity-65"
                        : "bg-background text-foreground hover:border-primary/50 hover:bg-secondary/50"
                    }`}
                  >
                    {loading ? (
                      <LoaderCircle className="size-3 animate-spin text-primary" aria-hidden />
                    ) : exists ? (
                      <Check className="size-3 text-primary" aria-hidden />
                    ) : (
                      <Plus className="size-3 text-primary" aria-hidden />
                    )}
                    <span>{tpl.name}</span>
                  </button>
                );
              })}
            </div>
          </section>
        </div>
      )}

      <WorkoutExerciseDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        editing={editingExercise}
      />
    </div>
  );
}
