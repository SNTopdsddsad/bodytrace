import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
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
} = requireTs("../src/lib/buddy.ts", import.meta.url);

const {
  buildApnsJwt,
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

  // 仅上传餐照且关闭 sharePhotos 时，兜底文案应为“已打卡”而非泄露“晒图/餐照”
  const photoOnlyHidden = summarizeBuddyPersonToday({
    displayName: "林小满",
    bizDate: "2026-12-10",
    entries: [],
    photos,
    goalCalories: 1650,
    sharePhotos: false,
    shareCalories: false,
  });
  assert.equal(photoOnlyHidden.meals[0].foodSummary, "午餐已打卡");
  assert.equal(photoOnlyHidden.latestMeal?.foodName, "午餐已打卡");
  assert.equal(photoOnlyHidden.latestMeal?.thumbUrl, null);
  assert.equal(photoOnlyHidden.latestMeal?.thumbKey, null);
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

test("APNs 客户端：ES256 IEEE-P1363 签名验签、JWT 缓存、沙盒/生产路由、410 失效标记与未配置降级", async () => {
  resetApnsCacheForTest();
  // 未配置环境变量时优雅跳过
  const savedEnv = {
    APNS_KEY_ID: process.env.APNS_KEY_ID,
    APNS_TEAM_ID: process.env.APNS_TEAM_ID,
    APNS_BUNDLE_ID: process.env.APNS_BUNDLE_ID,
    APNS_PRIVATE_KEY: process.env.APNS_PRIVATE_KEY,
    APNS_PRIVATE_KEY_PATH: process.env.APNS_PRIVATE_KEY_PATH,
  };
  delete process.env.APNS_KEY_ID;
  delete process.env.APNS_TEAM_ID;
  delete process.env.APNS_BUNDLE_ID;
  delete process.env.APNS_PRIVATE_KEY;
  delete process.env.APNS_PRIVATE_KEY_PATH;
  try {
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
  } finally {
    Object.assign(process.env, savedEnv);
  }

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
