import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createFakeAccountDb, loadTs } from "./lib/account-test-db.mjs";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import * as accountDeletionLib from "../src/lib/account-deletion.ts";
import * as legalLib from "../src/lib/legal.ts";
import { normalizeMainlandPhoneNumber } from "../src/lib/phone-number.ts";

test("7 天冷静期精确到毫秒，期满立即停止恢复", () => {
  const t0 = new Date("2026-12-09T14:00:00.000Z");
  const effective = accountDeletionLib.computeAccountDeletionEffectiveAt(t0);
  assert.equal(effective.toISOString(), "2026-12-16T14:00:00.000Z");

  const almost7Days = new Date(t0.getTime() + accountDeletionLib.ACCOUNT_DELETION_GRACE_MS - 1);
  const exact7Days = new Date(t0.getTime() + accountDeletionLib.ACCOUNT_DELETION_GRACE_MS);

  assert.equal(accountDeletionLib.isAccountDeletionWithinGrace(t0, null, new Date(t0.getTime() - 1)), false);
  assert.equal(accountDeletionLib.isAccountDeletionWithinGrace(t0, null, t0), true);
  assert.equal(accountDeletionLib.isAccountDeletionWithinGrace(t0, null, almost7Days), true);
  assert.equal(accountDeletionLib.isAccountDeletionExpired(t0, almost7Days), false);
  assert.equal(accountDeletionLib.isAccountDeletionWithinGrace(t0, null, exact7Days), false);
  assert.equal(accountDeletionLib.isAccountDeletionExpired(t0, exact7Days), true);
  assert.equal(accountDeletionLib.isAccountDeletionWithinGrace(t0, exact7Days, almost7Days), false);

});

test("申请注销立即锁用户、吊销全部会话并保留所有业务记录；7 天内重新登录自动撤销注销并记录 deletionRestoredAt", async () => {
  const tRequest = new Date("2026-12-09T10:00:00.000Z");
  const { store, schema, accountService, getLockCount } = createFakeAccountDb({
    users: [
      {
        id: "user-1",
        name: "用户8000",
        email: "u1@phone.bodytrace.invalid",
        emailVerified: false,
        phoneNumber: "+8613800138000",
        phoneNumberVerified: true,
        deletionRequestedAt: null,
        deletedAt: null,
        deletionRestoredAt: new Date("2026-11-01T00:00:00.000Z"),
        updatedAt: tRequest,
      },
    ],
    sessions: [
      { id: "s-mobile", userId: "user-1", token: "tok-mobile" },
      { id: "s-web", userId: "user-1", token: "tok-web" },
      { id: "s-other", userId: "user-2", token: "tok-other" },
    ],
    accounts: [{ id: "acc-1", userId: "user-1", providerId: "credential" }],
    verifications: [
      { id: "vr-1", identifier: "reset-password:pending-tok", value: "user-1" },
      { id: "vr-other", identifier: "reset-password:other-tok", value: "user-2" },
    ],
    energyConsent: [{ userId: "user-1", revision: 4, syncId: randomUUID() }, { userId: "user-2" }],
    dailyEnergy: [{ userId: "user-1" }],
    periodProfile: [{ userId: "user-1", enabled: true, revision: 2 }],
    periodEntry: [{ userId: "user-1", id: randomUUID(), startDate: "2026-12-01", endDate: "2026-12-05" }],
    periodLog: [{ userId: "user-1", date: "2026-12-01", feelings: ["cramps"], flow: "medium", note: "测试" }],
    mealEntries: [{ id: "meal-1", userId: "user-1", name: "鸡胸肉" }],
    mealPhotos: [{ id: "photo-1", userId: "user-1", objectKey: "cos/main.webp" }],
    measurements: [{ id: "m-1", userId: "user-1", kind: "weight", value: "68.50" }],
    supplements: [{ id: "sup-1", userId: "user-1", name: "鱼油" }],
    workoutLogs: [{ id: "w-1", userId: "user-1", exerciseName: "深蹲" }],
  });

  const result = await accountService.requestAccountDeletion("user-1", tRequest);
  assert.match(result.deletionReceipt, /^[a-zA-Z0-9_-]{43}$/);
  assert.deepEqual({ ...result }, {
    deletionReceipt: result.deletionReceipt,
    receiptExpiresAt: "2027-01-08T10:00:00.000Z",
    ok: true,
    graceDays: 7,
    deletionRequestedAt: "2026-12-09T10:00:00.000Z",
    effectiveAt: "2026-12-16T10:00:00.000Z",
  });
  // 并发/重复提交注销时保留首次 deletionRequestedAt
  const repeated = await accountService.requestAccountDeletion(
    "user-1",
    new Date("2026-12-09T11:00:00.000Z"),
  );
  assert.equal(repeated.deletionRequestedAt, "2026-12-09T10:00:00.000Z");
  assert.ok(getLockCount() >= 1, "申请注销应加用户行锁");
  assert.deepEqual(store.session.map((s) => s.id), ["s-other"], "本人所有会话应立即被清除");
  assert.deepEqual(store.verification.map((v) => v.id), ["vr-other"], "申请注销时顺带清理本人未消费的密码重置令牌");
  assert.equal(store.user[0].deletionRestoredAt, null, "新发起注销应清空历史恢复时间");
  assert.equal(store.business.mealEntries.length, 1);
  assert.equal(store.business.mealPhotos.length, 1);
  assert.equal(store.business.measurements.length, 1);
  assert.equal(store.business.supplements.length, 1);
  assert.equal(store.business.workoutLogs.length, 1);
  assert.equal(store.energyConsent[0].syncId, null);
  assert.equal(store.energyConsent[0].revision, 6);
  assert.deepEqual(store.energyConsent[1], { userId: "user-2" });
  assert.equal(store.dailyEnergy.length, 1);
  assert.equal(store.periodProfile.length, 1);
  assert.equal(store.periodEntry.length, 1);
  assert.equal(store.periodLog.length, 1);

  // P1 #1 回归：若并发登录与注销竞态在 7 天冷静期内残留一条 session 行，isSessionUserActive 必须拒绝并清除该残留会话
  store.session.push({ id: "s-race", userId: "user-1", token: "tok-race" });
  const tDay2 = new Date("2026-12-11T10:00:00.000Z");
  assert.equal(await accountService.isSessionUserActive("user-1", tDay2), false, "冷静期内的残留会话不得继续作为活跃会话读写业务数据");
  assert.equal(store.session.some((s) => s.userId === "user-1"), false, "冷静期内被拦截的残留会话应立即清理");

  // 第 3 天尝试发验证码登录：未满 7 天，不应封存释放旧账号
  const tDay3 = new Date("2026-12-12T10:00:00.000Z");
  assert.equal(await accountService.archiveExpiredAccountByPhone("13800138000", tDay3), false);
  assert.equal(store.user[0].deletedAt, null);
  assert.equal(store.user[0].phoneNumber, "+8613800138000");

  for (const at of [new Date(tRequest.getTime() - 1), tRequest]) {
    assert.equal(await accountService.createLoginSession("user-1", { startedAt: at }, assert.fail), null);
    assert.equal(store.user[0].deletionRequestedAt.getTime(), tRequest.getTime());
  }

  // 第 3 天登录建会话：自动恢复账号
  const created = await accountService.createLoginSession("user-1", { startedAt: tDay3 }, async tx => {
    const row = { id: "relogin", userId: "user-1" };
    await tx.insert(schema.session).values(row);
    return row;
  });
  assert.equal(created.id, "relogin");
  assert.equal(store.session.at(-1).id, created.id);
  assert.equal(store.user[0].deletionRequestedAt, null);
  assert.equal(store.user[0].deletionRestoredAt.toISOString(), "2026-12-12T10:00:00.000Z");
  assert.equal(store.user[0].deletedAt, null);
  assert.equal(await accountService.createLoginSession("user-1", { startedAt: tRequest }, assert.fail), null);
});

