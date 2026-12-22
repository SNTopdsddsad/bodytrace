import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync, verify } from "node:crypto";
import { require as requireTs } from "tsx/cjs/api";

const {
  BUDDY_NUDGE_PRESETS,
  buddyBindSchema,
  buddyNudgeSchema,
  buddyPreferencesSchema,
  computeMutualStreakDays,
  devicePushTokenPutSchema,
  generateBuddyInviteCode,
  hashWidgetToken,
  normalizeBuddyPair,
  sanitizeBuddyDisplayName,
  shouldPromptRemindBuddy,
  summarizeBuddyPersonToday,
  toBuddyWidgetPerson,
} = requireTs("../src/lib/buddy.ts", import.meta.url);

const {
  buildApnsJwt,
  getApnsConfig,
  isApnsConfigured,
  resetApnsCacheForTest,
  sendApnsNotification,
} = requireTs("../src/lib/apns.ts", import.meta.url);

test("邀请码、昵称隐私脱敏与双人配对排序", () => {
  for (let i = 0; i < 30; i++) {
    const code = generateBuddyInviteCode();
    assert.match(code, /^\d{6}$/);
    assert.ok(!/^(\d)\1{5}$/.test(code), "不应生成全重复低熵邀请码");
  }
  assert.equal(sanitizeBuddyDisplayName("13812345678"), "138****5678");
  assert.equal(sanitizeBuddyDisplayName("+8613987654321"), "139****4321");
  assert.equal(sanitizeBuddyDisplayName("phone.abc@phone.bodytrace.invalid"), "食光好友");
  assert.equal(sanitizeBuddyDisplayName("   "), "食光好友");
  assert.equal(sanitizeBuddyDisplayName("林小满"), "林小满");
  assert.deepEqual(normalizeBuddyPair("user-b", "user-a"), ["user-a", "user-b"]);
  assert.equal(hashWidgetToken("sample-token").length, 64);
});

test("共同连续打卡天数：今日完成从今天起算，今日未完成但昨日完成保留连签", () => {
  const today = "2026-12-10";
  assert.equal(
    computeMutualStreakDays(
      ["2026-12-08", "2026-12-09", "2026-12-10"],
      ["2026-12-08", "2026-12-09", "2026-12-10"],
      today,
    ),
    3,
  );
  // 今日尚未共同完成，但昨天与前天共同打卡 -> 保留 2 天
  assert.equal(
    computeMutualStreakDays(
      ["2026-12-08", "2026-12-09", "2026-12-10"],
      ["2026-12-08", "2026-12-09"],
      today,
    ),
    2,
  );
  // 昨日断签 -> 归零
  assert.equal(
    computeMutualStreakDays(["2026-12-07", "2026-12-08"], ["2026-12-07", "2026-12-08"], today),
    0,
  );
});

