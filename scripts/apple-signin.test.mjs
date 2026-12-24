import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createHash, generateKeyPairSync, randomBytes, randomUUID, sign, verify,
} from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import * as api from "better-auth/api";
import * as cookies from "better-auth/cookies";
import * as authDb from "better-auth/db";
import * as plugins from "better-auth/plugins";
import * as context from "@better-auth/core/context";
import { z } from "zod";
import * as apple from "../src/lib/apple-signin.ts";
import { normalizeMainlandPhoneNumber } from "../src/lib/phone-number.ts";
import { createFakeAccountDb, loadTs } from "./lib/account-test-db.mjs";

const issuer = "https://appleid.apple.com";
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rotated = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ec = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const pem = ec.privateKey.export({ type: "pkcs8", format: "pem" });
const env = {
  APPLE_BUNDLE_ID: "com.example.test", APNS_TEAM_ID: "team",
  APPLE_SIGNIN_KEY_ID: "key", APPLE_SIGNIN_PRIVATE_KEY: pem.replaceAll("\n", "\\n"),
  BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
};
const config = () => apple.getAppleSignInConfig(env);
const now = Math.floor(Date.now() / 1000);
const clock = () => now * 1000;
const rawNonce = randomBytes(32).toString("hex");
const nonce = createHash("sha256").update(rawNonce).digest("hex");
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
const decode = part => JSON.parse(Buffer.from(part, "base64url").toString());
const jwks = (pair = rsa, kid = "first") => Response.json({ keys: [
  { ...pair.publicKey.export({ format: "jwk" }), alg: "RS256", use: "sig", kid },
] });

function jwt(payload = {}, header = {}, pair = rsa) {
  const data = {
    iss: issuer, aud: env.APPLE_BUNDLE_ID, exp: now + 600, iat: now, sub: "apple-1",
    nonce, jti: randomUUID(), ...payload,
  };
  const input = encode({ alg: "RS256", kid: "first", ...header }) + "." + encode(data);
  return input + "." + sign("RSA-SHA256", Buffer.from(input), pair.privateKey).toString("base64url");
}

test("JWKS 共享并发请求，轮换刷新、未知 kid 冷却与一小时过期", async () => {
  let time = clock();
  const calls = [];
  const client = apple.createAppleSignInClient({
    clock: () => time, config,
    fetcher: async (url, init) => {
      calls.push({ url, init });
      return calls.length === 1 ? jwks() : jwks(rotated, "second");
    },
  });
  const check = token => client.verifyIdentityToken(token, rawNonce);
  const first = jwt({ email_verified: "true" });
  const second = jwt({}, { kid: "second" }, rotated);
  assert.ok((await check(first)).emailVerified);
  await check(first);
  assert.equal(calls.length, 1);
  await Promise.all([check(second), check(second)]);
  await assert.rejects(check(first), { code: "INVALID_APPLE_ID_TOKEN" });
  assert.equal(calls.length, 2);
  time += 60_000;
  await assert.rejects(check(jwt({}, { kid: "unknown" })), { status: 401 });
  assert.equal(calls.length, 3);
  time += 3600_000;
  await check(jwt({ iat: now + 3660, exp: now + 4000 }, { kid: "second" }, rotated));
  assert.equal(calls.length, 4);
  assert.ok(calls.every(({ url, init }) => url === issuer + "/auth/keys" && init.signal instanceof AbortSignal));
});

test("拒绝非规范 JWT、错误算法/签名/受众/签发方、空 sub、过期和超龄令牌", async () => {
  const client = apple.createAppleSignInClient({ clock, config, fetcher: async () => jwks() });
  const token = jwt();
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const alias = token.slice(0, -1) + alphabet[alphabet.indexOf(token.at(-1)) + 1];
  for (const bad of [
    "", "a.b", token + ".", token + "=", alias, jwt({}, {}, rotated),
    jwt({}, { alg: "none" }), jwt({}, { kid: "" }), jwt({ iss: issuer + "/" }),
    jwt({ aud: "com.other" }), jwt({ aud: [env.APPLE_BUNDLE_ID] }), jwt({ sub: " " }),
    jwt({ iat: now - 500, exp: now - 61 }), jwt({ iat: now + 61 }),
    jwt({ iat: now - 3601 }), jwt({ iat: undefined }), jwt({ exp: "9999999999" }),
  ]) {
    await assert.rejects(client.verifyIdentityToken(bad, rawNonce), { status: 401, code: "INVALID_APPLE_ID_TOKEN" });
  }
  await client.verifyIdentityToken(jwt({ iat: now + 60 }), rawNonce);
  await client.verifyIdentityToken(jwt({ iat: now - 3600 }), rawNonce);
  const offline = apple.createAppleSignInClient({ clock, config, fetcher: async () => { throw new Error(); } });
  await assert.rejects(offline.verifyIdentityToken(token, rawNonce), { status: 503 });
});

