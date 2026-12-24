import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { require as requireTs } from "tsx/cjs/api";
import { createFakeAccountDb } from "./lib/account-test-db.mjs";

const {
  applyPeriodEntryMutation,
  periodSchemas,
  validatePeriodEntries,
  validatePeriodImport,
  validatePeriodLogUpdate,
} = requireTs("../src/lib/period.ts", import.meta.url);

const today = "2026-03-01";
const schemas = periodSchemas(today);
const plain = (value) => structuredClone(value);

test("生理期校验：拒绝未来日期、伪日期、倒挂区间、重叠与经期外流量", () => {
  const idA = randomUUID();
  const idB = randomUUID();
  assert.ok(schemas.toggle.safeParse({ enabled: true, expectedRevision: 0 }).success);
  assert.equal(schemas.toggle.safeParse({ enabled: true, expectedRevision: -1 }).success, false);
  assert.equal(schemas.toggle.safeParse({ enabled: true, expectedRevision: 0, extra: 1 }).success, false);

  assert.ok(
    schemas.upsertEntry.safeParse({ id: idA.toUpperCase(), start: "2026-02-28", end: null, expectedRevision: 1 })
      .success,
  );
  // 大写 UUID 自动规范化为小写，避免 utf8mb4_bin 主键大小写不一致
  const normalized = schemas.upsertEntry.parse({
    id: idA.toUpperCase(),
    start: "2026-02-28",
    end: null,
    expectedRevision: 1,
  });
  assert.equal(normalized.id, idA.toLowerCase());

  for (const invalid of [
    { id: idA, start: "2026-02-29", end: null, expectedRevision: 0 }, // 非闰年 2/29
    { id: idA, start: "2026-03-02", end: null, expectedRevision: 0 }, // 未来日期
    { id: idA, start: "2026-02-20", end: "2026-02-19", expectedRevision: 0 }, // 结束早于开始
    { id: idA, start: "2026-02-20", end: "2026-03-02", expectedRevision: 0 }, // 结束晚于今天
    { id: idA, start: "0999-12-31", end: null, expectedRevision: 0 }, // 早于下限
  ]) {
    assert.equal(schemas.upsertEntry.safeParse(invalid).success, false);
  }

  // 正常跨年与闰年区间
  const okEntries = validatePeriodEntries(
    [
      { id: idA, start: "2024-02-28", end: "2024-03-01" },
      { id: idB, start: "2026-02-27", end: null },
    ],
    today,
  );
  assert.equal(okEntries.ok, true);

  // 进行中经期后面不能再出现更晚经期，相邻经期首尾相连也算重叠
  assert.equal(
    validatePeriodEntries(
      [
        { id: idA, start: "2026-02-01", end: null },
        { id: idB, start: "2026-02-20", end: "2026-02-24" },
      ],
      today,
    ).ok,
    false,
  );
  assert.equal(
    validatePeriodEntries(
      [
        { id: idA, start: "2026-02-01", end: "2026-02-05" },
        { id: idB, start: "2026-02-05", end: "2026-02-08" },
      ],
      today,
    ).ok,
    false,
  );

  // 流量只能在已记经期内填写
  assert.equal(
    validatePeriodLogUpdate([{ id: idA, start: "2026-02-01", end: "2026-02-05" }], "2026-02-06", {
      feelings: ["well"],
      flow: "light",
      note: "",
    }, today).ok,
    false,
  );
  assert.equal(
    validatePeriodLogUpdate([{ id: idA, start: "2026-02-01", end: "2026-02-05" }], "2026-02-06", {
      feelings: ["well"],
      flow: null,
      note: "  心情不错  ",
    }, today).ok,
    true,
  );
});

