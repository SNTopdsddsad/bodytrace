import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import sharp from "sharp";
import { require as requireTs } from "tsx/cjs/api";

// 为惰性 MySQL 连接池提供单元测试占位串（所有测试用例均在离线内存仓库或无 DB 降级模式下运行）
process.env.DATABASE_URL ??= "mysql://unit_test:unit_test@127.0.0.1:3306/bodytrace_unit_test";

const {
  AI_RUNTIME_CONFIG_CACHE_TTL_MS,
  AiConfigError,
  aiConfigErrorToResponse,
  buildAdminAiConfigView,
  decryptAiApiKey,
  encryptAiApiKey,
  getAdminAiConfig,
  getDynamicAiLimitOverrides,
  getEffectiveAiRuntimeConfig,
  invalidateAiRuntimeConfigCache,
  loadCachedAiRuntimeConfigRow,
  maskApiKey,
  mergeAiRuntimeConfig,
  probeAiModelConnectivity,
  setAiRuntimeConfigRepositoryForTest,
  updateAdminAiConfig,
  validateAndNormalizeAiBaseUrl,
} = requireTs("../src/services/ai-config.ts", import.meta.url);

const {
  resolveEffectiveAiLimits,
} = requireTs("../src/services/ai-quota.ts", import.meta.url);

const {
  AI_MAINTENANCE_MESSAGE,
  AiGatewayError,
  aiGatewayErrorToResponse,
  buildChatCompletionsUrl,
  estimateMealForUser,
  parseFoodLabelForUser,
  prefillFoodForUser,
  resolveTextModelConfig,
  resolveVisionModelConfig,
} = requireTs("../src/services/ai.ts", import.meta.url);

const adminAiConfigRoute = requireTs(
  "../src/app/api/v1/admin/ai-config/route.ts",
  import.meta.url,
);
const adminAiConfigTestRoute = requireTs(
  "../src/app/api/v1/admin/ai-config/test/route.ts",
  import.meta.url,
);

test.after(async () => {
  setAiRuntimeConfigRepositoryForTest(null);
  if (globalThis.bodytraceMySqlPool?.end) {
    await globalThis.bodytraceMySqlPool.end().catch(() => {});
  }
});

function createMemoryConfigRepo(initialRow = null) {
  let storedRow = initialRow ? { ...initialRow } : null;
  let readCount = 0;
  let writeCount = 0;
  let shouldFailRead = false;

  return {
    repo: {
      async readRow() {
        readCount += 1;
        if (shouldFailRead) {
          throw new Error("ECONNREFUSED simulated DB outage");
        }
        return storedRow ? { ...storedRow } : null;
      },
      async upsertRow(updater) {
        writeCount += 1;
        storedRow = updater(storedRow ? { ...storedRow } : null);
        return { ...storedRow };
      },
    },
    getRawRow: () => (storedRow ? { ...storedRow } : null),
    getReadCount: () => readCount,
    getWriteCount: () => writeCount,
    setShouldFailRead: (flag) => {
      shouldFailRead = flag;
    },
  };
}

function flipHexChar(hexStr, index = 0) {
  const chars = hexStr.split("");
  chars[index] = chars[index].toLowerCase() === "a" ? "b" : "a";
  return chars.join("");
}

/* ==================== 1. AES-256-GCM 静态加密、随机 IV 与篡改校验 ==================== */