test("满 7 天未登录惰性删除：释放手机号与邮箱、清除认证凭据、调用社交解绑钩子，并拒绝过期会话", async () => {
  const tRequest = new Date("2026-12-01T08:00:00.000Z");
  const tDay8 = new Date("2026-12-09T08:00:01.000Z");
  const unboundUsers = [];
  const spyUnbind = async (_tx, uid) => {
    unboundUsers.push(uid);
  };

  const { store, accountService } = createFakeAccountDb({
    users: [
      {
        id: "old-phone-user",
        name: "旧手机用户",
        email: "old@phone.bodytrace.invalid",
        emailVerified: false,
        phoneNumber: "+8613900139000",
        phoneNumberVerified: true,
        deletionRequestedAt: tRequest,
        deletedAt: null,
        deletionRestoredAt: null,
        updatedAt: tRequest,
      },
      {
        id: "old-email-user",
        name: "旧邮箱用户",
        email: "legacy@example.com",
        emailVerified: true,
        phoneNumber: null,
        phoneNumberVerified: false,
        deletionRequestedAt: tRequest,
        deletedAt: null,
        deletionRestoredAt: null,
        updatedAt: tRequest,
      },
    ],
    sessions: [
      { id: "stale-s1", userId: "old-phone-user", token: "t1" },
      { id: "stale-s2", userId: "old-email-user", token: "t2" },
    ],
    accounts: [
      { id: "acc-phone", userId: "old-phone-user", providerId: "phone" },
      { id: "acc-email", userId: "old-email-user", providerId: "credential" },
    ],
    verifications: [
      { id: "v-reset", identifier: "reset-password:abc", value: "old-email-user" },
      { id: "sms-login:active", identifier: "sms-login:active", value: "{\"codeHash\":\"aa\",\"attempts\":0}" },
    ],
    dailyEnergy: [{ userId: "old-phone-user" }, { userId: "other" }],
    periodProfile: [{ userId: "old-phone-user", enabled: true, revision: 1 }, { userId: "other", enabled: true, revision: 1 }],
    periodEntry: [{ userId: "old-phone-user", id: randomUUID(), startDate: "2026-11-01", endDate: "2026-11-05" }, { userId: "other", id: randomUUID(), startDate: "2026-11-01", endDate: "2026-11-04" }],
    periodLog: [{ userId: "old-phone-user", date: "2026-11-01", feelings: ["well"], flow: "light", note: "" }, { userId: "other", date: "2026-11-01", feelings: ["well"], flow: "light", note: "" }],
    mealEntries: [{ id: "archived-meal", userId: "old-phone-user", name: "历史燕麦" }],
  });

  // 手机号入口惰性删除（支持 11 位与 +86 输入）
  const archivedByPhone = await accountService.archiveExpiredAccountByPhone(" 13900139000 ", tDay8, spyUnbind);
  assert.equal(archivedByPhone, true);
  assert.deepEqual(store.dailyEnergy, [{ userId: "other" }]);
  assert.deepEqual(store.periodProfile.map((r) => r.userId), ["other"]);
  assert.deepEqual(store.periodEntry.map((r) => r.userId), ["other"]);
  assert.deepEqual(store.periodLog.map((r) => r.userId), ["other"]);

  assert.equal(store.user.some(u => u.id === "old-phone-user"), false);
  assert.equal(store.business.mealEntries.length, 0, "原账号历史快照随账号删除");

  // 过期会话守卫拒绝访问并顺带惰性删除邮箱账号
  const sessionActive = await accountService.isSessionUserActive("old-email-user", tDay8, spyUnbind);
  assert.equal(sessionActive, false);
  assert.equal(store.user.length, 0);
  assert.equal(store.session.length, 0, "所有过期会话均已清除");
  assert.equal(store.account.length, 0, "所有旧认证凭据均已清除");
  assert.deepEqual(store.verification.map((v) => v.id), ["sms-login:active"], "仅清理密码重置令牌，不误删新发送的登录验证码");
  assert.deepEqual(unboundUsers, ["old-phone-user", "old-email-user"], "封存时必须调用 unbindUserSocialRelations");

  // 已封存账号不能再通过会话创建或重新发起注销
  assert.equal(await accountService.isSessionUserActive("old-phone-user", tDay8), false);
  assert.equal(await accountService.createLoginSession("old-phone-user", { startedAt: tDay8 }, assert.fail), null);
  assert.equal(await accountService.requestAccountDeletion("old-phone-user", tDay8), null);
});

