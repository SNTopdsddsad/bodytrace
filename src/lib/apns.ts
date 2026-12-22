/**
 * 零第三方依赖的 Apple APNs HTTP/2 原生推送客户端。
 *
 * 设计要点：
 * 1. 基于 Node 24 内置 `node:http2` 与 `node:crypto` 生成 ES256（IEEE-P1363）认证 JWT，
 *    自动缓存 50 分钟（Apple 上限 60 分钟）；
 * 2. 支持按设备上报的 `sandbox` / `production` 自动路由至对应 Apple 网关，
 *    解决 Xcode Debug 真机与 TestFlight/App Store 混连时报 BadDeviceToken 的经典坑；
 * 3. 当环境变量未配置 `.p8` 密钥时，自动优雅返回 `skipped_unconfigured`，
 *    保障本地开发、单测与 CI 零阻塞；配置后无需改代码即刻生效；
 * 4. 识别 410 Unregistered / 400 BadDeviceToken，回传 `invalidToken: true` 供调用方清理脏 Token。
 */
import { readFileSync } from "node:fs";
import { createHash, sign as cryptoSign } from "node:crypto";
import http2 from "node:http2";

export type ApnsEnvironment = "sandbox" | "production";
export type ApnsPushType = "alert" | "background";

export type ApnsConfig = {
  keyId: string;
  teamId: string;
  bundleId: string;
  privateKeyPem: string;
};

export type ApnsMessage = {
  token: string;
  environment: ApnsEnvironment;
  pushType: ApnsPushType;
  priority: 5 | 10;
  collapseId?: string;
  expirationEpochSec?: number;
  payload: Record<string, unknown>;
};

export type ApnsSendResult =
  | { ok: true; status: 200; apnsId: string | null }
  | {
      ok: false;
      skipped?: boolean;
      status: number;
      reason: string;
      invalidToken: boolean;
    };

export type ApnsTransport = (
  host: string,
  path: string,
  headers: Record<string, string>,
  body: string,
  timeoutMs: number,
) => Promise<{ status: number; apnsId: string | null; body: string }>;

const APNS_HOST: Record<ApnsEnvironment, string> = {
  production: "https://api.push.apple.com",
  sandbox: "https://api.sandbox.push.apple.com",
};

const JWT_CACHE_TTL_SEC = 50 * 60;
const REQUEST_TIMEOUT_MS = 6_000;

let cachedJwt: { cacheKey: string; token: string; issuedAtSec: number } | null = null;
let cachedKeyFile: { path: string; pem: string } | null = null;

function readEnv(name: string): string {
  return process.env[name]?.trim() ?? "";
}

function loadPrivateKeyPem(): string {
  const inline = readEnv("APNS_PRIVATE_KEY");
  if (inline) {
    return inline.replace(/\\n/g, "\n");
  }
  const keyPath = readEnv("APNS_PRIVATE_KEY_PATH");
  if (!keyPath) return "";
  if (cachedKeyFile?.path === keyPath) return cachedKeyFile.pem;
  try {
    // 签名文件由部署环境单独挂载，构建时不沿动态路径收集项目文件。
    const pem = readFileSync(/* turbopackIgnore: true */ keyPath, "utf8").trim();
    cachedKeyFile = { path: keyPath, pem };
    return pem;
  } catch {
    console.error("[BodyTrace] 无法读取运行时 APNs 签名文件");
    return "";
  }
}

/** 读取当前进程的 APNs 配置；四项任一缺失时返回 null（进入安全降级模式）。 */
export function getApnsConfig(): ApnsConfig | null {
  const keyId = readEnv("APNS_KEY_ID");
  const teamId = readEnv("APNS_TEAM_ID");
  const bundleId = readEnv("APNS_BUNDLE_ID");
  if (!keyId || !teamId || !bundleId) return null;
  const privateKeyPem = loadPrivateKeyPem();
  if (!privateKeyPem) return null;
  return { keyId, teamId, bundleId, privateKeyPem };
}

