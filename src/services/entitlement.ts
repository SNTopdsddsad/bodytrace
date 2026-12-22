/**
 * BodyTrace Pro 会员权益、兑换码核销、Apple StoreKit 2 JWS 验签与云端 AI 知情同意服务。
 *
 * 设计亮点：
 * 1. 支付渠道与 1:1 权益快照（bodytrace_user_entitlement）解耦，O(1) 主键鉴权；
 * 2. 原生内置 Node.js crypto X.509 证书链 + ES256 JWS 验签器，支持离线注入以便单元测试；
 * 3. 完整支持兑换码事务核销、试用期、账单宽限期（grace_period）、退款吊销（revoked）及跨账号防刷保护。
 */
import { randomUUID, verify as cryptoVerify, X509Certificate } from "node:crypto";
import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  aiConsent,
  session,
  promoCode,
  subscriptionEvent,
  user,
  userEntitlement,
  type entitlementPlans,
  type entitlementSources,
  type entitlementStatuses,
  type UserEntitlementRow,
} from "@/db/schema";
import { getAiQuotaSnapshot, type AiQuotasSnapshot } from "./ai-quota";

export type EntitlementPlan = (typeof entitlementPlans)[number];
export type EntitlementStatus = (typeof entitlementStatuses)[number];
export type EntitlementSource = (typeof entitlementSources)[number];

export type EntitlementView = {
  isPro: boolean;
  plan: EntitlementPlan;
  status: EntitlementStatus;
  expiresAt: string | null;
  autoRenew: boolean;
  source: EntitlementSource | null;
};

export type EntitlementLimitsView = {
  maxFreeTrendDays: number;
  allowDataExport: boolean;
  allowProThemes: boolean;
};

export type EntitlementFullResponse = {
  entitlement: EntitlementView;
  quotas: AiQuotasSnapshot;
  limits: EntitlementLimitsView;
  aiConsentGranted: boolean;
};

export class EntitlementError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly httpStatus: number = 400,
  ) {
    super(message);
    this.name = "EntitlementError";
  }
}

const ACTIVE_ENTITLEMENT_STATUSES = new Set<EntitlementStatus>([
  "trialing",
  "active",
  "grace_period",
]);

/**
 * 纯函数：根据数据库权益快照行与当前时钟计算用户实时 Pro 权限。
 * 若周期订阅已过 currentPeriodEnd 而尚未收到过期通知，实时自动降级为 expired。
 */
export function computeEntitlementState(
  row: Pick<
    UserEntitlementRow,
    "plan" | "status" | "source" | "currentPeriodEnd" | "autoRenew"
  > | null | undefined,
  now: Date = new Date(),
): EntitlementView {
  if (!row) {
    return {
      isPro: false,
      plan: "free",
      status: "none",
      expiresAt: null,
      autoRenew: false,
      source: null,
    };
  }

  const activeLike = ACTIVE_ENTITLEMENT_STATUSES.has(row.status);

  if (row.plan === "pro_lifetime") {
    return {
      isPro: activeLike,
      plan: "pro_lifetime",
      status: row.status,
      expiresAt: null,
      autoRenew: false,
      source: row.source ?? null,
    };
  }

  if (row.plan === "pro_monthly" || row.plan === "pro_yearly") {
    const end = row.currentPeriodEnd;
    const notExpired = end != null && end.getTime() > now.getTime();
    const isPro = activeLike && notExpired;
    const effectiveStatus: EntitlementStatus =
      activeLike && !notExpired ? "expired" : row.status;

    return {
      isPro,
      plan: row.plan,
      status: effectiveStatus,
      expiresAt: end ? end.toISOString() : null,
      autoRenew: Boolean(row.autoRenew && notExpired && row.status !== "revoked"),
      source: row.source ?? null,
    };
  }

  return {
    isPro: false,
    plan: "free",
    status: row.status,
    expiresAt: row.currentPeriodEnd ? row.currentPeriodEnd.toISOString() : null,
    autoRenew: false,
    source: row.source ?? null,
  };
}

/** 计算兑换码叠加后的新到期时间（已有未过期订阅则在其尾部顺延，绝不吞掉剩余天数）。 */
export function computePromoPeriodEnd(params: {
  grantPlan: "pro_monthly" | "pro_yearly" | "pro_lifetime";
  durationDays: number | null;
  currentPeriodEnd: Date | null;
  now?: Date;
}): Date | null {
  if (params.grantPlan === "pro_lifetime") return null;
  const now = params.now ?? new Date();
  const fallbackDays = params.grantPlan === "pro_yearly" ? 365 : 30;
  const days =
    params.durationDays && params.durationDays > 0 ? params.durationDays : fallbackDays;
  const baseMs =
    params.currentPeriodEnd && params.currentPeriodEnd.getTime() > now.getTime()
      ? params.currentPeriodEnd.getTime()
      : now.getTime();
  return new Date(baseMs + days * 24 * 60 * 60 * 1000);
}

/* ==================== 云端 AI 知情同意（Apple 5.1.2(i)） ==================== */

