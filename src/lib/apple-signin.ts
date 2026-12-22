/** iOS 原生 Apple 登录。只信任固定 Apple 域名，私钥、令牌和上游错误正文均不写日志。 */
import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  randomBytes, scryptSync, sign, timingSafeEqual, verify, type KeyObject,
} from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";

const issuer = "https://appleid.apple.com";
const nonceInput = z.string().min(16).max(256).regex(/^[!-~]+$/);
export const appleNativeInput = z.object({
  identityToken: z.string().min(1).max(8192),
  authorizationCode: z.string().max(4096).optional(),
  rawNonce: nonceInput,
  givenName: z.string().max(120).nullish(),
  familyName: z.string().max(120).nullish(),
}).strict();

type Environment = Record<string, string | undefined>;
type SigningKey = { keyId: string; teamId: string; pem: string };
type AppleConfig = { clientId: string; signingKey: SigningKey | null };

export class AppleSignInError extends Error {
  readonly code: string;
  readonly status: 400 | 401 | 503;

  constructor(status: 400 | 401 | 503, code: string, message: string) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function unavailable() {
  return new AppleSignInError(503, "APPLE_SIGNIN_UNAVAILABLE", "Apple 登录暂不可用，请稍后重新授权。");
}

function invalidIdentity() {
  return new AppleSignInError(401, "INVALID_APPLE_ID_TOKEN", "Apple 身份令牌无效或已过期。");
}

function invalidCode() {
  return new AppleSignInError(401, "INVALID_APPLE_AUTH_CODE", "Apple 授权码无效，请重新授权。");
}

export function getAppleSignInConfig(env: Environment = process.env): AppleConfig {
  const clientId = env.APPLE_BUNDLE_ID?.trim() || env.APNS_BUNDLE_ID?.trim() || "com.aigcwe.bodytrace";
  const keyId = env.APPLE_SIGNIN_KEY_ID?.trim();
  const teamId = env.APPLE_SIGNIN_TEAM_ID?.trim() || env.APNS_TEAM_ID?.trim();
  const path = env.APPLE_SIGNIN_PRIVATE_KEY_PATH?.trim();
  let pem = env.APPLE_SIGNIN_PRIVATE_KEY?.trim();
  if (keyId && teamId && !pem && path) {
    // 显式指定的私钥不可读时不能悄悄降级为免换码登录。
    try {
      // 登录签名文件只在运行时读取，不收进构建产物。
      pem = readFileSync(/* turbopackIgnore: true */ path, "utf8").trim();
    } catch {
      throw unavailable();
    }
    if (!pem) throw unavailable();
  }
  const signingKey = keyId && teamId && pem ? { keyId, teamId, pem: pem.replace(/\\n/g, "\n") } : null;
  // 在验签及消费身份令牌之前拒绝生产环境缺少换码配置的请求。
  if (!signingKey && env.NODE_ENV !== "development" && env.NODE_ENV !== "test") throw unavailable();
  return { clientId, signingKey };
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function buildInitialAppleUserName(
  { givenName, familyName }: { givenName?: string | null; familyName?: string | null },
): string {
  const clean = (name?: string | null) =>
    name?.replace(/\s+/gu, " ").replace(/[\p{Cc}\p{Cf}]/gu, "").trim() ?? "";
  const given = clean(givenName);
  const family = clean(familyName);
  const han = /^\p{Script=Han}+$/u;
  const name = given && family
    ? (han.test(given) && han.test(family) ? family + given : `${given} ${family}`)
    : given || family || "Apple 用户";
  return Array.from(name).slice(0, 32).join("");
}

const jwksSchema = z.object({ keys: z.array(z.object({
  kty: z.string(), kid: z.string().min(1), alg: z.string().optional(), use: z.string().optional(),
  n: z.string().optional(), e: z.string().optional(),
})) });
const headerSchema = z.object({
  alg: z.literal("RS256"), kid: z.string().regex(/\S/), crit: z.never().optional(),
});
const claimsSchema = z.object({
  iss: z.literal(issuer), aud: z.string(), sub: z.string().min(1).refine(s => s === s.trim()),
  exp: z.number().int(), iat: z.number().int(), nonce: z.unknown().optional(),
  email: z.string().trim().nullish(), email_verified: z.unknown().optional(), c_hash: z.string().optional(),
});

function parseJwtPart(segment: string): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(segment, "base64url")));
  } catch {
    throw invalidIdentity();
  }
}

