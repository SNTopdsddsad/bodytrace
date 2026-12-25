import { appleEntitlementRequest, appleVerifyRequest, createAppleHarness, createTestCertChain, signStoreKitJws, appleFixtures } from "./lib/apple-store-fixture.mjs";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import * as orm from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql-proxy";
import { require as requireTs } from "tsx/cjs/api";

// 为导入包含 src/db/index.ts 的服务模块提供惰性连接池配置（纯逻辑单测不发起真实 TCP 连接）
process.env.DATABASE_URL = "mysql://unit_test:unit_test@127.0.0.1:3306/bodytrace_unit_test";

const appleStore = requireTs("../src/lib/apple-store.ts", import.meta.url);
const schema = requireTs("../src/db/schema.ts", import.meta.url);
const {
  appleVerifyInputSchema,
  assertAppleBundleIdMatch,
  EntitlementError,
  mapAppleProductIdToPlan,
  verifyStoreKitJws,
} = requireTs("../src/services/entitlement.ts", import.meta.url);

test.after(async () => {
  if (globalThis.bodytraceMySqlPool?.end) {
    await globalThis.bodytraceMySqlPool.end().catch(() => {});
  }
});

/* ==================== 内存 SQLite + Drizzle 沙箱夹具（真实执行服务事务逻辑） ==================== */

function createEntitlementServiceHarness(t, envOverrides = {}) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());

  for (const key of ["user", "session", "userEntitlement", "subscriptionEvent", "promoCode", "aiConsent", "appleSubscription", "appleStoreLedger",
    "detachedApplePurchase", "sandboxAppleSubscription", "sandboxSubscriptionEvent", "sandboxUserEntitlement"]) {
    const table = schema[key];
    const cols = Object.values(orm.getTableColumns(table)).map((col) => `"${col.name}"`);
    sqlite.exec(`CREATE TABLE "${orm.getTableName(table)}" (${cols.join(", ")})`);
  }

  sqlite.function("UTC_TIMESTAMP", (precision) => new Date().toISOString().slice(0, 20 + Number(precision)).replace("T", " "));
  sqlite.exec(`
    INSERT INTO bodytrace_session(id, user_id, expires_at)
      VALUES ('sid-user-a','user-a','2099-12-31'), ('sid-user-b','user-b','2099-12-31');
    CREATE UNIQUE INDEX sandbox_event_key ON bodytrace_sandbox_subscription_event(external_event_id);
    CREATE UNIQUE INDEX sandbox_original_tx ON bodytrace_sandbox_apple_subscription(original_transaction_id);
    CREATE UNIQUE INDEX sandbox_apple_tx ON bodytrace_sandbox_apple_subscription(transaction_id);
    CREATE UNIQUE INDEX sandbox_member ON bodytrace_sandbox_user_entitlement(user_id);
    CREATE UNIQUE INDEX sandbox_owner ON bodytrace_sandbox_user_entitlement(external_sub_id);
    CREATE UNIQUE INDEX event_key ON bodytrace_subscription_event(external_event_id);
    CREATE UNIQUE INDEX original_tx ON bodytrace_apple_subscription(original_transaction_id);
    CREATE UNIQUE INDEX apple_tx ON bodytrace_apple_subscription(transaction_id);
    CREATE UNIQUE INDEX member ON bodytrace_user_entitlement(user_id);
    CREATE UNIQUE INDEX owner ON bodytrace_user_entitlement(external_sub_id);
    INSERT INTO bodytrace_apple_store_ledger(id, environment) VALUES (1, 'Production');
    INSERT INTO "bodytrace_user"("id", "name", "email", "email_verified")
      VALUES ('user-a', '林小满', 'a@example.com', 1),
             ('user-b', '周小川', 'b@example.com', 1);
  `);

  const normalizeParam = (value) => {
    if (value === undefined) return null;
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "boolean") return value ? 1 : 0;
    if (value !== null && typeof value === "object" && !(value instanceof Uint8Array)) {
      return JSON.stringify(value);
    }
    return value;
  };

  const db = drizzle(async (query, params, method) => {
    const plain = query
      .replace(/\s+for (?:update|share)$/i, "")
      .replace(/\s+on duplicate key update[\s\S]*$/i, " on conflict do nothing")
      .replace(/,\s*default(?=[,\s)])/gi, ", null");
    const bound = params.map(normalizeParam);
    const stmt = sqlite.prepare(plain);
    if (method === "execute") {
      const info = stmt.run(...bound);
      return { rows: [{ insertId: info.lastInsertRowid, affectedRows: info.changes }] };
    }
    stmt.setReturnArrays(true);
    // mysql2 直接按 JSON 列解码，SQLite 代理需显式还原该驱动行为。
    const summary = stmt.columns().findIndex((column) => column.name === "raw_summary");
    const rows = stmt.all(...bound);
    if (summary >= 0) for (const row of rows) if (row[summary]) row[summary] = JSON.parse(row[summary]);
    return { rows };
  });

  // 单连接内存测试库按提交顺序串行；并发场景分别覆盖两种到达顺序。
  let queue = Promise.resolve();
  const transaction = async (run) => {
    sqlite.exec("BEGIN");
    try {
      const res = await run(db);
      sqlite.exec("COMMIT");
      return res;
    } catch (err) {
      sqlite.exec("ROLLBACK");
      throw err;
    }
  };

  db.transaction = (run) => {
    const next = queue.then(() => transaction(run));
    queue = next.catch(() => {});
    return next;
  };
  return { sqlite, ...createAppleHarness(db, envOverrides) };
}

/* ==================== 1. verifyStoreKitJws 动态 EC P-256 证书链与全链有效期校验 ==================== */

test("verifyStoreKitJws：真实 EC P-256 三级证书链验签通过，篡改载荷/不受信任根/链断裂均拦截", () => {
  const chain = createTestCertChain();
  const now = new Date("2026-06-15T08:00:00.000Z");
  const payload = {
    transactionId: "2000001001",
    originalTransactionId: "2000001000",
    productId: "com.aigcwe.bodytrace.pro.yearly",
    bundleId: "com.aigcwe.bodytrace",
  };

  const jws = signStoreKitJws(payload, chain.leafPrivateKey, chain.x5c);
  const decoded = verifyStoreKitJws(jws, {
    now,
    allowedRootFingerprints: chain.allowedRootFingerprints,
  });
  assert.deepEqual(decoded, payload);

  // 未信任的根证书指纹必须拒绝
  assert.throws(
    () => verifyStoreKitJws(jws, { now, allowedRootFingerprints: new Set(["00:11:22"]) }),
    (err) => err instanceof EntitlementError && err.code === "UNTRUSTED_ROOT_CA",
  );

  // 篡改 Payload 后 ES256 验签必须失败
  const [h, , s] = jws.split(".");
  const tamperedPayload = Buffer.from(
    JSON.stringify({ ...payload, productId: "com.aigcwe.bodytrace.pro.lifetime" }),
  ).toString("base64url");
  assert.throws(
    () =>
      verifyStoreKitJws(`${h}.${tamperedPayload}.${s}`, {
        now,
        allowedRootFingerprints: chain.allowedRootFingerprints,
      }),
    (err) => err instanceof EntitlementError && err.code === "INVALID_JWS_SIGNATURE",
  );

  // 替换无关中间证书导致证书链签发关系断裂
  const otherChain = createTestCertChain();
  const brokenJws = signStoreKitJws(payload, chain.leafPrivateKey, [
    chain.leaf.base64,
    otherChain.intermediate.base64,
    chain.root.base64,
  ]);
  assert.throws(
    () =>
      verifyStoreKitJws(brokenJws, {
        now,
        allowedRootFingerprints: chain.allowedRootFingerprints,
      }),
    (err) => err instanceof EntitlementError && err.code === "INVALID_CERT_CHAIN",
  );
});