export const aiConsentInputSchema = z.object({
  accepted: z.boolean(),
  version: z.number().int().min(1).max(100).optional().default(1),
});

function validConsentVersion(version: number | null | undefined): version is number {
  return typeof version === "number" && Number.isInteger(version) && version >= 1 && version <= 100;
}

/** 会话和同意必须属于同一个仍有效的账号。仅内部核验时使用修订号，不向模型传递。 */
function activeAiOwner(userId: string) {
  return and(eq(user.id, userId), isNull(user.deletedAt), isNull(user.deletionRequestedAt));
}

function activeAiSession(userId: string, sessionId: string) {
  return and(eq(session.userId, userId), eq(session.id, sessionId), gt(session.expiresAt, sql`UTC_TIMESTAMP(3)`));
}

export async function readAiPermission(userId: string, sessionId: string) {
  const [row] = await db.select({
    revision: user.aiConsentRevision,
    version: aiConsent.version,
    grantedAt: aiConsent.grantedAt,
  }).from(user)
    .innerJoin(session, activeAiSession(userId, sessionId))
    .leftJoin(aiConsent, eq(aiConsent.userId, user.id))
    .where(activeAiOwner(userId));
  if (!row) return null;
  const granted = validConsentVersion(row.version) && row.grantedAt !== null;
  return {
    revision: row.revision,
    granted,
    version: granted ? row.version : 0,
    grantedAt: granted ? row.grantedAt?.toISOString() ?? null : null,
  };
}

export async function getAiConsentStatus(userId: string): Promise<{
  granted: boolean;
  version: number;
  grantedAt: string | null;
}> {
  const [row] = await db
    .select()
    .from(aiConsent)
    .where(eq(aiConsent.userId, userId));
  if (!validConsentVersion(row?.version)) {
    return { granted: false, version: 0, grantedAt: null };
  }
  return {
    granted: true,
    version: row.version,
    grantedAt: row.grantedAt.toISOString(),
  };
}

export async function hasAiConsent(userId: string): Promise<boolean> {
  const [row] = await db
    .select({ version: aiConsent.version })
    .from(aiConsent)
    .where(eq(aiConsent.userId, userId));
  return validConsentVersion(row?.version);
}

export async function setAiConsentStatus(
  userId: string,
  sessionId: string,
  input: z.infer<typeof aiConsentInputSchema>,
  expectedRevision: number,
) {
  return db.transaction(async (tx) => {
    // 与注销保持一致的加锁顺序，已退出或处在冷静期的旧会话无权恢复授权。
    const [owner] = await tx.select({ revision: user.aiConsentRevision })
      .from(user).where(activeAiOwner(userId)).for("update");
    if (!owner) return null;
    const [active] = await tx.select({ id: session.id }).from(session)
      .where(activeAiSession(userId, sessionId)).for("update");
    if (!active) return null;
    // 同意仅在进入请求时的状态仍有效时可提交。撤回始终优先，重复撤回也使旧同意请求失效。
    if (input.accepted && owner.revision !== expectedRevision) return "conflict" as const;
    await tx.update(user).set({ aiConsentRevision: owner.revision + 1 }).where(eq(user.id, userId));
    if (!input.accepted) {
      await tx.delete(aiConsent).where(eq(aiConsent.userId, userId));
      return { ok: true, accepted: false, aiConsentGranted: false, version: 0, grantedAt: null };
    }
    const now = new Date();
    await tx.insert(aiConsent).values({ userId, version: input.version, grantedAt: now })
      .onDuplicateKeyUpdate({ set: { version: input.version, grantedAt: now } });
    return {
      ok: true,
      accepted: true,
      aiConsentGranted: true,
      version: input.version,
      grantedAt: now.toISOString(),
    };
  });
}

/* ==================== 用户权益查询 ==================== */

/** 极速点查当前用户是否为有效 Pro 会员（供 AI 网关等高频接口调用）。 */
export async function resolveUserEntitlement(userId: string): Promise<EntitlementView> {
  const [row] = await db
    .select()
    .from(userEntitlement)
    .where(eq(userEntitlement.userId, userId));
  return computeEntitlementState(row);
}

/** 组装 GET /api/v1/entitlement 的完整动态权益与配额响应。 */
export async function getEntitlementSnapshotForUser(
  userId: string,
): Promise<EntitlementFullResponse> {
  const [[entRow], consent] = await Promise.all([
    db.select().from(userEntitlement).where(eq(userEntitlement.userId, userId)),
    getAiConsentStatus(userId),
  ]);

  const entitlement = computeEntitlementState(entRow);
  const quotas = await getAiQuotaSnapshot(userId, entitlement.isPro);

  return {
    entitlement,
    quotas,
    limits: {
      maxFreeTrendDays: 30,
      allowDataExport: entitlement.isPro,
      allowProThemes: entitlement.isPro,
    },
    aiConsentGranted: consent.granted,
  };
}

/* ==================== 兑换码核销（POST /api/v1/entitlement/redeem） ==================== */

