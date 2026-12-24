import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { runInNewContext } from "node:vm";
import * as orm from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql-proxy";
import sharp from "sharp";
import { require as requireTs } from "tsx/cjs/api";
import ts from "typescript";
import { z } from "zod";
import { loadTs } from "./lib/account-test-db.mjs";

// 为导入包含 src/db/index.ts 的服务模块提供惰性连接池配置（纯逻辑单测不发起真实 TCP 连接）
process.env.DATABASE_URL ??= "mysql://unit_test:unit_test@127.0.0.1:3306/bodytrace_unit_test";

const {
  extractFoodLabelJsonObject,
  extractServingUnitAndGrams,
  normalizeFoodLabelObservation,
  parseLabelNumber,
} = requireTs("../src/lib/food-label.ts", import.meta.url);

const {
  LABEL_PHOTO_MAX_BYTES,
  LabelPhotoImageError,
  sanitizeVisionPhotoBuffer,
} = requireTs("../src/lib/label-photo-image.ts", import.meta.url);

const {
  escapeLikePattern,
  foodInputSchema,
  scorePersonalFoodMatch,
  scoreReferenceFoodMatch,
  tokenizeFoodQuery,
} = requireTs("../src/services/foods.ts", import.meta.url);

const { mealCreateSchema } = requireTs("../src/services/meals.ts", import.meta.url);

const {
  computeEntitlementState,
  computePromoPeriodEnd,
  EntitlementError,
  mapAppleProductIdToPlan,
  verifyStoreKitJws,
} = requireTs("../src/services/entitlement.ts", import.meta.url);

const {
  buildAiBucketIds,
  resolveAiLimits,
} = requireTs("../src/services/ai-quota.ts", import.meta.url);

const {
  buildChatCompletionsUrl,
  buildMealEstimateRequestBody,
  buildMealEstimateSystemPrompt,
  extractReferenceTerms,
  isPurePortionFollowUpText,
  parseHostedEstimateOutput,
  resolveTextModelConfig,
  resolveVisionModelConfig,
} = requireTs("../src/services/ai.ts", import.meta.url);

test.after(async () => {
  if (globalThis.bodytraceMySqlPool?.end) {
    await globalThis.bodytraceMySqlPool.end().catch(() => {});
  }
});

/* ==================== 1. 国标营养成分表与配料表引擎测试 ==================== */

test("国标营养表：每100g kJ 精准除以 4.184 换算 kcal，并隔离 NRV% 与零界限值", () => {
  assert.equal(parseLabelNumber("15%"), null);
  assert.equal(parseLabelNumber("8.5 % NRV"), null);
  assert.equal(parseLabelNumber("< 0.5g"), 0);
  assert.equal(parseLabelNumber("未检出"), 0);
  assert.equal(parseLabelNumber("1,674 kJ"), 1674);

  const draft = normalizeFoodLabelObservation({
    name: "无糖希腊酸奶",
    brand: "简爱",
    barcode: "6971234567890",
    hasNutritionTable: true,
    basisType: "per_100g",
    energyValue: "418.4",
    energyUnit: "kJ",
    protein: "9.2g",
    fat: "< 0.5g",
    carbs: "5.8 g",
    sodiumMg: "65mg",
    sugar: "0",
    ingredients: "生牛乳、保加利亚乳杆菌、嗜热链球菌",
  });

  assert.equal(draft.source, "nutrition_table");
  assert.equal(draft.calories, 100);
  assert.equal(draft.protein, 9.2);
  assert.equal(draft.fat, 0);
  assert.equal(draft.carbs, 5.8);
  assert.equal(draft.sodiumMg, 65);
  assert.equal(draft.sugar, 0);
  assert.equal(draft.barcode, "6971234567890");
  assert.equal(draft.warnings.length, 0);
  assert.match(draft.basisNote, /418\.4 kJ/);
});

test("国标营养表：Atwater (4P+4C+9F) 交叉防呆自动纠偏被误标为 kcal 的千焦数值", () => {
  // 真实宏量热量 = 4*12 + 4*55 + 9*14 = 48 + 220 + 126 = 394 kcal
  // 标签实为 1650 kJ (1650 / 4.184 = 394.4 kcal)，但视觉模型误标 energyUnit = "kcal"
  const draft = normalizeFoodLabelObservation({
    name: "全麦消化饼干",
    brand: "盒马",
    hasNutritionTable: true,
    basisType: "per_100g",
    energyValue: 1650,
    energyUnit: "kcal",
    protein: 12,
    carbs: 55,
    fat: 14,
  });

  assert.equal(draft.calories, 394.4);
  assert.ok(draft.warnings.some((w) => w.includes("疑似为千焦")));
});