test("修改或删除经期只清理移出区间的流量，保留体感与笔记；清空后为空的日志自动移除", () => {
  const id = randomUUID();
  const initialEntries = [{ id, start: "2026-02-20", end: "2026-02-25" }];
  const initialLogs = {
    "2026-02-20": { feelings: [], flow: "light", note: "" },
    "2026-02-21": { feelings: ["cramps", "well"], flow: "heavy", note: "暖宝宝" },
    "2026-02-24": { feelings: ["tired"], flow: "medium", note: "" },
  };

  // 缩短经期至 2/23–2/25：2/20 只有流量被删，2/21 保留体感与笔记仅清流量，2/24 保留流量
  const shrunk = applyPeriodEntryMutation(
    initialEntries,
    initialLogs,
    { kind: "upsert", entry: { id, start: "2026-02-23", end: "2026-02-25" } },
    today,
  );
  assert.equal(shrunk.ok, true);
  assert.deepEqual(shrunk.deletedLogDates, ["2026-02-20"]);
  assert.deepEqual(shrunk.updatedLogs, [
    { date: "2026-02-21", log: { feelings: ["well", "cramps"], flow: null, note: "暖宝宝" } },
  ]);
  assert.equal(shrunk.logs["2026-02-20"], undefined);
  assert.deepEqual(shrunk.logs["2026-02-24"], { feelings: ["tired"], flow: "medium", note: "" });

  // 删除整段经期：2/24 流量被清除但保留 tired 体感
  const deleted = applyPeriodEntryMutation(
    shrunk.entries,
    shrunk.logs,
    { kind: "delete", id },
    today,
  );
  assert.equal(deleted.ok, true);
  assert.deepEqual(deleted.entries, []);
  assert.deepEqual(deleted.logs["2026-02-24"], { feelings: ["tired"], flow: null, note: "" });
  assert.deepEqual(deleted.logs["2026-02-21"], { feelings: ["well", "cramps"], flow: null, note: "暖宝宝" });
});

test("服务层全流程：开关、增删改、乐观锁 409、账号隔离、首次迁移与清空递增版本号防复活", async () => {
  const { store, periodService } = createFakeAccountDb({
    users: [
      { id: "u-a", deletedAt: null, deletionRequestedAt: null },
      { id: "u-b", deletedAt: null, deletionRequestedAt: null },
      { id: "u-del", deletedAt: null, deletionRequestedAt: new Date("2026-02-28T00:00:00Z") },
    ],
  });

  // 注销冷静期账号写操作一律返回 unauthorized
  assert.equal(
    (await periodService.setPeriodEnabled("u-del", true, 0, today)).status,
    "unauthorized",
  );

  // 初始空白状态
  const initA = await periodService.getPeriodJournal("u-a", today);
  assert.deepEqual(plain(initA), { enabled: false, revision: 0, today, entries: [], logs: {} });

  // 未开启前拒绝写入经期
  const entryId = randomUUID();
  const closedWrite = await periodService.upsertPeriodEntry(
    "u-a",
    { id: entryId, start: "2026-02-25", end: null, expectedRevision: 0 },
    today,
  );
  assert.equal(closedWrite.status, "conflict");
  assert.equal(closedWrite.state.enabled, false);

  // 开启 -> 写入经期 -> 写体感与流量 -> 过时版本写入被 409 拦截并带回最新状态
  const enabledRes = await periodService.setPeriodEnabled("u-a", true, 0, today);
  assert.equal(enabledRes.status, "ok");
  assert.equal(enabledRes.state.revision, 1);

  const staleToggle = await periodService.setPeriodEnabled("u-a", false, 0, today);
  assert.equal(staleToggle.status, "conflict");
  assert.equal(staleToggle.state.revision, 1);
  assert.equal(staleToggle.state.enabled, true);

  const created = await periodService.upsertPeriodEntry(
    "u-a",
    { id: entryId, start: "2026-02-25", end: null, expectedRevision: 1 },
    today,
  );
  assert.equal(created.status, "ok");
  assert.equal(created.state.revision, 2);

  const logged = await periodService.upsertPeriodLog(
    "u-a",
    "2026-02-25",
    { feelings: ["irritable", "well"], flow: "medium", note: "  休息一下  ", expectedRevision: 2 },
    today,
  );
  assert.equal(logged.status, "ok");
  assert.equal(logged.state.revision, 3);
  assert.deepEqual(plain(logged.state.logs["2026-02-25"]), {
    feelings: ["well", "irritable"],
    flow: "medium",
    note: "休息一下",
  });

  // 账号 B 用相同 UUID 写入，完全隔离互不干扰
  const enabledB = await periodService.setPeriodEnabled("u-b", true, 0, today);
  assert.equal(enabledB.status, "ok");
  const createdB = await periodService.upsertPeriodEntry(
    "u-b",
    { id: entryId, start: "2026-02-10", end: "2026-02-14", expectedRevision: 1 },
    today,
  );
  assert.equal(createdB.status, "ok");

  // 账号 A 关闭开关时历史保留，再打开依然完整
  const hidden = await periodService.setPeriodEnabled("u-a", false, 3, today);
  assert.equal(hidden.status, "ok");
  assert.equal(hidden.state.entries.length, 1);
  const reopened = await periodService.setPeriodEnabled("u-a", true, 4, today);
  assert.equal(reopened.status, "ok");
  assert.equal(reopened.state.entries.length, 1);

  // 账号 A 删除经期：保留体感和笔记，清除流量
  const deleted = await periodService.deletePeriodEntry("u-a", entryId, 5, today);
  assert.equal(deleted.status, "ok");
  assert.deepEqual(plain(deleted.state.entries), []);
  assert.deepEqual(plain(deleted.state.logs["2026-02-25"]), {
    feelings: ["well", "irritable"],
    flow: null,
    note: "休息一下",
  });

  // 清空该日日志（全空即删除）
  const emptiedLog = await periodService.upsertPeriodLog(
    "u-a",
    "2026-02-25",
    { feelings: [], flow: null, note: "   ", expectedRevision: 6 },
    today,
  );
  assert.equal(emptiedLog.status, "ok");
  assert.deepEqual(plain(emptiedLog.state.logs), {});

  // 彻底清除后 revision 递增（变为 8），且拒绝旧版本的迁移导入和旧修改，同时不影响账号 B
  const erased = await periodService.erasePeriodJournal("u-a", today);
  assert.equal(erased.enabled, false);
  assert.equal(erased.revision, 8);
  assert.deepEqual(plain(erased.entries), []);
  assert.deepEqual(plain(erased.logs), {});
  assert.equal(store.periodEntry.filter((row) => row.userId === "u-b").length, 1);

  const replayImport = await periodService.importPeriodJournal(
    "u-a",
    {
      enabled: true,
      entries: [{ id: randomUUID(), start: "2026-02-01", end: "2026-02-05" }],
      logs: {},
    },
    today,
  );
  assert.equal(replayImport.status, "conflict");
  assert.equal(replayImport.state.revision, 8);
});

