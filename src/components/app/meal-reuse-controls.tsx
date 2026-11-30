"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Copy, History, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import type { MealEntry } from "@/db/schema";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api, ApiError } from "@/lib/api-client";
import { formatDateCn } from "@/lib/date";
import {
  filterReusableMeals,
  formatQuickReuseTitle,
  formatRelativeMealDate,
  summarizeMealItems,
  type MealReuseFilter,
  type RecentMealGroup,
} from "@/lib/meal-reuse";
import { round1, type MealType } from "@/lib/nutrition";
import { withRequestTimeout } from "@/lib/request-timeout";
import { MEAL_STYLES } from "./meal-styles";

type UncertainCopyAttempt = {
  requestId: string;
  source: RecentMealGroup;
  message: string;
};

export function mealSourceKey(source: Pick<RecentMealGroup, "date" | "mealType">): string {
  return `${source.date}:${source.mealType}`;
}

/**
 * 复用历史餐次的状态与幂等请求 Hook：
 * - 单次点击直接写入，直到餐卡刷新完成才恢复复用入口；
 * - 明确 4xx 错误展示原因并同步刷新陈旧列表；
 * - 网络超时或 5xx 保留原 requestId，允许用户原地安全重试而不重复写入。
 */
export function useMealReuse({
  date,
  today,
  mealType,
  mealLabel,
}: {
  date: string;
  today: string;
  mealType: MealType;
  mealLabel: string;
}) {
  const router = useRouter();
  const mountedRef = useRef(true);
  const busyRef = useRef(false);
  const [refreshing, startRefresh] = useTransition();
  const [copyingKey, setCopyingKey] = useState<string | null>(null);
  const [actionError, setActionError] = useState("");
  const [uncertainAttempt, setUncertainAttempt] = useState<UncertainCopyAttempt | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  function refreshMeal() {
    startRefresh(() => router.refresh());
  }

  async function submitCopy(
    source: RecentMealGroup,
    requestId: string,
    onSuccess?: () => void,
  ): Promise<boolean> {
    if (busyRef.current || refreshing) return false;
    const key = mealSourceKey(source);
    busyRef.current = true;
    setCopyingKey(key);
    setActionError("");

    try {
      const result = await withRequestTimeout((signal) =>
        api<{ entries: MealEntry[] }>("/api/v1/meals/copy", {
          method: "POST",
          signal,
          body: JSON.stringify({
            requestId,
            date,
            mealType,
            sourceDate: source.date,
            sourceMealType: source.mealType,
          }),
        }),
      );
      if (!Array.isArray(result.entries) || result.entries.length === 0) {
        throw new Error("复用结果尚未确认");
      }
      if (!mountedRef.current) {
        router.refresh();
        return true;
      }
      setUncertainAttempt(null);
      setActionError("");
      const totalCalories = Math.round(
        result.entries.reduce((sum, entry) => sum + entry.calories, 0),
      );
      const sourceTitle = formatQuickReuseTitle(source, today);
      const targetSuffix = source.mealType === mealType ? "" : `到${mealLabel}`;
      toast.success(
        `已${sourceTitle}${targetSuffix}（${result.entries.length} 项 · ${totalCalories} kcal）`,
      );
      onSuccess?.();
      refreshMeal();
      return true;
    } catch (error) {
      if (!mountedRef.current) return false;
      if (error instanceof ApiError && error.status < 500) {
        setActionError(error.message);
        toast.error(error.message);
        if (error.status === 404 || error.status === 409) {
          setUncertainAttempt(null);
          refreshMeal();
        }
        return false;
      }
      const message = "复用结果待确认。可刷新查看餐卡，或用原编号重试确认。";
      setUncertainAttempt({ requestId, source, message });
      toast.error(message);
      return false;
    } finally {
      busyRef.current = false;
      if (mountedRef.current) {
        setCopyingKey(null);
      }
    }
  }

  function copyMeal(source: RecentMealGroup, onSuccess?: () => void) {
    if (uncertainAttempt) return Promise.resolve(false);
    return submitCopy(source, crypto.randomUUID(), onSuccess);
  }

  function retryUncertain(onSuccess?: () => void) {
    if (!uncertainAttempt) return Promise.resolve(false);
    return submitCopy(uncertainAttempt.source, uncertainAttempt.requestId, onSuccess);
  }

  return {
    busy: copyingKey !== null || refreshing,
    copyingKey,
    actionError,
    uncertainAttempt,
    clearError: () => setActionError(""),
    copyMeal,
    retryUncertain,
    refreshToVerify: refreshMeal,
  };
}

