/**
 * 云端托管 AI 运行时动态配置服务（AES-256-GCM 静态加密 + 严格防 SSRF + 三级回退 + 15 秒内存缓存 + 连通性探测）。
 *
 * 安全与隐私红线：
 * 1. 本模块严禁 import energy、measurements、profile 等任何健康或身体测量模块（物理隔离 Apple HealthKit 数据）；
 * 2. 数据库仅存储 AES-256-GCM 密文（格式 v1:<ivHex>:<tagHex>:<cipherHex>，12 字节随机 IV + 16 字节 AuthTag），绝不明文落库；
 * 3. 管理端读取与更新响应仅返回布尔状态、来源与脱敏掩码（如 sk-••••••9a2f），绝不在 HTTP 响应或日志中暴露明文密钥；
 * 4. 所有自定义模型 Base URL 强制通过 HTTPS 协议、禁内嵌凭据/查询串/锚点/路径穿越，并完整拦截 IPv4/IPv6 私网与云元数据地址。
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { isIP } from "node:net";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { aiRuntimeConfig, type AiRuntimeConfigRow } from "@/db/schema";

export const AI_RUNTIME_CONFIG_ROW_ID = "default";
export const AI_RUNTIME_CONFIG_CACHE_TTL_MS = 15_000;

export const DEFAULT_VISION_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
export const DEFAULT_FREE_VISION_MODEL = "qwen3-vl-flash";
export const DEFAULT_PRO_VISION_MODEL = "qwen3-vl-plus";
export const DEFAULT_VISION_ENABLE_THINKING = false;

export const DEFAULT_TEXT_BASE_URL = "https://api.deepseek.com";
export const DEFAULT_TEXT_MODEL = "deepseek-flash";
export const DEFAULT_ENABLE_WEB_SEARCH = true;

export const DEFAULT_AI_QUOTA_LIMITS = {
  freeDailyVision: 10,
  freeDailyText: 20,
  proDailyVision: 80,
  proDailyText: 150,
  perMinute: 6,
} as const;

const probeTimeoutMs = 15_000;
const dbReadFallbackTimeoutMs = 1_500;
const CIPHER_VERSION_PREFIX = "v1";
const KEY_DERIVATION_SALT = "bodytrace:ai-runtime-config:aes-256-gcm:v1";
const CIPHER_AAD = Buffer.from("bodytrace:ai-api-key:v1", "utf8");

export type AiConfigErrorCode =
  | "AI_CONFIG_SECRET_MISSING"
  | "AI_KEY_DECRYPT_FAILED"
  | "AI_CONFIG_INVALID_URL"
  | "AI_CONFIG_INVALID_INPUT"
  | "AI_KEY_MISSING"
  | "AI_PROBE_FAILED"
  | "SCHEMA_NOT_MIGRATED";

function isAiConfigSchemaNotMigratedError(error: unknown): boolean {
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

export class AiConfigError extends Error {
  constructor(
    message: string,
    public readonly code: AiConfigErrorCode,
    public readonly httpStatus: number = 400,
  ) {
    super(message);
    this.name = "AiConfigError";
  }
}

export type ApiKeySource = "db" | "env" | "none";

export type AiRuntimeQuotaLimits = {
  freeDailyVision: number;
  freeDailyText: number;
  proDailyVision: number;
  proDailyText: number;
  perMinute: number;
};

export type EffectiveAiRuntimeConfig = {
  aiEnabled: boolean;
  visionBaseUrl: string;
  visionApiKey: string;
  visionApiKeySource: ApiKeySource;
  visionApiKeyDecryptError: boolean;
  visionModel: string;
  proVisionModel: string;
  visionEnableThinking: boolean;
  textBaseUrl: string;
  textApiKey: string;
  textApiKeySource: ApiKeySource;
  textApiKeyDecryptError: boolean;
  textModel: string;
  proTextModel: string;
  enableWebSearch: boolean;
  limits: AiRuntimeQuotaLimits;
  configSource: "db" | "env" | "default";
  updatedBy: string | null;
  updatedAt: string | null;
};

export type AdminAiConfigView = {
  aiEnabled: boolean;
  visionBaseUrl: string;
  visionBaseUrlOverride: string | null;
  visionApiKeyConfigured: boolean;
  visionApiKeyMasked: string | null;
  visionApiKeySource: ApiKeySource;
  visionApiKeyDecryptError?: boolean;
  visionModel: string;
  visionModelOverride: string | null;
  proVisionModel: string;
  proVisionModelOverride: string | null;
  visionEnableThinking: boolean;
  textBaseUrl: string;
  textBaseUrlOverride: string | null;
  textApiKeyConfigured: boolean;
  textApiKeyMasked: string | null;
  textApiKeySource: ApiKeySource;
  textApiKeyDecryptError?: boolean;
  textModel: string;
  textModelOverride: string | null;
  proTextModel: string;
  proTextModelOverride: string | null;
  enableWebSearch: boolean;
  freeDailyVisionLimit: number;
  freeDailyVisionLimitOverride: number | null;
  freeDailyTextLimit: number;
  freeDailyTextLimitOverride: number | null;
  proDailyVisionLimit: number;
  proDailyVisionLimitOverride: number | null;
  proDailyTextLimit: number;
  proDailyTextLimitOverride: number | null;
  perMinuteLimit: number;
  perMinuteLimitOverride: number | null;
  configSource: "db" | "env" | "default";
  updatedBy: string | null;
  updatedAt: string | null;
};

/* ==================== 1. AES-256-GCM 密钥加解密与脱敏掩码 ==================== */

let cachedDerivedKey: { digest: string; key: Buffer } | null = null;

/** 从 AI_CONFIG_ENCRYPTION_KEY 或 BETTER_AUTH_SECRET 派生 32 字节 AES-256 密钥。 */
export function deriveAiConfigEncryptionKey(
  env: Record<string, string | undefined> = process.env,
): Buffer {
  const rawSecret =
    env.AI_CONFIG_ENCRYPTION_KEY?.trim() || env.BETTER_AUTH_SECRET?.trim() || "";
  if (!rawSecret) {
    throw new AiConfigError(
      "服务端未配置 AI_CONFIG_ENCRYPTION_KEY 或 BETTER_AUTH_SECRET，无法加密处理 API 密钥",
      "AI_CONFIG_SECRET_MISSING",
      500,
    );
  }

  const secretDigest = createHash("sha256").update(rawSecret, "utf8").digest("hex");
  if (cachedDerivedKey && cachedDerivedKey.digest === secretDigest) {
    return cachedDerivedKey.key;
  }

  const derived = scryptSync(rawSecret, KEY_DERIVATION_SALT, 32);
  cachedDerivedKey = { digest: secretDigest, key: derived };
  return derived;
}

function validatePlainApiKeyInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new AiConfigError("API 密钥不能为空", "AI_CONFIG_INVALID_INPUT", 400);
  }
  if (trimmed.length > 512 || /[\x00-\x1F\x7F]/.test(trimmed)) {
    throw new AiConfigError("API 密钥包含非法控制字符或长度超出限制", "AI_CONFIG_INVALID_INPUT", 400);
  }
  if (trimmed.includes("••")) {
    throw new AiConfigError(
      "请勿提交脱敏掩码作为 API 密钥；若不修改密钥请在请求中省略该字段",
      "AI_CONFIG_INVALID_INPUT",
      400,
    );
  }
  return trimmed;
}

/**
 * 使用 AES-256-GCM 加密明文 API Key：
 * - 每次生成 12 字节密码学安全随机 IV；
 * - 绑定 AAD 防跨上下文替换，生成 16 字节 AuthTag；
 * - 序列化为 `v1:<ivHex>:<tagHex>:<cipherHex>`。
 */