test("nonce 必须是可见 ASCII，签名中的摘要必须为匹配的小写 SHA-256", async () => {
  const client = apple.createAppleSignInClient({ clock, config, fetcher: async () => jwks() });
  for (const [value, input] of [
    [undefined, rawNonce], [nonce.toUpperCase(), rawNonce], [nonce, "wrong" + rawNonce],
    [nonce, undefined], [nonce, "x".repeat(15)], [nonce, "x".repeat(257)], [nonce, " " + rawNonce],
  ]) {
    await assert.rejects(client.verifyIdentityToken(jwt({ nonce: value }), input), {
      status: 401, code: "INVALID_APPLE_NONCE",
    });
  }
});

test("ES256 私钥来源与包名回退，换码和吊销均提交有效的五分钟 client_secret", async t => {
  const dir = mkdtempSync(join(tmpdir(), "bodytrace-apple-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "test.p8");
  writeFileSync(path, pem, { mode: 0o600 });
  assert.equal(apple.getAppleSignInConfig({ NODE_ENV: "development" }).clientId, "com.aigcwe.bodytrace");
  const file = apple.getAppleSignInConfig({
    ...env, APPLE_BUNDLE_ID: " ", APNS_BUNDLE_ID: " app ", APPLE_SIGNIN_PRIVATE_KEY: "",
    APPLE_SIGNIN_PRIVATE_KEY_PATH: path, APPLE_SIGNIN_TEAM_ID: "other",
  });
  assert.equal(file.signingKey.pem, pem.trim());
  assert.equal(file.signingKey.teamId, "other");
  assert.equal(file.clientId, "app");
  const calls = [];
  const client = apple.createAppleSignInClient({ config, clock, fetcher: async (url, init) => {
    if (url.endsWith("/keys")) return jwks();
    calls.push({ url, init });
    return Response.json({ refresh_token: "mock-refresh", id_token: jwt() });
  } });
  assert.equal(await client.exchangeAuthorizationCode("one+time", { sub: "apple-1" }), "mock-refresh");
  assert.equal(await client.revokeAppleRefreshToken("mock-refresh"), true);
  assert.deepEqual(calls.map(c => c.url), [issuer + "/auth/token", issuer + "/auth/revoke"]);
  for (const { init } of calls) {
    assert.equal(init.method, "POST");
    assert.equal(init.headers["Content-Type"], "application/x-www-form-urlencoded");
    assert.equal(init.body.get("client_id"), env.APPLE_BUNDLE_ID);
    assert.ok(init.signal instanceof AbortSignal);
    const [header, payload, signature] = init.body.get("client_secret").split(".");
    assert.deepEqual(decode(header), { alg: "ES256", kid: "key" });
    assert.deepEqual(decode(payload), { iss: "team", sub: env.APPLE_BUNDLE_ID, aud: issuer, iat: now, exp: now + 300 });
    assert.ok(verify("sha256", Buffer.from(header + "." + payload),
      { key: ec.publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url")));
  }
  assert.equal(calls[0].init.body.get("grant_type"), "authorization_code");
  assert.equal(calls[0].init.body.get("code"), "one+time");
  assert.equal(calls[1].init.body.get("token_type_hint"), "refresh_token");
  assert.equal(calls[1].init.body.get("token"), "mock-refresh");
});

test("开发环境未配置私钥跳过换码，拒绝无效授权码、串号和上游异常", async () => {
  const claims = { sub: "apple-1" };
  const disabled = apple.createAppleSignInClient({
    config: () => apple.getAppleSignInConfig({ ...env, NODE_ENV: "development", APPLE_SIGNIN_KEY_ID: " " }),
    fetcher: async () => assert.fail("不应联网"),
  });
  assert.equal(await disabled.exchangeAuthorizationCode(undefined, claims), null);
  assert.equal(await disabled.revokeAppleRefreshToken("mock"), false);
  let response = Response.json({ error: "invalid_grant" }, { status: 400 });
  const client = apple.createAppleSignInClient({
    config, clock, fetcher: async url => url.endsWith("/keys") ? jwks() : response,
  });
  await assert.rejects(client.exchangeAuthorizationCode(" ", claims), { code: "INVALID_APPLE_INPUT" });
  await assert.rejects(client.exchangeAuthorizationCode("bad", claims), { code: "INVALID_APPLE_AUTH_CODE" });
  assert.equal(await client.revokeAppleRefreshToken("mock"), false);
  for (const upstream of [
    Response.json({ error: "invalid_client" }, { status: 400 }),
    Response.json({ error: "invalid_request" }, { status: 400 }),
    Response.json({ error: "invalid_client" }, { status: 401 }),
    new Response("unexpected", { status: 400 }),
    new Response(null, { status: 401 }),
  ]) {
    response = upstream;
    await assert.rejects(client.exchangeAuthorizationCode("bad", claims), {
      code: "APPLE_SIGNIN_UNAVAILABLE", status: 503,
    });
  }
  response = Response.json({ refresh_token: "mock", id_token: jwt({ sub: "someone-else" }) });
  await assert.rejects(client.exchangeAuthorizationCode("bad", claims), { code: "INVALID_APPLE_AUTH_CODE" });
  await assert.rejects(client.exchangeAuthorizationCode("bad", { ...claims, codeHash: "wrong" }), { status: 401 });
  response = Response.json({});
  await assert.rejects(client.exchangeAuthorizationCode("bad", claims), { status: 503 });
});

test("刷新令牌使用独立随机 IV、认证标签与优先主密钥，密文被篡改时拒绝解密", () => {
  const keys = { ...env, AI_CONFIG_ENCRYPTION_KEY: "synthetic-key" };
  const encrypted = apple.encryptAppleRefreshToken("mock-refresh", keys);
  assert.match(encrypted, /^v1:[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]+$/);
  assert.notEqual(apple.encryptAppleRefreshToken("mock-refresh", keys), encrypted);
  assert.equal(apple.decryptAppleRefreshToken(encrypted, { ...keys, BETTER_AUTH_SECRET: "" }), "mock-refresh");
  assert.throws(() => apple.decryptAppleRefreshToken(encrypted, env));
  assert.throws(() => apple.decryptAppleRefreshToken(encrypted + "00", keys));
  assert.throws(() => apple.decryptAppleRefreshToken("mock-refresh", keys));
});

test("初始昵称按汉字姓在前、其他名在前，去控制符且按码点截断", () => {
  const name = apple.buildInitialAppleUserName;
  assert.equal(name({ familyName: " 林 ", givenName: "小禾" }), "林小禾");
  assert.equal(name({ familyName: " Smith ", givenName: "  A\u0001da\n May " }), "Ada May Smith");
  assert.equal(name({ givenName: "虹", familyName: "Lee" }), "虹 Lee");
  assert.equal(name({ familyName: "林" }), "林");
  assert.equal(name({ givenName: "𠮷".repeat(33) }), "𠮷".repeat(32));
  assert.equal(name({ givenName: null, familyName: "\u0000 " }), "Apple 用户");
});

// 走真实 Better Auth 路由、内部适配器、会话事务和 bearer()。仅替换数据库与外部服务。
function makeApp({
  enabled = true, revoke = async () => new Response(), collide = false,
  settings = config, onExchange, afterSessionInsert,
} = {}) {
  const revoked = [];
  const seeded = [];
  const remote = [];
  const client = apple.createAppleSignInClient({
    clock, config: () => enabled ? settings() : { ...settings(), signingKey: null },
    fetcher: async (url, init) => {
      remote.push({ url, locked: fixture.inTransaction() });
      if (url.endsWith("/keys")) return jwks();
      if (url.endsWith("/token")) {
        const code = init.body.get("code");
        if (code === "rejected") return Response.json({ error: "invalid_grant" }, { status: 400 });
        await onExchange?.(code);
        return Response.json({ refresh_token: "refresh-" + code });
      }
      if (url.endsWith("/revoke")) {
        revoked.push(init.body.get("token"));
        return revoke(init.signal);
      }
      throw new Error("意外请求");
    },
  });
  const appleModules = {
    ...apple, appleSignIn: client, revokeAppleRefreshToken: client.revokeAppleRefreshToken,
    encryptAppleRefreshToken: value => apple.encryptAppleRefreshToken(value, env),
    decryptAppleRefreshToken: value => apple.decryptAppleRefreshToken(value, env),
  };
  const fixture = createFakeAccountDb({}, appleModules);
  const { store, schema, db, drizzleStubs, accountService } = fixture;
  delete store.business;
  const database = memoryAdapter(store);
  // 内存适配器不模拟 MySQL 唯一键和默认值。提交前模拟一次邮箱竞争，验证回滚和重试。
  const drizzleAdapter = (connection, config) => options => {
    const adapter = database(options);
    const wrapped = {
      ...adapter,
      async create(input) {
        const result = await adapter.create(input);
        if (input.model === "user") {
          Object.assign(store.user.find(row => row.id === result.id), { deletedAt: null, deletionRequestedAt: null });
        }
        if (input.model === "session") {
          assert.notEqual(connection, db, "会话须使用事务连接");
          assert.equal(fixture.inTransaction(), true);
          afterSessionInsert?.();
        }
        return result;
      },
      transaction: callback => config.transaction ? adapter.transaction(async tx => {
        const result = await callback(tx);
        if (collide) {
          collide = false;
          throw new Error("邮箱被占用", { cause: { code: "ER_DUP_ENTRY" } });
        }
        return result;
      }) : callback(wrapped),
    };
    return wrapped;
  };
  const shared = {
    "node:crypto": { randomUUID }, "better-auth/api": api, "better-auth/adapters/drizzle": { drizzleAdapter },
    "drizzle-orm": drizzleStubs, zod: { z }, "@/db": { db }, "@/db/schema": schema,
    "@/services/account": accountService, "@better-auth/core/context": context,
  };
  const native = loadTs("../src/lib/apple-native-plugin.ts", {
    ...shared, "better-auth/cookies": cookies,
    "better-auth/db": authDb, "@/lib/apple-signin": appleModules,
  });
  const baseURL = "https://app.example.test";
  // Better Auth 默认的内存桶跨应用实例共享，按测试实例隔离计数，保留原规则与 429 响应。
  const counts = new Map();
  const customStorage = {
    async consume(key, { max, window }) {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return { allowed: count <= max, retryAfter: count > max ? window : null };
    },
  };
  const { auth } = loadTs("../src/lib/auth.ts", {
    ...shared,
    "better-auth": { betterAuth: options => betterAuth({
      ...options, rateLimit: { ...options.rateLimit, customStorage }, baseURL, secret: env.BETTER_AUTH_SECRET, logger: { disabled: true },
    }) },
    "better-auth/plugins": plugins,
    "@/db/seed": { seedCommonFoods: async id => {
      seeded.push(id);
      Object.assign(store.user.find(row => row.id === id), { deletedAt: null, deletionRequestedAt: null });
    } },
    "@/lib/apple-native-plugin": native,
    "@/lib/apple-review-auth": { isAppleReviewPhone: () => false },
    "@/lib/phone-number": { normalizeMainlandPhoneNumber },
    "@/lib/password-reset": { isLocalPasswordResetEnabled: () => false },
    "@/lib/sms-config": { getSmsCodeSettings: () => ({ codeLength: 6, expireMinutes: 5 }) },
    "@/lib/aliyun-sms": { isSmsConfigured: () => true },
    "@/services/sms-verification": { consumeSmsVerification: async () => "valid" },
    "@/services/sms-rate-limit": {},
  }, { process: { env: { NODE_ENV: "test" } } });

  async function login(claims = {}, overrides = {}, headers = {}) {
    const res = await auth.handler(new Request(baseURL + "/api/auth/apple/native", {
      method: "POST", headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({ identityToken: jwt(claims), rawNonce, authorizationCode: "first", ...overrides }),
    }));
    return { status: res.status, body: await res.json(), headers: res.headers };
  }
  return { store, accountService, login, seeded, revoked, remote, auth, baseURL };
}

test("邮箱注册、密码登录和手机验证码登录均使用会话事务，冷静期内恢复原账号", async () => {
  const { auth, baseURL, store, accountService } = makeApp();
  const post = async (path, body) => {
    const res = await auth.handler(new Request(baseURL + "/api/auth/" + path, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }));
    assert.equal(res.status, 200, path);
    assert.ok(res.headers.get("set-auth-token"));
    return (await res.json()).user.id;
  };
  const credentials = { email: "login@example.org", password: randomBytes(20).toString("hex") };
  const sms = { phoneNumber: "13800000000", code: "123456" };
  const byEmail = await post("sign-up/email", { ...credentials, name: "邮箱测试" });
  const byPhone = await post("phone-number/verify", sms);
  assert.notEqual(byEmail, byPhone);
  for (const id of [byEmail, byPhone]) {
    await accountService.requestAccountDeletion(id, new Date(Date.now() - 1000));
  }
  assert.equal(store.session.length, 0);
  assert.equal(await post("sign-in/email", credentials), byEmail);
  assert.equal(await post("phone-number/verify", sms), byPhone);
  assert.equal(store.session.length, 2);
  assert.ok(store.user.every(row => row.deletionRequestedAt === null && row.deletionRestoredAt instanceof Date));
});

test("原生入口严格校验、来源保护、拒绝无效授权码，保留 Web 社交禁用与频控", async () => {
  const { login, store, auth, baseURL } = makeApp();
  for (const [input, status, code] of [
    [{ extra: true }, 400, "INVALID_APPLE_INPUT"], [{ authorizationCode: " " }, 400, "INVALID_APPLE_INPUT"],
    [{ identityToken: "x".repeat(8193) }, 400, "INVALID_APPLE_INPUT"],
    [{ authorizationCode: "x".repeat(4097) }, 400, "INVALID_APPLE_INPUT"],
    [{ familyName: "名".repeat(121) }, 400, "INVALID_APPLE_INPUT"],
    [{ rawNonce: undefined }, 401, "INVALID_APPLE_NONCE"], [{ rawNonce: "短" }, 401, "INVALID_APPLE_NONCE"],
    [{ authorizationCode: "rejected" }, 401, "INVALID_APPLE_AUTH_CODE"],
  ]) {
    const result = await login({}, input);
    assert.equal(result.status, status);
    assert.equal(result.body.code, code);
  }
  assert.equal((await login({}, {}, { cookie: "other=value", origin: "https://other.test" })).status, 403);
  assert.equal(store.user.length, 0);
  assert.equal(store.session.length, 0);
  assert.deepEqual({ ...auth.options.rateLimit.customRules["/apple/native"] }, { window: 60, max: 20 });
  const social = await auth.handler(new Request(baseURL + "/api/auth/sign-in/social", { method: "POST" }));
  assert.equal(social.status, 404);
});

test("生产缺少任一换码配置时返回 503，不联网、不消费身份令牌，配置恢复后可登录", async () => {
  const production = { ...env, NODE_ENV: "production" };
  let runtime = production;
  const { login, remote, store } = makeApp({ settings: () => apple.getAppleSignInConfig(runtime) });
  const identityToken = jwt();
  for (const key of ["APPLE_SIGNIN_PRIVATE_KEY", "APPLE_SIGNIN_KEY_ID", "APNS_TEAM_ID"]) {
    runtime = { ...production, [key]: " " };
    const res = await login({}, { identityToken });
    assert.equal(res.status, 503);
    assert.equal(res.body.code, "APPLE_SIGNIN_UNAVAILABLE");
    assert.equal(res.headers.get("set-auth-token"), null);
  }
  assert.equal(remote.length, 0);
  assert.equal(store.verification.length, 0);
  assert.equal(store.user.length, 0);
  runtime = production;
  assert.equal((await login({}, { identityToken })).status, 200);
});

test("并发重复令牌只有一次换码；隐藏邮箱建号、一次预置、签名 Bearer 与原账号复用", async () => {
  const { login, store, seeded, remote, auth, baseURL } = makeApp();
  const identityToken = jwt({ email: "Relay@privaterelay.appleid.com", email_verified: "true" });
  const input = { identityToken, familyName: "林", givenName: "小禾" };
  const results = await Promise.all([login({}, input), login({}, input)]);
  const [ok, replay] = results.sort((a, b) => a.status - b.status);
  assert.equal(ok.status, 200, ok.body.code);
  assert.equal(replay.status, 401);
  assert.equal(replay.body.code, "APPLE_TOKEN_REPLAYED");
  assert.equal(remote.filter(call => call.url.endsWith("/token")).length, 1);
  assert.equal(store.verification[0].identifier, "apple-id-token:" + createHash("sha256").update(identityToken).digest("hex"));
  assert.equal(store.verification[0].expiresAt.getTime(), (now + 720) * 1000);
  const { user, token } = ok.body;
  assert.equal(ok.body.status, true);
  assert.equal(user.email, "relay@privaterelay.appleid.com");
  assert.equal(user.emailVerified, true);
  assert.equal(user.name, "林小禾");
  assert.equal(token, store.session[0].token);
  assert.equal(store.account[0].id, "apple:" + apple.sha256Hex("apple-1"));
  assert.equal(apple.decryptAppleRefreshToken(store.account[0].refreshToken, env), "refresh-first");
  assert.ok(!JSON.stringify(store).includes("refresh-first"));
  const signed = ok.headers.get("set-auth-token");
  assert.ok(signed.startsWith(token + "."));
  assert.ok(decodeURIComponent(ok.headers.get("set-cookie")).includes(signed));
  const session = await auth.handler(new Request(baseURL + "/api/auth/get-session", {
    headers: { authorization: "Bearer " + signed },
  }));
  assert.equal((await session.json()).user.id, user.id);
  const again = await login({ email: "other@example.org", email_verified: true }, { givenName: "新", authorizationCode: "next" });
  assert.equal(again.body.user.id, user.id);
  assert.equal(again.body.user.name, user.name);
  assert.equal(again.body.user.email, user.email);
  assert.equal(apple.decryptAppleRefreshToken(store.account[0].refreshToken, env), "refresh-next");
  assert.deepEqual(seeded, [user.id]);
});

test("无私钥只验签，不按相同邮箱合并，未验证/无邮箱/非法邮箱独立使用占位地址", async () => {
  const { store, login, remote } = makeApp({ enabled: false });
  store.user.push({ id: "existing", email: "old@example.org", deletedAt: null, deletionRequestedAt: null });
  store.account.push({ id: "password", providerId: "credential", accountId: "apple-1", userId: "existing" });
  for (const [index, claims] of [
    { email: "OLD@example.org", email_verified: true }, {}, { email: "bad", email_verified: true },
    { email: "unverified@example.org", email_verified: "false" },
  ].entries()) {
    const res = await login({ ...claims, sub: "apple-" + (index + 1) }, { authorizationCode: undefined });
    assert.equal(res.status, 200, res.body.code);
    assert.notEqual(res.body.user.id, "existing");
    assert.equal(res.body.user.name, "Apple 用户");
    assert.match(res.body.user.email, /^[a-f0-9-]{36}@apple\.bodytrace\.invalid$/);
    assert.equal(res.body.user.emailVerified, false);
  }
  assert.equal(store.user.length, 5);
  assert.equal(store.account[1].refreshToken, null);
  assert.deepEqual(remote.map(call => call.url), [issuer + "/auth/keys"]);
});

test("并发邮箱唯一键冲突回滚后使用占位地址重建，预置食物只执行一次", async () => {
  const { login, seeded, store } = makeApp({ collide: true });
  const res = await login({ email: "new@example.org", email_verified: true });
  assert.equal(res.status, 200, res.body.code);
  assert.match(res.body.user.email, /@apple\.bodytrace\.invalid$/);
  assert.equal(store.user.length, 1);
  assert.equal(store.account.length, 1);
  assert.deepEqual(seeded, [res.body.user.id]);
});

test("注销提交后吊销且保留 sub，冷静期内重登恢复，满七天删除后同 sub 重建", async () => {
  const { login, store, accountService, revoked, remote, seeded } = makeApp();
  const claims = { email: "a@example.org", email_verified: true };
  const first = await login(claims);
  assert.equal(first.status, 200, first.body.code);
  const id = first.body.user.id;
  const pending = [];
  const applied = await accountService.requestAccountDeletion(id, new Date(Date.now() - 1000), undefined, task => pending.push(task));
  assert.equal(applied.graceDays, 7);
  assert.equal(store.session.length, 0);
  await Promise.all(pending);
  assert.deepEqual(revoked, ["refresh-first"]);
  assert.equal(store.account[0].refreshToken, null);
  assert.equal(store.account[0].accountId, "apple-1");
  const restored = await login({}, { authorizationCode: "second" });
  assert.equal(restored.body.user.id, id);
  assert.equal(store.user[0].deletionRequestedAt, null);
  assert.ok(store.user[0].deletionRestoredAt instanceof Date);
  await accountService.requestAccountDeletion(id, new Date(Date.now() - 7 * 86400_000));
  const fresh = await login(claims);
  assert.notEqual(fresh.body.user.id, id);
  assert.equal(fresh.body.user.email, "a@example.org");
  assert.deepEqual(store.user.map(row => row.id), [fresh.body.user.id]);
  assert.equal(store.account.length, 1);
  assert.equal(store.account[0].userId, fresh.body.user.id);
  assert.deepEqual(seeded, [id, fresh.body.user.id]);
  assert.ok(remote.every(call => !call.locked));
});

test("吊销超时不阻塞注销，删除后重试残留密文，所有网络调用均在事务外", async () => {
  let timeout;
  const { login, store, accountService, revoked, remote } = makeApp({
    revoke: signal => new Promise((resolve, reject) => {
      if (timeout) return resolve(new Response());
      timeout = () => reject(new DOMException("模拟超时", "TimeoutError"));
      signal.addEventListener("abort", timeout, { once: true });
    }),
  });
  const first = await login();
  assert.equal(first.status, 200, first.body.code);
  const pending = [];
  const start = new Date();
  const result = await accountService.requestAccountDeletion(first.body.user.id, start, undefined, task => pending.push(task));
  assert.equal(result.ok, true);
  assert.deepEqual(revoked, ["refresh-first"]);
  timeout();
  await Promise.all(pending);
  assert.match(store.account[0].refreshToken, /^v1:/);
  assert.equal(await accountService.archiveAllExpiredAccounts(new Date(start.getTime() + 7 * 86400_000)), 1);
  assert.deepEqual(revoked, ["refresh-first", "refresh-first"]);
  assert.equal(store.account.length, 0);
  assert.ok(remote.every(call => !call.locked));
});

test("异步吊销旧令牌完成时不得清空重登后保存的新令牌", async () => {
  const { resolve, promise } = Promise.withResolvers();
  const { login, store, accountService } = makeApp({ revoke: () => promise });
  const first = await login();
  assert.equal(first.status, 200, first.body.code);
  const pending = [];
  await accountService.requestAccountDeletion(first.body.user.id, new Date(Date.now() - 1000), undefined, task => pending.push(task));
  await login({}, { authorizationCode: "replacement" });
  resolve(new Response());
  await Promise.all(pending);
  assert.equal(apple.decryptAppleRefreshToken(store.account[0].refreshToken, env), "refresh-replacement");
});

test("注销前发起的 Apple 登录在换码后返回 401，不能恢复账号或改写待吊销的令牌", async () => {
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const { login, store, accountService } = makeApp({
    onExchange: code => {
      if (code !== "inflight") return;
      entered.resolve();
      return resume.promise;
    },
    revoke: async () => new Response(null, { status: 503 }),
  });
  const first = await login();
  const original = store.account[0].refreshToken;
  const inflight = login({}, { authorizationCode: "inflight" });
  await entered.promise;
  const deletion = await accountService.requestAccountDeletion(first.body.user.id);
  resume.resolve();
  const stale = await inflight;
  assert.equal(stale.status, 401);
  assert.equal(stale.headers.get("set-auth-token"), null);
  assert.equal(stale.headers.get("set-cookie"), null);
  assert.equal(store.user[0].deletionRequestedAt.toISOString(), deletion.deletionRequestedAt);
  assert.equal(store.user[0].deletionRestoredAt, null);
  assert.equal(store.session.length, 0);
  assert.equal(store.account[0].refreshToken, original);
});

test("会话写入回读失败时回滚恢复、会话和刷新令牌，重新授权才恢复原账号", async () => {
  let fail = false;
  const { login, store, accountService } = makeApp({
    revoke: async () => new Response(null, { status: 503 }),
    afterSessionInsert: () => {
      if (fail) throw new Error("模拟会话回读失败");
    },
  });
  const first = await login();
  const original = store.account[0].refreshToken;
  const start = new Date(Date.now() - 1000);
  await accountService.requestAccountDeletion(first.body.user.id, start);
  fail = true;
  const identityToken = jwt();
  const res = await login({}, { identityToken, authorizationCode: "failed" });
  assert.equal(res.status, 503);
  assert.equal(res.headers.get("set-auth-token"), null);
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal(store.user[0].deletionRequestedAt.getTime(), start.getTime());
  assert.equal(store.user[0].deletionRestoredAt, null);
  assert.equal(store.session.length, 0);
  assert.equal(store.account[0].refreshToken, original);
  fail = false;
  assert.equal((await login({}, { identityToken })).body.code, "APPLE_TOKEN_REPLAYED");
  const retry = await login({}, { authorizationCode: "new" });
  assert.equal(retry.status, 200);
  assert.equal(retry.body.user.id, first.body.user.id);
  assert.equal(store.session.length, 1);
  assert.equal(store.user[0].deletionRequestedAt, null);
  assert.ok(store.user[0].deletionRestoredAt > start);
  assert.equal(apple.decryptAppleRefreshToken(store.account[0].refreshToken, env), "refresh-new");
});

test("Apple 登录读取用户资料失败时仍处于冷静期，没有遗留会话", async () => {
  const { auth, login, store, accountService } = makeApp();
  const first = await login();
  const start = new Date(Date.now() - 1000);
  await accountService.requestAccountDeletion(first.body.user.id, start);
  const { internalAdapter } = await auth.$context;
  internalAdapter.findUserById = async () => { throw new Error("模拟用户回读失败"); };
  const res = await login();
  assert.equal(res.status, 503);
  assert.equal(store.session.length, 0);
  assert.equal(store.user[0].deletionRequestedAt.getTime(), start.getTime());
  assert.equal(store.user[0].deletionRestoredAt, null);
});

test("令牌消费按 identifier 拒绝有效记录，清理过期记录时不误删其他验证用途", async () => {
  const { store, login } = makeApp();
  const identityToken = jwt();
  const identifier = "apple-id-token:" + apple.sha256Hex(identityToken);
  store.verification.push(
    { id: randomUUID(), identifier, expiresAt: new Date(Date.now() + 50000) },
    { id: "sms", identifier: "sms-login:test", expiresAt: new Date(0) },
  );
  assert.equal((await login({}, { identityToken })).body.code, "APPLE_TOKEN_REPLAYED");
  assert.equal(store.user.length, 0);
  store.verification[0].expiresAt = new Date(0);
  assert.equal((await login({}, { identityToken })).status, 200);
  assert.deepEqual(store.verification.map(row => row.id), ["sms", identifier]);
});

test("Apple 登录独立处理无邮箱的过期 sub、已封存的残留绑定和过期邮箱账号", async () => {
  const { login, store } = makeApp({ enabled: false });
  const expired = new Date(Date.now() - 7 * 86400_000);
  store.user.push(
    { id: "old-apple", email: "old@example.org", deletedAt: null, deletionRequestedAt: expired },
    { id: "archived", email: "archived@example.org", deletedAt: expired, deletionRequestedAt: null },
    { id: "old-email", email: "released@example.org", deletedAt: null, deletionRequestedAt: expired },
  );
  store.account.push(
    { id: "old", userId: "old-apple", providerId: "apple", accountId: "no-email" },
    { id: "stale", userId: "archived", providerId: "apple", accountId: "stale" },
    { id: "password", userId: "old-email", providerId: "credential", accountId: "old-email" },
  );
  const fresh = await login({ sub: "no-email" });
  assert.notEqual(fresh.body.user.id, "old-apple");
  assert.equal(store.user.some(row => row.id === "old-apple"), false);
  const restored = await login({ sub: "stale", email: "archived@example.org", email_verified: true });
  assert.notEqual(restored.body.user.id, "archived");
  assert.equal(restored.body.user.email, "archived@example.org");
  const independent = await login({ sub: "new", email: "Released@example.org", email_verified: true });
  assert.notEqual(independent.body.user.id, "old-email");
  assert.equal(independent.body.user.email, "released@example.org");
  assert.equal(store.user.some(row => row.id === "old-email"), false);
  assert.ok(store.user.some(row => row.id === "archived"));
  assert.equal(store.account.length, 3);
  assert.ok(store.account.every(row => row.providerId === "apple" && row.id.startsWith("apple:")));
});

test("会话事务拒绝时返回 401，不签发 cookie 或 Bearer", async () => {
  const { login, accountService, store } = makeApp();
  accountService.createLoginSession = async () => null;
  const res = await login();
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("set-auth-token"), null);
  assert.equal(res.headers.get("set-cookie"), null);
  assert.equal(store.session.length, 0);
});