function signClientSecret(clientId: string, signingKey: SigningKey, now: number): string {
  const { keyId, teamId, pem } = signingKey;
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") throw unavailable();
  const encode = (part: object) => Buffer.from(JSON.stringify(part)).toString("base64url");
  const header = encode({ alg: "ES256", kid: keyId });
  const payload = encode({ iss: teamId, sub: clientId, aud: issuer, iat: now, exp: now + 300 });
  const input = `${header}.${payload}`;
  const signature = sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" });
  return `${input}.${signature.toString("base64url")}`;
}

/** 每个实例独立缓存，时钟单位为毫秒。并发刷新共享同一请求，未知 kid 最多每分钟额外刷新一次。 */
export function createAppleSignInClient({
  fetcher = fetch, clock = Date.now, config = getAppleSignInConfig,
}: { fetcher?: typeof fetch; clock?: () => number; config?: () => AppleConfig } = {}) {
  let keys = new Map<string, KeyObject>();
  let expiresAt = 0;
  let nextRefresh = 0;
  let pending: Promise<void> | undefined;

  async function refresh() {
    try {
      const res = await fetcher(`${issuer}/auth/keys`, {
        cache: "no-store", redirect: "error", signal: AbortSignal.timeout(6_000),
      });
      if (!res.ok) throw unavailable();
      const jwks = jwksSchema.parse(await res.json());
      const next = new Map<string, KeyObject>();
      for (const { kty, kid, use, alg, n, e } of jwks.keys) {
        if (kty !== "RSA" || (use && use !== "sig") || (alg && alg !== "RS256") || !n || !e) continue;
        next.set(kid, createPublicKey({ format: "jwk", key: { kty, n, e } }));
      }
      if (!next.size) throw unavailable();
      keys = next;
      expiresAt = clock() + 3_600_000;
    } catch {
      throw unavailable();
    }
  }

  async function signingKeyFor(kid: string) {
    const now = clock();
    if (now >= expiresAt || !keys.has(kid)) {
      if (!pending && (now >= expiresAt || now >= nextRefresh)) {
        if (now < expiresAt) nextRefresh = now + 60_000;
        pending = refresh().finally(() => { pending = undefined; });
      }
      await pending;
    }
    const key = keys.get(kid);
    if (!key) throw invalidIdentity();
    return key;
  }

  async function verifySignedClaims(token: string, clientId: string) {
    const parts = token.split(".");
    // 拒绝非规范 base64url，避免同一签名以不同尾位编码绕过整串令牌的重放摘要。
    if (token.length > 8192 || parts.length !== 3 || parts.some(part =>
      !part || Buffer.from(part, "base64url").toString("base64url") !== part
    )) throw invalidIdentity();
    const [header, payload, signature] = parts;
    const parsed = headerSchema.safeParse(parseJwtPart(header));
    if (!parsed.success) throw invalidIdentity();
    const key = await signingKeyFor(parsed.data.kid);
    if (!verify("RSA-SHA256", Buffer.from(`${header}.${payload}`), key, Buffer.from(signature, "base64url"))) {
      throw invalidIdentity();
    }
    const result = claimsSchema.safeParse(parseJwtPart(payload));
    if (!result.success) throw invalidIdentity();
    const { aud, exp, iat } = result.data;
    const now = Math.floor(clock() / 1000);
    if (aud !== clientId || exp <= now - 60 || exp <= iat || iat > now + 60 || now - iat > 3600
      || !Number.isFinite(new Date((exp + 120) * 1000).getTime())) throw invalidIdentity();
    return result.data;
  }

  async function verifyIdentityToken(token: string, rawNonce: string) {
    const { sub, exp, nonce, email, email_verified, c_hash } = await verifySignedClaims(token, config().clientId);
    if (!nonceInput.safeParse(rawNonce).success || typeof nonce !== "string" || !/^[a-f0-9]{64}$/.test(nonce)
      || !timingSafeEqual(Buffer.from(nonce), Buffer.from(sha256Hex(rawNonce)))) {
      throw new AppleSignInError(401, "INVALID_APPLE_NONCE", "Apple 登录随机数缺失或不匹配。");
    }
    return { sub, exp, email, emailVerified: email_verified === true || email_verified === "true", codeHash: c_hash };
  }

  async function post(path: "token" | "revoke", fields: Record<string, string>, { clientId, signingKey }: AppleConfig) {
    if (!signingKey) throw unavailable();
    const secret = signClientSecret(clientId, signingKey, Math.floor(clock() / 1000));
    return fetcher(`${issuer}/auth/${path}`, {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5_000),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, client_secret: secret, ...fields }),
    });
  }

  async function exchangeAuthorizationCode(code: string | undefined, claims: { sub: string; codeHash?: string }) {
    const settings = config();
    if (!settings.signingKey) return null;
    if (!code?.trim()) throw new AppleSignInError(400, "INVALID_APPLE_INPUT", "请提供 Apple 授权码。");
    if (claims.codeHash !== undefined
      && createHash("sha256").update(code).digest().subarray(0, 16).toString("base64url") !== claims.codeHash) {
      throw invalidCode();
    }
    try {
      const res = await post("token", { code, grant_type: "authorization_code" }, settings);
      if (res.status === 400 || res.status === 401) {
        // Apple 也用 400 报告 client_secret 或服务端请求格式错误。只识别授权码错误。
        const grantError = z.object({ error: z.literal("invalid_grant") }).safeParse(await res.json());
        if (grantError.success) throw invalidCode();
        throw unavailable();
      }
      if (!res.ok) throw unavailable();
      const tokens = z.object({
        refresh_token: z.string().trim().min(1), id_token: z.string().optional(),
      }).parse(await res.json());
      // 防止把另一 Apple 账号的授权码与客户端身份令牌拼在一起。
      if (tokens.id_token !== undefined
        && (await verifySignedClaims(tokens.id_token, settings.clientId)).sub !== claims.sub) throw invalidCode();
      return tokens.refresh_token;
    } catch (error) {
      if (error instanceof AppleSignInError) throw error;
      throw unavailable();
    }
  }

  async function revokeAppleRefreshToken(token: string): Promise<boolean> {
    try {
      return (await post("revoke", { token, token_type_hint: "refresh_token" }, config())).ok;
    } catch {
      return false;
    }
  }

  return {
    isConfigured: () => config().signingKey !== null,
    verifyIdentityToken, exchangeAuthorizationCode, revokeAppleRefreshToken,
  };
}