export function encryptAiApiKey(
  plainApiKey: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const cleanKey = validatePlainApiKeyInput(plainApiKey);
  const key = deriveAiConfigEncryptionKey(env);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(CIPHER_AAD);

  const encrypted = Buffer.concat([cipher.update(cleanKey, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${CIPHER_VERSION_PREFIX}:${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

/** 解密并严格校验 `v1:<ivHex>:<tagHex>:<cipherHex>` 密文完整性。 */
export function decryptAiApiKey(
  cipherPayload: string,
  env: Record<string, string | undefined> = process.env,
): string {
  if (typeof cipherPayload !== "string") {
    throw new AiConfigError("API 密钥密文格式不合法", "AI_KEY_DECRYPT_FAILED", 500);
  }
  const parts = cipherPayload.trim().split(":");
  if (parts.length !== 4 || parts[0] !== CIPHER_VERSION_PREFIX) {
    throw new AiConfigError("API 密钥密文版本或段数不合法", "AI_KEY_DECRYPT_FAILED", 500);
  }

  const [, ivHex, tagHex, cipherHex] = parts;
  if (
    !/^[0-9a-f]{24}$/i.test(ivHex) ||
    !/^[0-9a-f]{32}$/i.test(tagHex) ||
    cipherHex.length < 2 ||
    cipherHex.length % 2 !== 0 ||
    !/^[0-9a-f]+$/i.test(cipherHex)
  ) {
    throw new AiConfigError("API 密钥密文十六进制载荷损坏", "AI_KEY_DECRYPT_FAILED", 500);
  }

  const key = deriveAiConfigEncryptionKey(env);
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      Buffer.from(ivHex, "hex"),
      { authTagLength: 16 },
    );
    decipher.setAAD(CIPHER_AAD);
    decipher.setAuthTag(Buffer.from(tagHex, "hex"));

    const decrypted = Buffer.concat([
      decipher.update(Buffer.from(cipherHex, "hex")),
      decipher.final(),
    ]).toString("utf8");

    if (!decrypted.trim()) {
      throw new Error("empty key");
    }
    return decrypted;
  } catch {
    throw new AiConfigError(
      "API 密钥密文完整性校验失败（可能已被篡改或加密主密钥已变更）",
      "AI_KEY_DECRYPT_FAILED",
      500,
    );
  }
}

/**
 * 生成安全的 API Key 脱敏掩码（如 `sk-••••••9a2f`），绝不泄露完整或高比例明文。
 */
export function maskApiKey(rawKey: string | null | undefined): string | null {
  if (typeof rawKey !== "string") return null;
  const trimmed = rawKey.trim();
  if (!trimmed) return null;

  if (trimmed.length <= 4) {
    return "••••••";
  }
  if (trimmed.length <= 8) {
    return `••••••${trimmed.slice(-2)}`;
  }
  if (trimmed.startsWith("sk-") && trimmed.length >= 11) {
    return `sk-••••••${trimmed.slice(-4)}`;
  }
  return `${trimmed.slice(0, 3)}••••••${trimmed.slice(-4)}`;
}

/** 剥离错误消息或上游响应中可能反射回来的密钥与凭据片段。 */
export function redactSecretsFromText(
  rawText: string,
  knownSecrets: (string | null | undefined)[] = [],
): string {
  let sanitized = rawText;
  for (const secret of knownSecrets) {
    const clean = secret?.trim();
    if (clean && clean.length >= 4) {
      sanitized = sanitized.split(clean).join("[已脱敏密钥]");
    }
  }
  sanitized = sanitized
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [已脱敏密钥]")
    .replace(/\bsk-[A-Za-z0-9_-]{5,}\b/gi, "sk-••••••");
  return sanitized;
}

/* ==================== 2. 严格防 SSRF URL 校验器 ==================== */

function parseIpv4ToUint32(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,2})$/.test(part)) return null;
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null;
    result = ((result << 8) | octet) >>> 0;
  }
  return result;
}

function isDisallowedIpv4Uint32(ipNum: number): boolean {
  const inCidr = (base: number, prefixBits: number) => {
    const mask = prefixBits === 0 ? 0 : (~0 << (32 - prefixBits)) >>> 0;
    return ((ipNum & mask) >>> 0) === ((base & mask) >>> 0);
  };

  return (
    inCidr(0x00000000, 8) || // 0.0.0.0/8 当前网络
    inCidr(0x0a000000, 8) || // 10.0.0.0/8 RFC1918 私网
    inCidr(0x64400000, 10) || // 100.64.0.0/10 CGNAT & 阿里云内网元数据 (100.100.100.200)
    inCidr(0x7f000000, 8) || // 127.0.0.0/8 环回
    inCidr(0xa9fe0000, 16) || // 169.254.0.0/16 链路本地 & 云服务器元数据 (169.254.169.254)
    inCidr(0xac100000, 12) || // 172.16.0.0/12 RFC1918 私网
    inCidr(0xc0000000, 24) || // 192.0.0.0/24 IETF 协议保留
    inCidr(0xc0000200, 24) || // 192.0.2.0/24 TEST-NET-1
    inCidr(0xc0a80000, 16) || // 192.168.0.0/16 RFC1918 私网
    inCidr(0xc6120000, 15) || // 198.18.0.0/15 基准测试网段
    inCidr(0xc6336400, 24) || // 198.51.100.0/24 TEST-NET-2
    inCidr(0xcb007100, 24) || // 203.0.113.0/24 TEST-NET-3
    inCidr(0xe0000000, 4) || // 224.0.0.0/4 组播
    inCidr(0xf0000000, 4) // 240.0.0.0/4 保留与广播
  );
}

/** 将任意合法 IPv6 字面量展开为 8 个 16 位无符号整数，便于精准识别内网与 IPv4 映射段。 */
function parseIpv6ToGroups(rawIp: string): number[] | null {
  const clean = rawIp.replace(/^\[|\]$/g, "").toLowerCase();
  if (!clean || clean.includes("%")) return null;

  let working = clean;
  // 若末尾携带点分 IPv4（如 ::ffff:169.254.169.254），先转换为两组 16 位十六进制
  const lastColon = working.lastIndexOf(":");
  if (lastColon !== -1 && working.slice(lastColon + 1).includes(".")) {
    const ipv4Num = parseIpv4ToUint32(working.slice(lastColon + 1));
    if (ipv4Num === null) return null;
    const high = ((ipv4Num >>> 16) & 0xffff).toString(16);
    const low = (ipv4Num & 0xffff).toString(16);
    working = `${working.slice(0, lastColon)}:${high}:${low}`;
  }

  const doubleColonParts = working.split("::");
  if (doubleColonParts.length > 2) return null;

  const parseSide = (segment: string): number[] | null => {
    if (!segment) return [];
    const tokens = segment.split(":");
    const nums: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      nums.push(Number.parseInt(token, 16));
    }
    return nums;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSide(doubleColonParts[0]);
    return groups && groups.length === 8 ? groups : null;
  }

  const left = parseSide(doubleColonParts[0]);
  const right = parseSide(doubleColonParts[1]);
  if (!left || !right || left.length + right.length >= 8) return null;
  const zeroFill = new Array<number>(8 - left.length - right.length).fill(0);
  return [...left, ...zeroFill, ...right];
}

