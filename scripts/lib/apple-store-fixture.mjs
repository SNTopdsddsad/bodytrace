// 本地测试专用。只信任本次内存生成的测试链，业务请求仍走完整服务验签和数据库事务。
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as orm from "drizzle-orm";
import { require as requireTs } from "tsx/cjs/api";
import ts from "typescript";
import { z } from "zod";

const appleStore = requireTs("../../src/lib/apple-store.ts", import.meta.url);
const ledger = requireTs("../../src/services/apple-ledger.ts", import.meta.url);
const schema = requireTs("../../src/db/schema.ts", import.meta.url);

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
  role,
  signingPurpose = true,
}) {
  const ecdsaSha256Alg = derSequence(derOid("1.2.840.10045.4.3.2"));
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  const critical = derTag(0x01, Buffer.from([255]));
  const ca = role !== "leaf";
  const basic = derSequence(derOid("2.5.29.19"), critical, derTag(0x04, derSequence(...(ca ? [critical] : []))));
  const oid = role === "leaf" ? "1.2.840.113635.100.6.11.1" : "1.2.840.113635.100.6.2.1";
  const purpose = derSequence(derOid(oid), derTag(0x04, derTag(5, Buffer.alloc(0))));
  const tbs = derSequence(
    derTag(0xa0, derInteger(2)), // v3
    derInteger(serial),
    ecdsaSha256Alg,
    derName(issuerCN),
    derSequence(derTime(notBefore), derTime(notAfter)),
    derName(subjectCN),
    spkiDer,
    derTag(0xa3, derSequence(basic, ...(signingPurpose && role !== "root" ? [purpose] : []))),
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
export function createTestCertChain(windows = {}) {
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
    role: "root",
    signingPurpose: windows.root?.signingPurpose,
    notBefore: windows.root?.notBefore ?? defaultFrom,
    notAfter: windows.root?.notAfter ?? defaultTo,
  });

  const intermediate = issueEcP256Cert({
    subjectCN: "BodyTrace Test Apple Intermediate CA",
    issuerCN: "BodyTrace Test Apple Root CA",
    publicKey: interKeys.publicKey,
    issuerPrivateKey: rootKeys.privateKey,
    serial: 2,
    role: "intermediate",
    signingPurpose: windows.intermediate?.signingPurpose,
    notBefore: windows.intermediate?.notBefore ?? defaultFrom,
    notAfter: windows.intermediate?.notAfter ?? defaultTo,
  });

  const leaf = issueEcP256Cert({
    subjectCN: "BodyTrace Test StoreKit Leaf",
    issuerCN: "BodyTrace Test Apple Intermediate CA",
    publicKey: leafKeys.publicKey,
    issuerPrivateKey: interKeys.privateKey,
    serial: 3,
    role: "leaf",
    signingPurpose: windows.leaf?.signingPurpose,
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

export function signStoreKitJws(payload, leafPrivateKey, x5c, headerExtra = {}) {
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

export function createAppleHarness(db, envOverrides = {}) {
  const rawSource = readFileSync(
    new URL("../../src/services/entitlement.ts", import.meta.url),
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
    "@/lib/apple-store": appleStore,
    "./apple-ledger": ledger,
    "./ai-quota": {
      getAiQuotaSnapshot: async (_userId, isPro) => ({
        vision: { dailyLimit: isPro ? 80 : 10, usedToday: 0, remaining: isPro ? 80 : 10 },
        text: { dailyLimit: isPro ? 150 : 20, usedToday: 0, remaining: isPro ? 150 : 20 },
      }),
    },
  };

  const exportsObj = {};
  const validity = { notBefore: new Date("2010-01-01"), notAfter: new Date("2050-01-01") };
  const chain = createTestCertChain({ root: validity, intermediate: validity, leaf: validity });
  // 仅在隔离 VM 将本次临时根加入白名单。业务服务的验签、解析与入账均使用原实现。
  vm.runInNewContext(outputText + "\nDEFAULT_APPLE_ROOT_FINGERPRINTS.add(testRoot);", {
    testRoot: chain.root.x509.fingerprint256,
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

  const sign = (payload) => signStoreKitJws(payload, chain.leafPrivateKey, chain.x5c);
  return { env, service: exportsObj, sign };
}

export function appleFixtures(userId, environment = "Production", txId = "10001", now = Date.now() - 1000) {
  const day = 86_400_000;
  const account = appleStore.appleAccountToken(userId);
  const bundle = "com.aigcwe.bodytrace";
  const yearly = bundle + ".pro.yearly";
  const lifetime = bundle + ".pro.lifetime";
  const tx = {
    transactionId: txId, originalTransactionId: txId, productId: yearly,
    type: "Auto-Renewable Subscription", bundleId: bundle, environment,
    appAccountToken: account, signedDate: now - day, purchaseDate: now - 10 * day,
    expiresDate: now + 355 * day,
  };
  const renew = { originalTransactionId: txId, productId: yearly, environment, signedDate: now - day, autoRenewStatus: 1 };
  const lifetimeTx = {
    ...tx, productId: lifetime, type: "Non-Consumable", transactionId: String(BigInt(txId) + 80000n),
    originalTransactionId: String(BigInt(txId) + 80000n), expiresDate: undefined,
  };
  const newTx = { ...tx, transactionId: String(BigInt(txId) + 1n), purchaseDate: now - day, signedDate: now, expiresDate: now + 364 * day };
  const refund = { ...tx, signedDate: now - 2 * day, revocationDate: now - 2 * day };
  return { tx, renew, refund, newTx, lifetimeTx, now };
}

/** 在内存中只替换登录入口，使用同一套服务、签名校验和真实 Route Handler。 */
function appleRoute(service, path) {
  const raw = readFileSync(new URL("../../src/app/api/v1/entitlement/" + path + "route.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(raw, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const modules = {
    "@/lib/apple-store": appleStore,
    "@/services/entitlement": service,
    "@/lib/api-auth": {
      getSession: async () => ({ user: { id: "user-a" }, session: { id: "sid-user-a" } }),
      requireSession: async () => ({ user: { id: "user-a" }, session: { id: "sid-user-a" } }),
      invalidBody: () => new Response(null, { status: 400 }),
    },
  };
  const exports = {};
  vm.runInNewContext(outputText, {
    exports, Response, require(id) {
      if (!Object.hasOwn(modules, id)) throw new Error("意外的路由依赖");
      return modules[id];
    },
  });
  return exports;
}

export function appleEntitlementRequest(service) {
  const route = appleRoute(service, "");
  return (headers) => route.GET(new Request("https://test.invalid/api/v1/entitlement", { headers }));
}

export function appleVerifyRequest(service) {
  const route = appleRoute(service, "apple-verify/");
  return (signedTransactionInfo, headers, signedRenewalInfo) => route.POST(new Request("https://test.invalid/api/v1/entitlement/apple-verify", {
    method: "POST", headers, body: JSON.stringify({ signedTransactionInfo, signedRenewalInfo }),
  }));
}
