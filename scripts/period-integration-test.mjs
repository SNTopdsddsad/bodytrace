import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startLocalTestApp } from "./lib/local-test-app.mjs";
import { todayStr } from "../src/lib/date.ts";

const app = await startLocalTestApp();
const createdEmails = [];

async function registerUser(base, label) {
  const email = `period-${label}-${randomUUID().slice(0, 8)}@test.bodytrace.invalid`;
  createdEmails.push(email);
  const res = await fetch(`${base}/api/auth/sign-up/email`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ name: label, email, password: "TestPassword123!" }),
  });
  assert.equal(res.status, 200, `注册测试账号 ${label} 失败`);
  const json = await res.json();
  const token = res.headers.get("set-auth-token") || json.token;
  assert.ok(token, "注册响应缺少 Bearer token");
  return { id: json.user.id, token };
}

async function api(base, user, path, method = "GET", body = undefined) {
  const headers = {};
  if (user) headers.Authorization = `Bearer ${user.token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, headers: res.headers, json: await res.json().catch(() => null) };
}

try {
  const today = todayStr();
  const a = await registerUser(app.base, "A");
  const b = await registerUser(app.base, "B");

  assert.equal((await api(app.base, null, "/api/v1/period")).status, 401);

  const initial = await api(app.base, a, "/api/v1/period");
  assert.equal(initial.status, 200);
  assert.equal(initial.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(initial.json, { enabled: false, revision: 0, today, entries: [], logs: {} });

  // 首次迁移导入
  const entryId = randomUUID();
  const imported = await api(app.base, a, "/api/v1/period/import", "POST", {
    enabled: true,
    entries: [{ id: entryId, start: today, end: null }],
    logs: { [today]: { feelings: ["well"], flow: "medium", note: "云端首条" } },
    expectedRevision: 0,
  });
  assert.equal(imported.status, 200);
  assert.equal(imported.json.revision, 1);

  // 重复导入被 409 拒绝
  const dupImport = await api(app.base, a, "/api/v1/period/import", "POST", {
    enabled: true,
    entries: [],
    logs: {},
    expectedRevision: 0,
  });
  assert.equal(dupImport.status, 409);
  assert.equal(dupImport.json.state.revision, 1);

  // 账号 B 可独立使用相同 UUID，互不干扰
  assert.equal((await api(app.base, b, "/api/v1/period", "PATCH", { enabled: true, expectedRevision: 0 })).status, 200);
  assert.equal(
    (await api(app.base, b, "/api/v1/period/entries", "PUT", { id: entryId, start: today, end: today, expectedRevision: 1 })).status,
    200,
  );

  // 账号 A 更新感受与笔记，过期版本返回 409
  assert.equal(
    (await api(app.base, a, `/api/v1/period/logs/${today}`, "PUT", {
      feelings: ["tired"], flow: "heavy", note: "晚些更新", expectedRevision: 0,
    })).status,
    409,
  );
  const updatedLog = await api(app.base, a, `/api/v1/period/logs/${today}`, "PUT", {
    feelings: ["tired"], flow: "heavy", note: "晚些更新", expectedRevision: 1,
  });
  assert.equal(updatedLog.status, 200);
  assert.equal(updatedLog.json.revision, 2);

  // 删除经期仅清流量保留体感和笔记
  const deleted = await api(app.base, a, `/api/v1/period/entries/${entryId}`, "DELETE", { expectedRevision: 2 });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.json.entries, []);
  assert.deepEqual(deleted.json.logs[today], { feelings: ["tired"], flow: null, note: "晚些更新" });

  // DELETE /api/v1/records 联动清空账号 A，不影响账号 B
  const cleared = await api(app.base, a, "/api/v1/records", "DELETE");
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.cleared.periodLogs, 1);
  const afterClearA = await api(app.base, a, "/api/v1/period");
  assert.equal(afterClearA.json.enabled, false);
  assert.equal(afterClearA.json.revision, 4);
  assert.deepEqual(afterClearA.json.logs, {});
  const afterClearB = await api(app.base, b, "/api/v1/period");
  assert.equal(afterClearB.json.entries.length, 1);

  console.log("生理期 MySQL 集成测试通过。");
} finally {
  try {
    await app.stop();
  } finally {
    try {
      for (const email of createdEmails) {
        await app.pool.execute("DELETE FROM bodytrace_user WHERE email = ?", [email]);
      }
    } finally {
      await app.pool.end();
    }
  }
}