test("verifyStoreKitJws：对叶、中间、根三级证书逐一校验 validFrom <= now <= validTo", () => {
  const checkNow = new Date("2026-06-15T12:00:00.000Z");

  // 1) 叶证书已过期
  const expiredLeaf = createTestCertChain({
    leaf: {
      notBefore: new Date("2026-01-01T00:00:00.000Z"),
      notAfter: new Date("2026-06-01T00:00:00.000Z"),
    },
  });
  assert.throws(
    () =>
      verifyStoreKitJws(
        signStoreKitJws({ ok: 1 }, expiredLeaf.leafPrivateKey, expiredLeaf.x5c),
        { now: checkNow, allowedRootFingerprints: expiredLeaf.allowedRootFingerprints },
      ),
    (err) =>
      err instanceof EntitlementError &&
      err.code === "EXPIRED_SIGNING_CERT" &&
      err.message.includes("叶证书"),
  );

  // 2) 中间证书已过期（即使叶证书和根证书仍在有效期内，也必须拦截）
  const expiredInter = createTestCertChain({
    intermediate: {
      notBefore: new Date("2026-01-01T00:00:00.000Z"),
      notAfter: new Date("2026-06-10T00:00:00.000Z"),
    },
  });
  assert.throws(
    () =>
      verifyStoreKitJws(
        signStoreKitJws({ ok: 1 }, expiredInter.leafPrivateKey, expiredInter.x5c),
        { now: checkNow, allowedRootFingerprints: expiredInter.allowedRootFingerprints },
      ),
    (err) =>
      err instanceof EntitlementError &&
      err.code === "EXPIRED_SIGNING_CERT" &&
      err.message.includes("中间证书"),
  );

  // 3) 中间证书尚未生效（now < validFrom）
  const futureInter = createTestCertChain({
    intermediate: {
      notBefore: new Date("2026-07-01T00:00:00.000Z"),
      notAfter: new Date("2027-01-01T00:00:00.000Z"),
    },
  });
  assert.throws(
    () =>
      verifyStoreKitJws(
        signStoreKitJws({ ok: 1 }, futureInter.leafPrivateKey, futureInter.x5c),
        { now: checkNow, allowedRootFingerprints: futureInter.allowedRootFingerprints },
      ),
    (err) =>
      err instanceof EntitlementError &&
      err.code === "EXPIRED_SIGNING_CERT" &&
      err.message.includes("中间证书"),
  );

  // 4) 根证书已过期（即使叶与中间证书均在有效期内，也必须拦截）
  const expiredRoot = createTestCertChain({
    root: {
      notBefore: new Date("2025-01-01T00:00:00.000Z"),
      notAfter: new Date("2026-05-01T00:00:00.000Z"),
    },
  });
  assert.throws(
    () =>
      verifyStoreKitJws(
        signStoreKitJws({ ok: 1 }, expiredRoot.leafPrivateKey, expiredRoot.x5c),
        { now: checkNow, allowedRootFingerprints: expiredRoot.allowedRootFingerprints },
      ),
    (err) =>
      err instanceof EntitlementError &&
      err.code === "EXPIRED_SIGNING_CERT" &&
      err.message.includes("根证书"),
  );
});

/* ==================== 2. 商品映射、Schema 与纯辅助函数测试 ==================== */

test("mapAppleProductIdToPlan 与 appleVerifyInputSchema 覆盖正式商品 ID 与可选 signedRenewalInfo", () => {
  const prodEnv = {
    APPLE_PRODUCT_MONTHLY: "com.aigcwe.bodytrace.pro.monthly",
    APPLE_PRODUCT_YEARLY: "com.aigcwe.bodytrace.pro.yearly",
    APPLE_PRODUCT_LIFETIME: "com.aigcwe.bodytrace.pro.lifetime",
  };
  assert.equal(mapAppleProductIdToPlan("com.aigcwe.bodytrace.pro.monthly", prodEnv), "pro_monthly");
  assert.equal(mapAppleProductIdToPlan("com.aigcwe.bodytrace.pro.yearly", prodEnv), "pro_yearly");
  assert.equal(mapAppleProductIdToPlan("com.aigcwe.bodytrace.pro.lifetime", prodEnv), "pro_lifetime");
  assert.throws(
    () => mapAppleProductIdToPlan("com.aigcwe.bodytrace.pro.unknown", prodEnv),
    (err) => err instanceof EntitlementError && err.code === "UNKNOWN_PRODUCT_ID",
  );

  assert.equal(
    appleVerifyInputSchema.safeParse({
      signedTransactionInfo: "aaa.bbb.ccc",
      signedRenewalInfo: "ddd.eee.fff",
      productId: "com.aigcwe.bodytrace.pro.yearly",
    }).success,
    true,
  );
  assert.equal(
    appleVerifyInputSchema.safeParse({
      signedTransactionInfo: "aaa.bbb.ccc",
    }).success,
    true,
  );
  assert.equal(
    appleVerifyInputSchema.safeParse({
      signedTransactionInfo: "aaa.bbb.ccc",
      signedRenewalInfo: "short",
    }).success,
    false,
  );
});

test("商店证书用途、签署时刻、固定信任锚与签名环境独立校验", () => {
  const now = new Date("2026-06-15");
  for (const role of ["leaf", "intermediate"]) {
    const chain = createTestCertChain({ [role]: { signingPurpose: false } });
    const input = signStoreKitJws({ signedDate: now.getTime() }, chain.leafPrivateKey, chain.x5c);
    assert.throws(() => verifyStoreKitJws(input, { now, allowedRootFingerprints: chain.allowedRootFingerprints }),
      { code: "INVALID_STORE_SIGNING_CHAIN" });
  }
  const chain = createTestCertChain();
  const input = signStoreKitJws({ signedDate: now.getTime() }, chain.leafPrivateKey, chain.x5c);
  const options = { allowedRootFingerprints: chain.allowedRootFingerprints };
  assert.throws(() => verifyStoreKitJws(input, { now }), { code: "UNTRUSTED_ROOT_CA" });
  assert.throws(() => verifyStoreKitJws(input, { ...options, now: new Date("2026-05-01") }), { code: "INVALID_SIGNED_DATE" });
  assert.equal(verifyStoreKitJws(input, { ...options, now: new Date("2029-02-04") }).signedDate, now.getTime());
});

test("账号标识与 Swift、Flutter UUID v5 相同；商品、应用须精确匹配", () => {
  assert.equal(appleStore.appleAccountToken("  user-001\n"), "2830a552-dd94-5cdf-91fc-b9730eab1705");
  assert.equal(appleStore.appleAccountToken("你好🌿"), "5f306974-4b17-5875-a0e3-fd19d3e5d021");
  for (const id of ["com.bodytrace.pro.yearly", "other.monthly", "premium.forever", "lifetime", "annual"]) {
    assert.throws(() => mapAppleProductIdToPlan(id), { code: "UNKNOWN_PRODUCT_ID" });
  }
  assert.throws(() => assertAppleBundleIdMatch({}), { code: "BUNDLE_ID_MISMATCH" });
  assert.throws(() => assertAppleBundleIdMatch({ actualBundleId: "wrong", allowMissing: true }), { code: "BUNDLE_ID_MISMATCH" });
});

const day = 86_400_000;
const now = Date.now() - 1000;
const account = appleStore.appleAccountToken("user-a");
const bundle = "com.aigcwe.bodytrace";
const monthly = bundle + ".pro.monthly";