export function isApnsConfigured(): boolean {
  return getApnsConfig() !== null;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

/** 生成符合 Apple APNs 规范的 ES256（IEEE-P1363 签名编码）Bearer JWT。 */
export function buildApnsJwt(
  config: ApnsConfig,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  // 将私钥指纹纳入缓存键，防止密钥轮换或测试切换密钥时误命中旧缓存；同时防护时钟回拨。
  const keyDigest = createHash("sha256").update(config.privateKeyPem).digest("hex").slice(0, 16);
  const cacheKey = `${config.teamId}:${config.keyId}:${keyDigest}`;
  if (
    cachedJwt &&
    cachedJwt.cacheKey === cacheKey &&
    nowSec >= cachedJwt.issuedAtSec &&
    nowSec - cachedJwt.issuedAtSec < JWT_CACHE_TTL_SEC
  ) {
    return cachedJwt.token;
  }

  const header = base64UrlEncode(JSON.stringify({ alg: "ES256", kid: config.keyId }));
  const claims = base64UrlEncode(JSON.stringify({ iss: config.teamId, iat: nowSec }));
  const signingInput = `${header}.${claims}`;
  const signature = cryptoSign("sha256", Buffer.from(signingInput), {
    key: config.privateKeyPem,
    dsaEncoding: "ieee-p1363",
  });
  const token = `${signingInput}.${base64UrlEncode(signature)}`;
  cachedJwt = { cacheKey, token, issuedAtSec: nowSec };
  return token;
}

/** 清空内部 JWT / 密钥文件缓存（仅供单元测试隔离使用）。 */
export function resetApnsCacheForTest(): void {
  cachedJwt = null;
  cachedKeyFile = null;
}

/** 默认基于 Node.js `node:http2` 的短连接请求执行器（带超时与优雅关闭，避免连接泄露）。 */
const defaultHttp2Transport: ApnsTransport = (host, path, headers, body, timeoutMs) =>
  new Promise((resolve, reject) => {
    const client = http2.connect(host);
    let settled = false;

    const finish = (err: unknown, result?: { status: number; apnsId: string | null; body: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        client.close();
      } catch {
        // 忽略关闭瞬态异常
      }
      if (err) reject(err);
      else resolve(result!);
    };

    const timer = setTimeout(() => {
      try {
        client.destroy();
      } catch {
        // ignore
      }
      finish(new Error("APNs 请求超时"));
    }, timeoutMs);

    client.on("error", (err) => finish(err));

    const req = client.request({
      ":method": "POST",
      ":path": path,
      ...headers,
      "content-type": "application/json",
    });

    let status = 0;
    let apnsId: string | null = null;
    const chunks: Buffer[] = [];

    req.on("response", (responseHeaders) => {
      status = Number(responseHeaders[":status"] ?? 0);
      const rawId = responseHeaders["apns-id"];
      apnsId = typeof rawId === "string" ? rawId : null;
    });
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      finish(null, {
        status,
        apnsId,
        body: Buffer.concat(chunks).toString("utf8"),
      });
    });
    req.on("error", (err) => finish(err));

    req.end(body);
  });

const INVALID_TOKEN_REASONS = new Set([
  "BadDeviceToken",
  "Unregistered",
  "DeviceTokenNotForTopic",
]);

/** 发送单条 APNs 推送；配置缺失时安全降级，不抛未捕获异常。 */
export async function sendApnsNotification(
  message: ApnsMessage,
  options?: {
    config?: ApnsConfig | null;
    transport?: ApnsTransport;
    nowSec?: number;
  },
): Promise<ApnsSendResult> {
  const config = options?.config !== undefined ? options.config : getApnsConfig();
  if (!config) {
    return {
      ok: false,
      skipped: true,
      status: 0,
      reason: "APNS_UNCONFIGURED",
      invalidToken: false,
    };
  }

  let jwt: string;
  try {
    jwt = buildApnsJwt(config, options?.nowSec);
  } catch (error) {
    console.error("[BodyTrace] 生成 APNs JWT 失败，请检查 APNS_PRIVATE_KEY 格式", error);
    return {
      ok: false,
      status: 0,
      reason: "APNS_JWT_SIGN_FAILED",
      invalidToken: false,
    };
  }

  const host = APNS_HOST[message.environment] ?? APNS_HOST.production;
  const path = `/3/device/${encodeURIComponent(message.token)}`;
  const headers: Record<string, string> = {
    authorization: `bearer ${jwt}`,
    "apns-topic": config.bundleId,
    "apns-push-type": message.pushType,
    "apns-priority": String(message.priority),
  };
  if (message.collapseId) {
    headers["apns-collapse-id"] = message.collapseId;
  }
  if (typeof message.expirationEpochSec === "number") {
    headers["apns-expiration"] = String(Math.max(0, Math.trunc(message.expirationEpochSec)));
  }

  const transport = options?.transport ?? defaultHttp2Transport;
  try {
    const res = await transport(host, path, headers, JSON.stringify(message.payload), REQUEST_TIMEOUT_MS);
    if (res.status === 200) {
      return { ok: true, status: 200, apnsId: res.apnsId };
    }
    let reason = `HTTP_${res.status}`;
    if (res.body) {
      try {
        const parsed = JSON.parse(res.body) as { reason?: string };
        if (typeof parsed.reason === "string" && parsed.reason) {
          reason = parsed.reason;
        }
      } catch {
        // 忽略非 JSON 响应体
      }
    }
    const invalidToken = res.status === 410 || INVALID_TOKEN_REASONS.has(reason);
    return { ok: false, status: res.status, reason, invalidToken };
  } catch (error) {
    console.error("[BodyTrace] APNs 推送发送异常", error);
    return {
      ok: false,
      status: 0,
      reason: error instanceof Error ? error.message : "APNS_NETWORK_ERROR",
      invalidToken: false,
    };
  }
}
