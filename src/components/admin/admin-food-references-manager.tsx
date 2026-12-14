"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  AdminNativeSelect,
  CopyTextButton,
} from "@/components/admin/admin-client-ui";
import { formatFoodReferenceSourceLabel } from "@/components/admin/admin-format";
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
import type { FoodReferenceRow } from "@/db/schema";
import { api, ApiError } from "@/lib/api-client";
import { RequestTimeoutError, withRequestTimeout } from "@/lib/request-timeout";
import { cn } from "@/lib/utils";

type ReferenceSourceFilter = "all" | "curated" | "community" | "cfcd";
type ReferenceSortMode = "recent" | "boost" | "name";

type ReferencesFilterState = {
  q: string;
  source: ReferenceSourceFilter;
  category: string;
  sort: ReferenceSortMode;
};

function buildReferencesUrl(filters: ReferencesFilterState, page = 1): string {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.source !== "all") params.set("source", filters.source);
  if (filters.category.trim()) params.set("category", filters.category.trim());
  if (filters.sort !== "recent") params.set("sort", filters.sort);
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `/admin/food-references?${qs}` : "/admin/food-references";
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

function formatNutrient(val: number | null | undefined, digits = 1): string {
  if (val === null || val === undefined) return "—";
  return Number.isInteger(val) ? String(val) : val.toFixed(digits);
}

