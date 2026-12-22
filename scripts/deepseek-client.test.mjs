import assert from "node:assert/strict";
import test from "node:test";
import { require as requireTs } from "tsx/cjs/api";

const {
  DEEPSEEK_STORAGE_KEY,
  DeepSeekClientError,
  acceptAiConsent,
  clearDeepSeekConfig,
  clearLegacyDeepSeekStorage,
  extractReferenceSearchTerms,
  parseDeepSeekEstimateContent,
  pruneForeignDeepSeekConfig,
  selectPersonalFoodContext,
  estimateNutritionWithDeepSeek,
  prefillFoodWithDeepSeek,
} = requireTs("../src/lib/deepseek-client.ts", import.meta.url);
const { draftCommitPayload, makeEditableDraft, prefillUnchangedField, revisePendingDrafts } =
  requireTs("../src/lib/nutrition-drafts.ts", import.meta.url);

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

test("启动、登录与登出均静默清理历史遗留的 localStorage BYOK 密钥且对异常无害", () => {
  const storage = createMemoryStorage();

  storage.setItem(DEEPSEEK_STORAGE_KEY, JSON.stringify({ userId: "user-a", apiKey: "sk-legacy-secret" }));
  clearLegacyDeepSeekStorage(storage);
  assert.equal(storage.getItem(DEEPSEEK_STORAGE_KEY), null);

  storage.setItem(DEEPSEEK_STORAGE_KEY, "{broken-legacy-json");
  pruneForeignDeepSeekConfig("user-a", storage);
  assert.equal(storage.getItem(DEEPSEEK_STORAGE_KEY), null);

  storage.setItem(DEEPSEEK_STORAGE_KEY, "sk-another-legacy");
  clearDeepSeekConfig(storage);
  assert.equal(storage.getItem(DEEPSEEK_STORAGE_KEY), null);

  // 隐私模式下 removeItem 抛异常也不影响主流程
  const brokenStorage = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("SecurityError");
    },
    removeItem: () => {
      throw new Error("SecurityError");
    },
  };
  assert.doesNotThrow(() => clearLegacyDeepSeekStorage(brokenStorage));
  assert.doesNotThrow(() => pruneForeignDeepSeekConfig("user-a", brokenStorage));
  assert.doesNotThrow(() => clearDeepSeekConfig(brokenStorage));
});

test("结构化响应解析校验个人库/参考库归属并防止模型编造 ID 或超界数值", () => {
  const myFoods = [
    { id: "food-egg", name: "水煮鸡蛋", calories: 144, protein: 13.3, carbs: 2.8, fat: 8.8, servingGrams: 50 },
  ];
  const referenceFoods = [
    { id: 1, foodCode: "01-1-101", name: "米饭（蒸，粳米）", calories: 116, protein: 2.6, carbs: 25.9, fat: 0.3 },
  ];

  const fencedPayload = [
    "```json",
    JSON.stringify({
      reply: "已按份量拆分估算。",
      items: [
        {
          name: "水煮鸡蛋",
          source: "personal",
          matchedFoodId: "food-egg",
          assumption: "2个",
          grams: 100,
          servingGrams: 50,
          // 即使模型写错数值，命中个人库时必须以个人库真实值为准
          per100g: { calories: 999, protein: 1, carbs: 1, fat: 1 },
          suggestSaveToLibrary: true,
        },
        {
          name: "米饭（蒸，粳米）",
          source: "reference",
          matchedReferenceCode: "01-1-101",
          assumption: "半碗",
          grams: 120,
          servingGrams: 150,
          per100g: { calories: 500, protein: 0, carbs: 0, fat: 0 },
          suggestSaveToLibrary: false,
        },
        {
          // 模型编造不存在的 personal foodId，必须安全降级为 ai 且清掉 matchedFoodId
          name: "番茄炒蛋",
          source: "personal",
          matchedFoodId: "fake-uuid",
          assumption: "家常少油",
          grams: 99999,
          servingGrams: 220,
          per100g: { calories: 5000, protein: -5, carbs: 4.5, fat: 7.4 },
          suggestSaveToLibrary: false,
        },
      ],
      quickReplies: ["只吃了一半", "少油", "只吃了一半"],
    }),
    "```",
  ].join("\n");

  const result = parseDeepSeekEstimateContent(fencedPayload, { myFoods, referenceFoods });
  assert.equal(result.items.length, 3);

  assert.equal(result.items[0].source, "personal");
  assert.equal(result.items[0].matchedFoodId, "food-egg");
  assert.equal(result.items[0].per100g.calories, 144);
  assert.equal(result.items[0].suggestSaveToLibrary, false);

  assert.equal(result.items[1].source, "reference");
  assert.equal(result.items[1].matchedReferenceCode, "01-1-101");
  assert.equal(result.items[1].per100g.calories, 116);

  assert.equal(result.items[2].source, "ai");
  assert.equal(result.items[2].matchedFoodId, null);
  assert.equal(result.items[2].grams, 5000);
  assert.equal(result.items[2].per100g.calories, 2000);
  assert.equal(result.items[2].per100g.protein, 0);

  // quickReplies 去重
  assert.deepEqual(result.quickReplies, ["只吃了一半", "少油"]);

  // 未传本地 referenceFoods 时保留服务端已核验的 matchedReferenceCode
  const serverVerified = parseDeepSeekEstimateContent(
    JSON.stringify({
      reply: "服务端直查参考库",
      items: [
        {
          name: "熟米饭",
          source: "reference",
          matchedReferenceCode: "01-1-101",
          grams: 150,
          per100g: { calories: 116, protein: 2.6, carbs: 25.9, fat: 0.3 },
        },
      ],
    }),
    { myFoods },
  );
  assert.equal(serverVerified.items[0].source, "reference");
  assert.equal(serverVerified.items[0].matchedReferenceCode, "01-1-101");

  // 非法或空 items 拒绝
  assert.throws(() => parseDeepSeekEstimateContent("not json"), DeepSeekClientError);
  assert.throws(() => parseDeepSeekEstimateContent('{"reply":"hi","items":[]}'), DeepSeekClientError);
});