export const redeemPromoCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .min(4, "请输入有效的兑换码")
    .max(64, "兑换码长度不正确"),
});

export async function redeemPromoCodeForUser(
  userId: string,
  rawCode: string,
): Promise<EntitlementFullResponse> {
  const normalizedCode = rawCode.trim().toUpperCase();
  if (!normalizedCode) {
    throw new EntitlementError("请输入有效的兑换码", "INVALID_PROMO_CODE", 400);
  }

  await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .for("update");
    if (!owner) {
      throw new EntitlementError("账号不存在", "USER_NOT_FOUND", 404);
    }

    const [promo] = await tx
      .select()
      .from(promoCode)
      .where(eq(promoCode.code, normalizedCode))
      .for("update");
    if (!promo) {
      throw new EntitlementError("兑换码无效，请核对后重试", "PROMO_NOT_FOUND", 404);
    }

    const now = new Date();
    if (promo.expiresAt && promo.expiresAt.getTime() <= now.getTime()) {
      throw new EntitlementError("该兑换码已过期", "PROMO_EXPIRED", 400);
    }
    if (promo.redeemedCount >= promo.maxRedemptions) {
      throw new EntitlementError("该兑换码已被领完", "PROMO_DEPLETED", 400);
    }

    const eventKey = `promo:${normalizedCode}:${userId}`;
    const [alreadyUsed] = await tx
      .select({ id: subscriptionEvent.id })
      .from(subscriptionEvent)
      .where(eq(subscriptionEvent.externalEventId, eventKey));
    if (alreadyUsed) {
      throw new EntitlementError("你已使用过该兑换码", "PROMO_ALREADY_REDEEMED", 409);
    }

    const [existingEnt] = await tx
      .select()
      .from(userEntitlement)
      .where(eq(userEntitlement.userId, userId))
      .for("update");

    const currentView = computeEntitlementState(existingEnt, now);
    if (currentView.isPro && currentView.plan === "pro_lifetime") {
      throw new EntitlementError(
        "你已是终身 Pro 会员，无需重复兑换",
        "ALREADY_LIFETIME_PRO",
        409,
      );
    }

    const nextPlan: EntitlementPlan = promo.grantPlan;
    const nextPeriodEnd = computePromoPeriodEnd({
      grantPlan: promo.grantPlan,
      durationDays: promo.durationDays,
      currentPeriodEnd: currentView.isPro ? existingEnt?.currentPeriodEnd ?? null : null,
      now,
    });

    await tx
      .update(promoCode)
      .set({ redeemedCount: promo.redeemedCount + 1 })
      .where(eq(promoCode.code, normalizedCode));

    await tx.insert(subscriptionEvent).values({
      id: randomUUID(),
      userId,
      source: "promo_code",
      externalEventId: eventKey,
      eventType: "PROMO_REDEEM",
      rawSummary: {
        code: normalizedCode,
        grantPlan: promo.grantPlan,
        durationDays: promo.durationDays,
      },
    });

    const preserveAutoRenew = Boolean(
      existingEnt?.source === "app_store" && existingEnt?.autoRenew && nextPlan !== "pro_lifetime",
    );

    if (existingEnt) {
      await tx
        .update(userEntitlement)
        .set({
          plan: nextPlan,
          status: "active",
          source: "promo_code",
          currentPeriodEnd: nextPeriodEnd,
          autoRenew: preserveAutoRenew,
          updatedAt: now,
        })
        .where(eq(userEntitlement.userId, userId));
    } else {
      await tx.insert(userEntitlement).values({
        userId,
        plan: nextPlan,
        status: "active",
        source: "promo_code",
        externalSubId: null,
        trialUsedAt: null,
        currentPeriodEnd: nextPeriodEnd,
        autoRenew: false,
        updatedAt: now,
      });
    }
  });

  return getEntitlementSnapshotForUser(userId);
}

/* ==================== Apple StoreKit 2 JWS 验签与通知处理 ==================== */

/** Apple Root CA - G3 与 G2 官方 SHA-256 指纹（冒号分隔大写十六进制）。 */
const DEFAULT_APPLE_ROOT_FINGERPRINTS = new Set([
  "63:34:3A:BF:B8:9A:6A:03:EB:B5:7E:9B:3F:5F:A7:BE:7C:4F:5C:75:6F:30:17:B3:A8:C4:88:C3:65:3E:91:79",
  "C2:B9:B0:42:DD:57:83:0E:7D:11:7D:AC:55:AC:8A:E1:94:07:D3:8E:41:D8:8F:32:15:BC:3A:89:04:44:A0:50",
]);

export type StoreKitTransactionPayload = {
  transactionId: string;
  originalTransactionId: string;
  productId: string;
  bundleId?: string;
  appAccountToken?: string;
  purchaseDate?: number;
  expiresDate?: number;
  revocationDate?: number;
  offerType?: number;
  offerDiscountType?: string;
  environment?: "Sandbox" | "Production" | "Xcode" | string;
};