test("国标营养表：per_serving 按 100/basisGrams 确定性折算每100g，并提炼自然量词 servingUnit", () => {
  const unitInfo = extractServingUnitAndGrams({
    rawLabel: "每份：1袋(65g)",
    rawUnit: "1袋",
  });
  assert.equal(unitInfo.servingUnit, "袋");
  assert.equal(unitInfo.extractedGrams, 65);
  assert.equal(extractServingUnitAndGrams({ rawUnit: "100g" }).servingUnit, null);
  assert.equal(extractServingUnitAndGrams({ rawUnit: "1份" }).servingUnit, null);

  const draft = normalizeFoodLabelObservation(
    {
      name: "高蛋白鸡胸肉荞麦面包",
      brand: "盒马",
      hasNutritionTable: true,
      basisType: "per_serving",
      basisGrams: 65,
      servingLabel: "每份：1袋(65g)",
      energyValue: 643,
      energyUnit: "kJ",
      protein: 9.62,
      carbs: 22.88,
      fat: 2.665,
      sodium: "0.185g",
    },
    { existingFoodId: "food-uuid-123" },
  );

  assert.equal(draft.calories, 236.4); // (643 * 100 / 65) / 4.184 = 236.43 -> 236.4
  assert.equal(draft.protein, 14.8);
  assert.equal(draft.carbs, 35.2);
  assert.equal(draft.fat, 4.1);
  assert.equal(draft.servingGrams, 65);
  assert.equal(draft.servingUnit, "袋");
  // 0.185g 钠 -> 185mg / 65g * 100 = 284.6mg
  assert.equal(draft.sodiumMg, 284.6);
  assert.equal(draft.existingFoodId, "food-uuid-123");
});

test("国标营养表：per_100ml 液态对齐、质量守恒 P+C+F > 103g 告警与纯配料表估算兜底", () => {
  const drink = normalizeFoodLabelObservation({
    name: "东方树叶茉莉花茶",
    brand: "农夫山泉",
    basisType: "per_100ml",
    netWeightGrams: 500,
    energyValue: 0,
    energyUnit: "kJ",
    protein: 0,
    carbs: 0,
    fat: 0,
    sodiumMg: 12,
  });
  assert.equal(drink.calories, 0);
  assert.equal(drink.servingGrams, 500);
  assert.match(drink.basisNote, /100mL ≈ 100g/);

  const impossible = normalizeFoodLabelObservation({
    name: "小数点识别错位测试",
    basisType: "per_100g",
    energyValue: 400,
    energyUnit: "kcal",
    protein: 45,
    carbs: 55,
    fat: 12, // 合计 112g > 103g
  });
  assert.ok(impossible.warnings.some((w) => w.includes("超出每 100g 物理上限")));

  const bakeryRaw = extractFoodLabelJsonObject(
    '```json\n{"name":"现烤芋泥麻薯包","hasNutritionTable":false,"energyValue":285,"energyUnit":"kcal","protein":6.5,"carbs":48,"fat":7.2,"ingredients":"高筋小麦粉、芋泥馅、糯米粉、黄油"}\n```',
  );
  const bakery = normalizeFoodLabelObservation(bakeryRaw);
  assert.equal(bakery.source, "ingredients_estimate");
  assert.match(bakery.basisNote, /按配料排序估算/);
});

/* ==================== 2. sharp 内存洗净与 EXIF/GPS 剥离测试 ==================== */