test("关键词提取与个人库上下文筛选稳定有效", () => {
  const terms = extractReferenceSearchTerms("午饭吃了半碗米饭、一盘番茄炒蛋和2个水煮蛋");
  assert.ok(terms.length >= 1 && terms.length <= 3);

  const foods = Array.from({ length: 25 }, (_, i) => ({
    id: `f-${i}`,
    name: i === 22 ? "水煮鸡蛋" : `常见食物${i}`,
    calories: 100,
    protein: 10,
    carbs: 10,
    fat: 5,
    servingGrams: 100,
  }));
  const ctx = selectPersonalFoodContext("早上吃了2个水煮鸡蛋", foods);
  assert.equal(ctx.length, 1);
  assert.equal(ctx[0].id, "f-22");
  assert.deepEqual(selectPersonalFoodContext("完全无关", foods), []);
  assert.deepEqual(selectPersonalFoodContext(" ", foods), []);
});

const macros = { calories: 120, protein: 7, carbs: 10, fat: 4 };
const egg = { id: "egg", name: "鸡蛋", ...macros, servingGrams: 50 };
const modelItem = { name: "鸡蛋", source: "personal", matchedFoodId: "egg", grams: 100, per100g: macros };

test("同源托管接口调用：consent、estimate 与 prefill-food 严禁直连外部第三方域名", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.redirect, "error");
    if (init.method === "GET") {
      assert.equal(url, "/api/v1/ai/consent");
      assert.equal(init.body, undefined);
      return Response.json({ aiConsentGranted: true, version: 1 });
    }
    calls.push({ url, method: init.method, headers: init.headers, body: JSON.parse(init.body) });
    assert.ok(String(url).startsWith("/api/v1/ai/"), `请求必须发往同源 /api/v1/ai/*，实际为 ${url}`);
    assert.equal(init.headers?.Authorization, undefined, "浏览器同源调用不得携带任何本地第三方 API Key");

    if (url === "/api/v1/ai/consent") {
      return Response.json({ ok: true, accepted: true, version: 1, grantedAt: "2026-12-14T08:00:00.000Z" });
    }
    if (url === "/api/v1/ai/estimate") {
      return Response.json({
        reply: "已估算鸡蛋营养。",
        items: [{ ...modelItem, per100g: { calories: 999, protein: 1, carbs: 1, fat: 1 } }],
        quickReplies: ["改成2个"],
        webSources: [{ title: "成分参考", url: "https://example.org/egg" }],
        quota: { tier: "free", dailyLimit: 20, usedToday: 3, remaining: 17 },
      });
    }
    if (url === "/api/v1/ai/prefill-food") {
      return Response.json({
        draft: {
          calories: 342.4,
          protein: 8.2,
          carbs: 41.5,
          fat: 15.8,
          servingGrams: 85,
          assumption: "按常见瑞士卷每 100g 估算",
        },
        quota: { tier: "free", dailyLimit: 20, usedToday: 4, remaining: 16 },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  });

  const consent = await acceptAiConsent({ version: 1 });
  assert.equal(consent.accepted, true);
  assert.equal(consent.version, 1);

  const estimate = await estimateNutritionWithDeepSeek({
    userMessage: "鸡蛋 100g",
    myFoods: [egg],
  });
  assert.equal(estimate.items[0].source, "personal");
  assert.equal(estimate.items[0].matchedFoodId, "egg");
  assert.equal(estimate.items[0].per100g.calories, 120, "命中个人库时使用真实个人库热量");
  assert.deepEqual(estimate.webSources, [{ title: "成分参考", url: "https://example.org/egg" }]);
  assert.equal(estimate.quota?.remaining, 17);

  const prefill = await prefillFoodWithDeepSeek({
    foodName: "原味瑞士卷",
    brand: "山姆",
  });
  assert.equal(prefill.calories, 342.4);
  assert.equal(prefill.servingGrams, 85);
  assert.equal(prefill.quota?.remaining, 16);

  assert.deepEqual(
    calls.map((c) => c.url),
    ["/api/v1/ai/consent", "/api/v1/ai/estimate", "/api/v1/ai/prefill-food"],
  );
  assert.deepEqual(calls[2].body, { name: "原味瑞士卷", brand: "山姆" });
});