export type StoreKitRenewalPayload = {
  originalTransactionId?: string;
  autoRenewProductId?: string;
  productId?: string;
  autoRenewStatus?: number; // 1 = 开启自动续订，0 = 关闭
  isInBillingRetryPeriod?: boolean;
  gracePeriodExpiresDate?: number;
};

export type AppleNotificationV2Payload = {
  notificationType: string;
  subtype?: string;
  notificationUUID: string;
  data?: {
    bundleId?: string;
    environment?: string;
    signedTransactionInfo?: string;
    signedRenewalInfo?: string;
  };
};

export type AppleJwsVerifier = <T = Record<string, unknown>>(jws: string) => T;

export type VerifyStoreKitJwsOptions = {
  now?: Date;
  allowedRootFingerprints?: Set<string>;
};

/**
 * 验证 Apple StoreKit 2 / App Store Server Notifications V2 的 JWS（ES256 + x5c 证书链）：
 * 1. 校验三段式 JWS 结构及 header.alg === 'ES256'；
 * 2. 逐级校验 x5c 证书链签发关系、时间有效性及根证书 SHA-256 指纹；
 * 3. 使用叶证书公钥验证 ES256（IEEE P1363）数字签名。
 */
export function verifyStoreKitJws<T = Record<string, unknown>>(
  jws: string,
  options?: VerifyStoreKitJwsOptions,
): T {
  const trimmed = jws.trim();
  const segments = trimmed.split(".");
  if (segments.length !== 3 || segments.some((s) => !s)) {
    throw new EntitlementError("StoreKit JWS 凭证格式不合法", "INVALID_JWS_FORMAT", 400);
  }

  const [headerB64, payloadB64, signatureB64] = segments;
  let header: { alg?: unknown; x5c?: unknown };
  try {
    header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
  } catch {
    throw new EntitlementError("JWS Header 无法解析", "INVALID_JWS_HEADER", 400);
  }

  if (header.alg !== "ES256") {
    throw new EntitlementError("不支持的 JWS 签名算法", "UNSUPPORTED_JWS_ALG", 400);
  }
  if (!Array.isArray(header.x5c) || header.x5c.length < 2) {
    throw new EntitlementError("JWS 缺少完整的 Apple x5c 证书链", "MISSING_JWS_X5C", 400);
  }

  let certs: X509Certificate[];
  try {
    certs = header.x5c.map((item) => {
      if (typeof item !== "string" || !item.trim()) {
        throw new Error("empty cert");
      }
      return new X509Certificate(Buffer.from(item, "base64"));
    });
  } catch {
    throw new EntitlementError("JWS x5c 证书无法解码", "INVALID_X5C_CERT", 400);
  }

  // 逐级校验子证书签名与根证书自签名
  for (let i = 0; i < certs.length - 1; i += 1) {
    if (!certs[i].verify(certs[i + 1].publicKey)) {
      throw new EntitlementError("Apple 证书链签发关系校验失败", "INVALID_CERT_CHAIN", 400);
    }
  }
  const rootCert = certs[certs.length - 1];
  if (!rootCert.verify(rootCert.publicKey)) {
    throw new EntitlementError("Apple 根证书自签名校验失败", "INVALID_ROOT_CERT", 400);
  }

  const allowedRoots =
    options?.allowedRootFingerprints ??
    new Set([
      ...DEFAULT_APPLE_ROOT_FINGERPRINTS,
      ...(process.env.APPLE_ROOT_CA_SHA256
        ? process.env.APPLE_ROOT_CA_SHA256.split(",").map((s) => s.trim().toUpperCase())
        : []),
    ]);

  if (!allowedRoots.has(rootCert.fingerprint256.toUpperCase())) {
    throw new EntitlementError("JWS 根证书不在受信任的 Apple Root CA 列表中", "UNTRUSTED_ROOT_CA", 400);
  }

  const nowMs = (options?.now ?? new Date()).getTime();
  // 对证书链中每一级证书（叶、中间、根证书）均校验有效期 validFrom <= now <= validTo
  for (let i = 0; i < certs.length; i += 1) {
    const cert = certs[i];
    const validFrom = Date.parse(cert.validFrom);
    const validTo = Date.parse(cert.validTo);
    if (
      !Number.isFinite(validFrom) ||
      !Number.isFinite(validTo) ||
      nowMs < validFrom ||
      nowMs > validTo
    ) {
      const roleLabel = i === 0 ? "叶证书" : i === certs.length - 1 ? "根证书" : "中间证书";
      throw new EntitlementError(
        `JWS 签名证书链中的${roleLabel}不在有效期内`,
        "EXPIRED_SIGNING_CERT",
        400,
      );
    }
  }
  const leafCert = certs[0];

  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const signatureBytes = Buffer.from(signatureB64, "base64url");
  const signatureOk = cryptoVerify(
    "sha256",
    signingInput,
    { key: leafCert.publicKey, dsaEncoding: "ieee-p1363" },
    signatureBytes,
  );
  if (!signatureOk) {
    throw new EntitlementError("StoreKit JWS 数字签名校验未通过", "INVALID_JWS_SIGNATURE", 400);
  }

  try {
    return JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as T;
  } catch {
    throw new EntitlementError("JWS Payload JSON 解析失败", "INVALID_JWS_PAYLOAD", 400);
  }
}