test("label-photo-image：缩放长边至 1600px 并 100% 剥离 EXIF 元数据，拦截超大与非法文件", async () => {
  const sourceWithExif = await sharp({
    create: {
      width: 2400,
      height: 1800,
      channels: 3,
      background: { r: 245, g: 242, b: 235 },
    },
  })
    .withExif({
      IFD0: {
        Make: "Apple",
        Model: "iPhone 17 Pro",
        Software: "SensitiveLocationTest",
      },
    })
    .jpeg({ quality: 92 })
    .toBuffer();

  const beforeMeta = await sharp(sourceWithExif).metadata();
  assert.ok(beforeMeta.exif, "测试原图必须包含 EXIF 元数据");

  const sanitized = await sanitizeVisionPhotoBuffer(sourceWithExif);
  assert.equal(sanitized.width, 1600);
  assert.equal(sanitized.height, 1200);
  assert.equal(sanitized.mimeType, "image/jpeg");
  assert.ok(sanitized.dataUri.startsWith("data:image/jpeg;base64,"));

  const afterMeta = await sharp(sanitized.jpegBuffer).metadata();
  assert.equal(afterMeta.exif, undefined, "洗净后的图片不得残留任何 EXIF/GPS 元数据");

  await assert.rejects(
    () => sanitizeVisionPhotoBuffer(Buffer.alloc(LABEL_PHOTO_MAX_BYTES + 1, 1)),
    (err) => err instanceof LabelPhotoImageError && err.code === "too_large",
  );
  await assert.rejects(
    () => sanitizeVisionPhotoBuffer(Buffer.from("not-an-image-payload")),
    (err) => err instanceof LabelPhotoImageError && err.code === "invalid",
  );
});

/* ==================== 3. 食物库相关性搜索、个人食物保存与记餐模式 3 测试 ==================== */

test("食物库通配符转义、空格多词拆分、参考库别名和权重排序", () => {
  assert.equal(escapeLikePattern("100%_纯牛奶\\盒"), "100\\%\\_纯牛奶\\\\盒");
  assert.deepEqual(
    tokenizeFoodQuery("  山姆   原味  瑞士卷  伯爵  多余第五词 "),
    ["山姆", "原味", "瑞士卷", "伯爵"],
  );

  // 搜 "鸡蛋"：基础熟鸡蛋排第一，高于“白糖鸡蛋饼”
  const boiledEggScore = scoreReferenceFoodMatch(
    { name: "鸡蛋", aliases: "水煮蛋,熟鸡蛋", searchBoost: 30 },
    "鸡蛋",
  );
  const eggPancakeScore = scoreReferenceFoodMatch(
    { name: "白糖鸡蛋饼", aliases: null, searchBoost: 0 },
    "鸡蛋",
  );
  assert.ok(boiledEggScore > eggPancakeScore);

  // 搜 "米饭"：别名命中熟米饭排第一，高于其他含词长名称
  const cookedRiceScore = scoreReferenceFoodMatch(
    { name: "稻米（蒸，代表值）", aliases: "米饭,白米饭,熟米饭", searchBoost: 30 },
    "米饭",
  );
  const stickyRiceScore = scoreReferenceFoodMatch(
    { name: "糯米饭", aliases: null, searchBoost: 0 },
    "米饭",
  );
  const rawRiceScore = scoreReferenceFoodMatch(
    { name: "稻米（均值）", aliases: "生大米", searchBoost: -10 },
    "米饭",
  );
  assert.ok(cookedRiceScore > stickyRiceScore);
  assert.equal(rawRiceScore, Number.NEGATIVE_INFINITY);

  // 个人库空格多词跨 brand + name 联合命中
  const samRollScore = scorePersonalFoodMatch(
    { name: "原味伯爵瑞士卷", brand: "山姆 Member's Mark", isFavorite: false },
    "山姆 瑞士卷",
  );
  const missBrandScore = scorePersonalFoodMatch(
    { name: "原味伯爵瑞士卷", brand: "盒马", isFavorite: true },
    "山姆 瑞士卷",
  );
  assert.ok(Number.isFinite(samRollScore));
  assert.equal(missBrandScore, Number.NEGATIVE_INFINITY);

  // Food 扩展字段与 Meals 模式 3（referenceCode 直记）Schema 校验
  assert.equal(
    foodInputSchema.safeParse({
      name: "鸡胸肉荞麦包",
      brand: "盒马",
      calories: 236.4,
      protein: 14.8,
      carbs: 35.2,
      fat: 4.1,
      servingGrams: 65,
      servingUnit: "袋",
      sodiumMg: 285,
      dietaryFiber: 4.2,
      sugar: 1.5,
      ingredients: "全麦粉、鸡胸肉",
      barcode: "6922233344455",
      captureSource: "nutrition_table",
    }).success,
    true,
  );

  assert.equal(
    foodInputSchema.safeParse({ name: "家庭便当", calories: 120, captureSource: "invalid" }).success,
    false,
  );

  assert.equal(
    mealCreateSchema.safeParse({
      date: "2025-12-10",
      mealType: "breakfast",
      mealTime: "08:15",
      referenceCode: "01-1-101",
      grams: 150,
    }).success,
    true,
  );
});

