import { redirect } from "next/navigation";
import {
  AdminMigrationNotice,
  AdminPagination,
} from "@/components/admin/admin-server-ui";
import { AdminSubscriptionEventsManager } from "@/components/admin/admin-subscription-events-manager";
import { requireAdminPageSession } from "@/lib/admin-auth";
import {
  adminListSubscriptionEventsQuerySchema,
  isMysqlSchemaNotMigratedError,
  listAdminSubscriptionEvents,
} from "@/services/admin";

function firstParam(val: string | string[] | undefined): string | undefined {
  return Array.isArray(val) ? val[0] : val;
}

export default async function AdminSubscriptionEventsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPageSession();
  const raw = await searchParams;
  const parsed = adminListSubscriptionEventsQuerySchema.safeParse({
    userId: firstParam(raw.userId),
    source: firstParam(raw.source),
    eventType: firstParam(raw.eventType),
    q: firstParam(raw.q),
    page: firstParam(raw.page),
    pageSize: firstParam(raw.pageSize),
  });

  const query = parsed.success
    ? parsed.data
    : {
        userId: "",
        source: "all" as const,
        eventType: "",
        q: "",
        page: 1,
        pageSize: 20,
      };

  const timeZone = process.env.APP_TIMEZONE ?? "Asia/Shanghai";

  let result: Awaited<ReturnType<typeof listAdminSubscriptionEvents>> | null =
    null;
  let notMigrated = false;

  try {
    result = await listAdminSubscriptionEvents(query);
  } catch (error) {
    if (isMysqlSchemaNotMigratedError(error)) {
      notMigrated = true;
    } else {
      throw error;
    }
  }

  if (notMigrated || !result) {
    return (
      <AdminMigrationNotice
        pageTitle="订阅与授权审计流水"
        subtitle="全渠道交易、兑换码核销与人工授权幂等账本"
      />
    );
  }

  function buildPageHref(nextPage: number): string {
    const params = new URLSearchParams();
    if (query.q) params.set("q", query.q);
    if (query.source !== "all") params.set("source", query.source);
    if (query.eventType) params.set("eventType", query.eventType);
    if (query.userId) params.set("userId", query.userId);
    if (query.pageSize !== 20) params.set("pageSize", String(query.pageSize));
    if (nextPage > 1) params.set("page", String(nextPage));
    const qs = params.toString();
    return qs
      ? `/admin/subscription-events?${qs}`
      : "/admin/subscription-events";
  }

  const maxPage = Math.max(1, Math.ceil(result.total / result.pageSize));
  if (result.total > 0 && query.page > maxPage) {
    redirect(buildPageHref(maxPage));
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          订阅与授权审计流水
        </h1>
        <p className="text-xs leading-5 text-muted-foreground">
          汇总展示 App Store、兑换码、后台人工授权等全渠道幂等事件账本，支持客服快速排查「付款未到账」「兑换码核销归属」及人工操作快照。
        </p>
      </div>

      <AdminSubscriptionEventsManager
        key={`${query.q}|${query.source}|${query.eventType}|${query.userId}`}
        items={result.items}
        total={result.total}
        initialFilters={{
          q: query.q,
          source: query.source,
          eventType: query.eventType,
          userId: query.userId,
        }}
        timeZone={timeZone}
        pagination={
          <AdminPagination
            page={result.page}
            pageSize={result.pageSize}
            total={result.total}
            buildHref={buildPageHref}
          />
        }
      />
    </div>
  );
}