/** 将 Apple App Store 商品 ID 映射至内部套餐档位。 */
export function mapAppleProductIdToPlan(
  productId: string,
  env: Record<string, string | undefined> = process.env,
): "pro_monthly" | "pro_yearly" | "pro_lifetime" {
  const clean = productId.trim();
  if (env.APPLE_PRODUCT_LIFETIME && clean === env.APPLE_PRODUCT_LIFETIME.trim()) {
    return "pro_lifetime";
  }
  if (env.APPLE_PRODUCT_YEARLY && clean === env.APPLE_PRODUCT_YEARLY.trim()) {
    return "pro_yearly";
  }
  if (env.APPLE_PRODUCT_MONTHLY && clean === env.APPLE_PRODUCT_MONTHLY.trim()) {
    return "pro_monthly";
  }

  const lower = clean.toLowerCase();
  if (lower.includes("lifetime") || lower.includes("forever")) return "pro_lifetime";
  if (lower.includes("year") || lower.includes("annual")) return "pro_yearly";
  if (lower.includes("month")) return "pro_monthly";

  throw new EntitlementError(`未识别的订阅商品标识：${clean}`, "UNKNOWN_PRODUCT_ID", 400);
}

/**
 * 纯函数：严格校验 Apple 交易/通知中的 bundleId 与服务端配置的 APPLE_BUNDLE_ID 是否一致。
 * 当 expectedBundleId 已配置（非空）时，默认强制要求 actualBundleId 非空且严格相等；
 * 仅在 allowMissing === true（如 Apple V2 TEST 通知未附带 bundleId）时允许缺省，但若已提供仍须严格匹配。
 */
export function assertAppleBundleIdMatch(params: {
  actualBundleId?: string | null;
  expectedBundleId?: string | null;
  allowMissing?: boolean;
  errorMessage?: string;
}): void {
  const expected = params.expectedBundleId?.trim();
  if (!expected) return;

  const actual = params.actualBundleId;
  if (!actual) {
    if (params.allowMissing) return;
    throw new EntitlementError(
      params.errorMessage ?? "交易凭证缺少或 Bundle ID 不匹配",
      "BUNDLE_ID_MISMATCH",
      400,
    );
  }
  if (actual !== expected) {
    throw new EntitlementError(
      params.errorMessage ?? "交易凭证 Bundle ID 不匹配",
      "BUNDLE_ID_MISMATCH",
      400,
    );
  }
}

/**
 * 纯函数：在客户端提交 StoreKit 2 验签时，计算最终落库的 autoRenew 布尔值。
 * 优先级：
 * 1. 终身版或非有效状态（revoked / expired）固定为 false；
 * 2. 若已传入并验签通过 signedRenewalInfo 且含数字型 autoRenewStatus，以 autoRenewStatus === 1 为准；
 * 3. 未传 signedRenewalInfo 时，若数据库已有同 externalSubId 记录且本次为老交易/同周期重复验证，保留原有 autoRenew 不无故覆写；
 * 4. 其他新建或续期新周期交易保持原有回退逻辑（true）。
 */
export function resolveVerifiedAutoRenew(params: {
  plan: "pro_monthly" | "pro_yearly" | "pro_lifetime";
  status: EntitlementStatus;
  renewalInfo?: StoreKitRenewalPayload | null;
  current?: Pick<UserEntitlementRow, "externalSubId" | "autoRenew" | "currentPeriodEnd"> | null;
  originalTransactionId: string;
  expiresAtDate: Date | null;
  isDuplicateTransaction: boolean;
}): boolean {
  if (
    params.plan === "pro_lifetime" ||
    (params.status !== "active" && params.status !== "trialing")
  ) {
    return false;
  }
  if (typeof params.renewalInfo?.autoRenewStatus === "number") {
    return params.renewalInfo.autoRenewStatus === 1;
  }
  const sameSubscription = params.current?.externalSubId === params.originalTransactionId;
  const isOlderOrSamePeriod = Boolean(
    params.current?.currentPeriodEnd &&
      params.expiresAtDate &&
      params.expiresAtDate.getTime() <= params.current.currentPeriodEnd.getTime(),
  );
  if (sameSubscription && (params.isDuplicateTransaction || isOlderOrSamePeriod)) {
    return Boolean(params.current?.autoRenew);
  }
  return true;
}

/**
 * 纯函数：根据当前权益快照与 Apple Server Notifications V2 载荷计算待落库补丁。
 * 返回 null 表示仅审计留痕，不对现有权益行做降级或覆写（例如有效终身会员收到旧周期订阅过期通知）。
 */