test("遇到 403 AI_CONSENT_REQUIRED 与 429 AI_QUOTA_EXCEEDED 时精确映射错误类型与剩余额度", async (t) => {
  let step = 0;
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    if (init.method === "GET") return Response.json({ aiConsentGranted: true, version: 1 });
    step += 1;
    if (step === 1) {
      return Response.json(
        { code: "AI_CONSENT_REQUIRED", error: "请先阅读并同意云端 AI 数据处理说明" },
        { status: 403 },
      );
    }
    if (step === 2) {
      return Response.json(
        {
          code: "AI_QUOTA_EXCEEDED",
          error: "今日免费文本估算次数已用完（20/20），明日 00:00 自动恢复",
          quota: { tier: "free", dailyLimit: 20, usedToday: 20, remaining: 0 },
        },
        { status: 429 },
      );
    }
    return new Response(null, { status: 401 });
  });

  await assert.rejects(
    estimateNutritionWithDeepSeek({ userMessage: "一碗牛肉面" }),
    (err) => {
      assert.ok(err instanceof DeepSeekClientError);
      assert.equal(err.code, "consent_required");
      assert.equal(err.isConsentRequired, true);
      assert.equal(err.isQuotaExceeded, false);
      assert.equal(err.status, 403);
      return true;
    },
  );

  await assert.rejects(
    prefillFoodWithDeepSeek({ foodName: "蛋白棒" }),
    (err) => {
      assert.ok(err instanceof DeepSeekClientError);
      assert.equal(err.code, "quota_exceeded");
      assert.equal(err.isQuotaExceeded, true);
      assert.equal(err.isConsentRequired, false);
      assert.equal(err.status, 429);
      assert.equal(err.quota?.dailyLimit, 20);
      assert.equal(err.quota?.remaining, 0);
      return true;
    },
  );

  await assert.rejects(
    estimateNutritionWithDeepSeek({ userMessage: "豆浆" }),
    { code: "auth", status: 401 },
  );
});

test("支持请求中止（AbortSignal）与空输入前置拦截", async (t) => {
  await assert.rejects(estimateNutritionWithDeepSeek({ userMessage: "   " }), { code: "config" });
  await assert.rejects(prefillFoodWithDeepSeek({ foodName: " " }), { code: "config" });

  const controller = new AbortController();
  controller.abort();
  let fetchCalled = false;
  t.mock.method(globalThis, "fetch", async () => {
    fetchCalled = true;
    return Response.json({});
  });
  await assert.rejects(
    estimateNutritionWithDeepSeek({ userMessage: "豆浆", signal: controller.signal }),
    { code: "aborted" },
  );
  assert.equal(fetchCalled, false, "已中止的 signal 不应发出网络请求");
});

test("名称或营养修改走快照，仅改份量继续复用个人库", () => {
  const draft = makeEditableDraft(modelItem, "a");
  assert.equal(draftCommitPayload({ ...draft, grams: 60 }, [egg]).matchedFoodId, egg.id);
  for (const edit of [{ name: "修改后的鸡蛋" }, { per100g: { ...macros, calories: 150 } }]) {
    const payload = draftCommitPayload({ ...draft, ...edit }, [egg]);
    assert.equal(payload.matchedFoodId, null);
    assert.equal(payload.saveToLibrary, false);
    assert.equal(payload.calories, edit.per100g?.calories ?? 120);
    assert.equal(payload.name, edit.name ?? "鸡蛋");
  }
});

