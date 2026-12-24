// 账号 7 天冷静期注销、自动恢复、期满删除/号码释放与公开协议路由的端到端 MySQL 集成测试。
import assert from "node:assert/strict";
import { createHash, createHmac, randomInt, randomUUID } from "node:crypto";
import { startLocalTestApp } from "./lib/local-test-app.mjs";

let passed = 0;

function check(name, condition) {
  assert(condition, name);
  passed++;
  console.log(`✓ ${name}`);
}

const app = await startLocalTestApp({ smsMock: true });
const createdUserIds = new Set();
const phones = new Set();
const emails = new Set();
const receipts = new Set();
const photo = randomUUID();
const receiptDigest = token => createHash("sha256").update(token).digest("hex");
const status = bearer => api("/api/v1/account/deletion-status", { bearer, includeOrigin: false });
const hmac = (value) => createHmac("sha256", app.smsRateLimitSecret).update(value).digest("hex");
const digest = (value) => hmac(value).slice(0, 56);
const sourceKey = `ip:${digest("shared")}`;
const phoneKey = (phone) => `phone:${digest(phone)}`;
const challengeKey = (phone) => `sms-login:${hmac(`phone:${phone}`)}`;
const captureKey = (phone) => `sms-test:${phone}`;

async function api(path, { method = "GET", body, cookie = "", bearer = "", includeOrigin = true } = {}) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (includeOrigin) headers.Origin = app.base;
  if (cookie) headers.Cookie = cookie;
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  const response = await fetch(app.base + path, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "manual",
    signal: AbortSignal.timeout(45_000),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    // HTML 页面响应按文本断言。
  }
  return { response, status: response.status, json, text };
}

async function newPhone() {
  for (let i = 0; i < 20; i++) {
    const phone = `+86198${String(randomInt(100_000_000)).padStart(8, "0")}`;
    const [[existing]] = await app.pool.execute(
      "SELECT COUNT(*) AS count FROM bodytrace_user WHERE phone_number = ?",
      [phone],
    );
    if (existing.count === 0 && !phones.has(phone)) {
      phones.add(phone);
      return phone;
    }
  }
  throw new Error("无法分配未占用的测试手机号");
}

async function loginWithPhone(phone) {
  await app.pool.execute(
    "DELETE FROM bodytrace_sms_rate_limit WHERE id IN (?, ?)",
    [sourceKey, phoneKey(phone)],
  );
  const sent = await api("/api/auth/phone-number/send-otp", {
    method: "POST",
    body: { phoneNumber: phone },
  });
  assert.equal(sent.status, 200);
  const [[capture]] = await app.pool.execute(
    "SELECT value FROM bodytrace_verification WHERE id = ?",
    [captureKey(phone)],
  );
  assert.ok(capture?.value);
  const verified = await api("/api/auth/phone-number/verify", {
    method: "POST",
    body: { phoneNumber: phone, code: capture.value },
  });
  assert.equal(verified.status, 200);
  createdUserIds.add(verified.json.user.id);
  const cookie = verified.response.headers
    .getSetCookie()
    .map((v) => v.split(";")[0])
    .join("; ");
  return { id: verified.json.user.id, token: verified.json.token, cookie };
}