export function AdminFoodReferencesManager({
  items,
  total,
  counts,
  initialFilters,
  pagination,
}: {
  items: FoodReferenceRow[];
  total: number;
  counts: { cfcd: number; curated: number; community: number };
  initialFilters: ReferencesFilterState;
  pagination?: React.ReactNode;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [keyword, setKeyword] = useState(initialFilters.q);
  const [categoryFilter, setCategoryFilter] = useState(initialFilters.category);
  const [sortMode, setSortMode] = useState(initialFilters.sort);

  // 新增 / 编辑弹窗共用状态
  const [formOpen, setFormOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<FoodReferenceRow | null>(null);
  const [fName, setFName] = useState("");
  const [fCode, setFCode] = useState("");
  const [fSource, setFSource] = useState<"curated" | "community" | "cfcd">(
    "curated",
  );
  const [fAliases, setFAliases] = useState("");
  const [fEnglishName, setFEnglishName] = useState("");
  const [fCategory, setFCategory] = useState("");
  const [fBarcode, setFBarcode] = useState("");
  const [fCalories, setFCalories] = useState("");
  const [fProtein, setFProtein] = useState("0");
  const [fCarbs, setFCarbs] = useState("0");
  const [fFat, setFFat] = useState("0");
  const [fServingGrams, setFServingGrams] = useState("");
  const [fServingUnit, setFServingUnit] = useState("");
  const [fSodiumMg, setFSodiumMg] = useState("");
  const [fFiber, setFFiber] = useState("");
  const [fSugar, setFSugar] = useState("");
  const [fEdible, setFEdible] = useState("");
  const [fBoost, setFBoost] = useState("20");
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [formError, setFormError] = useState("");
  const formLockRef = useRef(false);

  // 删除确认弹窗状态（含 cfcd 二次确认）
  const [deleteTarget, setDeleteTarget] = useState<FoodReferenceRow | null>(
    null,
  );
  const [forceCfcdDelete, setForceCfcdDelete] = useState(false);
  const [deleteSubmitting, setDeleteSubmitting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const deleteLockRef = useRef(false);

  const totalAll = counts.cfcd + counts.curated + counts.community;
  const sourceTabs: Array<{
    key: ReferenceSourceFilter;
    label: string;
    count: number;
  }> = [
    { key: "all", label: "全部来源", count: totalAll },
    { key: "curated", label: "精选维护", count: counts.curated },
    { key: "community", label: "社区众包", count: counts.community },
    { key: "cfcd", label: "官方成分表", count: counts.cfcd },
  ];

  const hasActiveFilters =
    initialFilters.q !== "" ||
    initialFilters.source !== "all" ||
    initialFilters.category !== "" ||
    initialFilters.sort !== "recent";

  function applyFilters(next: ReferencesFilterState) {
    startTransition(() => {
      router.push(buildReferencesUrl(next, 1));
    });
  }

  function openCreateModal() {
    setEditingItem(null);
    setFName("");
    setFCode("");
    setFSource("curated");
    setFAliases("");
    setFEnglishName("");
    setFCategory("精选食品");
    setFBarcode("");
    setFCalories("");
    setFProtein("0");
    setFCarbs("0");
    setFFat("0");
    setFServingGrams("");
    setFServingUnit("");
    setFSodiumMg("");
    setFFiber("");
    setFSugar("");
    setFEdible("");
    setFBoost("20");
    setFormError("");
    setFormOpen(true);
  }

  function openEditModal(item: FoodReferenceRow) {
    setEditingItem(item);
    setFName(item.name);
    setFCode(item.foodCode);
    setFSource(item.source);
    setFAliases(item.aliases ?? "");
    setFEnglishName(item.englishName ?? "");
    setFCategory(item.category ?? "");
    setFBarcode(item.barcode ?? "");
    setFCalories(item.calories !== null ? String(item.calories) : "");
    setFProtein(item.protein !== null ? String(item.protein) : "");
    setFCarbs(item.carbs !== null ? String(item.carbs) : "");
    setFFat(item.fat !== null ? String(item.fat) : "");
    setFServingGrams(
      item.servingGrams !== null ? String(item.servingGrams) : "",
    );
    setFServingUnit(item.servingUnit ?? "");
    setFSodiumMg(item.sodiumMg !== null ? String(item.sodiumMg) : "");
    setFFiber(item.dietaryFiber !== null ? String(item.dietaryFiber) : "");
    setFSugar(item.sugar !== null ? String(item.sugar) : "");
    setFEdible(item.edible !== null ? String(item.edible) : "");
    setFBoost(String(item.searchBoost));
    setFormError("");
    setFormOpen(true);
  }

  function openDeleteModal(item: FoodReferenceRow) {
    setDeleteTarget(item);
    setForceCfcdDelete(false);
    setDeleteError("");
  }

  async function handleFormSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (formLockRef.current) return;

    const cleanName = fName.trim();
    if (!cleanName || cleanName.length > 255) {
      setFormError("食物名称不能为空且不超过 255 字。");
      return;
    }

    const cleanCode = fCode.trim();
    if (cleanCode && !/^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/.test(cleanCode)) {
      setFormError(
        "参考库编码仅允许 2–32 位字母、数字、下划线或连字符，且以字母或数字开头。",
      );
      return;
    }

    const cal = parseOptionalNumber(fCalories, 0, 2000, "每 100g 热量");
    if (!cal.ok) return setFormError(cal.error);
    const requiresCalories =
      !editingItem || fSource !== "cfcd" || editingItem.calories !== null;
    if (requiresCalories && cal.value === null) {
      setFormError("请填写每 100g 热量（0–2000 kcal）。");
      return;
    }

    const pro = parseOptionalNumber(fProtein, 0, 200, "每 100g 蛋白质");
    if (!pro.ok) return setFormError(pro.error);
    const carb = parseOptionalNumber(fCarbs, 0, 200, "每 100g 碳水");
    if (!carb.ok) return setFormError(carb.error);
    const fat = parseOptionalNumber(fFat, 0, 200, "每 100g 脂肪");
    if (!fat.ok) return setFormError(fat.error);

    const sg = parseOptionalNumber(fServingGrams, 1, 5000, "单份克数");
    if (!sg.ok) return setFormError(sg.error);
    if (fServingUnit.trim() && sg.value === null) {
      setFormError("填写单份自然量词时请同时填写单份克数（1–5000g）。");
      return;
    }
    const sodium = parseOptionalNumber(fSodiumMg, 0, 100000, "每 100g 钠");
    if (!sodium.ok) return setFormError(sodium.error);
    const fiber = parseOptionalNumber(fFiber, 0, 100, "每 100g 膳食纤维");
    if (!fiber.ok) return setFormError(fiber.error);
    const sugar = parseOptionalNumber(fSugar, 0, 200, "每 100g 糖");
    if (!sugar.ok) return setFormError(sugar.error);
    const edible = parseOptionalNumber(fEdible, 0, 100, "可食部百分比");
    if (!edible.ok) return setFormError(edible.error);

    const boostNum = Number.parseInt(fBoost.trim(), 10);
    if (
      !Number.isFinite(boostNum) ||
      boostNum < -100 ||
      boostNum > 200 ||
      String(boostNum) !== fBoost.trim()
    ) {
      setFormError("搜索排序加权需为 -100 至 200 之间的整数。");
      return;
    }

    formLockRef.current = true;
    setFormSubmitting(true);
    setFormError("");

    try {
      if (editingItem) {
        const patchPayload: Record<string, unknown> = {
          name: cleanName,
          source: fSource,
          aliases: fAliases.trim() || null,
          englishName: fEnglishName.trim() || null,
          category: fCategory.trim() || null,
          barcode: fBarcode.trim() || null,
          calories: cal.value,
          protein: pro.value,
          carbs: carb.value,
          fat: fat.value,
          servingGrams: sg.value,
          servingUnit: fServingUnit.trim() || null,
          sodiumMg: sodium.value,
          dietaryFiber: fiber.value,
          sugar: sugar.value,
          edible: edible.value,
          searchBoost: boostNum,
        };
        if (cleanCode && cleanCode !== editingItem.foodCode) {
          patchPayload.foodCode = cleanCode;
        }

        const res = await withRequestTimeout((signal) =>
          api<{ referenceFood: FoodReferenceRow }>(
            `/api/v1/admin/food-references/${editingItem.id}`,
            {
              method: "PATCH",
              body: JSON.stringify(patchPayload),
              signal,
            },
          ),
        );
        toast.success(`已更新参考库条目「${res.referenceFood.name}」`);
      } else {
        const createPayload: Record<string, unknown> = {
          name: cleanName,
          source: fSource,
          aliases: fAliases.trim() || null,
          englishName: fEnglishName.trim() || null,
          category: fCategory.trim() || null,
          barcode: fBarcode.trim() || null,
          calories: cal.value!,
          protein: pro.value ?? 0,
          carbs: carb.value ?? 0,
          fat: fat.value ?? 0,
          servingGrams: sg.value,
          servingUnit: fServingUnit.trim() || null,
          sodiumMg: sodium.value,
          dietaryFiber: fiber.value,
          sugar: sugar.value,
          edible: edible.value,
          searchBoost: boostNum,
        };
        if (cleanCode) createPayload.foodCode = cleanCode;

        const res = await withRequestTimeout((signal) =>
          api<{ referenceFood: FoodReferenceRow }>(
            "/api/v1/admin/food-references",
            {
              method: "POST",
              body: JSON.stringify(createPayload),
              signal,
            },
          ),
        );
        toast.success(
          `已新增参考库条目：${res.referenceFood.name}（${res.referenceFood.foodCode}）`,
        );
      }

      setFormOpen(false);
      setEditingItem(null);
      router.refresh();
    } catch (err) {
      setFormError(
        err instanceof RequestTimeoutError
          ? "请求超过 15 秒未确认结果，请先刷新列表核对是否已保存。"
          : err instanceof ApiError
            ? err.message
            : "保存参考库条目失败，请检查网络后重试。",
      );
    } finally {
      formLockRef.current = false;
      setFormSubmitting(false);
    }
  }

  async function handleDeleteSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!deleteTarget || deleteLockRef.current) return;

    if (deleteTarget.source === "cfcd" && !forceCfcdDelete) {
      setDeleteError("删除官方《中国食物成分表》条目必须先勾选二次确认。");
      return;
    }

    deleteLockRef.current = true;
    setDeleteSubmitting(true);
    setDeleteError("");

    const deleteUrl =
      deleteTarget.source === "cfcd"
        ? `/api/v1/admin/food-references/${deleteTarget.id}?force=1`
        : `/api/v1/admin/food-references/${deleteTarget.id}`;

    try {
      await withRequestTimeout((signal) =>
        api(deleteUrl, {
          method: "DELETE",
          signal,
        }),
      );
      toast.success(
        `已删除参考库条目「${deleteTarget.name}（${deleteTarget.foodCode}）」`,
      );
      setDeleteTarget(null);
      router.refresh();
    } catch (err) {
      setDeleteError(
        err instanceof RequestTimeoutError
          ? "请求超过 15 秒未确认结果，请刷新列表核对是否已删除。"
          : err instanceof ApiError
            ? err.message
            : "删除条目失败，请稍后重试。",
      );
    } finally {
      deleteLockRef.current = false;
      setDeleteSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* 顶部来源 Tab + 搜索排序 + 新增按钮 */}
      <div className="space-y-3 rounded-2xl border bg-card p-4">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div
            role="group"
            aria-label="参考库数据来源筛选"
            className="flex flex-wrap items-center gap-2"
          >
            {sourceTabs.map((tab) => {
              const active = initialFilters.source === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  disabled={isPending}
                  aria-pressed={active}
                  onClick={() =>
                    applyFilters({
                      q: keyword,
                      source: tab.key,
                      category: categoryFilter,
                      sort: sortMode,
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
                    {tab.count.toLocaleString("zh-CN")}
                  </span>
                </button>
              );
            })}
          </div>

          <Button
            type="button"
            onClick={openCreateModal}
            className="h-9 shrink-0 gap-1.5 text-xs"
          >
            <Plus className="size-4" aria-hidden />
            <span>新增精选食物</span>
          </Button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            applyFilters({
              q: keyword,
              source: initialFilters.source,
              category: categoryFilter,
              sort: sortMode,
            });
          }}
          className="flex flex-col gap-3 lg:flex-row lg:items-end"
        >
          <div className="min-w-0 flex-1 space-y-1.5">
            <Label htmlFor="ref-q" className="text-xs text-muted-foreground">
              多词联合搜索
            </Label>
            <div className="relative">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                id="ref-q"
                type="search"
                maxLength={120}
                placeholder="支持空格多词组合，匹配名称、别名、编码、条码或分类…"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                className="h-10 pl-9"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:flex sm:items-end">
            <div className="space-y-1.5 sm:w-40">
              <Label
                htmlFor="ref-category"
                className="text-xs text-muted-foreground"
              >
                分类筛选（选填）
              </Label>
              <Input
                id="ref-category"
                maxLength={100}
                placeholder="如：肉类、乳类"
                value={categoryFilter}
                onChange={(e) => setCategoryFilter(e.target.value)}
                className="h-10"
              />
            </div>

            <div className="space-y-1.5 sm:w-44">
              <Label htmlFor="ref-sort" className="text-xs text-muted-foreground">
                排序方式
              </Label>
              <AdminNativeSelect
                id="ref-sort"
                value={sortMode}
                onChange={(e) => {
                  const next = e.target.value as ReferenceSortMode;
                  setSortMode(next);
                  applyFilters({
                    q: keyword,
                    source: initialFilters.source,
                    category: categoryFilter,
                    sort: next,
                  });
                }}
              >
                <option value="recent">最新录入优先</option>
                <option value="boost">搜索加权降序</option>
                <option value="name">名称字母/拼音序</option>
              </AdminNativeSelect>
            </div>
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
                  setCategoryFilter("");
                  setSortMode("recent");
                  applyFilters({
                    q: "",
                    source: "all",
                    category: "",
                    sort: "recent",
                  });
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

      {/* 参考库表格 */}
      <div className="overflow-hidden rounded-2xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/35 hover:bg-muted/35">
              <TableHead className="px-4">食物名称 / 别名 / 分类</TableHead>
              <TableHead>编码 / 条码</TableHead>
              <TableHead>来源</TableHead>
              <TableHead>每 100g 营养值</TableHead>
              <TableHead>单份基准</TableHead>
              <TableHead>排序加权</TableHead>
              <TableHead className="px-4 text-right">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.length === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={7}
                  className="py-12 text-center text-sm text-muted-foreground"
                >
                  {total === 0 && !hasActiveFilters
                    ? "当前公共食物参考库为空（可执行 npm run db:import-reference 导入官方成分表）。"
                    : "没有找到符合当前筛选条件的参考库食物。"}
                </TableCell>
              </TableRow>
            ) : (
              items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="px-4 py-3">
                    <div className="font-medium text-foreground">{item.name}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      {item.category && <span>{item.category}</span>}
                      {item.aliases && (
                        <span
                          className="max-w-52 truncate"
                          title={`别名：${item.aliases}`}
                        >
                          · 别名: {item.aliases}
                        </span>
                      )}
                    </div>
                  </TableCell>

                  <TableCell className="py-3 font-mono text-xs">
                    <div className="flex items-center gap-1">
                      <span>{item.foodCode}</span>
                      <CopyTextButton
                        text={item.foodCode}
                        label={`复制编码 ${item.foodCode}`}
                        copiedMessage="参考库编码已复制"
                      />
                    </div>
                    {item.barcode && (
                      <div className="mt-0.5 text-[11px] text-muted-foreground">
                        条码: {item.barcode}
                      </div>
                    )}
                  </TableCell>

                  <TableCell className="py-3">
                    <Badge
                      variant={
                        item.source === "curated"
                          ? "default"
                          : item.source === "community"
                            ? "secondary"
                            : "outline"
                      }
                    >
                      {formatFoodReferenceSourceLabel(item.source)}
                    </Badge>
                  </TableCell>

                  <TableCell className="py-3 text-xs tabular-nums">
                    <div className="font-medium text-foreground">
                      {item.calories !== null
                        ? `${Math.round(item.calories)} kcal`
                        : "—"}
                    </div>
                    <div className="mt-0.5 text-muted-foreground">
                      蛋白 {formatNutrient(item.protein)}g · 碳水{" "}
                      {formatNutrient(item.carbs)}g · 脂肪{" "}
                      {formatNutrient(item.fat)}g
                    </div>
                  </TableCell>

                  <TableCell className="py-3 text-xs text-muted-foreground tabular-nums">
                    {item.servingGrams
                      ? `${item.servingGrams}g${
                          item.servingUnit ? ` / ${item.servingUnit}` : ""
                        }`
                      : "100g 基准"}
                  </TableCell>

                  <TableCell className="py-3 font-mono text-xs tabular-nums">
                    <span
                      className={cn(
                        "rounded-md px-1.5 py-0.5 font-medium",
                        item.searchBoost > 0
                          ? "bg-primary/12 text-primary"
                          : item.searchBoost < 0
                            ? "bg-destructive/10 text-destructive"
                            : "text-muted-foreground",
                      )}
                    >
                      {item.searchBoost > 0
                        ? `+${item.searchBoost}`
                        : item.searchBoost}
                    </span>
                  </TableCell>

                  <TableCell className="px-4 py-3 text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => openEditModal(item)}
                      >
                        <Pencil className="size-3" aria-hidden />
                        <span>编辑</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        className="text-destructive hover:text-destructive"
                        onClick={() => openDeleteModal(item)}
                      >
                        <Trash2 className="size-3" aria-hidden />
                        <span>删除</span>
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        {pagination}
      </div>

      {/* 新增 / 编辑参考库食物弹窗 */}
      <Dialog
        open={formOpen}
        onOpenChange={(open) => {
          if (!open && !formSubmitting) {
            setFormOpen(false);
            setEditingItem(null);
          }
        }}
      >
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {editingItem
                ? `编辑参考库食物 · ${editingItem.foodCode}`
                : "新增精选公共参考食物"}
            </DialogTitle>
            <DialogDescription>
              所有营养值统一按每 100g 可食部填写；历史饮食记录已存快照，修改参考库不会篡改用户既有历史。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleFormSubmit} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="ref-f-name">食物名称（必填）</Label>
                <Input
                  id="ref-f-name"
                  maxLength={255}
                  required
                  disabled={formSubmitting}
                  placeholder="例如：山姆 澳洲谷饲牛排"
                  value={fName}
                  onChange={(e) => setFName(e.target.value)}
                  className="h-10"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ref-f-aliases">检索别名（逗号分隔）</Label>
                <Input
                  id="ref-f-aliases"
                  maxLength={255}
                  disabled={formSubmitting}
                  placeholder="例如：牛排,谷饲牛肉"
                  value={fAliases}
                  onChange={(e) => setFAliases(e.target.value)}
                  className="h-10"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="ref-f-code">
                  参考库编码（{editingItem ? "谨慎修改" : "留空自动生成"}）
                </Label>
                <Input
                  id="ref-f-code"
                  maxLength={32}
                  disabled={formSubmitting}
                  placeholder="CUR_..."
                  value={fCode}
                  onChange={(e) => setFCode(e.target.value)}
                  className="h-10 font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ref-f-source">条目来源</Label>
                <AdminNativeSelect
                  id="ref-f-source"
                  value={fSource}
                  disabled={formSubmitting}
                  onChange={(e) =>
                    setFSource(
                      e.target.value as "curated" | "community" | "cfcd",
                    )
                  }
                >
                  <option value="curated">精选维护 (curated)</option>
                  <option value="community">社区众包 (community)</option>
                  <option value="cfcd">官方成分表 (cfcd)</option>
                </AdminNativeSelect>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ref-f-category">食物分类</Label>
                <Input
                  id="ref-f-category"
                  maxLength={100}
                  disabled={formSubmitting}
                  value={fCategory}
                  onChange={(e) => setFCategory(e.target.value)}
                  className="h-10"
                />
              </div>
            </div>

            <div className="rounded-xl border bg-muted/25 p-3">
              <p className="mb-2.5 text-xs font-medium text-foreground">
                每 100g 可食部营养值
              </p>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="space-y-1">
                  <Label htmlFor="ref-f-cal" className="text-xs">
                    热量 (kcal)
                  </Label>
                  <Input
                    id="ref-f-cal"
                    type="number"
                    step="0.1"
                    min={0}
                    max={2000}
                    required={
                      !editingItem ||
                      fSource !== "cfcd" ||
                      editingItem.calories !== null
                    }
                    disabled={formSubmitting}
                    value={fCalories}
                    onChange={(e) => setFCalories(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ref-f-pro" className="text-xs">
                    蛋白质 (g)
                  </Label>
                  <Input
                    id="ref-f-pro"
                    type="number"
                    step="0.1"
                    min={0}
                    max={200}
                    disabled={formSubmitting}
                    value={fProtein}
                    onChange={(e) => setFProtein(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ref-f-carb" className="text-xs">
                    碳水 (g)
                  </Label>
                  <Input
                    id="ref-f-carb"
                    type="number"
                    step="0.1"
                    min={0}
                    max={200}
                    disabled={formSubmitting}
                    value={fCarbs}
                    onChange={(e) => setFCarbs(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="ref-f-fat" className="text-xs">
                    脂肪 (g)
                  </Label>
                  <Input
                    id="ref-f-fat"
                    type="number"
                    step="0.1"
                    min={0}
                    max={200}
                    disabled={formSubmitting}
                    value={fFat}
                    onChange={(e) => setFFat(e.target.value)}
                    className="h-9"
                  />
                </div>
              </div>

              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label
                    htmlFor="ref-f-sg"
                    className="text-xs text-muted-foreground"
                  >
                    单份克数 (1–5000g)
                  </Label>
                  <Input
                    id="ref-f-sg"
                    type="number"
                    step="0.1"
                    min={1}
                    max={5000}
                    disabled={formSubmitting}
                    value={fServingGrams}
                    onChange={(e) => setFServingGrams(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor="ref-f-su"
                    className="text-xs text-muted-foreground"
                  >
                    单份自然量词
                  </Label>
                  <Input
                    id="ref-f-su"
                    maxLength={16}
                    placeholder="如：袋、片、瓶"
                    disabled={formSubmitting}
                    value={fServingUnit}
                    onChange={(e) => setFServingUnit(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor="ref-f-edible"
                    className="text-xs text-muted-foreground"
                  >
                    可食部 (%)
                  </Label>
                  <Input
                    id="ref-f-edible"
                    type="number"
                    step="0.1"
                    min={0}
                    max={100}
                    disabled={formSubmitting}
                    value={fEdible}
                    onChange={(e) => setFEdible(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor="ref-f-na"
                    className="text-xs text-muted-foreground"
                  >
                    钠 (mg)
                  </Label>
                  <Input
                    id="ref-f-na"
                    type="number"
                    step="0.1"
                    min={0}
                    max={100000}
                    disabled={formSubmitting}
                    value={fSodiumMg}
                    onChange={(e) => setFSodiumMg(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor="ref-f-fb"
                    className="text-xs text-muted-foreground"
                  >
                    膳食纤维 (g)
                  </Label>
                  <Input
                    id="ref-f-fb"
                    type="number"
                    step="0.1"
                    min={0}
                    max={100}
                    disabled={formSubmitting}
                    value={fFiber}
                    onChange={(e) => setFFiber(e.target.value)}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor="ref-f-sugar"
                    className="text-xs text-muted-foreground"
                  >
                    糖 (g)
                  </Label>
                  <Input
                    id="ref-f-sugar"
                    type="number"
                    step="0.1"
                    min={0}
                    max={200}
                    disabled={formSubmitting}
                    value={fSugar}
                    onChange={(e) => setFSugar(e.target.value)}
                    className="h-9"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="ref-f-barcode">商品条码（选填）</Label>
                <Input
                  id="ref-f-barcode"
                  maxLength={32}
                  disabled={formSubmitting}
                  value={fBarcode}
                  onChange={(e) => setFBarcode(e.target.value)}
                  className="h-10 font-mono"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ref-f-en">英文名称（选填）</Label>
                <Input
                  id="ref-f-en"
                  maxLength={255}
                  disabled={formSubmitting}
                  value={fEnglishName}
                  onChange={(e) => setFEnglishName(e.target.value)}
                  className="h-10"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ref-f-boost">搜索排序加权（-100~200）</Label>
                <Input
                  id="ref-f-boost"
                  type="number"
                  min={-100}
                  max={200}
                  required
                  disabled={formSubmitting}
                  value={fBoost}
                  onChange={(e) => setFBoost(e.target.value)}
                  className="h-10"
                />
              </div>
            </div>

            {formError && (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {formError}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={formSubmitting}
                onClick={() => {
                  setFormOpen(false);
                  setEditingItem(null);
                }}
              >
                取消
              </Button>
              <Button type="submit" disabled={formSubmitting}>
                {formSubmitting && (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                )}
                <span>{editingItem ? "保存修改" : "确认新增"}</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 删除参考库条目确认弹窗（含 cfcd 官方数据防误删二次确认） */}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open && !deleteSubmitting) setDeleteTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-destructive">
              确认删除公共参考食物「{deleteTarget?.name}」？
            </DialogTitle>
            <DialogDescription>
              编码：<code>{deleteTarget?.foodCode}</code>（来源：
              {formatFoodReferenceSourceLabel(deleteTarget?.source ?? "")}
              ）。删除后新记餐搜索将不再出现该条目；历史已保存的饮食记录拥有独立营养快照，不受影响。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleDeleteSubmit} className="space-y-4">
            {deleteTarget?.source === "cfcd" && (
              <div className="space-y-2.5 rounded-xl border border-destructive/35 bg-destructive/5 p-3 text-xs">
                <div className="flex items-center gap-1.5 font-medium text-destructive">
                  <AlertTriangle className="size-4 shrink-0" aria-hidden />
                  <span>官方《中国食物成分表》受保护条目</span>
                </div>
                <p className="leading-5 text-muted-foreground">
                  后端默认拒绝删除 <code>cfcd</code> 官方基准条目。如仅需降低其搜索曝光，建议改为在「编辑」中下调{" "}
                  <code>searchBoost</code> 权重。
                </p>
                <label className="flex cursor-pointer items-start gap-2 pt-1 font-medium text-foreground">
                  <input
                    type="checkbox"
                    checked={forceCfcdDelete}
                    disabled={deleteSubmitting}
                    onChange={(e) => setForceCfcdDelete(e.target.checked)}
                    className="mt-0.5 size-4 rounded border-input accent-destructive"
                  />
                  <span>我已确认仍需强制删除该官方成分表条目（force=1）</span>
                </label>
              </div>
            )}

            {deleteError && (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {deleteError}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={deleteSubmitting}
                onClick={() => setDeleteTarget(null)}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={
                  deleteSubmitting ||
                  (deleteTarget?.source === "cfcd" && !forceCfcdDelete)
                }
              >
                {deleteSubmitting && (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                )}
                <span>确认删除</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
