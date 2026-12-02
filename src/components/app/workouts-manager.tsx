"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowDownRight,
  ArrowUp,
  ArrowUpDown,
  ArrowUpRight,
  CalendarRange,
  Check,
  ChevronLeft,
  ChevronRight,
  Dumbbell,
  LineChart,
  LoaderCircle,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trophy,
} from "lucide-react";
import { motion } from "motion/react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api, ApiError } from "@/lib/api-client";
import { formatDateCn, shiftDate } from "@/lib/date";
import { withRequestTimeout } from "@/lib/request-timeout";
import {
  WORKOUT_EXERCISE_TEMPLATES,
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
import { TAB_SPRING, TAP_SPRING } from "./motion-provider";
import {
  WorkoutComparisonSummary,
  WorkoutPrBadges,
} from "./workout-comparison-badges";
import { WorkoutExerciseDialog } from "./workout-exercise-dialog";
import { WorkoutSetEditor } from "./workout-set-editor";

type ActiveTab = "checkin" | "weekly";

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
  }
  const qs = params.toString();
  return qs ? `/workouts?${qs}` : "/workouts";
}

function DeltaPill({ text, positive, negative }: { text: string; positive?: boolean; negative?: boolean }) {
  const tone = positive
    ? "text-primary"
    : negative
      ? "text-destructive"
      : "text-muted-foreground";
  return (
    <span className={`inline-flex items-center gap-0.5 font-mono text-[11px] tabular-nums ${tone}`}>
      {positive && <ArrowUpRight className="size-3" aria-hidden />}
      {negative && <ArrowDownRight className="size-3" aria-hidden />}
      {text}
    </span>
  );
}

