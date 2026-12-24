// 在隔离 MySQL 中复核真实事务。商店凭证由内存测试证书签发，绝不向真实模型或 Apple 发请求。
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { require as requireTs } from "tsx/cjs/api";
import { createMySqlPool } from "../src/db/connection.ts";
import { startLocalTestApp } from "./lib/local-test-app.mjs";
import { appleFixtures, createAppleHarness } from "./lib/apple-store-fixture.mjs";

const { base, pool, stop } = await startLocalTestApp();
const concurrent = createMySqlPool(6);
const { drizzle } = requireTs("drizzle-orm/mysql2", import.meta.url);
const db = drizzle(concurrent);
const emails = [];
const noticeId = randomUUID();
const restoreOrder = BigInt("0x" + randomBytes(12).toString("hex")).toString();
let restoreDigest;
const firstId = BigInt("0x" + randomBytes(12).toString("hex")).toString();
const run = async (query, args) => (await pool.execute(query, args))[0];

async function api(account, path, method, body, status, headers = {}) {
  const response = await fetch(base + path, {
    method, headers: {
      "Content-Type": "application/json",
      ...(account ? { Authorization: "Bearer " + account.token } : { Origin: base }), ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
    redirect: "error", signal: AbortSignal.timeout(60_000),
  });
  assert.equal(response.status, status, method + " " + path + " 状态不符");
  return response.json();
}
async function signup() {
  const email = randomUUID() + "@entitlement.bodytrace.invalid";
  emails.push(email);
  const result = await api(null, "/api/auth/sign-up/email", "POST", {
    name: "本机会员样本", email, password: randomUUID() + "Aa7!",
  }, 200);
  assert.ok(result.token && result.user.id);
  return { token: result.token, id: result.user.id };
}
try {
  const a = await signup();
  const b = await signup();
  const { service, sign } = createAppleHarness(db);
  const consent = "/api/v1/ai/consent";
  const grant = { accepted: true, version: 1 };
  const withdraw = { accepted: false, version: 1 };
  for (const body of ["{", {}, { accepted: 1 }, { accepted: "true" }, { accepted: null }]) {
    await api(a, consent, "POST", body, 400);
  }
  await api(a, consent, "POST", grant, 401, { "X-BodyTrace-Expected-User": encodeURIComponent(b.id) });
  assert.equal((await api(a, consent, "GET", undefined, 200)).aiConsentGranted, false);
  assert.equal((await api(a, consent, "POST", grant, 200)).aiConsentGranted, true);
  assert.equal((await api(b, consent, "GET", undefined, 200)).aiConsentGranted, false);
  const [{ id: sid }] = await run("SELECT id FROM bodytrace_session WHERE user_id = ?", [a.id]);
  const { revision } = await service.readAiPermission(a.id, sid);
  await Promise.all([grant, withdraw].map(v => service.setAiConsentStatus(a.id, sid, v, revision)));
  assert.equal(await service.setAiConsentStatus(a.id, sid, grant, revision), "conflict");
  assert.equal((await run("SELECT 1 FROM bodytrace_ai_consent WHERE user_id = ?", [a.id])).length, 0);
  assert.equal((await api(a, consent, "POST", { accepted: true }, 200)).version, 1);
  assert.equal((await api(a, consent, "POST", withdraw, 200)).grantedAt, null);
  console.log("AI 损坏请求、旧端、跨号校验、并发撤回和物理删除通过");

  const { tx, renew, refund, newTx, lifetimeTx, now } = appleFixtures(a.id, "Production", firstId);
  const signed = { signedTransactionInfo: sign(tx), signedRenewalInfo: sign(renew) };
  // 模拟商店信任根只在当前测试的 VM 中生效。实际 HTTP 入口必须拒绝该证书。
  await api(a, "/api/v1/entitlement/apple-verify", "POST", signed, 400);
  const [{ id: sidB }] = await run("SELECT id FROM bodytrace_session WHERE user_id = ?", [b.id]);
  await assert.rejects(service.verifyApplePurchaseForUser(b.id, sidB, signed), { code: "SUBSCRIPTION_BOUND_TO_OTHER_ACCOUNT" });
  const sandbox = createAppleHarness(db, { APPLE_STORE_ENVIRONMENT: "Sandbox" });
  const sandboxTx = appleFixtures(a.id, "Sandbox", firstId).tx;
  await assert.rejects(sandbox.service.verifyApplePurchaseForUser(a.id, sid, {
    signedTransactionInfo: sandbox.sign(sandboxTx),
  }), { code: "STORE_LEDGER_UNAVAILABLE" });
  assert.equal((await run("SELECT 1 FROM bodytrace_apple_subscription WHERE original_transaction_id=?", [firstId])).length, 0);
  const proof = sign({ receiptType: "Sandbox", receiptCreationDate: now, bundleId: tx.bundleId });
  const headers = { "X-BodyTrace-App-Transaction": proof };
  // HTTP 进程不信任本测试根。独立 VM 核验签名后，使用真实同库双账本执行并发和回滚。
  await api(a, "/api/v1/entitlement", "GET", undefined, 400, headers);
  const environment = service.storeEnvironmentForRequest(new Request("https://test.invalid", {
    headers: { ...headers, Authorization: "Bearer fixture" },
  }));
  const sandboxClaim = () => service.verifyApplePurchaseForUser(a.id, sid, {
    signedTransactionInfo: sign(sandboxTx),
  }, environment);
  const sandboxClaims = await Promise.all([sandboxClaim(), sandboxClaim()]);
  assert.ok(sandboxClaims.every(r => r.storeEnvironment === "Sandbox" && r.appleTransaction.recorded));
  assert.equal((await service.resolveUserEntitlement(a.id, "Production")).isPro, false);
  assert.equal((await service.resolveUserEntitlement(a.id, environment)).isPro, true);
  const claim = () => service.verifyApplePurchaseForUser(a.id, sid, signed);
  const claims = await Promise.all(Array.from({ length: 5 }, claim));
  assert.ok(claims.every(v => v.entitlement.isPro && v.entitlement.autoRenew && v.appleTransaction.recorded));
  assert.equal(claims[0].appleTransaction.transactionId, firstId);
  assert.equal((await run("SELECT 1 FROM bodytrace_subscription_event WHERE external_event_id=?", ["apple_tx:" + firstId])).length, 1);
  const callback = sign({
    notificationType: "REFUND", notificationUUID: noticeId, signedDate: now,
    data: { environment: "Production", bundleId: tx.bundleId, signedTransactionInfo: sign(refund) },
  });
  const notify = () => service.handleAppleWebhookNotification(callback);
  const [one, two] = await Promise.all([notify(), notify(), claim()]);
  assert.equal([one, two].filter(v => v.duplicate).length, 1);
  const afterRefund = await claim();
  assert.equal(afterRefund.entitlement.status, "revoked");
  assert.equal(afterRefund.appleTransaction.recorded, false);
  assert.equal((await service.resolveUserEntitlement(a.id, environment)).isPro, true);
  const sandboxNotice = sign({
    notificationType: "REFUND", notificationUUID: noticeId, signedDate: now,
    data: { environment, bundleId: tx.bundleId, signedTransactionInfo: sign({ ...refund, environment }) },
  });
  const sandboxResponses = await Promise.all([1, 2].map(() => service.handleAppleWebhookNotification(sandboxNotice)));
  assert.equal(sandboxResponses.filter(r => r.duplicate).length, 1);
  assert.equal((await sandboxClaim()).appleTransaction.recorded, false);
  await service.verifyApplePurchaseForUser(a.id, sid, { signedTransactionInfo: sign(newTx) });
  await Promise.all([claim(), notify()]);
  const snapshot = await api(a, "/api/v1/entitlement", "GET", undefined, 200);
  assert.equal(snapshot.storeEnvironment, "Production");
  assert.equal(snapshot.entitlement.isPro, true);
  assert.equal((await service.resolveUserEntitlement(a.id, environment)).isPro, false);
  assert.equal(snapshot.entitlement.expiresAt, new Date(newTx.expiresDate).toISOString());
  assert.equal((await api(b, "/api/v1/entitlement", "GET", undefined, 200)).entitlement.isPro, false);
  console.log("真实事务拒绝跨库、跨号与测试根，重复验签、退款乱序及新账期通过");
  // 旧版只有通知流水。历史退款和管理员撤权都不能被先前的快照恢复。
  await run(
    "INSERT INTO bodytrace_subscription_event (id,user_id,source,external_event_id,event_type,raw_summary) VALUES(?,?,'app_store',?,'REFUND',?)",
    [randomUUID(), a.id, "apple_notif:" + randomUUID(), JSON.stringify({
      transactionId: lifetimeTx.transactionId, originalTransactionId: lifetimeTx.originalTransactionId,
      environment: "Production",
    })],
  );
  const old = await service.verifyApplePurchaseForUser(a.id, sid, { signedTransactionInfo: sign(lifetimeTx) });
  assert.equal(old.entitlement.plan, "pro_yearly");
  await db.transaction(async tx => {
    const { sql } = requireTs("drizzle-orm", import.meta.url);
    await tx.execute(sql`UPDATE bodytrace_user_entitlement SET status='revoked', auto_renew=0, updated_at=UTC_TIMESTAMP(3) WHERE user_id=${a.id}`);
    const event = randomUUID();
    await tx.execute(sql`INSERT INTO bodytrace_subscription_event (id,user_id,source,external_event_id,event_type)
      VALUES (${event},${a.id},'admin_grant',${"admin_revoke:" + event},'ADMIN_REVOKE')`);
  });
  const replay = await service.verifyApplePurchaseForUser(a.id, sid, { signedTransactionInfo: sign(newTx) });
  assert.equal(replay.entitlement.status, "revoked");
  assert.equal(replay.entitlement.isPro, false);
  console.log("旧退款流水和管理员撤权复核通过");

  await api(a, "/api/auth/sign-out", "POST", {}, 200);
  assert.equal(await service.readAiPermission(a.id, sid), null);
  assert.equal(await service.setAiConsentStatus(a.id, sid, grant, revision), null);
  await assert.rejects(claim(), { code: "SESSION_EXPIRED", httpStatus: 401 });
  console.log("过期登录不能恢复同意或补单");

  // 用独立样本走 HTTP 申请、锁内删除和两名真实会话同时恢复，确保同一原始单只能归一人。
  const oldOwner = await signup();
  const other = await signup();
  const [{ id: oldSid }] = await run("SELECT id FROM bodytrace_session WHERE user_id=?", [oldOwner.id]);
  const [{ id: sidOther }] = await run("SELECT id FROM bodytrace_session WHERE user_id=?", [other.id]);
  const purchase = {
    ...appleFixtures(oldOwner.id, "Production", restoreOrder).tx,
    appTransactionId: "711111", inAppOwnershipType: "PURCHASED",
  };
  const signedTransactionInfo = sign(purchase);
  await service.verifyApplePurchaseForUser(oldOwner.id, oldSid, { signedTransactionInfo });
  const deletion = await api(oldOwner, "/api/v1/account", "DELETE", undefined, 200);
  restoreDigest = createHash("sha256").update(deletion.deletionReceipt).digest("hex");
  await run("UPDATE bodytrace_user SET deletion_requested_at=DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 8 DAY) WHERE id=?", [oldOwner.id]);
  const { archiveExpiredAccountById } = requireTs("../src/services/account.ts", import.meta.url);
  assert.equal(await archiveExpiredAccountById(oldOwner.id), true);
  const [chain] = await run("SELECT detached_at,user_id FROM bodytrace_apple_subscription WHERE original_transaction_id=?", [restoreOrder]);
  assert.equal(chain.user_id, null);
  assert.ok(chain.detached_at);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(Date.now() > new Date(chain.detached_at).getTime(), "数据库须以 UTC 毫秒回读删除时间");
  const signedAppTransaction = sign({
    receiptType: "Production", bundleId: purchase.bundleId, receiptCreationDate: Date.now(),
    appTransactionId: purchase.appTransactionId,
  });
  const compete = (id, sessionId) => service.verifyApplePurchaseForUser(id, sessionId, {
    signedTransactionInfo, restoreAfterDeletion: true, signedAppTransaction,
  });
  const race = await Promise.allSettled([compete(b.id, sidB), compete(other.id, sidOther)]);
  assert.equal(race.filter(result => result.status === "fulfilled").length, 1);
  const winner = race.find(result => result.status === "fulfilled").value;
  assert.equal(winner.appleTransaction.recorded, true);
  assert.deepEqual([...winner.restoredOriginalTransactionIds], [restoreOrder]);
  assert.equal(race.find(result => result.status === "rejected").reason.httpStatus, 409);
  console.log("账号删除后双会话竞争恢复只有一个持有人");

} finally {
  try { await stop(); } finally {
    try {
      await concurrent.end();
      if (globalThis.bodytraceMySqlPool) await globalThis.bodytraceMySqlPool.end();
      if (restoreDigest) await run("DELETE FROM bodytrace_deletion_receipt WHERE digest=?", [restoreDigest]);
      await run("DELETE FROM bodytrace_subscription_event WHERE external_event_id=?", ["apple_tx:" + restoreOrder]);
      await run("DELETE FROM bodytrace_apple_subscription WHERE original_transaction_id=?", [restoreOrder]);
      // 清理只匹配本轮随机编号与合成邮箱，避免外键置空后残留样本账本。
      for (const email of emails) {
        const [owner] = await run("SELECT id FROM bodytrace_user WHERE email=?", [email]);
        if (!owner) continue;
        await run("DELETE FROM bodytrace_sandbox_subscription_event WHERE user_id=?", [owner.id]);
        await run("DELETE FROM bodytrace_sandbox_apple_subscription WHERE user_id=?", [owner.id]);
        await run("DELETE FROM bodytrace_subscription_event WHERE user_id=?", [owner.id]);
        await run("DELETE FROM bodytrace_apple_subscription WHERE user_id=?", [owner.id]);
        await run("DELETE FROM bodytrace_user WHERE id=?", [owner.id]);
      }
    } finally { await pool.end(); }
  }
}