function scenario(t, environment = "Production") {
  const harness = createEntitlementServiceHarness(t, { APPLE_STORE_ENVIRONMENT: environment });
  const { service, sign, sqlite } = harness;
  const { tx, renew, refund, newTx, lifetimeTx } = appleFixtures("user-a", environment, "10001", now);
  const submit = (transaction = tx, renewal, user = "user-a", productId) =>
    service.verifyApplePurchaseForUser(user, "sid-" + user, {
      productId,
      signedTransactionInfo: sign(transaction),
      signedRenewalInfo: renewal && sign(renewal),
    });
  const notice = (kind, transaction, renewal, extra = {}) => sign({
    notificationUUID: crypto.randomUUID(), notificationType: kind, signedDate: now,
    data: { bundleId: bundle, environment, signedTransactionInfo: transaction && sign(transaction),
      signedRenewalInfo: renewal && sign(renewal) },
    ...extra,
  });
  const send = (...params) => service.handleAppleWebhookNotification(notice(...params));
  const member = async () => (await service.getEntitlementSnapshotForUser("user-a")).entitlement;
  const count = (table) => sqlite.prepare("SELECT count(*) AS n FROM bodytrace_" + table).get().n;
  return { ...harness, tx, renew, lifetimeTx, newTx, refund, submit, notice, send, member, count };
}

test("购买凭据须绑定本账号。先到者、未带账号、伪造商品、错误类型和未来支付一律拒绝", async (t) => {
  const { submit, tx, count, service, sign } = scenario(t);
  await assert.rejects(submit(tx, undefined, "user-b"), { httpStatus: 409 });
  const invalid = [
    [{ appAccountToken: undefined }, "INVALID_TX_PAYLOAD"],
    [{ bundleId: undefined }, "BUNDLE_ID_MISMATCH"],
    [{ bundleId: "com.other" }, "BUNDLE_ID_MISMATCH"],
    [{ productId: "x.monthly" }, "UNKNOWN_PRODUCT_ID"],
    [{ type: "Non-Consumable" }, "INVALID_TX_PAYLOAD"],
    [{ expiresDate: undefined }, "INVALID_TX_PAYLOAD"],
    [{ purchaseDate: now + day }, "INVALID_TX_PAYLOAD"],
    [{ originalTransactionId: "" }, "INVALID_TX_PAYLOAD"],
    [{ inAppOwnershipType: "FAMILY_SHARED" }, "INVALID_TX_PAYLOAD"],
  ];
  for (const [delta, code] of invalid) await assert.rejects(submit({ ...tx, ...delta }), { code });
  await assert.rejects(submit(tx, undefined, "user-a", monthly), { code: "PRODUCT_ID_MISMATCH" });
  await assert.rejects(service.verifyApplePurchaseForUser("user-a", "sid-user-a", {
    signedTransactionInfo: sign(tx).split(".").slice(0, 2).join(".") + ".invalid",
  }), { code: "INVALID_JWS_SIGNATURE" });
  assert.equal(count("apple_subscription"), 0);
  assert.equal(count("subscription_event"), 0);
  assert.equal((await submit({ ...tx, appAccountToken: account.toUpperCase() })).entitlement.isPro, true);
  await assert.rejects(submit({ ...tx, appAccountToken: appleStore.appleAccountToken("user-b") }, undefined, "user-b"),
    { code: "SUBSCRIPTION_BOUND_TO_OTHER_ACCOUNT" });
});

test("交易、续订、内外通知、数据库与服务五层必须同环境，禁止 Xcode 和配置错误", async (t) => {
  const { tx, renew, submit, send, sqlite, count, env } = scenario(t);
  delete env.APPLE_STORE_ENVIRONMENT;
  for (const other of ["Sandbox", "Xcode", "LocalTesting", "production"]) {
    await assert.rejects(submit({ ...tx, environment: other }), { code: "STORE_ENVIRONMENT_MISMATCH" });
    await assert.rejects(submit(tx, { ...renew, environment: other }), { code: "STORE_ENVIRONMENT_MISMATCH" });
    await assert.rejects(send("DID_RENEW", { ...tx, environment: other }), { code: "STORE_ENVIRONMENT_MISMATCH" });
    await assert.rejects(send("TEST", undefined, undefined, { data: { environment: other } }),
      { code: "STORE_ENVIRONMENT_MISMATCH" });
  }
  env.APPLE_STORE_ENVIRONMENT = "Xcode";
  await assert.rejects(submit(), { httpStatus: 503 });
  env.APPLE_STORE_ENVIRONMENT = "Sandbox";
  const sandbox = { ...tx, environment: "Sandbox" };
  await assert.rejects(submit(sandbox), { code: "STORE_LEDGER_UNAVAILABLE" });
  await assert.rejects(send("TEST", undefined, undefined, { data: undefined }), { code: "STORE_LEDGER_UNAVAILABLE" });
  assert.equal(count("subscription_event"), 0);
  sqlite.exec("UPDATE bodytrace_apple_store_ledger SET environment = 'Sandbox'");
  assert.equal((await submit(sandbox)).entitlement.isPro, true);
  await assert.rejects(submit(tx), { code: "STORE_ENVIRONMENT_MISMATCH" });
});

test("免费试用只认可 FREE_TRIAL，签名续期信息须一致且不能由过期版本重新开启", async (t) => {
  const { tx, renew, submit, send, member, sqlite, count } = scenario(t);
  for (const [delta, code] of [
    [{ originalTransactionId: "20002" }, "RENEWAL_ORIGINAL_TX_MISMATCH"],
    [{ productId: monthly }, "INVALID_RENEWAL_PAYLOAD"],
    [{ autoRenewStatus: 2 }, "INVALID_RENEWAL_PAYLOAD"],
    [{ appAccountToken: appleStore.appleAccountToken("user-b") }, "SUBSCRIPTION_BOUND_TO_OTHER_ACCOUNT"],
  ]) {
    await assert.rejects(submit(tx, { ...renew, ...delta }), { code });
    await assert.rejects(send("DID_RENEW", tx, { ...renew, ...delta }), { code });
  }
  const result = await submit({ ...tx, offerType: 1, offerDiscountType: "PAY_AS_YOU_GO" });
  assert.equal(result.entitlement.status, "active");
  assert.equal(result.entitlement.autoRenew, false);
  assert.equal(result.entitlement.autoRenewKnown, false);
  assert.equal((await member()).autoRenewKnown, false);
  assert.equal(sqlite.prepare("SELECT trial_used_at FROM bodytrace_user_entitlement").get().trial_used_at, null);
  const enabled = (await submit(tx, renew)).entitlement;
  assert.equal(enabled.autoRenew, true);
  assert.equal(enabled.autoRenewKnown, true);
  await send("DID_CHANGE_RENEWAL_STATUS", tx, { ...renew, signedDate: now, autoRenewStatus: 0 },
    { subtype: "AUTO_RENEW_DISABLED" });
  await submit(tx);
  await submit(tx, renew);
  const disabled = await member();
  assert.equal(disabled.autoRenew, false);
  assert.equal(disabled.autoRenewKnown, true);
  assert.equal(count("subscription_event"), 2);
  const second = scenario(t);
  assert.equal((await second.submit({ ...tx, offerDiscountType: "FREE_TRIAL" })).entitlement.status, "trialing");
  assert.ok(second.sqlite.prepare("SELECT trial_used_at FROM bodytrace_user_entitlement").get().trial_used_at);
});

test("续订状态只认当前账期的签名，新账期缺凭证时不沿用上期设置", async (t) => {
  const { tx, renew, submit, member, newTx, lifetimeTx } = scenario(t);
  assert.equal((await member()).autoRenewKnown, false);
  assert.equal((await submit(tx, renew)).entitlement.autoRenewKnown, true);
  const next = (await submit(newTx)).entitlement;
  assert.equal(next.isPro, true);
  assert.equal(next.autoRenewKnown, false);
  await submit(tx, renew);
  assert.equal((await member()).autoRenewKnown, false);
  const off = (await submit(newTx, { ...renew, autoRenewStatus: 0, signedDate: now })).entitlement;
  assert.equal(off.autoRenew, false);
  assert.equal(off.autoRenewKnown, true);
  const lifetime = (await submit(lifetimeTx)).entitlement;
  assert.equal(lifetime.plan, "pro_lifetime");
  assert.equal(lifetime.autoRenewKnown, false);
});

