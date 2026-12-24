/**
 * 云端托管 AI 分布式频控与每日分层配额服务：
 * - 复用 bodytrace_sms_rate_limit 表与 MySQL 事务 FOR UPDATE 行锁 + UTC_TIMESTAMP(3) 先占额度模式；
 * - 按 Asia/Shanghai 业务自然日分桶，每日 00:00 自动重置；
 * - Free 默认每日 10 次识图 / 20 次文本，Pro 默认每日 80 次识图 / 150 次文本，短时防刷 6 次/分钟。
 */
import { createHmac } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { smsRateLimit } from "@/db/schema";
import { todayStr } from "@/lib/date";
import { getDynamicAiLimitOverrides } from "./ai-config";
import type { StoreEnvironment } from "./entitlement";

export type AiQuotaKind = "vision" | "text";

export type AiQuotaBucketView = {
  dailyLimit: number;
  usedToday: number;
  remaining: number;
};

export type AiQuotaUsage = AiQuotaBucketView & {
  tier: "free" | "pro";
};

export type AiQuotasSnapshot = {
  vision: AiQuotaBucketView;
  text: AiQuotaBucketView;
};

export type AiLimitConfig = {
  freeDailyVision: number;
  freeDailyText: number;
  proDailyVision: number;
  proDailyText: number;
  perMinute: number;
};

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** 读取环境变量配额上限，未配置或非法时安全回退默认档位。 */
export function resolveAiLimits(
  env: Record<string, string | undefined> = process.env,
): AiLimitConfig {
  return {
    freeDailyVision: parsePositiveInt(env.AI_FREE_DAILY_VISION_LIMIT, 10),
    freeDailyText: parsePositiveInt(env.AI_FREE_DAILY_TEXT_LIMIT, 20),
    proDailyVision: parsePositiveInt(env.AI_PRO_DAILY_VISION_LIMIT, 80),
    proDailyText: parsePositiveInt(env.AI_PRO_DAILY_TEXT_LIMIT, 150),
    perMinute: parsePositiveInt(env.AI_PER_MINUTE_LIMIT, 6),
  };
}

/** 将数据库非空动态配额覆盖到环境变量与默认值之上（三级优先级：数据库 > 环境变量 > 默认常量）。 */
export function mergeAiLimitOverrides(
  base: AiLimitConfig,
  overrides?: Partial<AiLimitConfig> | null,
): AiLimitConfig {
  if (!overrides) return base;
  return {
    freeDailyVision:
      typeof overrides.freeDailyVision === "number" && overrides.freeDailyVision > 0
        ? overrides.freeDailyVision
        : base.freeDailyVision,
    freeDailyText:
      typeof overrides.freeDailyText === "number" && overrides.freeDailyText > 0
        ? overrides.freeDailyText
        : base.freeDailyText,
    proDailyVision:
      typeof overrides.proDailyVision === "number" && overrides.proDailyVision > 0
        ? overrides.proDailyVision
        : base.proDailyVision,
    proDailyText:
      typeof overrides.proDailyText === "number" && overrides.proDailyText > 0
        ? overrides.proDailyText
        : base.proDailyText,
    perMinute:
      typeof overrides.perMinute === "number" && overrides.perMinute > 0
        ? overrides.perMinute
        : base.perMinute,
  };
}

/** 解析当前最终生效的 AI 配额配置（优先使用显式注入或后台热配置，离线沙盒无绑定时安全回退环境变量）。 */
export async function resolveEffectiveAiLimits(
  env: Record<string, string | undefined> = process.env,
  explicitOverrides?: Partial<AiLimitConfig> | null,
): Promise<AiLimitConfig> {
  const base = resolveAiLimits(env);
  if (explicitOverrides !== undefined) {
    return mergeAiLimitOverrides(base, explicitOverrides);
  }
  if (typeof getDynamicAiLimitOverrides === "function") {
    const dbOverrides = await getDynamicAiLimitOverrides();
    return mergeAiLimitOverrides(base, dbOverrides);
  }
  return base;
}

export function getDailyLimitForTier(
  kind: AiQuotaKind,
  isPro: boolean,
  limits: AiLimitConfig = resolveAiLimits(),
): number {
  if (kind === "vision") {
    return isPro ? limits.proDailyVision : limits.freeDailyVision;
  }
  return isPro ? limits.proDailyText : limits.freeDailyText;
}

