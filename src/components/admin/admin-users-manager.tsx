"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Crown,
  ExternalLink,
  FileJson,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  Smartphone,
  Sparkles,
  UserCheck,
} from "lucide-react";
import { toast } from "sonner";
import {
  AdminJsonDialog,
  AdminNativeSelect,
  AdminSlideDrawer,
  CopyTextButton,
} from "@/components/admin/admin-client-ui";
import {
  formatAdminAccountStatusLabel,
  formatAdminDateTime,
  formatAdminEntitlementStatusLabel,
  formatAdminPlanLabel,
  formatAdminSourceLabel,
  fromDatetimeLocalInput,
  isFutureIsoTimestamp,
  isPhoneSyntheticEmail,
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
import { api, ApiError } from "@/lib/api-client";
import { RequestTimeoutError, withRequestTimeout } from "@/lib/request-timeout";
import type {
  AdminAccountStatus,
  AdminUserDetailResponse,
  AdminUserListItem,
} from "@/services/admin";

type UsersFilterState = {
  q: string;
  accountStatus: "all" | AdminAccountStatus;
  tier: "all" | "free" | "pro" | "expired";
};

function buildUsersUrl(filters: UsersFilterState, page = 1): string {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.accountStatus !== "all") {
    params.set("accountStatus", filters.accountStatus);
  }
  if (filters.tier !== "all") {
    params.set("tier", filters.tier);
  }
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs ? `/admin/users?${qs}` : "/admin/users";
}

function AccountStatusBadge({
  status,
  deletionEffectiveAt,
  timeZone,
}: {
  status: AdminAccountStatus;
  deletionEffectiveAt?: string | null;
  timeZone: string;
}) {
  if (status === "archived") {
    return <Badge variant="destructive">已封存</Badge>;
  }
  if (status === "pending_deletion") {
    return (
      <div className="space-y-0.5">
        <Badge variant="outline" className="border-destructive/40 text-destructive">
          注销冷静期
        </Badge>
        {deletionEffectiveAt && (
          <p className="font-mono text-[10px] text-muted-foreground">
            届满：{formatAdminDateTime(deletionEffectiveAt, timeZone).slice(0, 16)}
          </p>
        )}
      </div>
    );
  }
  return <Badge variant="secondary">{formatAdminAccountStatusLabel(status)}</Badge>;
}