test("权益与签名链必须属于同一账号、订单、账期和来源，历史快照不猜测续订状态", async (t) => {
  const { tx, renew, submit, member, sqlite } = scenario(t);
  await submit(tx, renew);
  const cases = [
    "UPDATE bodytrace_apple_subscription SET user_id = 'user-b'",
    "UPDATE bodytrace_apple_subscription SET environment = 'Sandbox'",
    "UPDATE bodytrace_apple_subscription SET auto_renew = 0",
    "UPDATE bodytrace_apple_subscription SET renewal_signed_date = '2000-01-01'",
    "UPDATE bodytrace_user_entitlement SET external_sub_id = 'other'",
    "UPDATE bodytrace_user_entitlement SET source = 'admin_grant'",
    "UPDATE bodytrace_user_entitlement SET current_period_end = '2099-01-01'",
    "DELETE FROM bodytrace_apple_subscription",
  ];
  for (const mutation of cases) {
    sqlite.exec("SAVEPOINT fixture");
    sqlite.exec(mutation);
    const snapshot = await member();
    assert.equal(snapshot.isPro, true, mutation);
    assert.equal(snapshot.autoRenewKnown, false, mutation);
    sqlite.exec("ROLLBACK TO fixture; RELEASE fixture");
  }
  assert.equal((await member()).autoRenewKnown, true);
  sqlite.exec(`UPDATE bodytrace_apple_subscription SET current_period_end = '2000-01-01';
    UPDATE bodytrace_user_entitlement SET current_period_end = '2000-01-01'`);
  const expired = await member();
  assert.equal(expired.isPro, false);
  assert.equal(expired.autoRenewKnown, false);
});

test("Webhook 外层、内层交易与续订分别验签；TEST、未知事件不产生权益", async (t) => {
  const { send, tx, sign, service, count } = scenario(t);
  for (const data of [{}, { bundleId: "wrong.id" }]) {
    await assert.rejects(send("DID_RENEW", tx, undefined, { data }), { code: "BUNDLE_ID_MISMATCH" });
  }
  await assert.rejects(send("TEST", undefined, undefined, { data: { bundleId: "wrong" } }), { code: "BUNDLE_ID_MISMATCH" });
  await assert.rejects(send("DID_RENEW", { ...tx, bundleId: undefined }), { code: "BUNDLE_ID_MISMATCH" });
  await assert.rejects(send("DID_RENEW", undefined), { code: "INVALID_APPLE_NOTIFICATION" });
  await assert.rejects(send("REFUND", tx), { code: "INVALID_REVOCATION" });
  const data = { bundleId: bundle, environment: "Production", signedTransactionInfo: sign(tx) };
  for (const field of ["signedTransactionInfo", "signedRenewalInfo"]) {
    await assert.rejects(send("DID_RENEW", tx, undefined, { data: { ...data, [field]: "tampered.bad.signature" } }));
  }
  await assert.rejects(service.handleAppleWebhookNotification("tampered.bad.signature"));
  assert.equal(count("subscription_event"), 0);
  assert.equal((await send("TEST", undefined, undefined, { data: undefined })).ok, true);
  assert.equal((await send("UNSUPPORTED", tx)).ok, true);
  assert.equal(count("apple_subscription"), 0);
  assert.equal(count("user_entitlement"), 0);
});

test("先到通知暂存不发放，首次本人验签后才对账；先到退款拒绝旧购买重放", async (t) => {
  for (const kind of ["SUBSCRIBED", "REFUND"]) {
    const { submit, tx, refund, send, sqlite, count, member } = scenario(t);
    const refunded = kind === "REFUND";
    await send(kind, refunded ? refund : tx);
    assert.equal(count("user_entitlement"), 0);
    assert.equal(sqlite.prepare("SELECT user_id FROM bodytrace_apple_subscription").get().user_id, null);
    await assert.rejects(submit(tx, undefined, "user-b"), { httpStatus: 409 });
    await submit(tx);
    assert.equal((await member()).isPro, !refunded);
    assert.equal((await member()).status, refunded ? "revoked" : "active");
    assert.equal(sqlite.prepare("SELECT user_id FROM bodytrace_apple_subscription").get().user_id, "user-a");
  }
});

test("同一退款交易无论先后到达都保留撤权；两次相同通知只入账一次", async (t) => {
  for (const order of ["first", "last"]) {
    const { tx, notice, submit, service, member, refund, count } = scenario(t);
    const signed = notice("REFUND", refund);
    const revoke = () => service.handleAppleWebhookNotification(signed);
    await Promise.all(order === "first" ? [revoke(), submit(tx)] : [submit(tx), revoke()]);
    assert.equal((await revoke()).duplicate, true);
    const newerCopy = { ...tx, signedDate: now };
    await submit(newerCopy);
    assert.equal(count("subscription_event"), 2);
    assert.equal((await member()).status, "revoked");
    assert.equal((await member()).isPro, false);
    assert.equal((await member()).autoRenew, false);
  }
});

test("续期后拒绝旧交易、旧退款、旧到期，即使旧交易重新签名也不能夺回当前周期", async (t) => {
  const { submit, tx, newTx, send, member, refund, renew, sqlite } = scenario(t);
  await submit(tx);
  await send("DID_RENEW", newTx, { ...renew, signedDate: now });
  await submit({ ...tx, signedDate: now });
  await send("EXPIRED", tx);
  await send("REFUND", refund);
  await submit(refund);
  const history = sqlite.prepare("SELECT transaction_id FROM bodytrace_apple_subscription").get();
  assert.equal(history.transaction_id, newTx.transactionId);
  assert.equal((await member()).autoRenew, true);
  assert.equal((await member()).expiresAt, new Date(newTx.expiresDate).toISOString());
  assert.equal((await member()).status, "active");
  await assert.rejects(submit({ ...newTx, expiresDate: newTx.expiresDate + 1 }), { code: "APPLE_TRANSACTION_MISMATCH" });
});

test("年费退款后可改购较短月费，同原单与不同原单均防止回放", async (t) => {
  for (const original of ["10001", "20001"]) {
    const { submit, tx, send, refund, member, newTx } = scenario(t);
    const recent = { ...newTx, originalTransactionId: original, productId: monthly, expiresDate: now + 28 * day };
    await submit(tx);
    if (original === tx.originalTransactionId) {
      await assert.rejects(submit(recent), { code: "APPLE_REPLACEMENT_PENDING", httpStatus: 503 });
    } else {
      await submit(recent);
    }
    assert.equal((await member()).plan, "pro_yearly");
    await send("REFUND", refund);
    await submit(recent);
    assert.equal((await member()).plan, "pro_monthly");
    await send("REFUND", refund);
    await submit(tx);
    assert.equal((await member()).status, "active");
    assert.equal((await member()).expiresAt, new Date(recent.expiresDate).toISOString());
  }
});

test("旧跨链长账期及退款前购买的交易不能覆盖新月费或复活撤销订阅", async (t) => {
  const { submit, tx, send, refund, member, newTx } = scenario(t);
  const recent = { ...newTx, originalTransactionId: "20001", productId: monthly, expiresDate: now + 28 * day };
  await submit(recent);
  await submit(tx);
  assert.equal((await member()).plan, "pro_monthly");
  await send("REFUND", { ...recent, revocationDate: now });
  await submit(tx);
  await submit(refund);
  assert.equal((await member()).status, "revoked");
  assert.equal((await member()).plan, "pro_monthly");
});