test("手填品牌、条码及 AI 标签保存、重复补录与编辑仅操作个人食物表", async (t) => {
  // 仅在内存建立个人食物表，执行服务生成的 SQL，记录所有访问以防候选表错误被吞掉。
  const schema = requireTs("../src/db/schema.ts", import.meta.url);
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  const columns = Object.values(orm.getTableColumns(schema.food)).map((col) => col.name);
  sql.exec(`CREATE TABLE bodytrace_food (${columns.join(", ")})`);
  const queries = [];
  const db = drizzle(async (query, params, method) => {
    queries.push(query);
    // SQLite 的单个值不支持 DEFAULT，未提供的收藏和时间列留空。
    const statement = sql.prepare(query.replace(/\bdefault\b/gi, "null"));
    if (method === "execute") {
      const { lastInsertRowid, changes } = statement.run(...params);
      return { rows: [{ insertId: lastInsertRowid, affectedRows: changes }] };
    }
    statement.setReturnArrays(true);
    return { rows: statement.all(...params) };
  });
  db.transaction = (run) => run(db);
  const foods = loadTs("../src/services/foods.ts", {
    "drizzle-orm": orm,
    zod: { z },
    "@/db": { db },
    "@/db/schema": schema,
    "@/lib/admin-auth": {},
  });
  const { POST } = loadTs("../src/app/api/v1/foods/route.ts", {
    "@/services/foods": foods,
    "@/lib/api-auth": { requireSession: async () => ({ user: { id: "owner" } }) },
  });
  async function save(data) {
    const result = await POST(new Request("https://example.invalid/api/v1/foods", {
      method: "POST",
      body: JSON.stringify({ calories: 120, ...data }),
    }));
    assert.equal(result.status, 201);
    const { food } = await result.json();
    assert.ok(food.id);
    assert.equal(food.userId, "owner");
    assert.equal(food.name, data.name);
    assert.equal(food.brand, data.brand ?? null);
    assert.equal(food.barcode, data.barcode ?? null);
    assert.equal(food.ingredients, data.ingredients ?? null);
    return food.id;
  }

  const manual = { name: "家庭便当", brand: "自制" };
  const original = await save(manual);
  assert.equal(await save({ ...manual, captureSource: "manual" }), original);
  const enriched = { ...manual, ingredients: "青豆、米饭", captureSource: "ingredients_estimate" };
  assert.equal(await save(enriched), original);
  await save({ name: "原味酸奶", barcode: "6901234567890" });
  await save({ name: "谷物棒", brand: "示例", captureSource: "nutrition_table", barcode: "6901234567891" });
  await save({ name: "燕麦片", brand: "示例", captureSource: "ingredients_estimate", ingredients: "燕麦" });
  const patch = foods.foodPatchSchema.parse({ barcode: "6901234567892", captureSource: "nutrition_table" });
  const edited = await foods.updateFood("owner", original, patch);
  assert.equal(edited.barcode, patch.barcode);
  assert.equal(edited.ingredients, enriched.ingredients);
  assert.equal(sql.prepare("SELECT COUNT(*) AS n FROM bodytrace_food").get().n, 4);
  assert.doesNotMatch(queries.join("\n"), /bodytrace_food_(submission|reference)/i);
});

/* ==================== 4. BodyTrace Pro 权益状态机与 JWS 验签测试 ==================== */

