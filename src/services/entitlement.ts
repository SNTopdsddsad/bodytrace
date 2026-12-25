/**
 * BodyTrace Pro 会员权益、兑换码核销、Apple StoreKit 2 JWS 验签与云端 AI 知情同意服务。
 *
 * 设计亮点：
 * 1. 支付渠道与 1:1 权益快照（bodytrace_user_entitlement）解耦，O(1) 主键鉴权；
 * 2. 原生内置 Node.js crypto X.509 证书链 + ES256 JWS 验签器，支持离线注入以便单元测试；
 * 3. 完整支持兑换码事务核销、试用期、账单宽限期（grace_period）、退款吊销（revoked）及跨账号防刷保护。
 */
import { randomUUID, verify as cryptoVerify, X509Certificate } from "node:crypto";
import { and, desc, eq, exists, gt, gte, isNotNull, isNull, like, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  aiConsent,
  session,
  appleSubscription,
  appleStoreLedger,
  detachedApplePurchase,
  sandboxAppleSubscription,
  sandboxSubscriptionEvent,
  sandboxUserEntitlement,
  promoCode,
  subscriptionEvent,
  user,
  userEntitlement,
  type entitlementPlans,
  type entitlementSources,
  type entitlementStatuses,
  type UserEntitlementRow,
} from "@/db/schema";
import { appleAccountToken, isStoreSigningChain, advanceAppleChain, selectAppleChain, type AppleChain } from "@/lib/apple-store";
import { assertAppleLedger } from "./apple-ledger";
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
  storeEnvironment: StoreEnvironment;
  restoredOriginalTransactionIds: string[];
  entitlement: EntitlementView & { autoRenewKnown: boolean };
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

function activeSessionForUser(userId: string, sessionId: string) {
  return and(eq(session.userId, userId), eq(session.id, sessionId), gt(session.expiresAt, sql`UTC_TIMESTAMP(3)`));
}