test("终身版忽略周期到期及退款，只接受本单撤销及撤销后真正的新购", async (t) => {
  const { submit, send, member, tx, refund, lifetimeTx } = scenario(t);
  await submit(lifetimeTx);
  await send("EXPIRED", tx);
  await send("REFUND", refund);
  assert.equal((await member()).plan, "pro_lifetime");
  assert.equal((await member()).status, "active");
  await send("REVOKE", { ...lifetimeTx, revocationDate: now - 2 * day });
  await submit(lifetimeTx);
  assert.equal((await member()).status, "revoked");
  await submit({ ...lifetimeTx, transactionId: "90002", purchaseDate: now - day, signedDate: now });
  assert.equal((await member()).isPro, true);
  assert.equal((await member()).plan, "pro_lifetime");
});

test("现有兑换码顺延不被旧退款冲掉，超过顺延日期的新续期入账且能正常撤销", async (t) => {
  const { submit, tx, send, member, sqlite, service, newTx, renew } = scenario(t);
  await submit(tx);
  sqlite.exec(`INSERT INTO bodytrace_promo_code(code, grant_plan, duration_days, max_redemptions, redeemed_count)
    VALUES ('BT-EXTEND-30', 'pro_monthly', 30, 10, 0)`);
  await service.redeemPromoCodeForUser("user-a", "BT-EXTEND-30");
  await submit(tx);
  assert.equal((await member()).source, "promo_code");
  const longer = { ...newTx, expiresDate: now + 700 * day };
  await send("DID_RENEW", longer, { ...renew, signedDate: now });
  assert.equal((await member()).autoRenew, true);
  assert.equal((await member()).source, "app_store");
  await send("REFUND", { ...longer, revocationDate: now });
  assert.equal((await member()).isPro, false);
});

test("宽限期必须由同一订阅的已签名续订时限证明，同一条旧回执不能抹掉宽限期", async (t) => {
  const { submit, tx, send, member, renew } = scenario(t);
  const ending = { ...tx, expiresDate: now - day };
  await submit(ending);
  assert.equal((await member()).isPro, false);
  await send("DID_FAIL_TO_RENEW", ending, { ...renew, signedDate: now, gracePeriodExpiresDate: now + day },
    { subtype: "GRACE_PERIOD" });
  await submit(ending);
  assert.equal((await member()).status, "grace_period");
  assert.equal((await member()).expiresAt, new Date(now + day).toISOString());
});

test("无交易链的老权益不接受较早凭据、无关退款或重复激活", async (t) => {
  const { submit, tx, member, sqlite, refund } = scenario(t);
  const end = new Date(now + 500 * day).toISOString().replace("T", " ").replace("Z", "");
  const updated = new Date(now).toISOString().replace("T", " ").replace("Z", "");
  sqlite.prepare(`INSERT INTO bodytrace_user_entitlement
    (user_id, source, plan, status, external_sub_id, current_period_end, auto_renew, updated_at)
    VALUES ('user-a', 'app_store', 'pro_yearly', 'active', '10001', ?, 1, ?)`).run(end, updated);
  await submit(tx);
  await submit(refund);
  assert.equal((await member()).status, "active");
  assert.equal((await member()).expiresAt, new Date(now + 500 * day).toISOString());
  sqlite.exec("UPDATE bodytrace_user_entitlement SET status = 'revoked', auto_renew = 0");
  await submit(tx);
  assert.equal((await member()).isPro, false);
});

test("交易请求体按实收字节设限，伪造较小 Content-Length 和分块发送均不能绕过", async () => {
  const read = (body, headers) => appleStore.readAppleRequest(new Request("https://example.invalid/", {
    method: "POST", body, headers,
  }));
  assert.deepEqual(await read('{"signedPayload":"local"}'), { signedPayload: "local" });
  assert.equal(await read("{"), null);
  const body = "x".repeat(300 * 1024);
  assert.equal((await read(body)).status, 413);
  assert.equal((await read(body, { "content-length": "1" })).status, 413);
  assert.equal((await read("{}", { "content-length": "500000" })).status, 413);
});

test("旧交易号不得改变原始订单归属，遗留退款流水不能被同一活跃凭证复活", async (t) => {
  const { submit, tx, sqlite, count } = scenario(t);
  await submit(tx);
  await assert.rejects(submit({ ...tx, originalTransactionId: "10101" }), { httpStatus: 409 });
  assert.equal(count("apple_subscription"), 1);
  const older = scenario(t);
  older.sqlite.prepare(`INSERT INTO bodytrace_subscription_event
      (id, user_id, source, external_event_id, event_type, raw_summary)
      VALUES ('old', 'user-a', 'app_store', 'apple_tx:10001', 'REFUND', ?)`)
    .run(JSON.stringify({ originalTransactionId: tx.originalTransactionId, environment: "Production" }));
  assert.equal((await older.submit(tx)).entitlement.isPro, false);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM bodytrace_subscription_event").get().n, 1);
});

const databaseTime = (time) => new Date(time).toISOString().slice(0, -1).replace("T", " ");

test("管理员保留 app_store 来源撤权后，客户端和通知都不能恢复旧单，真正新购可用", async (t) => {
  const { submit, sqlite, member, lifetimeTx, newTx, send } = scenario(t);
  await submit(lifetimeTx);
  const when = databaseTime(now - 3 * day);
  sqlite.prepare("UPDATE bodytrace_user_entitlement SET status = 'revoked', auto_renew = 0, updated_at = ?").run(when);
  sqlite.prepare(`INSERT INTO bodytrace_subscription_event
      (id, user_id, source, external_event_id, event_type, created_at)
      VALUES ('test', 'user-a', 'admin_grant', 'admin_revoke:old', 'ADMIN_REVOKE', ?)`).run(when);
  await submit(lifetimeTx);
  await send("ONE_TIME_CHARGE", lifetimeTx);
  assert.equal((await member()).status, "revoked");
  await submit(newTx);
  assert.equal((await member()).status, "active");
  assert.equal((await member()).plan, "pro_yearly");
  await submit(lifetimeTx);
  assert.equal((await member()).plan, "pro_yearly");
});

test("旧版 apple_notif 退款流水只读核查，跨链、未绑定和后续通知都不能重放终身交易", async (t) => {
  for (const owner of [null, "user-a"]) {
    const { submit, sqlite, member, tx, lifetimeTx, send } = scenario(t);
    await submit(tx);
    const summary = JSON.stringify({
      originalTransactionId: lifetimeTx.originalTransactionId,
      transactionId: lifetimeTx.transactionId,
      notificationType: "REFUND",
      productId: lifetimeTx.productId,
    });
    sqlite.prepare(`INSERT INTO bodytrace_subscription_event
      (id, user_id, source, external_event_id, event_type, raw_summary)
      VALUES ('historical', ?, 'app_store', 'apple_notif:old', 'REFUND', ?)`).run(owner, summary);
    await send("ONE_TIME_CHARGE", lifetimeTx);
    await submit(lifetimeTx);
    assert.equal((await member()).plan, "pro_yearly");
    assert.equal(sqlite.prepare("SELECT raw_summary FROM bodytrace_subscription_event WHERE id = 'historical'").get().raw_summary, summary);
    const repurchased = { ...lifetimeTx, transactionId: "90002", purchaseDate: now - day, signedDate: now };
    await submit(repurchased);
    assert.equal((await member()).plan, "pro_lifetime");
    await submit(lifetimeTx);
    assert.equal(sqlite.prepare("SELECT transaction_id FROM bodytrace_apple_subscription WHERE plan = 'pro_lifetime'").get().transaction_id, "90002");
  }
});

test("同原单月费通知先于年费退款时回滚并要求重试，同一 UUID 在退款后能顺利补入", async (t) => {
  const { submit, tx, refund, newTx, service, member, notice, send, count } = scenario(t);
  await submit(tx);
  const replacement = { ...newTx, productId: monthly, expiresDate: now + 28 * day };
  const pending = notice("SUBSCRIBED", replacement);
  await assert.rejects(service.handleAppleWebhookNotification(pending), { httpStatus: 503, code: "APPLE_REPLACEMENT_PENDING" });
  assert.equal(count("subscription_event"), 1);
  await send("REFUND", refund);
  assert.equal((await member()).status, "revoked");
  await service.handleAppleWebhookNotification(pending);
  assert.equal((await member()).plan, "pro_monthly");
  assert.equal((await service.handleAppleWebhookNotification(pending)).duplicate, true);
  await send("REVOKE", refund);
  assert.equal((await member()).status, "active");
});