test("Pro 会员权益：状态机精准覆盖试用、宽限期、自动过期降级、退款回收与终身买断", () => {
  const now = new Date("2026-06-01T12:00:00.000Z");
  const future = new Date("2026-07-01T12:00:00.000Z");
  const past = new Date("2026-05-31T23:59:59.000Z");

  assert.equal(computeEntitlementState(null, now).isPro, false);

  // 7 天试用中 -> isPro = true
  const trialing = computeEntitlementState(
    {
      plan: "pro_yearly",
      status: "trialing",
      source: "app_store",
      currentPeriodEnd: future,
      autoRenew: true,
    },
    now,
  );
  assert.equal(trialing.isPro, true);
  assert.equal(trialing.status, "trialing");

  // 扣款失败账单宽限期 grace_period -> 保持 isPro = true 不突兀断权
  const grace = computeEntitlementState(
    {
      plan: "pro_monthly",
      status: "grace_period",
      source: "app_store",
      currentPeriodEnd: future,
      autoRenew: true,
    },
    now,
  );
  assert.equal(grace.isPro, true);

  // 已过 currentPeriodEnd 但未收到过期通知 -> 实时自动降级为 expired
  const autoExpired = computeEntitlementState(
    {
      plan: "pro_monthly",
      status: "active",
      source: "promo_code",
      currentPeriodEnd: past,
      autoRenew: false,
    },
    now,
  );
  assert.equal(autoExpired.isPro, false);
  assert.equal(autoExpired.status, "expired");

  // 苹果退款 revoked -> 即使原到期日在未来也立即回收 Pro 权限
  const revoked = computeEntitlementState(
    {
      plan: "pro_yearly",
      status: "revoked",
      source: "app_store",
      currentPeriodEnd: future,
      autoRenew: false,
    },
    now,
  );
  assert.equal(revoked.isPro, false);
  assert.equal(revoked.autoRenew, false);

  // 早鸟终身版 -> currentPeriodEnd 为 null 仍永久有效，除非被退款吊销
  const lifetime = computeEntitlementState(
    {
      plan: "pro_lifetime",
      status: "active",
      source: "app_store",
      currentPeriodEnd: null,
      autoRenew: false,
    },
    now,
  );
  assert.equal(lifetime.isPro, true);
  assert.equal(lifetime.expiresAt, null);

  // 兑换码顺延计算：在现有未过期到期日基础上无损累加天数
  const extended = computePromoPeriodEnd({
    grantPlan: "pro_monthly",
    durationDays: 30,
    currentPeriodEnd: future,
    now,
  });
  assert.equal(extended?.toISOString(), "2026-07-31T12:00:00.000Z");
  assert.equal(
    computePromoPeriodEnd({
      grantPlan: "pro_lifetime",
      durationDays: null,
      currentPeriodEnd: future,
      now,
    }),
    null,
  );

  // 商品标识映射与非法 JWS 拦截
  assert.throws(
    () => mapAppleProductIdToPlan("com.bodytrace.pro.monthly"),
    (err) => err instanceof EntitlementError && err.code === "UNKNOWN_PRODUCT_ID",
  );
  assert.equal(mapAppleProductIdToPlan("com.aigcwe.bodytrace.pro.monthly"), "pro_monthly");
  assert.equal(mapAppleProductIdToPlan("com.aigcwe.bodytrace.pro.yearly"), "pro_yearly");
  assert.equal(mapAppleProductIdToPlan("com.aigcwe.bodytrace.pro.lifetime"), "pro_lifetime");
  assert.throws(
    () => verifyStoreKitJws("not-a-jws"),
    (err) => err instanceof EntitlementError && err.code === "INVALID_JWS_FORMAT",
  );
  const fakeAlgHeader = Buffer.from(JSON.stringify({ alg: "HS256", x5c: [] })).toString("base64url");
  assert.throws(
    () => verifyStoreKitJws(`${fakeAlgHeader}.e30.sig`),
    (err) => err instanceof EntitlementError && err.code === "UNSUPPORTED_JWS_ALG",
  );
});

/* ==================== 5. AI 行锁配额引擎与隐私物理隔离审计 ==================== */