export class AiQuotaExceededError extends Error {
  readonly code = "AI_QUOTA_EXCEEDED" as const;

  constructor(
    public readonly kind: AiQuotaKind,
    public readonly quota: AiQuotaUsage,
  ) {
    const kindLabel = kind === "vision" ? "识图" : "文本估算";
    const tierLabel = quota.tier === "pro" ? "Pro " : "免费";
    super(
      `今日${tierLabel}${kindLabel}次数已用完（${quota.usedToday}/${quota.dailyLimit}），明日 00:00 自动恢复，您仍可手动填写`,
    );
    this.name = "AiQuotaExceededError";
  }
}

export class AiRateLimitError extends Error {
  readonly code = "AI_RATE_LIMITED" as const;

  constructor(public readonly retryAfterSeconds: number) {
    super("AI 请求过于频繁，请稍后再试");
    this.name = "AiRateLimitError";
  }
}

function resolveHmacSecret(env: Record<string, string | undefined> = process.env): string {
  const secret = env.BETTER_AUTH_SECRET?.trim();
  if (secret) return secret;
  if (env.NODE_ENV === "production") {
    throw new Error("AI 配额频控需要配置 BETTER_AUTH_SECRET");
  }
  return "bodytrace-dev-ai-quota-secret";
}

function digestUserKey(userId: string, length: number, secret: string): string {
  return createHmac("sha256", secret).update(userId).digest("hex").slice(0, length);
}

/** 构造固定长度 <= 64 字符的限流桶主键（适配 bodytrace_sms_rate_limit.id varchar(64)）。 */
export function buildAiBucketIds(
  userId: string,
  bizDate: string = todayStr(),
  secret: string = resolveHmacSecret(),
  environment: StoreEnvironment = "Production",
) {
  const compactDate = bizDate.replace(/-/g, "");
  // 沙盒与正式使用同一档位配置。分开日计数，按账号共享短时防刷，保留全部已有正式计数键。
  const dailyScope = environment === "Sandbox" ? "sb_" : "";
  return {
    rpm: `ai_rpm:${digestUserKey(userId, 48, secret)}`,
    vision: `ai_${dailyScope}v:${compactDate}:${digestUserKey(userId, 40, secret)}`,
    text: `ai_${dailyScope}t:${compactDate}:${digestUserKey(userId, 40, secret)}`,
  };
}

const DAILY_BUCKET_TTL_MS = 36 * 60 * 60 * 1000;
const RPM_WINDOW_MS = 60_000;

/** 查询当前用户在今日上海业务日下的识图与文本剩余配额（只读快照，不占锁）。 */
export async function getAiQuotaSnapshot(
  userId: string,
  isPro: boolean,
  options?: {
    environment?: StoreEnvironment;
    bizDate?: string;
    env?: Record<string, string | undefined>;
    limits?: Partial<AiLimitConfig> | null;
  },
): Promise<AiQuotasSnapshot> {
  const env = options?.env ?? process.env;
  const limits = await resolveEffectiveAiLimits(env, options?.limits);
  const ids = buildAiBucketIds(userId, options?.bizDate ?? todayStr(), resolveHmacSecret(env), options?.environment);

  const rows = await db
    .select()
    .from(smsRateLimit)
    .where(inArray(smsRateLimit.id, [ids.vision, ids.text]));

  const byId = new Map(rows.map((row) => [row.id, row]));
  const nowMs = Date.now();

  const readUsed = (bucketId: string) => {
    const record = byId.get(bucketId);
    if (!record || record.count <= 0) return 0;
    if (nowMs >= record.windowStartedAt.getTime() + DAILY_BUCKET_TTL_MS) return 0;
    return Math.max(0, record.count);
  };

  const visionLimit = getDailyLimitForTier("vision", isPro, limits);
  const textLimit = getDailyLimitForTier("text", isPro, limits);
  const visionUsed = Math.min(visionLimit, readUsed(ids.vision));
  const textUsed = Math.min(textLimit, readUsed(ids.text));

  return {
    vision: {
      dailyLimit: visionLimit,
      usedToday: visionUsed,
      remaining: Math.max(0, visionLimit - visionUsed),
    },
    text: {
      dailyLimit: textLimit,
      usedToday: textUsed,
      remaining: Math.max(0, textLimit - textUsed),
    },
  };
}