test("旧版本机记录首次迁移：云端为空时原子导入并置 revision=1，云端已有数据时拒绝覆盖", async () => {
  const { periodService } = createFakeAccountDb({
    users: [{ id: "u-legacy", deletedAt: null, deletionRequestedAt: null }],
  });
  const legacyId = randomUUID();
  const payload = {
    enabled: true,
    entries: [{ id: legacyId, start: "2026-02-01", end: "2026-02-05" }],
    logs: {
      "2026-02-01": { feelings: ["sweet"], flow: "heavy", note: "旧机记录" },
      "2026-02-10": { feelings: [], flow: null, note: "   " }, // 空日志自动忽略
    },
  };
  assert.equal(validatePeriodImport(payload, today).ok, true);

  const imported = await periodService.importPeriodJournal("u-legacy", payload, today);
  assert.equal(imported.status, "ok");
  assert.equal(imported.state.revision, 1);
  assert.equal(imported.state.enabled, true);
  assert.equal(imported.state.entries.length, 1);
  assert.deepEqual(plain(imported.state.logs), {
    "2026-02-01": { feelings: ["sweet"], flow: "heavy", note: "旧机记录" },
  });

  // 第二台旧设备再次尝试迁移必须返回 409 并保留云端已有状态
  const secondImport = await periodService.importPeriodJournal(
    "u-legacy",
    { enabled: true, entries: [{ id: randomUUID(), start: "2026-01-01", end: "2026-01-05" }], logs: {} },
    today,
  );
  assert.equal(secondImport.status, "conflict");
  assert.equal(secondImport.state.revision, 1);
  assert.equal(secondImport.state.entries[0].id, legacyId);
});