export function computeAppleWebhookEntitlementPatch(params: {
  current: Pick<
    UserEntitlementRow,
    "plan" | "status" | "source" | "currentPeriodEnd" | "autoRenew"
  >;
  notification: Pick<AppleNotificationV2Payload, "notificationType" | "subtype">;
  txInfo?: StoreKitTransactionPayload | null;
  renewalInfo?: StoreKitRenewalPayload | null;
  env?: Record<string, string | undefined>;
  now?: Date;
}): Partial<typeof userEntitlement.$inferInsert> | null {
  const { current, notification, txInfo, renewalInfo } = params;
  const now = params.now ?? new Date();
  const isActiveLifetime =
    current.plan === "pro_lifetime" && ACTIVE_ENTITLEMENT_STATUSES.has(current.status);

  let incomingPlan: "pro_monthly" | "pro_yearly" | "pro_lifetime" | undefined;
  if (txInfo?.productId) {
    try {
      incomingPlan = mapAppleProductIdToPlan(txInfo.productId, params.env);
    } catch {
      // 保留原 plan
    }
  }

  const isRevokeEvent =
    notification.notificationType === "REFUND" || notification.notificationType === "REVOKE";
  const isExpireEvent =
    notification.notificationType === "EXPIRED" ||
    notification.notificationType === "GRACE_PERIOD_EXPIRED";

  // 有效终身会员绝不因旧周期订阅的 EXPIRED / 宽限期 / 续订变更等通知降级或被覆写为周期套餐
  if (isActiveLifetime && isExpireEvent) {
    return null;
  }
  if (isActiveLifetime && !isRevokeEvent && incomingPlan !== "pro_lifetime") {
    return null;
  }
  // 若当前有效终身权益来自非 App Store 渠道（如兑换码升级），收到旧周期订阅退款时不误吊销终身权益
  if (
    isActiveLifetime &&
    isRevokeEvent &&
    incomingPlan != null &&
    incomingPlan !== "pro_lifetime" &&
    current.source !== "app_store"
  ) {
    return null;
  }

  const patch: Partial<typeof userEntitlement.$inferInsert> = { updatedAt: now };
  if (incomingPlan) {
    patch.plan = incomingPlan;
  }
  const effectivePlan = patch.plan ?? current.plan;
  if (typeof txInfo?.expiresDate === "number" && effectivePlan !== "pro_lifetime") {
    patch.currentPeriodEnd = new Date(txInfo.expiresDate);
  }
  if (typeof renewalInfo?.autoRenewStatus === "number") {
    patch.autoRenew = renewalInfo.autoRenewStatus === 1;
  }

  switch (notification.notificationType) {
    case "SUBSCRIBED":
    case "DID_RENEW":
    case "OFFER_REDEEMED": {
      const isTrial =
        txInfo?.offerType === 1 ||
        txInfo?.offerDiscountType?.toUpperCase() === "FREE_TRIAL";
      patch.status = isTrial ? "trialing" : "active";
      if (effectivePlan === "pro_lifetime") {
        patch.currentPeriodEnd = null;
        patch.autoRenew = false;
      } else if (patch.autoRenew === undefined) {
        patch.autoRenew = true;
      }
      break;
    }
    case "DID_FAIL_TO_RENEW": {
      if (notification.subtype === "GRACE_PERIOD") {
        patch.status = "grace_period";
        if (typeof renewalInfo?.gracePeriodExpiresDate === "number") {
          patch.currentPeriodEnd = new Date(renewalInfo.gracePeriodExpiresDate);
        }
      }
      break;
    }
    case "DID_CHANGE_RENEWAL_STATUS": {
      patch.autoRenew = notification.subtype === "AUTO_RENEW_ENABLED";
      break;
    }
    case "EXPIRED":
    case "GRACE_PERIOD_EXPIRED": {
      patch.status = "expired";
      patch.autoRenew = false;
      break;
    }
    case "REFUND":
    case "REVOKE": {
      patch.status = "revoked";
      patch.autoRenew = false;
      break;
    }
    default:
      break;
  }

  return patch;
}

export const appleVerifyInputSchema = z.object({
  signedTransactionInfo: z.string().trim().min(10, "缺少有效的 StoreKit 交易凭证"),
  signedRenewalInfo: z.string().trim().min(10).optional(),
  productId: z.string().trim().min(1).max(128).optional(),
});

const storeKitTxSchema = z.object({
  transactionId: z.string().min(1),
  originalTransactionId: z.string().min(1),
  productId: z.string().min(1),
  bundleId: z.string().optional(),
  appAccountToken: z.string().optional(),
  purchaseDate: z.number().optional(),
  expiresDate: z.number().optional(),
  revocationDate: z.number().optional(),
  offerType: z.number().optional(),
  offerDiscountType: z.string().optional(),
  environment: z.string().optional(),
});

const storeKitRenewalSchema = z.object({
  originalTransactionId: z.string().min(1).optional(),
  autoRenewProductId: z.string().optional(),
  productId: z.string().optional(),
  autoRenewStatus: z.number().optional(),
  isInBillingRetryPeriod: z.boolean().optional(),
  gracePeriodExpiresDate: z.number().optional(),
});