test("今日双人摘要聚合严格遵守餐照与热量隐私开关", () => {
  const entries = [
    {
      mealType: "breakfast",
      name: "生煎包",
      calories: 380.4,
      createdAt: new Date("2026-12-10T00:25:00.000Z"),
    },
    {
      mealType: "lunch",
      name: "炙烤三文鱼碗",
      calories: 485.2,
      createdAt: new Date("2026-12-10T04:18:00.000Z"),
    },
  ];
  const photos = [
    {
      mealType: "lunch",
      thumbUrl: "https://cos.example/lunch_thumb.webp",
      thumbKey: "bodytrace/meal-photos/2026-12/a_thumb.webp",
      createdAt: new Date("2026-12-10T04:19:00.000Z"),
    },
  ];

  const full = summarizeBuddyPersonToday({
    displayName: "林小满",
    bizDate: "2026-12-10",
    entries,
    photos,
    goalCalories: 1650,
    sharePhotos: true,
    shareCalories: true,
  });
  assert.deepEqual(full.mealSlots, {
    breakfast: true,
    lunch: true,
    dinner: false,
    snack: false,
  });
  assert.equal(full.mealsCount, 2);
  assert.equal(full.consumedKcal, 866);
  assert.equal(full.remainingKcal, 784);
  assert.equal(full.latestMeal?.foodName, "炙烤三文鱼碗");
  assert.equal(full.latestMeal?.thumbUrl, "https://cos.example/lunch_thumb.webp");
  assert.equal(full.latestMeal?.timeHHmm, "12:19");

  // 关闭餐照和热量共享后，所有缩略图与热量字段必须归 null
  const privateSummary = summarizeBuddyPersonToday({
    displayName: "林小满",
    bizDate: "2026-12-10",
    entries,
    photos,
    goalCalories: 1650,
    sharePhotos: false,
    shareCalories: false,
  });
  assert.equal(privateSummary.consumedKcal, null);
  assert.equal(privateSummary.goalKcal, null);
  assert.equal(privateSummary.remainingKcal, null);
  assert.equal(privateSummary.latestMeal?.calories, null);
  assert.equal(privateSummary.latestMeal?.thumbUrl, null);
  assert.equal(privateSummary.latestMeal?.thumbKey, null);
  assert.equal(privateSummary.meals[1].thumbUrl, null);
  assert.equal(privateSummary.meals[1].calories, null);
  // 餐次打卡状态和食物名仍保留
  assert.equal(privateSummary.mealsCount, 2);
  assert.equal(privateSummary.latestMeal?.foodName, "炙烤三文鱼碗");

  // 仅上传餐照且关闭 sharePhotos 时，兜底文案应为“分享”而非泄露“晒图/餐照”
  const photoOnlyHidden = summarizeBuddyPersonToday({
    displayName: "林小满",
    bizDate: "2026-12-10",
    entries: [],
    photos,
    goalCalories: 1650,
    sharePhotos: false,
    shareCalories: false,
  });
  assert.equal(photoOnlyHidden.meals[0].foodSummary, "午餐分享");
  assert.equal(photoOnlyHidden.latestMeal?.foodName, "午餐分享");
  assert.equal(photoOnlyHidden.latestMeal?.thumbUrl, null);
  assert.equal(photoOnlyHidden.latestMeal?.thumbKey, null);
});

test("桌面快照保留各餐摘要，签名地址单独下载，照片不跨餐", () => {
  const at = (time) => new Date(`2026-12-10T${time}:00+08:00`);
  const params = {
    displayName: "小满",
    bizDate: "2026-12-10",
    entries: [
      { mealType: "snack", name: "牛奶", calories: 80, createdAt: at("04:59") },
      { mealType: "lunch", name: "寿司", calories: 210, createdAt: at("12:30") },
      { mealType: "snack", name: "咖啡", calories: 70, createdAt: at("15:50") },
      { mealType: "snack", name: "粥", calories: 110, createdAt: at("21:00") },
    ],
    photos: [
      { mealType: "lunch", thumbKey: "lunch.jpg", thumbUrl: "https://cos.example/a", createdAt: at("12:35") },
      { mealType: "snack", thumbKey: "tea.jpg", thumbUrl: "https://cos.example/b", createdAt: at("16:00") },
    ],
    goalCalories: 1800,
    sharePhotos: true,
    shareCalories: true,
  };
  const today = summarizeBuddyPersonToday(params);
  assert.equal(today.latestMeal.thumbKey, null);
  const urls = {};
  const person = toBuddyWidgetPerson(today, urls);
  assert.deepEqual(person.meals.map((m) => [m.foodSummary, m.timeHHmm]), [
    ["牛奶", "04:59"], ["寿司", "12:35"], ["咖啡", "16:00"], ["粥", "21:00"],
  ]);
  assert.deepEqual(Object.keys(person).sort(), ["displayName", "meals", "photosShared"]);
  assert.doesNotMatch(JSON.stringify(person), /calories|https:|\.jpg/);
  assert.equal(Object.keys(urls).length, 2);
  assert.match(person.meals[1].thumbKey, /^[a-f0-9]{64}$/);
  assert.equal(urls[person.meals[1].thumbKey], params.photos[0].thumbUrl);
  assert.equal(urls[person.meals[2].thumbKey], params.photos[1].thumbUrl);
  assert.equal(person.meals[3].thumbKey, null);

  const hidden = summarizeBuddyPersonToday({ ...params, sharePhotos: false, entries: [] });
  const hiddenUrls = {};
  const privatePerson = toBuddyWidgetPerson(hidden, hiddenUrls);
  assert.deepEqual(hiddenUrls, {});
  assert.ok(privatePerson.meals.every((meal) => meal.thumbKey === null && meal.foodSummary === ""));
});