test("AES-256-GCM 密钥加解密：随机 12B IV、16B AuthTag、主密钥优先级与任意字节篡改拒绝", () => {
  const env = {
    AI_CONFIG_ENCRYPTION_KEY: "primary-encryption-master-key-32bytes!",
    BETTER_AUTH_SECRET: "fallback-better-auth-secret-value",
  };
  const plainKey = "sk-live-dashscope-secret-9a2f";

  const cipher1 = encryptAiApiKey(plainKey, env);
  const cipher2 = encryptAiApiKey(plainKey, env);

  assert.notEqual(cipher1, cipher2, "相同明文每次加密必须使用不同的随机 IV");
  assert.equal(cipher1.includes(plainKey), false, "密文中绝不可包含明文片段");
  assert.match(cipher1, /^v1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);

  assert.equal(decryptAiApiKey(cipher1, env), plainKey);
  assert.equal(decryptAiApiKey(cipher2, env), plainKey);

  // 未配置 AI_CONFIG_ENCRYPTION_KEY 时自动回退使用 BETTER_AUTH_SECRET
  const authOnlyEnv = { BETTER_AUTH_SECRET: "fallback-better-auth-secret-value" };
  const authCipher = encryptAiApiKey(plainKey, authOnlyEnv);
  assert.equal(decryptAiApiKey(authCipher, authOnlyEnv), plainKey);

  // 不同主密钥绝不可跨密钥解密
  assert.throws(
    () => decryptAiApiKey(cipher1, authOnlyEnv),
    (err) => err instanceof AiConfigError && err.code === "AI_KEY_DECRYPT_FAILED",
  );

  // 篡改 IV、AuthTag、密文载荷或版本号均必须校验失败
  const [, ivHex, tagHex, bodyHex] = cipher1.split(":");
  for (const tampered of [
    `v2:${ivHex}:${tagHex}:${bodyHex}`,
    `v1:${flipHexChar(ivHex, 2)}:${tagHex}:${bodyHex}`,
    `v1:${ivHex}:${flipHexChar(tagHex, 4)}:${bodyHex}`,
    `v1:${ivHex}:${tagHex}:${flipHexChar(bodyHex, 0)}`,
    "v1:invalid",
  ]) {
    assert.throws(
      () => decryptAiApiKey(tampered, env),
      (err) => err instanceof AiConfigError && err.code === "AI_KEY_DECRYPT_FAILED",
      `篡改密文必须被拒绝: ${tampered}`,
    );
  }

  // 缺失加密主密钥时严禁使用弱默认密钥落库
  assert.throws(
    () => encryptAiApiKey(plainKey, {}),
    (err) => err instanceof AiConfigError && err.code === "AI_CONFIG_SECRET_MISSING",
  );

  // 防呆：禁止误把前端展示的脱敏掩码当作真密钥提交加密
  assert.throws(
    () => encryptAiApiKey("sk-••••••9a2f", env),
    (err) => err instanceof AiConfigError && err.code === "AI_CONFIG_INVALID_INPUT",
  );
});

/* ==================== 2. 密钥脱敏掩码与零明文泄露测试 ==================== */

test("脱敏掩码：标准 sk- 密钥与短密钥安全脱敏，管理视图零明文与零密文暴露", () => {
  assert.equal(maskApiKey(null), null);
  assert.equal(maskApiKey("   "), null);
  assert.equal(maskApiKey("abcd"), "••••••");
  assert.equal(maskApiKey("sk-short"), "••••••rt");
  assert.equal(maskApiKey("sk-123456789a2f"), "sk-••••••9a2f");
  assert.equal(maskApiKey("customtoken123456"), "cus••••••3456");

  const env = {
    BETTER_AUTH_SECRET: "unit-test-secret-key-for-admin-view",
    AI_TEXT_API_KEY: "sk-env-deepseek-key-3c1b",
  };
  const visionPlain = "sk-db-qwen-secret-9a2f";
  const visionCipher = encryptAiApiKey(visionPlain, env);

  const view = buildAdminAiConfigView(
    {
      id: "default",
      aiEnabled: true,
      visionBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
      visionApiKeyCipher: visionCipher,
      visionModel: "qwen3-vl-flash",
      proVisionModel: "qwen3-vl-max",
      visionEnableThinking: false,
      textBaseUrl: null,
      textApiKeyCipher: null,
      textModel: null,
      proTextModel: null,
      enableWebSearch: true,
      freeDailyVisionLimit: 15,
      freeDailyTextLimit: null,
      proDailyVisionLimit: null,
      proDailyTextLimit: null,
      perMinuteLimit: null,
      updatedBy: "admin_secret",
      updatedAt: new Date("2026-12-14T08:00:00.000Z"),
    },
    env,
  );

  assert.equal(view.visionApiKeyConfigured, true);
  assert.equal(view.visionApiKeyMasked, "sk-••••••9a2f");
  assert.equal(view.visionApiKeySource, "db");
  assert.equal(view.textApiKeyConfigured, true);
  assert.equal(view.textApiKeyMasked, "sk-••••••3c1b");
  assert.equal(view.textApiKeySource, "env");

  const serialized = JSON.stringify(view);
  assert.equal(serialized.includes(visionPlain), false, "管理视图绝不可暴露数据库明文密钥");
  assert.equal(serialized.includes("sk-env-deepseek-key-3c1b"), false, "管理视图绝不可暴露环境变量明文密钥");
  assert.equal(serialized.includes(visionCipher), false, "管理视图绝不可暴露底层 AES-GCM 密文");
  assert.equal(serialized.includes("v1:"), false);
});

/* ==================== 3. 严格防 SSRF URL 校验测试 ==================== */

