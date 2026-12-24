import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as orm from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql-proxy";
import { require as requireTs } from "tsx/cjs/api";
import ts from "typescript";
import { z } from "zod";
import { createAppleHarness } from "./lib/apple-store-fixture.mjs";

const schema = requireTs("../src/db/schema.ts", import.meta.url);
const sources = new Map();
const account = requireTs("../src/lib/ai-request-account.ts", import.meta.url);

function load(path, modules, extra = {}) {
  if (!sources.has(path)) {
    const text = readFileSync(new URL("../src/" + path + ".ts", import.meta.url), "utf8");
    sources.set(path, ts.transpileModule(text, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText);
  }
  const result = {};
  runInNewContext(sources.get(path), {
    exports: result, process: { env: {} }, Buffer, Date, Response, File, URL, Headers, setTimeout, clearTimeout,
    TextEncoder, TextDecoder, AbortController, ReadableStream, ...extra,
    require(id) {
      if (id === "@/lib/ai-request-account") return account;
      if (!(id in modules)) throw new Error("未隔离的依赖 " + id);
      return modules[id];
    },
  });
  return result;
}

// 真实 Drizzle SQL + 内存 SQLite。模拟已验证的登录会话，未创建连接池，未读取环境变量或请求外部服务。
function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec(
    "CREATE TABLE bodytrace_user(id TEXT PRIMARY KEY, deleted_at, deletion_requested_at, ai_consent_revision INTEGER DEFAULT 0);" +
    "CREATE TABLE bodytrace_session(id TEXT PRIMARY KEY, user_id, expires_at);" +
    "CREATE TABLE bodytrace_ai_consent(user_id TEXT PRIMARY KEY, version INTEGER, granted_at TEXT);" +
    "INSERT INTO bodytrace_user(id) VALUES ('alice'), ('bob');" +
    "INSERT INTO bodytrace_session VALUES ('a1','alice','2099-01-01'),('a2','alice','2099-01-01'),('b1','bob','2099-01-01');"
  );
  const locks = [];
  const db = drizzle(async (query, values, method) => {
    if (/for update$/i.test(query)) locks.push(query.includes("bodytrace_session") ? "session" : "user");
    const statement = sql.prepare(query.replace(/for update$/i, "")
      .replace(/UTC_TIMESTAMP\(3\)/ig, "'2026-12-22'")
      .replace(/on duplicate key update/i, "on conflict(user_id) do update set"));
    if (method === "execute") {
      const { changes } = statement.run(...values);
      return { rows: [{ affectedRows: changes }] };
    }
    statement.setReturnArrays(true);
    return { rows: statement.all(...values) };
  });
  db.transaction = async (fn) => {
    sql.exec("BEGIN");
    try {
      const result = await fn(db);
      sql.exec("COMMIT");
      return result;
    } catch (error) {
      sql.exec("ROLLBACK");
      throw error;
    }
  };
  const service = load("services/entitlement", {
    "node:crypto": crypto, "drizzle-orm": orm, zod: { z }, "@/db": { db }, "@/db/schema": schema, "./ai-quota": {}, "@/lib/apple-store": {}, "./apple-ledger": {},
  });
  const state = {
    actor: { user: { id: "alice" }, session: { id: "a1" } },
    requests: 0, reserved: 0, refunds: 0,
    beforeModel: async () => {}, onModel: async () => {},
  };
  const auth = {
    getSession: async () => state.actor,
    requireSession: async () => state.actor,
    invalidBody: () => Response.json({ error: "输入无效" }, { status: 400 }),
    unauthorized: () => Response.json({ error: "未登录" }, { status: 401 }),
  };
  const consent = load("app/api/v1/ai/consent/route", { "@/lib/api-auth": auth, "@/services/entitlement": service });
  const send = (body) => consent.POST(new Request("https://test.invalid/api/v1/ai/consent", {
    method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  return { consent, send, service, auth, sql, locks, state, db };
}

test("授权请求必须提供显式布尔值，损坏 JSON 和不合法版本均不落库", async (t) => {
  const { state, send, sql, locks } = fixture(t);
  for (const input of ["", "[", null, [], {}, { version: 1 }, { accepted: null }, { accepted: "false" },
    { accepted: 0 }, { accepted: 1 }, { accepted: true, version: false }, { accepted: true, version: null },
    { accepted: true, version: 0 }, { accepted: true, version: 1.5 }, { accepted: true, version: 101 }]) {
    assert.equal((await send(input)).status, 400);
  }
  state.actor = null;
  assert.equal((await send({ accepted: true })).status, 401);
  assert.deepEqual(locks, []);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM bodytrace_ai_consent").get().n, 0);
});

test("显式旧契约可省版本，跨设备授权与撤回使用相同归属并物理删除", async (t) => {
  const { consent, state, service, send, locks, sql } = fixture(t);
  const accepted = await send({ accepted: true, userId: "bob" });
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).version, 1);
  assert.equal(await service.hasAiConsent("bob"), false);
  state.actor.session.id = "a2";
  const query = await consent.GET(new Request("https://test.invalid"));
  assert.equal(query.headers.get("Cache-Control"), "private, no-store");
  assert.equal((await query.json()).aiConsentGranted, true);
  assert.equal((await send({ accepted: true, version: 2 })).status, 200);
  const withdrawn = await send({ accepted: false, version: 1 });
  assert.deepEqual(await withdrawn.json(), {
    ok: true, accepted: false, aiConsentGranted: false, version: 0, grantedAt: null,
  });
  assert.deepEqual(await (await consent.GET(new Request("https://test.invalid"))).json(), { aiConsentGranted: false, version: 0, grantedAt: null });
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM bodytrace_ai_consent").get().n, 0);
  assert.equal(sql.prepare("SELECT ai_consent_revision AS n FROM bodytrace_user WHERE id='alice'").get().n, 3);
  assert.deepEqual(locks, ["user", "session", "user", "session", "user", "session"]);
});

test("撤回与旧同意交错时撤回优先，重复撤回也能拦截旧请求", async (t) => {
  const { consent, send, service, sql } = fixture(t);
  for (const initiallyGranted of [false, true]) {
    if (initiallyGranted) await send({ accepted: true });
    const stale = await consent.POST({
      headers: new Headers(),
      json: async () => {
        assert.equal((await send({ accepted: false })).status, 200);
        return { accepted: true, version: 1 };
      },
    });
    assert.equal(stale.status, 409);
    assert.equal(await service.hasAiConsent("alice"), false);
  }
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM bodytrace_ai_consent").get().n, 0);
});

test("事务加锁后重新核对账号、会话归属和有效期，注销与退出都不能由旧请求恢复同意", async (t) => {
  for (const mutation of [
    "DELETE FROM bodytrace_session WHERE id='a1'",
    "UPDATE bodytrace_session SET user_id='bob' WHERE id='a1'",
    "UPDATE bodytrace_session SET expires_at='2020-01-01' WHERE id='a1'",
    "UPDATE bodytrace_user SET deleted_at='2026-12-22' WHERE id='alice'",
    "UPDATE bodytrace_user SET deletion_requested_at='2026-12-22' WHERE id='alice'",
  ]) {
    const { consent, service, sql } = fixture(t);
    const stale = await consent.POST({ headers: new Headers(), json: async () => { sql.exec(mutation); return { accepted: true }; } });
    assert.equal(stale.status, 401);
    assert.equal((await consent.GET(new Request("https://test.invalid"))).status, 401);
    assert.equal(await service.hasAiConsent("alice"), false);
  }
});

const paths = ["estimate", "estimate/stream", "prefill-food", "food-label"];

function gateway(t) {
  const { state, db, send, sql, auth } = fixture(t);
  const { service, sign } = createAppleHarness(db);
  const signedApp = sign({ receiptType: "Sandbox", receiptCreationDate: Date.now(), bundleId: "com.aigcwe.bodytrace" });
  const common = {
    zod: { z },
    "@/lib/label-photo-image": {
      LABEL_PHOTO_MAX_BYTES: 4 * 1024 * 1024,
      LabelPhotoImageError: class extends Error {},
      sanitizeIncomingVisionInput: async () => ({ dataUri: "data:image/jpeg;base64,YQ==" }),
    },
  };
  const ai = load("services/ai", {
    ...common,
    "@/lib/ai-stream-parser": requireTs("../src/lib/ai-stream-parser.ts", import.meta.url),
    "@/lib/food-label": requireTs("../src/lib/food-label.ts", import.meta.url),
    "@/lib/nutrition": requireTs("../src/lib/nutrition.ts", import.meta.url),
    "./ai-config": {
      getEffectiveAiRuntimeConfig: async () => ({
        aiEnabled: true, textApiKey: "unit", textModel: "test", visionModel: "test",
        enableWebSearch: state.search === true,
      }),
      buildValidatedChatCompletionsUrl: () => ({
        hostname: "api.deepseek.com", originUrl: "https://test.invalid", chatUrl: "https://test.invalid/completions",
      }),
    },
    "./ai-quota": {
      AiQuotaExceededError: class extends Error {},
      AiRateLimitError: class extends Error {},
      reserveAiQuota: async (_user, _kind, isPro, options) => {
        state.ledger = { isPro, environment: options.environment };
        state.reserved += 1;
        await state.beforeModel();
        return { dailyLimit: 20, usedToday: 1, remaining: 19 };
      },
      refundAiQuotaBestEffort: async (_user, _kind, options) => {
        state.refunds += 1;
        state.refundEnvironment = options.environment;
      },
    },
    "./entitlement": { ...service, resolveUserEntitlement: async (_user, environment) => ({ isPro: environment === "Sandbox" }) },
    "./foods": { listFoods: async () => [], searchFoodReference: async () => [] },
  }, {
    fetch: async (url, init) => {
      assert.equal(init.redirect, "error");
      assert.ok(!JSON.stringify([init.headers, init.body]).includes(signedApp));
      assert.doesNotMatch(init.body, /alice|用户身份字段|不应转发/);
      state.requests += 1;
      await state.onModel();
      if (url.endsWith("search")) return Response.json({ results: [] });
      const result = JSON.stringify({
        items: [{ name: "白饭", source: "ai", grams: 100, per100g: { calories: 116, protein: 3, fat: 0, carbs: 26 } }],
        reply: "测试结果",
      });
      if (init.headers.Accept === "text/event-stream") {
        const delta = JSON.stringify({ choices: [{ delta: { content: result } }] });
        return new Response("data: " + delta + "\n\ndata: [DONE]\n\n", { headers: { "Content-Type": "text/event-stream" } });
      }
      return Response.json({ choices: [{ message: { content: result } }] });
    },
  });
  function post(path, headers = {}) {
    const route = load("app/api/v1/ai/" + path + "/route", {
      ...common, "@/lib/api-auth": auth, "@/services/ai": ai,
    });
    return route.POST(new Request("https://test.invalid/api/v1/ai/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({
        message: "白饭", name: "白饭", userId: "用户身份字段", profile: { name: "不应转发" },
        ...(path === "food-label" ? { images: ["test"] } : {}),
      }),
    }));
  }
  return { state, post, send, sql, signedApp };
}