test("封面优先级、稳定回退与签名失败后的实际首图保持一致", () => {
  const photo = (position, extra = {}) => ({
    mealType: "lunch", position, isCover: false, isUtility: null, isLowQuality: null,
    aestheticScore: null, thumbKey: "private/" + position, thumbUrl: "https://cos.invalid/" + position,
    createdAt: new Date(Date.UTC(2026, 11, 12, 4, position)), ...extra,
  });
  const summary = (...photos) => summarizeBuddyPersonToday({
    displayName: "甲", bizDate: "2026-12-12", entries: [], goalCalories: 1600,
    shareCalories: false, sharePhotos: true, photos,
  });
  const first = (...photos) => summary(...photos).meals[0].thumbUrl;
  const a = photo(0), b = photo(1, { aestheticScore: 0.6 });
  const low = photo(2, { isLowQuality: true, aestheticScore: -0.7 });
  const utility = photo(3, { isUtility: true, aestheticScore: 1 });
  assert.equal(first(utility, low, a), a.thumbUrl);
  assert.equal(first(utility, low), low.thumbUrl);
  assert.equal(first(utility, { ...a, isUtility: true }), utility.thumbUrl);
  assert.equal(first(low, { ...a, isLowQuality: true }), a.thumbUrl);
  assert.equal(first(b, { ...a, aestheticScore: 0.6 }), a.thumbUrl);
  assert.equal(first({ ...b, isCover: true }, { ...a, isCover: true }), a.thumbUrl);
  const person = summary(utility, low, b, a);
  const meal = person.meals[0];
  assert.equal(meal.timeHHmm, "12:03");
  assert.equal(meal.photoCount, 4);
  assert.deepEqual(meal.photos.map(p => p.thumbUrl), [b.thumbUrl, a.thumbUrl, low.thumbUrl]);
  const urls = {};
  const widget = toBuddyWidgetPerson(person, urls).meals[0];
  assert.deepEqual(widget.thumbKeys, meal.photos.map(p => p.thumbKey));
  assert.equal(widget.thumbKey, meal.thumbKey);
  assert.equal(widget.photoCount, 4);
  assert.equal(Object.keys(urls).length, 3);
  assert.doesNotMatch(JSON.stringify(person), /private|aestheticScore|isUtility/);
  const broken = { ...a, isCover: true, thumbUrl: null };
  const fallback = summary(broken, low);
  assert.equal(fallback.latestMeal.thumbUrl, low.thumbUrl);
  assert.equal(fallback.meals[0].coverLowQuality, true);
  assert.equal(toBuddyWidgetPerson(fallback, {}).meals[0].coverLowQuality, true);
  const none = summary(broken).meals[0];
  assert.deepEqual([none.thumbKey, none.thumbUrl, none.photos, none.photoCount, none.coverLowQuality], [null, null, [], 1, false]);
});

test("空餐盘发送开饭邀请", () => {
  assert.equal(BUDDY_NUDGE_PRESETS.remind_meal.pushTitleSuffix, "喊你吃饭");
  assert.equal(BUDDY_NUDGE_PRESETS.remind_meal.message, "我开饭啦，你吃了吗？");
});

