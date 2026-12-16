import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import vm from "node:vm";
import * as orm from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql-proxy";
import { require as requireTs } from "tsx/cjs/api";
import ts from "typescript";
import { z } from "zod";

// 为导入包含 src/db/index.ts 的服务模块提供惰性连接池配置（纯逻辑单测不发起真实 TCP 连接）
process.env.DATABASE_URL ??= "mysql://unit_test:unit_test@127.0.0.1:3306/bodytrace_unit_test";

const schema = requireTs("../src/db/schema.ts", import.meta.url);
const {
  appleVerifyInputSchema,
  assertAppleBundleIdMatch,
  computeAppleWebhookEntitlementPatch,
  EntitlementError,
  mapAppleProductIdToPlan,
  resolveVerifiedAutoRenew,
  verifyStoreKitJws,
} = requireTs("../src/services/entitlement.ts", import.meta.url);

test.after(async () => {
  if (globalThis.bodytraceMySqlPool?.end) {
    await globalThis.bodytraceMySqlPool.end().catch(() => {});
  }
});

/* ==================== 纯 node:crypto EC P-256 X.509 证书链与 JWS 构造工具 ==================== */

function derLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  let n = length;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag, content) {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSequence(...items) {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items) {
  return derTag(0x31, Buffer.concat(items));
}

function derInteger(value) {
  let n = BigInt(value);
  if (n === 0n) return derTag(0x02, Buffer.from([0x00]));
  const bytes = [];
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn));
    n >>= 8n;
  }
  if (bytes[0] & 0x80) bytes.unshift(0x00);
  return derTag(0x02, Buffer.from(bytes));
}

function derOid(oid) {
  const parts = oid.split(".").map(Number);
  const bytes = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i += 1) {
    let val = parts[i];
    const encoded = [val & 0x7f];
    val >>= 7;
    while (val > 0) {
      encoded.unshift((val & 0x7f) | 0x80);
      val >>= 7;
    }
    bytes.push(...encoded);
  }
  return derTag(0x06, Buffer.from(bytes));
}

function derUtf8String(text) {
  return derTag(0x0c, Buffer.from(text, "utf8"));
}

function derBitString(content) {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), content]));
}

function derTime(date) {
  const pad = (v) => String(v).padStart(2, "0");
  const year = date.getUTCFullYear();
  const body =
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    "Z";
  if (year >= 1950 && year <= 2049) {
    return derTag(0x17, Buffer.from(String(year).slice(-2) + body, "ascii"));
  }
  return derTag(0x18, Buffer.from(String(year) + body, "ascii"));
}

function derName(commonName) {
  return derSequence(derSet(derSequence(derOid("2.5.4.3"), derUtf8String(commonName))));
}

/** 使用 node:crypto 动态签发真实 X.509 v3 EC P-256 证书（ecdsa-with-SHA256）。 */
function issueEcP256Cert({
  subjectCN,
  issuerCN,
  publicKey,
  issuerPrivateKey,
  serial,
  notBefore,
  notAfter,
}) {
  const ecdsaSha256Alg = derSequence(derOid("1.2.840.10045.4.3.2"));
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const tbs = derSequence(
    derTag(0xa0, derInteger(2)), // v3
    derInteger(serial),
    ecdsaSha256Alg,
    derName(issuerCN),
    derSequence(derTime(notBefore), derTime(notAfter)),
    derName(subjectCN),
    spkiDer,
  );
  const signatureDer = crypto.sign("sha256", tbs, issuerPrivateKey);
  const certDer = derSequence(tbs, ecdsaSha256Alg, derBitString(signatureDer));
  return {
    der: certDer,
    base64: certDer.toString("base64"),
    x509: new crypto.X509Certificate(certDer),
  };
}