test("四个托管入口统一在无同意或旧会话时拒绝，既不扣费也不调用模型", async (t) => {
  const { state, post, sql } = gateway(t);
  for (const path of paths) {
    const response = await post(path);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).code, "AI_CONSENT_REQUIRED");
  }
  sql.exec("DELETE FROM bodytrace_session WHERE id='a1'");
  for (const path of paths) assert.equal((await post(path)).status, 401);
  assert.equal(state.reserved, 0);
  assert.equal(state.requests, 0);
});

test("预占额度后跨端撤回并重新同意也不复用旧授权，未外发时退回额度", async (t) => {
  for (const path of paths) {
    const { state, post, send } = gateway(t);
    await send({ accepted: true });
    state.beforeModel = async () => {
      await send({ accepted: false });
      await send({ accepted: true });
    };
    const response = await post(path);
    if (path === "estimate/stream") {
      const body = await response.text();
      assert.match(body, /AI_CONSENT_REQUIRED/);
      assert.doesNotMatch(body, /event: done/);
    } else {
      assert.equal(response.status, 403, path);
      assert.equal((await response.json()).code, "AI_CONSENT_REQUIRED");
    }
    assert.deepEqual([state.reserved, state.refunds, state.requests], [1, 1, 0], path);
  }
});

test("已发出的模型请求遇到撤回不再交付结果，流式中止不伪装为网关故障", async (t) => {
  for (const path of ["estimate", "estimate/stream", "prefill-food"]) {
    const { state, post, send } = gateway(t);
    await send({ accepted: true });
    state.onModel = async () => { await send({ accepted: false }); };
    const response = await post(path);
    const body = await response.text();
    assert.match(body, /AI_CONSENT_REQUIRED/);
    assert.doesNotMatch(body, /白饭|测试结果|items_ready|event: done|partial_/);
    assert.deepEqual([state.reserved, state.refunds, state.requests], [1, 0, 1]);
  }
});