test("按上海时间段判断是否提示催打卡与 Zod 入参校验", () => {
  // 13:00 上海时间（05:00 UTC），未打午餐 -> 触发提醒提示
  assert.equal(
    shouldPromptRemindBuddy(
      { breakfast: true, lunch: false, dinner: false, snack: false },
      new Date("2026-12-10T05:00:00.000Z"),
      "Asia/Shanghai",
    ),
    true,
  );
  // 13:00 已打午餐 -> 不触发
  assert.equal(
    shouldPromptRemindBuddy(
      { breakfast: true, lunch: true, dinner: false, snack: false },
      new Date("2026-12-10T05:00:00.000Z"),
      "Asia/Shanghai",
    ),
    false,
  );

  assert.equal(buddyBindSchema.safeParse({ code: "482916" }).success, true);
  assert.equal(buddyBindSchema.safeParse({ code: "12ab56" }).success, false);
  assert.equal(buddyPreferencesSchema.safeParse({}).success, false);
  assert.equal(buddyPreferencesSchema.safeParse({ sharePhotos: false }).success, true);
  assert.equal(buddyNudgeSchema.safeParse({ presetKey: "remind_meal" }).success, true);
  assert.equal(buddyNudgeSchema.safeParse({ presetKey: "free_text" }).success, false);
  assert.equal(Object.keys(BUDDY_NUDGE_PRESETS).length, 4);
  assert.equal(
    devicePushTokenPutSchema.safeParse({
      deviceId: "ios-device-12345678",
      platform: "ios",
      apnsToken: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
      apnsEnvironment: "sandbox",
    }).success,
    true,
  );
  assert.equal(
    devicePushTokenPutSchema.safeParse({
      deviceId: "ios-device-12345678",
      apnsToken: "not-hex-token!!!",
    }).success,
    false,
  );
});

function isolateApns(t) {
  resetApnsCacheForTest();
  for (const name of ["APNS_KEY_ID", "APNS_TEAM_ID", "APNS_BUNDLE_ID", "APNS_PRIVATE_KEY", "APNS_PRIVATE_KEY_PATH"]) {
    const saved = process.env[name];
    delete process.env[name];
    t.after(() => {
      if (saved === undefined) delete process.env[name];
      else process.env[name] = saved;
    });
  }
  t.after(resetApnsCacheForTest);
}

