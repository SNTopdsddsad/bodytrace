/** 原生 Apple 凭据入口。仅以签名中的 sub 识别账号，邮箱永远不作为关联依据。 */
import { randomUUID } from "node:crypto";
import type { AuthContext } from "@better-auth/core";
import { runWithTransaction } from "@better-auth/core/context";
import type { BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthEndpoint, formCsrfMiddleware } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { parseUserOutput } from "better-auth/db";
import { and, eq, like, lte } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { account, session, user, verification } from "@/db/schema";
import {
  appleNativeInput, appleSignIn, AppleSignInError, buildInitialAppleUserName,
  encryptAppleRefreshToken, sha256Hex,
} from "@/lib/apple-signin";
import { archiveExpiredAccountByAppleSub, archiveExpiredAccountByEmail, type LoginRequest } from "@/services/account";

type Claims = Awaited<ReturnType<typeof appleSignIn.verifyIdentityToken>>;

function isDuplicateKey(error: unknown): boolean {
  // mysql2 的错误可能被 DrizzleQueryError 包装，不能将含 SQL 参数的原始错误回传给客户端。
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "ER_DUP_ENTRY") return true;
  return "cause" in error && isDuplicateKey(error.cause);
}

async function consumeIdentityToken(token: string, exp: number, now: Date) {
  const identifier = `apple-id-token:${sha256Hex(token)}`;
  await db.delete(verification).where(and(
    like(verification.identifier, "apple-id-token:%"), lte(verification.expiresAt, now),
  ));
  const replay = () => new APIError("UNAUTHORIZED", {
    code: "APPLE_TOKEN_REPLAYED", message: "Apple 身份令牌已使用，请重新授权。",
  });
  const [previous] = await db.select({ id: verification.id }).from(verification)
    .where(eq(verification.identifier, identifier));
  if (previous) throw replay();
  try {
    // identifier 只有普通索引。使用相同的固定主键，跨进程同时提交也只能成功一次。
    await db.insert(verification).values({
      id: identifier, identifier, value: "", expiresAt: new Date((exp + 120) * 1000),
    });
  } catch (error) {
    if (!isDuplicateKey(error)) throw error;
    throw replay();
  }
}

async function resolveAppleUser(
  context: AuthContext, claims: Claims, name: string, refreshToken: string | null, login: LoginRequest,
) {
  await archiveExpiredAccountByAppleSub(claims.sub, login.startedAt);
  if (claims.email) await archiveExpiredAccountByEmail(claims.email, login.startedAt);

  const identity = { providerId: "apple", accountId: claims.sub };
  const { internalAdapter } = context;
  const reuse = async () => {
    const linked = await internalAdapter.findAccountByKey(identity);
    if (!linked) return null;
    if (linked.providerId !== identity.providerId || linked.accountId !== identity.accountId) {
      throw new APIError("UNAUTHORIZED", { code: "INVALID_APPLE_ID_TOKEN", message: "Apple 账号不匹配。" });
    }
    if (refreshToken) {
      // 复用账号时延迟到会话事务内更新，避免在途登录覆盖注销时待吊销的令牌。
      login.apple = { bindingId: linked.id, sub: claims.sub, refreshToken };
    }
    return linked.userId;
  };
  const existing = await reuse();
  if (existing) return existing;

  let email: string | undefined;
  if (claims.emailVerified && claims.email && z.email().max(255).safeParse(claims.email).success) {
    const candidate = claims.email.toLowerCase();
    const [occupied] = await db.select({ id: user.id }).from(user).where(eq(user.email, candidate));
    if (!occupied) email = candidate;
  }

  // 建号事务与登录会话事务分开。固定 account 主键
  // 防止同一 sub 的不同令牌并发建号。回滚后不会执行 user.create.after 预置食物。
  const adapter = drizzleAdapter(db, {
    provider: "mysql",
    transaction: true,
    schema: { user, session, account, verification },
  })(context.options);
  for (;;) {
    try {
      const created = await runWithTransaction(adapter, () => internalAdapter.createOAuthUser({
        name, email: email ?? `${randomUUID()}@apple.bodytrace.invalid`, emailVerified: !!email,
      }, { ...identity, id: `apple:${sha256Hex(claims.sub)}`, refreshToken }));
      return created.user.id;
    } catch (error) {
      if (!isDuplicateKey(error)) throw error;
      const concurrent = await reuse();
      if (concurrent) return concurrent;
      if (!email) throw error;
      // 邮箱已被抢先占用，只允许用随机占位地址重试一次，绝不按邮箱登录对方账号。
      email = undefined;
    }
  }
}

export function appleNativeAuth(loginRequests: WeakMap<object, LoginRequest>) {
  return {
    id: "apple-native",
    endpoints: {
      signInAppleNative: createAuthEndpoint("/apple/native", {
        method: "POST",
        body: appleNativeInput,
        metadata: { noStore: true },
        use: [formCsrfMiddleware],
        onValidationError({ issues }) {
          if (issues.some(issue => issue.path?.[0] === "rawNonce")) {
            throw new APIError("UNAUTHORIZED", { code: "INVALID_APPLE_NONCE", message: "Apple 登录随机数缺失或无效。" });
          }
          throw new APIError("BAD_REQUEST", { code: "INVALID_APPLE_INPUT", message: "Apple 登录参数无效。" });
        },
      }, async ctx => {
        const { identityToken, rawNonce, authorizationCode } = ctx.body;
        const login = loginRequests.get(ctx.request ?? ctx.context);
        if (!login) throw new APIError("UNAUTHORIZED", { code: "UNAUTHORIZED", message: "请重新授权。" });
        try {
          if (appleSignIn.isConfigured() && !authorizationCode?.trim()) {
            throw new APIError("BAD_REQUEST", { code: "INVALID_APPLE_INPUT", message: "请提供 Apple 授权码。" });
          }
          const claims = await appleSignIn.verifyIdentityToken(identityToken, rawNonce);
          await consumeIdentityToken(identityToken, claims.exp, login.startedAt);
          const token = await appleSignIn.exchangeAuthorizationCode(authorizationCode, claims);
          const userId = await resolveAppleUser(
            ctx.context, claims, buildInitialAppleUserName(ctx.body), token ? encryptAppleRefreshToken(token) : null, login,
          );

          // 先准备响应所需的用户资料，避免会话提交后因读取失败而报告登录失败。
          // 是否允许恢复仍由会话事务在用户行锁内判断。
          const freshUser = await ctx.context.internalAdapter.findUserById(userId);
          if (!freshUser) throw new APIError("UNAUTHORIZED", { code: "UNAUTHORIZED", message: "请重新授权。" });
          const user = parseUserOutput(ctx.context.options, freshUser);
          const session = await ctx.context.internalAdapter.createSession(userId);
          if (!session) throw new APIError("UNAUTHORIZED", { code: "UNAUTHORIZED", message: "无法创建会话，请重新授权。" });
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ status: true, token: session.token, user });
        } catch (error) {
          if (error instanceof AppleSignInError) {
            throw new APIError(error.status, { code: error.code, message: error.message });
          }
          if (error instanceof APIError) throw error;
          throw new APIError("SERVICE_UNAVAILABLE", { code: "APPLE_SIGNIN_UNAVAILABLE", message: "Apple 登录暂不可用，请稍后重新授权。" });
        }
      }),
    },
  } satisfies BetterAuthPlugin;
}