export async function readAiPermission(userId: string, sessionId: string) {
  const [row] = await db.select({
    revision: user.aiConsentRevision,
    version: aiConsent.version,
    grantedAt: aiConsent.grantedAt,
  }).from(user)
    .innerJoin(session, activeSessionForUser(userId, sessionId))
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
      .where(activeSessionForUser(userId, sessionId)).for("update");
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
export async function resolveUserEntitlement(
  userId: string, environment: StoreEnvironment = storeEnvironment(),
): Promise<EntitlementView> {
  return (await readUserEntitlement(userId, environment, false)).entitlement;
}

async function readUserEntitlement(userId: string, environment: StoreEnvironment, includeRenewal: boolean) {
  const { userEntitlement, appleSubscription: ledger } = appleTables(environment);
  // 仅完整快照核验续订凭证，AI 鉴权不查交易链。与权益在同一条语句中读取，避免切换账期时混用。
  const renewalConfirmed = includeRenewal ? exists(
    db.select({ id: ledger.originalTransactionId }).from(ledger).where(and(
      eq(ledger.originalTransactionId, userEntitlement.externalSubId),
      eq(ledger.userId, userId),
      eq(ledger.environment, environment),
      eq(ledger.plan, userEntitlement.plan),
      eq(ledger.status, userEntitlement.status),
      eq(ledger.currentPeriodEnd, userEntitlement.currentPeriodEnd),
      eq(ledger.autoRenew, userEntitlement.autoRenew),
      gte(ledger.renewalSignedDate, ledger.purchaseDate),
    )),
  ) : sql`0`;
  // 单条点查同时核对主表环境，避免配置指向旧独立沙盒库时把该库权益当作正式权益。
  const [row] = await db.select({
    primary: appleStoreLedger.environment,
    renewalConfirmed,
    member: {
      plan: userEntitlement.plan, status: userEntitlement.status, source: userEntitlement.source,
      currentPeriodEnd: userEntitlement.currentPeriodEnd, autoRenew: userEntitlement.autoRenew,
    },
  }).from(appleStoreLedger)
    .leftJoin(userEntitlement, eq(userEntitlement.userId, userId))
    .where(eq(appleStoreLedger.id, 1));
  if (row?.primary !== storeEnvironment()) {
    throw new EntitlementError("当前商店账本不可用，请稍后重试", "STORE_LEDGER_UNAVAILABLE", 503);
  }
  const { plan, status, source, currentPeriodEnd, autoRenew } = row.member ?? {};
  const entitlement = computeEntitlementState(plan && status && autoRenew != null
    ? { plan, status, source: source ?? null, currentPeriodEnd: currentPeriodEnd ?? null, autoRenew }
    : null);
  const autoRenewKnown = entitlement.isPro && entitlement.source === "app_store" &&
    (entitlement.plan === "pro_monthly" || entitlement.plan === "pro_yearly") && Number(row.renewalConfirmed) === 1;
  return { entitlement, autoRenewKnown };
}

/** 权益、使用量与功能开关始终属于同一账本，AI 知情同意仍绑定业务账号。 */
export async function getEntitlementSnapshotForUser(
  userId: string, environment: StoreEnvironment = storeEnvironment(),
): Promise<EntitlementFullResponse> {
  const { appleSubscription: ledger } = appleTables(environment);
  const [{ entitlement, autoRenewKnown }, consent, restored] = await Promise.all([
    readUserEntitlement(userId, environment, true),
    getAiConsentStatus(userId),
    db.select({ id: ledger.originalTransactionId }).from(ledger)
      .where(and(eq(ledger.userId, userId), eq(ledger.environment, environment), isNotNull(ledger.detachedAt))),
  ]);
  const quotas = await getAiQuotaSnapshot(userId, entitlement.isPro, { environment });

  return {
    storeEnvironment: environment,
    // 退款后仍需识别旧 appAccountToken 的补单；此列表本身不代表会员有效。
    restoredOriginalTransactionIds: restored.map(row => row.id).sort(),
    entitlement: { ...entitlement, autoRenewKnown },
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

export type StoreEnvironment = "Production" | "Sandbox";

function storeEnvironment(): StoreEnvironment {
  const environment = process.env.APPLE_STORE_ENVIRONMENT ?? "Production";
  if (environment !== "Production" && environment !== "Sandbox") {
    throw new EntitlementError("商店服务环境未就绪", "INVALID_STORE_CONFIGURATION", 503);
  }
  return environment;
}

/** 保留历史主账本及其环境锁。正式服务内的沙盒数据全部写入独立表，管理员与兑换码只访问主表。 */
function appleTables(environment: StoreEnvironment) {
  if (environment === storeEnvironment()) return { appleSubscription, userEntitlement, subscriptionEvent };
  assertEnvironment(environment, "Sandbox");
  return {
    appleSubscription: sandboxAppleSubscription,
    userEntitlement: sandboxUserEntitlement,
    subscriptionEvent: sandboxSubscriptionEvent,
  };
}

export type VerifyStoreKitJwsOptions = {
  now?: Date;
  allowedRootFingerprints?: Set<string>;
  appTransaction?: boolean;
};

/**
 * 验证 Apple StoreKit 2 / App Store Server Notifications V2 的 JWS（ES256 + x5c 证书链）：
 * 1. 校验三段式 JWS 结构及 header.alg === 'ES256'；
 * 2. 逐级校验 x5c 证书链签发关系、时间有效性及根证书 SHA-256 指纹；
 * 3. 使用叶证书公钥验证 ES256（IEEE P1363）数字签名。
 */
export function verifyStoreKitJws(
  jws: string,
  options?: VerifyStoreKitJwsOptions,
): unknown {
  const trimmed = jws.trim();
  const segments = trimmed.split(".");
  if (segments.length !== 3 || trimmed.length > 131072 || segments.some((s) => !/^[A-Za-z0-9_-]+$/.test(s))) {
    throw new EntitlementError("StoreKit JWS 凭证格式不合法", "INVALID_JWS_FORMAT", 400);
  }

  const [headerB64, payloadB64, signatureB64] = segments;
  let header: { alg?: unknown; x5c?: unknown; crit?: unknown };
  try {
    header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
  } catch {
    throw new EntitlementError("JWS Header 无法解析", "INVALID_JWS_HEADER", 400);
  }

  if (header?.alg !== "ES256" || header.crit !== undefined) {
    throw new EntitlementError("不支持的 JWS 签名算法", "UNSUPPORTED_JWS_ALG", 400);
  }
  if (!Array.isArray(header.x5c) || header.x5c.length !== 3) {
    throw new EntitlementError("JWS 缺少完整的 Apple x5c 证书链", "MISSING_JWS_X5C", 400);
  }

  let certs: X509Certificate[];
  try {
    certs = header.x5c.map((item) => {
      if (typeof item !== "string" || item.length > 16384 || !/^[A-Za-z0-9+/]+={0,2}$/.test(item)) {
        throw new Error("empty cert");
      }
      const decoded = new X509Certificate(Buffer.from(item, "base64"));
      if (decoded.raw.toString("base64") !== item) throw new Error("invalid DER");
      return decoded;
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

  const allowedRoots = options?.allowedRootFingerprints ?? DEFAULT_APPLE_ROOT_FINGERPRINTS;
  if (!allowedRoots.has(rootCert.fingerprint256.toUpperCase())) {
    throw new EntitlementError("JWS 根证书不在受信任的 Apple Root CA 列表中", "UNTRUSTED_ROOT_CA", 400);
  }

  if (!isStoreSigningChain(certs)) {
    throw new EntitlementError("证书用途与商店签名不符", "INVALID_STORE_SIGNING_CHAIN", 400);
  }
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const signatureBytes = Buffer.from(signatureB64, "base64url");
  if (signatureBytes.length !== 64 || signatureBytes.toString("base64url") !== signatureB64 ||
      !cryptoVerify("sha256", signingInput,
        { key: certs[0].publicKey, dsaEncoding: "ieee-p1363" }, signatureBytes)) {
    throw new EntitlementError("StoreKit JWS 数字签名校验未通过", "INVALID_JWS_SIGNATURE", 400);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
  } catch {
    throw new EntitlementError("JWS Payload JSON 解析失败", "INVALID_JWS_PAYLOAD", 400);
  }
  const now = (options?.now ?? new Date()).getTime();
  // 离线验签按已签名的签发时刻校验证书，允许恢复历史购买。业务日期另行按服务器当前时间计算。
  // AppTransaction 只使用 Apple 签名的 receiptCreationDate，不能混用订阅或通知的 signedDate。
  const nowMs = options?.appTransaction
    ? payload && typeof payload === "object" && "receiptCreationDate" in payload && payload.receiptCreationDate
    : payload && typeof payload === "object" && "signedDate" in payload ? payload.signedDate : now;
  if (typeof nowMs !== "number" || !Number.isSafeInteger(nowMs) || nowMs > now + 300_000) {
    throw new EntitlementError("签署时间不合法", "INVALID_SIGNED_DATE", 400);
  }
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
  return payload;
}

/** 将 Apple App Store 商品 ID 映射至内部套餐档位。 */
export function mapAppleProductIdToPlan(
  productId: string,
  env: Record<string, string | undefined> = process.env,
): "pro_monthly" | "pro_yearly" | "pro_lifetime" {
  const products = {
    pro_lifetime: env.APPLE_PRODUCT_LIFETIME?.trim() || "com.aigcwe.bodytrace.pro.lifetime",
    pro_yearly: env.APPLE_PRODUCT_YEARLY?.trim() || "com.aigcwe.bodytrace.pro.yearly",
    pro_monthly: env.APPLE_PRODUCT_MONTHLY?.trim() || "com.aigcwe.bodytrace.pro.monthly",
  };
  if (new Set(Object.values(products)).size !== 3) {
    throw new EntitlementError("商店商品配置重复", "INVALID_STORE_CONFIGURATION", 503);
  }
  for (const key of ["pro_lifetime", "pro_yearly", "pro_monthly"] as const) {
    if (products[key] === productId) return key;
  }
  throw new EntitlementError("未识别的订阅商品标识", "UNKNOWN_PRODUCT_ID", 400);
}

/**
 * 纯函数：严格校验 Apple 交易/通知中的 bundleId 与服务端配置的 APPLE_BUNDLE_ID 是否一致。
 * 服务端未配置时仍严格匹配正式包名。
 * 仅在 allowMissing === true（如 Apple V2 TEST 通知未附带 bundleId）时允许缺省，但若已提供仍须严格匹配。
 */
export function assertAppleBundleIdMatch(params: {
  actualBundleId?: string | null;
  expectedBundleId?: string | null;
  allowMissing?: boolean;
  errorMessage?: string;
}): void {
  const expected = params.expectedBundleId?.trim() || "com.aigcwe.bodytrace";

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

const jws = z.string().trim().min(10).max(131072);
const appleId = z.string().regex(/^[1-9]\d{0,30}$/);
const appleTime = z.number().int().positive().max(253402300799999);
const product = z.string().min(1).max(128);
const token = z.uuid().transform((s) => s.toLowerCase());

export const APP_TRANSACTION_HEADER = "X-BodyTrace-App-Transaction";
const sandboxAppSchema = z.object({
  receiptType: z.literal("Sandbox"),
  bundleId: z.string().min(1),
  receiptCreationDate: appleTime,
});

/** 登录守卫通过后，凭 Apple 签名的 AppTransaction 选择沙盒。环境凭据不授予权益，仍须查本人已验签订单。 */
export function storeEnvironmentForRequest(request: Request): StoreEnvironment {
  const proof = request.headers.get(APP_TRANSACTION_HEADER);
  if (proof === null) return storeEnvironment();
  if (request.headers.get("cookie")?.trim() || !/^Bearer [^\s,]+$/i.test(request.headers.get("authorization") ?? "")) {
    throw new EntitlementError("沙盒环境需要原生登录会话", "APP_TRANSACTION_SESSION_REQUIRED", 400);
  }
  const parsed = sandboxAppSchema.safeParse(verifyStoreKitJws(proof, { appTransaction: true }));
  if (!parsed.success) {
    throw new EntitlementError("商店环境凭据不匹配", "INVALID_APP_TRANSACTION", 400);
  }
  assertAppleBundleIdMatch({ actualBundleId: parsed.data.bundleId, expectedBundleId: process.env.APPLE_BUNDLE_ID });
  return parsed.data.receiptType;
}

export const appleVerifyInputSchema = z.object({
  signedTransactionInfo: jws,
  signedRenewalInfo: jws.optional(),
  productId: product.optional(),
  restoreAfterDeletion: z.literal(true).optional(),
  signedAppTransaction: jws.optional(),
}).refine(input => !input.signedAppTransaction || input.restoreAfterDeletion, {
  message: "仅显式恢复购买时允许提供应用凭证",
});

export const appleWebhookBodySchema = z.object({ signedPayload: jws });

const storeKitTxSchema = z.object({
  transactionId: appleId,
  originalTransactionId: appleId,
  productId: product,
  bundleId: z.string().optional(),
  appAccountToken: token,
  appTransactionId: z.string().optional(),
  isUpgraded: z.boolean().optional(),
  signedDate: appleTime,
  purchaseDate: appleTime,
  expiresDate: appleTime.optional(),
  revocationDate: appleTime.optional(),
  offerDiscountType: z.string().optional(),
  type: z.enum(["Non-Consumable", "Auto-Renewable Subscription"]),
  environment: z.string(),
  inAppOwnershipType: z.literal("PURCHASED").optional(),
});

const storeKitRenewalSchema = z.object({
  originalTransactionId: appleId,
  productId: product,
  environment: z.string(),
  appAccountToken: token.optional(),
  signedDate: appleTime,
  autoRenewStatus: z.union([z.literal(0), z.literal(1)]),
  gracePeriodExpiresDate: appleTime.optional(),
});

const notificationSchema = z.object({
  notificationType: z.string().regex(/^[A-Z_]{1,56}$/),
  subtype: z.string().regex(/^[A-Z_]{1,56}$/).optional(),
  notificationUUID: z.uuid(),
  signedDate: appleTime,
  data: z.object({
    bundleId: z.string().optional(),
    environment: z.string().optional(),
    signedTransactionInfo: jws.optional(),
    signedRenewalInfo: jws.optional(),
  }).optional(),
});

type Notification = z.infer<typeof notificationSchema>;
type VerificationInput = z.infer<typeof appleVerifyInputSchema>;
type AppleTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function rejectOwnership(): never {
  throw new EntitlementError(
    "无法将交易归属到当前账号，请登录购买时的 BodyTrace 账号。",
    "SUBSCRIPTION_BOUND_TO_OTHER_ACCOUNT", 409,
  );
}

function assertEnvironment(value: string | undefined, expected: StoreEnvironment) {
  if (value !== expected) {
    throw new EntitlementError("交易与商店服务环境不一致", "STORE_ENVIRONMENT_MISMATCH", 400);
  }
}

function validateRenewal(signed: string | undefined, tx: z.infer<typeof storeKitTxSchema>, environment: StoreEnvironment) {
  if (!signed) return null;
  const parsed = storeKitRenewalSchema.safeParse(verifyStoreKitJws(signed));
  if (!parsed.success) {
    throw new EntitlementError("续订凭证字段不完整", "INVALID_RENEWAL_PAYLOAD", 400);
  }
  const renewal = parsed.data;
  assertEnvironment(renewal.environment, environment);
  if (renewal.originalTransactionId !== tx.originalTransactionId) {
    throw new EntitlementError("续订原始交易号不一致", "RENEWAL_ORIGINAL_TX_MISMATCH", 400);
  }
  if (renewal.productId !== tx.productId || tx.type === "Non-Consumable" ||
      renewal.signedDate < tx.purchaseDate) {
    throw new EntitlementError("续订商品或账期不一致", "INVALID_RENEWAL_PAYLOAD", 400);
  }
  if (renewal.appAccountToken && renewal.appAccountToken !== tx.appAccountToken) rejectOwnership();
  return renewal;
}

const restoreProofSchema = z.object({
  receiptType: z.enum(["Sandbox", "Production"]),
  receiptCreationDate: appleTime,
  bundleId: z.string().min(1),
  appTransactionId: z.string().min(1).max(191),
});

function rejectRestoreProof(): never {
  throw new EntitlementError(
    "无法确认购买归属，请重新连接购买时的 App Store 账号后恢复购买，或联系支持。",
    "APPLE_RESTORE_PROOF_REQUIRED", 422,
  );
}

function readRestoreProof(
  input: VerificationInput, tx: z.infer<typeof storeKitTxSchema>, environment: StoreEnvironment,
) {
  if (!input.restoreAfterDeletion) return undefined;
  if (!input.signedAppTransaction || tx.inAppOwnershipType !== "PURCHASED" || !tx.appTransactionId?.trim()) {
    rejectRestoreProof();
  }
  const parsed = restoreProofSchema.safeParse(verifyStoreKitJws(input.signedAppTransaction, { appTransaction: true }));
  if (!parsed.success) rejectRestoreProof();
  const proof = parsed.data;
  assertEnvironment(proof.receiptType, environment);
  assertAppleBundleIdMatch({ actualBundleId: proof.bundleId, expectedBundleId: process.env.APPLE_BUNDLE_ID });
  if (proof.appTransactionId !== tx.appTransactionId) rejectRestoreProof();
  if (tx.isUpgraded || tx.revocationDate || (tx.expiresDate && tx.expiresDate <= Date.now())) {
    rejectInactivePurchase();
  }
  return proof.receiptCreationDate;
}

function rejectInactivePurchase(): never {
  throw new EntitlementError("该笔购买已失效或已被撤销，无法恢复。", "APPLE_RESTORE_NOT_ACTIVE", 422);
}

/** 客户端补单与通知共用证据解析。所有计费字段来自已验证的 Apple 凭证。 */
function readAppleChain(
  input: VerificationInput, environment: StoreEnvironment, userId: string | null, notification?: Notification,
): { chain: AppleChain; productId: string; proofIssuedAt?: number } {
  const parsed = storeKitTxSchema.safeParse(verifyStoreKitJws(input.signedTransactionInfo));
  if (!parsed.success) {
    throw new EntitlementError("交易凭证字段不完整或缺少购买账号", "INVALID_TX_PAYLOAD", 400);
  }
  const tx = parsed.data;
  assertEnvironment(tx.environment, environment);
  assertAppleBundleIdMatch({ actualBundleId: tx.bundleId, expectedBundleId: process.env.APPLE_BUNDLE_ID });
  // 是否允许旧 appAccountToken 只能在锁定交易归属后判断。
  if (userId !== null && !userId.trim()) rejectOwnership();
  const proofIssuedAt = readRestoreProof(input, tx, environment);
  if (input.productId && input.productId !== tx.productId) {
    throw new EntitlementError("提交的商品标识与交易凭证不一致", "PRODUCT_ID_MISMATCH", 400);
  }
  const plan = mapAppleProductIdToPlan(tx.productId);
  const lifetime = plan === "pro_lifetime";
  const now = Date.now();
  if (lifetime !== (tx.type === "Non-Consumable") || lifetime !== (tx.expiresDate === undefined) ||
      tx.purchaseDate > Math.min(now, tx.signedDate) ||
      (tx.expiresDate !== undefined && tx.expiresDate <= tx.purchaseDate) ||
      (tx.revocationDate !== undefined && (tx.revocationDate < tx.purchaseDate ||
        tx.revocationDate > Math.min(now, tx.signedDate)))) {
    throw new EntitlementError("交易商品或时间不合法", "INVALID_TX_PAYLOAD", 400);
  }
  const renewal = validateRenewal(input.signedRenewalInfo, tx, environment);
  const kind = notification?.notificationType;
  if ((kind === "REFUND" || kind === "REVOKE") && !tx.revocationDate) {
    throw new EntitlementError("退款通知缺少撤销时间", "INVALID_REVOCATION", 400);
  }
  if (kind === "DID_CHANGE_RENEWAL_STATUS" &&
      (!renewal || (notification?.subtype === "AUTO_RENEW_ENABLED") !== (renewal.autoRenewStatus === 1))) {
    throw new EntitlementError("续订状态与通知不一致", "INVALID_RENEWAL_PAYLOAD", 400);
  }
  const expiresDate = tx.expiresDate ? new Date(tx.expiresDate) : null;
  let end = expiresDate;
  let status: EntitlementStatus = !lifetime && tx.offerDiscountType === "FREE_TRIAL" ? "trialing" : "active";
  if (tx.revocationDate) {
    status = "revoked";
  } else if (!lifetime) {
    if (kind === "DID_FAIL_TO_RENEW" && notification?.subtype === "GRACE_PERIOD" &&
        renewal?.gracePeriodExpiresDate && renewal.gracePeriodExpiresDate > (tx.expiresDate ?? now)) {
      end = new Date(renewal.gracePeriodExpiresDate);
      status = "grace_period";
    }
    if (!end || end.getTime() <= now || kind === "EXPIRED" || kind === "GRACE_PERIOD_EXPIRED") status = "expired";
  }
  const chain: AppleChain = {
    userId,
    detachedAt: null,
    environment,
    appAccountToken: tx.appAccountToken,
    transactionId: tx.transactionId,
    originalTransactionId: tx.originalTransactionId,
    plan,
    status,
    purchaseDate: new Date(tx.purchaseDate),
    signedDate: new Date(Math.max(tx.signedDate, notification?.signedDate ?? 0)),
    renewalSignedDate: renewal ? new Date(renewal.signedDate) : null,
    expiresDate,
    currentPeriodEnd: end,
    revocationDate: tx.revocationDate ? new Date(tx.revocationDate) : null,
    autoRenew: !lifetime && ACTIVE_ENTITLEMENT_STATUSES.has(status) && renewal?.autoRenewStatus === 1,
  };
  return { chain, productId: tx.productId, proofIssuedAt };
}

const supportedNotifications = new Set([
  "SUBSCRIBED", "DID_RENEW", "ONE_TIME_CHARGE", "OFFER_REDEEMED", "DID_FAIL_TO_RENEW",
  "DID_CHANGE_RENEWAL_STATUS", "EXPIRED", "GRACE_PERIOD_EXPIRED", "REFUND", "REVOKE",
]);

class OwnerChanged extends Error {}

function retryable(error: unknown): boolean {
  if (error instanceof OwnerChanged) return true;
  if (typeof error !== "object" || !error) return false;
  const cause = "cause" in error && error.cause ? error.cause : error;
  return typeof cause === "object" && cause !== null && "code" in cause &&
    ["ER_LOCK_DEADLOCK", "ER_LOCK_WAIT_TIMEOUT", "ER_DUP_ENTRY"].includes(String(cause.code));
}

function detachedPurchaseKey(chain: AppleChain) {
  return and(
    eq(detachedApplePurchase.ledger, chain.environment === storeEnvironment() ? "primary" : "sandbox"),
    eq(detachedApplePurchase.originalTransactionId, chain.originalTransactionId),
  );
}

/** 对没有已签名交易链的老快照，要求账期一致，或确认为同一原始订单的后续新购。 */
function matchesDetachedSnapshot(row: typeof detachedApplePurchase.$inferSelect, incoming: AppleChain) {
  const samePeriod = row.plan === incoming.plan &&
    row.currentPeriodEnd?.getTime() === incoming.expiresDate?.getTime();
  if (samePeriod && ACTIVE_ENTITLEMENT_STATUSES.has(row.status)) return true;
  return row.plan !== "pro_lifetime" && incoming.plan !== "pro_lifetime" && row.currentPeriodEnd &&
    incoming.expiresDate && incoming.expiresDate > row.currentPeriodEnd && incoming.purchaseDate > row.updatedAt;
}

/** 先找用户再加用户行锁，与兑换码、账号注销的顺序一致。加锁前后发生首次绑定则重试。 */
async function lockAppleOwner(
  tx: AppleTransaction, incoming: AppleChain, sessionId?: string, proofIssuedAt?: number,
) {
  const { appleSubscription, userEntitlement } = appleTables(incoming.environment);
  const { originalTransactionId: original, appAccountToken: account } = incoming;
  const onChain = eq(appleSubscription.originalTransactionId, original);
  const onLegacy = eq(userEntitlement.externalSubId, original);
  const [hint] = await tx.select({ userId: appleSubscription.userId }).from(appleSubscription).where(onChain);
  const [legacyHint] = await tx.select({ userId: userEntitlement.userId }).from(userEntitlement).where(onLegacy);
  const userId = incoming.userId ?? hint?.userId ?? legacyHint?.userId ?? null;
  if (userId) {
    const [owner] = await tx.select({ deletedAt: user.deletedAt, deletionRequestedAt: user.deletionRequestedAt })
      .from(user).where(eq(user.id, userId)).for("update");
    // 客户端提交期间可能退出或申请注销。Apple 独立通知仍须在冷静期处理退款。
    if (incoming.userId !== null) {
      const [active] = owner && !owner.deletedAt && !owner.deletionRequestedAt && sessionId
        ? await tx.select({ id: session.id }).from(session)
          .where(activeSessionForUser(userId, sessionId)).for("update")
        : [];
      if (!active) throw new EntitlementError("登录已失效，请重新登录", "SESSION_EXPIRED", 401);
    } else if (!owner) {
      // 锁前看到旧持有人，等待用户行锁期间他可能刚完成删除。按最新链重读。
      throw new OwnerChanged();
    } else if (owner.deletedAt) {
      throw new EntitlementError("账号不存在", "USER_NOT_FOUND", 404);
    }
  }
  const [previous] = await tx.select().from(appleSubscription).where(onChain).for("update");
  const [legacy] = await tx.select({ userId: userEntitlement.userId })
    .from(userEntitlement).where(onLegacy).for("update");
  if (!incoming.userId && (previous?.userId ?? legacy?.userId ?? null) !== userId) throw new OwnerChanged();
  if ((legacy && legacy.userId !== userId) || (previous && (
      previous.environment !== incoming.environment || previous.appAccountToken !== account ||
      (previous.userId && previous.userId !== userId)))) rejectOwnership();
  const [detached] = previous?.userId ? [] : await tx.select().from(detachedApplePurchase)
    .where(detachedPurchaseKey(incoming)).for("update");
  if (detached && detached.appAccountToken !== account) rejectOwnership();
  const detachedAt = previous?.detachedAt ?? detached?.detachedAt ?? null;
  if (userId) {
    const alreadyRestored = previous?.detachedAt && previous.userId === userId;
    if (detachedAt && !previous?.userId) {
      // 从未绑定的通知、普通账号及冷静期账号不会进入此路径。再次注销会刷新时间下界。
      if (!incoming.userId || !proofIssuedAt) rejectOwnership();
      const now = Date.now();
      if (detached && !matchesDetachedSnapshot(detached, incoming)) rejectInactivePurchase();
      if (proofIssuedAt <= detachedAt.getTime() || proofIssuedAt > now || now - proofIssuedAt > 15 * 60_000) {
        rejectRestoreProof();
      }
    } else if (!alreadyRestored && account !== appleAccountToken(userId)) {
      rejectOwnership();
    }
  }
  const [existing] = await tx.select({ original: appleSubscription.originalTransactionId })
    .from(appleSubscription).where(eq(appleSubscription.transactionId, incoming.transactionId)).for("update");
  if (existing && existing.original !== original) rejectOwnership();
  if (previous?.transactionId === incoming.transactionId &&
      (previous.plan !== incoming.plan || previous.purchaseDate.getTime() !== incoming.purchaseDate.getTime() ||
       previous.expiresDate?.getTime() !== incoming.expiresDate?.getTime())) {
    throw new EntitlementError("同一交易的静态字段不一致", "APPLE_TRANSACTION_MISMATCH", 400);
  }
  return { previous, userId, detachedAt, detached };
}

/** 历史库只有权益快照，无法从原始订单号推断当前交易号。只采信匹配账期或确证的新购。 */
function mayAdoptLegacy(current: UserEntitlementRow, incoming: AppleChain, now: Date): boolean {
  const same = current.externalSubId === incoming.originalTransactionId && current.plan === incoming.plan &&
    current.currentPeriodEnd?.getTime() === incoming.expiresDate?.getTime();
  if (current.status === "revoked") {
    return (same && incoming.status === "revoked") || incoming.purchaseDate > current.updatedAt;
  }
  if (computeEntitlementState(current, now).isPro) return same;
  const end = current.currentPeriodEnd;
  if (!end || end > now) return false;
  // 商店有时会在旧账期结束前扣续订款。只有同一原始订单且确证续至更晚日期才接受。
  return incoming.purchaseDate >= end ||
    (current.externalSubId === incoming.originalTransactionId && incoming.purchaseDate > current.updatedAt &&
      incoming.expiresDate !== null && incoming.expiresDate > end && incoming.expiresDate > now);
}

/** 旧版通知只有审计流水，不能靠新表为空推断从未退款。旧记录只读，不回填签名时间。 */
async function hadLegacyRefund(tx: AppleTransaction, chain: AppleChain) {
  const { subscriptionEvent } = appleTables(chain.environment);
  const owner = chain.userId ? eq(subscriptionEvent.userId, chain.userId) : undefined;
  const [refund] = await tx.select({ id: subscriptionEvent.id })
    .from(subscriptionEvent)
    .where(and(
      or(owner, isNull(subscriptionEvent.userId)),
      eq(subscriptionEvent.source, "app_store"),
      or(eq(subscriptionEvent.eventType, "REFUND"), like(subscriptionEvent.eventType, "REFUND:%"),
        eq(subscriptionEvent.eventType, "REVOKE"), like(subscriptionEvent.eventType, "REVOKE:%")),
      sql`${subscriptionEvent.rawSummary} ->> '$.transactionId' = ${chain.transactionId}`,
      sql`${subscriptionEvent.rawSummary} ->> '$.originalTransactionId' = ${chain.originalTransactionId}`,
      sql`coalesce(nullif(${subscriptionEvent.rawSummary} ->> '$.environment', 'null'), ${chain.environment}) = ${chain.environment}`,
    )).limit(1);
  return Boolean(refund);
}

async function applyAppleChain(tx: AppleTransaction, incoming: AppleChain, previous?: AppleChain) {
  const { appleSubscription, userEntitlement, subscriptionEvent } = appleTables(incoming.environment);
  const { userId } = incoming;
  const now = new Date();
  const [current] = userId ? await tx.select().from(userEntitlement)
    .where(eq(userEntitlement.userId, userId)).for("update") : [];
  const chains = userId ? await tx.select().from(appleSubscription)
    .where(eq(appleSubscription.userId, userId)).for("update") : [];
  const currentChain = chains.find((chain) => chain.originalTransactionId === current?.externalSubId);
  const legacy = current?.source === "app_store" && !currentChain;
  // 旧库只保留一份展示快照。买断和独立周期可同时存在，不能因当前展示另一方案就跳过入账。
  const independent = legacy && current.status !== "revoked" &&
    current.externalSubId !== incoming.originalTransactionId &&
    (current.plan === "pro_lifetime") !== (incoming.plan === "pro_lifetime");
  if (legacy && !independent && !mayAdoptLegacy(current, incoming, now)) {
    if (current.externalSubId === incoming.originalTransactionId && current.currentPeriodEnd &&
        current.currentPeriodEnd > now && incoming.expiresDate && incoming.expiresDate > current.currentPeriodEnd &&
        incoming.purchaseDate > current.updatedAt && ACTIVE_ENTITLEMENT_STATUSES.has(incoming.status)) {
      throw new EntitlementError("原账期尚未结束，请稍后重试续期", "APPLE_RENEWAL_PENDING", 503);
    }
    return;
  }
  if (legacy && !incoming.renewalSignedDate && current.externalSubId === incoming.originalTransactionId &&
      ACTIVE_ENTITLEMENT_STATUSES.has(incoming.status)) {
    incoming.autoRenew = current.autoRenew;
  }
  const next = { ...advanceAppleChain(previous, incoming, now), userId, detachedAt: previous?.detachedAt ?? incoming.detachedAt };
  // 先到通知可能比认领它的客户端票据更晚，以实际候选交易核对旧退款。
  if (next.status !== "revoked" && (previous?.transactionId !== next.transactionId || !previous.userId) &&
      await hadLegacyRefund(tx, next)) return;
  if (previous && previous.transactionId !== incoming.transactionId && next.transactionId !== incoming.transactionId &&
      previous.status !== "revoked" && previous.plan === "pro_yearly" && incoming.plan === "pro_monthly" &&
      incoming.purchaseDate > previous.purchaseDate && ACTIVE_ENTITLEMENT_STATUSES.has(incoming.status)) {
    // 短期改购可能早于年费退款送达。回滚本次通知幂等键，让 Apple 或未完结订单稍后重投。
    throw new EntitlementError("正在核对上次购买的退款状态，请稍后重试", "APPLE_REPLACEMENT_PENDING", 503);
  }
  if (previous) {
    await tx.update(appleSubscription).set(next)
      .where(eq(appleSubscription.originalTransactionId, next.originalTransactionId));
  } else {
    await tx.insert(appleSubscription).values(next);
  }
  // 通知先于客户端到达时保存已验证的交易链。只有本人首次验签才能建立用户绑定。
  if (!userId) return;
  // 被退款的买断不能挤掉仍有效的旧年费。旧买断撤销时会重新选出已经核验的有效周期。
  if (independent && computeEntitlementState(current, now).isPro &&
      (current.plan === "pro_lifetime" || next.status !== "active")) return;

  // 管理员撤权会保留原支付来源。每次计算都剔除撤权前购买的链，避免后续改购时旧终身权益复活。
  const [manual] = await tx.select({ at: subscriptionEvent.createdAt }).from(subscriptionEvent)
    .where(and(eq(subscriptionEvent.userId, userId), eq(subscriptionEvent.source, "admin_grant"),
      eq(subscriptionEvent.eventType, "ADMIN_REVOKE")))
    .orderBy(desc(subscriptionEvent.createdAt)).limit(1).for("update");
  const blockedUntil = current?.status === "revoked" && currentChain?.status !== "revoked"
    ? current.updatedAt : manual?.at;
  const candidates = [...chains.filter((chain) => chain.originalTransactionId !== next.originalTransactionId), next];
  const chosen = selectAppleChain(candidates.filter((item) => !blockedUntil || item.purchaseDate > blockedUntil),
    now, current?.externalSubId);
  if (!chosen) return;
  if (current && current.source !== "app_store") {
    // 不能用无关的退款/过期交易覆盖人工授权或兑换码延长的权益。
    if (current.status === "revoked" && chosen.purchaseDate <= current.updatedAt) return;
    if (computeEntitlementState(current, now).isPro) {
      if (current.source !== "promo_code" || current.plan === "pro_lifetime" ||
          !ACTIVE_ENTITLEMENT_STATUSES.has(chosen.status) ||
          (chosen.currentPeriodEnd && current.currentPeriodEnd && chosen.currentPeriodEnd <= current.currentPeriodEnd)) return;
    }
  }
  const trialUsedAt = current?.trialUsedAt ?? (chosen.status === "trialing" ? chosen.purchaseDate : null);
  if (current && current.source === "app_store" && current.externalSubId === chosen.originalTransactionId &&
      current.plan === chosen.plan && current.status === chosen.status && current.autoRenew === chosen.autoRenew &&
      current.currentPeriodEnd?.getTime() === chosen.currentPeriodEnd?.getTime() &&
      current.trialUsedAt?.getTime() === trialUsedAt?.getTime()) return;
  const patch = {
    source: "app_store" as const,
    externalSubId: chosen.originalTransactionId,
    plan: chosen.plan,
    status: chosen.status,
    currentPeriodEnd: chosen.currentPeriodEnd,
    autoRenew: chosen.autoRenew,
    trialUsedAt,
    updatedAt: now,
  };
  if (current) {
    await tx.update(userEntitlement).set(patch).where(eq(userEntitlement.userId, userId));
  } else {
    await tx.insert(userEntitlement).values({ userId, ...patch });
  }
}

async function saveAppleEvent(
  environment: StoreEnvironment, chain: AppleChain | null, source: { sessionId: string; proofIssuedAt?: number } | { notification: Notification },
) {
  const { appleSubscription, subscriptionEvent } = appleTables(environment);
  const notification = "notification" in source ? source.notification : undefined;
  const sessionId = "sessionId" in source ? source.sessionId : undefined;
  const proofIssuedAt = "sessionId" in source ? source.proofIssuedAt : undefined;
  const key = notification ? `apple_notif:${notification.notificationUUID}` :
    `apple_${chain?.status === "revoked" ? "refund" : "tx"}:${chain?.transactionId}`;
  const kind = notification ? [notification.notificationType, notification.subtype].filter(Boolean).join(":") :
    chain?.status === "revoked" ? "REFUND" : "PURCHASE_VERIFY";

  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        try {
          await assertAppleLedger(tx, storeEnvironment());
        } catch {
          throw new EntitlementError("当前商店账本不可用，请稍后重试", "STORE_LEDGER_UNAVAILABLE", 503);
        }
        const { previous, userId, detachedAt, detached } = chain
          ? await lockAppleOwner(tx, chain, sessionId, proofIssuedAt)
          : { previous: undefined, userId: null, detachedAt: null, detached: undefined };
        const [prior] = await tx.select().from(subscriptionEvent)
          .where(eq(subscriptionEvent.externalEventId, key)).for("update");
        if (prior) {
          if (prior.userId && prior.userId !== userId) rejectOwnership();
          if (prior.rawSummary?.environment && prior.rawSummary.environment !== environment) rejectOwnership();
          if (notification) return { duplicate: true, recorded: false };
          if (prior.rawSummary?.originalTransactionId !== chain?.originalTransactionId) rejectOwnership();
        } else {
          await tx.insert(subscriptionEvent).values({
            id: randomUUID(), userId, source: "app_store", externalEventId: key, eventType: kind.slice(0, 64),
            rawSummary: {
              environment, originalTransactionId: chain?.originalTransactionId ?? null,
              transactionId: chain?.transactionId ?? null, plan: chain?.plan ?? null,
              signedDate: chain?.signedDate.getTime() ?? notification?.signedDate,
              purchaseDate: chain?.purchaseDate.getTime() ?? null,
              revocationDate: chain?.revocationDate?.getTime() ?? null,
              notificationType: notification?.notificationType ?? null,
              subtype: notification?.subtype ?? null, isTrial: chain?.status === "trialing",
            },
          });
        }
        if (chain && prior?.eventType !== "REFUND" && (!notification || supportedNotifications.has(notification.notificationType))) {
          await applyAppleChain(tx, { ...chain, userId, detachedAt }, previous);
        }
        // 审计流水和当前展示方案都不能证明这笔订单已入账。锁内回读避免用别的订单完结本单。
        let recorded = false;
        if (!notification && chain && userId) {
          const [entry] = await tx.select({ status: appleSubscription.status }).from(appleSubscription)
            .where(and(eq(appleSubscription.userId, userId),
              eq(appleSubscription.originalTransactionId, chain.originalTransactionId),
              eq(appleSubscription.transactionId, chain.transactionId),
              eq(appleSubscription.environment, environment),
              eq(appleSubscription.appAccountToken, chain.appAccountToken),
              eq(appleSubscription.plan, chain.plan))).for("share");
          recorded = !!entry && (entry.status === "revoked") === (chain.status === "revoked");
          if (detachedAt && !previous?.userId && (
            !recorded || !entry || !ACTIVE_ENTITLEMENT_STATUSES.has(entry.status) ||
            (chain.expiresDate && chain.expiresDate.getTime() <= Date.now())
          )) {
            // 必须连同事件写入、改绑和快照一起回滚，不能用曾经有效的票据抢占已退款或过期的链。
            rejectInactivePurchase();
          }
          if (detached) await tx.delete(detachedApplePurchase).where(detachedPurchaseKey(chain));
        }
        return { duplicate: Boolean(prior), recorded };
      });
    } catch (error) {
      if (!retryable(error) || attempt >= 2) throw error;
    }
  }
}

export async function verifyApplePurchaseForUser(
  userId: string, sessionId: string, input: VerificationInput,
  environment: StoreEnvironment = storeEnvironment(),
) {
  const { chain, productId, proofIssuedAt } = readAppleChain(input, environment, userId);
  const { recorded } = await saveAppleEvent(environment, chain, { sessionId, proofIssuedAt });
  return {
    ...await getEntitlementSnapshotForUser(userId, environment),
    appleTransaction: {
      transactionId: chain.transactionId,
      originalTransactionId: chain.originalTransactionId,
      environment, productId, revoked: chain.status === "revoked", recorded,
    },
  };
}

export async function handleAppleWebhookNotification(
  signedPayload: string,
): Promise<{ ok: true; duplicate?: boolean; handledType: string }> {
  const parsed = notificationSchema.safeParse(verifyStoreKitJws(signedPayload));
  if (!parsed.success) {
    throw new EntitlementError("Apple 通知载荷字段不完整", "INVALID_APPLE_NOTIFICATION", 400);
  }
  const notification = parsed.data;
  const { notificationType, data } = notification;
  const test = notificationType === "TEST";
  // 只有签名内同时指明本应用及 Sandbox 的通知才能切换到沙盒。缺少环境的空 TEST 始终留在主账本。
  const environment = data?.environment === "Sandbox" && data.bundleId ? "Sandbox" : storeEnvironment();
  assertAppleBundleIdMatch({
    actualBundleId: data?.bundleId, expectedBundleId: process.env.APPLE_BUNDLE_ID, allowMissing: test,
  });
  if (!test || data?.environment !== undefined) assertEnvironment(data?.environment, environment);
  if (!data?.signedTransactionInfo && (supportedNotifications.has(notificationType) || data?.signedRenewalInfo)) {
    throw new EntitlementError("Apple 通知缺少交易凭证", "INVALID_APPLE_NOTIFICATION", 400);
  }
  const chain = data?.signedTransactionInfo ? readAppleChain({
    signedTransactionInfo: data.signedTransactionInfo, signedRenewalInfo: data.signedRenewalInfo,
  }, environment, null, notification).chain : null;
  const { duplicate } = await saveAppleEvent(environment, chain, { notification });
  return { ok: true, handledType: notificationType, ...(duplicate ? { duplicate } : {}) };
}