test("DELETE /api/v1/account 与 requireSession 支持移动端无 Origin 的 Bearer 调用，同时拦截无 Origin 的 Cookie 请求、协议降级 Origin、跨站 Fetch 与已封存账号", async () => {
  let activeFlag = true;
  let loggedIn = true;
  const deletionCalls = [];

  const apiAuth = loadTs(
    "../src/lib/api-auth.ts",
    {
      react: { cache: (fn) => fn },
      "next/headers": { headers: async () => new Headers({ authorization: "Bearer synthetic-mobile-token" }) },
      "@/lib/auth": {
        auth: {
          api: {
            getSession: async () => (loggedIn ? { user: { id: "mobile-user-1" } } : null),
          },
        },
        isSessionUserActive: async () => activeFlag,
      },
    },
    { process: { env: { BETTER_AUTH_URL: "https://app.bodytrace.example" } } },
  );

  const accountRoute = loadTs("../src/app/api/v1/account/route.ts", {
    "next/server": { after: task => task },
    "@/lib/api-auth": apiAuth,
    "@/services/account": {
      requestAccountDeletion: async (userId) => {
        deletionCalls.push(userId);
        return {
          ok: true,
          graceDays: 7,
          deletionRequestedAt: "2026-12-09T14:00:00.000Z",
          effectiveAt: "2026-12-16T14:00:00.000Z",
        };
      },
    },
  });

  // 1. 未登录返回 401
  loggedIn = false;
  assert.equal(
    (await accountRoute.DELETE(new Request("https://app.bodytrace.example/api/v1/account", { method: "DELETE" }))).status,
    401,
  );
  assert.equal(deletionCalls.length, 0);

  // 2. 移动端 Bearer 请求不带 Origin 头 -> 放行并返回 200
  loggedIn = true;
  activeFlag = true;
  const mobileRes = await accountRoute.DELETE(
    new Request("https://app.bodytrace.example/api/v1/account", {
      method: "DELETE",
      headers: { Authorization: "Bearer synthetic-mobile-token" },
    }),
  );
  assert.equal(mobileRes.status, 200);
  assert.deepEqual({ ...(await mobileRes.json()) }, {
    ok: true,
    graceDays: 7,
    deletionRequestedAt: "2026-12-09T14:00:00.000Z",
    effectiveAt: "2026-12-16T14:00:00.000Z",
  });
  assert.deepEqual(deletionCalls, ["mobile-user-1"]);

  // 3. 浏览器同源 Cookie + 完整同源 https Origin -> 放行并返回 200
  const validCookieRes = await accountRoute.DELETE(
    new Request("https://app.bodytrace.example/api/v1/account", {
      method: "DELETE",
      headers: {
        Cookie: "better-auth.session_token=tok.sig",
        Origin: "https://app.bodytrace.example",
      },
    }),
  );
  assert.equal(validCookieRes.status, 200);
  assert.equal(deletionCalls.length, 2);

  // 4. P1 #3 回归：携带 Cookie 但缺失 Origin（且无 Bearer）-> 401 拒绝
  const missingOriginCookieRes = await accountRoute.DELETE(
    new Request("https://app.bodytrace.example/api/v1/account", {
      method: "DELETE",
      headers: { Cookie: "better-auth.session_token=tok.sig" },
    }),
  );
  assert.equal(missingOriginCookieRes.status, 401);
  assert.equal(deletionCalls.length, 2);

  // 5. P1 #3 回归：同主机但 http -> https 协议降级 Origin -> 401 拒绝
  const downgradeOriginRes = await accountRoute.DELETE(
    new Request("https://app.bodytrace.example/api/v1/account", {
      method: "DELETE",
      headers: {
        Cookie: "better-auth.session_token=tok.sig",
        Origin: "http://app.bodytrace.example",
      },
    }),
  );
  assert.equal(downgradeOriginRes.status, 401);
  assert.equal(deletionCalls.length, 2);

  // 6. P1 #3 回归：Sec-Fetch-Site: cross-site -> 401 拒绝
  const crossSiteFetchRes = await accountRoute.DELETE(
    new Request("https://app.bodytrace.example/api/v1/account", {
      method: "DELETE",
      headers: {
        Authorization: "Bearer synthetic-mobile-token",
        "Sec-Fetch-Site": "cross-site",
      },
    }),
  );
  assert.equal(crossSiteFetchRes.status, 401);
  assert.equal(deletionCalls.length, 2);

  // 7. 浏览器跨站 Origin -> 401 拒绝
  const csrfRes = await accountRoute.DELETE(
    new Request("https://app.bodytrace.example/api/v1/account", {
      method: "DELETE",
      headers: { Origin: "https://evil.invalid" },
    }),
  );
  assert.equal(csrfRes.status, 401);
  assert.equal(deletionCalls.length, 2);

  // 8. 账号处于冷静期、已过期或已封存 -> requireSession 返回 401
  activeFlag = false;
  const expiredRes = await accountRoute.DELETE(
    new Request("https://app.bodytrace.example/api/v1/account", {
      method: "DELETE",
      headers: { Authorization: "Bearer synthetic-mobile-token" },
    }),
  );
  assert.equal(expiredRes.status, 401);
  assert.equal(deletionCalls.length, 2);
});

test("GET/PUT /api/v1/profile 返回 deletionRestoredAt，且 PUT 无需客户端提交 deletionRestoredAt 或 weightKg", async () => {
  let storedProfile = {
    gender: null,
    heightCm: null,
    weightKg: null,
    targetWeightKg: null,
    deletionRestoredAt: "2026-12-09T14:05:00.000Z",
  };

  const apiAuth = loadTs(
    "../src/lib/api-auth.ts",
    {
      react: { cache: (fn) => fn },
      "next/headers": { headers: async () => new Headers() },
      "@/lib/auth": {
        auth: { api: { getSession: async () => ({ user: { id: "restored-user" } }) } },
        isSessionUserActive: async () => true,
      },
    },
    { process: { env: { BETTER_AUTH_URL: "http://localhost:3000" } } },
  );

  class ProfileWeightConflict extends Error {}
  const profileSchema = z.object({
    gender: z.enum(["male", "female", "other"]).nullable(),
    heightCm: z.number().min(50).max(280).nullable(),
    weightKg: z.number().min(20).max(500).nullable().optional(),
    targetWeightKg: z.number().min(20).max(500).nullable(),
  });

  const profileRoute = loadTs("../src/app/api/v1/profile/route.ts", {
    "@/lib/api-auth": apiAuth,
    "@/services/profile": {
      profileSchema,
      ProfileWeightConflict,
      getProfile: async () => storedProfile,
      upsertProfile: async (_userId, input) => {
        storedProfile = {
          ...storedProfile,
          gender: input.gender,
          heightCm: input.heightCm,
          targetWeightKg: input.targetWeightKg,
        };
        return storedProfile;
      },
    },
  });

  const getRes = await profileRoute.GET();
  assert.equal(getRes.status, 200);
  const getJson = await getRes.json();
  assert.equal(getJson.deletionRestoredAt, "2026-12-09T14:05:00.000Z");
  assert.equal(getJson.profile.deletionRestoredAt, "2026-12-09T14:05:00.000Z");

  const putRes = await profileRoute.PUT(
    new Request("http://localhost:3000/api/v1/profile", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Cookie: "better-auth.session_token=tok.sig",
        Origin: "http://localhost:3000",
      },
      body: JSON.stringify({ gender: "female", heightCm: 166, targetWeightKg: 54 }),
    }),
  );
  assert.equal(putRes.status, 200);
  const putJson = await putRes.json();
  assert.equal(putJson.profile.heightCm, 166);
  assert.equal(putJson.profile.deletionRestoredAt, "2026-12-09T14:05:00.000Z");
});