test("不同原单月费改购先到时须本人验签认领，已认领的月费在退款到达时自动重算", async (t) => {
  for (const claimed of [true, false]) {
    const { submit, tx, refund, newTx, member, send } = scenario(t);
    await submit(tx);
    const replacement = { ...newTx, originalTransactionId: "20001", productId: monthly, expiresDate: now + 28 * day };
    await send("SUBSCRIBED", replacement);
    if (claimed) await submit(replacement);
    assert.equal((await member()).plan, "pro_yearly");
    await send("REFUND", refund);
    assert.equal((await member()).isPro, claimed);
    if (!claimed) await submit(replacement);
    await submit(tx);
    assert.equal((await member()).plan, "pro_monthly");
    assert.equal((await member()).status, "active");
  }
});

test("旧版提前续费扣款不抢占未结束账期，到期后同通知可重试，旧购买或其他原单不能冒领", async (t) => {
  const { submit, sqlite, member, tx, notice, service } = scenario(t);
  sqlite.prepare(`INSERT INTO bodytrace_user_entitlement
      (user_id, source, plan, status, external_sub_id, current_period_end, auto_renew, updated_at)
      VALUES ('user-a', 'app_store', 'pro_yearly', 'active', '10001', ?, 1, ?)`)
    .run(databaseTime(now + day), databaseTime(now - 360 * day));
  const renewal = { ...tx, purchaseDate: now - day - 3600000, transactionId: "10002" };
  const pending = notice("DID_RENEW", renewal);
  await assert.rejects(service.handleAppleWebhookNotification(pending), { httpStatus: 503, code: "APPLE_RENEWAL_PENDING" });
  sqlite.prepare("UPDATE bodytrace_user_entitlement SET current_period_end = ?").run(databaseTime(now - day));
  await submit({ ...renewal, originalTransactionId: "20001", transactionId: "20001" });
  assert.equal((await member()).isPro, false);
  await submit({ ...renewal, purchaseDate: now - 361 * day, transactionId: "9999" });
  assert.equal((await member()).isPro, false);
  await service.handleAppleWebhookNotification(pending);
  assert.equal((await member()).isPro, true);
  assert.equal((await member()).expiresAt, new Date(renewal.expiresDate).toISOString());
});

test("退出、错用其他账号会话或进入注销冷静期后拒绝补单，合法的退款通知仍生效", async (t) => {
  const { tx, submit, send, service, sign, sqlite, count, refund, member } = scenario(t);
  const invalid = { code: "SESSION_EXPIRED", httpStatus: 401 };
  await assert.rejects(service.verifyApplePurchaseForUser("user-a", "sid-user-b", {
    signedTransactionInfo: sign(tx),
  }), invalid);
  sqlite.exec("UPDATE bodytrace_session SET expires_at = '2010-01-01' WHERE user_id = 'user-a'");
  await assert.rejects(submit(), invalid);
  assert.equal(count("subscription_event"), 0);
  sqlite.exec("UPDATE bodytrace_session SET expires_at = '2099-12-31' WHERE user_id = 'user-a'");
  assert.equal((await submit()).appleTransaction.recorded, true);
  sqlite.exec("UPDATE bodytrace_user SET deletion_requested_at = '2026-01-01' WHERE id = 'user-a'");
  await assert.rejects(submit(), invalid);
  await send("REFUND", refund);
  assert.equal((await member()).status, "revoked");
});

test("旧年费期间独立购买终身版，通知先到或未到均可认领，回执只确认本单", async (t) => {
  for (const noticeFirst of [false, true]) {
    const { sqlite, lifetimeTx, submit, tx, send, member, count } = scenario(t);
    sqlite.prepare(`INSERT INTO bodytrace_user_entitlement
        (user_id, source, plan, status, external_sub_id, current_period_end, auto_renew, updated_at)
        VALUES ('user-a', 'app_store', 'pro_yearly', 'active', '10001', ?, 1, ?)`)
      .run(databaseTime(tx.expiresDate), databaseTime(now - 56 * day));
    if (noticeFirst) await send("ONE_TIME_CHARGE", lifetimeTx);
    assert.equal((await member()).plan, "pro_yearly");
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await submit(lifetimeTx);
      assert.equal(result.entitlement.plan, "pro_lifetime");
      assert.deepEqual({ ...result.appleTransaction }, {
        transactionId: lifetimeTx.transactionId, originalTransactionId: lifetimeTx.originalTransactionId,
        productId: lifetimeTx.productId, environment: "Production", revoked: false, recorded: true,
      });
      assert.equal(count("apple_subscription"), 1);
      assert.equal(sqlite.prepare("SELECT user_id FROM bodytrace_apple_subscription").get().user_id, "user-a");
    }
    await submit(tx);
    const refund = { ...lifetimeTx, revocationDate: now, signedDate: now };
    const result = await submit(refund);
    assert.equal(result.entitlement.plan, "pro_yearly");
    assert.equal(result.appleTransaction.recorded, true);
    assert.equal(result.appleTransaction.revoked, true);
    assert.equal((await submit(refund)).appleTransaction.recorded, true);
    assert.equal((await submit(lifetimeTx)).appleTransaction.recorded, false);
  }
});

test("旧终身会员仍要入账独立的周期单，买断撤销后回落有效周期，覆盖掉的旧账期不确认", async (t) => {
  const { sqlite, submit, lifetimeTx, newTx, tx } = scenario(t);
  sqlite.prepare(`INSERT INTO bodytrace_user_entitlement
      (user_id, source, plan, status, external_sub_id, auto_renew, updated_at)
      VALUES ('user-a', 'app_store', 'pro_lifetime', 'active', ?, 0, ?)`)
    .run(lifetimeTx.originalTransactionId, databaseTime(now - 56 * day));
  const first = await submit(tx);
  assert.equal(first.entitlement.plan, "pro_lifetime");
  assert.equal(first.appleTransaction.recorded, true);
  assert.equal((await submit(newTx)).appleTransaction.recorded, true);
  assert.equal((await submit(tx)).appleTransaction.recorded, false);
  const refund = await submit({ ...lifetimeTx, revocationDate: now, signedDate: now });
  assert.equal(refund.appleTransaction.recorded, true);
  assert.equal(refund.entitlement.plan, "pro_yearly");
  assert.equal(refund.entitlement.expiresAt, new Date(newTx.expiresDate).toISOString());
});

test("验签 HTTP 入口禁止以成功状态返回未确认订单，旧端不会因现有会员提前完结", async (t) => {
  const { service, sign, tx, refund, newTx, send, member } = scenario(t);
  const post = appleVerifyRequest(service);
  const accepted = await post(sign(tx));
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).appleTransaction.recorded, true);
  await send("REFUND", refund);
  for (const submitted of [tx, newTx, tx]) {
    const response = await post(sign(submitted));
    const body = await response.json();
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    if (submitted === newTx) {
      assert.equal(response.status, 200);
      assert.equal(body.appleTransaction.transactionId, newTx.transactionId);
      assert.equal(body.appleTransaction.recorded, true);
    } else {
      assert.equal(response.status, 422);
      assert.equal(body.code, "APPLE_TRANSACTION_NOT_RECORDED");
      assert.equal(body.entitlement, undefined);
    }
  }
  assert.equal((await member()).isPro, true);
});