function isDisallowedIpv6Groups(g: number[]): boolean {
  const allZeroPrefix = (count: number) => g.slice(0, count).every((v) => v === 0);

  // ::/128 未指定地址 & ::1/128 环回地址
  if (allZeroPrefix(7) && (g[7] === 0 || g[7] === 1)) {
    return true;
  }

  // ::ffff:0:0/96 (IPv4 映射地址)、::ffff:0:0:0/96 (SIIT) 与 ::/96 (历史 IPv4 兼容地址)
  if (
    (allZeroPrefix(5) && g[5] === 0xffff) ||
    (allZeroPrefix(4) && g[4] === 0xffff && g[5] === 0) ||
    allZeroPrefix(6)
  ) {
    const embeddedIpv4 = (((g[6] & 0xffff) << 16) | (g[7] & 0xffff)) >>> 0;
    return isDisallowedIpv4Uint32(embeddedIpv4);
  }

  // 64:ff9b::/96 与 64:ff9b:1::/48 NAT64 转换地址
  if (g[0] === 0x0064 && g[1] === 0xff9b) {
    const embeddedIpv4 = (((g[6] & 0xffff) << 16) | (g[7] & 0xffff)) >>> 0;
    return isDisallowedIpv4Uint32(embeddedIpv4);
  }

  // 2002::/16 6to4 隧道地址（高 32 位嵌于 g[1], g[2]）
  if (g[0] === 0x2002) {
    const embeddedIpv4 = (((g[1] & 0xffff) << 16) | (g[2] & 0xffff)) >>> 0;
    if (isDisallowedIpv4Uint32(embeddedIpv4)) return true;
  }

  // fc00::/7 唯一本地私网 (ULA，含 AWS IMDSv2 fd00:ec2::254)
  if ((g[0] & 0xfe00) === 0xfc00) return true;
  // fe80::/10 链路本地 & fec0::/10 废弃站点本地
  if ((g[0] & 0xffc0) === 0xfe80 || (g[0] & 0xffc0) === 0xfec0) return true;
  // ff00::/8 组播
  if ((g[0] & 0xff00) === 0xff00) return true;
  // 2001:db8::/32 文档示例网段
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true;

  return false;
}

const DISALLOWED_EXACT_HOSTS = new Set([
  "localhost",
  "local",
  "broadcasthost",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "instance-data",
  "metadata.google.internal",
  "metadata.tencentyun.com",
  "100.100.100.200",
]);

const DISALLOWED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".lan",
  ".home.arpa",
  ".localdomain",
  ".intranet",
  ".corp",
];

function containsDotPathTraversal(rawUrl: string): boolean {
  const schemeRemoved = rawUrl.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "");
  const slashIdx = schemeRemoved.indexOf("/");
  if (slashIdx === -1) return false;
  const rawPath = schemeRemoved.slice(slashIdx);

  const checkSegments = (pathStr: string) =>
    pathStr.split("/").some((seg) => seg === "." || seg === "..");

  if (checkSegments(rawPath)) return true;
  try {
    const onceDecoded = decodeURIComponent(rawPath);
    if (onceDecoded.includes("\\") || checkSegments(onceDecoded)) return true;
    const twiceDecoded = decodeURIComponent(onceDecoded);
    if (twiceDecoded.includes("\\") || checkSegments(twiceDecoded)) return true;
  } catch {
    return true;
  }
  return false;
}

/**
 * 严格校验并规范化大模型 Base URL（防 SSRF 核心守卫）：
 * 1. 仅允许 https:// 协议，严禁内嵌账号密码、查询参数 ?、锚点 #、反斜杠与 .. 路径穿越；
 * 2. 拦截 localhost、*.local 等内网主机名及单标签内网服务名；
 * 3. 完整拦截 IPv4/IPv6 环回、RFC1918 私网、CGNAT、链路本地、云元数据（169.254.169.254 等）与 ::ffff: 映射地址。
 */