test("密码重置跨 7 天边界封存、受保护 /api/auth/* 会话拦截及同一请求毫秒边界时间戳共享", async () => {
  const tRequest = new Date("2026-12-01T12:00:00.000Z");
  const tAfter7Days = new Date("2026-12-08T12:05:00.000Z");
  const unbound = [];

  const { store, accountService } = createFakeAccountDb({
    users: [
      {
        id: "reset-expired-user",
        name: "重置过期用户",
        email: "reset-expired@example.com",
        emailVerified: true,
        phoneNumber: null,
        phoneNumberVerified: false,
        deletionRequestedAt: tRequest,
        deletedAt: null,
        deletionRestoredAt: null,
        updatedAt: tRequest,
      },
      {
        id: "pending-cookie-user",
        name: "冷静期残留会话用户",
        email: "pending@example.com",
        emailVerified: true,
        phoneNumber: null,
        phoneNumberVerified: false,
        deletionRequestedAt: new Date("2026-12-07T12:00:00.000Z"),
        deletedAt: null,
        deletionRestoredAt: null,
        updatedAt: new Date("2026-12-07T12:00:00.000Z"),
      },
    ],
    sessions: [
      { id: "s-signed", userId: "pending-cookie-user", token: "raw-session-tok" },
    ],
    accounts: [
      { id: "acc-reset", userId: "reset-expired-user", providerId: "credential" },
    ],
    verifications: [
      { id: "v-15m", identifier: "reset-password:tok_boundary_15m", value: "reset-expired-user" },
    ],
  });

  // P1 #2(a): T0+7天-5m 签发的重置令牌在 T0+7天+5m 调用 /reset-password 时触发封存并清理令牌
  const archived = await accountService.archiveExpiredAccountByResetToken(
    "tok_boundary_15m",
    tAfter7Days,
    async (_tx, uid) => unbound.push(uid),
  );
  assert.equal(archived, true);
  assert.equal(store.user.some(row => row.id === "reset-expired-user"), false);
  assert.equal(store.account.length, 0, "过期账号密码凭据已清除，后续 /reset-password 无法改密");
  assert.equal(store.verification.length, 0, "对应的 reset-password 令牌已同步清除");
  assert.deepEqual(unbound, ["reset-expired-user"]);

  // P1 #2(b): 签名 Cookie 或 Bearer 中的残留会话访问 /api/auth/update-user 等路由时被提取并清理
  const signedHeaders = new Headers({
    cookie: "__Secure-better-auth.session_token=raw-session-tok.hmacSignature%3D%3D; theme=light",
  });
  assert.deepEqual([...accountService.extractRawSessionTokensFromHeaders(signedHeaders)], ["raw-session-tok"]);
  const active = await accountService.purgeInactiveSessionsForHeaders(signedHeaders, tAfter7Days);
  assert.equal(active, false);
  assert.equal(store.session.length, 0, "残留会话已被清理");

  // 验证 src/lib/auth.ts 的 hooks.before 拦截器、disabledPaths 与请求级共享时间戳（P2 #2）
  let capturedAuthConfig;
  class MockAPIError extends Error {
    constructor(status, body) {
      super(body?.message ?? status);
      this.status = status;
      this.body = body;
    }
  }

  let clockMs = tRequest.getTime() + accountDeletionLib.ACCOUNT_DELETION_GRACE_MS - 1; // 距满 7 天仅剩 1ms
  class SteppingDate extends Date {
    constructor(...args) {
      if (args.length === 0) {
        super(clockMs);
        clockMs += 50; // 下一次 new Date() 将跨过 7 天边界 (+49ms)
      } else {
        super(...args);
      }
    }
  }

  let phoneArchiveTs = null;
  let sessionCreateTs = null;
  const sharedCtx = {};
  let resetTokenArchived = null;
  let headersActiveResult = true;

  loadTs(
    "../src/lib/auth.ts",
    {
      "node:crypto": { randomUUID: () => "uuid" },
      "better-auth": {
        betterAuth: (cfg) => {
          capturedAuthConfig = cfg;
          return { api: {}, $Infer: { Session: {} } };
        },
      },
      "better-auth/api": {
        APIError: MockAPIError,
        createAuthMiddleware: (fn) => fn,
      },
      "@better-auth/core/context": { tryGetCurrentAuthEndpointContext: () => ({ context: sharedCtx }) },
      "better-auth/adapters/drizzle": { drizzleAdapter: () => () => ({ create: async () => ({ id: "boundary" }) }) },
      "better-auth/plugins": { bearer: () => ({}), phoneNumber: (o) => o },
      "drizzle-orm": { and: () => {}, eq: () => {}, like: () => {} },
      zod: { z },
      "@/db": { db: {} },
      "@/db/schema": { user: {}, session: {}, account: {}, verification: {} },
      "@/db/seed": { seedCommonFoods: async () => {} },
      "@/lib/password-reset": { isLocalPasswordResetEnabled: () => false },
      "@/lib/apple-review-auth": { isAppleReviewPhone: () => false, verifyAppleReviewOtp: () => false },
      "@/lib/apple-native-plugin": { appleNativeAuth: () => ({ id: "apple-native" }) },
      "@/lib/aliyun-sms": { isSmsConfigured: () => true, sendLoginSms: async () => {} },
      "@/lib/phone-number": { normalizeMainlandPhoneNumber },
      "@/lib/sms-config": { getSmsCodeSettings: () => ({ codeLength: 6, expireMinutes: 5, rateLimitSeconds: 60 }) },
      "@/services/sms-rate-limit": { reserveSmsQuota: async () => {}, SmsRateLimitError: class extends Error {} },
      "@/services/sms-verification": { consumeSmsVerification: async () => "valid", saveSmsVerification: async () => {} },
      "@/services/account": {
        archiveExpiredAccountByEmail: async () => false,
        archiveExpiredAccountByPhone: async (_phone, now) => {
          phoneArchiveTs = now.getTime();
          return false;
        },
        archiveExpiredAccountByResetToken: async (tok) => {
          resetTokenArchived = tok;
          return true;
        },
        createLoginSession: async (_uid, { startedAt }, write) => {
          sessionCreateTs = startedAt.getTime();
          return accountDeletionLib.isAccountDeletionExpired(tRequest, startedAt) ? null : write({});
        },
        isSessionUserActive: async () => true,
        purgeInactiveSessionsForHeaders: async () => headersActiveResult,
      },
    },
    { Date: SteppingDate, WeakMap, process: { env: { NODE_ENV: "development" } } },
  );

  assert.ok(capturedAuthConfig.disabledPaths.includes("/change-email"));
  assert.ok(capturedAuthConfig.disabledPaths.includes("/delete-user"));
  assert.ok(capturedAuthConfig.disabledPaths.includes("/sign-in/social"));

  // /reset-password/:token 触发按令牌封存检查
  await capturedAuthConfig.hooks.before({
    path: "/reset-password/tok_url_123",
    context: {},
    headers: new Headers(),
  });
  assert.equal(resetTokenArchived, "tok_url_123");

  // 受保护 /update-user 携带失效/过期会话时直接抛 UNAUTHORIZED (401)
  headersActiveResult = false;
  await assert.rejects(
    () =>
      capturedAuthConfig.hooks.before({
        path: "/update-user",
        body: { name: "不应修改" },
        context: {},
        headers: signedHeaders,
      }),
    (err) => err instanceof MockAPIError && err.status === "UNAUTHORIZED",
  );

  // /phone-number/verify 的 hooks.before 与会话写入共享同一毫秒时间戳，跨边界不抛 500
  clockMs = tRequest.getTime() + accountDeletionLib.ACCOUNT_DELETION_GRACE_MS - 1;
  headersActiveResult = true;
  await capturedAuthConfig.hooks.before({
    path: "/phone-number/verify",
    body: { phoneNumber: "13800138000", code: "123456" },
    context: sharedCtx,
    headers: new Headers(),
  });
  const session = await capturedAuthConfig.database({}).create({ model: "session", data: { userId: "u-boundary" } });
  assert.equal(phoneArchiveTs, sessionCreateTs, "同一认证请求必须使用同一基准时间");
  assert.equal(session.id, "boundary");
});