/** 构造三级 EC P-256 证书链（Root -> Intermediate -> Leaf），各证书有效期可独立定制。 */
function createTestCertChain(windows = {}) {
  const defaultFrom = new Date("2026-01-01T00:00:00.000Z");
  const defaultTo = new Date("2027-01-01T00:00:00.000Z");

  const rootKeys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const interKeys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const leafKeys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });

  const root = issueEcP256Cert({
    subjectCN: "BodyTrace Test Apple Root CA",
    issuerCN: "BodyTrace Test Apple Root CA",
    publicKey: rootKeys.publicKey,
    issuerPrivateKey: rootKeys.privateKey,
    serial: 1,
    notBefore: windows.root?.notBefore ?? defaultFrom,
    notAfter: windows.root?.notAfter ?? defaultTo,
  });

  const intermediate = issueEcP256Cert({
    subjectCN: "BodyTrace Test Apple Intermediate CA",
    issuerCN: "BodyTrace Test Apple Root CA",
    publicKey: interKeys.publicKey,
    issuerPrivateKey: rootKeys.privateKey,
    serial: 2,
    notBefore: windows.intermediate?.notBefore ?? defaultFrom,
    notAfter: windows.intermediate?.notAfter ?? defaultTo,
  });

  const leaf = issueEcP256Cert({
    subjectCN: "BodyTrace Test StoreKit Leaf",
    issuerCN: "BodyTrace Test Apple Intermediate CA",
    publicKey: leafKeys.publicKey,
    issuerPrivateKey: interKeys.privateKey,
    serial: 3,
    notBefore: windows.leaf?.notBefore ?? defaultFrom,
    notAfter: windows.leaf?.notAfter ?? defaultTo,
  });

  return {
    root,
    intermediate,
    leaf,
    leafPrivateKey: leafKeys.privateKey,
    x5c: [leaf.base64, intermediate.base64, root.base64],
    allowedRootFingerprints: new Set([root.x509.fingerprint256.toUpperCase()]),
  };
}

function signStoreKitJws(payload, leafPrivateKey, x5c, headerExtra = {}) {
  const headerB64 = Buffer.from(
    JSON.stringify({ alg: "ES256", x5c, ...headerExtra }),
    "utf8",
  ).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingInput = `${headerB64}.${payloadB64}`;
  const sig = crypto.sign("sha256", Buffer.from(signingInput, "utf8"), {
    key: leafPrivateKey,
    dsaEncoding: "ieee-p1363",
  });
  return `${signingInput}.${sig.toString("base64url")}`;
}

/* ==================== 内存 SQLite + Drizzle 沙箱夹具（真实执行服务事务逻辑） ==================== */

