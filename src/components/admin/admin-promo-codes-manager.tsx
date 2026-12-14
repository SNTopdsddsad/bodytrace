"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Ban,
  CheckCircle2,
  LoaderCircle,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Ticket,
} from "lucide-react";
import { toast } from "sonner";
import {
  AdminNativeSelect,
  CopyTextButton,
} from "@/components/admin/admin-client-ui";
import {
  formatAdminDateTime,
  formatAdminPlanLabel,
  formatPromoStateLabel,
  fromDatetimeLocalInput,
  isFutureIsoTimestamp,
  toDatetimeLocalInput,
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
import { api, ApiError } from "@/lib/api-client";
import { RequestTimeoutError, withRequestTimeout } from "@/lib/request-timeout";
import type {
  AdminPromoCodeView,
  PromoCodeLifecycleState,
} from "@/services/admin";

type PromoFilterState = {
  q: string;
  status: "all" | PromoCodeLifecycleState;
  grantPlan: "all" | "pro_monthly" | "pro_yearly" | "pro_lifetime";
};

function buildPromoCodesUrl(filters: PromoFilterState, page = 1): string {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.status !== "all") params.set("status", filters.status);
  if (filters.grantPlan !== "all") params.set("grantPlan", filters.grantPlan);
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `/admin/promo-codes?${qs}` : "/admin/promo-codes";
}

function PromoStateBadge({ state }: { state: PromoCodeLifecycleState }) {
  if (state === "active") {
    return <Badge variant="default">{formatPromoStateLabel(state)}</Badge>;
  }
  if (state === "depleted") {
    return <Badge variant="secondary">{formatPromoStateLabel(state)}</Badge>;
  }
  return <Badge variant="outline">{formatPromoStateLabel(state)}</Badge>;
}

