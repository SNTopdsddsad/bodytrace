/**
 * 后台管理系统一期核心运营服务：
 * 1. 运营总览（Dashboard KPI 与近 N 天注册/记餐活跃人数聚合趋势，不暴露单用户饮食/健康明细）；
 * 2. 用户查询与运营档案（含完整手机号、账号注销冷静期状态、实时 Pro 权益与当日 AI 配额）；
 * 3. Pro 会员人工开通/顺延/撤销（行锁事务写入 source = 'admin_grant' 并落库审计账本）；
 * 4. 兑换码列表、单码/批量生成与作废管理；
 * 5. 全局订阅/兑换/Webhook/人工授权审计流水检索。
 *
 * 隐私边界：严禁在本模块引入 energy、measurements、profile、meal-photos 等个人健康明细查询。
 */
import { randomBytes, randomUUID } from "node:crypto";
import { and, count, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  deviceToken,
  entitlementSources,
  foodReference,
  foodSubmission,
  mealEntry,
  promoCode,
  promoGrantPlans,
  session,
  subscriptionEvent,
  user,
  userEntitlement,
  type PromoCodeRow,
  type SubscriptionEventRow,
} from "@/db/schema";
import { computeAccountDeletionEffectiveAt } from "@/lib/account-deletion";
import { adminJsonResponse } from "@/lib/admin-auth";
import { shiftDate, todayStr } from "@/lib/date";
import { getAdminAiConfig } from "@/services/ai-config";
import { getAiQuotaSnapshot, type AiQuotasSnapshot } from "@/services/ai-quota";
import {
  computeEntitlementState,
  computePromoPeriodEnd,
  getAiConsentStatus,
  getEntitlementSnapshotForUser,
  type EntitlementPlan,
  type EntitlementView,
} from "@/services/entitlement";
import { escapeLikePattern } from "@/services/foods";

export class AdminServiceError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly httpStatus: number = 400,
  ) {
    super(message);
    this.name = "AdminServiceError";
  }
}

export function adminServiceErrorToResponse(error: unknown): Response {
  if (error instanceof AdminServiceError) {
    return adminJsonResponse(
      { error: error.message, code: error.code },
      error.httpStatus,
    );
  }
  if (isMysqlSchemaNotMigratedError(error)) {
    return adminJsonResponse(
      {
        error: "当前数据库尚未完成最新 Schema 迁移（请先执行 npm run db:migrate）",
        code: "SCHEMA_NOT_MIGRATED",
      },
      503,
    );
  }
  throw error;
}

/** 识别 MySQL 唯一索引/主键冲突错误（兼容 Drizzle 包装在 cause 内的场景）。 */
export function isMysqlDuplicateKeyError(error: unknown): boolean {
  const candidates: unknown[] = [error];
  if (error && typeof error === "object" && "cause" in error) {
    candidates.push((error as { cause?: unknown }).cause);
  }
  for (const item of candidates) {
    if (!item || typeof item !== "object") continue;
    const code = "code" in item ? (item as { code?: unknown }).code : undefined;
    const errno = "errno" in item ? (item as { errno?: unknown }).errno : undefined;
    if (code === "ER_DUP_ENTRY" || errno === 1062) return true;
  }
  return false;
}

/** 识别 MySQL 缺表/缺列错误（用于提示管理员先执行最新迁移）。 */
export function isMysqlSchemaNotMigratedError(error: unknown): boolean {
  const candidates: unknown[] = [error];
  if (error && typeof error === "object" && "cause" in error) {
    candidates.push((error as { cause?: unknown }).cause);
  }
  for (const item of candidates) {
    if (!item || typeof item !== "object") continue;
    const code = "code" in item ? (item as { code?: unknown }).code : undefined;
    const errno = "errno" in item ? (item as { errno?: unknown }).errno : undefined;
    if (
      code === "ER_NO_SUCH_TABLE" ||
      code === "ER_BAD_FIELD_ERROR" ||
      errno === 1146 ||
      errno === 1054
    ) {
      return true;
    }
  }
  return false;
}

/** 侧边栏轻量待办计数；仅在表尚未迁移时安全降级为 0，真实数据库故障正常向上抛出。 */
export async function getAdminSidebarBadges(): Promise<{
  pendingFoodSubmissions: number;
}> {
  try {
    const rows = await db
      .select({ total: count() })
      .from(foodSubmission)
      .where(eq(foodSubmission.status, "pending"));
    return { pendingFoodSubmissions: Number(rows[0]?.total ?? 0) };
  } catch (error) {
    if (isMysqlSchemaNotMigratedError(error)) {
      return { pendingFoodSubmissions: 0 };
    }
    throw error;
  }
}

/** 按应用时区（默认 Asia/Shanghai）格式化 UTC Date 为 YYYY-MM-DD。 */
export function formatDateInAppTz(
  date: Date,
  timeZone: string = process.env.APP_TIMEZONE ?? "Asia/Shanghai",
): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(date);
}

function toIsoOrNull(d: Date | null | undefined): string | null {
  return d ? d.toISOString() : null;
}

/* ==================== 1. 运营总览（GET /api/v1/admin/overview） ==================== */

export const adminOverviewQuerySchema = z.object({
  days: z.coerce.number().int().min(7).max(90).optional().default(30),
});

export type AdminOverviewDailyPoint = {
  date: string;
  newUsers: number;
  activeMealUsers: number;
};

