// 专用 MySQL 与独立 Next 应用，不使用真实设备、推送通道或已有账号。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startLocalTestApp } from "./lib/local-test-app.mjs";

const { base, pool, stop } = await startLocalTestApp();
const emails = [];
let checks = 0;
async function call(auth, path, method = "GET", body, expected = 200) {
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (auth?.token) headers.Authorization = "Bearer " + auth.token;
  if (auth?.widget) headers["X-Widget-Token"] = auth.widget;
  if (auth?.cookie) Object.assign(headers, { Cookie: auth.cookie, Origin: base });
  if (path === "/api/auth/sign-up/email") headers.Origin = base;
  const response = await fetch(base + path, {
    method, headers, redirect: "error", signal: AbortSignal.timeout(60_000),
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  assert.equal(response.status, expected, method + " " + path + " 状态异常");
  checks++;
  return result;
}

async function signup() {
  const email = randomUUID() + "@m45.bodytrace.invalid";
  emails.push(email);
  const created = await call(null, "/api/auth/sign-up/email", "POST", {
    name: "同桌合成样本", email, password: randomUUID() + "Aa7!",
  });
  assert.ok(created.token && created.user.id);
  return { token: created.token, id: created.user.id };
}
const buddy = "/api/v1/buddy";
const devices = "/api/v1/devices/push-token";
const widget = (token, status = 200) => call({ widget: token }, buddy + "/widget-snapshot", "GET", undefined, status);
const bind = async (a, b) => {
  const { invite } = await call(a, buddy + "/invite", "POST", undefined, 201);
  const { linkId } = await call(b, buddy + "/bind", "POST", { code: invite.code }, 201);
  assert.ok(linkId);
  return linkId;
};
const device = async (account, id, expectedLinkId) => {
  const reply = await call(account, devices, "PUT", { deviceId: id, platform: "ios", apnsEnvironment: "sandbox", expectedLinkId });
  assert.ok(reply.device.widgetToken);
  return reply.device.widgetToken;
};

try {
  const a = await signup();
  const b = await signup();
  const c = await signup();
  const old = await bind(a, b);
  const aID = randomUUID();
  const first = await device(a, aID, old);
  const second = await device(b, randomUUID());
  await widget(first);
  await widget(second);
  await call(a, buddy + "/preferences", "PATCH", { sharePhotos: false });
  await call(a, buddy + "/preferences", "PATCH", { expectedLinkId: old, shareCalories: false });
  const note = { requestId: randomUUID(), presetKey: "cheer", expectedLinkId: old };
  const sent = await call(a, buddy + "/nudge", "POST", note, 201);
  assert.equal(sent.linkId, old);
  const repeated = await call(a, buddy + "/nudge", "POST", note);
  assert.equal(sent.nudge.id, repeated.nudge.id);
  await call(b, buddy + "/nudges/read", "POST");
  await call(a, buddy, "DELETE", "{", 400);
  await call(a, devices, "DELETE", "{", 400);
  await widget(first);
  await call(a, buddy, "DELETE", { expectedLinkId: old });
  await widget(first, 401);
  await widget(second, 401);
  const current = await bind(a, c);
  const third = await device(a, aID, current);
  const other = await device(c, randomUUID(), current);
  const stale = { expectedLinkId: old };
  // 换桌后同时送达前一段关系的写入，不得作用到新的绑定或设备。
  const conflicts = await Promise.all([
    call(a, buddy + "/preferences", "PATCH", { ...stale, sharePhotos: false }, 409),
    call(a, buddy + "/nudge", "POST", note, 409),
    call(a, buddy + "/nudges/read", "POST", stale, 409),
    call(a, buddy, "DELETE", stale, 409),
    call(a, devices, "PUT", { ...stale, deviceId: aID }, 409),
  ]);
  for (const response of conflicts) assert.equal(response.code, "BUDDY_LINK_CHANGED");
  const today = await call(a, buddy + "/today");
  assert.equal(today.linkId, current);
  assert.equal(today.myPreferences.sharePhotos, true);
  assert.equal(today.todayNudges.length, 0);
  await widget(third);
  await widget(other);
  await call(a, "/api/v1/records", "DELETE");
  await widget(third, 401);
  await widget(other);
  const fresh = await device(a, randomUUID(), current);
  await call(c, "/api/v1/account", "DELETE");
  await widget(fresh, 401);
  await widget(other, 401);
  assert.equal((await call(a, buddy + "/today")).isBound, false);
  await bind(b, a);
  const logout = await device(a, randomUUID());
  await widget(logout);
  await call(a, "/api/auth/sign-out", "POST", {});
  await widget(logout, 401);
  const [rows] = await pool.execute("SELECT id FROM bodytrace_device_token WHERE user_id = ?", [a.id]);
  assert.equal(rows.length, 0);
  await call(b, buddy, "DELETE");
  console.log("饭搭子换绑、注销、清空、设备回收和旧端兼容通过，请求数", checks);
} finally {
  try { await stop(); } finally {
    try {
      for (const email of emails) await pool.execute("DELETE FROM bodytrace_user WHERE email = ?", [email]);
    } finally { await pool.end(); }
  }
}