export function MealReuseUncertainBanner({
  attempt,
  copying,
  onRetry,
  onRefresh,
}: {
  attempt: UncertainCopyAttempt | null;
  copying: boolean;
  onRetry: () => void;
  onRefresh: () => void;
}) {
  if (!attempt) return null;
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs"
    >
      <p className="text-foreground">{attempt.message}</p>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          disabled={copying}
          onClick={onRetry}
          className="inline-flex items-center gap-1 rounded-lg bg-primary px-2.5 py-1 font-medium text-primary-foreground transition-opacity disabled:opacity-50"
        >
          {copying ? (
            <Loader2 className="size-3 animate-spin" aria-hidden />
          ) : (
            <RotateCcw className="size-3" aria-hidden />
          )}
          用原编号重试
        </button>
        <button
          type="button"
          disabled={copying}
          onClick={onRefresh}
          className="rounded-lg border bg-background px-2.5 py-1 font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
        >
          刷新核对
        </button>
      </div>
    </div>
  );
}

/** 空餐卡内的“复用最近一次同餐次”一键捷径条。 */
export function MealQuickReuseCard({
  source,
  today,
  totalReusableCount,
  copying,
  disabled,
  onCopy,
  onOpenHistory,
}: {
  source: RecentMealGroup;
  today: string;
  totalReusableCount: number;
  copying: boolean;
  disabled: boolean;
  onCopy: () => void;
  onOpenHistory: () => void;
}) {
  const title = formatQuickReuseTitle(source, today);
  const summary = summarizeMealItems(source.items, 3);

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-primary/25 bg-secondary/45 p-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-foreground">
            <History className="size-3.5 shrink-0 text-primary" aria-hidden />
            {title}
          </span>
          <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
            {source.itemCount} 项 · {Math.round(source.totals.calories)} kcal
          </span>
        </div>
        <p className="truncate text-xs text-muted-foreground" title={summary}>
          {summary}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        {totalReusableCount > 1 && (
          <button
            type="button"
            disabled={disabled}
            onClick={onOpenHistory}
            className="min-h-8 rounded-lg border bg-background px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-45"
          >
            选其他
          </button>
        )}
        <button
          type="button"
          disabled={disabled}
          onClick={onCopy}
          className="inline-flex min-h-8 items-center gap-1 rounded-lg bg-primary px-3 py-1 text-xs font-medium text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
        >
          {copying ? (
            <>
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              复用中…
            </>
          ) : (
            <>
              <Copy className="size-3.5" aria-hidden />
              一键复用
            </>
          )}
        </button>
      </div>
    </div>
  );
}