test("APNs 仅在运行时读取挂载文件，读取失败时日志不泄露路径", (t) => {
  isolateApns(t);
  const folder = mkdtempSync(path.join(tmpdir(), "apns-local-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const errors = t.mock.method(console, "error", () => {});
  const file = path.join(folder, "test.p8");
  process.env.APNS_PRIVATE_KEY_PATH = file;
  assert.equal(getApnsConfig(), null);
  assert.equal(errors.mock.callCount(), 0);
  Object.assign(process.env, { APNS_KEY_ID: "key", APNS_TEAM_ID: "team", APNS_BUNDLE_ID: "test" });
  assert.equal(getApnsConfig(), null);
  assert.deepEqual(errors.mock.calls[0].arguments, ["[BodyTrace] 无法读取运行时 APNs 签名文件"]);
  writeFileSync(file, "synthetic-sample", { mode: 0o600 });
  assert.equal(getApnsConfig()?.privateKeyPem, "synthetic-sample");
});

test("APNs 客户端：ES256 IEEE-P1363 签名验签、JWT 缓存、沙盒/生产路由、410 失效标记与未配置降级", async (t) => {
  isolateApns(t);
  assert.equal(isApnsConfigured(), false);
  const skipped = await sendApnsNotification({
    token: "a".repeat(64),
    environment: "sandbox",
    pushType: "alert",
    priority: 10,
    payload: { aps: { alert: "hi" } },
  });
  assert.equal(skipped.ok, false);
  assert.equal(skipped.skipped, true);
  assert.equal(skipped.reason, "APNS_UNCONFIGURED");
  // 生成临时 P-256 密钥对验证真实 ES256 JWT 签发与验签
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const config = {
    keyId: "ABC1234567",
    teamId: "TEAM987654",
    bundleId: "com.aigcwe.bodytrace",
    privateKeyPem: pem,
  };

  resetApnsCacheForTest();
  const jwt1 = buildApnsJwt(config, 1_700_000_000);
  const jwt2 = buildApnsJwt(config, 1_700_000_100);
  assert.equal(jwt1, jwt2, "50 分钟内应复用缓存 JWT");

  // 时钟回拨（nowSec < issuedAtSec）时必须重签，避免使用未来签发时间的 JWT
  const jwtRollback = buildApnsJwt(config, 1_699_999_900);
  assert.notEqual(jwtRollback, jwt1, "时钟回拨后不应复用旧 JWT");

  // 私钥轮换（同 teamId/keyId 但私钥变化）时必须立即失效缓存
  const { privateKey: rotatedKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const rotatedJwt = buildApnsJwt(
    { ...config, privateKeyPem: rotatedKey.export({ type: "pkcs8", format: "pem" }).toString() },
    1_700_000_100,
  );
  assert.notEqual(rotatedJwt, jwt1, "私钥轮换后必须生成全新 JWT");
  resetApnsCacheForTest();
  buildApnsJwt(config, 1_700_000_000);

  const [h, p, s] = jwt1.split(".");
  const header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
  const claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
  assert.deepEqual(header, { alg: "ES256", kid: "ABC1234567" });
  assert.deepEqual(claims, { iss: "TEAM987654", iat: 1_700_000_000 });
  const sigBuf = Buffer.from(s, "base64url");
  assert.equal(sigBuf.length, 64, "ES256 IEEE-P1363 签名长度必须为 64 字节");
  assert.equal(
    verify("sha256", Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, sigBuf),
    true,
  );

  // 验证 sandbox / production 网关路由、collapse-id 与 410 自动标记失效令牌
  const recorded = [];
  const okResult = await sendApnsNotification(
    {
      token: "deadbeef".repeat(8),
      environment: "sandbox",
      pushType: "background",
      priority: 5,
      collapseId: "bt-buddy-1",
      payload: { aps: { "content-available": 1 }, btType: "buddy_sync" },
    },
    {
      config,
      nowSec: 1_700_000_100,
      transport: async (host, path, headers, body) => {
        recorded.push({ host, path, headers, body });
        return { status: 200, apnsId: "apns-uuid-1", body: "" };
      },
    },
  );
  assert.equal(okResult.ok, true);
  assert.equal(recorded[0].host, "https://api.sandbox.push.apple.com");
  assert.equal(recorded[0].headers["apns-topic"], "com.aigcwe.bodytrace");
  assert.equal(recorded[0].headers["apns-push-type"], "background");
  assert.equal(recorded[0].headers["apns-collapse-id"], "bt-buddy-1");

  const goneResult = await sendApnsNotification(
    {
      token: "deadbeef".repeat(8),
      environment: "production",
      pushType: "alert",
      priority: 10,
      payload: { aps: { alert: { title: "hi", body: "body" } } },
    },
    {
      config,
      nowSec: 1_700_000_100,
      transport: async (host) => {
        assert.equal(host, "https://api.push.apple.com");
        return { status: 410, apnsId: null, body: JSON.stringify({ reason: "Unregistered" }) };
      },
    },
  );
  assert.equal(goneResult.ok, false);
  assert.equal(goneResult.invalidToken, true);
  assert.equal(goneResult.reason, "Unregistered");
});

test("MySQL 迁移守卫：drizzle/mysql/*.sql 中所有 CREATE TABLE 必须显式声明 InnoDB 与 utf8mb4_bin", () => {
  const migrationDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../drizzle/mysql");
  const sqlFiles = readdirSync(migrationDir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  assert.ok(sqlFiles.length > 0, "应存在 MySQL 迁移文件");

  for (const file of sqlFiles) {
    const content = readFileSync(path.join(migrationDir, file), "utf8");
    const statements = content.split("--> statement-breakpoint");
    for (const stmt of statements) {
      if (!/^\s*CREATE\s+TABLE\b/i.test(stmt)) continue;
      assert.match(
        stmt,
        /ENGINE=InnoDB\s+DEFAULT\s+CHARSET=utf8mb4\s+COLLATE=utf8mb4_bin\s*;\s*$/i,
        `${file} 存在未声明 ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin 的 CREATE TABLE 语句，可能导致外键排序规则冲突`,
      );
    }
  }
});

test("各时段分别计餐，餐次类型覆盖数和实际餐数互不混用", () => {
  const { currentBuddyMealPeriod } = requireTs("../src/lib/buddy.ts", import.meta.url);
  const at = (time) => new Date(`2026-12-12T${time}:00+08:00`);
  const times = ["00:00", "05:00", "11:00", "15:00", "17:00", "21:00"];
  assert.deepEqual(times.map((time) => currentBuddyMealPeriod(at(time))),
    ["early", "breakfast", "lunch", "tea", "dinner", "late"]);
  const summary = summarizeBuddyPersonToday({
    displayName: "甲", bizDate: "2026-12-12", goalCalories: 1800, photos: [],
    sharePhotos: true, shareCalories: true,
    entries: ["snack", "breakfast", "lunch", "snack", "dinner", "snack"].map((mealType, i) => ({
      mealType, name: "餐食", calories: 100, createdAt: at(times[i]),
    })),
  });
  assert.equal(summary.mealsCount, 6);
  assert.equal(summary.mealsCount, summary.meals.length);
  assert.equal(summary.consumedKcal, 600);
  assert.equal(Object.values(summary.mealSlots).filter(Boolean).length, 4);
});

test("同一份加餐跨界上传共用餐食时间，不合并明确指定的另一餐", () => {
  const at = (time) => new Date(`2026-12-12T${time}+08:00`);
  function summary(start, end, foodTime, photoTime) {
    return summarizeBuddyPersonToday({
      displayName: "甲", bizDate: "2026-12-12", goalCalories: 1800,
      sharePhotos: true, shareCalories: true,
      entries: [{ mealType: "snack", name: "米粥", calories: 90, mealTime: foodTime, createdAt: at(start) }],
      photos: [{ mealType: "snack", thumbKey: "a", thumbUrl: "https://cos.invalid/a", mealTime: photoTime, createdAt: at(end) }],
    });
  }
  for (const [start, end, time] of [
    ["20:59:50", "21:00:04", "20:59"],
    ["04:59:50", "05:00:00", "04:59"],
  ]) {
    const result = summary(start, end);
    assert.equal(result.mealsCount, 1);
    assert.equal(result.meals[0].timeHHmm, time);
    assert.equal(result.meals[0].foodSummary, "米粥");
    assert.equal(result.latestMeal.thumbUrl, "https://cos.invalid/a");
  }
  const explicit = summary("20:59:50", "21:12:20", "16:05", "16:05");
  assert.equal(explicit.mealsCount, 1);
  assert.equal(explicit.latestMeal.timeHHmm, "16:05");
  assert.equal(summary("20:59:50", "21:00:04", "20:59", "21:00").mealsCount, 2);
  assert.equal(summary("16:00:00", "21:00:04").mealsCount, 2);
});

test("后来记录夜宵不会把跨界上传的照片从原餐移走", () => {
  const { groupBuddyMeals } = requireTs("../src/lib/buddy.ts", import.meta.url);
  const snack = (time) => ({ mealType: "snack", createdAt: new Date(`2026-12-12T${time}+08:00`) });
  const photo = snack("21:00:04");
  const groups = groupBuddyMeals([snack("20:59:50"), snack("22:00:00")], [photo]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups[0].photos, [photo]);
  assert.deepEqual(groups[1].photos, []);
  const independent = groupBuddyMeals([{ ...snack("20:59:50"), mealTime: "15:05" }], [photo]);
  assert.equal(independent.length, 2);
  assert.deepEqual(independent[1].photos, [photo]);
});