export type AdminOverviewResponse = {
  generatedAt: string;
  timeZone: string;
  days: number;
  kpis: {
    totalUsers: number;
    pendingDeletionUsers: number;
    archivedUsers: number;
    newUsers7d: number;
    newUsers30d: number;
    activeProUsers: number;
    pendingFoodSubmissions: number;
    activePromoCodes: number;
    foodReferences: {
      total: number;
      cfcd: number;
      curated: number;
      community: number;
    };
    aiEnabled: boolean;
  };
  dailySeries: AdminOverviewDailyPoint[];
};

/** 构造连续日期列表与窗口内按业务日归桶的纯函数，便于单测验证跨月跨年与补零逻辑。 */
export function buildAdminOverviewDailySeries(params: {
  today: string;
  days: number;
  userCreatedAtDates: Date[];
  mealActiveByDate: Map<string, number>;
  timeZone?: string;
}): {
  dailySeries: AdminOverviewDailyPoint[];
  newUsers7d: number;
  newUsers30d: number;
} {
  const { today, days, userCreatedAtDates, mealActiveByDate } = params;
  const timeZone = params.timeZone ?? process.env.APP_TIMEZONE ?? "Asia/Shanghai";
  const seriesStart = shiftDate(today, -(days - 1));
  const sevenDayStart = shiftDate(today, -6);
  const thirtyDayStart = shiftDate(today, -29);

  const newUsersByDate = new Map<string, number>();
  let newUsers7d = 0;
  let newUsers30d = 0;

  for (const createdAt of userCreatedAtDates) {
    const bizDate = formatDateInAppTz(createdAt, timeZone);
    if (bizDate > today) continue;
    if (bizDate >= sevenDayStart) newUsers7d += 1;
    if (bizDate >= thirtyDayStart) newUsers30d += 1;
    if (bizDate >= seriesStart) {
      newUsersByDate.set(bizDate, (newUsersByDate.get(bizDate) ?? 0) + 1);
    }
  }

  const dailySeries: AdminOverviewDailyPoint[] = [];
  for (let offset = -(days - 1); offset <= 0; offset += 1) {
    const date = shiftDate(today, offset);
    dailySeries.push({
      date,
      newUsers: newUsersByDate.get(date) ?? 0,
      activeMealUsers: mealActiveByDate.get(date) ?? 0,
    });
  }

  return { dailySeries, newUsers7d, newUsers30d };
}

function buildActiveProSqlCondition(now: Date): SQL {
  return and(
    inArray(userEntitlement.status, ["trialing", "active", "grace_period"]),
    or(
      eq(userEntitlement.plan, "pro_lifetime"),
      and(
        inArray(userEntitlement.plan, ["pro_monthly", "pro_yearly"]),
        gt(userEntitlement.currentPeriodEnd, now),
      ),
    ),
  )!;
}