test("联网检索后当前会话已退出，不再将输入发至第二个模型", async (t) => {
  const { state, post, send, sql } = gateway(t);
  await send({ accepted: true });
  state.search = true;
  state.onModel = async () => { sql.exec("DELETE FROM bodytrace_session WHERE id='a1'"); };
  const response = await post("prefill-food");
  assert.equal(response.status, 401);
  assert.equal(state.requests, 1);
});

test("有效同意允许正常识别且只预占一次额度", async (t) => {
  const { state, post, send } = gateway(t);
  await send({ accepted: true });
  const response = await post("estimate");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).items[0].name, "白饭");
  assert.deepEqual([state.reserved, state.refunds, state.requests], [1, 0, 1]);
});

test("旧网页账号头只能核对身份，不能切换会话、提交同意、撤回或向模型发起请求", async (t) => {
  const { consent, send, service } = fixture(t);
  const headers = { [account.AI_EXPECTED_USER]: "bob" };
  const url = "https://test.invalid/api/v1/ai/consent";
  assert.equal((await consent.GET(new Request(url, { headers }))).status, 401);
  for (const accepted of [true, false]) {
    const response = await consent.POST(new Request(url, { method: "POST", headers, body: JSON.stringify({ accepted }) }));
    assert.equal(response.status, 401);
    assert.equal(await service.hasAiConsent("alice"), !accepted);
    if (accepted) await send({ accepted: true });
  }
  const client = gateway(t);
  await client.send({ accepted: true });
  for (const path of paths) assert.equal((await client.post(path, headers)).status, 401);
  assert.equal(client.state.requests, 0);
  assert.equal(client.state.reserved, 0);
});

