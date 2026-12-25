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

  // 从空账号开启，添加一段经期并在另一台设备写入当天笔记。
  const entryId = randomUUID();
  const enabled = await api(app.base, a, "/api/v1/period", "PATCH", { enabled: true, expectedRevision: 0 });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.json.revision, 1);
  const created = await api(app.base, a, "/api/v1/period/entries", "PUT", {
    id: entryId, start: today, end: null, expectedRevision: 1,
  });
  assert.equal(created.status, 200);
  assert.equal(created.json.revision, 2);
  const firstLog = await api(app.base, a, `/api/v1/period/logs/${today}`, "PUT", {
    feelings: ["well"], flow: "medium", note: "云端首条", expectedRevision: 2,
  });
  assert.equal(firstLog.status, 200);
  assert.equal(firstLog.json.revision, 3);

  // 账号 B 可独立使用相同 UUID，互不干扰
  assert.equal((await api(app.base, b, "/api/v1/period", "PATCH", { enabled: true, expectedRevision: 0 })).status, 200);
  assert.equal(
    (await api(app.base, b, "/api/v1/period/entries", "PUT", { id: entryId, start: today, end: today, expectedRevision: 1 })).status,
    200,
  );

  // 账号 A 的旧设备不能覆盖新笔记，也不能未经重新确认清空。
  const stale = await api(app.base, a, `/api/v1/period/logs/${today}`, "PUT", {
    feelings: ["tired"], flow: null, note: "", expectedRevision: 2,
  });
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.json.state, firstLog.json);
  assert.equal((await api(app.base, a, "/api/v1/period", "DELETE")).status, 400);
  const staleClear = await api(app.base, a, "/api/v1/period", "DELETE", { expectedRevision: 2 });
  assert.equal(staleClear.status, 409);
  assert.deepEqual(staleClear.json.state, firstLog.json);
  assert.deepEqual((await api(app.base, a, "/api/v1/period")).json, firstLog.json);
  const updatedLog = await api(app.base, a, `/api/v1/period/logs/${today}`, "PUT", {
    feelings: ["tired"], flow: "heavy", note: "晚些更新", expectedRevision: 3,
  });
  assert.equal(updatedLog.status, 200);
  assert.equal(updatedLog.json.revision, 4);

  // 删除经期仅清流量保留体感和笔记
  const deleted = await api(app.base, a, `/api/v1/period/entries/${entryId}`, "DELETE", { expectedRevision: 4 });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.json.entries, []);
  assert.deepEqual(deleted.json.logs[today], { feelings: ["tired"], flow: null, note: "晚些更新" });

  // DELETE /api/v1/records 联动清空账号 A，不影响账号 B
  const cleared = await api(app.base, a, "/api/v1/records", "DELETE");
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.cleared.periodLogs, 1);
  const afterClearA = await api(app.base, a, "/api/v1/period");
  assert.equal(afterClearA.json.enabled, false);
  assert.equal(afterClearA.json.revision, 6);
  assert.deepEqual(afterClearA.json.logs, {});
  const afterClearB = await api(app.base, b, "/api/v1/period");
  assert.equal(afterClearB.json.entries.length, 1);

  const erased = await api(app.base, b, "/api/v1/period", "DELETE", { expectedRevision: 2 });
  assert.equal(erased.status, 200);
  assert.deepEqual(erased.json, { enabled: false, revision: 3, today, entries: [], logs: {} });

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