function WorkoutExerciseTemplates() {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();
  const [busyName, setBusyName] = useState<string | null>(null);
  const busyRef = useRef(false);
  const templateRequests = useRef(new Map<string, string>());
  const [templateError, setTemplateError] = useState("");

  async function addFromTemplate(template: WorkoutExerciseTemplate) {
    if (busyRef.current || refreshing) return;
    busyRef.current = true;
    setBusyName(template.name);
    setTemplateError("");
    const requestId = templateRequests.current.get(template.name) ?? crypto.randomUUID();
    templateRequests.current.set(template.name, requestId);
    try {
      const { exercise } = await withRequestTimeout((signal) =>
        api<{ exercise: WorkoutExercise }>("/api/v1/workouts/exercises", {
          method: "POST",
          signal,
          body: JSON.stringify({
            requestId,
            name: template.name,
            note: template.note,
          }),
        }),
      );
      templateRequests.current.delete(template.name);
      toast.success(`已添加「${exercise.name}」`);
      startTransition(() => router.refresh());
    } catch (err) {
      if (err instanceof ApiError && [400, 401, 404, 409].includes(err.status)) {
        templateRequests.current.delete(template.name);
        setTemplateError(err.message);
      } else {
        startTransition(() => router.refresh());
        setTemplateError(`正在刷新动作清单核对结果。如果仍未显示「${template.name}」，可再次点击该模板，用原编号重试。`);
      }
    } finally {
      busyRef.current = false;
      setBusyName(null);
    }
  }

  return (
    <Card className="rounded-3xl">
      <CardContent className="space-y-5 p-6">
        <div className="space-y-1.5">
          <h2 className="text-base font-bold text-foreground">
            先建立你的常练动作清单
          </h2>
          <p className="text-xs leading-relaxed text-muted-foreground">
            点选下方常见健身房动作一键加入，或点击右上角「新建动作」自定义。动作建好后，每次练完回家直接点开动作编辑重量和组数即可。
          </p>
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {WORKOUT_EXERCISE_TEMPLATES.map((tpl) => {
            const loading = busyName === tpl.name;
            return (
              <button
                key={tpl.name}
                type="button"
                disabled={busyName !== null || refreshing}
                onClick={() => void addFromTemplate(tpl)}
                className="flex items-center justify-between gap-3 rounded-2xl border bg-background px-3.5 py-3 text-left transition-colors hover:border-primary/40 hover:bg-secondary/45 disabled:opacity-55"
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
                    <Plus className="size-3.5" aria-hidden />
                  )}
                </span>
              </button>
            );
          })}
        </div>
        {templateError && <p role="alert" className="text-xs text-destructive">{templateError}</p>}
      </CardContent>
    </Card>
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
  const [showArchived, setShowArchived] = useState(false);
  const [reordering, setReordering] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingExercise, setEditingExercise] = useState<WorkoutExercise | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const busyRef = useRef(false);

  const isToday = data.date === data.today;
  const currentWeekRange = getWeekRange(data.today);
  const isCurrentWeek = data.weekReview.weekStart === currentWeekRange.weekStart;

  const activeExercises = useMemo(
    () => data.exercises.filter((item) => item.status === "active"),
    [data.exercises],
  );
  const archivedExercises = useMemo(
    () => data.exercises.filter((item) => item.status === "archived"),
    [data.exercises],
  );

  const dayLogByExercise = useMemo(() => {
    const map = new Map<string, WorkoutLogEntry>();
    for (const log of data.dayLogs) {
      if (log.exerciseId) map.set(log.exerciseId, log);
    }
    return map;
  }, [data.dayLogs]);

  // 当天打卡记录中，关联到“已删除”或“已归档（且当前未展开归档列表）”的记录
  const extraDayLogs = useMemo(() => {
    const activeIds = new Set(activeExercises.map((e) => e.id));
    const archivedIds = new Set(archivedExercises.map((e) => e.id));
    return data.dayLogs.filter((log) => {
      if (!log.exerciseId) return true;
      if (activeIds.has(log.exerciseId)) return false;
      if (showArchived && archivedIds.has(log.exerciseId)) return false;
      return true;
    });
  }, [data.dayLogs, activeExercises, archivedExercises, showArchived]);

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
    let prCount = 0;
    for (const log of data.dayLogs) {
      totalSets += log.setCount;
      totalVolumeKg += log.totalVolumeKg;
      if (log.comparison.isVolumePr || log.comparison.isMaxWeightPr) {
        prCount += 1;
      }
    }
    return {
      exerciseCount: data.dayLogs.length,
      totalSets,
      totalVolumeKg: round2(totalVolumeKg),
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

  const currentUrl = buildWorkoutsHref({
    date: data.date,
    today: data.today,
    tab: activeTab,
    weekStart: activeTab === "weekly" ? data.weekReview.weekStart : undefined,
  });

  function switchTab(next: ActiveTab) {
    setActiveTab(next);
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
          ? `已归档「${exercise.name}」（历史记录仍保留）`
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
      toast.success(`已删除动作「${exercise.name}」，历史打卡快照已保留`);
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
  const weekVolDelta = round2(weekCurrent.totalVolumeKg - weekPrev.totalVolumeKg);
  const weekVolPct =
    weekPrev.totalVolumeKg > 0
      ? round1(((weekCurrent.totalVolumeKg - weekPrev.totalVolumeKg) / weekPrev.totalVolumeKg) * 100)
      : null;

  return (
    <div className="mx-auto w-full max-w-[1160px] space-y-6 pb-20 md:pb-10">
      {/* 头部标题与页签切换 */}
      <section className="rounded-3xl border bg-card p-5 shadow-[0_6px_28px_-20px_#233e2e33] sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1 font-medium text-primary">
                <Dumbbell className="size-3.5" aria-hidden />
                力量训练
              </span>
              <span>·</span>
              <span className="font-mono">
                {data.date}（{formatDateCn(data.date)}）
              </span>
              {!isToday && (
                <span className="rounded-full border border-chart-3/30 bg-chart-3/12 px-2 py-0.5 text-[11px] font-medium text-foreground">
                  历史补录
                </span>
              )}
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground sm:text-3xl">
              动作打卡与对比
            </h1>
            <p className="text-xs leading-relaxed text-muted-foreground sm:text-sm">
              先定好自己的常练动作，练完回家展开动作记每组重量和次数；按周复盘每次的单次总容量与历史新高。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              onClick={() => {
                setEditingExercise(null);
                setDialogOpen(true);
              }}
              className="rounded-xl"
            >
              <Plus className="size-4" aria-hidden />
              新建动作
            </Button>
          </div>
        </div>

        {/* 打卡 / 周复盘页签 */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <div
            className="inline-flex rounded-xl border bg-background p-1 text-xs"
            role="tablist"
            aria-label="训练视图切换"
          >
            {(
              [
                { id: "checkin", label: isToday ? "今日打卡" : "当日打卡" },
                { id: "weekly", label: "周复盘" },
              ] as const
            ).map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => switchTab(tab.id)}
                  className={`relative rounded-lg px-4 py-1.5 font-semibold transition-colors ${
                    selected
                      ? "text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {selected && (
                    <motion.span
                      layoutId="workout-tab-pill"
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

          {activeTab === "checkin" && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs tabular-nums text-muted-foreground">
              <span>
                已练 <strong className="text-foreground">{daySummary.exerciseCount}</strong> 项
              </span>
              <span>
                有效组数 <strong className="text-foreground">{daySummary.totalSets}</strong> 组
              </span>
              <span>
                当日总容量{" "}
                <strong className="text-foreground">
                  {formatVolumeKg(daySummary.totalVolumeKg)} kg
                </strong>
              </span>
              {daySummary.prCount > 0 && (
                <span className="inline-flex items-center gap-1 font-sans font-semibold text-primary">
                  <Trophy className="size-3.5" aria-hidden />
                  {daySummary.prCount} 项新高
                </span>
              )}
            </div>
          )}
        </div>
      </section>

      {/* ────────────────────── 页签一：回家按动作打卡 ────────────────────── */}
      {activeTab === "checkin" && (
        <section className="space-y-4">
          {data.exercises.length === 0 ? (
            <WorkoutExerciseTemplates />
          ) : (
            <>
              {/* 轻量搜索 / 排序 / 归档工具条 */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative min-w-0 flex-1 sm:max-w-xs">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
                    aria-hidden
                  />
                  <Input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="筛选动作名称或备注…"
                    aria-label="筛选动作"
                    className="h-9 rounded-xl bg-card pl-8 text-xs"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {activeExercises.length > 1 && (
                    <Button
                      type="button"
                      variant={reordering ? "default" : "outline"}
                      size="sm"
                      onClick={() => {
                        setReordering((prev) => !prev);
                        setExpandedKey(null);
                      }}
                      className="h-9 rounded-xl text-xs"
                    >
                      <ArrowUpDown className="size-3.5" aria-hidden />
                      {reordering ? "完成排序" : "调整顺序"}
                    </Button>
                  )}

                  {archivedExercises.length > 0 && (
                    <Button
                      type="button"
                      variant={showArchived ? "secondary" : "outline"}
                      size="sm"
                      onClick={() => setShowArchived((prev) => !prev)}
                      className="h-9 rounded-xl text-xs"
                    >
                      <Archive className="size-3.5" aria-hidden />
                      已归档（{archivedExercises.length}）
                    </Button>
                  )}
                </div>
              </div>

              {/* 活跃动作扁平打卡列表 */}
              {filteredActiveExercises.length === 0 ? (
                <Card className="rounded-3xl">
                  <CardContent className="px-5 py-10 text-center">
                    <p className="text-sm font-medium">
                      {search.trim() ? "没有匹配的动作" : "当前在练动作清单为空"}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {search.trim()
                        ? "换个关键词试试，或直接新建这个动作。"
                        : "可以新建动作，或从已归档列表中恢复动作。"}
                    </p>
                  </CardContent>
                </Card>
              ) : (
                <div className="space-y-3">
                  {filteredActiveExercises.map((exercise, index) => {
                    const log = dayLogByExercise.get(exercise.id) ?? null;
                    const previousHint = data.previousByExercise[exercise.id] ?? null;
                    const expanded = expandedKey === exercise.id;
                    const isBusy = busyId === exercise.id;

                    return (
                      <div
                        key={exercise.id}
                        className={`rounded-2xl border bg-card p-4 transition-colors ${
                          log
                            ? "border-primary/30 shadow-[0_4px_18px_-14px_#315b4340]"
                            : "hover:border-primary/25"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex min-w-0 flex-1 items-start gap-3">
                            {/* 左侧打卡状态圆钮 */}
                            <motion.button
                              type="button"
                              whileTap={{ scale: 0.92 }}
                              transition={TAP_SPRING}
                              disabled={reordering || isBusy}
                              onClick={() => setExpandedKey(expanded ? null : exercise.id)}
                              aria-label={
                                log
                                  ? `编辑「${exercise.name}」当天打卡`
                                  : `展开「${exercise.name}」进行打卡`
                              }
                              aria-expanded={expanded}
                              className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full border transition-colors ${
                                log
                                  ? "border-primary bg-primary text-primary-foreground"
                                  : "border-input bg-background text-muted-foreground hover:border-primary hover:text-primary"
                              }`}
                            >
                              {log ? (
                                <Check className="size-4" aria-hidden />
                              ) : (
                                <Plus className="size-3.5" aria-hidden />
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
                                {exercise.note && (
                                  <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
                                    {exercise.note}
                                  </span>
                                )}
                                {log && (
                                  <WorkoutPrBadges
                                    comparison={log.comparison}
                                    showFirstBadge
                                  />
                                )}
                              </div>

                              {log ? (
                                <div className="space-y-1.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {log.sets.map((s, idx) => (
                                      <span
                                        key={idx}
                                        className="rounded-lg border bg-background px-2 py-0.5 font-mono text-xs tabular-nums text-foreground"
                                      >
                                        {formatKg(s.weightKg)}×{s.reps}
                                      </span>
                                    ))}
                                    <span className="ml-1 font-mono text-xs font-semibold tabular-nums text-foreground">
                                      容量 {formatVolumeKg(log.totalVolumeKg)} kg
                                    </span>
                                    <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                                      （最大 {formatKg(log.maxWeightKg)} kg · {log.setCount} 组）
                                    </span>
                                  </div>
                                  <WorkoutComparisonSummary
                                    comparison={log.comparison}
                                    compact
                                  />
                                  {log.note && (
                                    <p className="text-[11px] text-muted-foreground">
                                      备注：{log.note}
                                    </p>
                                  )}
                                </div>
                              ) : previousHint ? (
                                <p className="text-xs text-muted-foreground tabular-nums">
                                  上次（{previousHint.date.slice(5)}）：
                                  <span className="font-mono">
                                    {previousHint.setCount} 组 · 容量{" "}
                                    {formatVolumeKg(previousHint.totalVolumeKg)} kg · 最大{" "}
                                    {formatKg(previousHint.maxWeightKg)} kg
                                  </span>
                                </p>
                              ) : (
                                <p className="text-xs text-muted-foreground">
                                  尚未记录过该动作，点「打卡」建立首次基准
                                </p>
                              )}
                            </div>
                          </div>

                          {/* 右侧操作区 */}
                          <div className="flex shrink-0 items-center gap-1">
                            {reordering && !search.trim() ? (
                              <>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="icon"
                                  disabled={index === 0 || busyId !== null}
                                  onClick={() => void moveExercise(index, -1)}
                                  aria-label={`上移「${exercise.name}」`}
                                  className="size-8 rounded-lg"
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
                                  className="size-8 rounded-lg"
                                >
                                  <ArrowDown className="size-3.5" aria-hidden />
                                </Button>
                              </>
                            ) : (
                              <>
                                <Button
                                  type="button"
                                  variant={log ? "outline" : "default"}
                                  size="sm"
                                  disabled={isBusy}
                                  onClick={() =>
                                    setExpandedKey(expanded ? null : exercise.id)
                                  }
                                  className="h-8 rounded-xl px-3 text-xs"
                                >
                                  {expanded ? "收起" : log ? "编辑组数" : "打卡"}
                                </Button>
                                <Link
                                  href={exerciseDetailHref(exercise.id)}
                                  aria-label={`查看「${exercise.name}」单动作走势与详情`}
                                  title="单动作走势"
                                  className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary/70 hover:text-primary"
                                >
                                  <LineChart className="size-4" aria-hidden />
                                </Link>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setEditingExercise(exercise);
                                    setDialogOpen(true);
                                  }}
                                  aria-label={`修改动作「${exercise.name}」`}
                                  title="修改动作名称或备注"
                                  className="hidden size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary/70 hover:text-foreground sm:flex"
                                >
                                  <Pencil className="size-3.5" aria-hidden />
                                </button>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => void toggleArchive(exercise)}
                                  aria-label={`归档动作「${exercise.name}」`}
                                  title="归档动作（保留历史记录）"
                                  className="hidden size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-secondary/70 hover:text-foreground sm:flex"
                                >
                                  <Archive className="size-3.5" aria-hidden />
                                </button>
                                <InlineConfirmButton
                                  disabled={isBusy}
                                  onConfirm={() => removeExercise(exercise)}
                                  ariaLabel={`删除动作「${exercise.name}」`}
                                  confirmText="删动作"
                                  title="删除动作（历史打卡快照保留）"
                                  className="hidden size-8 items-center justify-center rounded-lg sm:flex"
                                />
                              </>
                            )}
                          </div>
                        </div>

                        {/* 窄屏动作管理微操作条（仅在展开时露出，保持列表清爽） */}
                        {expanded && (
                          <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t pt-2.5 sm:hidden">
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => {
                                setEditingExercise(exercise);
                                setDialogOpen(true);
                              }}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-muted-foreground hover:bg-secondary/60"
                            >
                              <Pencil className="size-3" aria-hidden />
                              编辑动作
                            </button>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => void toggleArchive(exercise)}
                              className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] text-muted-foreground hover:bg-secondary/60"
                            >
                              <Archive className="size-3" aria-hidden />
                              归档
                            </button>
                            <InlineConfirmButton
                              disabled={isBusy}
                              onConfirm={() => removeExercise(exercise)}
                              ariaLabel={`删除动作「${exercise.name}」`}
                              confirmText="确认删除动作"
                            />
                          </div>
                        )}

                        {expanded && (
                          <WorkoutSetEditor
                            key={`${exercise.id}-${data.date}-${log?.version ?? 0}`}
                            exerciseId={exercise.id}
                            exerciseName={exercise.name}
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
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* 已归档动作区 */}
              {showArchived && archivedExercises.length > 0 && (
                <div className="space-y-2.5 pt-2">
                  <p className="text-xs font-semibold text-muted-foreground">
                    已归档动作（可查看历史走势或随时恢复）
                  </p>
                  {archivedExercises.map((exercise) => {
                    const log = dayLogByExercise.get(exercise.id) ?? null;
                    const previousHint = data.previousByExercise[exercise.id] ?? null;
                    const expanded = expandedKey === exercise.id;
                    const isBusy = busyId === exercise.id;

                    return (
                      <div
                        key={exercise.id}
                        className="rounded-2xl border border-dashed bg-muted/25 p-4"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <Link
                                href={exerciseDetailHref(exercise.id)}
                                className="text-sm font-semibold text-foreground hover:text-primary"
                              >
                                {exercise.name}
                              </Link>
                              <span className="rounded-full border bg-background px-2 py-0.5 text-[10px] text-muted-foreground">
                                已归档
                              </span>
                            </div>
                            {log && (
                              <p className="font-mono text-xs text-muted-foreground tabular-nums">
                                当天已记：容量 {formatVolumeKg(log.totalVolumeKg)} kg ·{" "}
                                {log.setCount} 组
                              </p>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            {log && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => setExpandedKey(expanded ? null : exercise.id)}
                                className="h-8 rounded-lg text-xs"
                              >
                                {expanded ? "收起" : "编辑当天"}
                              </Button>
                            )}
                            <Link
                              href={exerciseDetailHref(exercise.id)}
                              className="inline-flex h-8 items-center gap-1 rounded-lg border bg-card px-2.5 text-xs text-muted-foreground hover:text-primary"
                            >
                              <LineChart className="size-3.5" aria-hidden />
                              走势
                            </Link>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={isBusy}
                              onClick={() => void toggleArchive(exercise)}
                              className="h-8 rounded-lg bg-card text-xs"
                            >
                              <ArchiveRestore className="size-3.5" aria-hidden />
                              恢复
                            </Button>
                            <InlineConfirmButton
                              disabled={isBusy}
                              onConfirm={() => removeExercise(exercise)}
                              ariaLabel={`删除已归档动作「${exercise.name}」`}
                              confirmText="删动作"
                            />
                          </div>
                        </div>

                        {expanded && log && (
                          <WorkoutSetEditor
                            key={`${exercise.id}-${data.date}-${log.version}`}
                            exerciseId={exercise.id}
                            exerciseName={exercise.name}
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
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

            </>
          )}

          {/* 当天关联到已删除或未展开归档动作的历史快照记录 */}
          {extraDayLogs.length > 0 && (
            <div className="space-y-2.5 pt-2">
              <p className="text-xs font-semibold text-muted-foreground">
                当日其他历史记录（对应动作已归档或已删除）
              </p>
              {extraDayLogs.map((log) => {
                const key = `log:${log.id}`;
                const expanded = expandedKey === key;
                return (
                  <div key={log.id} className="rounded-2xl border bg-card p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-1">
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
                            {log.exerciseId ? "已归档" : "动作已删除（保留快照）"}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {log.sets.map((s, idx) => (
                            <span
                              key={idx}
                              className="rounded-lg border bg-background px-2 py-0.5 font-mono text-xs tabular-nums"
                            >
                              {formatKg(s.weightKg)}×{s.reps}
                            </span>
                          ))}
                          <span className="font-mono text-xs font-semibold tabular-nums">
                            容量 {formatVolumeKg(log.totalVolumeKg)} kg
                          </span>
                        </div>
                      </div>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setExpandedKey(expanded ? null : key)}
                        className="h-8 rounded-lg text-xs"
                      >
                        {expanded ? "收起" : "编辑记录"}
                      </Button>
                    </div>

                    {expanded && (
                      <WorkoutSetEditor
                        key={`${log.id}-${log.version}`}
                        exerciseId={log.exerciseId}
                        exerciseName={log.exerciseName}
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
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* ────────────────────── 页签二：自然周复盘 ────────────────────── */}
      {activeTab === "weekly" && (
        <section className={`space-y-5 transition-opacity ${navPending ? "opacity-75" : ""}`}>
          {/* 自然周切换器 */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border bg-card px-4 py-3">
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

          {/* 周汇总 4 卡（均带较上周对比） */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="rounded-2xl">
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">本周训练天数</p>
                <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-foreground">
                  {weekCurrent.trainingDays} 天
                </p>
                <div className="mt-1">
                  <DeltaPill
                    text={
                      weekPrev.trainingDays === 0 && weekCurrent.trainingDays === 0
                        ? "上周无记录"
                        : `较上周 ${formatSignedInt(weekDaysDelta, "天")}`
                    }
                    positive={weekDaysDelta > 0}
                    negative={weekDaysDelta < 0}
                  />
                </div>
              </CardContent>
            </Card>

            <Card className="rounded-2xl">
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">有效组数 / 动作打卡</p>
                <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-foreground">
                  {weekCurrent.totalSets} 组
                </p>
                <div className="mt-1 flex items-center justify-between gap-2">
                  <DeltaPill
                    text={`较上周 ${formatSignedInt(weekSetsDelta, "组")}`}
                    positive={weekSetsDelta > 0}
                    negative={weekSetsDelta < 0}
                  />
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {weekCurrent.exerciseCheckins} 次打卡
                  </span>
                </div>
              </CardContent>
            </Card>

            <Card className="rounded-2xl">
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground">本周总容量</p>
                <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-foreground">
                  {formatVolumeKg(weekCurrent.totalVolumeKg)} kg
                </p>
                <div className="mt-1">
                  <DeltaPill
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
              </CardContent>
            </Card>

            <Card className="rounded-2xl">
              <CardContent className="p-4">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>本周刷新新高</span>
                  <Trophy className="size-4 text-primary" aria-hidden />
                </div>
                <p className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-foreground">
                  {weekCurrent.prCount} 项
                </p>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {weekCurrent.prCount > 0
                    ? "容量或最大重量突破该动作历史纪录"
                    : "首次记录作为基准，后续突破计入新高"}
                </p>
              </CardContent>
            </Card>
          </div>

          {/* 本周动作对比明细 */}
          {weekEntriesByDate.length === 0 ? (
            <Card className="rounded-3xl">
              <CardContent className="flex flex-col items-center px-6 py-12 text-center">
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
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {weekEntriesByDate.map((group) => (
                <Card key={group.date} className="rounded-3xl">
                  <CardContent className="p-5">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-3">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-bold text-foreground">
                          {group.date}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {formatDateCn(group.date)}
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
                          className="flex flex-col gap-2 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-start sm:justify-between"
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
                              <WorkoutPrBadges
                                comparison={entry.comparison}
                                showFirstBadge
                              />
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
                              <p className="text-xs text-muted-foreground">
                                备注：{entry.note}
                              </p>
                            )}
                          </div>

                          <div className="flex shrink-0 items-center justify-between gap-3 sm:flex-col sm:items-end sm:gap-1.5">
                            <div className="sm:text-right">
                              <p className="font-mono text-base font-bold tabular-nums text-foreground">
                                {formatVolumeKg(entry.totalVolumeKg)} kg
                              </p>
                              <p className="font-mono text-[11px] text-muted-foreground tabular-nums">
                                最大 {formatKg(entry.maxWeightKg)} kg · {entry.setCount} 组
                              </p>
                            </div>
                            {entry.exerciseId && (
                              <Link
                                href={exerciseDetailHref(entry.exerciseId)}
                                className="inline-flex items-center gap-1 rounded-lg border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:border-primary/40 hover:text-primary"
                              >
                                <LineChart className="size-3.5 text-primary" aria-hidden />
                                单动作详情
                              </Link>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </section>
      )}

      <WorkoutExerciseDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        editing={editingExercise}
      />
    </div>
  );
}