test("SSRF 防护：放行合法公网 HTTPS 端点，全面拦截非 HTTPS、凭据、参数、路径穿越、私网与云元数据 IP", () => {
  // 合法公网 HTTPS URL 规范化去尾斜杠
  assert.equal(
    validateAndNormalizeAiBaseUrl(" https://dashscope.aliyuncs.com/compatible-mode/v1/ "),
    "https://dashscope.aliyuncs.com/compatible-mode/v1",
  );
  assert.equal(
    validateAndNormalizeAiBaseUrl("https://api.deepseek.com/"),
    "https://api.deepseek.com",
  );
  assert.equal(
    validateAndNormalizeAiBaseUrl("https://[2606:4700:4700::1111]/v1/"),
    "https://[2606:4700:4700::1111]/v1",
  );
  // 172.16.0.0/12 边界外的合法公网 IPv4 不误伤
  assert.equal(validateAndNormalizeAiBaseUrl("https://172.15.255.1/v1"), "https://172.15.255.1/v1");
  assert.equal(validateAndNormalizeAiBaseUrl("https://172.32.0.1/v1"), "https://172.32.0.1/v1");

  const maliciousUrls = [
    // 协议违规
    "http://api.deepseek.com/v1",
    "http://127.0.0.1:11434/v1",
    "file:///etc/passwd",
    "ftp://api.deepseek.com/v1",
    // 内嵌凭据、查询串、锚点、反斜杠与点路径穿越
    "https://user:pass@api.deepseek.com/v1",
    "https://admin@api.deepseek.com/v1",
    "https://@api.deepseek.com/v1",
    "https://api.deepseek.com/v1?api_key=leak",
    "https://api.deepseek.com/v1?",
    "https://api.deepseek.com/v1#internal",
    "https://api.deepseek.com/v1#",
    "https://api.deepseek.com/v1/../admin",
    "https://api.deepseek.com/v1/%2e%2e/admin",
    "https://api.deepseek.com/v1/%252e%252e/admin",
    "https://api.deepseek.com\\@169.254.169.254/v1",
    // 本机与内网域名
    "https://localhost/v1",
    "https://localhost:8443/v1",
    "https://localhost./v1",
    "https://api.localhost/v1",
    "https://ollama.local/v1",
    "https://ollama.local./v1",
    "https://metadata.google.internal/computeMetadata/v1",
    "https://redis-internal/v1",
    // IPv4 环回、RFC1918 私网、链路本地/云元数据、CGNAT、0.0.0.0/8 及整数/进制变形 IP
    "https://127.0.0.1/v1",
    "https://127.255.255.254/v1",
    "https://2130706433/v1", // 127.0.0.1 十进制整数
    "https://0x7f000001/v1", // 127.0.0.1 十六进制
    "https://0177.0.0.1/v1", // 127.0.0.1 八进制
    "https://10.0.0.1/v1",
    "https://172.16.0.1/v1",
    "https://172.31.255.255/v1",
    "https://192.168.1.100/v1",
    "https://169.254.169.254/latest/meta-data",
    "https://169.254.0.23/v1",
    "https://0.0.0.0/v1",
    "https://100.64.0.1/v1",
    "https://100.100.100.200/latest/meta-data",
    // IPv6 环回、未指定、ULA 私网、链路本地与 IPv4-mapped 内网/云元数据地址
    "https://[::1]/v1",
    "https://[::]/v1",
    "https://[fc00::1]/v1",
    "https://[fd00:ec2::254]/latest/meta-data",
    "https://[fe80::1]/v1",
    "https://[::ffff:127.0.0.1]/v1",
    "https://[::ffff:169.254.169.254]/v1",
    "https://[::ffff:10.0.0.1]/v1",
    "https://[::ffff:192.168.0.1]/v1",
    "https://[64:ff9b::169.254.169.254]/v1",
  ];

  for (const badUrl of maliciousUrls) {
    assert.throws(
      () => validateAndNormalizeAiBaseUrl(badUrl),
      (err) => err instanceof AiConfigError && err.code === "AI_CONFIG_INVALID_URL",
      `SSRF 校验必须拦截恶意地址: ${badUrl}`,
    );
    assert.throws(
      () => buildChatCompletionsUrl(badUrl),
      (err) => err instanceof AiGatewayError && err.code === "AI_UNCONFIGURED",
      `AI 网关 URL 构建必须拦截恶意地址: ${badUrl}`,
    );
  }
});

/* ==================== 4. 三级回退合并、局部更新、15s 缓存与无 DB 降级 ==================== */

