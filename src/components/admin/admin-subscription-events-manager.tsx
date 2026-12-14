"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  FileJson,
  LoaderCircle,
  RotateCcw,
  Search,
  UserRound,
  X,
} from "lucide-react";
import {
  AdminJsonDialog,
  AdminNativeSelect,
  CopyTextButton,
} from "@/components/admin/admin-client-ui";
import {
  formatAdminDateTime,
  formatAdminSourceLabel,
  isPhoneSyntheticEmail,
} from "@/components/admin/admin-format";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import type { AdminSubscriptionEventItem } from "@/services/admin";

type EventSourceFilter =
  | "all"
  | "app_store"
  | "promo_code"
  | "admin_grant"
  | "wechat"
  | "alipay";

type EventsFilterState = {
  q: string;
  source: EventSourceFilter;
  eventType: string;
  userId: string;
};

function buildEventsUrl(filters: EventsFilterState, page = 1): string {
  const params = new URLSearchParams();
  if (filters.q.trim()) params.set("q", filters.q.trim());
  if (filters.source !== "all") params.set("source", filters.source);
  if (filters.eventType.trim()) {
    params.set("eventType", filters.eventType.trim());
  }
  if (filters.userId.trim()) params.set("userId", filters.userId.trim());
  if (page > 1) params.set("page", String(page));
  const qs = params.toString();
  return qs
    ? `/admin/subscription-events?${qs}`
    : "/admin/subscription-events";
}