function sandboxRequests(t) {
  const fixture = scenario(t);
  const { service, sign } = fixture;
  const sandbox = appleFixtures("user-a", "Sandbox", "10001", now);
  const proof = { receiptType: "Sandbox", receiptCreationDate: now, bundleId: bundle };
  const headers = { Authorization: "Bearer fixture", "X-BodyTrace-App-Transaction": sign(proof) };
  const get = appleEntitlementRequest(service);
  const verify = appleVerifyRequest(service);
  return { ...fixture, sandbox, headers, get, verify, proof };
}

test("正式服务使用有效沙盒 AppTransaction 读取与入账。凭据、会话、交易、续订任一错误均不能回退", async (t) => {
  const { sandbox, headers, get, verify, proof, sign, tx, renew, count, service, env } = sandboxRequests(t);
  const key = "X-BodyTrace-App-Transaction";
  assert.equal((await (await get(headers)).json()).storeEnvironment, "Sandbox");
  assert.equal((await (await get({ "X-Store-Environment": "Sandbox" })).json()).storeEnvironment, "Production");
  for (const invalid of [
    { [key]: headers[key] }, { ...headers, Cookie: "session=fixture" }, { ...headers, [key]: "" },
    { ...headers, [key]: "Sandbox" }, { ...headers, [key]: sign(sandbox.tx) },
    { ...headers, [key]: sign({ ...proof, receiptType: "Production" }) },
    { ...headers, [key]: sign({ ...proof, receiptType: "Xcode" }) },
    { ...headers, [key]: sign({ ...proof, bundleId: "com.other" }) },
    { ...headers, [key]: sign({ ...proof, receiptCreationDate: undefined, signedDate: now }) },
    { ...headers, [key]: sign({ ...proof, receiptCreationDate: now + day, signedDate: now }) },
    { ...headers, [key]: sign({ ...proof, receiptCreationDate: 1 }) },
    { ...headers, [key]: headers[key].slice(0, -2) + "xx" },
  ]) {
    const response = await get(invalid);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    assert.equal((await verify(sign(sandbox.tx), invalid)).status, 400);
  }
  assert.equal((await verify(sign(sandbox.tx))).status, 400);
  assert.equal((await verify(sign(tx), headers)).status, 400);
  assert.equal((await verify(sign(sandbox.tx), headers, sign(renew))).status, 400);
  assert.equal((await verify(sign({ ...sandbox.tx, appAccountToken: appleStore.appleAccountToken("user-b") }), headers)).status, 409);
  assert.equal(count("subscription_event"), 0);
  assert.equal(count("sandbox_subscription_event"), 0);
  env.APPLE_STORE_ENVIRONMENT = "Sandbox";
  await assert.rejects(service.resolveUserEntitlement("user-a"), { code: "STORE_LEDGER_UNAVAILABLE" });
  assert.equal((await get(headers)).status, 503);
});

test("同用户、同交易号、同通知号可在两套账本独立认领、恢复和退款，沙盒不占用正式会员或审计流水", async (t) => {
  const { sandbox, headers, get, verify, sign, tx, renew, count, service, refund } = sandboxRequests(t);
  const read = async (context) => {
    const response = await get(context);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "private, no-store");
    return response.json();
  };
  for (let i = 0; i < 2; ++i) {
    const result = await verify(sign(sandbox.tx), headers, sign(sandbox.renew));
    assert.equal(result.status, 200);
    const snapshot = await result.json();
    assert.equal(snapshot.storeEnvironment, "Sandbox");
    assert.equal(snapshot.appleTransaction.environment, "Sandbox");
    assert.equal(snapshot.appleTransaction.recorded, true);
    assert.equal(snapshot.entitlement.autoRenew, true);
    assert.equal(snapshot.entitlement.autoRenewKnown, true);
    assert.equal(snapshot.quotas.vision.dailyLimit, 80);
  }
  assert.equal(count("sandbox_subscription_event"), 1);
  assert.equal(count("sandbox_apple_subscription"), 1);
  assert.equal(count("subscription_event"), 0);
  assert.equal(count("user_entitlement"), 0);
  assert.equal((await read()).entitlement.isPro, false);
  assert.equal((await read(headers)).entitlement.isPro, true);
  assert.equal((await service.resolveUserEntitlement("user-b", "Sandbox")).isPro, false);
  assert.equal((await verify(sign(tx))).status, 200);
  assert.equal((await read()).entitlement.autoRenewKnown, false);
  assert.equal((await read(headers)).entitlement.autoRenewKnown, true);
  assert.equal((await verify(sign(tx), undefined, sign(renew))).status, 200);
  const production = await read();
  assert.equal(production.storeEnvironment, "Production");
  assert.equal(production.entitlement.isPro, true);
  assert.equal(production.entitlement.autoRenewKnown, true);
  assert.deepEqual(production.quotas, (await read(headers)).quotas);
  const notificationUUID = crypto.randomUUID();
  const notice = (item, environment) => sign({
    notificationType: "REFUND", notificationUUID, signedDate: now,
    data: { bundleId: bundle, environment, signedTransactionInfo: sign(item) },
  });
  await assert.rejects(service.handleAppleWebhookNotification(notice(refund, "Sandbox")), { code: "STORE_ENVIRONMENT_MISMATCH" });
  for (const item of [sandbox.refund, refund]) {
    const payload = notice(item, item.environment);
    assert.equal((await service.handleAppleWebhookNotification(payload)).duplicate, undefined);
    assert.equal((await service.handleAppleWebhookNotification(payload)).duplicate, true);
    if (item.environment === "Sandbox") {
      assert.deepEqual(await read(), production);
      assert.equal((await read(headers)).entitlement.status, "revoked");
      assert.equal((await verify(sign(sandbox.tx), headers)).status, 422);
    }
  }
  assert.equal((await read()).entitlement.status, "revoked");
  assert.equal(count("subscription_event"), 2);
  assert.equal(count("sandbox_subscription_event"), 2);
});

test("沙盒通知先到再由用户认领，后续续期与终身交易均留在沙盒", async (t) => {
  const { sandbox, headers, get, verify, sign, service, count } = sandboxRequests(t);
  const notify = (item, kind) => service.handleAppleWebhookNotification(sign({
    notificationType: kind, notificationUUID: crypto.randomUUID(), signedDate: now,
    data: { bundleId: bundle, environment: "Sandbox", signedTransactionInfo: sign(item) },
  }));
  await notify(sandbox.tx, "SUBSCRIBED");
  assert.equal(count("sandbox_user_entitlement"), 0);
  assert.equal((await verify(sign(sandbox.tx), headers)).status, 200);
  await notify(sandbox.newTx, "DID_RENEW");
  const active = await (await get(headers)).json();
  assert.equal(active.entitlement.expiresAt, new Date(sandbox.newTx.expiresDate).toISOString());
  assert.equal((await verify(sign(sandbox.tx), headers)).status, 422);
  assert.equal((await verify(sign(sandbox.lifetimeTx), headers)).status, 200);
  assert.equal((await (await get(headers)).json()).entitlement.plan, "pro_lifetime");
  assert.equal((await (await get()).json()).entitlement.isPro, false);
  assert.equal(count("apple_subscription"), 0);
});

function recoveryScenario(t, ledger = "primary") {
  const base = scenario(t);
  const { sign, service, sqlite } = base;
  const environment = ledger === "primary" ? "Production" : "Sandbox";
  const prefix = ledger === "primary" ? "bodytrace_" : "bodytrace_sandbox_";
  const appTransactionId = "712345678910001";
  const proof = { receiptType: environment, receiptCreationDate: now, bundleId: bundle, appTransactionId };
  const owned = item => ({ ...item, appTransactionId, environment, inAppOwnershipType: "PURCHASED" });
  const claim = (item, user = "user-b", app = proof) => service.verifyApplePurchaseForUser(
    user, "sid-" + user,
    { signedTransactionInfo: sign(item), ...app && { restoreAfterDeletion: true, signedAppTransaction: sign(app) } },
    environment,
  );
  const send = (kind, item) => service.handleAppleWebhookNotification(sign({
    notificationUUID: crypto.randomUUID(), notificationType: kind, signedDate: now,
    data: { bundleId: bundle, environment, signedTransactionInfo: sign(item) },
  }));
  const detach = (user = "user-a", at = now - 60_000) => {
    // 模拟注销事务已提交，独立 MySQL 测试另覆盖服务层与外键联动。
    sqlite.prepare("UPDATE " + prefix + "apple_subscription SET user_id=NULL, detached_at=? WHERE user_id=?")
      .run(databaseTime(at), user);
    sqlite.prepare("UPDATE " + prefix + "subscription_event SET user_id=NULL WHERE user_id=?").run(user);
    sqlite.prepare("DELETE FROM " + prefix + "user_entitlement WHERE user_id=?").run(user);
  };
  const snapshot = user => service.getEntitlementSnapshotForUser(user, environment);
  return { ...base, claim, proof, owned, send, detach, snapshot, prefix };
}

