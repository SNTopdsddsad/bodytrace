import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startLocalTestApp } from "./lib/local-test-app.mjs";

const { base, pool, stop } = await startLocalTestApp();
const emails = [];
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());

function shift(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const yesterday = shift(today, -1);
const lastWeekDay = shift(today, -7);
const twoWeeksAgoDay = shift(today, -14);
const tomorrow = shift(today, 1);

let passed = 0;

function check(name, condition) {
  assert(condition, name);
  passed += 1;
  console.log(`✓ ${name}`);
}

async function api(user, path, method = "GET", body, origin = base) {
  const response = await fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      Cookie: user?.cookie ?? "",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "manual",
    signal: AbortSignal.timeout(45_000),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    /* HTML 页面响应保留 text。 */
  }
  return { status: response.status, json, text, response };
}

async function signup() {
  const email = `workout_${randomUUID()}@bodytrace.dev`;
  emails.push(email);
  const result = await api(null, "/api/auth/sign-up/email", "POST", {
    name: "力量训练集成测试",
    email,
    password: "WorkoutTest2026!",
  });
  assert.equal(result.status, 200);
  return {
    id: result.json.user.id,
    cookie: result.response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; "),
  };
}

try {
  const a = await signup();
  const b = await signup();

  check("未登录无法读取训练面板", (await api(null, "/api/v1/workouts")).status === 401);
  check("非法日期查询返回 400", (await api(a, "/api/v1/workouts?date=2026-02-30")).status === 400);
  check("未来日期查询返回 400", (await api(a, `/api/v1/workouts?date=${tomorrow}`)).status === 400);

  // 1. 动作新建、幂等重放、编号冲突、排序
  const benchReqId = randomUUID();
  const benchRes1 = await api(a, "/api/v1/workouts/exercises", "POST", {
    requestId: benchReqId,
    name: "杠铃平板卧推 🏋️",
    note: "杠铃总重",
  });
  assert.equal(benchRes1.status, 201);
  const bench = benchRes1.json.exercise;

  const benchReplay = await api(a, "/api/v1/workouts/exercises", "POST", {
    requestId: benchReqId,
    name: "杠铃平板卧推 🏋️",
    note: "杠铃总重",
  });
  check(
    "新建动作同 requestId 幂等重放返回 200 且同一 ID",
    benchReplay.status === 200 && benchReplay.json.exercise.id === bench.id,
  );

  const benchConflict = await api(a, "/api/v1/workouts/exercises", "POST", {
    requestId: benchReqId,
    name: "不同动作名",
    note: null,
  });
  check("同一 requestId 用于不同动作内容返回 409", benchConflict.status === 409);

  const squatRes = await api(a, "/api/v1/workouts/exercises", "POST", {
    name: "杠铃深蹲",
    note: null,
  });
  assert.equal(squatRes.status, 201);
  const squat = squatRes.json.exercise;

  const rowRes = await api(a, "/api/v1/workouts/exercises", "POST", {
    name: "高位下拉",
    note: "固定器械",
  });
  assert.equal(rowRes.status, 201);
  const row = rowRes.json.exercise;

  const reorderRes = await api(a, "/api/v1/workouts/exercises/reorder", "POST", {
    exerciseIds: [squat.id, bench.id, row.id],
  });
  assert.equal(reorderRes.status, 200);
  const listAfterReorder = (await api(a, "/api/v1/workouts/exercises")).json.exercises;
  check(
    "动作批量排序按新顺序返回",
    listAfterReorder[0].id === squat.id &&
      listAfterReorder[1].id === bench.id &&
      listAfterReorder[2].id === row.id,
  );

  // 2. 跨账号隔离检查
  check(
    "账号 B 无法查看账号 A 单动作详情",
    (await api(b, `/api/v1/workouts/exercises/${bench.id}`)).status === 404,
  );
  check(
    "账号 B 无法修改账号 A 动作",
    (await api(b, `/api/v1/workouts/exercises/${bench.id}`, "PATCH", { name: "篡改" })).status === 404,
  );
  check(
    "账号 B 无法为账号 A 的动作打卡",
    (
      await api(b, "/api/v1/workouts/logs", "POST", {
        requestId: randomUUID(),
        log: { exerciseId: bench.id, date: today, sets: [{ weightKg: 60, reps: 8 }] },
      })
    ).status === 404,
  );

  // 3. 多日期补录打卡、较上次对比与历史新高
  // 先记两周前基准：60kg × 8 × 3 = 1440 kg
  const log1Req = randomUUID();
  const log1Res = await api(a, "/api/v1/workouts/logs", "POST", {
    requestId: log1Req,
    log: {
      exerciseId: bench.id,
      date: twoWeeksAgoDay,
      sets: [
        { weightKg: 60, reps: 8 },
        { weightKg: 60, reps: 8 },
        { weightKg: 60, reps: 8 },
      ],
      note: "基准次",
    },
  });
  assert.equal(log1Res.status, 201);
  const log1 = log1Res.json.entry;
  check(
    "首次打卡标记首次记录且不标新高",
    log1.totalVolumeKg === 1440 &&
      log1.maxWeightKg === 60 &&
      log1.comparison.isFirstRecord === true &&
      log1.comparison.isVolumePr === false &&
      log1.comparison.isMaxWeightPr === false,
  );

  // 同 requestId 幂等重放 & 同日不同 requestId 拒绝重复打卡
  const log1Replay = await api(a, "/api/v1/workouts/logs", "POST", {
    requestId: log1Req,
    log: {
      exerciseId: bench.id,
      date: twoWeeksAgoDay,
      sets: [
        { weightKg: 60, reps: 8 },
        { weightKg: 60, reps: 8 },
        { weightKg: 60, reps: 8 },
      ],
      note: "基准次",
    },
  });
  check("打卡同 requestId 重放返回 200 且同一记录", log1Replay.status === 200 && log1Replay.json.entry.id === log1.id);

  const dupSameDay = await api(a, "/api/v1/workouts/logs", "POST", {
    requestId: randomUUID(),
    log: {
      exerciseId: bench.id,
      date: twoWeeksAgoDay,
      sets: [{ weightKg: 60, reps: 8 }],
    },
  });
  check("同动作同日新 requestId 重复打卡返回 409", dupSameDay.status === 409);

  // 拒绝未来日期打卡
  const futureRes = await api(a, "/api/v1/workouts/logs", "POST", {
    requestId: randomUUID(),
    log: {
      exerciseId: bench.id,
      date: tomorrow,
      sets: [{ weightKg: 65, reps: 5 }],
    },
  });
  check("未来日期打卡返回 400", futureRes.status === 400);

  // 上周打卡：62.5kg × 8 × 3 = 1500 kg -> 容量 +60 (+4.2%), 重量 +2.5, 双新高
  const log2Res = await api(a, "/api/v1/workouts/logs", "POST", {
    requestId: randomUUID(),
    log: {
      exerciseId: bench.id,
      date: lastWeekDay,
      sets: [
        { weightKg: 62.5, reps: 8 },
        { weightKg: 62.5, reps: 8 },
        { weightKg: 62.5, reps: 8 },
      ],
    },
  });
  assert.equal(log2Res.status, 201);
  const log2 = log2Res.json.entry;
  check(
    "第二次打卡准确计算较上次变化与双新高",
    log2.totalVolumeKg === 1500 &&
      log2.comparison.previousDate === twoWeeksAgoDay &&
      log2.comparison.volumeDeltaKg === 60 &&
      log2.comparison.maxWeightDeltaKg === 2.5 &&
      log2.comparison.isVolumePr === true &&
      log2.comparison.isMaxWeightPr === true,
  );

  // 今天打卡：62.5 × 9, 62.5 × 9, 62.5 × 8 = 1625 kg -> 容量新高，最大重量持平不算重量新高
  const log3Request = {
    requestId: randomUUID(),
    log: {
      exerciseId: bench.id,
      date: today,
      sets: [
        { weightKg: 62.5, reps: 9 },
        { weightKg: 62.5, reps: 9 },
        { weightKg: 62.5, reps: 8 },
      ],
    },
  };
  const log3Res = await api(a, "/api/v1/workouts/logs", "POST", log3Request);
  assert.equal(log3Res.status, 201);
  const log3 = log3Res.json.entry;
  check(
    "同重量加次数触发容量新高、不误报重量新高",
    log3.totalVolumeKg === 1625 &&
      log3.comparison.volumeDeltaKg === 125 &&
      log3.comparison.maxWeightDeltaKg === 0 &&
      log3.comparison.isVolumePr === true &&
      log3.comparison.isMaxWeightPr === false,
  );

  // 4. 乐观锁编辑、丢包重放与版本冲突
  const patchPayload = {
    version: 1,
    log: {
      sets: [
        { weightKg: 65, reps: 8 },
        { weightKg: 65, reps: 8 },
        { weightKg: 62.5, reps: 8 },
      ],
      note: "加片成功",
    },
  };
  const patched1 = await api(a, `/api/v1/workouts/logs/${log3.id}`, "PATCH", patchPayload);
  assert.equal(patched1.status, 200);
  check(
    "编辑打卡重算容量、最大重量与双新高且 version 递增",
    patched1.json.entry.version === 2 &&
      patched1.json.entry.totalVolumeKg === 1540 &&
      patched1.json.entry.maxWeightKg === 65 &&
      patched1.json.entry.comparison.isVolumePr === true &&
      patched1.json.entry.comparison.isMaxWeightPr === true,
  );

  // 丢包同内容重试仍返回 200
  const patchedReplay = await api(a, `/api/v1/workouts/logs/${log3.id}`, "PATCH", patchPayload);
  check("乐观锁丢包同内容重试返回 200", patchedReplay.status === 200 && patchedReplay.json.entry.version === 2);

  const originalReplay = await api(a, "/api/v1/workouts/logs", "POST", log3Request);
  check("编辑后重放原始新增请求返回同一条最新记录", originalReplay.status === 200 &&
    originalReplay.json.entry.id === log3.id && originalReplay.json.entry.version === 2 &&
    originalReplay.json.entry.totalVolumeKg === 1540);
  const editedReplay = await api(a, "/api/v1/workouts/logs", "POST", {
    ...log3Request, log: { ...log3Request.log, ...patchPayload.log },
  });
  check("用原编号提交修改后的内容仍然冲突", editedReplay.status === 409);

  // 过期版本改不同内容返回 409
  const stalePatch = await api(a, `/api/v1/workouts/logs/${log3.id}`, "PATCH", {
    version: 1,
    log: { sets: [{ weightKg: 50, reps: 5 }], note: null },
  });
  check("过期版本修改不同内容返回 409", stalePatch.status === 409);

  // 5. 软删阻止旧 requestId 重放，但允许同日重新打卡
  const delReqId = randomUUID();
  const tempLogRes = await api(a, "/api/v1/workouts/logs", "POST", {
    requestId: delReqId,
    log: { exerciseId: squat.id, date: today, sets: [{ weightKg: 80, reps: 8 }] },
  });
  assert.equal(tempLogRes.status, 201);
  const tempLog = tempLogRes.json.entry;

  check(
    "删除打卡版本不匹配返回 409",
    (await api(a, `/api/v1/workouts/logs/${tempLog.id}`, "DELETE", { version: 9 })).status === 409,
  );
  const delOk = await api(a, `/api/v1/workouts/logs/${tempLog.id}`, "DELETE", { version: 1 });
  check("删除打卡成功返回 200", delOk.status === 200);
  const delReplay = await api(a, `/api/v1/workouts/logs/${tempLog.id}`, "DELETE", { version: 1 });
  check("同版本重复删除幂等返回 200", delReplay.status === 200);

  const resurrectRes = await api(a, "/api/v1/workouts/logs", "POST", {
    requestId: delReqId,
    log: { exerciseId: squat.id, date: today, sets: [{ weightKg: 80, reps: 8 }] },
  });
  check("删除后旧 requestId 重放返回 409 阻止复活", resurrectRes.status === 409);

  const recheckRes = await api(a, "/api/v1/workouts/logs", "POST", {
    requestId: randomUUID(),
    log: { exerciseId: squat.id, date: today, sets: [{ weightKg: 85, reps: 8 }] },
  });
  check("删除后可用新 requestId 在同日重新打卡", recheckRes.status === 201);

  // 6. 动作改名不断曲线；面板 previousByExercise、周复盘与单动作详情
  const renameRes = await api(a, `/api/v1/workouts/exercises/${bench.id}`, "PATCH", {
    name: "自由杠铃卧推",
  });
  assert.equal(renameRes.status, 200);

  const detailRes = await api(a, `/api/v1/workouts/exercises/${bench.id}`);
  assert.equal(detailRes.status, 200);
  const detail = detailRes.json;
  check(
    "单动作详情改名后曲线连续、倒序排列且历史新高摘要准确",
    detail.exercise.name === "自由杠铃卧推" &&
      detail.summary.totalSessions === 3 &&
      detail.summary.bestVolume.valueKg === 1540 &&
      detail.summary.bestMaxWeight.valueKg === 65 &&
      detail.history[0].date === today &&
      detail.history[0].exerciseName === "自由杠铃卧推" &&
      detail.history[2].date === twoWeeksAgoDay,
  );

  const dashboard = (await api(a, `/api/v1/workouts?date=${today}`)).json;
  check(
    "训练面板提供上次参考与自然周复盘对比",
    dashboard.previousByExercise[bench.id]?.date === lastWeekDay &&
      dashboard.dayLogs.length === 2 &&
      dashboard.weekReview.current.trainingDays >= 1 &&
      dashboard.weekReview.current.exerciseCheckins >= 2 &&
      dashboard.weekReview.previous.totalVolumeKg === 1500,
  );

  // 7. 删除动作保留历史打卡快照（exerciseId 置空）
  const rowLogRes = await api(a, "/api/v1/workouts/logs", "POST", {
    requestId: randomUUID(),
    log: { exerciseId: row.id, date: yesterday, sets: [{ weightKg: 45, reps: 12 }] },
  });
  assert.equal(rowLogRes.status, 201);
  const deleteRowEx = await api(a, `/api/v1/workouts/exercises/${row.id}`, "DELETE");
  assert.equal(deleteRowEx.status, 200);
  const yestDash = (await api(a, `/api/v1/workouts?date=${yesterday}`)).json;
  check(
    "删除动作后历史打卡保留动作名称快照与容量",
    yestDash.dayLogs.length === 1 &&
      yestDash.dayLogs[0].exerciseId === null &&
      yestDash.dayLogs[0].exerciseName === "高位下拉" &&
      yestDash.dayLogs[0].totalVolumeKg === 540,
  );

  // 8. 页面 SSR 渲染验证
  check("训练主页 /workouts 正常渲染 200", (await api(a, "/workouts")).status === 200);
  check("训练周复盘 /workouts?tab=weekly 正常渲染 200", (await api(a, "/workouts?tab=weekly")).status === 200);
  const beforeLogs = shift(twoWeeksAgoDay, -1);
  const managePage = await api(a, `/workouts?tab=manage&date=${beforeLogs}`);
  check("直达历史日期的管理页时，打卡提示注明截至日期", managePage.status === 200 &&
    managePage.text.includes("在练动作清单") && managePage.text.includes(`截至 ${beforeLogs} 暂无打卡记录`));
  check(
    "单动作详情页 /workouts/exercises/:id 正常渲染 200",
    (await api(a, `/workouts/exercises/${bench.id}`)).status === 200,
  );
  const crossPage = await api(b, `/workouts/exercises/${bench.id}`);
  check(
    "账号 B 访问账号 A 单动作详情页进入 404 边界且不泄露动作信息",
    (crossPage.status === 404 ||
      crossPage.text.includes("NEXT_HTTP_ERROR_FALLBACK;404") ||
      crossPage.text.includes("动作不存在")) &&
      !crossPage.text.includes("自由杠铃卧推"),
  );

  // 9. 一键清空清空训练日志（含软删行），保留动作清单与历史 training_record
  const bEx = (
    await api(b, "/api/v1/workouts/exercises", "POST", { name: "账号B动作" })
  ).json.exercise;
  const bRequest = {
    requestId: randomUUID(),
    log: { exerciseId: bEx.id, date: today, sets: [{ weightKg: 40, reps: 10 }] },
  };
  const bEntry = (await api(b, "/api/v1/workouts/logs", "POST", bRequest)).json.entry;

  const clearRes = await api(a, "/api/v1/records", "DELETE");
  assert.equal(clearRes.status, 200);
  // a 建过 log1, log2, log3, tempLog(软删), recheckRes, rowLogRes 共 6 行
  check(
    "一键清空硬删账号 A 全部训练日志（含软删）并保留动作清单",
    clearRes.json.cleared.workoutLogs === 6 &&
      (await api(a, "/api/v1/workouts/exercises")).json.exercises.length === 2 &&
      (await api(a, `/api/v1/workouts?date=${today}`)).json.dayLogs.length === 0,
  );
  check(
    "一键清空不影响账号 B 的训练记录",
    (await api(b, `/api/v1/workouts?date=${today}`)).json.dayLogs.length === 1,
  );

  // 两次旧打卡都在复盘窗口外，较上次参考与历史峰值来自不同记录。
  for (const [daysAgo, weightKg] of [[60, 60], [35, 30]]) {
    const result = await api(b, "/api/v1/workouts/logs", "POST", {
      requestId: randomUUID(),
      log: { exerciseId: bEx.id, date: shift(today, -daysAgo), sets: [{ weightKg, reps: 5 }] },
    });
    assert.equal(result.status, 201);
  }
  const beforeDelete = (await api(b, "/api/v1/workouts")).json;
  const cmp = beforeDelete.dayLogs[0].comparison;
  check("窗口外的上次打卡和历史最高值分别参与对比", cmp.previousDate === shift(today, -35) &&
    cmp.previousVolumeKg === 150 && cmp.isVolumePr && !cmp.isMaxWeightPr &&
    beforeDelete.previousByExercise[bEx.id].sets[0].weightKg === 30);
  const distantReview = (await api(b, `/api/v1/workouts?weekStart=${shift(today, -60)}`)).json;
  check("打卡日与复盘周相距数月时独立读取", distantReview.dayLogs[0].id === bEntry.id &&
    distantReview.weekReview.entries.length === 1 && distantReview.weekReview.entries[0].totalVolumeKg === 300);

  // 模拟 0015 尚未编辑的记录，首次编辑时应固定原始请求摘要。
  await pool.execute("UPDATE bodytrace_workout_log SET create_payload_hash = NULL WHERE user_id = ? AND id = ?", [b.id, bEntry.id]);
  assert.equal((await api(b, `/api/v1/workouts/exercises/${bEx.id}`, "DELETE")).status, 200);
  const afterDelete = (await api(b, "/api/v1/workouts")).json;
  check("删除最后一个动作后，关联与清单已清除，历史对比与周新高不变",
    afterDelete.exercises.length === 0 && afterDelete.dayLogs[0].exerciseId === null &&
    Object.keys(afterDelete.previousByExercise).length === 0 && afterDelete.weekReview.current.prCount === 1);
  assert.deepEqual(afterDelete.dayLogs[0].comparison, cmp);
  const emptyCatalog = await api(b, "/workouts");
  check("空动作清单仍渲染当日历史记录编辑按钮", emptyCatalog.text.includes(">编辑记录</button>"));

  const orphanPath = `/api/v1/workouts/logs/${bEntry.id}`;
  const orphanEdit = await api(b, orphanPath, "PATCH", {
    version: 1, log: { sets: [{ weightKg: 35, reps: 5 }] },
  });
  check("已删动作的历史记录可以编辑并按原序列重新比较", orphanEdit.status === 200 &&
    orphanEdit.json.entry.comparison.volumeDeltaKg === 25 && !orphanEdit.json.entry.comparison.isVolumePr);
  const legacyReplay = await api(b, "/api/v1/workouts/logs", "POST", bRequest);
  check("可恢复原始载荷的旧记录在首次编辑后仍可重放", legacyReplay.status === 200 && legacyReplay.json.entry.version === 2);
  // 旧版本已编辑又未保存原始内容的记录，不能把当前值误当创建载荷。
  await pool.execute("UPDATE bodytrace_workout_log SET create_payload_hash = NULL WHERE user_id = ? AND id = ?", [b.id, bEntry.id]);
  const unknownOriginal = await api(b, "/api/v1/workouts/logs", "POST", {
    ...bRequest, log: { ...bRequest.log, sets: [{ weightKg: 35, reps: 5 }] },
  });
  check("旧记录无法核对原始内容时返回冲突", unknownOriginal.status === 409);
  assert.equal((await api(b, orphanPath, "DELETE", { version: 2 })).status, 200);
  check("空清单中的历史记录可撤销", (await api(b, "/api/v1/workouts")).json.dayLogs.length === 0);

  const replacement = (await api(b, "/api/v1/workouts/exercises", "POST", { name: bEx.name })).json.exercise;
  const firstOfNewSeries = await api(b, "/api/v1/workouts/logs", "POST", {
    requestId: randomUUID(), log: { ...bRequest.log, exerciseId: replacement.id },
  });
  check("重新创建同名动作从独立基准开始",
    firstOfNewSeries.status === 201 && firstOfNewSeries.json.entry.comparison.isFirstRecord);

  // 0 kg 自重训练：允许新建与更新，总容量 0 不触发 CHECK 约束失败且不除零
  const pullup = (await api(b, "/api/v1/workouts/exercises", "POST", { name: "引体向上", note: "自重" })).json.exercise;
  const bw1 = await api(b, "/api/v1/workouts/logs", "POST", {
    requestId: randomUUID(),
    log: {
      exerciseId: pullup.id,
      date: yesterday,
      sets: [{ weightKg: 0, reps: 10 }, { weightKg: 0, reps: 10 }],
    },
  });
  check("支持 0 kg 自重训练首次入库",
    bw1.status === 201 && bw1.json.entry.totalVolumeKg === 0 && bw1.json.entry.maxWeightKg === 0 && bw1.json.entry.totalReps === 20);
  const bw2 = await api(b, "/api/v1/workouts/logs", "POST", {
    requestId: randomUUID(),
    log: {
      exerciseId: pullup.id,
      date: today,
      sets: [{ weightKg: 0, reps: 12 }, { weightKg: 0, reps: 12 }],
    },
  });
  check("0 kg 自重训练二次对比防除零且正确计算 repsDelta",
    bw2.status === 201 &&
      bw2.json.entry.comparison.volumeDeltaPct === null &&
      bw2.json.entry.comparison.repsDelta === 4 &&
      !bw2.json.entry.comparison.isVolumePr &&
      !bw2.json.entry.comparison.isMaxWeightPr);

  // 10. 按时长模式（瑜伽等）、可选消耗热量、一步直记与跨版本兼容保护
  const quickYogaReq = randomUUID();
  const quickYoga1 = await api(b, "/api/v1/workouts/logs", "POST", {
    requestId: quickYogaReq,
    log: {
      quickExercise: { name: "流瑜伽", mode: "duration", note: "身心柔韧" },
      date: yesterday,
      durationMinutes: 30,
      intensity: "easy",
      caloriesKcal: 140,
      note: "晨间开肩",
    },
  });
  check(
    "一步直记自动建项并完成时长+消耗热量打卡",
    quickYoga1.status === 201 &&
      quickYoga1.json.exercise?.mode === "duration" &&
      quickYoga1.json.exercise?.name === "流瑜伽" &&
      quickYoga1.json.entry.mode === "duration" &&
      quickYoga1.json.entry.durationMinutes === 30 &&
      quickYoga1.json.entry.intensity === "easy" &&
      quickYoga1.json.entry.caloriesKcal === 140 &&
      quickYoga1.json.entry.sets.length === 0 &&
      quickYoga1.json.entry.setCount === 0,
  );
  const yogaEx = quickYoga1.json.exercise;

  const quickYogaReplay = await api(b, "/api/v1/workouts/logs", "POST", {
    requestId: quickYogaReq,
    log: {
      quickExercise: { name: "流瑜伽", mode: "duration", note: "身心柔韧" },
      date: yesterday,
      durationMinutes: 30,
      intensity: "easy",
      caloriesKcal: 140,
      note: "晨间开肩",
    },
  });
  check(
    "一步直记同 requestId 重放幂等返回 200 且不重复建项",
    quickYogaReplay.status === 200 &&
      quickYogaReplay.json.entry.id === quickYoga1.json.entry.id &&
      quickYogaReplay.json.exercise?.id === yogaEx.id,
  );

  // 归档后通过一步直记同名项目应自动恢复并保持走势连续
  assert.equal((await api(b, `/api/v1/workouts/exercises/${yogaEx.id}`, "PATCH", { status: "archived" })).status, 200);
  const quickYoga2 = await api(b, "/api/v1/workouts/logs", "POST", {
    requestId: randomUUID(),
    log: {
      quickExercise: { name: "流瑜伽", mode: "duration" },
      date: today,
      durationMinutes: 45,
      intensity: "moderate",
      caloriesKcal: 195,
    },
  });
  check(
    "一步直记命中已归档同名同模式项目自动恢复并延续时长对比",
    quickYoga2.status === 201 &&
      quickYoga2.json.exercise?.id === yogaEx.id &&
      quickYoga2.json.exercise?.status === "active" &&
      quickYoga2.json.entry.comparison.durationDeltaMinutes === 15 &&
      quickYoga2.json.entry.comparison.isDurationPr === true &&
      quickYoga2.json.entry.comparison.caloriesDeltaKcal === 55 &&
      quickYoga2.json.entry.comparison.isVolumePr === false,
  );

  // 已有记录项目禁止切换模式；空项目允许切换模式
  const lockedModePatch = await api(b, `/api/v1/workouts/exercises/${yogaEx.id}`, "PATCH", { mode: "sets" });
  check("已有历史记录的项目禁止切换记录模式并返回 409", lockedModePatch.status === 409);

  const freshEx = (await api(b, "/api/v1/workouts/exercises", "POST", { name: "待定项目", mode: "sets" })).json.exercise;
  const freshModeSwitch = await api(b, `/api/v1/workouts/exercises/${freshEx.id}`, "PATCH", { mode: "duration" });
  check("尚无记录的项目允许切换记录模式", freshModeSwitch.status === 200 && freshModeSwitch.json.exercise.mode === "duration");

  // 跨模式打卡/编辑拦截
  check(
    "向按时长项目提交逐组打卡返回 409",
    (
      await api(b, "/api/v1/workouts/logs", "POST", {
        requestId: randomUUID(),
        log: { exerciseId: freshEx.id, date: today, sets: [{ weightKg: 20, reps: 10 }] },
      })
    ).status === 409,
  );
  check(
    "旧版客户端用逐组载荷编辑时长记录返回 409 不覆写原记录",
    (
      await api(b, `/api/v1/workouts/logs/${quickYoga2.json.entry.id}`, "PATCH", {
        version: 1,
        log: { sets: [{ weightKg: 10, reps: 10 }] },
      })
    ).status === 409,
  );

  // 旧客户端编辑力量记录不传 caloriesKcal 时保留已有热量；显式传 null 清空热量
  const bwWithCal = await api(b, `/api/v1/workouts/logs/${bw2.json.entry.id}`, "PATCH", {
    version: 1,
    log: {
      mode: "sets",
      sets: [{ weightKg: 0, reps: 12 }, { weightKg: 0, reps: 12 }],
      caloriesKcal: 130,
      note: "手动填热量",
    },
  });
  assert.equal(bwWithCal.status, 200);
  const bwLegacyEdit = await api(b, `/api/v1/workouts/logs/${bw2.json.entry.id}`, "PATCH", {
    version: 2,
    log: {
      sets: [{ weightKg: 0, reps: 13 }, { weightKg: 0, reps: 12 }],
      note: "旧端加次数",
    },
  });
  check(
    "旧版客户端编辑力量记录省略 caloriesKcal 时保留服务端已有热量",
    bwLegacyEdit.status === 200 && bwLegacyEdit.json.entry.caloriesKcal === 130,
  );
  const bwClearCal = await api(b, `/api/v1/workouts/logs/${bw2.json.entry.id}`, "PATCH", {
    version: 3,
    log: {
      mode: "sets",
      sets: [{ weightKg: 0, reps: 13 }, { weightKg: 0, reps: 12 }],
      caloriesKcal: null,
      note: "清空热量",
    },
  });
  check(
    "显式传 caloriesKcal: null 可清空已填消耗热量",
    bwClearCal.status === 200 && bwClearCal.json.entry.caloriesKcal === null,
  );

  // 单项目时长详情与面板汇总校验
  const yogaDetail = (await api(b, `/api/v1/workouts/exercises/${yogaEx.id}`)).json;
  check(
    "时长项目详情返回累计时长、单次最长与累计手动消耗且不误报重量最佳",
    yogaDetail.summary.totalSessions === 2 &&
      yogaDetail.summary.totalDurationMinutes === 75 &&
      yogaDetail.summary.totalCaloriesKcal === 335 &&
      yogaDetail.summary.bestDuration?.valueMinutes === 45 &&
      yogaDetail.summary.bestVolume === null &&
      yogaDetail.summary.bestMaxWeight === null,
  );

  const bTodayDash = (await api(b, `/api/v1/workouts?date=${today}`)).json;
  const todayRecent = bTodayDash.recentDays.find((d) => d.date === today);
  check(
    "训练面板近 15 日摘要与周复盘准确聚合时长与手动消耗",
    todayRecent?.totalDurationMinutes === 45 &&
      todayRecent?.totalCaloriesKcal === 195 &&
      bTodayDash.weekReview.current.totalDurationMinutes >= 45 &&
      bTodayDash.weekReview.current.totalCaloriesKcal >= 195,
  );

  console.log(`\n${passed} 项运动训练 MySQL 集成检查全部通过。`);
} finally {
  try {
    await stop();
  } finally {
    try {
      for (const email of emails) {
        await pool.execute("DELETE FROM bodytrace_user WHERE email = ?", [email]);
      }
    } finally {
      await pool.end();
    }
  }
}