test("三级优先级合并、局部更新保留/清空密钥、15s 内存缓存主动刷新与 DB 故障优雅回退", async () => {
  const harness = createMemoryConfigRepo(null);
  setAiRuntimeConfigRepositoryForTest(harness.repo);

  const env = {
    BETTER_AUTH_SECRET: "unit-test-master-secret-key-2026",
    AI_VISION_BASE_URL: "https://env-vision.example.com/v1",
    AI_VISION_API_KEY: "sk-env-vision-key-1111",
    AI_VISION_MODEL: "env-vl-flash",
    AI_TEXT_API_KEY: "sk-env-text-key-2222",
    AI_FREE_DAILY_VISION_LIMIT: "12",
    AI_PRO_DAILY_TEXT_LIMIT: "180",
  };

  // 1. 库表为空时：环境变量 > 默认常量
  const fromEnv = await getEffectiveAiRuntimeConfig({ env, nowMs: 1_000 });
  assert.equal(fromEnv.configSource, "env");
  assert.equal(fromEnv.visionBaseUrl, "https://env-vision.example.com/v1");
  assert.equal(fromEnv.visionApiKey, "sk-env-vision-key-1111");
  assert.equal(fromEnv.visionApiKeySource, "env");
  assert.equal(fromEnv.visionModel, "env-vl-flash");
  assert.equal(fromEnv.proVisionModel, "qwen3-vl-plus"); // 默认常量兜底
  assert.equal(fromEnv.textBaseUrl, "https://api.deepseek.com"); // 默认常量兜底
  assert.equal(fromEnv.limits.freeDailyVision, 12);
  assert.equal(fromEnv.limits.freeDailyText, 20);
  assert.equal(fromEnv.limits.proDailyText, 180);
  assert.equal(harness.getReadCount(), 1);

  // 15 秒 TTL 内再次读取命中内存缓存，不重复查库
  await getEffectiveAiRuntimeConfig({ env, nowMs: 1_000 + AI_RUNTIME_CONFIG_CACHE_TTL_MS - 1 });
  assert.equal(harness.getReadCount(), 1);

  // 2. 首次 PUT 写入数据库：AES-256-GCM 密文落库，且立即刷新本进程缓存
  const afterFirstUpdate = await updateAdminAiConfig(
    {
      visionBaseUrl: "https://db-vision.example.com/compatible/v1/",
      visionApiKey: "sk-db-vision-override-9a2f",
      proVisionModel: "qwen3-vl-max-latest",
      visionEnableThinking: true,
      proTextModel: "deepseek-reasoner",
      enableWebSearch: false,
      freeDailyVisionLimit: 25,
      proDailyVisionLimit: 120,
    },
    "admin_user_1",
    { env, now: new Date("2026-12-14T10:00:00.000Z") },
  );

  const rawSaved = harness.getRawRow();
  assert.ok(rawSaved);
  assert.match(rawSaved.visionApiKeyCipher, /^v1:[0-9a-f]{24}:[0-9a-f]{32}:[0-9a-f]+$/);
  assert.equal(rawSaved.visionApiKeyCipher.includes("sk-db-vision-override-9a2f"), false);
  assert.equal(afterFirstUpdate.visionApiKeySource, "db");
  assert.equal(afterFirstUpdate.visionApiKeyMasked, "sk-••••••9a2f");
  assert.equal(afterFirstUpdate.visionBaseUrl, "https://db-vision.example.com/compatible/v1");
  assert.equal(afterFirstUpdate.freeDailyVisionLimit, 25);

  // 写库后无需等 15s，当前进程立即读到新配置（且命中刚刷新的缓存不产生额外 DB 读）
  const readsAfterWrite = harness.getReadCount();
  const immediateEffective = await getEffectiveAiRuntimeConfig({
    env,
    nowMs: Date.parse("2026-12-14T10:00:01.000Z"),
  });
  assert.equal(harness.getReadCount(), readsAfterWrite);
  assert.equal(immediateEffective.visionApiKey, "sk-db-vision-override-9a2f");
  assert.equal(immediateEffective.proVisionModel, "qwen3-vl-max-latest");
  assert.equal(immediateEffective.visionEnableThinking, true);
  assert.equal(immediateEffective.proTextModel, "deepseek-reasoner");
  assert.equal(immediateEffective.enableWebSearch, false);

  // ai-quota 动态配额合并联动验证
  const effectiveQuotaLimits = await resolveEffectiveAiLimits(env);
  assert.equal(effectiveQuotaLimits.freeDailyVision, 25); // DB 覆盖 env(12)
  assert.equal(effectiveQuotaLimits.proDailyVision, 120); // DB 覆盖 default(80)
  assert.equal(effectiveQuotaLimits.proDailyText, 180); // DB 为 null -> 回退 env(180)
  assert.equal(effectiveQuotaLimits.freeDailyText, 20); // DB 与 env 均空 -> 回退 default(20)

  // 3. 局部更新：不传 visionApiKey (undefined) 时必须保留原库内密钥不变！
  const prevCipher = rawSaved.visionApiKeyCipher;
  const afterPartialUpdate = await updateAdminAiConfig(
    {
      visionModel: "qwen3-vl-plus-2026",
    },
    "admin_user_2",
    { env, now: new Date("2026-12-14T10:02:00.000Z") },
  );
  assert.equal(harness.getRawRow().visionApiKeyCipher, prevCipher, "省略密钥字段必须保留原密文不变");
  assert.equal(afterPartialUpdate.visionModel, "qwen3-vl-plus-2026");
  assert.equal(afterPartialUpdate.visionApiKeySource, "db");
  assert.equal(afterPartialUpdate.visionApiKeyMasked, "sk-••••••9a2f");

  // 4. 局部更新：传空字符串 "" 或 null 清空数据库密钥与配额覆盖，自动回退至 .env
  const afterClearKey = await updateAdminAiConfig(
    {
      visionApiKey: "",
      freeDailyVisionLimit: null,
    },
    "admin_user_2",
    { env, now: new Date("2026-12-14T10:03:00.000Z") },
  );
  assert.equal(harness.getRawRow().visionApiKeyCipher, null);
  assert.equal(afterClearKey.visionApiKeySource, "env");
  assert.equal(afterClearKey.visionApiKeyMasked, "sk-••••••1111");
  assert.equal(afterClearKey.freeDailyVisionLimit, 12);

  // 5. TTL 过期后若数据库故障不可连，优雅降级回退读取 process.env 与默认值，绝不崩溃
  harness.setShouldFailRead(true);
  invalidateAiRuntimeConfigCache();
  const fallbackRow = await loadCachedAiRuntimeConfigRow({ nowMs: 9_000_000 });
  assert.equal(fallbackRow, null);
  const degradedEffective = await getEffectiveAiRuntimeConfig({ env, nowMs: 9_000_100 });
  assert.equal(degradedEffective.configSource, "env");
  assert.equal(degradedEffective.visionApiKey, "sk-env-vision-key-1111");
  assert.equal(await getDynamicAiLimitOverrides({ nowMs: 9_000_100 }), null);

  // 纯函数 mergeAiRuntimeConfig 在完全空环境下的内置默认值兜底
  const pureDefaults = mergeAiRuntimeConfig(null, {});
  assert.equal(pureDefaults.configSource, "default");
  assert.equal(pureDefaults.aiEnabled, true);
  assert.equal(pureDefaults.visionBaseUrl, "https://dashscope.aliyuncs.com/compatible-mode/v1");
  assert.equal(pureDefaults.textBaseUrl, "https://api.deepseek.com");
  assert.equal(pureDefaults.visionApiKeySource, "none");
  assert.equal(pureDefaults.textApiKeySource, "none");
});