export function validateAndNormalizeAiBaseUrl(rawUrl: string): string {
  if (typeof rawUrl !== "string") {
    throw new AiConfigError("模型接口地址格式无效", "AI_CONFIG_INVALID_URL", 400);
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512) {
    throw new AiConfigError("模型接口地址不能为空且长度不得超过 512 字符", "AI_CONFIG_INVALID_URL", 400);
  }
  if (/[\x00-\x20\x7F\\]/.test(trimmed)) {
    throw new AiConfigError("模型接口地址包含非法空白、控制字符或反斜杠", "AI_CONFIG_INVALID_URL", 400);
  }
  if (trimmed.includes("?") || trimmed.includes("#")) {
    throw new AiConfigError("模型接口地址禁止携带查询参数（?）或锚点（#）", "AI_CONFIG_INVALID_URL", 400);
  }
  if (containsDotPathTraversal(trimmed)) {
    throw new AiConfigError("模型接口地址禁止包含点路径穿越（..）", "AI_CONFIG_INVALID_URL", 400);
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AiConfigError("模型接口地址不是合法的 URL", "AI_CONFIG_INVALID_URL", 400);
  }

  if (parsed.protocol !== "https:") {
    throw new AiConfigError("模型接口地址必须使用安全的 https:// 协议", "AI_CONFIG_INVALID_URL", 400);
  }

  // 同时拦截空用户名形式如 https://@example.com
  const authorityPart = trimmed.slice("https://".length).split("/")[0] ?? "";
  if (parsed.username || parsed.password || authorityPart.includes("@")) {
    throw new AiConfigError("模型接口地址禁止内嵌用户名或密码凭据", "AI_CONFIG_INVALID_URL", 400);
  }
  if (parsed.search || parsed.hash) {
    throw new AiConfigError("模型接口地址禁止携带查询参数或锚点", "AI_CONFIG_INVALID_URL", 400);
  }

  const rawHostname = parsed.hostname.toLowerCase();
  if (!rawHostname) {
    throw new AiConfigError("模型接口地址缺少有效主机名", "AI_CONFIG_INVALID_URL", 400);
  }

  if (rawHostname.startsWith("[") && rawHostname.endsWith("]")) {
    const ipv6Groups = parseIpv6ToGroups(rawHostname);
    if (!ipv6Groups || isDisallowedIpv6Groups(ipv6Groups)) {
      throw new AiConfigError(
        "安全策略禁止将模型接口指向本机环回、内网或保留 IPv6 地址",
        "AI_CONFIG_INVALID_URL",
        400,
      );
    }
  } else {
    const normalizedHost = rawHostname.replace(/\.+$/, "");
    if (!normalizedHost) {
      throw new AiConfigError("模型接口主机名无效", "AI_CONFIG_INVALID_URL", 400);
    }
    if (
      DISALLOWED_EXACT_HOSTS.has(normalizedHost) ||
      DISALLOWED_HOST_SUFFIXES.some((suffix) => normalizedHost.endsWith(suffix))
    ) {
      throw new AiConfigError(
        "安全策略禁止将模型接口指向本机或内网域名",
        "AI_CONFIG_INVALID_URL",
        400,
      );
    }

    const ipv4Num = parseIpv4ToUint32(normalizedHost);
    const ipVersion = isIP(normalizedHost);
    if (ipv4Num !== null || ipVersion === 4) {
      if (ipv4Num === null || isDisallowedIpv4Uint32(ipv4Num)) {
        throw new AiConfigError(
          "安全策略禁止将模型接口指向环回、内网私网或云元数据 IP 地址",
          "AI_CONFIG_INVALID_URL",
          400,
        );
      }
    } else if (ipVersion === 6) {
      const groups = parseIpv6ToGroups(normalizedHost);
      if (!groups || isDisallowedIpv6Groups(groups)) {
        throw new AiConfigError(
          "安全策略禁止将模型接口指向内网或保留 IPv6 地址",
          "AI_CONFIG_INVALID_URL",
          400,
        );
      }
    } else {
      const labels = normalizedHost.split(".");
      if (labels.length < 2) {
        throw new AiConfigError(
          "模型接口域名必须为完整公网域名，禁止使用单标签内网主机名",
          "AI_CONFIG_INVALID_URL",
          400,
        );
      }
      const tld = labels[labels.length - 1] ?? "";
      if (
        /^\d+$/.test(tld) ||
        labels.some(
          (label) =>
            !label ||
            label.length > 63 ||
            label.startsWith("-") ||
            label.endsWith("-") ||
            !/^[a-z0-9-]+$/.test(label),
        )
      ) {
        throw new AiConfigError("模型接口域名格式不合法", "AI_CONFIG_INVALID_URL", 400);
      }
    }
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}

export function buildValidatedChatCompletionsUrl(rawBaseUrl: string): {
  normalizedBaseUrl: string;
  chatUrl: string;
  originUrl: string;
  hostname: string;
} {
  const normalizedBaseUrl = validateAndNormalizeAiBaseUrl(rawBaseUrl);
  const parsed = new URL(normalizedBaseUrl);
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  let chatPath: string;
  if (cleanPath.endsWith("/chat/completions")) {
    chatPath = cleanPath;
  } else if (cleanPath === "") {
    chatPath = "/v1/chat/completions";
  } else {
    chatPath = `${cleanPath}/chat/completions`;
  }
  return {
    normalizedBaseUrl,
    chatUrl: `${parsed.origin}${chatPath}`,
    originUrl: parsed.origin,
    hostname: parsed.hostname.toLowerCase().replace(/\.+$/, ""),
  };
}

/* ==================== 3. 三级优先级合并与脱敏视图构建 ==================== */

function nonEmptyText(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseEnvBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (!raw) return fallback;
  const norm = raw.trim().toLowerCase();
  if (norm === "true" || norm === "1" || norm === "yes") return true;
  if (norm === "false" || norm === "0" || norm === "no") return false;
  return fallback;
}

function parsePositiveInt(raw: string | number | null | undefined): number | null {
  if (typeof raw === "number") {
    return Number.isInteger(raw) && raw > 0 ? raw : null;
  }
  if (typeof raw === "string" && raw.trim()) {
    const parsed = Number.parseInt(raw.trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function resolveChannelApiKey(
  cipherText: string | null | undefined,
  envKey: string | undefined,
  env: Record<string, string | undefined>,
): { apiKey: string; source: ApiKeySource; decryptError: boolean } {
  const cleanCipher = nonEmptyText(cipherText);
  if (cleanCipher) {
    try {
      const decrypted = decryptAiApiKey(cleanCipher, env);
      return { apiKey: decrypted, source: "db", decryptError: false };
    } catch {
      // 若服务端轮换了主密钥导致旧密文无法解密，优雅回退环境变量并标记告警，避免管理台死锁
      const fallbackEnv = nonEmptyText(envKey);
      if (fallbackEnv) {
        return { apiKey: fallbackEnv, source: "env", decryptError: true };
      }
      return { apiKey: "", source: "none", decryptError: true };
    }
  }

  const cleanEnvKey = nonEmptyText(envKey);
  if (cleanEnvKey) {
    return { apiKey: cleanEnvKey, source: "env", decryptError: false };
  }
  return { apiKey: "", source: "none", decryptError: false };
}

function resolveSafeBaseUrlWithFallback(
  dbUrl: string | null | undefined,
  envUrl: string | undefined,
  defaultUrl: string,
): string {
  for (const candidate of [nonEmptyText(dbUrl), nonEmptyText(envUrl)]) {
    if (!candidate) continue;
    try {
      return validateAndNormalizeAiBaseUrl(candidate);
    } catch {
      // 若历史环境变量误填非法 URL，忽略并安全降级至下一个优先级
    }
  }
  return defaultUrl;
}

function hasAnyAiEnvConfigured(env: Record<string, string | undefined>): boolean {
  const keys = [
    "AI_ENABLED",
    "AI_VISION_BASE_URL",
    "AI_VISION_API_KEY",
    "AI_VISION_MODEL",
    "AI_PRO_VISION_MODEL",
    "AI_VISION_ENABLE_THINKING",
    "AI_TEXT_BASE_URL",
    "AI_TEXT_API_KEY",
    "AI_TEXT_MODEL",
    "AI_PRO_TEXT_MODEL",
    "AI_ENABLE_WEB_SEARCH",
    "AI_FREE_DAILY_VISION_LIMIT",
    "AI_FREE_DAILY_TEXT_LIMIT",
    "AI_PRO_DAILY_VISION_LIMIT",
    "AI_PRO_DAILY_TEXT_LIMIT",
    "AI_PER_MINUTE_LIMIT",
  ];
  return keys.some((k) => Boolean(env[k]?.trim()));
}

/**
 * 纯函数：按「数据库非空配置 > process.env > 代码内置默认常量」三级优先级合并运行时配置。
 */
export function mergeAiRuntimeConfig(
  dbRow: AiRuntimeConfigRow | null | undefined,
  env: Record<string, string | undefined> = process.env,
): EffectiveAiRuntimeConfig {
  const row = dbRow ?? null;

  const aiEnabled =
    row !== null ? Boolean(row.aiEnabled) : parseEnvBoolean(env.AI_ENABLED, true);

  const visionBaseUrl = resolveSafeBaseUrlWithFallback(
    row?.visionBaseUrl,
    env.AI_VISION_BASE_URL,
    DEFAULT_VISION_BASE_URL,
  );
  const visionKeyInfo = resolveChannelApiKey(
    row?.visionApiKeyCipher,
    env.AI_VISION_API_KEY,
    env,
  );
  const visionModel =
    nonEmptyText(row?.visionModel) ??
    nonEmptyText(env.AI_VISION_MODEL) ??
    DEFAULT_FREE_VISION_MODEL;
  const proVisionModel =
    nonEmptyText(row?.proVisionModel) ??
    nonEmptyText(env.AI_PRO_VISION_MODEL) ??
    DEFAULT_PRO_VISION_MODEL;
  const visionEnableThinking =
    row !== null
      ? Boolean(row.visionEnableThinking)
      : parseEnvBoolean(env.AI_VISION_ENABLE_THINKING, DEFAULT_VISION_ENABLE_THINKING);

  const textBaseUrl = resolveSafeBaseUrlWithFallback(
    row?.textBaseUrl,
    env.AI_TEXT_BASE_URL,
    DEFAULT_TEXT_BASE_URL,
  );
  const textKeyInfo = resolveChannelApiKey(
    row?.textApiKeyCipher,
    env.AI_TEXT_API_KEY,
    env,
  );
  const textModel =
    nonEmptyText(row?.textModel) ??
    nonEmptyText(env.AI_TEXT_MODEL) ??
    DEFAULT_TEXT_MODEL;
  const proTextModel =
    nonEmptyText(row?.proTextModel) ??
    nonEmptyText(env.AI_PRO_TEXT_MODEL) ??
    textModel;
  const enableWebSearch =
    row !== null
      ? Boolean(row.enableWebSearch)
      : parseEnvBoolean(env.AI_ENABLE_WEB_SEARCH, DEFAULT_ENABLE_WEB_SEARCH);

  const limits: AiRuntimeQuotaLimits = {
    freeDailyVision:
      parsePositiveInt(row?.freeDailyVisionLimit) ??
      parsePositiveInt(env.AI_FREE_DAILY_VISION_LIMIT) ??
      DEFAULT_AI_QUOTA_LIMITS.freeDailyVision,
    freeDailyText:
      parsePositiveInt(row?.freeDailyTextLimit) ??
      parsePositiveInt(env.AI_FREE_DAILY_TEXT_LIMIT) ??
      DEFAULT_AI_QUOTA_LIMITS.freeDailyText,
    proDailyVision:
      parsePositiveInt(row?.proDailyVisionLimit) ??
      parsePositiveInt(env.AI_PRO_DAILY_VISION_LIMIT) ??
      DEFAULT_AI_QUOTA_LIMITS.proDailyVision,
    proDailyText:
      parsePositiveInt(row?.proDailyTextLimit) ??
      parsePositiveInt(env.AI_PRO_DAILY_TEXT_LIMIT) ??
      DEFAULT_AI_QUOTA_LIMITS.proDailyText,
    perMinute:
      parsePositiveInt(row?.perMinuteLimit) ??
      parsePositiveInt(env.AI_PER_MINUTE_LIMIT) ??
      DEFAULT_AI_QUOTA_LIMITS.perMinute,
  };

  const configSource: "db" | "env" | "default" = row
    ? "db"
    : hasAnyAiEnvConfigured(env)
      ? "env"
      : "default";

  return {
    aiEnabled,
    visionBaseUrl,
    visionApiKey: visionKeyInfo.apiKey,
    visionApiKeySource: visionKeyInfo.source,
    visionApiKeyDecryptError: visionKeyInfo.decryptError,
    visionModel,
    proVisionModel,
    visionEnableThinking,
    textBaseUrl,
    textApiKey: textKeyInfo.apiKey,
    textApiKeySource: textKeyInfo.source,
    textApiKeyDecryptError: textKeyInfo.decryptError,
    textModel,
    proTextModel,
    enableWebSearch,
    limits,
    configSource,
    updatedBy: row?.updatedBy ?? null,
    updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
  };
}

/**
 * 构建后台管理系统脱敏配置响应视图：绝不包含任何明文密钥或数据库密文！
 */
export function buildAdminAiConfigView(
  dbRow: AiRuntimeConfigRow | null | undefined,
  env: Record<string, string | undefined> = process.env,
): AdminAiConfigView {
  const effective = mergeAiRuntimeConfig(dbRow, env);
  const row = dbRow ?? null;

  return {
    aiEnabled: effective.aiEnabled,
    visionBaseUrl: effective.visionBaseUrl,
    visionBaseUrlOverride: nonEmptyText(row?.visionBaseUrl),
    visionApiKeyConfigured: Boolean(effective.visionApiKey),
    visionApiKeyMasked: maskApiKey(effective.visionApiKey),
    visionApiKeySource: effective.visionApiKeySource,
    ...(effective.visionApiKeyDecryptError ? { visionApiKeyDecryptError: true } : {}),
    visionModel: effective.visionModel,
    visionModelOverride: nonEmptyText(row?.visionModel),
    proVisionModel: effective.proVisionModel,
    proVisionModelOverride: nonEmptyText(row?.proVisionModel),
    visionEnableThinking: effective.visionEnableThinking,
    textBaseUrl: effective.textBaseUrl,
    textBaseUrlOverride: nonEmptyText(row?.textBaseUrl),
    textApiKeyConfigured: Boolean(effective.textApiKey),
    textApiKeyMasked: maskApiKey(effective.textApiKey),
    textApiKeySource: effective.textApiKeySource,
    ...(effective.textApiKeyDecryptError ? { textApiKeyDecryptError: true } : {}),
    textModel: effective.textModel,
    textModelOverride: nonEmptyText(row?.textModel),
    proTextModel: effective.proTextModel,
    proTextModelOverride: nonEmptyText(row?.proTextModel),
    enableWebSearch: effective.enableWebSearch,
    freeDailyVisionLimit: effective.limits.freeDailyVision,
    freeDailyVisionLimitOverride: parsePositiveInt(row?.freeDailyVisionLimit),
    freeDailyTextLimit: effective.limits.freeDailyText,
    freeDailyTextLimitOverride: parsePositiveInt(row?.freeDailyTextLimit),
    proDailyVisionLimit: effective.limits.proDailyVision,
    proDailyVisionLimitOverride: parsePositiveInt(row?.proDailyVisionLimit),
    proDailyTextLimit: effective.limits.proDailyText,
    proDailyTextLimitOverride: parsePositiveInt(row?.proDailyTextLimit),
    perMinuteLimit: effective.limits.perMinute,
    perMinuteLimitOverride: parsePositiveInt(row?.perMinuteLimit),
    configSource: effective.configSource,
    updatedBy: effective.updatedBy,
    updatedAt: effective.updatedAt,
  };
}

/* ==================== 4. 存储抽象、15 秒内存缓存与局部更新 ==================== */

export type AiRuntimeConfigRepository = {
  readRow(): Promise<AiRuntimeConfigRow | null>;
  upsertRow(
    updater: (existing: AiRuntimeConfigRow | null) => AiRuntimeConfigRow,
  ): Promise<AiRuntimeConfigRow>;
};

const defaultDbRepository: AiRuntimeConfigRepository = {
  async readRow(): Promise<AiRuntimeConfigRow | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const queryPromise = db
        .select()
        .from(aiRuntimeConfig)
        .where(eq(aiRuntimeConfig.id, AI_RUNTIME_CONFIG_ROW_ID))
        .limit(1)
        .then((rows) => rows[0] ?? null);

      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("AI 配置查询超时")), dbReadFallbackTimeoutMs);
        timer.unref?.();
      });

      return await Promise.race([queryPromise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  },

  async upsertRow(
    updater: (existing: AiRuntimeConfigRow | null) => AiRuntimeConfigRow,
  ): Promise<AiRuntimeConfigRow> {
    return db.transaction(async (tx) => {
      const [existing] = await tx
        .select()
        .from(aiRuntimeConfig)
        .where(eq(aiRuntimeConfig.id, AI_RUNTIME_CONFIG_ROW_ID))
        .for("update");

      const nextRow = updater(existing ?? null);

      if (existing) {
        const { id: _ignoredId, ...updateFields } = nextRow;
        void _ignoredId;
        await tx
          .update(aiRuntimeConfig)
          .set(updateFields)
          .where(eq(aiRuntimeConfig.id, AI_RUNTIME_CONFIG_ROW_ID));
      } else {
        await tx.insert(aiRuntimeConfig).values(nextRow);
      }

      const [saved] = await tx
        .select()
        .from(aiRuntimeConfig)
        .where(eq(aiRuntimeConfig.id, AI_RUNTIME_CONFIG_ROW_ID));
      return saved ?? nextRow;
    });
  },
};

let activeRepository: AiRuntimeConfigRepository = defaultDbRepository;

type CachedRowEntry = {
  row: AiRuntimeConfigRow | null;
  expiresAtMs: number;
  dbAvailable: boolean;
};

let memoryCache: CachedRowEntry | null = null;
let inflightLoad: Promise<AiRuntimeConfigRow | null> | null = null;

/** 主动清空本进程 AI 运行时配置缓存。 */
export function invalidateAiRuntimeConfigCache(): void {
  memoryCache = null;
  inflightLoad = null;
}

/** 写库成功后立即将最新数据库行注入本进程 15 秒缓存。 */
export function primeAiRuntimeConfigCache(
  row: AiRuntimeConfigRow | null,
  nowMs: number = Date.now(),
): void {
  memoryCache = {
    row,
    expiresAtMs: nowMs + AI_RUNTIME_CONFIG_CACHE_TTL_MS,
    dbAvailable: true,
  };
  inflightLoad = null;
}

/** 仅供单元测试替换/还原底层持久化适配器（不影响生产逻辑）。 */
export function setAiRuntimeConfigRepositoryForTest(
  customRepo: AiRuntimeConfigRepository | null,
): void {
  activeRepository = customRepo ?? defaultDbRepository;
  invalidateAiRuntimeConfigCache();
}

export async function loadCachedAiRuntimeConfigRow(options?: {
  forceRefresh?: boolean;
  nowMs?: number;
}): Promise<AiRuntimeConfigRow | null> {
  const nowMs = options?.nowMs ?? Date.now();
  if (!options?.forceRefresh && memoryCache && nowMs < memoryCache.expiresAtMs) {
    return memoryCache.row;
  }

  if (!options?.forceRefresh && inflightLoad) {
    return inflightLoad;
  }

  const task = (async () => {
    try {
      const row = await activeRepository.readRow();
      memoryCache = {
        row,
        expiresAtMs: (options?.nowMs ?? Date.now()) + AI_RUNTIME_CONFIG_CACHE_TTL_MS,
        dbAvailable: true,
      };
      return row;
    } catch {
      // 数据库暂不可用（如离线无 DB 单测环境）时优雅降级返回 null，自动回退 process.env 与默认常量
      memoryCache = {
        row: null,
        expiresAtMs: (options?.nowMs ?? Date.now()) + AI_RUNTIME_CONFIG_CACHE_TTL_MS,
        dbAvailable: false,
      };
      return null;
    } finally {
      inflightLoad = null;
    }
  })();

  if (!options?.forceRefresh) {
    inflightLoad = task;
  }
  return task;
}

/** 读取当前生效的完整 AI 运行时配置（带 15 秒内存缓存与无 DB 优雅回退）。 */
export async function getEffectiveAiRuntimeConfig(options?: {
  env?: Record<string, string | undefined>;
  forceRefresh?: boolean;
  nowMs?: number;
}): Promise<EffectiveAiRuntimeConfig> {
  const row = await loadCachedAiRuntimeConfigRow({
    forceRefresh: options?.forceRefresh,
    nowMs: options?.nowMs,
  });
  return mergeAiRuntimeConfig(row, options?.env ?? process.env);
}

/**
 * 供 ai-quota.ts 动态读取数据库层显式配置的非空配额覆盖项。
 * 未在数据库中显式设置的字段返回 undefined，交由调用方回退 env / 默认值。
 */
export async function getDynamicAiLimitOverrides(options?: {
  nowMs?: number;
}): Promise<Partial<AiRuntimeQuotaLimits> | null> {
  const row = await loadCachedAiRuntimeConfigRow({ nowMs: options?.nowMs });
  if (!row) return null;

  const overrides: Partial<AiRuntimeQuotaLimits> = {};
  const freeVision = parsePositiveInt(row.freeDailyVisionLimit);
  const freeText = parsePositiveInt(row.freeDailyTextLimit);
  const proVision = parsePositiveInt(row.proDailyVisionLimit);
  const proText = parsePositiveInt(row.proDailyTextLimit);
  const perMinute = parsePositiveInt(row.perMinuteLimit);

  if (freeVision !== null) overrides.freeDailyVision = freeVision;
  if (freeText !== null) overrides.freeDailyText = freeText;
  if (proVision !== null) overrides.proDailyVision = proVision;
  if (proText !== null) overrides.proDailyText = proText;
  if (perMinute !== null) overrides.perMinute = perMinute;

  return Object.keys(overrides).length > 0 ? overrides : null;
}

function validateModelIdentifier(raw: string, label: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.length > 128 || /[\x00-\x20\x7F]/.test(trimmed)) {
    throw new AiConfigError(`${label}格式无效（不得包含空格或控制字符）`, "AI_CONFIG_INVALID_INPUT", 400);
  }
  return trimmed;
}