test("只有已删除的账号才允许凭 Apple 双签名恢复，未认领、冷静期、跨商店和失效凭证均被拒绝", async t => {
  const { owned, tx, claim, proof, detach, snapshot, sqlite, send, service, sign } = recoveryScenario(t);
  const item = owned(tx);
  await send("SUBSCRIBED", item);
  await assert.rejects(claim(item), { httpStatus: 409 });
  await claim(item, "user-a", null);
  await assert.rejects(claim(item), { httpStatus: 409 });
  sqlite.exec("UPDATE bodytrace_user SET deletion_requested_at='2026-01-01' WHERE id='user-a'");
  await assert.rejects(claim(item), { httpStatus: 409 });
  detach();
  await assert.rejects(claim(item, "user-b", null), { httpStatus: 409 });
  for (const change of [
    { appTransactionId: undefined }, { appTransactionId: "other" }, { receiptCreationDate: now - 60_000 },
    { receiptCreationDate: now - day }, { receiptCreationDate: Date.now() + 120_000 },
  ]) {
    await assert.rejects(claim(item, "user-b", { ...proof, ...change }), { code: "APPLE_RESTORE_PROOF_REQUIRED" });
  }
  await assert.rejects(claim({ ...item, appTransactionId: undefined }), { code: "APPLE_RESTORE_PROOF_REQUIRED" });
  await assert.rejects(claim({ ...item, inAppOwnershipType: "FAMILY_SHARED" }), { code: "INVALID_TX_PAYLOAD" });
  await assert.rejects(claim({ ...item, isUpgraded: true }), { code: "APPLE_RESTORE_NOT_ACTIVE" });
  await assert.rejects(claim({ ...item, expiresDate: now - day }), { code: "APPLE_RESTORE_NOT_ACTIVE" });
  await assert.rejects(claim(item, "user-b", { ...proof, receiptType: "Sandbox" }), { code: "STORE_ENVIRONMENT_MISMATCH" });
  await assert.rejects(claim(item, "user-b", { ...proof, bundleId: "other" }), { code: "BUNDLE_ID_MISMATCH" });
  await assert.rejects(service.verifyApplePurchaseForUser("user-b", "sid-user-b", {
    restoreAfterDeletion: true, signedTransactionInfo: sign(item), signedAppTransaction: sign(proof).slice(0, -2) + "xx",
  }), { httpStatus: 400 });
  assert.equal((await snapshot("user-b")).entitlement.isPro, false);
  assert.equal(sqlite.prepare("SELECT user_id FROM bodytrace_apple_subscription").get().user_id, null);
});

for (const ledger of ["primary", "sandbox"]) {
  test(ledger + " 解绑后续订、终身买断、退款、重装补单及第二次注销互相隔离", async t => {
    const { claim, owned, tx, newTx, lifetimeTx, detach, snapshot, send, proof, service, sqlite } = recoveryScenario(t, ledger);
    const initial = owned(tx);
    const latest = owned(newTx);
    const lifetime = owned(lifetimeTx);
    for (const item of [initial, lifetime]) await claim(item, "user-a", null);
    detach();
    await send("DID_RENEW", latest);
    await assert.rejects(claim(initial), { code: "APPLE_RESTORE_NOT_ACTIVE" });
    const result = await claim(latest);
    assert.equal(result.appleTransaction.recorded, true);
    assert.equal(result.entitlement.isPro, true);
    assert.deepEqual([...result.restoredOriginalTransactionIds], [tx.originalTransactionId]);
    assert.equal((await claim(latest, "user-b", null)).appleTransaction.recorded, true);
    assert.equal((await claim(lifetime)).entitlement.plan, "pro_lifetime");
    await assert.rejects(claim(lifetime, "user-a"), { httpStatus: 409 });
    assert.deepEqual([...(await snapshot("user-a")).restoredOriginalTransactionIds], []);
    const other = await service.getEntitlementSnapshotForUser("user-b", ledger === "primary" ? "Sandbox" : "Production");
    assert.equal(other.entitlement.isPro, false);
    assert.deepEqual([...other.restoredOriginalTransactionIds], []);
    const refunded = { ...lifetime, signedDate: now, revocationDate: now };
    await send("REFUND", refunded);
    assert.equal((await snapshot("user-b")).entitlement.plan, "pro_yearly");
    const refundReceipt = await claim(refunded, "user-b", null);
    assert.equal(refundReceipt.appleTransaction.recorded, true);
    assert.equal(refundReceipt.appleTransaction.revoked, true);
    assert.equal(refundReceipt.restoredOriginalTransactionIds.length, 2);
    const renewed = { ...latest, transactionId: "9977777", purchaseDate: now, expiresDate: now + 400 * day };
    await send("DID_RENEW", renewed);
    assert.equal((await snapshot("user-b")).entitlement.expiresAt, new Date(renewed.expiresDate).toISOString());
    detach("user-b", now);
    sqlite.exec("INSERT INTO bodytrace_user (id) VALUES ('user-c');" +
      "INSERT INTO bodytrace_session(id,user_id,expires_at) VALUES ('sid-user-c','user-c','2099-12-31');");
    await assert.rejects(claim(renewed, "user-c"), { code: "APPLE_RESTORE_PROOF_REQUIRED" });
    const fresh = { ...proof, receiptCreationDate: Date.now() };
    await assert.rejects(claim(lifetime, "user-c", fresh), { code: "APPLE_RESTORE_NOT_ACTIVE" });
    assert.equal((await claim(renewed, "user-c", fresh)).entitlement.isPro, true);
    await send("REFUND", { ...renewed, revocationDate: now });
    assert.equal((await snapshot("user-c")).entitlement.isPro, false);
    assert.deepEqual([...(await snapshot("user-b")).restoredOriginalTransactionIds], []);
  });
}

test("旧账本只有注销前快照时核对原始单、交易令牌、账期与撤销状态，成功后清除临时快照", async t => {
  const { owned, lifetimeTx, claim, sqlite, send } = recoveryScenario(t);
  const item = owned(lifetimeTx);
  sqlite.prepare(`INSERT INTO bodytrace_detached_apple_purchase
    (ledger,original_transaction_id,app_account_token,detached_at,plan,status,updated_at)
    VALUES ('primary',?,?,?,'pro_lifetime','revoked',?)`).run(
    item.originalTransactionId, account, databaseTime(now - 60_000), databaseTime(now - day),
  );
  await send("ONE_TIME_CHARGE", item);
  await assert.rejects(claim(item), { code: "APPLE_RESTORE_NOT_ACTIVE" });
  sqlite.exec("UPDATE bodytrace_detached_apple_purchase SET status='active'");
  await assert.rejects(claim({ ...item, appAccountToken: crypto.randomUUID() }), { httpStatus: 409 });
  const result = await claim(item);
  assert.equal(result.entitlement.isPro, true);
  assert.deepEqual([...result.restoredOriginalTransactionIds], [item.originalTransactionId]);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM bodytrace_detached_apple_purchase").get().n, 0);
});