test("追问保留已记项和已入库编号，新提议不默认勾选，拒绝错配编号", () => {
  const logged = { ...makeEditableDraft(modelItem, "logged"), loggedSummary: "已记入早餐" };
  const rice = { ...modelItem, name: "米饭", matchedFoodId: null, source: "ai" };
  const savedFood = { ...egg, id: "saved-rice", name: rice.name };
  const pending = { ...makeEditableDraft(rice, "pending"), savedFood, matchedFoodId: savedFood.id };
  const next = revisePendingDrafts(
    [logged, pending],
    [
      { ...rice, grams: 50, previousDraftId: "pending" },
      { ...modelItem, grams: 80 },
      { ...rice, name: "豆浆" },
    ],
    () => "new",
  );
  assert.equal(next[0], logged);
  assert.equal(next[1].grams, 50);
  assert.equal(next[1].localId, pending.localId);
  assert.equal(draftCommitPayload(next[1], []).matchedFoodId, savedFood.id);
  assert.equal(draftCommitPayload(next[1], []).saveToLibrary, false);
  assert.equal(next[2].selected, false);
  assert.throws(() => revisePendingDrafts(next, [{ ...rice, previousDraftId: "invented" }], () => "new"));
});

test("只改份量时沿用已核验的来源和数值，改配方时使用新基准", async (t) => {
  const previous = makeEditableDraft(modelItem, "local-egg");
  const unrelated = { ...egg, id: "private-food", name: "无关菜品" };
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (init.method === "GET") return Response.json({ aiConsentGranted: true, version: 1 });
    requests.push({ url, body: JSON.parse(init.body) });
    return Response.json({
      reply: "已调整为半份",
      items: [
        {
          ...modelItem,
          previousDraftId: previous.localId,
          grams: 50,
          source: "ai",
          matchedFoodId: null,
          per100g: { ...macros, calories: 211 },
        },
      ],
    });
  });

  const res = await estimateNutritionWithDeepSeek({
    userMessage: "只吃了一半",
    previousDrafts: [previous],
    myFoods: [egg, unrelated],
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/api/v1/ai/estimate");
  assert.equal(requests[0].body.previousDrafts[0].previousDraftId, "local-egg");

  const merge = (old, result) => revisePendingDrafts([old], [result], () => assert.fail("不应新增"))[0];
  const revised = merge(previous, res.items[0]);
  assert.equal(revised.grams, 50);
  assert.equal(revised.localId, "local-egg");
  assert.equal(revised.source, "personal");
  assert.equal(draftCommitPayload(revised, [egg]).matchedFoodId, egg.id);
  assert.equal(revised.per100g.calories, 120);
  const ref = { ...previous, matchedFoodId: null, matchedReferenceCode: "ref-1", source: "reference" };
  assert.equal(merge(ref, res.items[0]).matchedReferenceCode, "ref-1");
  const changed = merge(previous, { ...res.items[0], basisChanged: true });
  assert.equal(changed.per100g.calories, 211);
  assert.equal(draftCommitPayload(changed, [egg]).matchedFoodId, null);
});

test("完整修订清单移除未吃的食物，允许移除全部待记项并保留已记项", () => {
  const logged = { ...makeEditableDraft(modelItem, "a"), loggedSummary: "已记入" };
  const pending = makeEditableDraft({ ...modelItem, name: "米饭" }, "b");
  const greens = makeEditableDraft({ ...modelItem, name: "青菜" }, "c");
  const kept = revisePendingDrafts(
    [logged, pending, greens],
    [{ ...greens, previousDraftId: "c" }],
    () => assert.fail(),
  );
  assert.deepEqual(
    kept.filter((d) => d.selected && !d.loggedSummary).map((d) => d.name),
    ["青菜"],
  );
  const { items } = parseDeepSeekEstimateContent('{"items":[]}', { revising: true });
  assert.deepEqual(revisePendingDrafts(kept, items, () => assert.fail()), [logged]);
  assert.deepEqual(revisePendingDrafts([pending], items, () => assert.fail()), []);
});