export const adminUpdateAiConfigSchema = z
  .object({
    aiEnabled: z.boolean().optional(),
    visionBaseUrl: z.string().max(512).nullable().optional(),
    visionApiKey: z.string().max(512).nullable().optional(),
    visionModel: z.string().max(128).nullable().optional(),
    proVisionModel: z.string().max(128).nullable().optional(),
    visionEnableThinking: z.boolean().optional(),
    textBaseUrl: z.string().max(512).nullable().optional(),
    textApiKey: z.string().max(512).nullable().optional(),
    textModel: z.string().max(128).nullable().optional(),
    proTextModel: z.string().max(128).nullable().optional(),
    enableWebSearch: z.boolean().optional(),
    freeDailyVisionLimit: z.number().int().min(1).max(100000).nullable().optional(),
    freeDailyTextLimit: z.number().int().min(1).max(100000).nullable().optional(),
    proDailyVisionLimit: z.number().int().min(1).max(100000).nullable().optional(),
    proDailyTextLimit: z.number().int().min(1).max(100000).nullable().optional(),
    perMinuteLimit: z.number().int().min(1).max(10000).nullable().optional(),
  })
  .strict();

export type AdminUpdateAiConfigInput = z.infer<typeof adminUpdateAiConfigSchema>;

function resolvePatchedUrl(
  incoming: string | null | undefined,
  previous: string | null,
): string | null {
  if (incoming === undefined) return previous;
  if (incoming === null || incoming.trim() === "") return null;
  return validateAndNormalizeAiBaseUrl(incoming);
}