function createAiQuotaHarness() {
  const rawSource = readFileSync(
    new URL("../src/services/ai-quota.ts", import.meta.url),
    "utf8",
  );
  let transpiled;
  try {
    transpiled = stripTypeScriptTypes(rawSource, { mode: "transform" });
  } catch {
    transpiled = ts.transpileModule(rawSource, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText;
  }
  const cleanCode = transpiled
    .replace(/^import .+;\r?$/gm, "")
    .replace(/^export /gm, "");

  let timestamp = Date.parse("2026-12-14T02:00:00.000Z");
  let bizDate = "2026-12-14";
  let committed = new Map();

  class ClockDate extends Date {
    constructor(value = timestamp) {
      super(value);
    }
    static now() {
      return timestamp;
    }
  }

  const sql = (strings) => ({
    text: strings.join("?"),
    mapWith() {
      return this;
    },
  });
  const table = { id: "id", windowStartedAt: "windowStartedAt", count: "count" };
  const resolveDate = (v) => (v instanceof Date ? v : new ClockDate());

  const db = {
    async transaction(callback) {
      const working = new Map([...committed].map(([k, v]) => [k, { ...v }]));
      const tx = {
        insert() {
          return {
            values(val) {
              return {
                async onDuplicateKeyUpdate() {
                  if (!working.has(val.id)) {
                    working.set(val.id, {
                      ...val,
                      windowStartedAt: resolveDate(val.windowStartedAt),
                      nextAllowedAt: resolveDate(val.nextAllowedAt),
                    });
                  }
                },
              };
            },
          };
        },
        select(fields) {
          return {
            from() {
              return {
                where(id) {
                  if (fields) return Promise.resolve([{ now: new ClockDate() }]);
                  return {
                    async for(mode) {
                      assert.equal(mode, "update");
                      return [{ ...working.get(id) }];
                    },
                  };
                },
              };
            },
          };
        },
        update() {
          return {
            set(val) {
              return {
                async where(id) {
                  working.set(id, { ...working.get(id), ...val });
                },
              };
            },
          };
        },
      };
      const result = await callback(tx);
      committed = working;
      return result;
    },
  };

  const api = runInNewContext(
    `${cleanCode}\n({ reserveAiQuota, AiQuotaExceededError, AiRateLimitError });`,
    {
      createHmac,
      eq: (_col, id) => id,
      inArray: (_col, ids) => ids,
      sql,
      db,
      smsRateLimit: table,
      todayStr: () => bizDate,
      process: { env: { BETTER_AUTH_SECRET: "unit-test-quota-secret" } },
      Date: ClockDate,
    },
  );

  return {
    ...api,
    advanceMs(ms) {
      timestamp += ms;
    },
    setBizDate(next) {
      bizDate = next;
    },
  };
}

test("AI 行锁配额：Free 10识图/20文本、Pro 80识图/150文本、每分钟 6 次防刷及跨日自动重置", async () => {
  const limits = resolveAiLimits({});
  assert.deepEqual(limits, {
    freeDailyVision: 10,
    freeDailyText: 20,
    proDailyVision: 80,
    proDailyText: 150,
    perMinute: 6,
  });

  const ids = buildAiBucketIds("user-abc-123", "2026-12-14", "secret");
  assert.ok(ids.rpm.length <= 64 && ids.vision.length <= 64 && ids.text.length <= 64);

  const harness = createAiQuotaHarness();

  // 1 分钟内连续请求 6 次成功，第 7 次触发短时突发防刷（且不消耗第 7 次日配额）
  for (let i = 1; i <= 6; i += 1) {
    const usage = await harness.reserveAiQuota("user-free-1", "vision", false);
    assert.equal(usage.usedToday, i);
    assert.equal(usage.remaining, 10 - i);
  }
  await assert.rejects(
    () => harness.reserveAiQuota("user-free-1", "vision", false),
    (err) => err instanceof harness.AiRateLimitError,
  );

  // 推进 61 秒解除分钟窗口，继续用到第 10 次免费识图
  harness.advanceMs(61_000);
  for (let i = 7; i <= 10; i += 1) {
    const usage = await harness.reserveAiQuota("user-free-1", "vision", false);
    assert.equal(usage.usedToday, i);
  }

  // 第 11 次免费识图被拦截，返回 429 AI_QUOTA_EXCEEDED
  await assert.rejects(
    () => harness.reserveAiQuota("user-free-1", "vision", false),
    (err) => {
      assert.ok(err instanceof harness.AiQuotaExceededError);
      assert.equal(err.code, "AI_QUOTA_EXCEEDED");
      assert.equal(err.quota.dailyLimit, 10);
      assert.equal(err.quota.remaining, 0);
      return true;
    },
  );

  // 同一用户升级 Pro 后立即解锁 80 次识图上限（今日已用 10 次 -> 第 11 次成功，剩余 69 次）
  const proUsage = await harness.reserveAiQuota("user-free-1", "vision", true);
  assert.equal(proUsage.tier, "pro");
  assert.equal(proUsage.dailyLimit, 80);
  assert.equal(proUsage.usedToday, 11);
  assert.equal(proUsage.remaining, 69);

  // 跨上海自然日 00:00 后重新从 1 开始计数
  harness.advanceMs(61_000);
  harness.setBizDate("2026-12-15");
  const nextDayUsage = await harness.reserveAiQuota("user-free-1", "vision", false);
  assert.equal(nextDayUsage.usedToday, 1);
  assert.equal(nextDayUsage.remaining, 9);
});

test("托管 AI 网关模型路由与输出核验：Free/Pro 视觉模型自动升档、纯份量追问免搜索、防伪造 foodId", () => {
  const env = {
    AI_VISION_API_KEY: "sk-vision-test",
    AI_TEXT_API_KEY: "sk-text-test",
  };
  const freeVision = resolveVisionModelConfig(false, env);
  const proVision = resolveVisionModelConfig(true, env);
  const textCfg = resolveTextModelConfig(env);

  assert.equal(freeVision.model, "qwen3-vl-flash");
  assert.equal(proVision.model, "qwen3-vl-plus");
  assert.equal(
    freeVision.chatUrl,
    "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  );
  assert.equal(textCfg.model, "deepseek-flash");
  assert.equal(textCfg.chatUrl, "https://api.deepseek.com/v1/chat/completions");
  assert.equal(
    buildChatCompletionsUrl("https://api.deepseek.com/chat/completions").chatUrl,
    "https://api.deepseek.com/chat/completions",
  );

  assert.equal(isPurePortionFollowUpText("米饭只吃了一半，水煮蛋改成1个", ["米饭", "水煮蛋"]), true);
  assert.equal(isPurePortionFollowUpText("再加一杯瑞幸生椰拿铁", ["米饭", "水煮蛋"]), false);

  // 模型臆造了不存在的 matchedFoodId 时，自动安全降级为 source: 'ai'，绝不污染关联
  const verified = parseHostedEstimateOutput(
    JSON.stringify({
      reply: "已估算",
      items: [
        {
          name: "伪造个人库食物",
          source: "personal",
          matchedFoodId: "forged-id-999",
          grams: 100,
          per100g: { calories: 200, protein: 10, carbs: 20, fat: 8 },
        },
        {
          name: "真实参考库鸡蛋",
          source: "reference",
          matchedReferenceCode: "08-1-101",
          grams: 100,
          per100g: { calories: 999, protein: 99, carbs: 99, fat: 99 },
        },
      ],
      quickReplies: ["只吃半份"],
    }),
    {
      personalFoods: [],
      referenceFoods: [
        {
          foodCode: "08-1-101",
          name: "鸡蛋",
          calories: 144,
          protein: 13.3,
          carbs: 2.8,
          fat: 8.8,
        },
      ],
      revising: false,
    },
  );

  assert.equal(verified.items[0].source, "ai");
  assert.equal(verified.items[0].matchedFoodId, null);
  assert.equal(verified.items[1].source, "reference");
  assert.equal(verified.items[1].per100g.calories, 144);
});

test("饮食估算聚合粒度提示词、上游请求体组装与词级检索清洗：不误拆菜名且禁止拆解原料", () => {
  assert.deepEqual(extractReferenceTerms("一碗青菜油炸面的热量"), ["青菜油炸面"]);
  assert.deepEqual(extractReferenceTerms("一碗青菜油炸面有多少热量？"), ["青菜油炸面"]);
  assert.deepEqual(extractReferenceTerms("请问一碗青菜油炸面热量多少？"), ["青菜油炸面"]);
  // 验证不会把带「有 / 加 / 和」字的品牌或菜名从中间误切
  assert.deepEqual(extractReferenceTerms("请问有机花菜的热量是多少？"), ["有机花菜"]);
  assert.deepEqual(extractReferenceTerms("一罐加多宝的热量"), ["加多宝"]);
  assert.deepEqual(extractReferenceTerms("一份加州牛肉面"), ["加州牛肉面"]);
  assert.deepEqual(extractReferenceTerms("一碗和府捞面"), ["和府捞面"]);
  assert.deepEqual(extractReferenceTerms("米饭配番茄炒蛋还有青菜"), ["米饭", "番茄炒蛋", "青菜"]);
  assert.deepEqual(extractReferenceTerms("帮我算一下午饭吃了2个水煮蛋、半碗米饭和一盘番茄炒蛋"), [
    "水煮蛋",
    "米饭",
    "番茄炒蛋",
  ]);
  assert.deepEqual(extractReferenceTerms("一碗牛肉面加卤蛋"), ["牛肉面", "卤蛋"]);

  const textPrompt = buildMealEstimateSystemPrompt({ useVision: false, revising: false });
  assert.match(textPrompt, /菜品聚合粒度/);
  assert.match(textPrompt, /严禁把一道成品菜拆解为多种原材料/);
  assert.match(textPrompt, /青菜汤面/);
  assert.match(textPrompt, /切勿为了套用库中的单一原料/);
  assert.doesNotMatch(textPrompt, /多轮修订/);

  const visionRevisingPrompt = buildMealEstimateSystemPrompt({ useVision: true, revising: true });
  assert.match(visionRevisingPrompt, /同一碗\/盘复合菜品合为 1 条/);
  assert.match(visionRevisingPrompt, /若用户转而询问一道全新的无关食物/);
  assert.match(visionRevisingPrompt, /若用户要求合并多项/);

  // 验证端到端发往上游的纯文本与多图视觉请求体（含 thinking 显式关闭与单碗聚合指令）
  const textBody = buildMealEstimateRequestBody({
    modelConfig: { model: "deepseek-flash", hostname: "api.deepseek.com" },
    trimmedText: "一碗青菜油炸面的热量",
    imageDataUris: [],
    personalFoods: [],
    referenceFoods: [],
    previousDrafts: [],
    history: [],
    sources: [],
  });
  assert.deepEqual(textBody.thinking, { type: "disabled" });
  assert.equal(textBody.messages.length, 2);
  assert.match(textBody.messages[0].content, /严禁把一道成品菜拆解为多种原材料/);
  assert.equal(JSON.parse(textBody.messages[1].content).description, "一碗青菜油炸面的热量");

  const multiVisionBody = buildMealEstimateRequestBody({
    modelConfig: { model: "qwen3-vl-flash", hostname: "dashscope.aliyuncs.com", enableThinking: false },
    trimmedText: "",
    imageDataUris: ["data:image/jpeg;base64,AAA", "data:image/jpeg;base64,BBB"],
    personalFoods: [],
    referenceFoods: [],
    previousDrafts: [{ previousDraftId: "d-1", name: "牛肉面", grams: 300 }],
    history: [{ role: "user", content: "牛肉面" }],
    sources: [],
  });
  assert.equal(multiVisionBody.enable_thinking, false);
  assert.equal(multiVisionBody.messages.length, 3);
  assert.match(multiVisionBody.messages[0].content, /5\) 多轮修订/);
  const visionParts = multiVisionBody.messages[2].content;
  assert.equal(visionParts.length, 3);
  assert.match(JSON.parse(visionParts[0].text).description, /同一碗\/盘复合菜合为 1 项/);
});

test("隐私与 Apple HealthKit 5.1.3 物理隔离审计：AI 模块零健康模块引用、零落盘、显式关闭视觉思考链", () => {
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  const aiServiceRaw = readFileSync(
    new URL("../src/services/ai.ts", import.meta.url),
    "utf8",
  );
  const labelPhotoRaw = readFileSync(
    new URL("../src/lib/label-photo-image.ts", import.meta.url),
    "utf8",
  );
  const aiServiceCode = stripComments(aiServiceRaw);
  const labelPhotoCode = stripComments(labelPhotoRaw);

  for (const forbidden of [
    /from\s+["'][^"']*energy[^"']*["']/,
    /from\s+["'][^"']*measurements[^"']*["']/,
    /from\s+["'][^"']*profile[^"']*["']/,
    /from\s+["'][^"']*cos["']/,
    /from\s+["']node:fs["']/,
    /\.withMetadata\s*\(/,
  ]) {
    assert.equal(
      forbidden.test(aiServiceCode),
      false,
      `src/services/ai.ts 严禁匹配隐私违规模式: ${forbidden}`,
    );
    assert.equal(
      forbidden.test(labelPhotoCode),
      false,
      `src/lib/label-photo-image.ts 严禁匹配隐私违规模式: ${forbidden}`,
    );
  }

  assert.match(aiServiceCode, /enable_thinking:\s*false/);
});

test("沙盒和正式复用动态 Pro 配置，分开日计数并共享短时防刷", async () => {
  const harness = createAiQuotaHarness();
  const user = "pro-both-stores";
  const limits = { proDailyText: 132, proDailyVision: 78 };
  const sandbox = { environment: "Sandbox", limits };
  const production = { environment: "Production", limits };
  assert.equal((await harness.reserveAiQuota(user, "text", true, sandbox)).usedToday, 1);
  assert.equal((await harness.reserveAiQuota(user, "text", true, sandbox)).remaining, 130);
  assert.equal((await harness.reserveAiQuota(user, "text", true, production)).remaining, 131);
  assert.equal((await harness.reserveAiQuota(user, "text", true, { limits })).remaining, 130);
  assert.equal((await harness.reserveAiQuota(user, "vision", true, sandbox)).remaining, 77);
  assert.equal((await harness.reserveAiQuota(user, "vision", true, production)).remaining, 77);
  await assert.rejects(harness.reserveAiQuota(user, "vision", true, sandbox), harness.AiRateLimitError);
});