export async function getAdminOverview(
  query: z.infer<typeof adminOverviewQuerySchema>,
): Promise<AdminOverviewResponse> {
  const now = new Date();
  const timeZone = process.env.APP_TIMEZONE ?? "Asia/Shanghai";
  const today = todayStr();
  const seriesStart = shiftDate(today, -(query.days - 1));
  const userLookupStart = shiftDate(today, -(Math.max(query.days, 30) - 1));
  // 往前多留 26 小时冗余，确保任何正负时区下的首日注册都不会在 UTC 下界被裁掉
  const userLookupStartUtc = new Date(
    Date.parse(`${userLookupStart}T00:00:00Z`) - 26 * 60 * 60 * 1000,
  );

  const [
    userCounts,
    recentUserRows,
    activeProRows,
    pendingSubmissionRows,
    refSourceRows,
    activePromoRows,
    mealDailyRows,
    aiConfig,
  ] = await Promise.all([
    db
      .select({
        totalActive: sql<number>`COALESCE(SUM(CASE WHEN ${user.deletedAt} IS NULL THEN 1 ELSE 0 END), 0)`,
        pendingDeletion: sql<number>`COALESCE(SUM(CASE WHEN ${user.deletedAt} IS NULL AND ${user.deletionRequestedAt} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
        archived: sql<number>`COALESCE(SUM(CASE WHEN ${user.deletedAt} IS NOT NULL THEN 1 ELSE 0 END), 0)`,
      })
      .from(user),
    db
      .select({ createdAt: user.createdAt })
      .from(user)
      .where(gte(user.createdAt, userLookupStartUtc)),
    db
      .select({ total: count() })
      .from(userEntitlement)
      .innerJoin(user, eq(user.id, userEntitlement.userId))
      .where(and(isNull(user.deletedAt), buildActiveProSqlCondition(now))),
    db
      .select({ total: count() })
      .from(foodSubmission)
      .where(eq(foodSubmission.status, "pending")),
    db
      .select({
        source: foodReference.source,
        total: count(),
      })
      .from(foodReference)
      .groupBy(foodReference.source),
    db
      .select({ total: count() })
      .from(promoCode)
      .where(
        and(
          sql`${promoCode.redeemedCount} < ${promoCode.maxRedemptions}`,
          or(isNull(promoCode.expiresAt), gt(promoCode.expiresAt, now)),
        ),
      ),
    db
      .select({
        date: mealEntry.date,
        activeUsers: sql<number>`COUNT(DISTINCT ${mealEntry.userId})`,
      })
      .from(mealEntry)
      .where(and(gte(mealEntry.date, seriesStart), lte(mealEntry.date, today)))
      .groupBy(mealEntry.date),
    getAdminAiConfig(),
  ]);

  const refCounts = { cfcd: 0, curated: 0, community: 0 };
  for (const row of refSourceRows) {
    if (row.source === "cfcd") refCounts.cfcd = Number(row.total);
    else if (row.source === "curated") refCounts.curated = Number(row.total);
    else if (row.source === "community") refCounts.community = Number(row.total);
  }

  const mealActiveByDate = new Map<string, number>();
  for (const row of mealDailyRows) {
    mealActiveByDate.set(row.date, Number(row.activeUsers));
  }

  const { dailySeries, newUsers7d, newUsers30d } = buildAdminOverviewDailySeries({
    today,
    days: query.days,
    userCreatedAtDates: recentUserRows.map((row) => row.createdAt),
    mealActiveByDate,
    timeZone,
  });

  const userSummary = userCounts[0];

  return {
    generatedAt: now.toISOString(),
    timeZone,
    days: query.days,
    kpis: {
      totalUsers: Number(userSummary?.totalActive ?? 0),
      pendingDeletionUsers: Number(userSummary?.pendingDeletion ?? 0),
      archivedUsers: Number(userSummary?.archived ?? 0),
      newUsers7d,
      newUsers30d,
      activeProUsers: Number(activeProRows[0]?.total ?? 0),
      pendingFoodSubmissions: Number(pendingSubmissionRows[0]?.total ?? 0),
      activePromoCodes: Number(activePromoRows[0]?.total ?? 0),
      foodReferences: {
        total: refCounts.cfcd + refCounts.curated + refCounts.community,
        ...refCounts,
      },
      aiEnabled: aiConfig.aiEnabled,
    },
    dailySeries,
  };
}

/* ==================== 2. 用户查询与运营档案（GET /api/v1/admin/users） ==================== */

export const adminUserAccountStatuses = [
  "all",
  "active",
  "pending_deletion",
  "archived",
] as const;

export const adminUserTiers = ["all", "free", "pro", "expired"] as const;

export const adminListUsersQuerySchema = z.object({
  q: z.string().trim().max(120).optional().default(""),
  accountStatus: z.enum(adminUserAccountStatuses).optional().default("all"),
  tier: z.enum(adminUserTiers).optional().default("all"),
  page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

export type AdminAccountStatus = "active" | "pending_deletion" | "archived";

export type AdminUserListItem = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  phoneNumber: string | null;
  phoneNumberVerified: boolean;
  accountStatus: AdminAccountStatus;
  deletionRequestedAt: string | null;
  deletionEffectiveAt: string | null;
  deletedAt: string | null;
  deletionRestoredAt: string | null;
  createdAt: string;
  updatedAt: string;
  entitlement: EntitlementView;
};

export function resolveAccountStatus(row: {
  deletedAt: Date | null;
  deletionRequestedAt: Date | null;
}): AdminAccountStatus {
  if (row.deletedAt) return "archived";
  if (row.deletionRequestedAt) return "pending_deletion";
  return "active";
}

function serializeAdminUserCore(row: {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  phoneNumber: string | null;
  phoneNumberVerified: boolean;
  deletionRequestedAt: Date | null;
  deletedAt: Date | null;
  deletionRestoredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  const accountStatus = resolveAccountStatus(row);
  const deletionEffectiveAt =
    accountStatus === "pending_deletion" && row.deletionRequestedAt
      ? computeAccountDeletionEffectiveAt(row.deletionRequestedAt).toISOString()
      : null;

  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.emailVerified,
    phoneNumber: row.phoneNumber,
    phoneNumberVerified: row.phoneNumberVerified,
    accountStatus,
    deletionRequestedAt: toIsoOrNull(row.deletionRequestedAt),
    deletionEffectiveAt,
    deletedAt: toIsoOrNull(row.deletedAt),
    deletionRestoredAt: toIsoOrNull(row.deletionRestoredAt),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listAdminUsers(
  query: z.infer<typeof adminListUsersQuerySchema>,
): Promise<{
  items: AdminUserListItem[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const now = new Date();
  const conditions: SQL[] = [];

  if (query.q) {
    const pattern = `%${escapeLikePattern(query.q.toLowerCase())}%`;
    conditions.push(
      sql`(
        LOWER(${user.id}) LIKE ${pattern} ESCAPE ${"\\"}
        OR LOWER(${user.name}) LIKE ${pattern} ESCAPE ${"\\"}
        OR LOWER(${user.email}) LIKE ${pattern} ESCAPE ${"\\"}
        OR LOWER(COALESCE(${user.phoneNumber}, '')) LIKE ${pattern} ESCAPE ${"\\"}
      )`,
    );
  }

  if (query.accountStatus === "active") {
    conditions.push(isNull(user.deletedAt), isNull(user.deletionRequestedAt));
  } else if (query.accountStatus === "pending_deletion") {
    conditions.push(isNull(user.deletedAt), isNotNull(user.deletionRequestedAt));
  } else if (query.accountStatus === "archived") {
    conditions.push(isNotNull(user.deletedAt));
  }

  const activeProCond = buildActiveProSqlCondition(now);
  const expiredOrRevokedCond = and(
    isNotNull(userEntitlement.userId),
    or(
      inArray(userEntitlement.status, ["expired", "revoked"]),
      and(
        inArray(userEntitlement.status, ["trialing", "active", "grace_period"]),
        inArray(userEntitlement.plan, ["pro_monthly", "pro_yearly"]),
        or(isNull(userEntitlement.currentPeriodEnd), lte(userEntitlement.currentPeriodEnd, now)),
      ),
    ),
  )!;

  if (query.tier === "pro") {
    conditions.push(activeProCond);
  } else if (query.tier === "expired") {
    conditions.push(expiredOrRevokedCond);
  } else if (query.tier === "free") {
    conditions.push(
      or(
        isNull(userEntitlement.userId),
        eq(userEntitlement.status, "none"),
        and(
          eq(userEntitlement.plan, "free"),
          sql`${userEntitlement.status} NOT IN ('expired', 'revoked')`,
        ),
      )!,
    );
  }

  const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (query.page - 1) * query.pageSize;

  const [countRows, rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(user)
      .leftJoin(userEntitlement, eq(userEntitlement.userId, user.id))
      .where(whereExpr),
    db
      .select({
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          emailVerified: user.emailVerified,
          phoneNumber: user.phoneNumber,
          phoneNumberVerified: user.phoneNumberVerified,
          deletionRequestedAt: user.deletionRequestedAt,
          deletedAt: user.deletedAt,
          deletionRestoredAt: user.deletionRestoredAt,
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
        },
        entitlement: {
          plan: userEntitlement.plan,
          status: userEntitlement.status,
          source: userEntitlement.source,
          currentPeriodEnd: userEntitlement.currentPeriodEnd,
          autoRenew: userEntitlement.autoRenew,
        },
      })
      .from(user)
      .leftJoin(userEntitlement, eq(userEntitlement.userId, user.id))
      .where(whereExpr)
      .orderBy(desc(user.createdAt), desc(user.id))
      .limit(query.pageSize)
      .offset(offset),
  ]);

  const items: AdminUserListItem[] = rows.map((row) => ({
    ...serializeAdminUserCore(row.user),
    entitlement: computeEntitlementState(
      row.entitlement?.plan ? row.entitlement : null,
      now,
    ),
  }));

  return {
    items,
    total: Number(countRows[0]?.total ?? 0),
    page: query.page,
    pageSize: query.pageSize,
  };
}

export type AdminUserDetailResponse = {
  user: ReturnType<typeof serializeAdminUserCore>;
  entitlement: EntitlementView & {
    externalSubId: string | null;
    trialUsedAt: string | null;
    updatedAt: string | null;
  };
  aiQuotas: AiQuotasSnapshot;
  aiConsent: {
    granted: boolean;
    version: number;
    grantedAt: string | null;
  };
  activeSessionCount: number;
  deviceCount: number;
  recentSubscriptionEvents: Array<{
    id: string;
    source: SubscriptionEventRow["source"];
    externalEventId: string;
    eventType: string;
    rawSummary: Record<string, unknown> | null;
    createdAt: string;
  }>;
};

export async function getAdminUserDetail(
  userId: string,
): Promise<AdminUserDetailResponse | null> {
  const cleanId = userId.trim();
  if (!cleanId) return null;

  const now = new Date();
  const [userRow] = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      emailVerified: user.emailVerified,
      phoneNumber: user.phoneNumber,
      phoneNumberVerified: user.phoneNumberVerified,
      deletionRequestedAt: user.deletionRequestedAt,
      deletedAt: user.deletedAt,
      deletionRestoredAt: user.deletionRestoredAt,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    })
    .from(user)
    .where(eq(user.id, cleanId));

  if (!userRow) return null;

  const [
    [entRow],
    aiConsent,
    [sessionCountRow],
    [deviceCountRow],
    eventRows,
  ] = await Promise.all([
    db.select().from(userEntitlement).where(eq(userEntitlement.userId, cleanId)),
    getAiConsentStatus(cleanId),
    db
      .select({ total: count() })
      .from(session)
      .where(and(eq(session.userId, cleanId), gt(session.expiresAt, now))),
    db
      .select({ total: count() })
      .from(deviceToken)
      .where(eq(deviceToken.userId, cleanId)),
    db
      .select()
      .from(subscriptionEvent)
      .where(eq(subscriptionEvent.userId, cleanId))
      .orderBy(desc(subscriptionEvent.createdAt), desc(subscriptionEvent.id))
      .limit(20),
  ]);

  const entitlementView = computeEntitlementState(entRow, now);
  const aiQuotas = await getAiQuotaSnapshot(cleanId, entitlementView.isPro);

  return {
    user: serializeAdminUserCore(userRow),
    entitlement: {
      ...entitlementView,
      externalSubId: entRow?.externalSubId ?? null,
      trialUsedAt: toIsoOrNull(entRow?.trialUsedAt),
      updatedAt: toIsoOrNull(entRow?.updatedAt),
    },
    aiQuotas,
    aiConsent,
    activeSessionCount: Number(sessionCountRow?.total ?? 0),
    deviceCount: Number(deviceCountRow?.total ?? 0),
    recentSubscriptionEvents: eventRows.map((evt) => ({
      id: evt.id,
      source: evt.source,
      externalEventId: evt.externalEventId,
      eventType: evt.eventType,
      rawSummary: evt.rawSummary ?? null,
      createdAt: evt.createdAt.toISOString(),
    })),
  };
}

/* ==================== 3. 人工 Pro 会员授权 / 撤销 ==================== */

const adminGrantEntitlementSchema = z
  .object({
    action: z.literal("grant"),
    plan: z.enum(promoGrantPlans),
    durationDays: z.number().int().min(1).max(3650).optional(),
    expiresAt: z.string().datetime().optional(),
    extendFromCurrent: z.boolean().optional().default(true),
    reason: z.string().trim().max(255).optional().nullable(),
  })
  .strict();

const adminRevokeEntitlementSchema = z
  .object({
    action: z.literal("revoke"),
    reason: z.string().trim().max(255).optional().nullable(),
  })
  .strict();

export const adminUpdateUserEntitlementSchema = z
  .discriminatedUnion("action", [
    adminGrantEntitlementSchema,
    adminRevokeEntitlementSchema,
  ])
  .superRefine((data, ctx) => {
    if (data.action !== "grant") return;
    if (data.durationDays !== undefined && data.expiresAt !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["durationDays"],
        message: "durationDays 与 expiresAt 只能二选一",
      });
    }
    if (
      data.plan !== "pro_lifetime" &&
      data.durationDays === undefined &&
      data.expiresAt === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["durationDays"],
        message: "周期订阅档位必须提供 durationDays 或 expiresAt",
      });
    }
  });

export type AdminUpdateUserEntitlementInput = z.infer<
  typeof adminUpdateUserEntitlementSchema
>;

/** 计算人工发放 Pro 的目标到期时间（纯函数，便于边界单测）。 */
export function resolveAdminGrantPeriodEnd(params: {
  plan: (typeof promoGrantPlans)[number];
  durationDays?: number;
  expiresAt?: string;
  extendFromCurrent: boolean;
  currentView: EntitlementView;
  currentPeriodEnd: Date | null;
  now?: Date;
}): Date | null {
  const now = params.now ?? new Date();
  if (params.plan === "pro_lifetime") return null;

  if (params.expiresAt !== undefined) {
    const parsed = new Date(params.expiresAt);
    if (Number.isNaN(parsed.getTime()) || parsed.getTime() <= now.getTime()) {
      throw new AdminServiceError(
        "指定的到期时间必须晚于当前时间",
        "INVALID_EXPIRES_AT",
        400,
      );
    }
    return parsed;
  }

  if (params.durationDays !== undefined) {
    return computePromoPeriodEnd({
      grantPlan: params.plan,
      durationDays: params.durationDays,
      currentPeriodEnd:
        params.extendFromCurrent && params.currentView.isPro
          ? params.currentPeriodEnd
          : null,
      now,
    });
  }

  throw new AdminServiceError(
    "周期订阅档位必须提供 durationDays 或 expiresAt",
    "MISSING_DURATION",
    400,
  );
}

export async function applyAdminUserEntitlement(
  userId: string,
  input: AdminUpdateUserEntitlementInput,
  actor: string,
): Promise<{
  entitlement: EntitlementView;
  quotas: AiQuotasSnapshot;
  event: {
    id: string;
    source: "admin_grant";
    externalEventId: string;
    eventType: "ADMIN_GRANT" | "ADMIN_REVOKE";
    rawSummary: Record<string, unknown>;
    createdAt: string;
  };
}> {
  const cleanUserId = userId.trim();
  const cleanReason = input.reason?.trim() || null;

  const createdEvent = await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({
        id: user.id,
        deletedAt: user.deletedAt,
      })
      .from(user)
      .where(eq(user.id, cleanUserId))
      .for("update");

    if (!owner) {
      throw new AdminServiceError("目标用户不存在", "USER_NOT_FOUND", 404);
    }
    if (owner.deletedAt) {
      throw new AdminServiceError(
        "该账号已注销封存，不允许修改会员权益",
        "USER_ARCHIVED",
        409,
      );
    }

    const [existingEnt] = await tx
      .select()
      .from(userEntitlement)
      .where(eq(userEntitlement.userId, cleanUserId))
      .for("update");

    const now = new Date();
    const currentView = computeEntitlementState(existingEnt, now);
    const previousSummary = {
      plan: existingEnt?.plan ?? "free",
      status: existingEnt?.status ?? "none",
      source: existingEnt?.source ?? null,
      currentPeriodEnd: toIsoOrNull(existingEnt?.currentPeriodEnd),
      autoRenew: existingEnt?.autoRenew ?? false,
    };

    if (input.action === "revoke") {
      if (!existingEnt || existingEnt.status === "none") {
        throw new AdminServiceError(
          "该用户当前没有可撤销的会员权益记录",
          "ENTITLEMENT_NOT_FOUND",
          400,
        );
      }

      await tx
        .update(userEntitlement)
        .set({
          status: "revoked",
          autoRenew: false,
          updatedAt: now,
        })
        .where(eq(userEntitlement.userId, cleanUserId));

      const eventId = randomUUID();
      const externalEventId = `admin_revoke:${eventId}`;
      const rawSummary = {
        actor,
        reason: cleanReason,
        action: "revoke",
        previous: previousSummary,
        next: {
          plan: existingEnt.plan,
          status: "revoked",
          source: existingEnt.source,
          currentPeriodEnd: toIsoOrNull(existingEnt.currentPeriodEnd),
          autoRenew: false,
        },
      };

      await tx.insert(subscriptionEvent).values({
        id: eventId,
        userId: cleanUserId,
        source: "admin_grant",
        externalEventId,
        eventType: "ADMIN_REVOKE",
        rawSummary,
        createdAt: now,
      });

      return {
        id: eventId,
        source: "admin_grant" as const,
        externalEventId,
        eventType: "ADMIN_REVOKE" as const,
        rawSummary,
        createdAt: now.toISOString(),
      };
    }

    const nextPeriodEnd = resolveAdminGrantPeriodEnd({
      plan: input.plan,
      durationDays: input.durationDays,
      expiresAt: input.expiresAt,
      extendFromCurrent: input.extendFromCurrent,
      currentView,
      currentPeriodEnd: existingEnt?.currentPeriodEnd ?? null,
      now,
    });

    const nextPlan: EntitlementPlan = input.plan;
    if (existingEnt) {
      await tx
        .update(userEntitlement)
        .set({
          plan: nextPlan,
          status: "active",
          source: "admin_grant",
          currentPeriodEnd: nextPeriodEnd,
          autoRenew: false,
          updatedAt: now,
        })
        .where(eq(userEntitlement.userId, cleanUserId));
    } else {
      await tx.insert(userEntitlement).values({
        userId: cleanUserId,
        plan: nextPlan,
        status: "active",
        source: "admin_grant",
        externalSubId: null,
        trialUsedAt: null,
        currentPeriodEnd: nextPeriodEnd,
        autoRenew: false,
        updatedAt: now,
      });
    }

    const eventId = randomUUID();
    const externalEventId = `admin_grant:${eventId}`;
    const rawSummary = {
      actor,
      reason: cleanReason,
      action: "grant",
      durationDays: input.durationDays ?? null,
      extendFromCurrent: input.extendFromCurrent,
      previous: previousSummary,
      next: {
        plan: nextPlan,
        status: "active",
        source: "admin_grant",
        currentPeriodEnd: toIsoOrNull(nextPeriodEnd),
        autoRenew: false,
      },
    };

    await tx.insert(subscriptionEvent).values({
      id: eventId,
      userId: cleanUserId,
      source: "admin_grant",
      externalEventId,
      eventType: "ADMIN_GRANT",
      rawSummary,
      createdAt: now,
    });

    return {
      id: eventId,
      source: "admin_grant" as const,
      externalEventId,
      eventType: "ADMIN_GRANT" as const,
      rawSummary,
      createdAt: now.toISOString(),
    };
  });

  const snapshot = await getEntitlementSnapshotForUser(cleanUserId);
  return {
    entitlement: snapshot.entitlement,
    quotas: snapshot.quotas,
    event: createdEvent,
  };
}

/* ==================== 4. Pro 兑换码管理（/api/v1/admin/promo-codes） ==================== */

export const adminPromoCodeStates = ["all", "active", "depleted", "expired"] as const;
export type PromoCodeLifecycleState = "active" | "depleted" | "expired";

export const adminListPromoCodesQuerySchema = z.object({
  q: z.string().trim().max(64).optional().default(""),
  status: z.enum(adminPromoCodeStates).optional().default("all"),
  grantPlan: z
    .enum(["all", ...promoGrantPlans])
    .optional()
    .default("all"),
  page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

const PROMO_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{3,63}$/;
const PROMO_PREFIX_PATTERN = /^[A-Z0-9][A-Z0-9_-]{0,15}$/;
const PROMO_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export const adminCreatePromoCodesSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(4)
      .max(64)
      .transform((val) => val.toUpperCase())
      .refine((val) => PROMO_CODE_PATTERN.test(val), {
        message: "兑换码仅允许 4-64 位字母、数字、连字符或下划线，且以字母或数字开头",
      })
      .optional(),
    prefix: z
      .string()
      .trim()
      .min(1)
      .max(16)
      .transform((val) => val.toUpperCase())
      .refine((val) => PROMO_PREFIX_PATTERN.test(val), {
        message: "前缀仅允许 1-16 位字母、数字、连字符或下划线，且以字母或数字开头",
      })
      .optional(),
    count: z.number().int().min(1).max(100).optional().default(1),
    grantPlan: z.enum(promoGrantPlans),
    durationDays: z.number().int().min(1).max(3650).nullable().optional(),
    maxRedemptions: z.number().int().min(1).max(100_000).optional().default(1),
    expiresAt: z.string().datetime().nullable().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (data.code && data.count > 1) {
      ctx.addIssue({
        code: "custom",
        path: ["count"],
        message: "指定自定义 code 时 count 必须为 1",
      });
    }
    if (data.code && data.prefix) {
      ctx.addIssue({
        code: "custom",
        path: ["prefix"],
        message: "自定义 code 与随机前缀 prefix 不能同时传入",
      });
    }
    if (
      data.grantPlan !== "pro_lifetime" &&
      (data.durationDays === undefined || data.durationDays === null)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["durationDays"],
        message: "非终身套餐必须指定正整数 durationDays",
      });
    }
  });

export const adminPatchPromoCodeSchema = z
  .object({
    maxRedemptions: z.number().int().min(1).max(100_000).optional(),
    expiresAt: z.string().datetime().nullable().optional(),
    revoke: z.boolean().optional(),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.maxRedemptions === undefined &&
      data.expiresAt === undefined &&
      data.revoke === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        path: [],
        message: "请至少提供一个要更新的字段",
      });
    }
    if (data.revoke && data.expiresAt !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["expiresAt"],
        message: "revoke=true 与 expiresAt 不能同时传入",
      });
    }
  });

export type AdminPromoCodeView = {
  code: string;
  grantPlan: PromoCodeRow["grantPlan"];
  durationDays: number | null;
  maxRedemptions: number;
  redeemedCount: number;
  remainingRedemptions: number;
  state: PromoCodeLifecycleState;
  expiresAt: string | null;
  createdAt: string;
};

export function computePromoCodeState(
  row: Pick<PromoCodeRow, "expiresAt" | "redeemedCount" | "maxRedemptions">,
  now: Date = new Date(),
): PromoCodeLifecycleState {
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) {
    return "expired";
  }
  if (row.redeemedCount >= row.maxRedemptions) {
    return "depleted";
  }
  return "active";
}

function serializePromoCodeRow(
  row: PromoCodeRow,
  now: Date = new Date(),
): AdminPromoCodeView {
  return {
    code: row.code,
    grantPlan: row.grantPlan,
    durationDays: row.durationDays,
    maxRedemptions: row.maxRedemptions,
    redeemedCount: row.redeemedCount,
    remainingRedemptions: Math.max(0, row.maxRedemptions - row.redeemedCount),
    state: computePromoCodeState(row, now),
    expiresAt: toIsoOrNull(row.expiresAt),
    createdAt: row.createdAt.toISOString(),
  };
}

/** 使用拒绝采样生成去除了 0/O/1/I/L 易混淆字符的随机兑换码。 */
export function generateRandomPromoCode(prefix?: string): string {
  const alphabetLen = PROMO_ALPHABET.length;
  const maxByte = Math.floor(256 / alphabetLen) * alphabetLen;
  let chars = "";
  while (chars.length < 8) {
    const buf = randomBytes(16);
    for (const byte of buf) {
      if (byte >= maxByte) continue;
      chars += PROMO_ALPHABET[byte % alphabetLen];
      if (chars.length === 8) break;
    }
  }
  const body = `${chars.slice(0, 4)}-${chars.slice(4, 8)}`;
  const cleanPrefix = prefix?.trim().toUpperCase();
  return cleanPrefix ? `${cleanPrefix}-${body}` : `BT-${body}`;
}

export async function listAdminPromoCodes(
  query: z.infer<typeof adminListPromoCodesQuerySchema>,
): Promise<{
  items: AdminPromoCodeView[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const now = new Date();
  const conditions: SQL[] = [];

  if (query.q) {
    const pattern = `%${escapeLikePattern(query.q.toUpperCase())}%`;
    conditions.push(sql`${promoCode.code} LIKE ${pattern} ESCAPE ${"\\"}`);
  }

  if (query.grantPlan !== "all") {
    conditions.push(eq(promoCode.grantPlan, query.grantPlan));
  }

  if (query.status === "expired") {
    conditions.push(and(isNotNull(promoCode.expiresAt), lte(promoCode.expiresAt, now))!);
  } else if (query.status === "depleted") {
    conditions.push(
      and(
        or(isNull(promoCode.expiresAt), gt(promoCode.expiresAt, now)),
        sql`${promoCode.redeemedCount} >= ${promoCode.maxRedemptions}`,
      )!,
    );
  } else if (query.status === "active") {
    conditions.push(
      and(
        or(isNull(promoCode.expiresAt), gt(promoCode.expiresAt, now)),
        sql`${promoCode.redeemedCount} < ${promoCode.maxRedemptions}`,
      )!,
    );
  }

  const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (query.page - 1) * query.pageSize;

  const [countRows, rows] = await Promise.all([
    db.select({ total: count() }).from(promoCode).where(whereExpr),
    db
      .select()
      .from(promoCode)
      .where(whereExpr)
      .orderBy(desc(promoCode.createdAt), desc(promoCode.code))
      .limit(query.pageSize)
      .offset(offset),
  ]);

  return {
    items: rows.map((row) => serializePromoCodeRow(row, now)),
    total: Number(countRows[0]?.total ?? 0),
    page: query.page,
    pageSize: query.pageSize,
  };
}

export async function createAdminPromoCodes(
  input: z.infer<typeof adminCreatePromoCodesSchema>,
): Promise<AdminPromoCodeView[]> {
  const now = new Date();
  const expiresAtDate = input.expiresAt ? new Date(input.expiresAt) : null;
  if (expiresAtDate && Number.isNaN(expiresAtDate.getTime())) {
    throw new AdminServiceError("expiresAt 日期格式无效", "INVALID_EXPIRES_AT", 400);
  }
  const durationDays =
    input.grantPlan === "pro_lifetime" ? null : (input.durationDays ?? null);

  const insertedRows = await db.transaction(async (tx) => {
    if (input.code) {
      const value = {
        code: input.code,
        grantPlan: input.grantPlan,
        durationDays,
        maxRedemptions: input.maxRedemptions,
        redeemedCount: 0,
        expiresAt: expiresAtDate,
        createdAt: now,
      };
      try {
        await tx.insert(promoCode).values(value);
      } catch (err) {
        if (isMysqlDuplicateKeyError(err)) {
          throw new AdminServiceError(
            `兑换码 ${input.code} 已存在`,
            "PROMO_CODE_EXISTS",
            409,
          );
        }
        throw err;
      }
      return [value];
    }

    const generated = new Set<string>();
    const maxAttempts = input.count * 8 + 20;
    let attempts = 0;

    while (generated.size < input.count && attempts < maxAttempts) {
      attempts += 1;
      const needed = input.count - generated.size;
      const batch: string[] = [];
      for (let i = 0; i < needed; i += 1) {
        const candidate = generateRandomPromoCode(input.prefix);
        if (!generated.has(candidate)) {
          batch.push(candidate);
        }
      }
      if (batch.length === 0) continue;

      const existing = await tx
        .select({ code: promoCode.code })
        .from(promoCode)
        .where(inArray(promoCode.code, batch));
      const existingSet = new Set(existing.map((r) => r.code));
      for (const candidate of batch) {
        if (!existingSet.has(candidate) && generated.size < input.count) {
          generated.add(candidate);
        }
      }
    }

    if (generated.size < input.count) {
      throw new AdminServiceError(
        "批量生成兑换码发生碰撞过多，请更换前缀后重试",
        "PROMO_GENERATION_COLLISION",
        500,
      );
    }

    const rowsToInsert: PromoCodeRow[] = [...generated].map((code) => ({
      code,
      grantPlan: input.grantPlan,
      durationDays,
      maxRedemptions: input.maxRedemptions,
      redeemedCount: 0,
      expiresAt: expiresAtDate,
      createdAt: now,
    }));

    await tx.insert(promoCode).values(rowsToInsert);
    return rowsToInsert;
  });

  return insertedRows.map((row) => serializePromoCodeRow(row, now));
}

export async function updateAdminPromoCode(
  rawCode: string,
  patch: z.infer<typeof adminPatchPromoCodeSchema>,
): Promise<AdminPromoCodeView | null> {
  const normalizedCode = rawCode.trim().toUpperCase();
  if (!normalizedCode) return null;

  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(promoCode)
      .where(eq(promoCode.code, normalizedCode))
      .for("update");
    if (!existing) return null;

    const nextSet: Partial<typeof promoCode.$inferInsert> = {};
    if (patch.maxRedemptions !== undefined) {
      if (patch.maxRedemptions < existing.redeemedCount) {
        throw new AdminServiceError(
          `最大核销次数不能低于已核销次数（${existing.redeemedCount}）`,
          "INVALID_MAX_REDEMPTIONS",
          400,
        );
      }
      nextSet.maxRedemptions = patch.maxRedemptions;
    }

    if (patch.revoke) {
      nextSet.expiresAt = new Date(now.getTime() - 1000);
    } else if (patch.expiresAt !== undefined) {
      if (patch.expiresAt === null) {
        nextSet.expiresAt = null;
      } else {
        const parsed = new Date(patch.expiresAt);
        if (Number.isNaN(parsed.getTime())) {
          throw new AdminServiceError("expiresAt 日期格式无效", "INVALID_EXPIRES_AT", 400);
        }
        nextSet.expiresAt = parsed;
      }
    }

    await tx
      .update(promoCode)
      .set(nextSet)
      .where(eq(promoCode.code, normalizedCode));

    const [reloaded] = await tx
      .select()
      .from(promoCode)
      .where(eq(promoCode.code, normalizedCode));
    return reloaded ?? null;
  });

  return updated ? serializePromoCodeRow(updated, now) : null;
}

/* ==================== 5. 订阅与兑换审计流水（GET /api/v1/admin/subscription-events） ==================== */

export const adminListSubscriptionEventsQuerySchema = z.object({
  userId: z.string().trim().max(255).optional().default(""),
  source: z
    .enum(["all", ...entitlementSources])
    .optional()
    .default("all"),
  eventType: z.string().trim().max(64).optional().default(""),
  q: z.string().trim().max(120).optional().default(""),
  page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

export type AdminSubscriptionEventItem = {
  id: string;
  userId: string | null;
  user: {
    id: string;
    name: string;
    email: string;
    phoneNumber: string | null;
  } | null;
  source: SubscriptionEventRow["source"];
  externalEventId: string;
  eventType: string;
  rawSummary: Record<string, unknown> | null;
  createdAt: string;
};

export async function listAdminSubscriptionEvents(
  query: z.infer<typeof adminListSubscriptionEventsQuerySchema>,
): Promise<{
  items: AdminSubscriptionEventItem[];
  total: number;
  page: number;
  pageSize: number;
}> {
  const conditions: SQL[] = [];

  if (query.userId) {
    conditions.push(eq(subscriptionEvent.userId, query.userId));
  }
  if (query.source !== "all") {
    conditions.push(eq(subscriptionEvent.source, query.source));
  }
  if (query.eventType) {
    const pattern = `%${escapeLikePattern(query.eventType.toUpperCase())}%`;
    conditions.push(
      sql`UPPER(${subscriptionEvent.eventType}) LIKE ${pattern} ESCAPE ${"\\"}`,
    );
  }
  if (query.q) {
    const pattern = `%${escapeLikePattern(query.q.toLowerCase())}%`;
    conditions.push(
      sql`(
        LOWER(${subscriptionEvent.externalEventId}) LIKE ${pattern} ESCAPE ${"\\"}
        OR LOWER(${subscriptionEvent.eventType}) LIKE ${pattern} ESCAPE ${"\\"}
        OR LOWER(COALESCE(${subscriptionEvent.userId}, '')) LIKE ${pattern} ESCAPE ${"\\"}
        OR LOWER(COALESCE(${user.name}, '')) LIKE ${pattern} ESCAPE ${"\\"}
        OR LOWER(COALESCE(${user.phoneNumber}, '')) LIKE ${pattern} ESCAPE ${"\\"}
        OR LOWER(COALESCE(${user.email}, '')) LIKE ${pattern} ESCAPE ${"\\"}
      )`,
    );
  }

  const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (query.page - 1) * query.pageSize;

  const [countRows, rows] = await Promise.all([
    db
      .select({ total: count() })
      .from(subscriptionEvent)
      .leftJoin(user, eq(user.id, subscriptionEvent.userId))
      .where(whereExpr),
    db
      .select({
        event: subscriptionEvent,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          phoneNumber: user.phoneNumber,
        },
      })
      .from(subscriptionEvent)
      .leftJoin(user, eq(user.id, subscriptionEvent.userId))
      .where(whereExpr)
      .orderBy(desc(subscriptionEvent.createdAt), desc(subscriptionEvent.id))
      .limit(query.pageSize)
      .offset(offset),
  ]);

  const items: AdminSubscriptionEventItem[] = rows.map((row) => ({
    id: row.event.id,
    userId: row.event.userId,
    user: row.user?.id ? row.user : null,
    source: row.event.source,
    externalEventId: row.event.externalEventId,
    eventType: row.event.eventType,
    rawSummary: row.event.rawSummary ?? null,
    createdAt: row.event.createdAt.toISOString(),
  }));

  return {
    items,
    total: Number(countRows[0]?.total ?? 0),
    page: query.page,
    pageSize: query.pageSize,
  };
}