try {
  // 1. 公开免登录协议接口与网页
  const legalApi = await api("/api/v1/legal", { includeOrigin: false });
  check(
    "GET /api/v1/legal 免登录返回 200 与完整隐私政策和用户协议",
    legalApi.status === 200 &&
      legalApi.json?.contactEmail === "xuwudi404@outlook.com" &&
      legalApi.json?.privacy?.title === "BodyTrace 隐私政策" &&
      legalApi.json?.terms?.title === "BodyTrace 用户协议",
  );
  const privacyPage = await api("/privacy", { includeOrigin: false });
  const termsPage = await api("/terms", { includeOrigin: false });
  check(
    "/privacy 与 /terms 免登录返回 200",
    privacyPage.status === 200 &&
      privacyPage.text.includes("BodyTrace 隐私政策") &&
      termsPage.status === 200 &&
      termsPage.text.includes("BodyTrace 用户协议"),
  );

  // 2. 移动端 Bearer（无 Origin）申请注销 + 7 天内重登自动恢复
  const phone = await newPhone();
  const firstLogin = await loginWithPhone(phone);
  const createdFood = await api("/api/v1/foods", {
    method: "POST",
    bearer: firstLogin.token,
    includeOrigin: false,
    body: { name: "冷静期保留测试食物", calories: 150, protein: 20, carbs: 10, fat: 3 },
  });
  assert.equal(createdFood.status, 201);

  const delRes = await api("/api/v1/account", {
    method: "DELETE",
    bearer: firstLogin.token,
    includeOrigin: false,
  });
  check(
    "DELETE /api/v1/account 支持移动端无 Origin 的 Bearer 请求并返回 7 天冷静期",
    delRes.status === 200 && delRes.json?.ok === true && delRes.json?.graceDays === 7,
  );

  receipts.add(receiptDigest(delRes.json.deletionReceipt));
  assert.equal((await status(delRes.json.deletionReceipt)).json.status, "pending");
  assert.equal((await status(firstLogin.token)).status, 404);
  const afterDel = await api("/api/v1/profile", {
    bearer: firstLogin.token,
    includeOrigin: false,
  });
  check("申请注销后原 Bearer 令牌与会话立即失效返回 401", afterDel.status === 401);

  const restoredLogin = await loginWithPhone(phone);
  check("7 天冷静期内同手机号重新登录恢复原 user.id", restoredLogin.id === firstLogin.id);
  assert.equal((await status(delRes.json.deletionReceipt)).json.status, "cancelled");
  const restoredProfile = await api("/api/v1/profile", {
    bearer: restoredLogin.token,
    includeOrigin: false,
  });
  const restoredFoods = await api("/api/v1/foods?q=冷静期保留测试食物", {
    bearer: restoredLogin.token,
    includeOrigin: false,
  });
  check(
    "7 天内重登自动写入 deletionRestoredAt 且保留历史业务记录",
    restoredProfile.status === 200 &&
      typeof restoredProfile.json?.profile?.deletionRestoredAt === "string" &&
      restoredFoods.json?.foods?.length === 1,
  );

  // 3. 满 7 天未登录惰性删除并释放手机号，重新登录创建全新隔离 user.id
  const delAgain = await api("/api/v1/account", {
    method: "DELETE",
    bearer: restoredLogin.token,
    includeOrigin: false,
  });
  assert.equal(delAgain.status, 200);
  const secondDigest = receiptDigest(delAgain.json.deletionReceipt);
  receipts.add(secondDigest);
  // 仅模拟数据库引用，不向 COS 上传真实对象。
  await app.pool.execute(
    "INSERT INTO bodytrace_meal_photo (id,user_id,date,meal_type,object_key,thumb_key,mime_type,byte_size,width,height,position,deleted_at) " +
      "VALUES (?,?,CURRENT_DATE,'body',?,?,'image/webp',100,4,4,0,UTC_TIMESTAMP(3))",
    [photo, firstLogin.id, photo + ".webp", photo + "_thumb.webp"],
  );
  await app.pool.execute(
    "UPDATE bodytrace_user SET deletion_requested_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 8 DAY) WHERE id = ?",
    [firstLogin.id],
  );

  const brandNewLogin = await loginWithPhone(phone);
  check("满 7 天后同手机号再次登录创建全新独立 user.id", brandNewLogin.id !== firstLogin.id);
  const newFoods = await api("/api/v1/foods?q=冷静期保留测试食物", {
    bearer: brandNewLogin.token,
    includeOrigin: false,
  });
  check("新账号完全隔离，无法读取已删除旧账号的私人数据", newFoods.status === 200 && newFoods.json?.foods?.length === 0);

  for (const [table, key] of [
    ["user", "id"], ["session", "user_id"], ["account", "user_id"], ["food", "user_id"],
    ["meal_photo", "user_id"], ["energy_consent", "user_id"],
  ]) {
    const [rows] = await app.pool.execute("SELECT 1 FROM bodytrace_" + table + " WHERE " + key + " = ?", [firstLogin.id]);
    check("旧账号已从 " + table + " 删除", rows.length === 0);
  }
  const [jobs] = await app.pool.execute(
    "SELECT payload FROM bodytrace_account_cleanup WHERE receipt_digest = ? AND kind='cos'", [secondDigest],
  );
  assert.deepEqual(jobs.map(row => row.payload).sort(), [photo + ".webp", photo + "_thumb.webp"]);
  assert.equal((await status(delAgain.json.deletionReceipt)).json.status, "processing");
  await app.pool.execute("DELETE FROM bodytrace_account_cleanup WHERE receipt_digest=?", [secondDigest]);
  assert.equal((await status(delAgain.json.deletionReceipt)).json.status, "completed");

  // 4. 邮箱账号同样支持满 7 天删除与释放
  const email = `cancel_${randomUUID()}@bodytrace.dev`;
  const password = "CancelFlow2026!";
  emails.add(email);
  const signup = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: { name: "注销测试邮箱", email, password },
  });
  assert.equal(signup.status, 200);
  const emailUserId = signup.json.user.id;
  createdUserIds.add(emailUserId);
  const emailCookie = signup.response.headers
    .getSetCookie()
    .map((v) => v.split(";")[0])
    .join("; ");
  const emailDelete = await api("/api/v1/account", { method: "DELETE", cookie: emailCookie });
  assert.equal(emailDelete.status, 200);
  receipts.add(receiptDigest(emailDelete.json.deletionReceipt));
  await app.pool.execute(
    "UPDATE bodytrace_user SET deletion_requested_at = DATE_SUB(UTC_TIMESTAMP(3), INTERVAL 8 DAY) WHERE id = ?",
    [emailUserId],
  );
  const expiredEmailSignIn = await api("/api/auth/sign-in/email", {
    method: "POST",
    body: { email, password },
  });
  check("满 7 天后旧邮箱密码登录被拒绝且触发删除释放", expiredEmailSignIn.status === 401);
  const reSignup = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: { name: "全新同邮箱账号", email, password },
  });
  createdUserIds.add(reSignup.json?.user?.id);
  check(
    "释放后的原邮箱可重新注册为全新 user.id",
    reSignup.status === 200 && reSignup.json?.user?.id !== emailUserId,
  );
} finally {
  try {
    await app.stop();
  } finally {
    try {
      for (const hash of receipts) {
        await app.pool.execute("DELETE FROM bodytrace_account_cleanup WHERE receipt_digest=?", [hash]);
        await app.pool.execute("DELETE FROM bodytrace_deletion_receipt WHERE digest=?", [hash]);
      }
      for (const uid of createdUserIds) {
        if (uid) await app.pool.execute("DELETE FROM bodytrace_user WHERE id = ?", [uid]);
      }
      for (const phone of phones) {
        await app.pool.execute(
          "DELETE FROM bodytrace_verification WHERE identifier IN (?, ?, ?)",
          [phone, challengeKey(phone), captureKey(phone)],
        );
      }
      for (const email of emails) {
        await app.pool.execute("DELETE FROM bodytrace_user WHERE email = ?", [email]);
      }
      for (const key of [sourceKey, ...Array.from(phones, phoneKey)]) {
        await app.pool.execute("DELETE FROM bodytrace_sms_rate_limit WHERE id = ?", [key]);
      }
    } finally {
      await app.pool.end();
    }
  }
}

console.log(`\n${passed} 项账号注销冷静期与合规协议端到端检查通过。`);