function summarizePayloadBrief(
  raw: Record<string, unknown> | null,
): string {
  if (!raw) return "—";
  const parts: string[] = [];
  if (typeof raw.code === "string" && raw.code) {
    parts.push(`码: ${raw.code}`);
  }
  if (typeof raw.actor === "string" && raw.actor) {
    parts.push(`操作人: ${raw.actor.slice(0, 12)}`);
  }
  if (typeof raw.reason === "string" && raw.reason.trim()) {
    parts.push(`备注: ${raw.reason.trim()}`);
  }
  if (
    parts.length === 0 &&
    typeof raw.productId === "string" &&
    raw.productId
  ) {
    parts.push(`商品: ${raw.productId}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "含 JSON 审计明细";
}

export function AdminSubscriptionEventsManager({
  items,
  total,
  initialFilters,
  timeZone,
  pagination,
}: {
  items: AdminSubscriptionEventItem[];
  total: number;
  initialFilters: EventsFilterState;
  timeZone: string;
  pagination?: React.ReactNode;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [keyword, setKeyword] = useState(initialFilters.q);
  const [sourceFilter, setSourceFilter] = useState(initialFilters.source);
  const [eventType, setEventType] = useState(initialFilters.eventType);
  const [snapshot, setSnapshot] = useState<AdminSubscriptionEventItem | null>(
    null,
  );

  const hasActiveFilters =
    initialFilters.q !== "" ||
    initialFilters.source !== "all" ||
    initialFilters.eventType !== "" ||
    initialFilters.userId !== "";

  function applyFilters(next: EventsFilterState) {
    startTransition(() => {
      router.push(buildEventsUrl(next, 1));
    });
  }

  return (
    <div className="space-y-4">
      {/* 检索工具栏 */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          applyFilters({
            q: keyword,
            source: sourceFilter,
            eventType,
            userId: initialFilters.userId,
          });
        }}
        className="space-y-3 rounded-2xl border bg-card p-4"
      >
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end">
          <div className="min-w-0 flex-1 space-y-1.5">
            <Label htmlFor="events-q" className="text-xs text-muted-foreground">
              综合检索
            </Label>
            <div className="relative">
              <Search
                aria-hidden
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                id="events-q"
                type="search"
                maxLength={120}
                placeholder="匹配幂等事件号 externalEventId、事件类型、用户 ID / 昵称 / 手机号 / 邮箱…"
                value={keyword}
                onChange={(e) => setKeyword(e.target.value)}
                className="h-10 pl-9"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:flex sm:items-end">
            <div className="space-y-1.5 sm:w-40">
              <Label
                htmlFor="events-source"
                className="text-xs text-muted-foreground"
              >
                来源渠道
              </Label>
              <AdminNativeSelect
                id="events-source"
                value={sourceFilter}
                onChange={(e) => {
                  const next = e.target.value as EventSourceFilter;
                  setSourceFilter(next);
                  applyFilters({
                    q: keyword,
                    source: next,
                    eventType,
                    userId: initialFilters.userId,
                  });
                }}
              >
                <option value="all">全部渠道</option>
                <option value="app_store">App Store</option>
                <option value="promo_code">兑换码</option>
                <option value="admin_grant">后台人工授权</option>
                <option value="wechat">微信支付</option>
                <option value="alipay">支付宝</option>
              </AdminNativeSelect>
            </div>

            <div className="space-y-1.5 sm:w-44">
              <Label
                htmlFor="events-type"
                className="text-xs text-muted-foreground"
              >
                事件类型（选填）
              </Label>
              <Input
                id="events-type"
                maxLength={64}
                placeholder="如 ADMIN_GRANT"
                value={eventType}
                onChange={(e) => setEventType(e.target.value)}
                className="h-10 font-mono text-xs uppercase placeholder:font-sans placeholder:normal-case"
              />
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
                  setSourceFilter("all");
                  setEventType("");
                  applyFilters({
                    q: "",
                    source: "all",
                    eventType: "",
                    userId: "",
                  });
                }}
                className="h-10 gap-1.5"
              >
                <RotateCcw className="size-3.5" aria-hidden />
                <span>重置</span>
              </Button>
            )}
          </div>
        </div>

        {initialFilters.userId && (
          <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
            <span className="text-muted-foreground">限定单用户过滤：</span>
            <span className="inline-flex items-center gap-1.5 rounded-lg border bg-muted/50 px-2.5 py-1 font-mono text-foreground">
              <UserRound className="size-3 text-primary" aria-hidden />
              <span>{initialFilters.userId}</span>
              <button
                type="button"
                aria-label="移除限定用户过滤"
                onClick={() =>
                  applyFilters({
                    q: keyword,
                    source: sourceFilter,
                    eventType,
                    userId: "",
                  })
                }
                className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="size-3" aria-hidden />
              </button>
            </span>
          </div>
        )}
      </form>

      {/* 流水列表 */}
      <div className="overflow-hidden rounded-2xl border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/35 hover:bg-muted/35">
              <TableHead className="px-4">时间</TableHead>
              <TableHead>渠道</TableHead>
              <TableHead>事件类型</TableHead>
              <TableHead>幂等事件号（externalEventId）</TableHead>
              <TableHead>关联用户</TableHead>
              <TableHead>摘要备注</TableHead>
              <TableHead className="px-4 text-right">审计载荷</TableHead>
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
                    ? "当前暂无订阅、兑换码或人工授权审计流水。"
                    : "没有找到符合当前筛选条件的审计事件。"}
                </TableCell>
              </TableRow>
            ) : (
              items.map((evt) => (
                <TableRow key={evt.id}>
                  <TableCell className="px-4 py-3 font-mono text-xs text-muted-foreground">
                    {formatAdminDateTime(evt.createdAt, timeZone)}
                  </TableCell>

                  <TableCell className="py-3">
                    <Badge variant="secondary">
                      {formatAdminSourceLabel(evt.source)}
                    </Badge>
                  </TableCell>

                  <TableCell className="py-3">
                    <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs font-medium">
                      {evt.eventType}
                    </code>
                  </TableCell>

                  <TableCell className="py-3">
                    <div className="flex items-center gap-1 font-mono text-xs">
                      <span
                        className="max-w-48 truncate"
                        title={evt.externalEventId}
                      >
                        {evt.externalEventId}
                      </span>
                      <CopyTextButton
                        text={evt.externalEventId}
                        label={`复制事件号 ${evt.externalEventId}`}
                        copiedMessage="事件号已复制"
                      />
                    </div>
                  </TableCell>

                  <TableCell className="py-3 text-xs">
                    {evt.user ? (
                      <div className="space-y-0.5">
                        <Link
                          href={`/admin/users?q=${encodeURIComponent(
                            evt.user.id,
                          )}`}
                          className="font-medium text-primary hover:underline"
                        >
                          {evt.user.name || "未命名用户"}
                        </Link>
                        <p className="font-mono text-[11px] text-muted-foreground">
                          {evt.user.phoneNumber
                            ? evt.user.phoneNumber
                            : isPhoneSyntheticEmail(evt.user.email)
                              ? evt.user.id.slice(0, 12)
                              : evt.user.email}
                        </p>
                      </div>
                    ) : evt.userId ? (
                      <span className="font-mono text-muted-foreground">
                        {evt.userId}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">无关联用户</span>
                    )}
                  </TableCell>

                  <TableCell className="max-w-52 truncate py-3 text-xs text-muted-foreground">
                    {summarizePayloadBrief(evt.rawSummary)}
                  </TableCell>

                  <TableCell className="px-4 py-3 text-right">
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => setSnapshot(evt)}
                    >
                      <FileJson className="size-3.5" aria-hidden />
                      <span>查看 JSON</span>
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
        {pagination}
      </div>

      {/* JSON 审计快照查看弹窗 */}
      <AdminJsonDialog
        open={Boolean(snapshot)}
        onOpenChange={(open) => {
          if (!open) setSnapshot(null);
        }}
        title={
          snapshot
            ? `审计流水 · ${formatAdminSourceLabel(snapshot.source)} · ${snapshot.eventType}`
            : "审计流水"
        }
        subtitle={snapshot?.externalEventId}
        payload={snapshot?.rawSummary}
      />
    </div>
  );
}