test("账号核对头按字符数与编码后长度限界，拒绝截断、伪造编码及空值", () => {
  function matches(id, value) {
    return account.matchesAiAccount(new Request("https://test.invalid", {
      headers: { [account.AI_EXPECTED_USER]: value },
    }), id);
  }
  for (const id of ["甲 +/a?b=#%🍚", "🍱".repeat(255), "a".repeat(255)]) {
    assert.equal(account.encodeAiAccount(id), encodeURIComponent(id));
    assert.equal(matches(id, encodeURIComponent(id)), true);
    assert.equal(matches(id, encodeURIComponent(id).slice(1)), false);
    assert.equal(matches(id, ""), false);
  }
  for (const invalid of ["", "  ", "a".repeat(256), "🍱".repeat(256), "\uD800"]) {
    assert.equal(account.encodeAiAccount(invalid), null);
  }
  assert.equal(matches("a", "%61"), false);
  assert.equal(matches("a", "a".repeat(3061)), false);
});

test("四个 AI 入口都校验沙盒应用凭据，失效时不扣额度，撤回时按原账本退回", async (t) => {
  for (const path of paths) {
    const { state, post, send, signedApp } = gateway(t);
    const headers = { Authorization: "Bearer fixture", "X-BodyTrace-App-Transaction": signedApp };
    await send({ accepted: true });
    const denied = await post(path, { ...headers, "X-BodyTrace-App-Transaction": "Sandbox" });
    assert.equal(denied.status, 400);
    assert.equal(denied.headers.get("Cache-Control"), "private, no-store");
    assert.equal(state.reserved, 0);
    state.beforeModel = async () => { await send({ accepted: false }); };
    const reply = await post(path, headers);
    assert.match(await reply.text(), /AI_CONSENT_REQUIRED/);
    assert.deepEqual(state.ledger, { isPro: true, environment: "Sandbox" });
    assert.equal(state.refundEnvironment, "Sandbox");
    assert.equal(state.requests, 0);
  }
});

test("同一会话按当次签名选择 Pro，正式请求不继承沙盒权益，应用凭据不会送给模型", async (t) => {
  const { state, post, send, signedApp } = gateway(t);
  await send({ accepted: true });
  for (const path of ["estimate", "estimate/stream"]) {
    const response = await post(path, { Authorization: "Bearer fixture", "X-BodyTrace-App-Transaction": signedApp });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Cache-Control"), /no-store/);
    assert.match(await response.text(), /白饭/);
    assert.deepEqual(state.ledger, { environment: "Sandbox", isPro: true });
    const production = await post(path);
    assert.equal(production.status, 200);
    await production.text();
    assert.deepEqual(state.ledger, { environment: "Production", isPro: false });
  }
  assert.equal(state.requests, 4);
});