export const appleSignIn = createAppleSignInClient();
export const { revokeAppleRefreshToken } = appleSignIn;

// 沿用 AI 配置的 scrypt 派生方式和 v1 格式，使用独立盐及 AAD，防止在两种密文间替换。
const tokenContext = "bodytrace:apple-refresh-token:aes-256-gcm:v1";
let cachedKey: { digest: string; key: Buffer } | undefined;
function encryptionKey(env: Environment) {
  const secret = env.AI_CONFIG_ENCRYPTION_KEY?.trim() || env.BETTER_AUTH_SECRET?.trim();
  if (!secret) throw unavailable();
  const digest = sha256Hex(secret);
  if (cachedKey?.digest !== digest) cachedKey = { digest, key: scryptSync(secret, tokenContext, 32) };
  return cachedKey.key;
}

export function encryptAppleRefreshToken(token: string, env: Environment = process.env): string {
  if (!token.trim()) throw unavailable();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(env), iv);
  cipher.setAAD(Buffer.from(tokenContext));
  const encrypted = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return `v1:${iv.toString("hex")}:${cipher.getAuthTag().toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptAppleRefreshToken(value: string, env: Environment = process.env): string {
  const parts = /^v1:([a-f0-9]{24}):([a-f0-9]{32}):([a-f0-9]+)$/.exec(value);
  if (!parts || parts[3].length % 2) throw new Error("Apple 刷新令牌密文格式错误");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(env), Buffer.from(parts[1], "hex"));
  decipher.setAAD(Buffer.from(tokenContext));
  decipher.setAuthTag(Buffer.from(parts[2], "hex"));
  return Buffer.concat([decipher.update(Buffer.from(parts[3], "hex")), decipher.final()]).toString("utf8");
}