function resolvePatchedModel(
  incoming: string | null | undefined,
  previous: string | null,
  label: string,
): string | null {
  if (incoming === undefined) return previous;
  if (incoming === null || incoming.trim() === "") return null;
  return validateModelIdentifier(incoming, label);
}

function resolvePatchedCipher(
  incomingPlain: string | null | undefined,
  previousCipher: string | null,
  env: Record<string, string | undefined>,
): string | null {
  if (incomingPlain === undefined) return previousCipher;
  if (incomingPlain === null || incomingPlain.trim() === "") return null;
  return encryptAiApiKey(incomingPlain, env);
}

function resolvePatchedLimit(
  incoming: number | null | undefined,
  previous: number | null,
): number | null {
  if (incoming === undefined) return previous;
  return incoming;
}

/**
 * GET /api/v1/admin/ai-config：强制从最新存储读取并返回完全脱敏的管理视图。
 * 传入 `strictMigrationCheck: true` 时（如后台管理页面直读），若 `bodytrace_ai_runtime_config`
 * 尚未执行迁移则向上抛出原始数据库错误，供页面展示迁移提示而不是在点击保存时才报 500。
 */
export async function getAdminAiConfig(options?: {
  env?: Record<string, string | undefined>;
  strictMigrationCheck?: boolean;
}): Promise<AdminAiConfigView> {
  if (options?.strictMigrationCheck) {
    const row = await activeRepository.readRow();
    primeAiRuntimeConfigCache(row);
    return buildAdminAiConfigView(row, options?.env ?? process.env);
  }
  const row = await loadCachedAiRuntimeConfigRow({ forceRefresh: true });
  return buildAdminAiConfigView(row, options?.env ?? process.env);
}

/**
 * PUT /api/v1/admin/ai-config：
 * - 支持局部更新（未传密钥字段保留原库内密文；传非空字符串加密更新；传 null 或 "" 清空数据库密钥回退 .env）；
 * - 写库前先校验 URL 防 SSRF 与密钥加密可用性；
 * - 写库成功后立即刷新本进程内存缓存并返回脱敏配置视图。
 */