/** 校验客户端上传的 StoreKit 2 交易凭证并幂等更新用户会员权益。 */
export async function verifyApplePurchaseForUser(
  userId: string,
  input: z.infer<typeof appleVerifyInputSchema>,
  customVerifier?: AppleJwsVerifier,
): Promise<EntitlementFullResponse> {
  const verifier: AppleJwsVerifier = customVerifier ?? ((jws) => verifyStoreKitJws(jws));
  const rawPayload = verifier<unknown>(input.signedTransactionInfo);
  const parsedTx = storeKitTxSchema.safeParse(rawPayload);
  if (!parsedTx.success) {
    throw new EntitlementError("StoreKit 交易载荷字段不完整", "INVALID_TX_PAYLOAD", 400);
  }
  const txInfo = parsedTx.data;

  if (input.productId && input.productId.trim() !== txInfo.productId) {
    throw new EntitlementError("提交的商品标识与交易凭证不一致", "PRODUCT_ID_MISMATCH", 400);
  }

  assertAppleBundleIdMatch({
    actualBundleId: txInfo.bundleId,
    expectedBundleId: process.env.APPLE_BUNDLE_ID,
    errorMessage: "交易凭证 Bundle ID 不匹配",
  });

  // 若客户端透传了 signedRenewalInfo，使用同一验签器校验并核对 originalTransactionId 一致性
  let renewalInfo: StoreKitRenewalPayload | null = null;
  if (input.signedRenewalInfo) {
    const rawRenewal = verifier<unknown>(input.signedRenewalInfo);
    const parsedRenewal = storeKitRenewalSchema.safeParse(rawRenewal);
    if (!parsedRenewal.success) {
      throw new EntitlementError("StoreKit 续订凭证载荷字段不合法", "INVALID_RENEWAL_PAYLOAD", 400);
    }
    renewalInfo = parsedRenewal.data;
    if (
      renewalInfo.originalTransactionId &&
      renewalInfo.originalTransactionId !== txInfo.originalTransactionId
    ) {
      throw new EntitlementError(
        "续订凭证与交易凭证的原始交易标识不一致",
        "RENEWAL_ORIGINAL_TX_MISMATCH",
        400,
      );
    }
  }

  const plan = mapAppleProductIdToPlan(txInfo.productId);
  const now = new Date();
  const isTrial =
    txInfo.offerType === 1 || txInfo.offerDiscountType?.toUpperCase() === "FREE_TRIAL";
  const expiresAtDate =
    plan === "pro_lifetime"
      ? null
      : typeof txInfo.expiresDate === "number"
        ? new Date(txInfo.expiresDate)
        : null;

  if (plan !== "pro_lifetime" && !expiresAtDate) {
    throw new EntitlementError("周期订阅凭证缺少到期时间", "MISSING_EXPIRES_DATE", 400);
  }

  let status: EntitlementStatus;
  if (typeof txInfo.revocationDate === "number") {
    status = "revoked";
  } else if (plan === "pro_lifetime") {
    status = "active";
  } else if (expiresAtDate && expiresAtDate.getTime() <= now.getTime()) {
    status = "expired";
  } else {
    status = isTrial ? "trialing" : "active";
  }

  await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .for("update");
    if (!owner) {
      throw new EntitlementError("账号不存在", "USER_NOT_FOUND", 404);
    }

    // 防跨账号刷额度：检查该 originalTransactionId 是否已被其他 BodyTrace 账号绑定
    const [boundOther] = await tx
      .select({ userId: userEntitlement.userId })
      .from(userEntitlement)
      .where(eq(userEntitlement.externalSubId, txInfo.originalTransactionId))
      .for("update");
    if (boundOther && boundOther.userId !== userId) {
      throw new EntitlementError(
        "该 Apple 订阅已绑定至其他 BodyTrace 账号，请登录原账号恢复购买",
        "SUBSCRIPTION_BOUND_TO_OTHER_ACCOUNT",
        409,
      );
    }

    const eventKey = `apple_tx:${txInfo.transactionId}`;
    const [existingTxEvent] = await tx
      .select({ id: subscriptionEvent.id })
      .from(subscriptionEvent)
      .where(eq(subscriptionEvent.externalEventId, eventKey));
    const isDuplicateTransaction = Boolean(existingTxEvent);

    if (!isDuplicateTransaction) {
      await tx
        .insert(subscriptionEvent)
        .values({
          id: randomUUID(),
          userId,
          source: "app_store",
          externalEventId: eventKey,
          eventType: status === "revoked" ? "REFUND" : "PURCHASE_VERIFY",
          rawSummary: {
            transactionId: txInfo.transactionId,
            originalTransactionId: txInfo.originalTransactionId,
            productId: txInfo.productId,
            environment: txInfo.environment ?? null,
            appAccountToken: txInfo.appAccountToken ?? null,
            isTrial,
          },
        })
        .onDuplicateKeyUpdate({ set: { id: sql`${subscriptionEvent.id}` } });
    }

    const [current] = await tx
      .select()
      .from(userEntitlement)
      .where(eq(userEntitlement.userId, userId))
      .for("update");

    // 若用户当前已是有效的终身会员，不因旧过期周期收据降级
    if (
      current &&
      current.plan === "pro_lifetime" &&
      current.status === "active" &&
      plan !== "pro_lifetime"
    ) {
      return;
    }

    const trialUsedAt =
      current?.trialUsedAt ?? (isTrial ? new Date(txInfo.purchaseDate ?? now.getTime()) : null);
    const autoRenew = resolveVerifiedAutoRenew({
      plan,
      status,
      renewalInfo,
      current,
      originalTransactionId: txInfo.originalTransactionId,
      expiresAtDate,
      isDuplicateTransaction,
    });

    if (current) {
      await tx
        .update(userEntitlement)
        .set({
          plan,
          status,
          source: "app_store",
          externalSubId: txInfo.originalTransactionId,
          trialUsedAt,
          currentPeriodEnd: expiresAtDate,
          autoRenew,
          updatedAt: now,
        })
        .where(eq(userEntitlement.userId, userId));
    } else {
      await tx.insert(userEntitlement).values({
        userId,
        plan,
        status,
        source: "app_store",
        externalSubId: txInfo.originalTransactionId,
        trialUsedAt,
        currentPeriodEnd: expiresAtDate,
        autoRenew,
        updatedAt: now,
      });
    }
  });

  return getEntitlementSnapshotForUser(userId);
}