/**
 * 在请求上游大模型前原子占用 1 次额度：
 * - 固定加锁顺序：先锁短时防刷桶（ai_rpm），再锁当日业务桶（ai_v / ai_t），杜绝并发死锁；
 * - 任一桶超限即抛出对应异常并回滚整个事务。
 */
export async function reserveAiQuota(
  userId: string,
  kind: AiQuotaKind,
  isPro: boolean,
  options?: {
    environment?: StoreEnvironment;
    bizDate?: string;
    env?: Record<string, string | undefined>;
    limits?: Partial<AiLimitConfig> | null;
  },
): Promise<AiQuotaUsage> {
  const env = options?.env ?? process.env;
  const limits = await resolveEffectiveAiLimits(env, options?.limits);
  const tier: "free" | "pro" = isPro ? "pro" : "free";
  const dailyLimit = getDailyLimitForTier(kind, isPro, limits);
  const ids = buildAiBucketIds(userId, options?.bizDate ?? todayStr(), resolveHmacSecret(env), options?.environment);
  const dailyId = kind === "vision" ? ids.vision : ids.text;

  const buckets = [
    { id: ids.rpm, kind: "rpm" as const, duration: RPM_WINDOW_MS, max: limits.perMinute },
    { id: dailyId, kind: "daily" as const, duration: DAILY_BUCKET_TTL_MS, max: dailyLimit },
  ];

  return db.transaction(async (tx) => {
    let usedAfterReserve = 0;

    for (const bucket of buckets) {
      await tx
        .insert(smsRateLimit)
        .values({
          id: bucket.id,
          windowStartedAt: sql`UTC_TIMESTAMP(3)`,
          count: 0,
          nextAllowedAt: sql`UTC_TIMESTAMP(3)`,
        })
        .onDuplicateKeyUpdate({ set: { id: sql`${smsRateLimit.id}` } });

      const [record] = await tx
        .select()
        .from(smsRateLimit)
        .where(eq(smsRateLimit.id, bucket.id))
        .for("update");

      const [{ now }] = await tx
        .select({
          now: sql`UTC_TIMESTAMP(3)`.mapWith(smsRateLimit.windowStartedAt),
        })
        .from(smsRateLimit)
        .where(eq(smsRateLimit.id, bucket.id));

      const expired =
        record.count === 0 || now.getTime() >= record.windowStartedAt.getTime() + bucket.duration;
      const currentCount = expired ? 0 : record.count;

      if (currentCount >= bucket.max) {
        if (bucket.kind === "rpm") {
          const waitMs = Math.max(
            1000,
            record.windowStartedAt.getTime() + bucket.duration - now.getTime(),
          );
          throw new AiRateLimitError(Math.max(1, Math.ceil(waitMs / 1000)));
        }
        throw new AiQuotaExceededError(kind, {
          tier,
          dailyLimit,
          usedToday: Math.min(dailyLimit, currentCount),
          remaining: 0,
        });
      }

      const nextCount = currentCount + 1;
      await tx
        .update(smsRateLimit)
        .set({
          windowStartedAt: expired ? now : record.windowStartedAt,
          count: nextCount,
          nextAllowedAt: now,
        })
        .where(eq(smsRateLimit.id, bucket.id));

      if (bucket.kind === "daily") {
        usedAfterReserve = nextCount;
      }
    }

    return {
      tier,
      dailyLimit,
      usedToday: usedAfterReserve,
      remaining: Math.max(0, dailyLimit - usedAfterReserve),
    };
  });
}

/** 仅在上游大模型发生 502/503/504 等网关级故障时尽力退回 1 次当日配额。 */
export async function refundAiQuotaBestEffort(
  userId: string,
  kind: AiQuotaKind,
  options?: { environment?: StoreEnvironment; bizDate?: string; env?: Record<string, string | undefined> },
): Promise<void> {
  try {
    const env = options?.env ?? process.env;
    const ids = buildAiBucketIds(userId, options?.bizDate ?? todayStr(), resolveHmacSecret(env), options?.environment);
    const dailyId = kind === "vision" ? ids.vision : ids.text;
    await db
      .update(smsRateLimit)
      .set({
        count: sql`GREATEST(0, ${smsRateLimit.count} - 1)`,
      })
      .where(eq(smsRateLimit.id, dailyId));
  } catch {
    // 配额回退失败不覆盖原始业务错误
  }
}