export async function updateAdminAiConfig(
  patch: AdminUpdateAiConfigInput,
  actor: string,
  options?: { env?: Record<string, string | undefined>; now?: Date },
): Promise<AdminAiConfigView> {
  const env = options?.env ?? process.env;
  const now = options?.now ?? new Date();

  // 先在事务外完成高开销 scrypt 加密与 SSRF 校验，缩短数据库行锁持有时间
  const prevalidatedVisionUrl =
    patch.visionBaseUrl === undefined
      ? undefined
      : patch.visionBaseUrl === null || patch.visionBaseUrl.trim() === ""
        ? null
        : validateAndNormalizeAiBaseUrl(patch.visionBaseUrl);

  const prevalidatedTextUrl =
    patch.textBaseUrl === undefined
      ? undefined
      : patch.textBaseUrl === null || patch.textBaseUrl.trim() === ""
        ? null
        : validateAndNormalizeAiBaseUrl(patch.textBaseUrl);

  const preencryptedVisionCipher = resolvePatchedCipher(patch.visionApiKey, "__KEEP__", env);
  const preencryptedTextCipher = resolvePatchedCipher(patch.textApiKey, "__KEEP__", env);

  const prevalidatedVisionModel = resolvePatchedModel(patch.visionModel, "__KEEP__", "视觉模型名称");
  const prevalidatedProVisionModel = resolvePatchedModel(
    patch.proVisionModel,
    "__KEEP__",
    "Pro 视觉模型名称",
  );
  const prevalidatedTextModel = resolvePatchedModel(patch.textModel, "__KEEP__", "文本模型名称");
  const prevalidatedProTextModel = resolvePatchedModel(
    patch.proTextModel,
    "__KEEP__",
    "Pro 文本模型名称",
  );

  const savedRow = await activeRepository.upsertRow((existing) => ({
    id: AI_RUNTIME_CONFIG_ROW_ID,
    aiEnabled:
      patch.aiEnabled !== undefined
        ? patch.aiEnabled
        : (existing?.aiEnabled ?? parseEnvBoolean(env.AI_ENABLED, true)),
    visionBaseUrl:
      prevalidatedVisionUrl !== undefined
        ? prevalidatedVisionUrl
        : resolvePatchedUrl(undefined, existing?.visionBaseUrl ?? null),
    visionApiKeyCipher:
      preencryptedVisionCipher !== "__KEEP__"
        ? preencryptedVisionCipher
        : (existing?.visionApiKeyCipher ?? null),
    visionModel:
      prevalidatedVisionModel !== "__KEEP__"
        ? prevalidatedVisionModel
        : (existing?.visionModel ?? null),
    proVisionModel:
      prevalidatedProVisionModel !== "__KEEP__"
        ? prevalidatedProVisionModel
        : (existing?.proVisionModel ?? null),
    visionEnableThinking:
      patch.visionEnableThinking !== undefined
        ? patch.visionEnableThinking
        : (existing?.visionEnableThinking ??
          parseEnvBoolean(env.AI_VISION_ENABLE_THINKING, DEFAULT_VISION_ENABLE_THINKING)),
    textBaseUrl:
      prevalidatedTextUrl !== undefined
        ? prevalidatedTextUrl
        : resolvePatchedUrl(undefined, existing?.textBaseUrl ?? null),
    textApiKeyCipher:
      preencryptedTextCipher !== "__KEEP__"
        ? preencryptedTextCipher
        : (existing?.textApiKeyCipher ?? null),
    textModel:
      prevalidatedTextModel !== "__KEEP__" ? prevalidatedTextModel : (existing?.textModel ?? null),
    proTextModel:
      prevalidatedProTextModel !== "__KEEP__"
        ? prevalidatedProTextModel
        : (existing?.proTextModel ?? null),
    enableWebSearch:
      patch.enableWebSearch !== undefined
        ? patch.enableWebSearch
        : (existing?.enableWebSearch ??
          parseEnvBoolean(env.AI_ENABLE_WEB_SEARCH, DEFAULT_ENABLE_WEB_SEARCH)),
    freeDailyVisionLimit: resolvePatchedLimit(
      patch.freeDailyVisionLimit,
      existing?.freeDailyVisionLimit ?? null,
    ),
    freeDailyTextLimit: resolvePatchedLimit(
      patch.freeDailyTextLimit,
      existing?.freeDailyTextLimit ?? null,
    ),
    proDailyVisionLimit: resolvePatchedLimit(
      patch.proDailyVisionLimit,
      existing?.proDailyVisionLimit ?? null,
    ),
    proDailyTextLimit: resolvePatchedLimit(
      patch.proDailyTextLimit,
      existing?.proDailyTextLimit ?? null,
    ),
    perMinuteLimit: resolvePatchedLimit(patch.perMinuteLimit, existing?.perMinuteLimit ?? null),
    updatedBy: actor.slice(0, 255),
    updatedAt: now,
  }));

  primeAiRuntimeConfigCache(savedRow, now.getTime());
  return buildAdminAiConfigView(savedRow, env);
}

/* ==================== 5. 后台模型连通性探测（POST /api/v1/admin/ai-config/test） ==================== */

export const adminTestAiConfigSchema = z
  .object({
    target: z.enum(["vision", "text"]),
    tier: z.enum(["free", "pro"]).optional(),
    baseUrl: z.string().max(512).nullable().optional(),
    apiKey: z.string().max(512).nullable().optional(),
    model: z.string().max(128).nullable().optional(),
    fallbackFreeModel: z.string().max(128).nullable().optional(),
    clearCrossChannelDbKey: z.boolean().optional(),
  })
  .strict();

export type AdminTestAiConfigInput = z.input<typeof adminTestAiConfigSchema>;

export type AiConnectivityProbeSuccess = {
  ok: true;
  target: "vision" | "text";
  tier?: "free" | "pro";
  endpoint: string;
  model: string;
  latencyMs: number;
};

export type AiConnectivityProbeFailure = {
  ok: false;
  target: "vision" | "text";
  tier?: "free" | "pro";
  endpoint: string;
  model: string;
  latencyMs: number;
  upstreamStatus: number | null;
  code: AiConfigErrorCode;
  error: string;
};

export type AiConnectivityProbeResult =
  | AiConnectivityProbeSuccess
  | AiConnectivityProbeFailure;

function describeUpstreamProbeFailure(
  status: number,
  rawUpstreamBody: string,
  knownSecrets: (string | undefined)[],
): string {
  let detail = "";
  if (rawUpstreamBody) {
    try {
      const parsed = JSON.parse(rawUpstreamBody) as {
        error?: { message?: unknown } | string;
        message?: unknown;
      };
      const candidate =
        typeof parsed?.error === "string"
          ? parsed.error
          : typeof parsed?.error?.message === "string"
            ? parsed.error.message
            : typeof parsed?.message === "string"
              ? parsed.message
              : "";
      if (candidate.trim()) {
        detail = redactSecretsFromText(candidate.trim(), knownSecrets).slice(0, 140);
      }
    } catch {
      // 非 JSON 错误体不直接透传原始 HTML，避免噪音与反射风险
    }
  }

  const suffix = detail ? `：${detail}` : "";
  if (status === 401) {
    return `API 密钥无效或已过期（HTTP 401）${suffix}`;
  }
  if (status === 403) {
    return `API 密钥无权访问该模型或账户受限（HTTP 403）${suffix}`;
  }
  if (status === 404) {
    return `接口路径或模型名称不存在，请核对 Base URL 与模型名（HTTP 404）${suffix}`;
  }
  if (status === 429) {
    return `上游模型账户触发限流或余额不足（HTTP 429）${suffix}`;
  }
  if (status === 400 || status === 422) {
    return `上游模型拒绝了探测请求，请检查模型名称是否正确（HTTP ${status}）${suffix}`;
  }
  return `上游模型网关响应异常（HTTP ${status}）${suffix}`;
}

/**
 * 向目标视觉或文本模型的 `chat/completions` 发送极轻量连通性探测：
 * - 未传 `apiKey` 时自动复用当前生效的库内/环境变量密钥；
 * - 强制执行 HTTPS + SSRF URL 校验，并设置 `redirect: "error"` 防止 302 跨内网重定向绕过。
 */