export const appleWebhookBodySchema = z.object({
  signedPayload: z.string().trim().min(10),
});

/** 处理 App Store Server Notifications V2 回调（按 notificationUUID 严格幂等）。 */
export async function handleAppleWebhookNotification(
  signedPayload: string,
  customVerifier?: AppleJwsVerifier,
): Promise<{ ok: true; duplicate?: boolean; handledType: string }> {
  const verifier: AppleJwsVerifier = customVerifier ?? ((jws) => verifyStoreKitJws(jws));
  const notification = verifier<AppleNotificationV2Payload>(signedPayload);

  if (!notification?.notificationUUID || !notification?.notificationType) {
    throw new EntitlementError("Apple 通知载荷缺少必要字段", "INVALID_APPLE_NOTIFICATION", 400);
  }

  assertAppleBundleIdMatch({
    actualBundleId: notification.data?.bundleId,
    expectedBundleId: process.env.APPLE_BUNDLE_ID,
    allowMissing: notification.notificationType === "TEST",
    errorMessage: "Apple 通知 Bundle ID 不匹配",
  });

  const txInfo = notification.data?.signedTransactionInfo
    ? verifier<StoreKitTransactionPayload>(notification.data.signedTransactionInfo)
    : null;
  if (txInfo?.bundleId) {
    assertAppleBundleIdMatch({
      actualBundleId: txInfo.bundleId,
      expectedBundleId: process.env.APPLE_BUNDLE_ID,
      errorMessage: "Apple 通知交易凭证 Bundle ID 不匹配",
    });
  }
  const renewalInfo = notification.data?.signedRenewalInfo
    ? verifier<StoreKitRenewalPayload>(notification.data.signedRenewalInfo)
    : null;

  const originalTransactionId =
    txInfo?.originalTransactionId ?? renewalInfo?.originalTransactionId ?? null;
  const eventKey = `apple_notif:${notification.notificationUUID}`;

  return db.transaction(async (tx) => {
    const [existingEvent] = await tx
      .select({ id: subscriptionEvent.id })
      .from(subscriptionEvent)
      .where(eq(subscriptionEvent.externalEventId, eventKey));
    if (existingEvent) {
      return { ok: true as const, duplicate: true, handledType: notification.notificationType };
    }

    // 仅凭唯一约束 externalSubId 定位用户，避免用户核销兑换码将 source 变更为 promo_code 后 Webhook 失配
    const [ent] = originalTransactionId
      ? await tx
          .select()
          .from(userEntitlement)
          .where(eq(userEntitlement.externalSubId, originalTransactionId))
          .for("update")
      : [];

    await tx.insert(subscriptionEvent).values({
      id: randomUUID(),
      userId: ent?.userId ?? null,
      source: "app_store",
      externalEventId: eventKey,
      eventType: notification.subtype
        ? `${notification.notificationType}:${notification.subtype}`
        : notification.notificationType,
      rawSummary: {
        notificationType: notification.notificationType,
        subtype: notification.subtype ?? null,
        originalTransactionId,
        transactionId: txInfo?.transactionId ?? null,
        productId: txInfo?.productId ?? renewalInfo?.productId ?? null,
      },
    });

    if (!ent) {
      return { ok: true as const, handledType: notification.notificationType };
    }

    const patch = computeAppleWebhookEntitlementPatch({
      current: ent,
      notification,
      txInfo,
      renewalInfo,
    });
    if (!patch) {
      return { ok: true as const, handledType: notification.notificationType };
    }

    await tx
      .update(userEntitlement)
      .set(patch)
      .where(eq(userEntitlement.userId, ent.userId));

    return { ok: true as const, handledType: notification.notificationType };
  });
}