function createEntitlementServiceHarness(t, envOverrides = {}) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());

  for (const key of ["user", "userEntitlement", "subscriptionEvent", "promoCode", "aiConsent"]) {
    const table = schema[key];
    const cols = Object.values(orm.getTableColumns(table)).map((col) => `"${col.name}"`);
    sqlite.exec(`CREATE TABLE "${orm.getTableName(table)}" (${cols.join(", ")})`);
  }

  sqlite.exec(`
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
      .replace(/\s+for update$/i, "")
      .replace(/\s+on duplicate key update[\s\S]*$/i, " on conflict do nothing")
      .replace(/,\s*default(?=[,\s)])/gi, ", null");
    const bound = params.map(normalizeParam);
    const stmt = sqlite.prepare(plain);
    if (method === "execute") {
      const info = stmt.run(...bound);
      return { rows: [{ insertId: info.lastInsertRowid, affectedRows: info.changes }] };
    }
    stmt.setReturnArrays(true);
    return { rows: stmt.all(...bound) };
  });

  db.transaction = async (run) => {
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

  const rawSource = readFileSync(
    new URL("../src/services/entitlement.ts", import.meta.url),
    "utf8",
  );
  const { outputText } = ts.transpileModule(rawSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });

  const env = {
    APPLE_BUNDLE_ID: "com.aigcwe.bodytrace",
    APPLE_PRODUCT_MONTHLY: "com.aigcwe.bodytrace.pro.monthly",
    APPLE_PRODUCT_YEARLY: "com.aigcwe.bodytrace.pro.yearly",
    APPLE_PRODUCT_LIFETIME: "com.aigcwe.bodytrace.pro.lifetime",
    ...envOverrides,
  };

  const modules = {
    "node:crypto": crypto,
    "drizzle-orm": orm,
    zod: { z },
    "@/db": { db },
    "@/db/schema": schema,
    "./ai-quota": {
      getAiQuotaSnapshot: async (_userId, isPro) => ({
        vision: { dailyLimit: isPro ? 80 : 10, usedToday: 0, remaining: isPro ? 80 : 10 },
        text: { dailyLimit: isPro ? 150 : 20, usedToday: 0, remaining: isPro ? 150 : 20 },
      }),
    },
  };

  const exportsObj = {};
  vm.runInNewContext(outputText, {
    exports: exportsObj,
    module: { exports: exportsObj },
    Buffer,
    Date,
    Set,
    Map,
    URL,
    process: { env },
    require(id) {
      if (!(id in modules)) throw new Error(`未提供测试依赖模块: ${id}`);
      return modules[id];
    },
  });

  return { sqlite, env, service: exportsObj };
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

test("纯辅助函数：严格 bundleId 校验、autoRenew 优先级回退与终身版防降级补丁计算", () => {
  // 严格 bundleId：已配置 APPLE_BUNDLE_ID 时缺失或不相等均抛 400
  assert.doesNotThrow(() =>
    assertAppleBundleIdMatch({
      actualBundleId: "com.aigcwe.bodytrace",
      expectedBundleId: "com.aigcwe.bodytrace",
    }),
  );
  assert.throws(
    () =>
      assertAppleBundleIdMatch({
        actualBundleId: undefined,
        expectedBundleId: "com.aigcwe.bodytrace",
      }),
    (err) => err instanceof EntitlementError && err.code === "BUNDLE_ID_MISMATCH" && err.httpStatus === 400,
  );
  assert.throws(
    () =>
      assertAppleBundleIdMatch({
        actualBundleId: "com.other.app",
        expectedBundleId: "com.aigcwe.bodytrace",
      }),
    (err) => err instanceof EntitlementError && err.code === "BUNDLE_ID_MISMATCH",
  );
  // TEST 通知允许无 bundleId，但若携带了错误的 bundleId 仍拒绝
  assert.doesNotThrow(() =>
    assertAppleBundleIdMatch({
      actualBundleId: undefined,
      expectedBundleId: "com.aigcwe.bodytrace",
      allowMissing: true,
    }),
  );
  assert.throws(
    () =>
      assertAppleBundleIdMatch({
        actualBundleId: "com.other.app",
        expectedBundleId: "com.aigcwe.bodytrace",
        allowMissing: true,
      }),
    (err) => err instanceof EntitlementError && err.code === "BUNDLE_ID_MISMATCH",
  );

  // resolveVerifiedAutoRenew
  const periodEnd = new Date("2027-01-01T00:00:00.000Z");
  assert.equal(
    resolveVerifiedAutoRenew({
      plan: "pro_yearly",
      status: "active",
      renewalInfo: { autoRenewStatus: 0 },
      current: { externalSubId: "orig-1", autoRenew: true, currentPeriodEnd: periodEnd },
      originalTransactionId: "orig-1",
      expiresAtDate: periodEnd,
      isDuplicateTransaction: false,
    }),
    false,
  );
  assert.equal(
    resolveVerifiedAutoRenew({
      plan: "pro_yearly",
      status: "active",
      renewalInfo: null,
      current: { externalSubId: "orig-1", autoRenew: false, currentPeriodEnd: periodEnd },
      originalTransactionId: "orig-1",
      expiresAtDate: periodEnd,
      isDuplicateTransaction: true,
    }),
    false,
  );
  assert.equal(
    resolveVerifiedAutoRenew({
      plan: "pro_yearly",
      status: "active",
      renewalInfo: null,
      current: { externalSubId: "orig-1", autoRenew: false, currentPeriodEnd: periodEnd },
      originalTransactionId: "orig-1",
      expiresAtDate: new Date("2028-01-01T00:00:00.000Z"),
      isDuplicateTransaction: false,
    }),
    true,
  );

  // computeAppleWebhookEntitlementPatch：终身会员免疫旧周期 EXPIRED，但对终身 REFUND 正常吊销
  const lifetimeRow = {
    plan: "pro_lifetime",
    status: "active",
    source: "app_store",
    currentPeriodEnd: null,
    autoRenew: false,
  };
  assert.equal(
    computeAppleWebhookEntitlementPatch({
      current: lifetimeRow,
      notification: { notificationType: "EXPIRED" },
      txInfo: {
        transactionId: "tx-old",
        originalTransactionId: "orig-old",
        productId: "com.aigcwe.bodytrace.pro.yearly",
        expiresDate: Date.parse("2026-05-01T00:00:00.000Z"),
      },
    }),
    null,
  );
  const lifetimeRefundPatch = computeAppleWebhookEntitlementPatch({
    current: lifetimeRow,
    notification: { notificationType: "REFUND" },
    txInfo: {
      transactionId: "tx-life",
      originalTransactionId: "orig-life",
      productId: "com.aigcwe.bodytrace.pro.lifetime",
    },
  });
  assert.equal(lifetimeRefundPatch?.status, "revoked");
  assert.equal(lifetimeRefundPatch?.autoRenew, false);
});

/* ==================== 3. verifyApplePurchaseForUser 全链路事务测试 ==================== */

test("verifyApplePurchaseForUser：严格校验 bundleId、signedRenewalInfo 保真 autoRenew 及记录 appAccountToken", async (t) => {
  const { sqlite, service } = createEntitlementServiceHarness(t);
  const chain = createTestCertChain();
  const futureMs = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const verifier = (jws) =>
    service.verifyStoreKitJws(jws, {
      now: new Date("2026-06-15T00:00:00.000Z"),
      allowedRootFingerprints: chain.allowedRootFingerprints,
    });

  // 1) 缺失 bundleId 时必须返回 400 BUNDLE_ID_MISMATCH（封堵旧逻辑漏洞）
  const missingBundleJws = signStoreKitJws(
    {
      transactionId: "tx-missing-bundle",
      originalTransactionId: "orig-missing-bundle",
      productId: "com.aigcwe.bodytrace.pro.yearly",
      expiresDate: futureMs,
    },
    chain.leafPrivateKey,
    chain.x5c,
  );
  await assert.rejects(
    () =>
      service.verifyApplePurchaseForUser(
        "user-a",
        { signedTransactionInfo: missingBundleJws },
        verifier,
      ),
    (err) => err.code === "BUNDLE_ID_MISMATCH" && err.httpStatus === 400,
  );

  // 2) signedRenewalInfo 的 originalTransactionId 不匹配时返回 400
  const txJws = signStoreKitJws(
    {
      transactionId: "tx-year-1",
      originalTransactionId: "orig-year-1",
      productId: "com.aigcwe.bodytrace.pro.yearly",
      bundleId: "com.aigcwe.bodytrace",
      appAccountToken: "550e8400-e29b-41d4-a716-446655440000",
      expiresDate: futureMs,
      environment: "Sandbox",
    },
    chain.leafPrivateKey,
    chain.x5c,
  );
  const mismatchRenewalJws = signStoreKitJws(
    { originalTransactionId: "orig-other", autoRenewStatus: 0 },
    chain.leafPrivateKey,
    chain.x5c,
  );
  await assert.rejects(
    () =>
      service.verifyApplePurchaseForUser(
        "user-a",
        { signedTransactionInfo: txJws, signedRenewalInfo: mismatchRenewalJws },
        verifier,
      ),
    (err) => err.code === "RENEWAL_ORIGINAL_TX_MISMATCH" && err.httpStatus === 400,
  );

  // 3) 传入 signedRenewalInfo(autoRenewStatus=0) 恢复购买时，autoRenew 精准保持 false 且 rawSummary 记录 appAccountToken
  const offRenewalJws = signStoreKitJws(
    { originalTransactionId: "orig-year-1", autoRenewStatus: 0 },
    chain.leafPrivateKey,
    chain.x5c,
  );
  const firstRes = await service.verifyApplePurchaseForUser(
    "user-a",
    {
      signedTransactionInfo: txJws,
      signedRenewalInfo: offRenewalJws,
      productId: "com.aigcwe.bodytrace.pro.yearly",
    },
    verifier,
  );
  assert.equal(firstRes.entitlement.isPro, true);
  assert.equal(firstRes.entitlement.plan, "pro_yearly");
  assert.equal(firstRes.entitlement.autoRenew, false);

  const eventRow = sqlite
    .prepare("SELECT raw_summary FROM bodytrace_subscription_event WHERE external_event_id = ?")
    .get("apple_tx:tx-year-1");
  const rawSummary = JSON.parse(eventRow.raw_summary);
  assert.equal(rawSummary.appAccountToken, "550e8400-e29b-41d4-a716-446655440000");

  // 4) 同一老交易在不传 signedRenewalInfo 的情况下再次验证，不得将已关闭的 autoRenew=false 误覆写回 true
  const repeatRes = await service.verifyApplePurchaseForUser(
    "user-a",
    { signedTransactionInfo: txJws },
    verifier,
  );
  assert.equal(repeatRes.entitlement.autoRenew, false);

  // 5) 其他账号尝试提交同一 originalTransactionId 必须 409 拦截
  await assert.rejects(
    () => service.verifyApplePurchaseForUser("user-b", { signedTransactionInfo: txJws }, verifier),
    (err) => err.code === "SUBSCRIPTION_BOUND_TO_OTHER_ACCOUNT" && err.httpStatus === 409,
  );
});

/* ==================== 4. Webhook V2 加固与兑换码叠加回归测试 ==================== */

test("handleAppleWebhookNotification：严格 bundleId、兑换码改写 source 后仍精准命中续期/退款、且终身版不被旧 EXPIRED 降级", async (t) => {
  const { sqlite, service } = createEntitlementServiceHarness(t);
  const nowMs = Date.now();
  const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
  const mockVerifier = (raw) => JSON.parse(raw);

  // 1) 非 TEST 通知缺失 bundleId -> 400 BUNDLE_ID_MISMATCH
  await assert.rejects(
    () =>
      service.handleAppleWebhookNotification(
        JSON.stringify({
          notificationType: "DID_RENEW",
          notificationUUID: "notif-missing-bundle",
          data: {},
        }),
        mockVerifier,
      ),
    (err) => err.code === "BUNDLE_ID_MISMATCH" && err.httpStatus === 400,
  );

  // 2) Apple TEST 通知无 bundleId 允许通过；带错误 bundleId 拒绝
  const testOk = await service.handleAppleWebhookNotification(
    JSON.stringify({
      notificationType: "TEST",
      notificationUUID: "notif-test-no-bundle",
    }),
    mockVerifier,
  );
  assert.equal(testOk.ok, true);
  assert.equal(testOk.handledType, "TEST");

  await assert.rejects(
    () =>
      service.handleAppleWebhookNotification(
        JSON.stringify({
          notificationType: "TEST",
          notificationUUID: "notif-test-wrong-bundle",
          data: { bundleId: "com.wrong.bundle" },
        }),
        mockVerifier,
      ),
    (err) => err.code === "BUNDLE_ID_MISMATCH" && err.httpStatus === 400,
  );

  // 3) 场景回归：user-a 先开通 Apple 年订，随后核销 30 天兑换码（source 被改为 promo_code，externalSubId 仍保留 orig-sub-a）
  await service.verifyApplePurchaseForUser(
    "user-a",
    {
      signedTransactionInfo: JSON.stringify({
        transactionId: "tx-a-1",
        originalTransactionId: "orig-sub-a",
        productId: "com.aigcwe.bodytrace.pro.yearly",
        bundleId: "com.aigcwe.bodytrace",
        expiresDate: nowMs + thirtyDaysMs,
      }),
    },
    mockVerifier,
  );

  sqlite
    .prepare(
      `INSERT INTO bodytrace_promo_code(code, grant_plan, duration_days, max_redemptions, redeemed_count, expires_at)
       VALUES ('BT-EXTEND-30', 'pro_monthly', 30, 10, 0, NULL)`,
    )
    .run();
  await service.redeemPromoCodeForUser("user-a", "BT-EXTEND-30");

  const afterPromo = sqlite
    .prepare("SELECT source, external_sub_id FROM bodytrace_user_entitlement WHERE user_id = ?")
    .get("user-a");
  assert.equal(afterPromo.source, "promo_code");
  assert.equal(afterPromo.external_sub_id, "orig-sub-a");

  // 此时收到 Apple DID_RENEW Webhook，即使 source 已变为 promo_code 也必须精准命中 user-a
  const renewedEndMs = nowMs + 12 * thirtyDaysMs;
  const renewResult = await service.handleAppleWebhookNotification(
    JSON.stringify({
      notificationType: "DID_RENEW",
      notificationUUID: "notif-renew-after-promo",
      data: {
        bundleId: "com.aigcwe.bodytrace",
        signedTransactionInfo: JSON.stringify({
          transactionId: "tx-a-2",
          originalTransactionId: "orig-sub-a",
          productId: "com.aigcwe.bodytrace.pro.yearly",
          bundleId: "com.aigcwe.bodytrace",
          expiresDate: renewedEndMs,
        }),
        signedRenewalInfo: JSON.stringify({
          originalTransactionId: "orig-sub-a",
          autoRenewStatus: 1,
        }),
      },
    }),
    mockVerifier,
  );
  assert.equal(renewResult.ok, true);

  const afterRenew = await service.getEntitlementSnapshotForUser("user-a");
  assert.equal(afterRenew.entitlement.isPro, true);
  assert.equal(afterRenew.entitlement.plan, "pro_yearly");
  assert.equal(afterRenew.entitlement.status, "active");
  assert.equal(afterRenew.entitlement.autoRenew, true);
  assert.equal(
    new Date(afterRenew.entitlement.expiresAt).getTime(),
    renewedEndMs,
  );

  // 收到 Apple REFUND Webhook，即使 source 仍是 promo_code 也必须成功吊销
  await service.handleAppleWebhookNotification(
    JSON.stringify({
      notificationType: "REFUND",
      notificationUUID: "notif-refund-after-promo",
      data: {
        bundleId: "com.aigcwe.bodytrace",
        signedTransactionInfo: JSON.stringify({
          transactionId: "tx-a-2",
          originalTransactionId: "orig-sub-a",
          productId: "com.aigcwe.bodytrace.pro.yearly",
          bundleId: "com.aigcwe.bodytrace",
        }),
      },
    }),
    mockVerifier,
  );
  const afterRefund = sqlite
    .prepare("SELECT status, auto_renew FROM bodytrace_user_entitlement WHERE user_id = ?")
    .get("user-a");
  assert.equal(afterRefund.status, "revoked");
  assert.equal(afterRefund.auto_renew, 0);

  // 4) 终身会员保护：user-b 购买终身版后，若收到旧周期订阅的 EXPIRED 通知绝不降级；但收到终身版 REFUND 照常吊销
  await service.verifyApplePurchaseForUser(
    "user-b",
    {
      signedTransactionInfo: JSON.stringify({
        transactionId: "tx-b-life",
        originalTransactionId: "orig-life-b",
        productId: "com.aigcwe.bodytrace.pro.lifetime",
        bundleId: "com.aigcwe.bodytrace",
      }),
    },
    mockVerifier,
  );

  await service.handleAppleWebhookNotification(
    JSON.stringify({
      notificationType: "EXPIRED",
      notificationUUID: "notif-old-expired-on-lifetime",
      data: {
        bundleId: "com.aigcwe.bodytrace",
        signedTransactionInfo: JSON.stringify({
          transactionId: "tx-b-old-monthly",
          originalTransactionId: "orig-life-b",
          productId: "com.aigcwe.bodytrace.pro.monthly",
          bundleId: "com.aigcwe.bodytrace",
          expiresDate: nowMs - 1000,
        }),
      },
    }),
    mockVerifier,
  );
  const stillLifetime = sqlite
    .prepare("SELECT plan, status, current_period_end FROM bodytrace_user_entitlement WHERE user_id = ?")
    .get("user-b");
  assert.equal(stillLifetime.plan, "pro_lifetime");
  assert.equal(stillLifetime.status, "active");
  assert.equal(stillLifetime.current_period_end, null);

  // 终身版收到 REVOKE / REFUND 正常吊销
  await service.handleAppleWebhookNotification(
    JSON.stringify({
      notificationType: "REVOKE",
      notificationUUID: "notif-revoke-lifetime",
      data: {
        bundleId: "com.aigcwe.bodytrace",
        signedTransactionInfo: JSON.stringify({
          transactionId: "tx-b-life",
          originalTransactionId: "orig-life-b",
          productId: "com.aigcwe.bodytrace.pro.lifetime",
          bundleId: "com.aigcwe.bodytrace",
        }),
      },
    }),
    mockVerifier,
  );
  const revokedLifetime = sqlite
    .prepare("SELECT plan, status, auto_renew FROM bodytrace_user_entitlement WHERE user_id = ?")
    .get("user-b");
  assert.equal(revokedLifetime.plan, "pro_lifetime");
  assert.equal(revokedLifetime.status, "revoked");
  assert.equal(revokedLifetime.auto_renew, 0);

  // 相同 notificationUUID 重放幂等返回 duplicate: true
  const replay = await service.handleAppleWebhookNotification(
    JSON.stringify({
      notificationType: "REVOKE",
      notificationUUID: "notif-revoke-lifetime",
      data: { bundleId: "com.aigcwe.bodytrace" },
    }),
    mockVerifier,
  );
  assert.equal(replay.ok, true);
  assert.equal(replay.duplicate, true);
});