/** 复用近 14 天历史餐次弹窗（同餐次 / 全部餐次筛选，点一下整餐入账）。 */
export function MealHistoryReuseDialog({
  open,
  onOpenChange,
  date,
  today,
  mealType,
  mealLabel,
  recentMeals,
  reuse,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  date: string;
  today: string;
  mealType: MealType;
  mealLabel: string;
  recentMeals: RecentMealGroup[];
  reuse: ReturnType<typeof useMealReuse>;
}) {
  const [selectedFilter, setSelectedFilter] = useState<MealReuseFilter | null>(null);

  const sameMeals = filterReusableMeals(recentMeals, date, mealType, "same");
  const allMeals = filterReusableMeals(recentMeals, date, mealType, "all");
  const activeFilter: MealReuseFilter =
    selectedFilter ?? (sameMeals.length > 0 ? "same" : "all");
  const visibleMeals = activeFilter === "same" ? sameMeals : allMeals;
  const busy = reuse.busy;

  function closeDialog() {
    setSelectedFilter(null);
    reuse.clearError();
    onOpenChange(false);
  }

  function handleOpenChange(next: boolean) {
    if (!next && busy) return;
    if (!next) {
      closeDialog();
      return;
    }
    onOpenChange(true);
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[85svh] overflow-y-auto rounded-2xl sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>复用历史到{mealLabel}</DialogTitle>
          <DialogDescription>
            点选近 14 天内的任意一餐，一键记入 {formatDateCn(date)} {mealLabel}（沿用原营养基准，不复制餐照）。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {/* 同餐次 / 全部餐次筛选 */}
          <div
            role="tablist"
            aria-label="历史餐次筛选"
            className="grid grid-cols-2 gap-1 rounded-xl border bg-background p-1 text-xs"
          >
            {(
              [
                { id: "same", label: `同餐次 (${sameMeals.length})` },
                { id: "all", label: `全部餐次 (${allMeals.length})` },
              ] as const
            ).map((tab) => {
              const active = activeFilter === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={busy}
                  onClick={() => setSelectedFilter(tab.id)}
                  className={`min-h-8 rounded-lg px-3 py-1.5 font-medium transition-colors disabled:opacity-50 ${
                    active
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          <MealReuseUncertainBanner
            attempt={reuse.uncertainAttempt}
            copying={busy}
            onRetry={() => void reuse.retryUncertain(closeDialog)}
            onRefresh={() => {
              reuse.refreshToVerify();
              closeDialog();
            }}
          />

          {reuse.actionError && !reuse.uncertainAttempt && (
            <p
              role="alert"
              className="rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
            >
              {reuse.actionError}
            </p>
          )}

          {visibleMeals.length === 0 ? (
            <div className="rounded-xl border border-dashed px-4 py-8 text-center text-xs text-muted-foreground">
              {activeFilter === "same" && allMeals.length > 0 ? (
                <div className="space-y-2">
                  <p>近 14 天内还没有其他{mealLabel}记录。</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => setSelectedFilter("all")}
                  >
                    查看全部餐次 ({allMeals.length})
                  </Button>
                </div>
              ) : (
                <p>近 14 天内暂无可复用的历史餐次记录。</p>
              )}
            </div>
          ) : (
            <ul className="space-y-2">
              {visibleMeals.map((item) => {
                const key = mealSourceKey(item);
                const isThisBusy = reuse.copyingKey === key;
                const style = MEAL_STYLES[item.mealType];
                const relativeDate = formatRelativeMealDate(item.date, today);
                const summary = summarizeMealItems(item.items, 4);

                return (
                  <li key={key}>
                    <button
                      type="button"
                      disabled={busy || reuse.uncertainAttempt !== null}
                      onClick={() => void reuse.copyMeal(item, closeDialog)}
                      className="flex w-full flex-col gap-1.5 rounded-xl border bg-background p-3 text-left transition-colors hover:border-primary/50 hover:bg-secondary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-foreground">
                            {relativeDate}
                          </span>
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${style.chip}`}
                          >
                            {item.label}
                          </span>
                          <span className="font-mono text-[11px] text-muted-foreground">
                            {item.itemCount} 项
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold tabular-nums text-primary">
                            {Math.round(item.totals.calories)} kcal
                          </span>
                          <span className="inline-flex items-center gap-1 rounded-md border bg-card px-2 py-0.5 text-[11px] font-medium text-foreground">
                            {isThisBusy ? (
                              <>
                                <Loader2 className="size-3 animate-spin" aria-hidden />
                                记入中…
                              </>
                            ) : (
                              <>
                                <Copy className="size-3" aria-hidden />
                                复用
                              </>
                            )}
                          </span>
                        </div>
                      </div>

                      <p className="text-xs leading-5 text-foreground/90">{summary}</p>

                      <p className="font-mono text-[11px] tabular-nums text-muted-foreground">
                        P:{round1(item.totals.protein)}g · C:{round1(item.totals.carbs)}g · F:
                        {round1(item.totals.fat)}g
                      </p>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