/* ==================== 5. 全局紧急熔断开关（aiEnabled = false）测试 ==================== */

test("紧急熔断开关：aiEnabled=false 时三大 AI 接口在扣配额与网络请求前统一返回 503 AI_UNCONFIGURED", async () => {
  const harness = createMemoryConfigRepo({
    id: "default",
    aiEnabled: false,
    visionBaseUrl: null,
    visionApiKeyCipher: null,
    visionModel: null,
    proVisionModel: null,
    visionEnableThinking: false,
    textBaseUrl: null,
    textApiKeyCipher: null,
    textModel: null,
    proTextModel: null,
    enableWebSearch: true,
    freeDailyVisionLimit: null,
    freeDailyTextLimit: null,
    proDailyVisionLimit: null,
    proDailyTextLimit: null,
    perMinuteLimit: null,
    updatedBy: "admin_secret",
    updatedAt: new Date("2026-12-14T11:00:00.000Z"),
  });
  setAiRuntimeConfigRepositoryForTest(harness.repo);

  const env = {
    BETTER_AUTH_SECRET: "circuit-breaker-test-secret",
    AI_VISION_API_KEY: "sk-vision-valid",
    AI_TEXT_API_KEY: "sk-text-valid",
  };

  const tinyJpeg = await sharp({
    create: { width: 32, height: 32, channels: 3, background: { r: 250, g: 250, b: 250 } },
  })
    .jpeg()
    .toBuffer();

  let upstreamCalled = false;
  const forbiddenFetch = async () => {
    upstreamCalled = true;
    throw new Error("熔断关闭时绝不应调用上游大模型");
  };

  for (const invoke of [
    () =>
      parseFoodLabelForUser({
        userId: "user-cb-1",
        rawImages: [tinyJpeg],
        env,
        fetchImpl: forbiddenFetch,
      }),
    () =>
      estimateMealForUser({
        userId: "user-cb-1",
        text: "一碗牛肉面",
        env,
        fetchImpl: forbiddenFetch,
      }),
    () =>
      prefillFoodForUser({
        userId: "user-cb-1",
        name: "原味瑞士卷",
        brand: "山姆",
        env,
        fetchImpl: forbiddenFetch,
      }),
  ]) {
    let caughtError = null;
    try {
      await invoke();
      assert.fail("aiEnabled=false 时必须抛出熔断异常");
    } catch (err) {
      caughtError = err;
    }
    assert.ok(caughtError instanceof AiGatewayError);
    assert.equal(caughtError.code, "AI_UNCONFIGURED");
    assert.equal(caughtError.httpStatus, 503);
    assert.equal(caughtError.message, AI_MAINTENANCE_MESSAGE);

    const httpRes = aiGatewayErrorToResponse(caughtError);
    assert.equal(httpRes.status, 503);
    assert.deepEqual(await httpRes.json(), {
      code: "AI_UNCONFIGURED",
      error: "云端 AI 服务正在维护中，请稍后再试或使用手动录入",
    });
  }

  assert.equal(upstreamCalled, false);

  // 同时验证 resolveVisionModelConfig / resolveTextModelConfig 接收 runtime 时的动态参数路由
  const activeRuntime = mergeAiRuntimeConfig(
    {
      ...harness.getRawRow(),
      aiEnabled: true,
      visionModel: "qwen-vl-custom-free",
      proVisionModel: "qwen-vl-custom-pro",
      visionEnableThinking: true,
      textModel: "deepseek-chat",
      proTextModel: "deepseek-r1-distill",
      enableWebSearch: false,
    },
    env,
  );
  assert.equal(resolveVisionModelConfig(false, env, activeRuntime).model, "qwen-vl-custom-free");
  assert.equal(resolveVisionModelConfig(true, env, activeRuntime).model, "qwen-vl-custom-pro");
  assert.equal(resolveVisionModelConfig(true, env, activeRuntime).enableThinking, true);
  assert.equal(
    resolveTextModelConfig(env, { isPro: false, runtime: activeRuntime }).model,
    "deepseek-chat",
  );
  assert.equal(
    resolveTextModelConfig(env, { isPro: true, runtime: activeRuntime }).model,
    "deepseek-r1-distill",
  );
  assert.equal(
    resolveTextModelConfig(env, { isPro: true, runtime: activeRuntime }).enableWebSearch,
    false,
  );
});