export function AdminUsersManager({
  items,
  total,
  initialFilters,
  timeZone,
  pagination,
}: {
  items: AdminUserListItem[];
  total: number;
  initialFilters: UsersFilterState;
  timeZone: string;
  pagination?: React.ReactNode;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  // 筛选表单状态（外层由 URL 驱动 key 重置）
  const [keyword, setKeyword] = useState(initialFilters.q);
  const [accountStatus, setAccountStatus] = useState(initialFilters.accountStatus);
  const [tier, setTier] = useState(initialFilters.tier);

  // 右侧用户详情抽屉状态
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminUserDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const detailAbortRef = useRef<AbortController | null>(null);

  // 人工开通 / 顺延 Pro 弹窗状态
  const [grantTarget, setGrantTarget] = useState<{
    id: string;
    name: string;
    isPro: boolean;
  } | null>(null);
  const [grantPlan, setGrantPlan] = useState<
    "pro_monthly" | "pro_yearly" | "pro_lifetime"
  >("pro_monthly");
  const [grantDurationMode, setGrantDurationMode] = useState<"days" | "datetime">(
    "days",
  );
  const [grantDays, setGrantDays] = useState("30");
  const [grantExpiresLocal, setGrantExpiresLocal] = useState("");
  const [grantExtend, setGrantExtend] = useState(true);
  const [grantReason, setGrantReason] = useState("");
  const [grantSubmitting, setGrantSubmitting] = useState(false);
  const [grantError, setGrantError] = useState("");
  const grantLockRef = useRef(false);

  // 人工撤销 Pro 弹窗状态
  const [revokeTarget, setRevokeTarget] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [revokeReason, setRevokeReason] = useState("");
  const [revokeSubmitting, setRevokeSubmitting] = useState(false);
  const [revokeError, setRevokeError] = useState("");
  const revokeLockRef = useRef(false);

  // 单条流水 JSON 查看弹窗
  const [jsonSnapshot, setJsonSnapshot] = useState<{
    title: string;
    subtitle: string;
    payload: unknown;
  } | null>(null);

  useEffect(() => {
    return () => {
      detailAbortRef.current?.abort();
    };
  }, []);

  function applyFilters(next: UsersFilterState) {
    startTransition(() => {
      router.push(buildUsersUrl(next, 1));
    });
  }

  const hasActiveFilters =
    initialFilters.q !== "" ||
    initialFilters.accountStatus !== "all" ||
    initialFilters.tier !== "all";

  async function loadUserDetail(userId: string) {
    detailAbortRef.current?.abort();
    const controller = new AbortController();
    detailAbortRef.current = controller;

    setSelectedUserId(userId);
    setDetail(null);
    setDrawerOpen(true);
    setDetailLoading(true);
    setDetailError("");

    try {
      const res = await withRequestTimeout((timeoutSignal) => {
        const signal = AbortSignal.any([controller.signal, timeoutSignal]);
        return api<AdminUserDetailResponse>(
          `/api/v1/admin/users/${encodeURIComponent(userId)}`,
          { signal, cache: "no-store" },
        );
      });
      if (controller.signal.aborted) return;
      setDetail(res);
    } catch (err) {
      if (controller.signal.aborted) return;
      setDetail(null);
      setDetailError(
        err instanceof RequestTimeoutError
          ? "读取用户档案超过 15 秒，请点击重试。"
          : err instanceof ApiError
            ? err.message
            : "加载用户运营档案失败，请稍后重试。",
      );
    } finally {
      if (!controller.signal.aborted) {
        setDetailLoading(false);
      }
    }
  }

  function openGrantModal(target: { id: string; name: string; isPro: boolean }) {
    setGrantTarget(target);
    setGrantPlan("pro_monthly");
    setGrantDurationMode("days");
    setGrantDays("30");
    setGrantExpiresLocal("");
    setGrantExtend(true);
    setGrantReason("");
    setGrantError("");
  }

  function openRevokeModal(target: { id: string; name: string }) {
    setRevokeTarget(target);
    setRevokeReason("");
    setRevokeError("");
  }

  async function handleGrantSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!grantTarget || grantLockRef.current) return;

    const shouldExtend =
      grantPlan !== "pro_lifetime" && grantDurationMode === "days"
        ? grantExtend
        : false;

    const payload: Record<string, unknown> = {
      action: "grant",
      plan: grantPlan,
      extendFromCurrent: shouldExtend,
      reason: grantReason.trim() || null,
    };

    if (grantPlan !== "pro_lifetime") {
      if (grantDurationMode === "days") {
        const parsedDays = Number.parseInt(grantDays.trim(), 10);
        if (
          !Number.isFinite(parsedDays) ||
          parsedDays < 1 ||
          parsedDays > 3650 ||
          String(parsedDays) !== grantDays.trim()
        ) {
          setGrantError("请输入 1 至 3650 之间的整数有效天数。");
          return;
        }
        payload.durationDays = parsedDays;
      } else {
        const iso = fromDatetimeLocalInput(grantExpiresLocal, timeZone);
        if (!iso) {
          setGrantError("请选择有效的到期日期与时间。");
          return;
        }
        if (!isFutureIsoTimestamp(iso)) {
          setGrantError("指定的到期时间必须晚于当前时间。");
          return;
        }
        payload.expiresAt = iso;
      }
    }

    grantLockRef.current = true;
    setGrantSubmitting(true);
    setGrantError("");

    try {
      await withRequestTimeout((signal) =>
        api(`/api/v1/admin/users/${encodeURIComponent(grantTarget.id)}/entitlement`, {
          method: "POST",
          body: JSON.stringify(payload),
          signal,
        }),
      );
      toast.success(`已为「${grantTarget.name || grantTarget.id}」更新 Pro 会员权益`);
      const targetId = grantTarget.id;
      setGrantTarget(null);
      router.refresh();
      if (drawerOpen && selectedUserId === targetId) {
        void loadUserDetail(targetId);
      }
    } catch (err) {
      setGrantError(
        err instanceof RequestTimeoutError
          ? "请求超过 15 秒未确认结果，请先在用户档案核对状态后再重试，避免重复顺延。"
          : err instanceof ApiError
            ? err.message
            : "开通或顺延失败，请检查网络后重试。",
      );
    } finally {
      grantLockRef.current = false;
      setGrantSubmitting(false);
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
          `/api/v1/admin/users/${encodeURIComponent(revokeTarget.id)}/entitlement`,
          {
            method: "POST",
            body: JSON.stringify({
              action: "revoke",
              reason: revokeReason.trim() || null,
            }),
            signal,
          },
        ),
      );
      toast.success(`已撤销「${revokeTarget.name || revokeTarget.id}」的 Pro 会员权益`);
      const targetId = revokeTarget.id;
      setRevokeTarget(null);
      router.refresh();
      if (drawerOpen && selectedUserId === targetId) {
        void loadUserDetail(targetId);
      }
    } catch (err) {
      setRevokeError(
        err instanceof RequestTimeoutError
          ? "请求超过 15 秒未确认结果，请先核对当前档案状态。"
          : err instanceof ApiError
            ? err.message
            : "撤销会员权益失败，请稍后重试。",
      );
    } finally {
      revokeLockRef.current = false;
      setRevokeSubmitting(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* 检索与筛选栏 */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          applyFilters({ q: keyword, accountStatus, tier });
        }}
        className="flex flex-col gap-3 rounded-2xl border bg-card p-4 lg:flex-row lg:items-end"
      >
        <div className="min-w-0 flex-1 space-y-1.5">
          <Label htmlFor="admin-users-q" className="text-xs text-muted-foreground">
            关键词检索
          </Label>
          <div className="relative">
            <Search
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              id="admin-users-q"
              type="search"
              maxLength={120}
              placeholder="输入用户 ID、昵称、完整手机号（含 +86）或邮箱…"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              className="h-10 pl-9"
            />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 sm:flex sm:items-end">
          <div className="space-y-1.5 sm:w-40">
            <Label
              htmlFor="admin-users-status"
              className="text-xs text-muted-foreground"
            >
              账号状态
            </Label>
            <AdminNativeSelect
              id="admin-users-status"
              value={accountStatus}
              onChange={(e) => {
                const next = e.target.value as UsersFilterState["accountStatus"];
                setAccountStatus(next);
                applyFilters({ q: keyword, accountStatus: next, tier });
              }}
            >
              <option value="all">全部状态</option>
              <option value="active">正常</option>
              <option value="pending_deletion">注销冷静期</option>
              <option value="archived">已封存</option>
            </AdminNativeSelect>
          </div>

          <div className="space-y-1.5 sm:w-44">
            <Label
              htmlFor="admin-users-tier"
              className="text-xs text-muted-foreground"
            >
              会员档位
            </Label>
            <AdminNativeSelect
              id="admin-users-tier"
              value={tier}
              onChange={(e) => {
                const next = e.target.value as UsersFilterState["tier"];
                setTier(next);
                applyFilters({ q: keyword, accountStatus, tier: next });
              }}
            >
              <option value="all">全部会员档位</option>
              <option value="pro">有效 Pro 会员</option>
              <option value="free">未开通（免费版）</option>
              <option value="expired">已过期或已撤销</option>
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
                setAccountStatus("all");
                setTier("all");
                applyFilters({ q: "", accountStatus: "all", tier: "all" });
              }}
              className="h-10 gap-1.5"
            >
              <RotateCcw className="size-3.5" aria-hidden />
              <span>重置</span>
            </Button>
          )}
        </div>
      </form>

      {/* 用户表格 */}
      <div className="overflow-hidden rounded-2xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/35 hover:bg-muted/35">
              <TableHead className="px-4">用户 / ID</TableHead>
              <TableHead>联系方式（完整手机号 / 邮箱）</TableHead>
              <TableHead>账号状态</TableHead>
              <TableHead>当前 Pro 权益</TableHead>
              <TableHead>到期时间</TableHead>
              <TableHead>注册时间</TableHead>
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
                    ? "当前暂无注册用户记录。"
                    : "没有找到符合当前筛选条件的用户。"}
                </TableCell>
              </TableRow>
            ) : (
              items.map((u) => {
                const syntheticEmail = isPhoneSyntheticEmail(u.email);
                const isArchived = u.accountStatus === "archived";
                return (
                  <TableRow key={u.id}>
                    <TableCell className="px-4 py-3">
                      <div className="font-medium text-foreground">
                        {u.name || "未命名用户"}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1 font-mono text-xs text-muted-foreground">
                        <span className="max-w-36 truncate" title={u.id}>
                          {u.id}
                        </span>
                        <CopyTextButton
                          text={u.id}
                          label={`复制用户 ID ${u.id}`}
                          copiedMessage="用户 ID 已复制"
                        />
                      </div>
                    </TableCell>

                    <TableCell className="py-3">
                      <div className="space-y-0.5 text-xs">
                        {u.phoneNumber ? (
                          <div className="flex items-center gap-1.5 font-mono text-foreground">
                            <span>{u.phoneNumber}</span>
                            <CopyTextButton
                              text={u.phoneNumber}
                              label={`复制手机号 ${u.phoneNumber}`}
                              copiedMessage="手机号已复制"
                            />
                          </div>
                        ) : (
                          <span className="text-muted-foreground">未绑定手机号</span>
                        )}
                        <div className="text-muted-foreground">
                          {syntheticEmail ? (
                            <span className="text-[11px]">手机号注册账号</span>
                          ) : (
                            <span className="font-mono">{u.email}</span>
                          )}
                        </div>
                      </div>
                    </TableCell>

                    <TableCell className="py-3">
                      <AccountStatusBadge
                        status={u.accountStatus}
                        deletionEffectiveAt={u.deletionEffectiveAt}
                        timeZone={timeZone}
                      />
                    </TableCell>

                    <TableCell className="py-3">
                      <div className="space-y-1">
                        <div className="flex items-center gap-1.5">
                          <Badge
                            variant={u.entitlement.isPro ? "default" : "outline"}
                          >
                            {formatAdminPlanLabel(u.entitlement.plan)}
                          </Badge>
                          {u.entitlement.status !== "none" && (
                            <span className="text-xs text-muted-foreground">
                              {formatAdminEntitlementStatusLabel(
                                u.entitlement.status,
                              )}
                            </span>
                          )}
                        </div>
                        {u.entitlement.source && (
                          <p className="text-[11px] text-muted-foreground">
                            来源：{formatAdminSourceLabel(u.entitlement.source)}
                          </p>
                        )}
                      </div>
                    </TableCell>

                    <TableCell className="py-3 font-mono text-xs text-muted-foreground">
                      {u.entitlement.plan === "pro_lifetime" &&
                      u.entitlement.isPro
                        ? "永久有效"
                        : formatAdminDateTime(u.entitlement.expiresAt, timeZone)}
                    </TableCell>

                    <TableCell className="py-3 font-mono text-xs text-muted-foreground">
                      {formatAdminDateTime(u.createdAt, timeZone)}
                    </TableCell>

                    <TableCell className="px-4 py-3 text-right">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => void loadUserDetail(u.id)}
                        >
                          查看档案
                        </Button>
                        <Button
                          type="button"
                          variant="secondary"
                          size="xs"
                          disabled={isArchived}
                          title={
                            isArchived
                              ? "已注销封存账号不可修改权益"
                              : "人工开通或顺延 Pro"
                          }
                          onClick={() =>
                            openGrantModal({
                              id: u.id,
                              name: u.name,
                              isPro: u.entitlement.isPro,
                            })
                          }
                        >
                          {u.entitlement.isPro ? "顺延 Pro" : "开通 Pro"}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
        {pagination}
      </div>

      {/* 单用户侧滑运营档案抽屉 */}
      <AdminSlideDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        title={
          !detailLoading &&
          !detailError &&
          detail &&
          detail.user.id === selectedUserId
            ? `用户运营档案 · ${detail.user.name || "未命名"}`
            : "用户运营档案"
        }
        description={
          selectedUserId ? `用户 ID：${selectedUserId}（仅含账号与权益运营信息，不含健康明细）` : undefined
        }
        footer={
          !detailLoading &&
          !detailError &&
          detail &&
          detail.user.id === selectedUserId ? (
            <>
              {detail.entitlement.isPro && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  disabled={detail.user.accountStatus === "archived"}
                  onClick={() =>
                    openRevokeModal({
                      id: detail.user.id,
                      name: detail.user.name,
                    })
                  }
                >
                  撤销 Pro 权益
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                disabled={detail.user.accountStatus === "archived"}
                onClick={() =>
                  openGrantModal({
                    id: detail.user.id,
                    name: detail.user.name,
                    isPro: detail.entitlement.isPro,
                  })
                }
              >
                <Crown className="size-3.5" aria-hidden />
                <span>
                  {detail.entitlement.isPro ? "顺延 / 调整 Pro" : "人工开通 Pro"}
                </span>
              </Button>
            </>
          ) : undefined
        }
      >
        {detailLoading ? (
          <div className="space-y-4 py-6" role="status" aria-label="正在读取用户档案">
            <div className="h-28 animate-pulse rounded-2xl bg-muted" />
            <div className="h-36 animate-pulse rounded-2xl bg-muted" />
            <div className="h-44 animate-pulse rounded-2xl bg-muted" />
          </div>
        ) : detailError ? (
          <div className="space-y-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
            <p className="text-destructive">{detailError}</p>
            {selectedUserId && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void loadUserDetail(selectedUserId)}
              >
                <RefreshCw className="size-3.5" aria-hidden />
                <span>重试加载</span>
              </Button>
            )}
          </div>
        ) : detail ? (
          <div className="space-y-5">
            {/* 1. 基础账号信息 */}
            <section className="space-y-3 rounded-2xl border bg-muted/25 p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                  <UserCheck className="size-3.5 text-primary" aria-hidden />
                  <span>账号基础状态</span>
                </h3>
                <AccountStatusBadge
                  status={detail.user.accountStatus}
                  timeZone={timeZone}
                />
              </div>

              <dl className="grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">用户 ID</dt>
                  <dd className="mt-0.5 flex items-center gap-1 font-mono break-all">
                    <span>{detail.user.id}</span>
                    <CopyTextButton
                      text={detail.user.id}
                      label="复制用户 ID"
                      copiedMessage="用户 ID 已复制"
                    />
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">昵称</dt>
                  <dd className="mt-0.5 font-medium">{detail.user.name || "—"}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">手机号</dt>
                  <dd className="mt-0.5 flex items-center gap-1 font-mono">
                    {detail.user.phoneNumber ? (
                      <>
                        <span>{detail.user.phoneNumber}</span>
                        <CopyTextButton
                          text={detail.user.phoneNumber}
                          label="复制手机号"
                          copiedMessage="手机号已复制"
                        />
                      </>
                    ) : (
                      <span className="text-muted-foreground">未绑定</span>
                    )}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">邮箱</dt>
                  <dd className="mt-0.5 font-mono break-all">
                    {isPhoneSyntheticEmail(detail.user.email)
                      ? "手机号注册内部占位邮箱"
                      : detail.user.email}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">当前有效会话 / 设备数</dt>
                  <dd className="mt-0.5 flex items-center gap-2 font-medium tabular-nums">
                    <span>{detail.activeSessionCount} 个活跃会话</span>
                    <span className="text-muted-foreground">·</span>
                    <span className="inline-flex items-center gap-1">
                      <Smartphone className="size-3 text-muted-foreground" aria-hidden />
                      {detail.deviceCount} 台推送设备
                    </span>
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">注册时间</dt>
                  <dd className="mt-0.5 font-mono">
                    {formatAdminDateTime(detail.user.createdAt, timeZone)}
                  </dd>
                </div>
                {detail.user.deletionEffectiveAt && (
                  <div className="sm:col-span-2">
                    <dt className="text-destructive">注销冷静期届满时间</dt>
                    <dd className="mt-0.5 font-mono text-destructive">
                      {formatAdminDateTime(
                        detail.user.deletionEffectiveAt,
                        timeZone,
                      )}
                    </dd>
                  </div>
                )}
                {detail.user.deletedAt && (
                  <div className="sm:col-span-2">
                    <dt className="text-destructive">正式封存时间</dt>
                    <dd className="mt-0.5 font-mono text-destructive">
                      {formatAdminDateTime(detail.user.deletedAt, timeZone)}
                    </dd>
                  </div>
                )}
              </dl>
            </section>

            {/* 2. Pro 权益与今日 AI 额度快照 */}
            <section className="space-y-3 rounded-2xl border bg-card p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                  <Sparkles className="size-3.5 text-primary" aria-hidden />
                  <span>Pro 权益与当日云端 AI 额度</span>
                </h3>
                <Badge variant={detail.entitlement.isPro ? "default" : "outline"}>
                  {detail.entitlement.isPro ? "实时有效 Pro" : "当前免费额度"}
                </Badge>
              </div>

              <dl className="grid grid-cols-2 gap-2.5 text-xs">
                <div>
                  <dt className="text-muted-foreground">当前套餐 / 状态</dt>
                  <dd className="mt-0.5 font-medium">
                    {formatAdminPlanLabel(detail.entitlement.plan)} ·{" "}
                    {formatAdminEntitlementStatusLabel(detail.entitlement.status)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">来源渠道</dt>
                  <dd className="mt-0.5 font-medium">
                    {formatAdminSourceLabel(detail.entitlement.source)}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">到期时间</dt>
                  <dd className="mt-0.5 font-mono">
                    {detail.entitlement.plan === "pro_lifetime" &&
                    detail.entitlement.isPro
                      ? "永久有效"
                      : formatAdminDateTime(
                          detail.entitlement.expiresAt,
                          timeZone,
                        )}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">AI 隐私知情同意</dt>
                  <dd className="mt-0.5">
                    {detail.aiConsent.granted ? (
                      <span>
                        已同意（v{detail.aiConsent.version}）
                      </span>
                    ) : (
                      <span className="text-muted-foreground">尚未授权</span>
                    )}
                  </dd>
                </div>
                {detail.entitlement.externalSubId && (
                  <div className="col-span-2">
                    <dt className="text-muted-foreground">外部订阅标识</dt>
                    <dd className="mt-0.5 font-mono break-all">
                      {detail.entitlement.externalSubId}
                    </dd>
                  </div>
                )}
              </dl>

              <div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
                <div className="rounded-xl border bg-muted/30 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">今日视觉识图配额</span>
                    <span className="font-mono font-medium tabular-nums">
                      剩余 {detail.aiQuotas.vision.remaining}
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-muted-foreground tabular-nums">
                    已用 {detail.aiQuotas.vision.usedToday} / 上限{" "}
                    {detail.aiQuotas.vision.dailyLimit}
                  </p>
                </div>

                <div className="rounded-xl border bg-muted/30 p-3 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">今日文本估算配额</span>
                    <span className="font-mono font-medium tabular-nums">
                      剩余 {detail.aiQuotas.text.remaining}
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-muted-foreground tabular-nums">
                    已用 {detail.aiQuotas.text.usedToday} / 上限{" "}
                    {detail.aiQuotas.text.dailyLimit}
                  </p>
                </div>
              </div>
            </section>

            {/* 3. 近期订阅与授权流水 */}
            <section className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                  近期订阅与授权流水（近 20 条）
                </h3>
                <Link
                  href={`/admin/subscription-events?userId=${encodeURIComponent(
                    detail.user.id,
                  )}`}
                  onClick={() => setDrawerOpen(false)}
                  className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                >
                  <span>在全局流水中查看</span>
                  <ExternalLink className="size-3" aria-hidden />
                </Link>
              </div>

              {detail.recentSubscriptionEvents.length === 0 ? (
                <p className="rounded-xl border bg-muted/25 py-6 text-center text-xs text-muted-foreground">
                  暂无订阅、兑换码或人工授权流水记录。
                </p>
              ) : (
                <div className="divide-y rounded-xl border bg-card">
                  {detail.recentSubscriptionEvents.map((evt) => (
                    <div
                      key={evt.id}
                      className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge variant="secondary" className="text-[10px]">
                            {formatAdminSourceLabel(evt.source)}
                          </Badge>
                          <span className="font-mono font-medium">
                            {evt.eventType}
                          </span>
                        </div>
                        <p className="truncate font-mono text-[11px] text-muted-foreground">
                          {evt.externalEventId}
                        </p>
                        <p className="font-mono text-[10px] text-muted-foreground">
                          {formatAdminDateTime(evt.createdAt, timeZone)}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() =>
                          setJsonSnapshot({
                            title: `审计事件 · ${evt.eventType}`,
                            subtitle: evt.externalEventId,
                            payload: evt.rawSummary,
                          })
                        }
                      >
                        <FileJson className="size-3.5" aria-hidden />
                        <span>快照</span>
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        ) : null}
      </AdminSlideDrawer>

      {/* 人工开通 / 顺延 Pro 弹窗 */}
      <Dialog
        open={Boolean(grantTarget)}
        onOpenChange={(open) => {
          if (!open && !grantSubmitting) setGrantTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {grantTarget?.isPro ? "顺延 / 调整 Pro 会员" : "人工开通 Pro 会员"}
            </DialogTitle>
            <DialogDescription>
              目标用户：{grantTarget?.name || "未命名"}（
              <span className="font-mono text-xs">{grantTarget?.id}</span>
              ）。操作将实时写入权益快照并记入幂等审计账本。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleGrantSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="grant-plan">授权套餐档位</Label>
              <AdminNativeSelect
                id="grant-plan"
                value={grantPlan}
                disabled={grantSubmitting}
                onChange={(e) => {
                  const next = e.target.value as
                    | "pro_monthly"
                    | "pro_yearly"
                    | "pro_lifetime";
                  setGrantPlan(next);
                  if (next === "pro_monthly") setGrantDays("30");
                  if (next === "pro_yearly") setGrantDays("365");
                }}
              >
                <option value="pro_monthly">Pro 月卡（周期档）</option>
                <option value="pro_yearly">Pro 年卡（周期档）</option>
                <option value="pro_lifetime">Pro 终身（永久免到期）</option>
              </AdminNativeSelect>
            </div>

            {grantPlan !== "pro_lifetime" && (
              <div className="space-y-3 rounded-xl border bg-muted/25 p-3">
                <div
                  role="group"
                  aria-label="有效期设置方式"
                  className="flex items-center gap-2 text-xs"
                >
                  <button
                    type="button"
                    aria-pressed={grantDurationMode === "days"}
                    disabled={grantSubmitting}
                    onClick={() => setGrantDurationMode("days")}
                    className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                      grantDurationMode === "days"
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    按有效天数发放
                  </button>
                  <button
                    type="button"
                    aria-pressed={grantDurationMode === "datetime"}
                    disabled={grantSubmitting}
                    onClick={() => setGrantDurationMode("datetime")}
                    className={`rounded-lg px-2.5 py-1 font-medium transition-colors ${
                      grantDurationMode === "datetime"
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    指定到期时间
                  </button>
                </div>

                {grantDurationMode === "days" ? (
                  <div className="space-y-2">
                    <Label htmlFor="grant-days">有效天数（1–3650 天）</Label>
                    <Input
                      id="grant-days"
                      type="number"
                      min={1}
                      max={3650}
                      required
                      disabled={grantSubmitting}
                      value={grantDays}
                      onChange={(e) => setGrantDays(e.target.value)}
                      className="h-10"
                    />
                    <label className="flex cursor-pointer items-start gap-2 pt-1 text-xs leading-5 text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={grantExtend}
                        disabled={grantSubmitting}
                        onChange={(e) => setGrantExtend(e.target.checked)}
                        className="mt-1 size-4 rounded border-input accent-primary"
                      />
                      <span>
                        若该用户当前已是有效 Pro，则在原到期时间基础上顺延（取消勾选则从当前时刻重新起算）
                      </span>
                    </label>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <Label htmlFor="grant-expires">
                      指定到期时刻（{timeZone}）
                    </Label>
                    <Input
                      id="grant-expires"
                      type="datetime-local"
                      required
                      disabled={grantSubmitting}
                      value={grantExpiresLocal}
                      onChange={(e) => setGrantExpiresLocal(e.target.value)}
                      className="h-10"
                    />
                  </div>
                )}
              </div>
            )}

            <div className="space-y-1.5">
              <Label htmlFor="grant-reason">授权原因备注（选填，记入审计流水）</Label>
              <Textarea
                id="grant-reason"
                maxLength={255}
                rows={2}
                disabled={grantSubmitting}
                placeholder="例如：客服补偿、早期内测核心用户…"
                value={grantReason}
                onChange={(e) => setGrantReason(e.target.value)}
              />
            </div>

            {grantError && (
              <p role="alert" className="text-xs leading-5 text-destructive">
                {grantError}
              </p>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={grantSubmitting}
                onClick={() => setGrantTarget(null)}
              >
                取消
              </Button>
              <Button type="submit" disabled={grantSubmitting}>
                {grantSubmitting && (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                )}
                <span>确认发放</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 人工撤销 Pro 二次确认弹窗 */}
      <Dialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open && !revokeSubmitting) setRevokeTarget(null);
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-destructive">
              <ShieldAlert className="size-4" aria-hidden />
              <span>确认撤销用户 Pro 会员权益？</span>
            </DialogTitle>
            <DialogDescription>
              撤销后，「{revokeTarget?.name || revokeTarget?.id}」的会员状态将立即变更为{" "}
              <code>revoked</code>、关闭自动续订并降级为免费 AI 配额，同时写入{" "}
              <code>ADMIN_REVOKE</code> 审计事件。
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleRevokeSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="revoke-reason">撤销原因（建议填写，记入审计账本）</Label>
              <Textarea
                id="revoke-reason"
                maxLength={255}
                rows={2}
                disabled={revokeSubmitting}
                placeholder="例如：误发回收、异常订单人工退款处理…"
                value={revokeReason}
                onChange={(e) => setRevokeReason(e.target.value)}
              />
            </div>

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
                <span>确认撤销</span>
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* 单条流水 JSON 弹窗 */}
      <AdminJsonDialog
        open={Boolean(jsonSnapshot)}
        onOpenChange={(open) => {
          if (!open) setJsonSnapshot(null);
        }}
        title={jsonSnapshot?.title ?? "审计快照"}
        subtitle={jsonSnapshot?.subtitle}
        payload={jsonSnapshot?.payload}
      />
    </div>
  );
}