test("缺失、空白、布尔值均不作为营养数值，显式零和数字字符串可用", () => {
  const parse = (item) => parseDeepSeekEstimateContent(JSON.stringify({ items: [item] })).items[0];
  for (const invalid of [undefined, null, "", "  ", true, false]) {
    for (const field of Object.keys(macros)) {
      assert.throws(() => parse({ ...modelItem, per100g: { ...macros, [field]: invalid } }), { code: "parse" });
    }
    assert.throws(() => parse({ ...modelItem, grams: invalid }), { code: "parse" });
  }
  const zero = parse({
    ...modelItem,
    grams: "50",
    servingGrams: null,
    per100g: { calories: "0", protein: 0, carbs: 0, fat: 0 },
  });
  assert.equal(zero.grams, 50);
  assert.equal(zero.servingGrams, 50);
  assert.deepEqual(zero.per100g, { calories: 0, protein: 0, carbs: 0, fat: 0 });
});

test("帮填按字段合并，保留等待时输入的标签值、零和手动清空的字段", () => {
  assert.equal(prefillUnchangedField("288", "", 120), "288");
  assert.equal(prefillUnchangedField("0", "18", 7), "0");
  assert.equal(prefillUnchangedField("", "80", 50), "");
  assert.equal(prefillUnchangedField("", "", 7.5), "7.5");
});

test("网页在取得当前账号的有效同意前只查询状态，不发送餐食或帮填内容", async (t) => {
  const seen = [];
  const replies = [
    { aiConsentGranted: false, version: 0 }, { aiConsentGranted: "true", version: 1 },
    { aiConsentGranted: 1, version: 1 }, { aiConsentGranted: true, version: 0 },
    { aiConsentGranted: true, version: null }, { aiConsentGranted: true }, null,
  ];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    seen.push({ url, init });
    return Response.json(replies[seen.length - 1]);
  });
  for (let i = 0; i < replies.length; i++) {
    await assert.rejects(i % 2
      ? prefillFoodWithDeepSeek({ foodName: "测试包装" })
      : estimateNutritionWithDeepSeek({ userMessage: "不应提交的餐食描述" }),
    { code: "consent_required" });
  }
  assert.equal(seen.length, replies.length);
  for (const { url, init } of seen) {
    assert.equal(url, "/api/v1/ai/consent");
    assert.equal(init.method, "GET");
    assert.equal(init.redirect, "error");
    assert.equal(init.mode, "same-origin");
    assert.equal(init.cache, "no-store");
    assert.equal(init.body, undefined);
  }
});

test("网页明确确认同意后仍须核实回执，错误类型、撤回回执和错误版本均不能继续", async (t) => {
  const valid = { ok: true, accepted: true, version: 1, aiConsentGranted: true };
  const invalid = [null, {}, { ...valid, ok: 1 }, { ...valid, accepted: 1 }, { ...valid, accepted: false },
    { ...valid, version: 0 }, { ...valid, version: true }, { ...valid, aiConsentGranted: null },
    { ...valid, aiConsentGranted: 1 }, { ...valid, aiConsentGranted: false }];
  let index = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url, "/api/v1/ai/consent");
    assert.equal(init.redirect, "error");
    assert.equal(init.mode, "same-origin");
    assert.deepEqual(JSON.parse(init.body), { accepted: true, version: 1 });
    return Response.json(index < invalid.length ? invalid[index++] : valid);
  });
  for (let i = 0; i < invalid.length; i++) {
    await assert.rejects(acceptAiConsent(), { code: "parse" });
  }
  assert.equal((await acceptAiConsent()).accepted, true);
});

test("网页确认、预检和正式请求均绑定原页面账号，账号不放入识别正文", async (t) => {
  const seen = [];
  const id = "测试号 / #+🍱";
  t.mock.method(globalThis, "fetch", async (url, init) => {
    seen.push(url);
    assert.equal(init.headers["X-BodyTrace-Expected-User"], encodeURIComponent(id));
    assert.equal(init.body?.includes(id) ?? false, false);
    if (init.method === "GET") return Response.json({ version: 1, aiConsentGranted: true });
    if (url.endsWith("/consent")) return Response.json({ accepted: true, ok: true, version: 1 });
    return Response.json({ items: [modelItem] });
  });
  await acceptAiConsent({ expectedUserId: id });
  await estimateNutritionWithDeepSeek({ expectedUserId: id, userMessage: "白饭" });
  assert.deepEqual(seen, ["/api/v1/ai/consent", "/api/v1/ai/consent", "/api/v1/ai/estimate"]);
  await assert.rejects(acceptAiConsent({ expectedUserId: "字".repeat(256) }), { code: "config" });
  assert.equal(seen.length, 3);
});