export async function probeAiModelConnectivity(
  input: AdminTestAiConfigInput,
  options?: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  },
): Promise<{ status: number; body: AiConnectivityProbeResult }> {
  const env = options?.env ?? process.env;
  const fetchFn = options?.fetchImpl ?? fetch;
  const tier = input.tier ?? "free";
  const storedRow = await loadCachedAiRuntimeConfigRow({ forceRefresh: true });
  const envFallback = mergeAiRuntimeConfig(null, env);

  const normalizedFallbackFree =
    input.fallbackFreeModel === undefined
      ? undefined
      : input.fallbackFreeModel === null || input.fallbackFreeModel.trim() === ""
        ? null
        : validateModelIdentifier(input.fallbackFreeModel, "免费版文本模型名称");

  const simulatedRow: AiRuntimeConfigRow | null = storedRow
    ? {
        ...storedRow,
        ...(input.target === "vision" &&
        (input.baseUrl === null || input.baseUrl === "")
          ? { visionBaseUrl: null }
          : {}),
        ...(input.target === "text" &&
        (input.baseUrl === null || input.baseUrl === "")
          ? { textBaseUrl: null }
          : {}),
        ...(input.target === "vision" &&
        (input.apiKey === null || input.apiKey === "")
          ? { visionApiKeyCipher: null }
          : {}),
        ...(input.target === "text" &&
        (input.apiKey === null || input.apiKey === "")
          ? { textApiKeyCipher: null }
          : {}),
        ...(input.target === "vision" && input.clearCrossChannelDbKey
          ? { textApiKeyCipher: null }
          : {}),
        ...(input.target === "text" && input.clearCrossChannelDbKey
          ? { visionApiKeyCipher: null }
          : {}),
        ...(input.target === "vision" &&
        tier === "free" &&
        (input.model === null || input.model === "")
          ? { visionModel: null }
          : {}),
        ...(input.target === "vision" &&
        tier === "pro" &&
        (input.model === null || input.model === "")
          ? { proVisionModel: null }
          : {}),
        ...(input.target === "text" &&
        tier === "free" &&
        (input.model === null || input.model === "")
          ? { textModel: null }
          : {}),
        ...(input.target === "text" &&
        tier === "pro" &&
        (input.model === null || input.model === "")
          ? { proTextModel: null }
          : {}),
        ...(input.target === "text" && normalizedFallbackFree !== undefined
          ? { textModel: normalizedFallbackFree }
          : {}),
      }
    : null;

  const effective =
    simulatedRow === null &&
    input.target === "text" &&
    typeof normalizedFallbackFree === "string"
      ? {
          ...envFallback,
          textModel: normalizedFallbackFree,
          proTextModel:
            nonEmptyText(env.AI_PRO_TEXT_MODEL) ?? normalizedFallbackFree,
        }
      : mergeAiRuntimeConfig(simulatedRow, env);

  const rawBaseUrl =
    typeof input.baseUrl === "string" && input.baseUrl.trim().length > 0
      ? input.baseUrl
      : input.target === "vision"
        ? effective.visionBaseUrl
        : effective.textBaseUrl;

  const urls = buildValidatedChatCompletionsUrl(rawBaseUrl);

  let resolvedApiKey: string;
  if (typeof input.apiKey === "string" && input.apiKey.trim().length > 0) {
    resolvedApiKey = validatePlainApiKeyInput(input.apiKey);
  } else {
    resolvedApiKey =
      input.target === "vision"
        ? effective.visionApiKey || effective.textApiKey
        : effective.textApiKey || effective.visionApiKey;
  }

  if (!resolvedApiKey) {
    throw new AiConfigError(
      input.target === "vision"
        ? "视觉通道尚未配置 API 密钥，请先填写密钥后再测试连通性"
        : "文本通道尚未配置 API 密钥，请先填写密钥后再测试连通性",
      "AI_KEY_MISSING",
      400,
    );
  }

  const resolvedModel =
    typeof input.model === "string" && input.model.trim().length > 0
      ? validateModelIdentifier(input.model, "探测模型名称")
      : input.target === "vision"
        ? tier === "pro"
          ? effective.proVisionModel
          : effective.visionModel
        : tier === "pro"
          ? effective.proTextModel
          : effective.textModel;

  const requestPayload: Record<string, unknown> = {
    model: resolvedModel,
    max_tokens: 16,
    temperature: 0,
    messages: [{ role: "user", content: "Reply with OK." }],
  };

  if (input.target === "vision" || urls.hostname.endsWith("aliyuncs.com")) {
    requestPayload.enable_thinking = false;
  } else if (urls.hostname === "api.deepseek.com") {
    requestPayload.thinking = { type: "disabled" };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), probeTimeoutMs);
  const startedAt = Date.now();

  try {
    const response = await fetchFn(urls.chatUrl, {
      method: "POST",
      redirect: "error",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${resolvedApiKey}`,
      },
      body: JSON.stringify(requestPayload),
    });

    const latencyMs = Math.max(0, Date.now() - startedAt);
    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      return {
        status: 502,
        body: {
          ok: false,
          target: input.target,
          ...(input.tier ? { tier } : {}),
          endpoint: urls.chatUrl,
          model: resolvedModel,
          latencyMs,
          upstreamStatus: response.status,
          code: "AI_PROBE_FAILED",
          error: describeUpstreamProbeFailure(response.status, errText, [resolvedApiKey]),
        },
      };
    }

    const data = (await response.json().catch(() => null)) as { choices?: unknown } | null;
    if (!data || !Array.isArray(data.choices) || data.choices.length === 0) {
      return {
        status: 502,
        body: {
          ok: false,
          target: input.target,
          ...(input.tier ? { tier } : {}),
          endpoint: urls.chatUrl,
          model: resolvedModel,
          latencyMs,
          upstreamStatus: response.status,
          code: "AI_PROBE_FAILED",
          error: "上游接口返回了非标准的 OpenAI Chat Completions 响应（缺少 choices 字段）",
        },
      };
    }

    return {
      status: 200,
      body: {
        ok: true,
        target: input.target,
        ...(input.tier ? { tier } : {}),
        endpoint: urls.chatUrl,
        model: resolvedModel,
        latencyMs,
      },
    };
  } catch (error) {
    const latencyMs = Math.max(0, Date.now() - startedAt);
    const isAbort =
      error instanceof Error && (error.name === "AbortError" || /abort/i.test(error.message));
    const isRedirect =
      error instanceof Error && /redirect/i.test(error.message);
    const reason = isAbort
      ? "连接上游模型接口超时（15 秒），请检查 Base URL 是否可达"
      : isRedirect
        ? "上游接口返回了不安全的 HTTP 重定向，已被安全策略拦截"
        : "无法连接上游模型接口，请检查网络与 Base URL 配置";

    return {
      status: 502,
      body: {
        ok: false,
        target: input.target,
        ...(input.tier ? { tier } : {}),
        endpoint: urls.chatUrl,
        model: resolvedModel,
        latencyMs,
        upstreamStatus: null,
        code: "AI_PROBE_FAILED",
        error: reason,
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

export function aiConfigErrorToResponse(error: unknown): Response {
  if (error instanceof AiConfigError) {
    return Response.json(
      { ok: false, code: error.code, error: error.message },
      { status: error.httpStatus },
    );
  }
  if (isAiConfigSchemaNotMigratedError(error)) {
    return Response.json(
      {
        ok: false,
        code: "SCHEMA_NOT_MIGRATED",
        error:
          "当前数据库尚未完成最新 Schema 迁移（请先执行 npm run db:migrate 应用 0023_ai_runtime_config.sql）",
      },
      { status: 503 },
    );
  }
  console.error("[BodyTrace] 后台 AI 配置管理服务异常");
  return Response.json(
    { ok: false, code: "AI_CONFIG_INVALID_INPUT", error: "AI 配置操作失败，请稍后重试" },
    { status: 500 },
  );
}
