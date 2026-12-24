/** 合规与原生登录测试共用的内存表和模块加载器，不访问应用数据库。 */
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import ts from "typescript";
import { z } from "zod";
import * as accountDeletionLib from "../../src/lib/account-deletion.ts";
import * as dateLib from "../../src/lib/date.ts";
import { normalizeMainlandPhoneNumber } from "../../src/lib/phone-number.ts";

export function loadTs(relativePath, modules, globals = {}) {
  const exports = {};
  const code = readFileSync(new URL(relativePath, new URL("../", import.meta.url)), "utf8");
  const compiled = ts.transpileModule(code, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  vm.runInNewContext(compiled, {
    exports,
    Object,
    Array,
    Response,
    Request,
    Headers,
    URL,
    Date,
    Math,
    Error,
    console,
    ...globals,
    require: (name) => {
      if (!(name in modules)) throw new Error(`测试缺少模块桩: ${name}`);
      return modules[name];
    },
  });
  return exports;
}

export function createFakeAccountDb(initial = {}, apple = {}, cos = {}) {
  const tableKey = (name, cols) => ({
    __table: name,
    ...Object.fromEntries(cols.map((c) => [c, c])),
  });

  const schema = {
    user: tableKey("user", [
      "id",
      "name",
      "email",
      "emailVerified",
      "phoneNumber",
      "phoneNumberVerified",
      "deletionRequestedAt",
      "deletedAt",
      "deletionRestoredAt",
      "updatedAt",
    ]),
    userEntitlement: tableKey("userEntitlement", ["userId"]),
    sandboxUserEntitlement: tableKey("sandboxUserEntitlement", ["userId"]),
    detachedApplePurchase: tableKey("detachedApplePurchase", ["ledger", "originalTransactionId"]),
    deletionReceipt: tableKey("deletionReceipt", ["userId", "digest", "effectiveAt", "expiresAt", "status"]),
    accountCleanup: tableKey("accountCleanup", ["id", "kind", "payload", "receiptDigest", "nextAttemptAt"]),
    mealPhoto: tableKey("mealPhoto", ["userId", "objectKey", "thumbKey"]),
    aiRuntimeConfig: tableKey("aiRuntimeConfig", ["updatedBy"]),
    appleSubscription: tableKey("appleSubscription", ["userId", "purchaseDate", "status", "detachedAt"]),
    sandboxAppleSubscription: tableKey("sandboxAppleSubscription", ["userId", "purchaseDate", "status", "detachedAt"]),
    subscriptionEvent: tableKey("subscriptionEvent", ["userId", "source", "eventType", "createdAt"]),
    sandboxSubscriptionEvent: tableKey("sandboxSubscriptionEvent", ["userId", "source", "eventType", "createdAt"]),
    energyConsent: tableKey("energyConsent", ["userId", "revision", "syncId", "version"]),
    dailyEnergy: tableKey("dailyEnergy", ["userId"]),
    periodProfile: tableKey("periodProfile", ["userId", "enabled", "revision", "updatedAt"]),
    periodEntry: tableKey("periodEntry", ["userId", "id", "startDate", "endDate", "createdAt", "updatedAt"]),
    periodLog: tableKey("periodLog", ["userId", "date", "feelings", "flow", "note", "updatedAt"]),
    session: tableKey("session", ["id", "userId", "token"]),
    account: tableKey("account", ["id", "userId", "providerId", "accountId", "refreshToken"]),
    verification: tableKey("verification", ["id", "identifier", "value", "expiresAt"]),
  };

  const store = {
    user: (initial.users ?? []).map((u) => ({ ...u })),
    userEntitlement: initial.userEntitlement ?? [],
    sandboxUserEntitlement: initial.sandboxUserEntitlement ?? [],
    detachedApplePurchase: [],
    deletionReceipt: [],
    accountCleanup: [],
    mealPhoto: (initial.mealPhotos ?? []).map(row => ({ ...row })),
    aiRuntimeConfig: initial.aiRuntimeConfig ?? [],
    appleSubscription: initial.appleSubscription ?? [],
    sandboxAppleSubscription: initial.sandboxAppleSubscription ?? [],
    subscriptionEvent: initial.subscriptionEvent ?? [],
    sandboxSubscriptionEvent: initial.sandboxSubscriptionEvent ?? [],
    energyConsent: initial.energyConsent ?? [],
    dailyEnergy: initial.dailyEnergy ?? [],
    periodProfile: (initial.periodProfile ?? []).map((p) => ({ ...p })),
    periodEntry: (initial.periodEntry ?? []).map((e) => ({ ...e })),
    periodLog: (initial.periodLog ?? []).map((l) => ({ ...l })),
    session: (initial.sessions ?? []).map((s) => ({ ...s })),
    account: (initial.accounts ?? []).map((a) => ({ ...a })),
    verification: (initial.verifications ?? []).map((v) => ({ ...v })),
    business: {
      mealEntries: (initial.mealEntries ?? []).map((m) => ({ ...m })),
      mealPhotos: (initial.mealPhotos ?? []).map((p) => ({ ...p })),
      measurements: (initial.measurements ?? []).map((m) => ({ ...m })),
      supplements: (initial.supplements ?? []).map((s) => ({ ...s })),
      workoutLogs: (initial.workoutLogs ?? []).map((w) => ({ ...w })),
    },
  };

  let lockCount = 0;

  const drizzleStubs = {
    eq: (col, val) => (row) => row[col] === val,
    inArray: (col, vals) => (row) => vals.includes(row[col]),
    asc: (col) => col,
    desc: (col) => ({ desc: col }),
    ne: (col, val) => (row) => row[col] !== val,
    isNull: (col) => (row) => row[col] == null,
    isNotNull: (col) => (row) => row[col] != null,
    lte: (col, val) => (row) => row[col] instanceof Date && row[col].getTime() <= val.getTime(),
    like: (col, pattern) => {
      const prefix = pattern.replace(/%$/, "");
      return (row) => typeof row[col] === "string" && row[col].startsWith(prefix);
    },
    and: (...preds) => (row) => preds.filter(Boolean).every((p) => p(row)),
    or: (...preds) => (row) => preds.filter(Boolean).some((p) => p(row)),
  };

  function makeExecutor() {
    return {
      select(shape) {
        let rows = [];
        let predicate = () => true;
        let orderCols = [];
        let limit;
        const query = {
          from(tbl) {
            rows = store[tbl.__table];
            return query;
          },
          where(pred) {
            if (pred) predicate = pred;
            return query;
          },
          orderBy(...cols) {
            orderCols = cols;
            return query;
          },
          limit(n) {
            limit = n;
            return query;
          },
          for(mode) {
            if (mode === "update") lockCount++;
            return query;
          },
          then(resolve, reject) {
            const matched = rows.filter(predicate);
            if (orderCols.length > 0) {
              matched.sort((a, b) => {
                for (const col of orderCols) {
                  if (col.desc) return b[col.desc] - a[col.desc];
                  const av = String(a[col] ?? "");
                  const bv = String(b[col] ?? "");
                  if (av !== bv) return av.localeCompare(bv);
                }
                return 0;
              });
            }
            const projected = matched.slice(0, limit).map((row) => {
              if (!shape) return { ...row };
              return Object.fromEntries(Object.entries(shape).map(([k, col]) => [k, row[col]]));
            });
            return Promise.resolve(projected).then(resolve, reject);
          },
        };
        return query;
      },
      insert(tbl) {
        return { async values(input) {
          const rows = store[tbl.__table];
          const items = Array.isArray(input) ? input : [input];
          for (const row of items) {
            if (row.id && tbl.__table !== "periodEntry" && rows.some(existing => existing.id === row.id)) {
              throw new Error("重复主键", { cause: { code: "ER_DUP_ENTRY" } });
            }
            if (tbl.__table === "periodEntry" && rows.some(existing => existing.userId === row.userId && (existing.id === row.id || existing.startDate === row.startDate))) {
              throw new Error("重复主键", { cause: { code: "ER_DUP_ENTRY" } });
            }
            rows.push({ ...row });
          }
        } };
      },
      update(tbl) {
        return {
          set(patch) {
            return {
              async where(pred) {
                let affectedRows = 0;
                for (const row of store[tbl.__table]) {
                  if (pred && !pred(row)) continue;
                  Object.assign(row, patch);
                  affectedRows++;
                }
                return [{ affectedRows }];
              },
            };
          },
        };
      },
      delete(tbl) {
        return {
          async where(pred) {
            const arr = store[tbl.__table];
            const kept = arr.filter((row) => !(pred ? pred(row) : true));
            const affectedRows = arr.length - kept.length;
            if (tbl.__table === "user") {
              // 模拟 schema 定义的用户外键，真实 MySQL 级联另由独立集成脚本验证。
              for (const { id } of arr.filter(pred)) {
                for (const key of ["session", "account", "mealPhoto", "userEntitlement", "sandboxUserEntitlement", "energyConsent", "dailyEnergy",
                  "periodProfile", "periodEntry", "periodLog"]) {
                  store[key] = store[key].filter(row => row.userId !== id);
                }
                for (const key of Object.keys(store.business ?? {})) {
                  store.business[key] = store.business[key].filter(row => row.userId !== id);
                }
                for (const key of ["appleSubscription", "sandboxAppleSubscription", "subscriptionEvent", "sandboxSubscriptionEvent"]) {
                  for (const row of store[key]) if (row.userId === id) row.userId = null;
                }
              }
            }
            store[tbl.__table] = kept;
            return [{ affectedRows }];
          },
        };
      },
    };
  }

  let transactions = 0;
  const db = {
    ...makeExecutor(),
    async transaction(callback) {
      const snapshot = structuredClone(store);
      transactions++;
      try {
        return await callback(makeExecutor());
      } catch (error) {
        Object.assign(store, snapshot);
        throw error;
      } finally {
        transactions--;
      }
    },
  };

  const consent = loadTs("../src/services/energy-consent.ts", {
    "node:crypto": { randomUUID },
    "drizzle-orm": drizzleStubs,
    "@/db/schema": schema,
  });
  const purge = loadTs("../src/services/account-purge.ts", {
    "node:crypto": { createHash, randomBytes, randomUUID },
    "drizzle-orm": drizzleStubs,
    "@/db": { db },
    "@/db/schema": schema,
    "@/lib/apple-signin": apple,
    "@/lib/cos": cos,
    "@/lib/apple-store": { appleAccountToken: () => "mock-token" },
  });
  const accountService = loadTs("../src/services/account.ts", {
    "./account-purge": purge,
    "./buddy": { unbindBuddyAndRevokeDevicesInTx: async () => ({ exBuddyUserId: null, linkId: null }) },
    "./energy-consent": consent,
    "drizzle-orm": drizzleStubs,
    "@/db": { db },
    "@/db/schema": schema,
    "@/lib/account-deletion": accountDeletionLib,
    "@/lib/apple-signin": apple,
    "@/lib/phone-number": { normalizeMainlandPhoneNumber },
  });

  const energyService = loadTs("../src/services/energy.ts", {
    "drizzle-orm": drizzleStubs,
    "@/db": { db },
    "@/db/schema": schema,
    "@/lib/energy": {},
    "./energy-consent": consent,
    "./meals": {},
  });
  const periodLib = loadTs("../src/lib/period.ts", {
    zod: { z },
    "./date": dateLib,
  });
  const periodService = loadTs("../src/services/period.ts", {
    "drizzle-orm": drizzleStubs,
    "@/db": { db },
    "@/db/schema": schema,
    "@/lib/date": dateLib,
    "@/lib/period": periodLib,
  });
  return {
    store, schema, db, drizzleStubs, accountService, purge, energyService, periodService,
    getLockCount: () => lockCount, inTransaction: () => transactions > 0,
  };
}