export function AdminPromoCodesManager({
  items,
  total,
  initialFilters,
  timeZone,
  pagination,
}: {
  items: AdminPromoCodeView[];
  total: number;
  initialFilters: PromoFilterState;
  timeZone: string;
  pagination?: React.ReactNode;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [keyword, setKeyword] = useState(initialFilters.q);
  const [statusFilter, setStatusFilter] = useState(initialFilters.status);
  const [planFilter, setPlanFilter] = useState(initialFilters.grantPlan);

  // 生成兑换码弹窗状态
  const [createOpen, setCreateOpen] = useState(false);
  const [createMode, setCreateMode] = useState<"random" | "custom">("random");
  const [prefix, setPrefix] = useState("BT26");
  const [batchCount, setBatchCount] = useState("5");
  const [customCode, setCustomCode] = useState("");
  const [grantPlan, setGrantPlan] = useState<
    "pro_monthly" | "pro_yearly" | "pro_lifetime"
  >("pro_monthly");
  const [durationDays, setDurationDays] = useState("30");
  const [maxRedemptions, setMaxRedemptions] = useState("1");
  const [expiresLocal, setExpiresLocal] = useState("");
  const [createSubmitting, setCreateSubmitting] = useState(false);
  const [createError, setCreateError] = useState("");
  const [generatedCodes, setGeneratedCodes] = useState<
    AdminPromoCodeView[] | null
  >(null);
  const createLockRef = useRef(false);

  // 编辑兑换码弹窗状态
  const [editTarget, setEditTarget] = useState<AdminPromoCodeView | null>(null);
  const [editMaxRedemptions, setEditMaxRedemptions] = useState("");
  const [editExpiresLocal, setEditExpiresLocal] = useState("");
  const [editInitialExpiresLocal, setEditInitialExpiresLocal] = useState("");
  const [editClearExpires, setEditClearExpires] = useState(false);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState("");
  const editLockRef = useRef(false);

  // 作废兑换码确认弹窗状态
  const [revokeTarget, setRevokeTarget] = useState<AdminPromoCodeView | null>(
    null,
  );
  const [revokeSubmitting, setRevokeSubmitting] = useState(false);
  const [revokeError, setRevokeError] = useState("");
  const revokeLockRef = useRef(false);

  const hasActiveFilters =
    initialFilters.q !== "" ||
    initialFilters.status !== "all" ||
    initialFilters.grantPlan !== "all";

  function applyFilters(next: PromoFilterState) {
    startTransition(() => {
      router.push(buildPromoCodesUrl(next, 1));
    });
  }

  function openCreateModal() {
    setCreateOpen(true);
    setGeneratedCodes(null);
    setCreateMode("random");
    setPrefix("BT26");
    setBatchCount("5");
    setCustomCode("");
    setGrantPlan("pro_monthly");
    setDurationDays("30");
    setMaxRedemptions("1");
    setExpiresLocal("");
    setCreateError("");
  }

  function openEditModal(item: AdminPromoCodeView) {
    const initialLocal = toDatetimeLocalInput(item.expiresAt, timeZone);
    setEditTarget(item);
    setEditMaxRedemptions(String(item.maxRedemptions));
    setEditExpiresLocal(initialLocal);
    setEditInitialExpiresLocal(initialLocal);
    setEditClearExpires(false);
    setEditError("");
  }

  function openRevokeModal(item: AdminPromoCodeView) {
    setRevokeTarget(item);
    setRevokeError("");
  }

  async function handleCreateSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (createLockRef.current) return;

    const parsedMax = Number.parseInt(maxRedemptions.trim(), 10);
    if (
      !Number.isFinite(parsedMax) ||
      parsedMax < 1 ||
      parsedMax > 100_000 ||
      String(parsedMax) !== maxRedemptions.trim()
    ) {
      setCreateError("单码可核销次数上限需为 1 至 100000 的整数。");
      return;
    }

    const payload: Record<string, unknown> = {
      grantPlan,
      maxRedemptions: parsedMax,
    };

    if (grantPlan !== "pro_lifetime") {
      const parsedDays = Number.parseInt(durationDays.trim(), 10);
      if (
        !Number.isFinite(parsedDays) ||
        parsedDays < 1 ||
        parsedDays > 3650 ||
        String(parsedDays) !== durationDays.trim()
      ) {
        setCreateError("赠送天数需为 1 至 3650 之间的整数。");
        return;
      }
      payload.durationDays = parsedDays;
    }

    if (expiresLocal.trim()) {
      const iso = fromDatetimeLocalInput(expiresLocal, timeZone);
      if (!iso) {
        setCreateError("核销截止时间格式无效。");
        return;
      }
      if (!isFutureIsoTimestamp(iso)) {
        setCreateError("核销截止时间必须晚于当前时间。");
        return;
      }
      payload.expiresAt = iso;
    }

    if (createMode === "custom") {
      const cleanCode = customCode.trim().toUpperCase();
      if (!/^[A-Z0-9][A-Z0-9_-]{3,63}$/.test(cleanCode)) {
        setCreateError(
          "自定义兑换码需为 4–64 位字母、数字、连字符或下划线，且以字母或数字开头。",
        );
        return;
      }
      payload.code = cleanCode;
      payload.count = 1;
    } else {
      const parsedCount = Number.parseInt(batchCount.trim(), 10);
      if (
        !Number.isFinite(parsedCount) ||
        parsedCount < 1 ||
        parsedCount > 100 ||
        String(parsedCount) !== batchCount.trim()
      ) {
        setCreateError("单次批量生成数量需为 1 至 100 之间的整数。");
        return;
      }
      payload.count = parsedCount;
      const cleanPrefix = prefix.trim().toUpperCase();
      if (cleanPrefix) {
        if (!/^[A-Z0-9][A-Z0-9_-]{0,15}$/.test(cleanPrefix)) {
          setCreateError(
            "前缀仅允许 1–16 位字母、数字、连字符或下划线，且以字母或数字开头。",
          );
          return;
        }
        payload.prefix = cleanPrefix;
      }
    }

    createLockRef.current = true;
    setCreateSubmitting(true);
    setCreateError("");

    try {
      const res = await withRequestTimeout((signal) =>
        api<{ promoCodes: AdminPromoCodeView[] }>("/api/v1/admin/promo-codes", {
          method: "POST",
          body: JSON.stringify(payload),
          signal,
        }),
      );
      setGeneratedCodes(res.promoCodes);
      toast.success(`成功生成 ${res.promoCodes.length} 个 Pro 兑换码`);
      router.refresh();
    } catch (err) {
      setCreateError(
        err instanceof RequestTimeoutError
          ? "请求超过 15 秒未确认结果，请先刷新列表核对是否已生成，避免重复发码。"
          : err instanceof ApiError
            ? err.message
            : "生成兑换码失败，请检查网络后重试。",
      );
    } finally {
      createLockRef.current = false;
      setCreateSubmitting(false);
    }
  }

  async function handleEditSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!editTarget || editLockRef.current) return;

    const minAllowed = Math.max(1, editTarget.redeemedCount);
    const parsedMax = Number.parseInt(editMaxRedemptions.trim(), 10);
    if (
      !Number.isFinite(parsedMax) ||
      parsedMax < minAllowed ||
      parsedMax > 100_000 ||
      String(parsedMax) !== editMaxRedemptions.trim()
    ) {
      setEditError(
        `最大核销次数需为 ${minAllowed} 至 100000 的整数（不得低于已核销次数 ${editTarget.redeemedCount}）。`,
      );
      return;
    }

    const patch: Record<string, unknown> = {
      maxRedemptions: parsedMax,
    };

    const trimmedExpires = editExpiresLocal.trim();
    if (
      editClearExpires ||
      (editTarget.expiresAt !== null && trimmedExpires === "")
    ) {
      patch.expiresAt = null;
    } else if (
      trimmedExpires !== "" &&
      trimmedExpires !== editInitialExpiresLocal
    ) {
      const iso = fromDatetimeLocalInput(trimmedExpires, timeZone);
      if (!iso) {
        setEditError("到期时间格式无效。");
        return;
      }
      if (!isFutureIsoTimestamp(iso)) {
        setEditError("新的截止时间必须晚于当前时间；如需立即停用请点击「作废」。");
        return;
      }
      patch.expiresAt = iso;
    }

    editLockRef.current = true;
    setEditSubmitting(true);
    setEditError("");

    try {
      await withRequestTimeout((signal) =>
        api(
          `/api/v1/admin/promo-codes/${encodeURIComponent(editTarget.code)}`,
          {
            method: "PATCH",
            body: JSON.stringify(patch),
            signal,
          },
        ),
      );
      toast.success(`已更新兑换码 ${editTarget.code}`);
      setEditTarget(null);
      router.refresh();
    } catch (err) {
      setEditError(
        err instanceof RequestTimeoutError
          ? "请求超过 15 秒未确认结果，请刷新列表核对最新状态。"
          : err instanceof ApiError
            ? err.message
            : "更新兑换码失败，请稍后重试。",
      );
    } finally {
      editLockRef.current = false;
      setEditSubmitting(false);
    }
  }

  async function handleRevokeSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!revokeTarget || revokeLockRef.current) return;

    revokeLockRef.current = true;
    setRevokeSubmitting(true);
    setRevokeError("");

    try {
      await withRequestTimeout((signal) =>
        api(
          `/api/v1/admin/promo-codes/${encodeURIComponent(revokeTarget.code)}`,
          {
            method: "PATCH",
            body: JSON.stringify({ revoke: true }),
            signal,
          },
        ),
      );
      toast.success(`兑换码 ${revokeTarget.code} 已作废`);
      setRevokeTarget(null);
      router.refresh();
    } catch (err) {
      setRevokeError(
        err instanceof RequestTimeoutError
          ? "请求超过 15 秒未确认结果，请刷新列表核对状态。"
          : err instanceof ApiError
            ? err.message
            : "作废兑换码失败，请稍后重试。",
      );
    } finally {
      revokeLockRef.current = false;
      setRevokeSubmitting(false);
    }
  }

  const allGeneratedText = generatedCodes
    ? generatedCodes.map((item) => item.code).join("\n")
    : "";

  return (
    <div className="space-y-4">
      {/* 筛选与发码工具栏 */}
      <div className="flex flex-col justify-between gap-3 rounded-2xl border bg-card p-4 xl:flex-row xl:items-end">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            applyFilters({
              q: keyword,
              status: statusFilter,
              grantPlan: planFilter,
            });
          }}
          className="flex flex-1 flex-col gap-3 lg:flex-row lg:items-end"
        >
          <div className="min-w-0 flex-1 space-y-1.5">
            <Label htmlFor="promo-q" className="text-xs text-muted-foreground">
              兑换码检索
            </Label>
            <div className="relative">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                id="promo-q"
                type="search"
                maxLength={64}
                placeholder="输入兑换码或前缀（如 BT26）…"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                className="h-10 pl-9 font-mono uppercase placeholder:font-sans placeholder:normal-case"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:flex sm:items-end">
            <div className="space-y-1.5 sm:w-36">
              <Label
                htmlFor="promo-status"
                className="text-xs text-muted-foreground"
              >
                核销状态
              </Label>
              <AdminNativeSelect
                id="promo-status"
                value={statusFilter}
                onChange={(e) => {
                  const next = e.target.value as PromoFilterState["status"];
                  setStatusFilter(next);
                  applyFilters({
                    q: keyword,
                    status: next,
                    grantPlan: planFilter,
                  });
                }}
              >
                <option value="all">全部状态</option>
                <option value="active">可核销</option>
                <option value="depleted">已领完</option>
                <option value="expired">已过期/已作废</option>
              </AdminNativeSelect>
            </div>

            <div className="space-y-1.5 sm:w-36">
              <Label
                htmlFor="promo-plan"
                className="text-xs text-muted-foreground"
              >
                赠送套餐
              </Label>
              <AdminNativeSelect
                id="promo-plan"
                value={planFilter}
                onChange={(e) => {
                  const next = e.target.value as PromoFilterState["grantPlan"];
                  setPlanFilter(next);
                  applyFilters({
                    q: keyword,
                    status: statusFilter,
                    grantPlan: next,
                  });
                }}
              >
                <option value="all">全部套餐</option>
                <option value="pro_monthly">Pro 月卡</option>
                <option value="pro_yearly">Pro 年卡</option>
                <option value="pro_lifetime">Pro 终身</option>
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
                  setStatusFilter("all");
                  setPlanFilter("all");
                  applyFilters({ q: "", status: "all", grantPlan: "all" });
                }}
                className="h-10 gap-1.5"
              >
                <RotateCcw className="size-3.5" aria-hidden />
                <span>重置</span>
              </Button>
            )}
          </div>
        </form>

        <Button
          type="button"
          onClick={openCreateModal}
          className="h-10 shrink-0 gap-1.5"
        >
          <Plus className="size-4" aria-hidden />
          <span>生成兑换码</span>
        </Button>
      </div>

      {/* 兑换码列表 */}
      <div className="overflow-hidden rounded-2xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/35 hover:bg-muted/35">
              <TableHead className="px-4">兑换码</TableHead>
              <TableHead>赠送套餐 / 时长</TableHead>
              <TableHead>状态</TableHead>
              <TableHead>已核销 / 上限（剩余）</TableHead>
              <TableHead>核销截止时间</TableHead>
              <TableHead>创建时间</TableHead>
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
                    ? "当前暂无兑换码，点击右上角「生成兑换码」可批量发码。"
                    : "没有找到符合当前筛选条件的兑换码。"}
                </TableCell>
              </TableRow>
            ) : (
              items.map((item) => (
                <TableRow key={item.code}>
                  <TableCell className="px-4 py-3">
                    <div className="flex items-center gap-1.5 font-mono text-sm font-semibold">
                      <Ticket className="size-3.5 text-primary" aria-hidden />
                      <span>{item.code}</span>
                      <CopyTextButton
                        text={item.code}
                        label={`复制兑换码 ${item.code}`}
                        copiedMessage={`已复制 ${item.code}`}
                      />
                    </div>
                  </TableCell>

                  <TableCell className="py-3 text-xs">
                    <span className="font-medium">
                      {formatAdminPlanLabel(item.grantPlan)}
                    </span>
                    <span className="ml-1.5 text-muted-foreground">
                      {item.grantPlan === "pro_lifetime"
                        ? "· 永久"
                        : `· ${item.durationDays ?? 0} 天`}
                    </span>
                  </TableCell>

                  <TableCell className="py-3">
                    <PromoStateBadge state={item.state} />
                  </TableCell>

                  <TableCell className="py-3 font-mono text-xs tabular-nums">
                    <span className="font-medium text-foreground">
                      {item.redeemedCount}
                    </span>{" "}
                    / {item.maxRedemptions}
                    <span className="ml-1.5 text-muted-foreground">
                      （余 {item.remainingRedemptions}）
                    </span>
                  </TableCell>

                  <TableCell className="py-3 font-mono text-xs text-muted-foreground">
                    {item.expiresAt
                      ? formatAdminDateTime(item.expiresAt, timeZone)
                      : "长期有效"}
                  </TableCell>

                  <TableCell className="py-3 font-mono text-xs text-muted-foreground">
                    {formatAdminDateTime(item.createdAt, timeZone)}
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
                        <span>调整</span>
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={item.state === "expired"}
                        className="text-destructive hover:text-destructive"
                        onClick={() => openRevokeModal(item)}
                      >
                        <Ban className="size-3" aria-hidden />
                        <span>作废</span>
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

      {/* 生成兑换码弹窗（双模式 + 生成成功一键复制汇总） */}
      <Dialog
        open={createOpen}
        onOpenChange={(open) => {
          if (!open && !createSubmitting) setCreateOpen(false);
        }}
      >
        <DialogContent className="sm:max-w-md">
          {generatedCodes ? (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2 text-primary">
                  <CheckCircle2 className="size-5" aria-hidden />
                  <span>成功生成 {generatedCodes.length} 个兑换码</span>
                </DialogTitle>
                <DialogDescription>
                  均已写入数据库，可直接一键复制全部发给用户。
                </DialogDescription>
              </DialogHeader>

              <div className="max-h-64 divide-y overflow-y-auto rounded-xl border bg-muted/30">
                {generatedCodes.map((c) => (
                  <div
                    key={c.code}
                    className="flex items-center justify-between px-3.5 py-2 font-mono text-xs"
                  >
                    <span className="font-semibold">{c.code}</span>
                    <CopyTextButton
                      text={c.code}
                      label={`复制 ${c.code}`}
                      copiedMessage={`已复制 ${c.code}`}
                    />
                  </div>
                ))}
              </div>

              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setCreateOpen(false)}
                >
                  完成关闭
                </Button>
                <CopyTextButton
                  text={allGeneratedText}
                  label={`一键复制全部（${generatedCodes.length} 个）`}
                  copiedMessage={`已复制全部 ${generatedCodes.length} 个兑换码`}
                  variant="default"
                  size="sm"
                  showText
                />
              </DialogFooter>
            </>
          ) : (
            <>
              <DialogHeader>
                <DialogTitle>生成 Pro 兑换码</DialogTitle>
                <DialogDescription>
                  支持批量防混淆随机码（自动剔除 0/O/1/I/L）或自定义活动单码。
                </DialogDescription>
              </DialogHeader>

              <form onSubmit={handleCreateSubmit} className="space-y-4">
                <div
                  role="group"
                  aria-label="兑换码生成模式"
                  className="grid grid-cols-2 gap-2 rounded-xl border bg-muted/40 p-1 text-xs"
                >
                  <button
                    type="button"
                    aria-pressed={createMode === "random"}
                    disabled={createSubmitting}
                    onClick={() => setCreateMode("random")}
                    className={`rounded-lg py-1.5 font-medium transition-colors ${
                      createMode === "random"
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    批量随机码（1–100）
                  </button>
                  <button
                    type="button"
                    aria-pressed={createMode === "custom"}
                    disabled={createSubmitting}
                    onClick={() => setCreateMode("custom")}
                    className={`rounded-lg py-1.5 font-medium transition-colors ${
                      createMode === "custom"
                        ? "bg-card text-foreground shadow-xs"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    自定义活动单码
                  </button>
                </div>

                {createMode === "random" ? (
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <Label htmlFor="promo-prefix">码前缀（选填）</Label>
                      <Input
                        id="promo-prefix"
                        maxLength={16}
                        disabled={createSubmitting}
                        placeholder="默认 BT"
                        value={prefix}
                        onChange={(e) => setPrefix(e.target.value.toUpperCase())}
                        className="h-10 font-mono uppercase"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="promo-count">生成数量（1–100）</Label>
                      <Input
                        id="promo-count"
                        type="number"
                        min={1}
                        max={100}
                        required
                        disabled={createSubmitting}
                        value={batchCount}
                        onChange={(e) => setBatchCount(e.target.value)}
                        className="h-10"
                      />
                    </div>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <Label htmlFor="promo-custom-code">
                      自定义兑换码（4–64 位字母数字 / 连字符 / 下划线）
                    </Label>
                    <Input
                      id="promo-custom-code"
                      maxLength={64}
                      required
                      disabled={createSubmitting}
                      placeholder="例如：LAUNCH_2026"
                      value={customCode}
                      onChange={(e) =>
                        setCustomCode(e.target.value.toUpperCase())
                      }
                      className="h-10 font-mono uppercase"
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="create-grant-plan">赠送套餐</Label>
                    <AdminNativeSelect
                      id="create-grant-plan"
                      value={grantPlan}
                      disabled={createSubmitting}
                      onChange={(e) => {
                        const next = e.target.value as
                          | "pro_monthly"
                          | "pro_yearly"
                          | "pro_lifetime";
                        setGrantPlan(next);
                        if (next === "pro_monthly") setDurationDays("30");
                        if (next === "pro_yearly") setDurationDays("365");
                      }}
                    >
                      <option value="pro_monthly">Pro 月卡</option>
                      <option value="pro_yearly">Pro 年卡</option>
                      <option value="pro_lifetime">Pro 终身</option>
                    </AdminNativeSelect>
                  </div>

                  {grantPlan !== "pro_lifetime" ? (
                    <div className="space-y-1.5">
                      <Label htmlFor="create-duration">有效天数（1–3650）</Label>
                      <Input
                        id="create-duration"
                        type="number"
                        min={1}
                        max={3650}
                        required
                        disabled={createSubmitting}
                        value={durationDays}
                        onChange={(e) => setDurationDays(e.target.value)}
                        className="h-10"
                      />
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      <Label>有效期限</Label>
                      <div className="flex h-10 items-center rounded-xl border bg-muted/40 px-3 text-xs text-muted-foreground">
                        永久有效
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="create-max-redemptions">
                      单码核销上限（1–100000）
                    </Label>
                    <Input
                      id="create-max-redemptions"
                      type="number"
                      min={1}
                      max={100000}
                      required
                      disabled={createSubmitting}
                      value={maxRedemptions}
                      onChange={(e) => setMaxRedemptions(e.target.value)}
                      className="h-10"
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="create-expires">
                      核销截止（{timeZone}，留空不限）
                    </Label>
                    <Input
                      id="create-expires"
                      type="datetime-local"
                      disabled={createSubmitting}
                      value={expiresLocal}
                      onChange={(e) => setExpiresLocal(e.target.value)}
                      className="h-10"
                    />
                  </div>
                </div>

                {createError && (
                  <p role="alert" className="text-xs leading-5 text-destructive">
                    {createError}
                  </p>
                )}

                <DialogFooter>
                  <Button
                    type="button"
                    variant="outline"
                    disabled={createSubmitting}
                    onClick={() => setCreateOpen(false)}
                  >
                    取消
                  </Button>
                  <Button type="submit" disabled={createSubmitting}>
                    {createSubmitting && (
                      <LoaderCircle className="size-4 animate-spin" aria-hidden />
                    )}
                    <span>立即生成</span>
                  </Button>
                </DialogFooter>
              </form>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* 调整兑换码弹窗 */}
      <Dialog
        open={Boolean(editTarget)}
        onOpenChange={(open) => {
          if (!open && !editSubmitting) setEditTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>调整兑换码 · {editTarget?.code}</DialogTitle>
            <DialogDescription>
              当前已核销 {editTarget?.redeemedCount ?? 0} 次；修改上限不得低于已核销次数。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleEditSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="edit-max-redemptions">
                单码可核销次数上限（最低{" "}
                {Math.max(1, editTarget?.redeemedCount ?? 1)}）
              </Label>
              <Input
                id="edit-max-redemptions"
                type="number"
                min={Math.max(1, editTarget?.redeemedCount ?? 1)}
                max={100000}
                required
                disabled={editSubmitting}
                value={editMaxRedemptions}
                onChange={(e) => setEditMaxRedemptions(e.target.value)}
                className="h-10"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="edit-expires">核销截止时间（{timeZone}）</Label>
              <Input
                id="edit-expires"
                type="datetime-local"
                disabled={editSubmitting || editClearExpires}
                value={editExpiresLocal}
                onChange={(e) => setEditExpiresLocal(e.target.value)}
                className="h-10"
              />
              {editTarget?.expiresAt && (
                <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    checked={editClearExpires}
                    disabled={editSubmitting}
                    onChange={(e) => setEditClearExpires(e.target.checked)}
                    className="size-4 rounded border-input accent-primary"
                  />
                  <span>清除截止时间（恢复为长期有效）</span>
                </label>
              )}
            </div>

            {editError && (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {editError}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={editSubmitting}
                onClick={() => setEditTarget(null)}
              >
                取消
              </Button>
              <Button type="submit" disabled={editSubmitting}>
                {editSubmitting && (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                )}
                <span>保存修改</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 作废兑换码确认弹窗 */}
      <Dialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open && !revokeSubmitting) setRevokeTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-destructive">
              确认立即作废兑换码 {revokeTarget?.code}？
            </DialogTitle>
            <DialogDescription>
              作废后该兑换码将立即置为已过期，阻止任何新的核销；此前已成功核销用户的 Pro 权益不受影响，兑换码记录将保留以便审计回溯。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleRevokeSubmit} className="space-y-4">
            {revokeError && (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {revokeError}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={revokeSubmitting}
                onClick={() => setRevokeTarget(null)}
              >
                取消
              </Button>
              <Button
                type="submit"
                variant="destructive"
                disabled={revokeSubmitting}
              >
                {revokeSubmitting && (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                )}
                <span>确认作废</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
