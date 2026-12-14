"use client";

import { useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CheckCircle2,
  ExternalLink,
  Flame,
  LoaderCircle,
  RotateCcw,
  Search,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import {
  AdminNativeSelect,
  CopyTextButton,
} from "@/components/admin/admin-client-ui";
import {
  formatAdminDateTime,
  formatFoodCaptureSourceLabel,
  formatFoodSubmissionStatusLabel,
} from "@/components/admin/admin-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { FoodReferenceRow, FoodSubmissionRow } from "@/db/schema";
import { api, ApiError } from "@/lib/api-client";
import { RequestTimeoutError, withRequestTimeout } from "@/lib/request-timeout";
import { cn } from "@/lib/utils";

type SubmissionStatusFilter = "pending" | "approved" | "rejected" | "all";
type SubmissionSortMode = "popular" | "recent";

type SubmissionsFilterState = {
  status: SubmissionStatusFilter;
  sort: SubmissionSortMode;
  q: string;
};

function buildSubmissionsUrl(filters: SubmissionsFilterState, page = 1): string {
  const params = new URLSearchParams();
  if (filters.status !== "pending") params.set("status", filters.status);
  if (filters.sort !== "popular") params.set("sort", filters.sort);
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `/admin/food-submissions?${qs}` : "/admin/food-submissions";
}

function parseOptionalNumber(
  raw: string,
  min: number,
  max: number,
  label: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, value: null };
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < min || num > max) {
    return { ok: false, error: `${label}需在 ${min} 至 ${max} 之间。` };
  }
  return { ok: true, value: num };
}

function parseRequiredNumber(
  raw: string,
  min: number,
  max: number,
  label: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: `请填写${label}。` };
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < min || num > max) {
    return { ok: false, error: `${label}需在 ${min} 至 ${max} 之间。` };
  }
  return { ok: true, value: num };
}