/* ==================== 6. 后台连通性探测与管理员 HTTP 路由鉴权测试 ==================== */

test("连通性探测与管理路由：免重填密钥复用库内密文、请求载荷校验、上游报错反射密钥脱敏与 Admin 鉴权", async () => {
  const env = {
    BETTER_AUTH_SECRET: "probe-and-route-test-secret",
  };
  const savedVisionKey = "sk-stored-vision-secret-7788";
  const harness = createMemoryConfigRepo({
    id: "default",
    aiEnabled: true,
    visionBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    visionApiKeyCipher: encryptAiApiKey(savedVisionKey, env),
    visionModel: "qwen3-vl-flash",
    proVisionModel: "qwen3-vl-plus",
    visionEnableThinking: false,
    textBaseUrl: "https://api.deepseek.com",
    textApiKeyCipher: null,
    textModel: "deepseek-flash",
    proTextModel: null,
    enableWebSearch: true,
    freeDailyVisionLimit: null,
    freeDailyTextLimit: null,
    proDailyVisionLimit: null,
    proDailyTextLimit: null,
    perMinuteLimit: null,
    updatedBy: "admin_secret",
    updatedAt: new Date("2026-12-14T12:00:00.000Z"),
  });
  setAiRuntimeConfigRepositoryForTest(harness.repo);

  // 1. 不传 apiKey 时自动使用数据库解密后的密钥测试新模型名
  const capturedCalls = [];
  const okProbe = await probeAiModelConnectivity(
    {
      target: "vision",
      model: "qwen3-vl-plus-latest",
    },
    {
      env,
      fetchImpl: async (url, init) => {
        capturedCalls.push({
          url: String(url),
          init,
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return Response.json({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        });
      },
    },
  );

  assert.equal(okProbe.status, 200);
  assert.equal(okProbe.body.ok, true);
  assert.equal(okProbe.body.target, "vision");
  assert.equal(
    okProbe.body.endpoint,
    "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  );
  assert.equal(okProbe.body.model, "qwen3-vl-plus-latest");
  assert.equal(typeof okProbe.body.latencyMs, "number");
  assert.equal(capturedCalls.length, 1);
  assert.equal(capturedCalls[0].init.redirect, "error");
  assert.equal(capturedCalls[0].init.headers.Authorization, `Bearer ${savedVisionKey}`);
  assert.equal(capturedCalls[0].body.max_tokens, 16);
  assert.equal(capturedCalls[0].body.enable_thinking, false);
  assert.deepEqual(capturedCalls[0].body.messages, [{ role: "user", content: "Reply with OK." }]);

  // 2. 探测接口同样严格拦截 SSRF 内网/云元数据 baseUrl
  await assert.rejects(
    () =>
      probeAiModelConnectivity(
        {
          target: "text",
          baseUrl: "https://169.254.169.254/latest/meta-data",
          apiKey: "sk-temp-key-1234",
        },
        {
          env,
          fetchImpl: async () => {
            throw new Error("SSRF URL 绝不可到达 fetch");
          },
        },
      ),
    (err) => err instanceof AiConfigError && err.code === "AI_CONFIG_INVALID_URL",
  );

  // 3. 上游 401 错误体反射回显明文密钥时，探测响应必须彻底脱敏，绝不将密钥泄漏至响应 JSON
  const badKey = "sk-custom-probe-secret-9900";
  const failedProbe = await probeAiModelConnectivity(
    {
      target: "text",
      apiKey: badKey,
      model: "deepseek-chat",
    },
    {
      env,
      fetchImpl: async () =>
        Response.json(
          {
            error: {
              message: `Incorrect API key provided: ${badKey}. Authorization Bearer ${badKey}`,
            },
          },
          { status: 401 },
        ),
    },
  );
  assert.equal(failedProbe.status, 502);
  assert.equal(failedProbe.body.ok, false);
  assert.equal(JSON.stringify(failedProbe.body).includes(badKey), false, "探测错误响应绝不可反射明文密钥");
  assert.match(failedProbe.body.error, /HTTP 401/);

  // 3b. 支持 tier = "pro" 探测 Pro 模型，以及显式传 null 模拟“清空库内旧覆盖值回退 .env”的未保存表单状态
  const fallbackEnv = {
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
    AI_VISION_BASE_URL: "https://vision-env.example.com/v1",
    AI_VISION_API_KEY: "sk-env-fallback-vision-key-0001",
    AI_PRO_VISION_MODEL: "qwen3-vl-max-env",
  };
  const proFallbackCalls = [];
  const proFallbackProbe = await probeAiModelConnectivity(
    {
      target: "vision",
      tier: "pro",
      baseUrl: null,
      apiKey: null,
      model: null,
    },
    {
      env: fallbackEnv,
      fetchImpl: async (url, init) => {
        proFallbackCalls.push({
          url: String(url),
          auth: init?.headers?.Authorization,
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return Response.json({
          choices: [{ message: { role: "assistant", content: "OK" } }],
        });
      },
    },
  );
  assert.equal(proFallbackProbe.status, 200);
  assert.equal(proFallbackProbe.body.ok, true);
  assert.equal(proFallbackProbe.body.tier, "pro");
  assert.equal(proFallbackProbe.body.model, "qwen3-vl-max-env");
  assert.equal(
    proFallbackProbe.body.endpoint,
    "https://vision-env.example.com/v1/chat/completions",
  );
  assert.equal(
    proFallbackCalls[0].auth,
    "Bearer sk-env-fallback-vision-key-0001",
    "勾选清空库内密钥后探测应使用回退的 .env 密钥而非旧数据库密文",
  );

  // 3c. 未迁移（ER_NO_SUCH_TABLE 1146）时：strictMigrationCheck 向上抛供页面展示迁移提示，aiConfigErrorToResponse 返回 503 SCHEMA_NOT_MIGRATED
  setAiRuntimeConfigRepositoryForTest({
    async readRow() {
      const err = new Error("Table 'bodytrace_ai_runtime_config' doesn't exist");
      err.code = "ER_NO_SUCH_TABLE";
      err.errno = 1146;
      throw err;
    },
    async upsertRow() {
      const err = new Error("Table 'bodytrace_ai_runtime_config' doesn't exist");
      err.code = "ER_NO_SUCH_TABLE";
      err.errno = 1146;
      throw err;
    },
  });
  // 默认模式仍优雅降级不崩（供 C 端与总览使用）
  const degradedAdminView = await getAdminAiConfig({ env: fallbackEnv });
  assert.equal(degradedAdminView.configSource, "env");
  // 页面直读 strictMigrationCheck=true 显式抛出缺表错误
  await assert.rejects(
    () => getAdminAiConfig({ env: fallbackEnv, strictMigrationCheck: true }),
    (err) => err && err.code === "ER_NO_SUCH_TABLE",
  );
  const notMigratedRes = aiConfigErrorToResponse({ code: "ER_NO_SUCH_TABLE", errno: 1146 });
  assert.equal(notMigratedRes.status, 503);
  const notMigratedBody = await notMigratedRes.json();
  assert.equal(notMigratedBody.code, "SCHEMA_NOT_MIGRATED");

  // 还原 harness 供后续路由测试继续使用
  setAiRuntimeConfigRepositoryForTest(harness.repo);

  // 4. 验证 /api/v1/admin/ai-config 与 /api/v1/admin/ai-config/test 强制执行 requireAdminAccess
  const prevAdminSecret = process.env.ADMIN_SECRET;
  const prevAdminUsers = process.env.ADMIN_USER_IDS;
  const prevAuthSecret = process.env.BETTER_AUTH_SECRET;
  process.env.ADMIN_SECRET = "test-super-admin-bearer-token";
  process.env.ADMIN_USER_IDS = "";
  process.env.BETTER_AUTH_SECRET = env.BETTER_AUTH_SECRET;

  try {
    // 未携带凭据 -> 401
    const unauthGet = await adminAiConfigRoute.GET(
      new Request("https://app.bodytrace.example/api/v1/admin/ai-config"),
    );
    assert.equal(unauthGet.status, 401);

    const wrongTokenPut = await adminAiConfigRoute.PUT(
      new Request("https://app.bodytrace.example/api/v1/admin/ai-config", {
        method: "PUT",
        headers: {
          Authorization: "Bearer wrong-admin-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ aiEnabled: false }),
      }),
    );
    assert.equal(wrongTokenPut.status, 401);

    const unauthTest = await adminAiConfigTestRoute.POST(
      new Request("https://app.bodytrace.example/api/v1/admin/ai-config/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: "vision" }),
      }),
    );
    assert.equal(unauthTest.status, 401);

    // 携带正确 ADMIN_SECRET -> PUT 更新成功 & GET 查询成功，响应含 no-store 且无任何明文密钥
    const authedPut = await adminAiConfigRoute.PUT(
      new Request("https://app.bodytrace.example/api/v1/admin/ai-config", {
        method: "PUT",
        headers: {
          Authorization: "Bearer test-super-admin-bearer-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          textApiKey: "sk-new-admin-text-key-4f8a",
          proDailyTextLimit: 200,
        }),
      }),
    );
    assert.equal(authedPut.status, 200);
    assert.equal(authedPut.headers.get("cache-control"), "no-store");
    const putPayload = await authedPut.json();
    assert.equal(putPayload.config.textApiKeyConfigured, true);
    assert.equal(putPayload.config.textApiKeyMasked, "sk-••••••4f8a");
    assert.equal(putPayload.config.textApiKeySource, "db");
    assert.equal(putPayload.config.proDailyTextLimit, 200);
    assert.equal(putPayload.config.visionApiKeyMasked, "sk-••••••7788");
    assert.equal(JSON.stringify(putPayload).includes("sk-new-admin-text-key-4f8a"), false);
    assert.equal(JSON.stringify(putPayload).includes(savedVisionKey), false);

    const authedGet = await adminAiConfigRoute.GET(
      new Request("https://app.bodytrace.example/api/v1/admin/ai-config", {
        headers: { Authorization: "Bearer test-super-admin-bearer-token" },
      }),
    );
    assert.equal(authedGet.status, 200);
    const getPayload = await authedGet.json();
    assert.equal(getPayload.config.textApiKeyMasked, "sk-••••••4f8a");

    // 携带正确 ADMIN_SECRET 但提交 SSRF 私网地址 -> 400 拒绝
    const ssrfPut = await adminAiConfigRoute.PUT(
      new Request("https://app.bodytrace.example/api/v1/admin/ai-config", {
        method: "PUT",
        headers: {
          Authorization: "Bearer test-super-admin-bearer-token",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          visionBaseUrl: "https://127.0.0.1:8080/v1",
        }),
      }),
    );
    assert.equal(ssrfPut.status, 400);
  } finally {
    if (prevAdminSecret === undefined) delete process.env.ADMIN_SECRET;
    else process.env.ADMIN_SECRET = prevAdminSecret;
    if (prevAdminUsers === undefined) delete process.env.ADMIN_USER_IDS;
    else process.env.ADMIN_USER_IDS = prevAdminUsers;
    if (prevAuthSecret === undefined) delete process.env.BETTER_AUTH_SECRET;
    else process.env.BETTER_AUTH_SECRET = prevAuthSecret;
  }
});

/* ==================== 7. Apple HealthKit 5.1.3 物理隔离审计 ==================== */

test("HealthKit 5.1.3 物理隔离审计：ai-config.ts、ai.ts 与后台配置路由零引用健康/身体测量/文件系统模块", () => {
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  const targets = [
    "../src/services/ai-config.ts",
    "../src/services/ai.ts",
    "../src/app/api/v1/admin/ai-config/route.ts",
    "../src/app/api/v1/admin/ai-config/test/route.ts",
  ];

  for (const relPath of targets) {
    const code = stripComments(readFileSync(new URL(relPath, import.meta.url), "utf8"));
    for (const forbidden of [
      /from\s+["'][^"']*energy[^"']*["']/,
      /from\s+["'][^"']*measurements[^"']*["']/,
      /from\s+["'][^"']*profile[^"']*["']/,
      /from\s+["'][^"']*cos["']/,
      /from\s+["']node:fs["']/,
    ]) {
      assert.equal(
        forbidden.test(code),
        false,
        `${relPath} 严禁引用健康或持久化存储模块: ${forbidden}`,
      );
    }
  }

  // 确认 getAdminAiConfig 在无覆盖时亦可正常执行
  assert.equal(typeof getAdminAiConfig, "function");
});