test("GET /api/v1/legal、单一数据源常量与独立静态 HTML 完整对齐合规披露要求", async () => {
  assert.equal(legalLib.LEGAL_OPERATOR_NAME, "BodyTrace（aigcwe.com）");
  assert.equal(legalLib.LEGAL_CONTACT_EMAIL, "xuwudi404@outlook.com");

  const legalSource = readFileSync(new URL("../src/lib/legal.ts", import.meta.url), "utf8");
  assert.match(legalSource, /TODO\(pre-release\)/, "legal.ts 须保留上线前替换主体与邮箱的 TODO 注释");
  assert.equal(
    (legalSource.match(/xuwudi404@outlook\.com/g) ?? []).length,
    1,
    "联系邮箱在 legal.ts 中必须只通过单一常量定义一次",
  );

  const legalRoute = loadTs("../src/app/api/v1/legal/route.ts", {
    "@/lib/legal": legalLib,
  });
  const response = await legalRoute.GET();
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("cache-control"),
    "public, max-age=300, stale-while-revalidate=600",
    "GET /api/v1/legal 应声明显式缓存策略",
  );

  const migrationSql = readFileSync(
    new URL("../drizzle/mysql/0018_account_deletion_grace.sql", import.meta.url),
    "utf8",
  );
  assert.ok(migrationSql.includes("verification_identifier_idx"), "0018 迁移须包含 verification.identifier 索引");
  assert.ok(migrationSql.includes("user_deletion_lifecycle_idx"), "0018 迁移须包含用户注销生命周期索引");
  const payload = await response.json();

  assert.equal(payload.updatedAt, "2026-12-25");
  assert.equal(payload.privacy.effectiveDate, "2026-12-09");
  assert.equal(payload.privacy.updatedAt, payload.updatedAt);
  assert.equal(payload.terms.updatedAt, payload.updatedAt);
  assert.equal(payload.operatorName, "BodyTrace（aigcwe.com）");
  assert.equal(payload.contactEmail, "xuwudi404@outlook.com");
  assert.equal(payload.privacy.title, "BodyTrace 隐私政策");
  assert.equal(payload.terms.title, "BodyTrace 用户协议");
  assert.ok(payload.privacy.sections.length >= 7);
  assert.ok(payload.terms.sections.length >= 7);

  const fullPrivacyText = JSON.stringify(payload.privacy);
  const fullTermsText = JSON.stringify(payload.terms);
  for (const keyword of [
    "xuwudi404@outlook.com",
    "通过 Apple 登录",
    "隐藏邮件地址",
    "向 Apple 申请撤销授权",
    "注销回执",
    "云端照片及缩略图",
    "无法恢复已删除的个人记录",
    "腾讯云对象存储（COS）",
    "U²-Netp",
    "Apple Vision",
    "体重",
    "体脂率",
    "收缩压",
    "每日补剂打卡",
    "力量训练",
    "生理期记录（可选）",
    "不会自动提交到公共食物候选池",
    "绝不与「饭搭子」共享",
    "云端 AI 营养估算与食品标签识别隐私说明",
    "「同时保存餐照到手账」首次默认勾选",
    "本次全部餐照都会上传到云端手账，包括未选给 AI 识别的照片",
    "取消勾选后，确认记餐只保存营养记录，不上传餐照到手账",
    "「仅存餐照」，确认保存后只上传餐照到手账，不会自动调用 AI",
    "「同步保存到系统相册」设置和系统授权",
    "恢复餐照草稿不会自动识别",
    "AI 识别与手账保存分开处理",
    "您确认保存到手账的餐照按本政策第二章另行上传和存储",
    "餐照、食品标签图片或食物描述",
    "本次对话最近 6 条消息、当前营养草稿及匹配的个人食物库条目",
    "EXIF",
    "即用即焚",
    "绝不持久化存储于腾讯云对象存储（COS）",
    "不含 userId",
    "绝不用于第三方大模型训练",
    "DeepSeek",
    "PrivacyInfo.xcprivacy",
    "7 天",
    "Apple HealthKit",
    "能量云同步默认关闭",
    "近 30 天或近 90 天",
    "近 7 天的汇总",
    "不上传原始样本或训练明细",
    "心率变异性（HRV）",
    "血氧饱和度",
    "睡眠",
    "咖啡因摄入量",
    "勾选并确认导入",
    "来源备注",
    "饮水写入权限",
    "不会向 Apple 健康写入其他数据",
    "通过 Apple HealthKit 读取的所有健康与运动数据绝不用于广告宣传、精准营销或数据挖掘，绝不发送给第三方 AI 模型，也绝不出售或共享给任何第三方广告商及数据经纪商",
    "WidgetKit",
    "锁屏小组件可显示热量和补剂打卡进度，不显示体重",
    "双方默认共享餐照缩略图和热量，范围包括绑定前已保存的当日记录",
    "每餐热量、当日总摄入、目标和剩余热量",
    "对方的桌面小组件每个用餐时段最多可看到 3 张餐照缩略图",
    "即使未指定封面，系统也会自动选图",
    "设置封面只决定哪张照片优先展示，其他餐照仍可能共享",
    "「同桌设置」中分别关闭餐照或热量共享",
    "关闭餐照共享或解除绑定后，我们不再向对方签发新的餐照链接",
    "已签发的链接自签发起最长 15 分钟有效",
    "App Group",
    "BodyTrace Pro",
    "自动续订",
    "本机会清除回执",
  ]) {
    assert.ok(fullPrivacyText.includes(keyword), `隐私政策必须准确披露: ${keyword}`);
  }
  assert.ok(!fullPrivacyText.includes("BYOK"), "隐私政策不得残留旧版客户端 BYOK 条款");
  assert.doesNotMatch(fullPrivacyText, /默认开启能量云同步|只读访问两类数据|HealthKit 只读健康数据接入/);
  assert.doesNotMatch(fullPrivacyText, /仅当您在饮食手账中主动选择“上传餐次照片”|纯匿名的食品包装图像字节/);

  const exportScope = "导出饮食、身体指标、补剂打卡和力量训练四类记录的全部历史";
  for (const keyword of [
    "xuwudi404@outlook.com",
    "云端 AI 营养估算与食品标签识别服务约定",
    "AI 网关仅在处理请求期间使用识别图片",
    "您确认保存到云端手账的餐照将按《隐私政策》第二章另行存储",
    "BodyTrace Pro 会员订阅规则",
    exportScope,
    "自动续订",
    "免费试用",
    "24 小时",
    "终身买断",
    "Apple ID",
    "非医疗",
    "7 天",
    "DeepSeek",
  ]) {
    assert.ok(fullTermsText.includes(keyword), `用户协议必须准确包含: ${keyword}`);
  }
  assert.ok(!fullTermsText.includes("BYOK"), "用户协议不得残留旧版客户端 BYOK 条款");
  assert.doesNotMatch(fullTermsText, /全量数据导出/);

  const privacyHtml = legalLib.renderStandaloneLegalHtml("privacy");
  assert.ok(privacyHtml.includes("能量云同步默认关闭") && privacyHtml.includes("饮水写入权限"));
  const termsHtml = legalLib.renderStandaloneLegalHtml("terms");
  assert.ok(privacyHtml.includes("「同时保存餐照到手账」首次默认勾选"));
  assert.ok(privacyHtml.includes("每个用餐时段最多可看到 3 张餐照缩略图"));
  assert.ok(privacyHtml.includes("其他餐照仍可能共享"));
  assert.ok(termsHtml.includes("您确认保存到云端手账的餐照将按《隐私政策》第二章另行存储"));
  assert.ok(termsHtml.includes(exportScope));
  const termsPage = readFileSync(new URL("../src/app/terms/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(termsPage, /自带密钥|BYOK/, "用户协议网页摘要应与云端托管方式一致");
  assert.ok(privacyHtml.includes("隐藏邮件地址") && privacyHtml.includes("向 Apple 申请撤销授权"));
  assert.ok(termsHtml.includes("通过 Apple 登录"));
  assert.ok(privacyHtml.includes("云端 AI 营养估算与食品标签识别隐私说明"), "独立 privacy.html 须与单一数据源同步");
  assert.ok(termsHtml.includes("BodyTrace Pro 会员订阅规则"), "独立 terms.html 须与单一数据源同步");
  assert.ok(privacyHtml.includes("#F9F8F6") && termsHtml.includes("#F9F8F6"), "独立 HTML 须采用暖米灰编辑画布样式");
  assert.ok(!/<script\b/i.test(privacyHtml) && !/<link\b[^>]*https?:/i.test(privacyHtml), "独立 HTML 必须零外部依赖");
  assert.ok(!/<script\b/i.test(termsHtml) && !/<link\b[^>]*https?:/i.test(termsHtml), "独立 HTML 必须零外部依赖");
});

test("暂停和删除都会使在途开启请求失效，首次未授权、已授权和重复提交均受保护", async () => {
  const { store, energyService } = createFakeAccountDb({
    users: [{ id: "a" }, { id: "b" }], dailyEnergy: [{ userId: "a" }, { userId: "b" }],
  });
  const status = () => energyService.energyStatus("a");
  const change = action => energyService.changeEnergyConsent("a", action);
  const enable = expectedRevision => change({ enabled: true, version: 1, expectedRevision });
  const initial = await status();
  assert.equal(initial.revision, 0);
  await change("erase");
  assert.equal(await enable(initial.revision), "conflict");
  assert.equal((await status()).syncId, null);
  assert.deepEqual(store.dailyEnergy, [{ userId: "b" }]);
  const grant = await enable(1);
  assert.ok(grant.syncId);
  assert.equal(await enable(1), "conflict");
  await change({ enabled: false, version: 1 });
  assert.equal(await enable(grant.revision), "conflict");
  assert.equal((await status()).syncId, null);
  assert.equal(await energyService.syncEnergy("a", { syncId: grant.syncId }), null);
  const renewed = await enable((await status()).revision);
  assert.ok(renewed.syncId && renewed.syncId !== grant.syncId);
  assert.equal((await energyService.energyStatus("b")).revision, 0);
});

test("无需再次登录，到期批处理只清除已满七天的账号授权和能量，重复运行安全", async () => {
  const now = new Date("2026-12-13T10:00:00Z");
  const cutoff = now.getTime() - accountDeletionLib.ACCOUNT_DELETION_GRACE_MS;
  const users = [new Date(cutoff), new Date(cutoff + 1), null].map((deletionRequestedAt, i) => ({
    id: String(i), email: "test" + i + "@example.org", deletedAt: null, deletionRequestedAt,
  }));
  const { store, accountService } = createFakeAccountDb({
    users,
    energyConsent: users.map(u => ({ userId: u.id })),
    dailyEnergy: users.map(u => ({ userId: u.id })),
    periodProfile: users.map(u => ({ userId: u.id, enabled: true, revision: 1 })),
    periodEntry: users.map(u => ({ userId: u.id, id: randomUUID(), startDate: "2026-12-01", endDate: null })),
    periodLog: users.map(u => ({ userId: u.id, date: "2026-12-01", feelings: ["tired"], flow: "light", note: "" })),
  });
  assert.equal(await accountService.archiveAllExpiredAccounts(now), 1);
  assert.deepEqual(store.dailyEnergy.map(r => r.userId), ["1", "2"]);
  assert.deepEqual(store.energyConsent.map(r => r.userId), ["1", "2"]);
  assert.deepEqual(store.periodProfile.map(r => r.userId), ["1", "2"]);
  assert.deepEqual(store.periodEntry.map(r => r.userId), ["1", "2"]);
  assert.deepEqual(store.periodLog.map(r => r.userId), ["1", "2"]);
  assert.equal(await accountService.archiveAllExpiredAccounts(now), 0);
});

test("删除任务启动时立即检查，失败后定时重试并且不重叠", async () => {
  const pending = [];
  const schedule = loadTs("../src/lib/account-archive-schedule.ts", {}, {
    setTimeout: (run, delay) => {
      pending.push({ run, delay });
      return { unref() {} };
    },
    console: { error() {} },
  });
  let calls = 0;
  schedule.scheduleAccountArchive(async () => {
    if (++calls === 1) throw new Error("临时故障");
    return 0;
  });
  assert.equal(calls, 1);
  assert.equal(pending.length, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 1);
  assert.equal(pending[0].delay, 3600000);
  await pending.shift().run();
  assert.equal(calls, 2);
  assert.equal(pending.length, 1);
});

test("注销回执只按摘要查询，撤销、凭据丢失和到期后不泄露账号信息", async () => {
  const { store, accountService, purge } = createFakeAccountDb({
    users: [{ id: "receipt-owner", deletedAt: null, deletionRequestedAt: null }],
  });
  const when = new Date(Date.now() - 1000);
  const result = await accountService.requestAccountDeletion("receipt-owner", when);
  const { deletionReceipt, receiptExpiresAt, effectiveAt } = result;
  assert.ok(!JSON.stringify(store).includes(deletionReceipt));
  const route = loadTs("../src/app/api/v1/account/deletion-status/route.ts", { "@/services/account-purge": purge });
  const query = headers => route.GET(new Request("https://example.test/api/v1/account/deletion-status", { headers }));
  for (const headers of [{}, { cookie: deletionReceipt }, { authorization: "Bearer " + "x".repeat(43) }]) {
    assert.equal((await query(headers)).status, 404);
  }
  const headers = { authorization: "Bearer " + deletionReceipt };
  const res = await query(headers);
  assert.equal(res.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await res.json(), { status: "pending", effectiveAt, receiptExpiresAt });
  assert.equal((await purge.getDeletionStatus(deletionReceipt, new Date(effectiveAt))).status, "processing");
  await accountService.createLoginSession("receipt-owner", { startedAt: new Date() }, async () => "ok");
  assert.equal((await (await query(headers)).json()).status, "cancelled");
  assert.equal(store.deletionReceipt[0].userId, null);
  assert.equal(await purge.getDeletionStatus(deletionReceipt, new Date(receiptExpiresAt)), null);
  await purge.runAccountCleanup(new Date(receiptExpiresAt));
  assert.equal(store.deletionReceipt.length, 0);
});

test("登录触发期满删除，保留待重试原图、缩略图和授权任务，全部成功后回执才确认", async () => {
  let configured = false;
  let fail = true;
  const removed = [];
  let revocations = 0;
  const { store, accountService, purge, inTransaction } = createFakeAccountDb({
    users: [{ id: "old", deletedAt: null, deletionRequestedAt: null }, { id: "other", deletedAt: null }],
    mealPhotos: [
      { userId: "old", mealType: "body", objectKey: "original", thumbKey: "thumb" },
      { userId: "old", deletedAt: new Date(), objectKey: "soft", thumbKey: "soft-thumb" },
      { userId: "other", objectKey: "other", thumbKey: "other-thumb" },
    ],
    accounts: [{ id: "a", userId: "old", providerId: "apple", refreshToken: "cipher" }],
    aiRuntimeConfig: [{ updatedBy: "old" }],
    appleSubscription: [{ userId: "old", status: "active", purchaseDate: new Date(100) }],
    sandboxAppleSubscription: [{ userId: "old", status: "active", purchaseDate: new Date(100) }],
    subscriptionEvent: [
      { userId: "old", source: "admin_grant", eventType: "ADMIN_REVOKE", createdAt: new Date(200) },
      { userId: "old", source: "promo_code", externalEventId: "promo:EXAMPLE:old" },
      { userId: "old", source: "app_store" },
    ],
  }, {
    appleSignIn: { isConfigured: () => configured },
    decryptAppleRefreshToken: cipher => { assert.equal(cipher, "cipher"); return "refresh"; },
    revokeAppleRefreshToken: async () => { assert.equal(inTransaction(), false); revocations++; return !fail; },
  }, {
    isPhotoStorageConfigured: () => configured,
    deleteMealPhotoObjects: async keys => {
      assert.equal(inTransaction(), false);
      if (fail) throw new Error("部分失败");
      removed.push(...keys);
    },
  });
  const { deletionReceipt, effectiveAt } = await accountService.requestAccountDeletion("old");
  const expires = new Date(effectiveAt);
  assert.equal(await accountService.archiveExpiredAccountById("old", expires), true);
  assert.deepEqual(store.user.map(u => u.id), ["other"]);
  assert.equal(store.account.length, 0);
  assert.equal(store.deletionReceipt[0].userId, null);
  assert.equal(store.aiRuntimeConfig[0].updatedBy, null);
  assert.equal(store.appleSubscription[0].status, "revoked");
  assert.equal(store.sandboxAppleSubscription[0].status, "active");
  for (const chain of [store.appleSubscription[0], store.sandboxAppleSubscription[0]]) {
    assert.equal(chain.userId, null);
    assert.equal(chain.detachedAt.getTime(), expires.getTime());
  }
  assert.deepEqual(store.subscriptionEvent, [{ userId: null, source: "app_store" }]);
  assert.equal(store.accountCleanup.length, 5);
  assert.equal((await purge.getDeletionStatus(deletionReceipt, expires)).status, "processing");
  await accountService.archiveAllExpiredAccounts(expires);
  assert.equal(store.accountCleanup.length, 5);
  configured = true;
  await accountService.archiveAllExpiredAccounts(new Date(+expires + 3600_000));
  assert.equal(store.accountCleanup.length, 5);
  assert.equal(revocations, 1);
  fail = false;
  await accountService.archiveAllExpiredAccounts(new Date(+expires + 7200_000));
  assert.equal(store.accountCleanup.length, 0);
  assert.equal(revocations, 2);
  assert.deepEqual(removed.sort(), ["original", "soft", "soft-thumb", "thumb"]);
  assert.equal((await purge.getDeletionStatus(deletionReceipt, expires)).status, "completed");
});

test("外部删除入队或账号删除失败时事务整体回滚，历史封存仅经明确选择处理", async () => {
  const archivedAt = new Date(1000);
  const when = new Date();
  const { store, accountService, schema } = createFakeAccountDb({
    users: [
      { id: "legacy", deletedAt: archivedAt, deletionRequestedAt: new Date(0) },
      { id: "grace", deletedAt: null, deletionRequestedAt: when },
      { id: "expired", deletedAt: null, deletionRequestedAt: new Date(0) },
    ],
    mealPhotos: [{ userId: "expired", objectKey: "key", thumbKey: "thumb" }],
  });
  await assert.rejects(accountService.archiveExpiredAccountById("expired", when, async tx => {
    await tx.delete(schema.user).where(row => row.id === "expired");
  }), /账号删除未完成/);
  assert.equal(store.accountCleanup.length, 0);
  assert.equal(store.mealPhoto.length, 1);
  assert.equal(store.user.length, 3);
  assert.equal(await accountService.archiveAllExpiredAccounts(when), 1);
  assert.deepEqual(store.user.map(row => row.id), ["legacy", "grace"]);
  assert.equal(await accountService.purgeLegacyAccount("grace", archivedAt), false);
  assert.equal(await accountService.purgeLegacyAccount("legacy", new Date(2000)), false);
  assert.equal(await accountService.purgeLegacyAccount("legacy", archivedAt), true);
  assert.equal(await accountService.purgeLegacyAccount("legacy", archivedAt), false);
  assert.deepEqual(store.user.map(row => row.id), ["grace"]);
});

test("COS 严格删除必须逐项收到确认，HTTP 成功但存在错误或缺失回执不能结案", async () => {
  const env = {};
  let result;
  const { deleteMealPhotoObjects } = loadTs("../src/lib/cos.ts", {
    "node:crypto": { randomUUID },
    "cos-nodejs-sdk-v5": { default: class {
      async deleteMultipleObject(input) {
        assert.equal(input.Quiet, false);
        return result;
      }
    } },
  }, { process: { env } });
  const remove = () => deleteMealPhotoObjects(["a", "b"], true);
  await assert.rejects(remove(), /未配置/);
  Object.assign(env, { COS_SECRET_ID: "id", COS_SECRET_KEY: "key", COS_BUCKET: "bucket", COS_REGION: "region" });
  result = { Error: [{ Key: "b" }], Deleted: [{ Key: "a" }] };
  await assert.rejects(remove(), /删除失败/);
  result = { Deleted: [{ Key: "a" }, { Key: "a" }] };
  await assert.rejects(remove(), /缺少删除回执/);
  result = { Deleted: [{ Key: "b" }, { Key: "a" }] };
  await remove();
});

test("只有旧版权益快照的账号删除后仅保留交易核验字段，不保留用户 ID", async () => {
  const snapshot = {
    userId: "legacy-owner", source: "app_store", status: "active", plan: "pro_lifetime",
    externalSubId: "789", currentPeriodEnd: null, updatedAt: new Date(2000),
  };
  const { store, accountService } = createFakeAccountDb({
    users: [{ id: "legacy-owner", deletedAt: new Date(5000) }],
    userEntitlement: [{ ...snapshot }], sandboxUserEntitlement: [{ ...snapshot }],
  });
  assert.equal(await accountService.purgeLegacyAccount("legacy-owner", new Date(5000)), true);
  assert.equal(store.userEntitlement.length + store.sandboxUserEntitlement.length, 0);
  assert.deepEqual(store.detachedApplePurchase.map(row => row.ledger), ["primary", "sandbox"]);
  assert.equal(JSON.stringify(store.detachedApplePurchase).includes("legacy-owner"), false);
  assert.ok(store.detachedApplePurchase.every(row => row.originalTransactionId === "789" && row.detachedAt instanceof Date));
});

test("历史回填预览只读，目标或批次变化拒绝执行，显式核对后仅删除已封存账号", async () => {
  const { db, store, schema, drizzleStubs, accountService } = createFakeAccountDb({
    users: [
      { id: "legacy-private", deletedAt: new Date(1000) },
      { id: "other", deletedAt: null, deletionRequestedAt: new Date() },
    ],
  });
  async function run(args = [], database = "synthetic_test") {
    const ended = Promise.withResolvers();
    const output = [];
    const process = { argv: ["node", "script", ...args], exitCode: 0 };
    loadTs("purge-archived-accounts.ts", {
      "node:crypto": { createHash },
      "drizzle-orm": drizzleStubs,
      "@/db": { db: { ...db, $client: { end: ended.resolve } } },
      "@/db/schema": schema,
      "@/db/connection": { getMySqlConfig: () => ({ host: "test.invalid", port: 3307, database }) },
      "@/services/account": accountService,
    }, {
      process,
      console: { info: (...values) => output.push(values), error: (...values) => output.push(values) },
    });
    await ended.promise;
    assert.ok(!JSON.stringify(output).includes("legacy-private"));
    return { code: process.exitCode, digest: output[0]?.[1]?.digest };
  }
  const preview = await run();
  assert.match(preview.digest, /^[a-f0-9]{64}$/);
  const apply = ["--apply=" + preview.digest];
  assert.equal((await run(["--apply"])).code, 1);
  assert.equal((await run(apply, "different_test")).code, 1);
  store.user[0].deletedAt = new Date(1001);
  assert.equal((await run(apply)).code, 1);
  assert.equal(store.user.length, 2);
  assert.equal((await run(["--apply=" + (await run()).digest])).code, 0);
  assert.deepEqual(store.user.map(row => row.id), ["other"]);
});