export function AdminFoodSubmissionsManager({
  submissions,
  total,
  counts,
  initialFilters,
  timeZone,
  pagination,
}: {
  submissions: FoodSubmissionRow[];
  total: number;
  counts: { pending: number; approved: number; rejected: number };
  initialFilters: SubmissionsFilterState;
  timeZone: string;
  pagination?: React.ReactNode;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [keyword, setKeyword] = useState(initialFilters.q);
  const [sortMode, setSortMode] = useState(initialFilters.sort);

  // 审核并发布弹窗状态
  const [approveTarget, setApproveTarget] = useState<FoodSubmissionRow | null>(
    null,
  );
  const [appName, setAppName] = useState("");
  const [appBrand, setAppBrand] = useState("");
  const [appAliases, setAppAliases] = useState("");
  const [appCategory, setAppCategory] = useState("");
  const [appBarcode, setAppBarcode] = useState("");
  const [appFoodCode, setAppFoodCode] = useState("");
  const [appCalories, setAppCalories] = useState("");
  const [appProtein, setAppProtein] = useState("");
  const [appCarbs, setAppCarbs] = useState("");
  const [appFat, setAppFat] = useState("");
  const [appServingGrams, setAppServingGrams] = useState("");
  const [appServingUnit, setAppServingUnit] = useState("");
  const [appSodiumMg, setAppSodiumMg] = useState("");
  const [appFiber, setAppFiber] = useState("");
  const [appSugar, setAppSugar] = useState("");
  const [appBoost, setAppBoost] = useState("10");
  const [appNote, setAppNote] = useState("");
  const [appLoadingRef, setAppLoadingRef] = useState(false);
  const [appSubmitting, setAppSubmitting] = useState(false);
  const [appError, setAppError] = useState("");
  const appLockRef = useRef(false);
  const appLoadSeqRef = useRef(0);

  // 驳回弹窗状态
  const [rejectTarget, setRejectTarget] = useState<FoodSubmissionRow | null>(
    null,
  );
  const [rejectNote, setRejectNote] = useState("");
  const [rejectSubmitting, setRejectSubmitting] = useState(false);
  const [rejectError, setRejectError] = useState("");
  const rejectLockRef = useRef(false);

  const totalAll = counts.pending + counts.approved + counts.rejected;
  const statusTabs: Array<{
    key: SubmissionStatusFilter;
    label: string;
    count: number;
  }> = [
    { key: "pending", label: "待审核", count: counts.pending },
    { key: "approved", label: "已发布", count: counts.approved },
    { key: "rejected", label: "已驳回", count: counts.rejected },
    { key: "all", label: "全部", count: totalAll },
  ];

  const hasActiveFilters =
    initialFilters.q !== "" ||
    initialFilters.sort !== "popular" ||
    initialFilters.status !== "pending";

  function applyFilters(next: SubmissionsFilterState) {
    startTransition(() => {
      router.push(buildSubmissionsUrl(next, 1));
    });
  }

  async function openApproveModal(sub: FoodSubmissionRow) {
    const seq = ++appLoadSeqRef.current;
    setApproveTarget(sub);
    setAppName(sub.name);
    setAppBrand(sub.brand ?? "");
    setAppAliases("");
    setAppCategory("包装食品（社区精选）");
    setAppBarcode(sub.barcode ?? "");
    setAppFoodCode(sub.publishedFoodCode ?? "");
    setAppCalories(String(sub.calories));
    setAppProtein(String(sub.protein));
    setAppCarbs(String(sub.carbs));
    setAppFat(String(sub.fat));
    setAppServingGrams(sub.servingGrams !== null ? String(sub.servingGrams) : "");
    setAppServingUnit(sub.servingUnit ?? "");
    setAppSodiumMg(sub.sodiumMg !== null ? String(sub.sodiumMg) : "");
    setAppFiber(sub.dietaryFiber !== null ? String(sub.dietaryFiber) : "");
    setAppSugar(sub.sugar !== null ? String(sub.sugar) : "");
    setAppBoost("10");
    setAppNote(sub.reviewNote ?? "");
    setAppError("");

    if (!sub.publishedFoodCode) {
      setAppLoadingRef(false);
      return;
    }

    setAppLoadingRef(true);
    try {
      const res = await withRequestTimeout((signal) =>
        api<{ items: FoodReferenceRow[] }>(
          `/api/v1/admin/food-references?q=${encodeURIComponent(
            sub.publishedFoodCode!,
          )}&pageSize=20`,
          { signal },
        ),
      );
      if (appLoadSeqRef.current !== seq) return;
      const matched = res.items.find(
        (item) => item.foodCode === sub.publishedFoodCode,
      );
      if (matched) {
        setAppName(matched.name);
        if (
          sub.brand &&
          !matched.name.toLowerCase().includes(sub.brand.toLowerCase())
        ) {
          setAppBrand("");
        }
        setAppAliases(matched.aliases ?? "");
        setAppCategory(matched.category ?? "");
        setAppBarcode(matched.barcode ?? "");
        setAppFoodCode(matched.foodCode);
        if (matched.calories !== null) setAppCalories(String(matched.calories));
        if (matched.protein !== null) setAppProtein(String(matched.protein));
        if (matched.carbs !== null) setAppCarbs(String(matched.carbs));
        if (matched.fat !== null) setAppFat(String(matched.fat));
        setAppServingGrams(
          matched.servingGrams !== null ? String(matched.servingGrams) : "",
        );
        setAppServingUnit(matched.servingUnit ?? "");
        setAppSodiumMg(
          matched.sodiumMg !== null ? String(matched.sodiumMg) : "",
        );
        setAppFiber(
          matched.dietaryFiber !== null ? String(matched.dietaryFiber) : "",
        );
        setAppSugar(matched.sugar !== null ? String(matched.sugar) : "");
        setAppBoost(String(matched.searchBoost));
      }
    } catch {
      if (appLoadSeqRef.current === seq) {
        setAppError(
          "未能拉取参考库中已发布的最新字段，当前展示为原始上报快照，请核对后再提交。",
        );
      }
    } finally {
      if (appLoadSeqRef.current === seq) {
        setAppLoadingRef(false);
      }
    }
  }

  function openRejectModal(sub: FoodSubmissionRow) {
    setRejectTarget(sub);
    setRejectNote(sub.reviewNote ?? "");
    setRejectError("");
  }

  async function handleApproveSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!approveTarget || appLockRef.current || appLoadingRef) return;

    const cleanName = appName.trim();
    if (!cleanName || cleanName.length > 100) {
      setAppError("食物名称不能为空且不超过 100 字。");
      return;
    }

    const cal = parseRequiredNumber(appCalories, 0, 2000, "每 100g 热量");
    if (!cal.ok) return setAppError(cal.error);
    const pro = parseRequiredNumber(appProtein, 0, 200, "每 100g 蛋白质");
    if (!pro.ok) return setAppError(pro.error);
    const carb = parseRequiredNumber(appCarbs, 0, 200, "每 100g 碳水");
    if (!carb.ok) return setAppError(carb.error);
    const fat = parseRequiredNumber(appFat, 0, 200, "每 100g 脂肪");
    if (!fat.ok) return setAppError(fat.error);

    const servingG = parseOptionalNumber(appServingGrams, 1, 5000, "单份克数");
    if (!servingG.ok) return setAppError(servingG.error);
    if (appServingUnit.trim() && servingG.value === null) {
      setAppError("填写单份量词时请同时填写单份克数（1–5000g）。");
      return;
    }
    const sodium = parseOptionalNumber(appSodiumMg, 0, 100000, "每 100g 钠含量");
    if (!sodium.ok) return setAppError(sodium.error);
    const fiber = parseOptionalNumber(appFiber, 0, 100, "每 100g 膳食纤维");
    if (!fiber.ok) return setAppError(fiber.error);
    const sugar = parseOptionalNumber(appSugar, 0, 200, "每 100g 糖");
    if (!sugar.ok) return setAppError(sugar.error);

    const boostNum = Number.parseInt(appBoost.trim(), 10);
    if (
      !Number.isFinite(boostNum) ||
      boostNum < -100 ||
      boostNum > 200 ||
      String(boostNum) !== appBoost.trim()
    ) {
      setAppError("搜索排序加权需为 -100 至 200 之间的整数。");
      return;
    }

    const cleanFoodCode = appFoodCode.trim();
    if (cleanFoodCode && !/^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/.test(cleanFoodCode)) {
      setAppError(
        "参考库编码仅允许 2–32 位字母、数字、下划线或连字符，且以字母或数字开头。",
      );
      return;
    }

    const payload: Record<string, unknown> = {
      name: cleanName,
      brand: appBrand.trim() || null,
      aliases: appAliases.trim() || null,
      category: appCategory.trim() || null,
      barcode: appBarcode.trim() || null,
      calories: cal.value,
      protein: pro.value,
      carbs: carb.value,
      fat: fat.value,
      servingGrams: servingG.value,
      servingUnit: appServingUnit.trim() || null,
      sodiumMg: sodium.value,
      dietaryFiber: fiber.value,
      sugar: sugar.value,
      searchBoost: boostNum,
      reviewNote: appNote.trim() || null,
    };
    if (cleanFoodCode) payload.foodCode = cleanFoodCode;

    appLockRef.current = true;
    setAppSubmitting(true);
    setAppError("");

    try {
      const res = await withRequestTimeout((signal) =>
        api<{ referenceFood: { foodCode: string; name: string } }>(
          `/api/v1/admin/food-submissions/${encodeURIComponent(
            approveTarget.id,
          )}/approve`,
          {
            method: "POST",
            body: JSON.stringify(payload),
            signal,
          },
        ),
      );
      toast.success(
        `已发布入公共食物参考库：${res.referenceFood.name}（${res.referenceFood.foodCode}）`,
      );
      setApproveTarget(null);
      router.refresh();
    } catch (err) {
      setAppError(
        err instanceof RequestTimeoutError
          ? "请求超过 15 秒未确认结果，请先刷新列表核对发布状态。"
          : err instanceof ApiError
            ? err.message
            : "审核发布失败，请检查网络后重试。",
      );
    } finally {
      appLockRef.current = false;
      setAppSubmitting(false);
    }
  }

  async function handleRejectSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!rejectTarget || rejectLockRef.current) return;

    rejectLockRef.current = true;
    setRejectSubmitting(true);
    setRejectError("");

    try {
      await withRequestTimeout((signal) =>
        api(
          `/api/v1/admin/food-submissions/${encodeURIComponent(
            rejectTarget.id,
          )}/reject`,
          {
            method: "POST",
            body: JSON.stringify({
              reviewNote: rejectNote.trim() || null,
            }),
            signal,
          },
        ),
      );
      toast.success(`已驳回候选食物「${rejectTarget.name}」并锁定去重键`);
      setRejectTarget(null);
      router.refresh();
    } catch (err) {
      setRejectError(
        err instanceof RequestTimeoutError
          ? "请求超过 15 秒未确认结果，请刷新列表核对状态。"
          : err instanceof ApiError
            ? err.message
            : "驳回操作失败，请稍后重试。",
      );
    } finally {
      rejectLockRef.current = false;
      setRejectSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* 顶部状态计数 Tab + 搜索排序工具栏 */}
      <div className="space-y-3 rounded-2xl border bg-card p-4">
        <div
          role="group"
          aria-label="审核状态筛选"
          className="flex flex-wrap items-center gap-2"
        >
          {statusTabs.map((tab) => {
            const active = initialFilters.status === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                disabled={isPending}
                aria-pressed={active}
                onClick={() =>
                  applyFilters({
                    status: tab.key,
                    sort: sortMode,
                    q: keyword,
                  })
                }
                className={cn(
                  "inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                  active
                    ? "border-primary bg-primary text-primary-foreground shadow-xs"
                    : "bg-muted/35 text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <span>{tab.label}</span>
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 font-mono text-[11px] tabular-nums",
                    active
                      ? "bg-white/20 text-primary-foreground"
                      : "bg-card text-foreground",
                  )}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            applyFilters({
              status: initialFilters.status,
              sort: sortMode,
              q: keyword,
            });
          }}
          className="flex flex-col gap-3 sm:flex-row sm:items-end"
        >
          <div className="min-w-0 flex-1 space-y-1.5">
            <Label htmlFor="sub-q" className="text-xs text-muted-foreground">
              关键词搜索
            </Label>
            <div className="relative">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                id="sub-q"
                type="search"
                maxLength={120}
                placeholder="匹配食物名称、品牌、商品条码或去重键…"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                className="h-10 pl-9"
              />
            </div>
          </div>

          <div className="space-y-1.5 sm:w-48">
            <Label htmlFor="sub-sort" className="text-xs text-muted-foreground">
              排序策略
            </Label>
            <AdminNativeSelect
              id="sub-sort"
              value={sortMode}
              onChange={(e) => {
                const next = e.target.value as SubmissionSortMode;
                setSortMode(next);
                applyFilters({
                  status: initialFilters.status,
                  sort: next,
                  q: keyword,
                });
              }}
            >
              <option value="popular">热度优先（提交次数降序）</option>
              <option value="recent">最近更新时间降序</option>
            </AdminNativeSelect>
          </div>

          <div className="flex items-center gap-2">
            <Button type="submit" disabled={isPending} className="h-10 px-4">
              {isPending ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden />
              ) : (
                <Search className="size-4" aria-hidden />
              )}
              <span>查询</span>
            </Button>
            {hasActiveFilters && (
              <Button
                type="button"
                variant="outline"
                disabled={isPending}
                onClick={() => {
                  setKeyword("");
                  setSortMode("popular");
                  applyFilters({ status: "pending", sort: "popular", q: "" });
                }}
                className="h-10 gap-1.5"
              >
                <RotateCcw className="size-3.5" aria-hidden />
                <span>重置</span>
              </Button>
            )}
          </div>
        </form>
      </div>

      {/* 众包候选池表格 */}
      <div className="overflow-hidden rounded-2xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/35 hover:bg-muted/35">
              <TableHead className="px-4">候选食物 / 品牌 / 条码</TableHead>
              <TableHead>来源与上报热度</TableHead>
              <TableHead>每 100g 营养值</TableHead>
              <TableHead>审核状态</TableHead>
              <TableHead>最近更新</TableHead>
              <TableHead className="px-4 text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {submissions.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={6}
                  className="py-12 text-center text-sm text-muted-foreground"
                >
                  {total === 0 && initialFilters.status === "pending" && !initialFilters.q
                    ? "太棒了，当前待审队列已全部清零。"
                    : "没有找到符合当前筛选条件的众包食物记录。"}
                </TableCell>
              </TableRow>
            ) : (
              submissions.map((sub) => (
                <TableRow key={sub.id}>
                  <TableCell className="px-4 py-3">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-foreground">
                          {sub.name}
                        </span>
                        {sub.brand && (
                          <Badge variant="outline" className="text-[11px]">
                            {sub.brand}
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-muted-foreground">
                        {sub.barcode ? (
                          <span className="inline-flex items-center gap-1">
                            条码: {sub.barcode}
                            <CopyTextButton
                              text={sub.barcode}
                              label={`复制条码 ${sub.barcode}`}
                              copiedMessage="条码已复制"
                            />
                          </span>
                        ) : (
                          <span>无条码</span>
                        )}
                        <span>·</span>
                        <span className="max-w-44 truncate" title={sub.dedupeKey}>
                          {sub.dedupeKey}
                        </span>
                      </div>
                    </div>
                  </TableCell>

                  <TableCell className="py-3 text-xs">
                    <div className="space-y-1">
                      <Badge variant="secondary" className="text-[11px]">
                        {formatFoodCaptureSourceLabel(sub.captureSource)}
                      </Badge>
                      <div className="flex items-center gap-1 font-medium tabular-nums">
                        <Flame className="size-3.5 text-primary" aria-hidden />
                        <span>聚合 {sub.submitCount} 次</span>
                      </div>
                    </div>
                  </TableCell>

                  <TableCell className="py-3 text-xs tabular-nums">
                    <div className="font-medium text-foreground">
                      {Math.round(sub.calories)} kcal
                    </div>
                    <div className="mt-0.5 text-muted-foreground">
                      蛋白 {sub.protein}g · 碳水 {sub.carbs}g · 脂肪 {sub.fat}g
                    </div>
                    {sub.servingGrams && (
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        单份：{sub.servingGrams}g
                        {sub.servingUnit ? ` / ${sub.servingUnit}` : ""}
                      </div>
                    )}
                  </TableCell>

                  <TableCell className="py-3 text-xs">
                    <div className="space-y-1">
                      <Badge
                        variant={
                          sub.status === "approved"
                            ? "default"
                            : sub.status === "rejected"
                              ? "destructive"
                              : "outline"
                        }
                      >
                        {formatFoodSubmissionStatusLabel(sub.status)}
                      </Badge>
                      {sub.publishedFoodCode && (
                        <div>
                          <Link
                            href={`/admin/food-references?q=${encodeURIComponent(
                              sub.publishedFoodCode,
                            )}`}
                            className="inline-flex items-center gap-1 font-mono text-[11px] text-primary hover:underline"
                          >
                            <span>{sub.publishedFoodCode}</span>
                            <ExternalLink className="size-3" aria-hidden />
                          </Link>
                        </div>
                      )}
                      {sub.reviewNote && (
                        <p
                          className="max-w-40 truncate text-[11px] text-muted-foreground"
                          title={sub.reviewNote}
                        >
                          备注：{sub.reviewNote}
                        </p>
                      )}
                    </div>
                  </TableCell>

                  <TableCell className="py-3 font-mono text-xs text-muted-foreground">
                    {formatAdminDateTime(
                      sub.updatedAt instanceof Date
                        ? sub.updatedAt.toISOString()
                        : String(sub.updatedAt),
                      timeZone,
                    )}
                  </TableCell>

                  <TableCell className="px-4 py-3 text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <Button
                        type="button"
                        variant={
                          sub.status === "pending" ? "default" : "outline"
                        }
                        size="xs"
                        onClick={() => void openApproveModal(sub)}
                      >
                        <CheckCircle2 className="size-3.5" aria-hidden />
                        <span>
                          {sub.status === "approved" ? "更新发布" : "审核发布"}
                        </span>
                      </Button>
                      {sub.status !== "rejected" && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="text-destructive hover:text-destructive"
                          onClick={() => openRejectModal(sub)}
                        >
                          <XCircle className="size-3.5" aria-hidden />
                          <span>驳回</span>
                        </Button>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        {pagination}
      </div>

      {/* 审核并微调发布入库弹窗 */}
      <Dialog
        open={Boolean(approveTarget)}
        onOpenChange={(open) => {
          if (!open && !appSubmitting) {
            appLoadSeqRef.current += 1;
            setAppLoadingRef(false);
            setApproveTarget(null);
          }
        }}
      >
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>审核并发布至公共食物参考库</DialogTitle>
            <DialogDescription>
              来源：{formatFoodCaptureSourceLabel(approveTarget?.captureSource ?? "")} ·
              累计上报 {approveTarget?.submitCount ?? 1} 次。确认后将以{" "}
              <code>community</code> 来源写入全体用户共享参考库。
            </DialogDescription>
          </DialogHeader>

          {appLoadingRef && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-xl border bg-muted/35 px-3 py-2 text-xs text-muted-foreground"
            >
              <LoaderCircle className="size-3.5 animate-spin text-primary" aria-hidden />
              <span>正在同步参考库中已发布的最新字段…</span>
            </div>
          )}

          {approveTarget?.ingredients && (
            <div className="rounded-xl border bg-muted/35 p-3 text-xs">
              <p className="font-medium text-foreground">原始上报配料表快照</p>
              <p className="mt-1 leading-5 break-words text-muted-foreground">
                {approveTarget.ingredients}
              </p>
            </div>
          )}

          <form onSubmit={handleApproveSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="app-name">食物名称（必填）</Label>
                <Input
                  id="app-name"
                  maxLength={100}
                  required
                  disabled={appSubmitting}
                  value={appName}
                  onChange={(e) => setAppName(e.target.value)}
                  className="h-10"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="app-brand">品牌（选填，发布时自动前置组合）</Label>
                <Input
                  id="app-brand"
                  maxLength={100}
                  disabled={appSubmitting}
                  placeholder="如：盒马、山姆"
                  value={appBrand}
                  onChange={(e) => setAppBrand(e.target.value)}
                  className="h-10"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="app-aliases">检索别名（选填，逗号分隔）</Label>
                <Input
                  id="app-aliases"
                  maxLength={255}
                  disabled={appSubmitting}
                  placeholder="方便用户搜简称命中"
                  value={appAliases}
                  onChange={(e) => setAppAliases(e.target.value)}
                  className="h-10"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="app-category">食物分类</Label>
                <Input
                  id="app-category"
                  maxLength={100}
                  disabled={appSubmitting}
                  value={appCategory}
                  onChange={(e) => setAppCategory(e.target.value)}
                  className="h-10"
                />
              </div>
            </div>

            <div className="rounded-xl border bg-muted/25 p-3">
              <p className="mb-2.5 text-xs font-medium text-foreground">
                每 100g 可食部核心营养素（必填）
              </p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="space-y-1">
                  <Label htmlFor="app-cal" className="text-xs">
                    热量 (kcal)
                  </Label>
                  <Input
                    id="app-cal"
                    type="number"
                    step="0.1"
                    min={0}
                    max={2000}
                    required
                    disabled={appSubmitting}
                    value={appCalories}
                    onChange={(e) => setAppCalories(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="app-pro" className="text-xs">
                    蛋白质 (g)
                  </Label>
                  <Input
                    id="app-pro"
                    type="number"
                    step="0.1"
                    min={0}
                    max={200}
                    required
                    disabled={appSubmitting}
                    value={appProtein}
                    onChange={(e) => setAppProtein(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="app-carb" className="text-xs">
                    碳水 (g)
                  </Label>
                  <Input
                    id="app-carb"
                    type="number"
                    step="0.1"
                    min={0}
                    max={200}
                    required
                    disabled={appSubmitting}
                    value={appCarbs}
                    onChange={(e) => setAppCarbs(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="app-fat" className="text-xs">
                    脂肪 (g)
                  </Label>
                  <Input
                    id="app-fat"
                    type="number"
                    step="0.1"
                    min={0}
                    max={200}
                    required
                    disabled={appSubmitting}
                    value={appFat}
                    onChange={(e) => setAppFat(e.target.value)}
                    className="h-9"
                  />
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5">
                <div className="space-y-1">
                  <Label htmlFor="app-sg" className="text-xs text-muted-foreground">
                    单份克数 (g)
                  </Label>
                  <Input
                    id="app-sg"
                    type="number"
                    step="0.1"
                    min={1}
                    max={5000}
                    disabled={appSubmitting}
                    value={appServingGrams}
                    onChange={(e) => setAppServingGrams(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="app-su" className="text-xs text-muted-foreground">
                    单份量词
                  </Label>
                  <Input
                    id="app-su"
                    maxLength={16}
                    placeholder="袋/瓶/块"
                    disabled={appSubmitting}
                    value={appServingUnit}
                    onChange={(e) => setAppServingUnit(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="app-na" className="text-xs text-muted-foreground">
                    钠 (mg)
                  </Label>
                  <Input
                    id="app-na"
                    type="number"
                    step="0.1"
                    min={0}
                    max={100000}
                    disabled={appSubmitting}
                    value={appSodiumMg}
                    onChange={(e) => setAppSodiumMg(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="app-fb" className="text-xs text-muted-foreground">
                    膳食纤维 (g)
                  </Label>
                  <Input
                    id="app-fb"
                    type="number"
                    step="0.1"
                    min={0}
                    max={100}
                    disabled={appSubmitting}
                    value={appFiber}
                    onChange={(e) => setAppFiber(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="app-sg-sugar" className="text-xs text-muted-foreground">
                    糖 (g)
                  </Label>
                  <Input
                    id="app-sg-sugar"
                    type="number"
                    step="0.1"
                    min={0}
                    max={200}
                    disabled={appSubmitting}
                    value={appSugar}
                    onChange={(e) => setAppSugar(e.target.value)}
                    className="h-9"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="app-barcode">商品条码（选填）</Label>
                <Input
                  id="app-barcode"
                  maxLength={32}
                  disabled={appSubmitting}
                  value={appBarcode}
                  onChange={(e) => setAppBarcode(e.target.value)}
                  className="h-10 font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="app-boost">搜索排序加权（-100~200）</Label>
                <Input
                  id="app-boost"
                  type="number"
                  min={-100}
                  max={200}
                  required
                  disabled={appSubmitting}
                  value={appBoost}
                  onChange={(e) => setAppBoost(e.target.value)}
                  className="h-10"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="app-code">编码（留空自动生成）</Label>
                <Input
                  id="app-code"
                  maxLength={32}
                  disabled={appSubmitting}
                  placeholder="COMM_..."
                  value={appFoodCode}
                  onChange={(e) => setAppFoodCode(e.target.value)}
                  className="h-10 font-mono"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="app-note">审核备注（选填）</Label>
              <Input
                id="app-note"
                maxLength={255}
                disabled={appSubmitting}
                placeholder="例如：已核对官方包装营养成分表"
                value={appNote}
                onChange={(e) => setAppNote(e.target.value)}
                className="h-10"
              />
            </div>

            {appError && (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {appError}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={appSubmitting}
                onClick={() => setApproveTarget(null)}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={appSubmitting || appLoadingRef}
              >
                {appSubmitting && (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                )}
                <span>确认发布入库</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 驳回脏数据弹窗 */}
      <Dialog
        open={Boolean(rejectTarget)}
        onOpenChange={(open) => {
          if (!open && !rejectSubmitting) setRejectTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-destructive">
              驳回候选食物 · {rejectTarget?.name}
            </DialogTitle>
            <DialogDescription>
              驳回后将保留去重键{" "}
              <code className="break-all">{rejectTarget?.dedupeKey}</code>
              ，防止后续同款异常或脏数据反复进入待审核队列。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleRejectSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="reject-note">驳回原因备注（建议填写）</Label>
              <Textarea
                id="reject-note"
                maxLength={255}
                rows={2}
                disabled={rejectSubmitting}
                placeholder="例如：营养成分数值明显失真、非食品条目…"
                value={rejectNote}
                onChange={(e) => setRejectNote(e.target.value)}
              />
            </div>

            {rejectError && (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {rejectError}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={rejectSubmitting}
                onClick={() => setRejectTarget(null)}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={rejectSubmitting}
              >
                {rejectSubmitting && (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                )}
                <span>确认驳回</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
