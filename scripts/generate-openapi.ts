/**
 * 从真实校验 schema 生成 OpenAPI 3.1 接口文档（docs/openapi.yaml）。
 *
 * 运行：npm run docs:api —— 修改接口契约后重新生成，不要手改产物。
 *
 * 请求体与参数直接复用 src/services、src/lib 的 Zod schema（文档与校验代码同源，
 * schema 改了文档就改）；响应结构当前代码没有 zod 校验，按
 * docs/BodyTrace_API_Reference.md 的契约在本文件 response 区声明。
 * 预览：npx @redocly/cli preview-docs docs/openapi.yaml
 */
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { stringify } from "yaml";
import {
  extendZodWithOpenApi,
  OpenAPIRegistry,
  OpenApiGeneratorV31,
} from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import { appleStoreEnvironments, entitlementPlans, entitlementSources, entitlementStatuses } from "@/db/schema";
import { AI_EXPECTED_USER } from "@/lib/ai-request-account";
import {
  aiConsentInputSchema,
  APP_TRANSACTION_HEADER,
  appleVerifyInputSchema,
  appleWebhookBodySchema,
  redeemPromoCodeSchema,
} from "@/services/entitlement";
import { EXPORT_SCOPES } from "@/lib/export";
import { appleNativeInput } from "@/lib/apple-signin";
import { energyConsentSchema, energySchemas } from "@/lib/energy";
import { PERIOD_FEELINGS, PERIOD_FLOWS, periodSchemas } from "@/lib/period";
import { todayStr } from "@/lib/date";
import { RECENT_MEALS_DEFAULT_DAYS, RECENT_MEALS_MAX_DAYS } from "@/lib/meal-reuse";
import { MEAL_ORDER } from "@/lib/nutrition";
import { mealClearSchema, mealCopySchema, mealCreateSchema, mealPatchSchema } from "@/services/meals";
import { mealSlotSchema, mealWriteSlotSchema, photoFlagText, photoScoreText } from "@/services/meal-slot";
import { foodInputSchema, foodPatchSchema } from "@/services/foods";
import { goalsSchema } from "@/services/goals";
import { profileSchema } from "@/services/profile";
import { measurementSchemas } from "@/lib/measurements";
import {
  SUPPLEMENT_MODES,
  SUPPLEMENT_SLOTS,
  SUPPLEMENT_STATUSES,
  supplementCreateSchema,
  supplementIntakeSchemas,
  supplementPatchSchema,
} from "@/lib/supplements";
import {
  WORKOUT_EXERCISE_STATUSES,
  WORKOUT_INTENSITIES,
  WORKOUT_MODES,
  workoutCaloriesSchema,
  workoutDurationMinutesSchema,
  workoutExerciseCreateSchema,
  workoutExercisePatchSchema,
  workoutExerciseReorderSchema,
  workoutIntensitySchema,
  workoutModeSchema,
  workoutQuickExerciseSchema,
  workoutSetSchema,
} from "@/lib/workouts";
import {
  BUDDY_NUDGE_PRESET_KEYS,
  buddyBindSchema,
  buddyLinkMutationSchema,
  buddyNudgeSchema,
  buddyWidgetNudgeSchema,
  buddyPreferencesSchema,
  devicePushTokenDeleteSchema,
  devicePushTokenPutSchema,
} from "@/lib/buddy";

extendZodWithOpenApi(z);

const registry = new OpenAPIRegistry();
const uuid = z.string().uuid();
const dateTime = z.string().datetime();

/** 共用描述片段 */
const BUSINESS_DATE = "真实日历日期 YYYY-MM-DD；记录类接口拒绝未来日期";
const TRAILING_NOTE = "服务端仅校验本 schema；以上错误响应均为 { error: 说明 }";

/* ───────────────────────────── 响应（文档契约） ───────────────────────────── */

const ApiError = registry.register(
  "ApiError",
  z.object({ error: z.string().describe("面向人的说明，不作为稳定的机器错误代码") }),
);
const AuthError = registry.register(
  "AuthError",
  z.object({ code: z.string().openapi({ example: "INVALID_OTP" }), message: z.string() }),
);
const OkResult = registry.register("OkResult", z.object({ ok: z.literal(true) }));
const AuthUser = registry.register(
  "AuthUser",
  z.looseObject({
    id: z.string(),
    name: z.string(),
    email: z.string().describe("手机注册或 Apple 未分配可用邮箱时为内部 .invalid 兼容地址"),
    phoneNumber: z.string().nullable().optional(),
    phoneNumberVerified: z.boolean().optional(),
  }),
);

const Macro = registry.register(
  "Macro",
  z.object({
    calories: z.number().describe("kcal"),
    protein: z.number().describe("g"),
    carbs: z.number().describe("g"),
    fat: z.number().describe("g"),
  }),
);
const Goals = registry.register(
  "Goals",
  z.object({
    calories: z.number().int().min(500).max(8000),
    protein: z.number().int().min(0).max(600),
    carbs: z.number().int().min(0).max(1200),
    fat: z.number().int().min(0).max(500),
  }),
);

const Food = registry.register(
  "Food",
  z.object({
    id: uuid,
    userId: z.string(),
    name: z.string(),
    brand: z.string().nullable(),
    calories: z.number(),
    protein: z.number(),
    carbs: z.number(),
    fat: z.number(),
    servingGrams: z.number().nullable(),
    isFavorite: z.boolean(),
    createdAt: dateTime,
    updatedAt: dateTime,
  }),
);
const ReferenceFood = registry.register(
  "ReferenceFood",
  z.object({
    id: z.number(),
    foodCode: z.string(),
    name: z.string(),
    englishName: z.string().nullable(),
    category: z.string().nullable(),
    calories: z.number().nullable(),
    protein: z.number().nullable(),
    carbs: z.number().nullable(),
    fat: z.number().nullable(),
    dietaryFiber: z.number().nullable(),
    edible: z.number().nullable(),
  }),
);

const mealEntryFields = z.object({
  id: uuid,
  userId: z.string(),
  date: z.string(),
  mealType: z.enum(MEAL_ORDER),
  mealTime: mealWriteSlotSchema.shape.mealTime.unwrap().nullable(),
  foodId: uuid.nullable().describe("一次性快照记餐或原食物删除后为 null，记录仍可改克数、可删除"),
  name: z.string(),
  grams: z.number(),
  calories: z.number(),
  protein: z.number(),
  carbs: z.number(),
  fat: z.number(),
  createdAt: dateTime,
  referenceCode: z.string().nullable().describe("命中公共食物参考库直记时的 foodCode；个人库或快照记餐为 null"),
});
const MealEntry = registry.register("MealEntry", mealEntryFields.extend({
  editVersion: z.string().regex(/^[0-9a-f]{64}$/).describe("编辑单条记录时原样回传为 expectedVersion"),
  per100g: Macro.describe("该记录当前的每 100g 营养值，编辑和预览应使用此精度"),
}));
const RecentMealItem = registry.register(
  "RecentMealItem",
  z.object({
    id: uuid,
    foodId: uuid.nullable(),
    name: z.string(),
    grams: z.number(),
    calories: z.number(),
    protein: z.number(),
    carbs: z.number(),
    fat: z.number(),
  }),
);
const RecentMealGroup = registry.register(
  "RecentMealGroup",
  z.object({
    date: z.string(),
    mealType: z.enum(MEAL_ORDER),
    label: z.string(),
    itemCount: z.number().int(),
    totals: Macro,
    items: z.array(RecentMealItem),
  }),
);
const MealPhoto = registry.register(
  "MealPhoto",
  z.object({
    id: uuid,
    date: z.string(),
    mealType: z.enum(MEAL_ORDER),
    url: z.string().nullable().describe("WebP 主图的 HTTPS GET 签名链接，最长 900 秒有效，禁止缓存，生成失败时为 null"),
    thumbUrl: z.string().nullable().describe("WebP 缩略图的 HTTPS GET 签名链接，最长 900 秒有效，禁止缓存，生成失败时为 null"),
    width: z.number().int(),
    height: z.number().int(),
    position: z.number().int().describe("餐内排序值从 0 递增；删除后不重排"),
    isCover: z.boolean().optional().describe("是否为用户手动指定的饭搭子封面"),
  }),
);

const DaySummary = registry.register(
  "DaySummary",
  z.object({
    date: z.string(),
    byMeal: z.array(
      z.object({
        mealType: z.enum(MEAL_ORDER),
        label: z.string(),
        entries: z.array(MealEntry),
        photos: z.array(MealPhoto),
        version: mealClearSchema.shape.version.describe("清空本餐时原样提交"),
      }),
    ),
    totals: Macro,
    goals: Goals,
    goalSource: z.literal("base").describe("固定为 base：目标只取每日目标"),
  }),
);

const Measurement = registry.register(
  "Measurement",
  z.object({
    id: uuid,
    kind: z.enum(["weight", "bodyFat", "bloodPressure"]),
    date: z.string(),
    time: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
    timeZone: z.string(),
    value: z.string().nullable().describe('体重/体脂十进制字符串（保存补齐两位，如 "79.50"）；血压为 null'),
    systolic: z.number().int().nullable(),
    diastolic: z.number().int().nullable(),
    period: z.enum(["morning", "evening"]).nullable().describe("血压时段；迁移前旧数据可能为 null"),
    note: z.string().nullable(),
    version: z.number().int().describe("每次修改或删除递增"),
    createdAt: dateTime,
    updatedAt: dateTime,
  }),
);

const Profile = registry.register(
  "Profile",
  z.object({
    gender: z.enum(["male", "female", "other"]).nullable(),
    heightCm: z.number().nullable(),
    weightKg: z.number().nullable().describe("有测量时为最新测量体重"),
    targetWeightKg: z.number().nullable(),
    deletionRestoredAt: dateTime.nullable().describe("7 天注销冷静期内重新登录自动恢复账号的最近时间戳"),
  }),
);

const SupplementScheduleItem = registry.register(
  "SupplementScheduleItem",
  z.object({
    slot: z.enum(SUPPLEMENT_SLOTS),
    quantity: z.number(),
  }),
);

const Supplement = registry.register(
  "Supplement",
  z.object({
    id: uuid,
    name: z.string(),
    defaultQuantity: z.number(),
    unit: z.string(),
    spec: z.string().nullable().describe("可选单份规格短文本，不参与成分叠加计算"),
    mode: z.enum(SUPPLEMENT_MODES),
    status: z.enum(SUPPLEMENT_STATUSES),
    schedule: z.array(SupplementScheduleItem),
    weekdays: z.array(z.number().int().min(0).max(6)).nullable().describe("null 表示每天；0=周一 … 6=周日"),
    note: z.string().nullable(),
    startDate: z.string(),
    sortOrder: z.number().int(),
    createdAt: dateTime,
    updatedAt: dateTime,
  }),
);

const SupplementIntake = registry.register(
  "SupplementIntake",
  z.object({
    id: uuid,
    supplementId: uuid.nullable().describe("临时记录或原补剂删除后为 null，快照仍保留"),
    date: z.string(),
    slot: z.enum(SUPPLEMENT_SLOTS),
    takenTime: z.string().regex(/^\d{2}:\d{2}$/).nullable(),
    timeZone: z.string(),
    name: z.string(),
    quantity: z.number(),
    unit: z.string(),
    spec: z.string().nullable(),
    note: z.string().nullable(),
    isAdhoc: z.boolean(),
    version: z.number().int().describe("每次修改或删除递增"),
    createdAt: dateTime,
    updatedAt: dateTime,
  }),
);

const SupplementRecentDay = registry.register(
  "SupplementRecentDay",
  z.object({
    date: z.string(),
    planned: z.number().int(),
    completed: z.number().int(),
    taken: z.number().int(),
  }),
);

/* ───────────────────────────── 认证 ───────────────────────────── */

const JSON_CONTENT = { "application/json": {} } as const;

registry.registerPath({
  method: "post",
  path: "/api/auth/sign-up/email",
  operationId: "signUpEmail",
  tags: ["认证"],
  summary: "邮箱注册",
  description:
    "保留的邮箱注册 API；网页注册入口已统一到手机号。密码 8–128 字符。",
  security: [],
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({ name: z.string(), email: z.string().email(), password: z.string().min(8).max(128) }),
        },
      },
    },
  },
  responses: {
    "200": { description: "注册成功，设置会话 cookie", content: JSON_CONTENT },
    "400": { description: "参数校验失败（如密码长度）", content: { "application/json": { schema: AuthError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/auth/sign-in/email",
  operationId: "signInEmail",
  tags: ["认证"],
  summary: "邮箱密码登录",
  description: "App 客户端从响应中取 token 字段，供 Authorization: Bearer 调用。",
  security: [],
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({ email: z.string().email(), password: z.string() }),
        },
      },
    },
  },
  responses: {
    "200": {
      description: "登录成功，设置会话 cookie；响应含 token",
      content: {
        "application/json": {
          schema: z.looseObject({ token: z.string().optional(), user: AuthUser.optional() }),
        },
      },
    },
    "401": { description: "邮箱或密码错误", content: { "application/json": { schema: AuthError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/auth/phone-number/send-otp",
  operationId: "sendLoginOtp",
  tags: ["认证"],
  summary: "发送手机号登录验证码",
  description:
    "支持大陆 11 位或 +86 格式，内部统一为 +86；成功不返回验证码。同号间隔默认 60 秒，另有同号每 24 小时 10 次、同来源每分钟 5 次限制（429 带 Retry-After）。",
  security: [],
  request: {
    body: {
      required: true,
      content: {
        "application/json": { schema: z.strictObject({ phoneNumber: z.string().max(32).openapi({ example: "13800138000" }) }) },
      },
    },
  },
  responses: {
    "200": {
      description: "已发送",
      content: { "application/json": { schema: z.object({ message: z.string().openapi({ example: "code sent" }) }) } },
    },
    "429": { description: "触发频控", content: { "application/json": { schema: AuthError } } },
    "503": {
      description: "短信未开放（SMS_UNAVAILABLE）或发送失败（SMS_SEND_FAILED）",
      content: { "application/json": { schema: AuthError } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/auth/phone-number/verify",
  operationId: "verifyLoginOtp",
  tags: ["认证"],
  summary: "校验验证码并登录（首次自动注册）",
  description:
    "验证码默认 6 位（SMS_CODE_LENGTH 可配 4–6），有效期默认 5 分钟，最多 3 次错误尝试、成功一次性消费，重发作废旧码。",
  security: [],
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.strictObject({ phoneNumber: z.string().max(32), code: z.string().describe("数字字符串") }),
        },
      },
    },
  },
  responses: {
    "200": {
      description: "返回 {status, token, user} 并设置会话 cookie",
      content: {
        "application/json": {
          schema: z.looseObject({
            status: z.boolean().optional(),
            token: z.string().optional().describe("Bearer 会话令牌（App 用）"),
            user: AuthUser.optional(),
          }),
        },
      },
    },
    "400": {
      description: "INVALID_PHONE_INPUT / INVALID_OTP / OTP_EXPIRED 等",
      content: { "application/json": { schema: AuthError } },
    },
    "403": {
      description: "尝试次数耗尽 TOO_MANY_ATTEMPTS",
      content: { "application/json": { schema: AuthError } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/auth/apple/native",
  operationId: "signInAppleNative",
  tags: ["认证"],
  summary: "iOS 通过 Apple 登录（首次独立建号）",
  description:
    "每次授权生成高熵可见 ASCII rawNonce，将 SHA-256 小写十六进制摘要传给 Apple。身份令牌仅消费一次。生产环境必须换码并提交 authorizationCode，仅开发和测试环境可在未配置换码时只验签登录。按 sub 独立建号，不按邮箱合并，姓名只用于初始昵称。每 60 秒限 20 次。",
  security: [],
  request: {
    body: { required: true, content: { "application/json": { schema: appleNativeInput } } },
  },
  responses: {
    "200": {
      description: "登录成功并设置会话 cookie",
      headers: { "set-auth-token": { description: "签名 Bearer 令牌", schema: { type: "string" } } },
      content: {
        "application/json": { schema: z.object({ status: z.literal(true), token: z.string(), user: AuthUser }) },
      },
    },
    "400": { description: "INVALID_APPLE_INPUT", content: { "application/json": { schema: AuthError } } },
    "401": {
      description: "INVALID_APPLE_NONCE / INVALID_APPLE_ID_TOKEN / APPLE_TOKEN_REPLAYED / INVALID_APPLE_AUTH_CODE / UNAUTHORIZED",
      content: { "application/json": { schema: AuthError } },
    },
    "403": { description: "来源校验失败", content: { "application/json": { schema: AuthError } } },
    "429": { description: "触发频控" },
    "503": { description: "APPLE_SIGNIN_UNAVAILABLE，换码配置缺失、invalid_client、invalid_request 或服务异常", content: { "application/json": { schema: AuthError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/auth/sign-out",
  operationId: "signOut",
  tags: ["认证"],
  summary: "退出登录",
  description: "作废当前会话。",
  responses: {
    "200": { description: "已退出", content: JSON_CONTENT },
    "400": { description: "会话无效", content: { "application/json": { schema: AuthError } } },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/auth/get-session",
  operationId: "getCurrentSession",
  tags: ["认证"],
  summary: "查询当前会话与用户",
  security: [],
  responses: {
    "200": {
      description: "会话信息；未登录返回 null",
      content: {
        "application/json": { schema: z.looseObject({ user: AuthUser.optional() }).nullable() },
      },
    },
    "400": { description: "会话 cookie 损坏等客户端异常", content: { "application/json": { schema: AuthError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/auth/request-password-reset",
  operationId: "requestPasswordReset",
  tags: ["认证"],
  summary: "申请密码重置（仅开发环境）",
  description:
    "仅在 NODE_ENV=development 且应用地址为回环地址时开放，重置链接输出到服务端终端；其他环境返回 400 RESET_PASSWORD_DISABLED。",
  security: [],
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({ email: z.string().email(), redirectTo: z.string().optional() }),
        },
      },
    },
  },
  responses: {
    "200": { description: "已受理（是否签发链接取决于环境）", content: { "application/json": { schema: z.object({ status: z.boolean(), message: z.string() }) } } },
    "400": {
      description: "环境未开放（RESET_PASSWORD_DISABLED）或参数非法",
      content: { "application/json": { schema: AuthError } },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/auth/reset-password",
  operationId: "resetPassword",
  tags: ["认证"],
  summary: "使用一次性令牌设置新密码",
  description: "令牌 15 分钟有效；成功后其他重置令牌与全部旧会话作废。",
  security: [],
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: z.object({ token: z.string(), newPassword: z.string().min(8).max(128) }),
        },
      },
    },
  },
  responses: {
    "200": { description: "密码已重置", content: { "application/json": { schema: z.object({ status: z.boolean() }) } } },
    "400": { description: "令牌无效或过期", content: { "application/json": { schema: AuthError } } },
  },
});

/* ───────────────────────────── 食物库 ───────────────────────────── */

registry.registerPath({
  method: "get",
  path: "/api/v1/foods",
  operationId: "listFoods",
  tags: ["食物库"],
  summary: "搜索自己的食物库",
  description: "按名称不区分大小写 LIKE 包含匹配；收藏优先，再按名称升序。",
  request: {
    query: z.object({
      q: z.string().optional().describe("省略或空白返回全部；% 与 _ 保留 LIKE 通配符含义"),
      favorite: z.string().optional().describe('只有字符串 "true" 启用收藏筛选，其他值不筛选'),
    }),
  },
  responses: {
    "200": {
      description: "食物列表",
      content: { "application/json": { schema: z.object({ foods: z.array(Food) }) } },
    },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/foods",
  operationId: "createFood",
  tags: ["食物库"],
  summary: "新增食物",
  description: "营养值按每 100g 填写。",
  request: { body: { required: true, content: { "application/json": { schema: foodInputSchema } } } },
  responses: {
    "201": {
      description: "创建成功",
      content: { "application/json": { schema: z.object({ food: Food }) } },
    },
    "400": { description: TRAILING_NOTE, content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/foods/recents",
  operationId: "listRecentFoods",
  tags: ["食物库"],
  summary: "最近吃过的食物",
  description: "按每种食物最近一次录入时间倒序，最多 12 种；只返回本人食物库中仍存在的食物。",
  responses: {
    "200": {
      description: "食物列表",
      content: { "application/json": { schema: z.object({ foods: z.array(Food) }) } },
    },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/foods/reference",
  operationId: "listReferenceFoods",
  tags: ["食物库"],
  summary: "搜索官方参考食物库",
  description:
    "《中国食物成分表（标准版第6版）》1677 种食物，全体用户共享只读。q 为空返回空数组；按名称排序，最多 20 条。营养为每 100g 可食部，个别字段可能为 null。",
  request: { query: z.object({ q: z.string().optional() }) },
  responses: {
    "200": {
      description: "参考食物列表",
      content: { "application/json": { schema: z.object({ foods: z.array(ReferenceFood) }) } },
    },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/foods/{id}",
  operationId: "updateFood",
  tags: ["食物库"],
  summary: "部分更新食物",
  description: "未提交的字段保持原值；isFavorite 用于收藏开关。",
  request: {
    params: z.object({ id: uuid }),
    body: { required: true, content: { "application/json": { schema: foodPatchSchema } } },
  },
  responses: {
    "200": { description: "更新成功", content: { "application/json": { schema: z.object({ food: Food }) } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": {
      description: "食物不存在或不属于当前用户",
      content: { "application/json": { schema: ApiError } },
    },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/foods/{id}",
  operationId: "deleteFood",
  tags: ["食物库"],
  summary: "删除食物",
  description: "历史饮食记录保留写入时的营养快照，不受影响。",
  request: { params: z.object({ id: uuid }) },
  responses: {
    "200": { description: "删除成功", content: { "application/json": { schema: OkResult } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "不存在或不属于当前用户", content: { "application/json": { schema: ApiError } } },
  },
});

/* ───────────────────────────── 饮食记录 ───────────────────────────── */

registry.registerPath({
  method: "get",
  path: "/api/v1/meals",
  operationId: "listMealsByDate",
  tags: ["饮食记录"],
  summary: "某天的全部饮食记录",
  description:
    "按创建顺序排列；顶层 photos 为当天全部照片（按餐次与餐内 position 排序，始终是数组）。",
  request: { query: z.object({ date: mealSlotSchema.shape.date.describe(BUSINESS_DATE) }) },
  responses: {
    "200": {
      description: "记录与照片",
      content: {
        "application/json": {
          schema: z.object({ entries: z.array(MealEntry), photos: z.array(MealPhoto) }),
        },
      },
    },
    "400": { description: "日期缺失或非法", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/meals",
  operationId: "createMealEntry",
  tags: ["饮食记录"],
  summary: "记一笔饮食",
  description:
    "支持两种方式：1) 传入本人食物库中的 foodId + grams；2) 一次性快照记餐（省略 foodId 或传 null，传入 name、grams 及每 100g 营养基准 calories/protein/carbs/fat，不写入个人食物库）。两种方式均按克数折算并保存营养快照与每 100g 基准，后续改克数不受食物库变更影响。",
  request: { body: { required: true, content: { "application/json": { schema: mealCreateSchema } } } },
  responses: {
    "201": {
      description: "创建成功（不含 photos）",
      content: { "application/json": { schema: z.object({ entry: MealEntry }) } },
    },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": {
      description: "食物不存在或非本人",
      content: { "application/json": { schema: ApiError } },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/meals/recent",
  operationId: "listRecentMeals",
  tags: ["饮食记录"],
  summary: "查询近 N 天可复用的历史餐次",
  description:
    `返回基准日期往前近 N 天（含当天，默认 ${RECENT_MEALS_DEFAULT_DAYS} 天，最多 ${RECENT_MEALS_MAX_DAYS} 天）按日期与餐次分组的非空历史记录，按日期倒序、同日早/午/晚/加餐顺序排列。传入 mealType 时仅返回该餐次并自动排除基准日期当天同餐次。`,
  request: {
    query: z.object({
      date: z.string().optional().describe("基准日期 YYYY-MM-DD，省略默认应用时区今天"),
      days: z.coerce
        .number()
        .int()
        .min(1)
        .max(RECENT_MEALS_MAX_DAYS)
        .optional()
        .default(RECENT_MEALS_DEFAULT_DAYS),
      mealType: z.enum(MEAL_ORDER).optional().describe("可选；按餐次筛选并排除 (date, mealType) 自身"),
    }),
  },
  responses: {
    "200": {
      description: "历史餐次摘要列表",
      content: {
        "application/json": {
          schema: z.object({
            date: z.string(),
            days: z.number().int(),
            meals: z.array(RecentMealGroup),
          }),
        },
      },
    },
    "400": { description: "date、days 或 mealType 参数非法", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/meals/copy",
  operationId: "copyMealEntries",
  tags: ["饮食记录"],
  summary: "一键复用历史某一餐到目标日期与餐次",
  description:
    "在单事务内复制源餐次的全部食物条目，沿用源记录当时的名称与营养基准（支持已删食物、旧记录与 AI 一次性快照），不复制餐次照片。以 requestId 在当前用户内幂等：首次 201，相同载荷重放 200，同编号换餐次或已全删返回 409；禁止复制同一天同一餐次到自身，目标日期拒绝未来日期。",
  request: { body: { required: true, content: { "application/json": { schema: mealCopySchema } } } },
  responses: {
    "201": {
      description: "首次复制成功",
      content: { "application/json": { schema: z.object({ entries: z.array(MealEntry) }) } },
    },
    "200": {
      description: "幂等重放，返回原复制生成的记录",
      content: { "application/json": { schema: z.object({ entries: z.array(MealEntry) }) } },
    },
    "400": { description: "参数校验失败、未来日期或复制到自身", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录或 Origin 校验失败", content: { "application/json": { schema: ApiError } } },
    "404": { description: "源历史餐次没有食物记录", content: { "application/json": { schema: ApiError } } },
    "409": { description: "requestId 冲突或对应复制记录已全部删除", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/meals",
  operationId: "clearMeal",
  tags: ["饮食记录"],
  summary: "清空指定日期的一餐",
  description: "version 取自当日 summary.byMeal 的对应餐次。同一事务内删除食物记录并标记餐照，提交后清理照片文件。",
  request: { body: { required: true, content: { "application/json": { schema: mealClearSchema } } } },
  responses: {
    "200": { description: "本次删除的可见记录数", content: { "application/json": {
      schema: z.object({ cleared: z.object({ mealEntries: z.number().int(), mealPhotos: z.number().int() }) }),
    } } },
    "400": { description: "日期、餐次或版本无效", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录或 Origin 校验失败", content: { "application/json": { schema: ApiError } } },
    "409": { description: "餐次版本已变化，需重新确认", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/meals/{id}",
  operationId: "updateMealEntry",
  tags: ["饮食记录"],
  summary: "按字段编辑或移动单条饮食记录",
  description: "编辑时用打开记录时的 editVersion 作为 expectedVersion，changes 只传改过的字段，营养按每 100g 传值，0 表示清零。仅改名保留原营养和基准，改份量按基准折算，食物库及餐照不变。版本过期返回 409。仍兼容单独提交 grams。移餐单独提交 expectedMealType 和 mealType，已在目标餐次时返回原记录，已在第三餐次时返回 409。",
  request: {
    params: z.object({ id: uuid }),
    body: { required: true, content: { "application/json": { schema: mealPatchSchema } } },
  },
  responses: {
    "200": { description: "更新成功", content: { "application/json": { schema: z.object({ entry: MealEntry }) } } },
    "400": { description: "参数非法、空修改、混用操作或修改未来日期的记录", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "不存在", content: { "application/json": { schema: ApiError } } },
    "409": { description: "原记录版本或所属餐次发生变化，请刷新后核对", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/meals/{id}",
  operationId: "deleteMealEntry",
  tags: ["饮食记录"],
  summary: "删除一条饮食记录",
  description: "该餐的照片不受影响；重复删除返回 404。",
  request: { params: z.object({ id: uuid }) },
  responses: {
    "200": { description: "删除成功", content: { "application/json": { schema: OkResult } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "不存在（含重复删除）", content: { "application/json": { schema: ApiError } } },
  },
});

/* ───────────────────────────── 饮食照片 ───────────────────────────── */

registry.registerPath({
  method: "post",
  path: "/api/v1/meal-photos",
  operationId: "uploadMealPhoto",
  tags: ["饮食照片"],
  summary: "上传单张餐次照片",
  description:
    "服务端按 EXIF 方向旋转、去 EXIF/GPS、转 WebP（主图长边 ≤1600px，缩略图 ≤480px）。支持 JPEG/PNG/WebP/AVIF（HEVC 编码 HEIC 需先转换），≤8 MiB、≤4000 万像素，每餐最多 6 张有效照片。" +
    "首次成功 201。同一用户、requestId、日期、餐次、mealTime 和文件字节重放返回 200。合法评分差异不影响重放，保留首次评分。照片已删除或编号用于其他内容返回 409。",
  request: {
    body: {
      required: true,
      content: {
        "multipart/form-data": {
          schema: z.object({
            date: mealSlotSchema.shape.date.describe("不能晚于应用时区的今天"),
            mealType: mealSlotSchema.shape.mealType,
            mealTime: mealWriteSlotSchema.shape.mealTime,
            requestId: uuid.optional().describe("新客户端必传；幂等重试复用"),
            aestheticScore: photoScoreText.optional().describe("本机评分，十进制字符串，范围 [-1, 1]，保留三位小数"),
            isUtility: photoFlagText.optional().describe("是否为截图、小票或文档"),
            isLowQuality: photoFlagText.optional().describe("是否为低质量照片"),
            file: z.string().openapi({ format: "binary", description: "单张非空图片，1 B–8 MiB" }),
          }).openapi({ not: { required: ["type"] } }),
          encoding: { file: { contentType: "image/jpeg, image/png, image/webp, image/avif" } },
        },
      },
    },
  },
  responses: {
    "201": {
      description: "首次上传成功",
      content: { "application/json": { schema: z.object({ photo: MealPhoto }) } },
    },
    "200": {
      description: "幂等重放，返回已保存的照片",
      content: { "application/json": { schema: z.object({ photo: MealPhoto }) } },
    },
    "400": { description: "表单包含 type 字段、日期/餐次/UUID/文件/评分非法，或该餐已满六张", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录或 Origin 校验失败", content: { "application/json": { schema: ApiError } } },
    "404": { description: "上传提交前用户已被删除", content: { "application/json": { schema: ApiError } } },
    "409": { description: "编号用于其他日期/餐次/文件，或对应照片已删除", content: { "application/json": { schema: ApiError } } },
    "413": { description: "文件超过 8 MiB", content: { "application/json": { schema: ApiError } } },
    "502": {
      description: "COS / 数据库结果无法确认；不能据此认定未保存，应先 GET 核对",
      content: { "application/json": { schema: ApiError } },
    },
    "503": { description: "COS 配置不完整", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/meal-photos",
  operationId: "checkMealPhotoByRequestId",
  tags: ["饮食照片"],
  summary: "按请求编号核对上传结果",
  description:
    "只按当前用户和 requestId 核对。已保存且未删除返回 { photo }；尚未查到返回 { photo: null }——null 不代表旧请求已取消，查询错误/超时不能当成 null。",
  request: { query: z.object({ requestId: uuid }) },
  responses: {
    "200": {
      description: "核对结果",
      content: { "application/json": { schema: z.object({ photo: z.union([MealPhoto, z.null()]) }) } },
    },
    "400": { description: "编号缺失或非法", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "409": { description: "对应照片已删除", content: { "application/json": { schema: ApiError } } },
    "502": { description: "数据库暂时无法核对", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/meal-photos/{photoId}/cover",
  operationId: "setMealPhotoCover",
  tags: ["饮食照片"],
  summary: "将本人餐照设为该时段的饭搭子封面",
  description: "加餐按凌晨、日间和夜间分别设置。切换封面不改变整餐版本。仅修改今日照片时通知搭子刷新小组件。",
  request: { params: z.object({ photoId: uuid }) },
  responses: {
    "200": { description: "设置成功，photo.isCover 为 true", content: { "application/json": { schema: z.object({ photo: MealPhoto }) } } },
    "400": { description: "非法 UUID", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录或 Origin 校验失败", content: { "application/json": { schema: ApiError } } },
    "404": { description: "照片不存在、非本人或历史身材照", content: { "application/json": { schema: ApiError } } },
    "409": { description: "照片已删除", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/meal-photos/{photoId}",
  operationId: "deleteMealPhoto",
  tags: ["饮食照片"],
  summary: "删除本人照片",
  description:
    "事务内设置删除标记，提交后尽力清理 COS 对象；释放配额但保留原编号与排序位置（旧编号再访问返回 409）。重复删除返回 404。",
  request: { params: z.object({ photoId: uuid }) },
  responses: {
    "200": { description: "删除成功", content: { "application/json": { schema: OkResult } } },
    "400": { description: "非法 UUID", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录或 Origin 校验失败", content: { "application/json": { schema: ApiError } } },
    "404": { description: "不存在、非本人或已删除", content: { "application/json": { schema: ApiError } } },
  },
});

/* ───────────────────────────── 汇总与趋势 ───────────────────────────── */

registry.registerPath({
  method: "get",
  path: "/api/v1/summary",
  operationId: "getDaySummaryApi",
  tags: ["汇总与趋势"],
  summary: "某天汇总（首页 / 日记共用）",
  description:
    "按餐次分组的记录 + 全天合计 + 每日目标（goalSource 固定为 base）。",
  request: { query: z.object({ date: mealSlotSchema.shape.date.describe(BUSINESS_DATE) }) },
  responses: {
    "200": { description: "当日汇总", content: { "application/json": { schema: DaySummary } } },
    "400": { description: "日期缺失或非法", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/trends",
  operationId: "getNutritionTrends",
  tags: ["汇总与趋势"],
  summary: "最近 N 天营养趋势",
  description: "days 为 7–180 整数，非法时回落 30。无记录的日期补 0（仅表示当天没有已记录摄入）。",
  request: {
    query: z.object({ days: z.coerce.number().int().min(7).max(180).optional().default(30) }),
  },
  responses: {
    "200": {
      description: "趋势数据",
      content: {
        "application/json": {
          schema: z.object({
            days: z.number().int(),
            trends: z.array(
              z.object({
                date: z.string(),
                calories: z.number(),
                protein: z.number(),
                carbs: z.number(),
                fat: z.number(),
                hasMealEntries: z.boolean().describe("当天是否至少有一条饮食记录，包含零热量食物"),
                goalCalories: z.number().describe("每日热量目标"),
              }),
            ),
          }),
        },
      },
    },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

const energyPath = "/api/v1/energy";
const energy = energySchemas(todayStr());
const nullableInt = z.number().int().nullable();
const consentResult = z.object({ syncId: uuid.nullable(), revision: z.int().nonnegative() });
const energyResult = z.object({
  from: z.string(), to: z.string(),
  days: z.array(z.object({
    date: z.string(), intakeKcal: nullableInt, activeKcal: nullableInt, basalKcal: nullableInt,
    basalSource: z.enum(["healthkit", "estimated"]).nullable(), totalBurnedKcal: nullableInt,
    balanceKcal: nullableInt, steps: nullableInt, syncedAt: dateTime.nullable(),
    lastCompleteAt: dateTime.nullable(), pending: z.boolean(), included: z.boolean(),
  })),
  summary: z.object({
    validDays: z.int(), estimatedDays: z.int(), intakeKcal: nullableInt,
    totalBurnedKcal: nullableInt, balanceKcal: nullableInt, averageBalanceKcal: nullableInt,
  }),
});
const energyJson = (schema: z.ZodType) => ({ "application/json": { schema } });
const energyErrors = {
  "400": { description: "格式或日期无效", content: energyJson(ApiError) },
  "401": { description: "未登录", content: energyJson(ApiError) },
};
registry.registerPath({
  method: "get", path: energyPath, tags: ["汇总与趋势"], operationId: "getEnergy",
  summary: "不传参数查询授权，或同时传入起止日期查询本人逐日收支和区间统计（最多 366 天）",
  request: { query: z.object({ from: z.string().optional(), to: z.string().optional() }) },
  responses: { "200": { description: "授权或区间统计", content: energyJson(z.union([consentResult, energyResult])) }, ...energyErrors },
});
registry.registerPath({
  method: "post", path: energyPath, tags: ["汇总与趋势"], operationId: "changeEnergyConsent",
  summary: "单独同意并切换授权设备，或关闭全部设备的能量云同步",
  request: { body: { required: true, content: energyJson(energyConsentSchema) } },
  responses: {
    "200": { description: "当前授权编号与版本", content: energyJson(consentResult) },
    "409": { description: "确认时的授权版本已过期，须重新确认", content: energyJson(ApiError) }, ...energyErrors,
  },
});
registry.registerPath({
  method: "put", path: energyPath, tags: ["汇总与趋势"], operationId: "syncEnergy",
  summary: "按业务日更新不超过 90 条能量和步数汇总",
  request: { body: { required: true, content: energyJson(energy.batch) } },
  responses: {
    "200": { description: "同步结果", content: energyJson(z.object({ saved: z.int(), syncedAt: dateTime })) },
    "409": { description: "授权失效", content: energyJson(ApiError) },
    "503": { description: "暂时无法保存", content: energyJson(ApiError) }, ...energyErrors,
  },
});
registry.registerPath({
  method: "delete", path: energyPath, tags: ["数据管理"], operationId: "clearEnergy",
  summary: "关闭云同步并删除本人所有能量与步数汇总，保留饮食与身体指标",
  responses: { "200": { description: "已删除", content: energyJson(consentResult) }, "401": energyErrors["401"] },
});

/* ───────────────────────────── 每日目标 ───────────────────────────── */

registry.registerPath({
  method: "get",
  path: "/api/v1/goals",
  operationId: "getDailyGoals",
  tags: ["每日目标"],
  summary: "查询每日目标",
  description: "从未设置过时返回默认值（2000/120/220/60）且不落库。",
  responses: {
    "200": {
      description: "每日目标",
      content: { "application/json": { schema: z.object({ goals: Goals }) } },
    },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "put",
  path: "/api/v1/goals",
  operationId: "saveDailyGoals",
  tags: ["每日目标"],
  summary: "整体保存每日目标",
  description: "upsert 语义。",
  request: { body: { required: true, content: { "application/json": { schema: goalsSchema } } } },
  responses: {
    "200": {
      description: "保存成功",
      content: { "application/json": { schema: z.object({ goals: Goals }) } },
    },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

/* ───────────────────────────── 身体指标 ───────────────────────────── */

const measurementDocs = measurementSchemas(todayStr());
/** measurementSchemas 只提供 create/update；软删除只带 version，这里按契约补一个。 */
const measurementDeleteSchema = z.object({ version: z.number().int().min(1) });

registry.registerPath({
  method: "get",
  path: "/api/v1/measurements",
  operationId: "getMeasurementPanel",
  tags: ["身体指标"],
  summary: "读取指标面板数据",
  description:
    "entries 按 range 筛选，日期/时间/创建时间/id 倒序；latest/previous 始终从全部未删除记录解析（血压的上一次按同时段比较），不受 range 限制。targetWeightKg 来自个人资料；legacyWeightKg 为旧资料体重，仅作参考。",
  request: {
    query: z.object({
      range: z.enum(["7", "30", "90", "all"]).optional().default("30"),
    }),
  },
  responses: {
    "200": {
      description: "面板数据",
      content: {
        "application/json": {
          schema: z.object({
            range: z.string(),
            entries: z.array(Measurement),
            latest: z.object({
              weight: Measurement.nullable(),
              bodyFat: Measurement.nullable(),
              bloodPressure: Measurement.nullable(),
            }),
            previous: z.object({
              weight: Measurement.nullable(),
              bodyFat: Measurement.nullable(),
              bloodPressure: Measurement.nullable(),
            }),
            targetWeightKg: z.number().nullable(),
            legacyWeightKg: z.number().nullable(),
            today: z.string(),
            timeZone: z.string(),
          }),
        },
      },
    },
    "400": { description: "range 非法", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/measurements",
  operationId: "createMeasurement",
  tags: ["身体指标"],
  summary: "新增一条测量",
  description:
    "requestId 为本次操作的 UUID，当前用户内唯一（幂等编号在 JSON 请求体中）。重试复用同一编号：内容一致返回同一记录（200），首次创建 201；同编号换内容或对应记录仍有软删除标记返回 409。" +
    "measurement 按 kind 互斥校验并拒绝多余字段（.strict()）：weight（>0 且 ≤500）、bodyFat（≤100）用 value 十进制字符串（≤2 位小数）；bloodPressure 不接受 value，systolic/diastolic 为 1–400 整数且收缩压须大于舒张压，period 必填。date 不能是未来日期。",
  request: { body: { required: true, content: { "application/json": { schema: measurementDocs.create } } } },
  responses: {
    "201": {
      description: "创建成功",
      content: { "application/json": { schema: z.object({ entry: Measurement }) } },
    },
    "200": {
      description: "幂等重放，返回同一记录",
      content: { "application/json": { schema: z.object({ entry: Measurement }) } },
    },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "409": { description: "幂等编号冲突", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/measurements/{id}",
  operationId: "getMeasurement",
  tags: ["身体指标"],
  summary: "单条详情",
  request: { params: z.object({ id: uuid.describe("非 UUID 返回 400") }) },
  responses: {
    "200": { description: "测量记录", content: { "application/json": { schema: z.object({ entry: Measurement }) } } },
    "400": { description: "非法 UUID", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "不存在、已删除或非本人", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/measurements/{id}",
  operationId: "updateMeasurement",
  tags: ["身体指标"],
  summary: "修改一条测量（乐观并发）",
  description:
    "version 必填 ≥1 整数；成功后 version 递增为提交值 +1。提交旧 version 得 409；丢失响应后同内容重试（version 差 1 且内容一致）直接返回最新结果。不能更换 kind；不存在返回 404。",
  request: {
    params: z.object({ id: uuid }),
    body: { required: true, content: { "application/json": { schema: measurementDocs.update } } },
  },
  responses: {
    "200": { description: "修改成功", content: { "application/json": { schema: z.object({ entry: Measurement }) } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "不存在", content: { "application/json": { schema: ApiError } } },
    "409": { description: "版本冲突", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/measurements/{id}",
  operationId: "deleteMeasurement",
  tags: ["身体指标"],
  summary: "软删除一条测量",
  description:
    "从读取、趋势和最新值中隐藏，保留删除标记避免旧请求重放。相同 version 重试幂等返回 200；已删除记录搭配不匹配 version 返回 404；未删除记录 version 不匹配返回 409。",
  request: {
    params: z.object({ id: uuid }),
    body: { required: true, content: { "application/json": { schema: measurementDeleteSchema } } },
  },
  responses: {
    "200": { description: "删除成功", content: { "application/json": { schema: OkResult } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "不存在", content: { "application/json": { schema: ApiError } } },
    "409": { description: "版本冲突", content: { "application/json": { schema: ApiError } } },
  },
});

/* ───────────────────────────── 个人资料 ───────────────────────────── */

registry.registerPath({
  method: "get",
  path: "/api/v1/profile",
  operationId: "getProfile",
  tags: ["个人资料"],
  summary: "查询个人资料",
  description:
    "null 表示未填写。已有测量记录时 weightKg 为最新测量体重，无测量时为旧资料值；deletionRestoredAt 表示最近一次在 7 天注销冷静期内重新登录自动恢复账号的时间戳（未发生恢复为 null）。",
  responses: {
    "200": {
      description: "个人资料",
      content: {
        "application/json": {
          schema: z.object({ profile: Profile, deletionRestoredAt: dateTime.nullable() }),
        },
      },
    },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "put",
  path: "/api/v1/profile",
  operationId: "saveProfile",
  tags: ["个人资料"],
  summary: "保存个人资料",
  description:
    "不是 PATCH 语义：gender/heightCm/targetWeightKg 必须同时提交（未填写的传 null，传 null 会清空旧值）。只有 weightKg 可省略（保留旧值）；无需且不应提交 deletionRestoredAt。已有测量体重时，提交不同的 weightKg 返回 409（体重应通过身体指标接口修改）。",
  request: { body: { required: true, content: { "application/json": { schema: profileSchema } } } },
  responses: {
    "200": {
      description: "保存成功（读取语义同 GET）",
      content: {
        "application/json": {
          schema: z.object({ profile: Profile, deletionRestoredAt: dateTime.nullable() }),
        },
      },
    },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "409": {
      description: "提交的 weightKg 与最新测量体重不一致",
      content: { "application/json": { schema: ApiError } },
    },
  },
});

/* ───────────────────────────── 补剂记录 ───────────────────────────── */

const supplementIntakeDocs = supplementIntakeSchemas(todayStr());

registry.registerPath({
  method: "get",
  path: "/api/v1/supplements",
  operationId: "getSupplementDashboard",
  tags: ["补剂记录"],
  summary: "查询补剂库与某日补剂面板",
  description:
    "返回用户全部补剂配置（在服与暂停）、指定日期服用记录、近 30 天有效服用记录（供 14/30 天规律点阵使用）与近 15 天周历进度摘要。",
  request: {
    query: z.object({
      date: z.string().optional().describe(`${BUSINESS_DATE}；省略时默认今天`),
    }),
  },
  responses: {
    "200": {
      description: "补剂面板数据",
      content: {
        "application/json": {
          schema: z.object({
            date: z.string(),
            today: z.string(),
            timeZone: z.string(),
            supplements: z.array(Supplement),
            intakes: z.array(SupplementIntake),
            windowIntakes: z.array(SupplementIntake),
            recentDays: z.array(SupplementRecentDay),
          }),
        },
      },
    },
    "400": { description: "date 非法", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/supplements",
  operationId: "createSupplement",
  tags: ["补剂记录"],
  summary: "新增补剂到个人补剂库",
  description:
    "常规计划至少有一个时段，按需补剂不配置时段和星期。可传 requestId 安全重试创建；同账号同编号同内容返回现有补剂。",
  request: { body: { required: true, content: { "application/json": { schema: supplementCreateSchema } } } },
  responses: {
    "201": { description: "创建成功", content: { "application/json": { schema: z.object({ supplement: Supplement }) } } },
    "200": { description: "同内容重放", content: { "application/json": { schema: z.object({ supplement: Supplement }) } } },
    "409": { description: "同编号内容不同或原补剂已删除", content: { "application/json": { schema: ApiError } } },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/supplements/{id}",
  operationId: "updateSupplement",
  tags: ["补剂记录"],
  summary: "更新补剂配置或暂停/恢复",
  description: "仅影响之后的新记录，不回写历史已保存的服用快照。",
  request: {
    params: z.object({ id: uuid }),
    body: { required: true, content: { "application/json": { schema: supplementPatchSchema } } },
  },
  responses: {
    "200": { description: "更新成功", content: { "application/json": { schema: z.object({ supplement: Supplement }) } } },
    "400": { description: "编号或参数非法", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "不存在或不属于当前用户", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/supplements/{id}",
  operationId: "deleteSupplement",
  tags: ["补剂记录"],
  summary: "从补剂库删除补剂",
  description: "历史服用记录保留快照（supplementId 置为 null），仍可查看、编辑和删除。",
  request: { params: z.object({ id: uuid }) },
  responses: {
    "200": { description: "删除成功", content: { "application/json": { schema: OkResult } } },
    "400": { description: "非法 UUID", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "不存在或不属于当前用户", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/supplements/intakes",
  operationId: "createSupplementIntake",
  tags: ["补剂记录"],
  summary: "新增一条补剂服用记录",
  description:
    "支持两种方式：1) 传入本人补剂库 supplementId（快照写入名称、单位与规格）；2) 临时记录（supplementId 省略或为 null，直接传 name/quantity/unit）。携带 requestId 幂等：首次 201，同内容重放 200，编号冲突或已删除返回 409。拒绝未来日期。",
  request: { body: { required: true, content: { "application/json": { schema: supplementIntakeDocs.createItem } } } },
  responses: {
    "201": { description: "创建成功", content: { "application/json": { schema: z.object({ entry: SupplementIntake }) } } },
    "200": { description: "幂等重放", content: { "application/json": { schema: z.object({ entry: SupplementIntake }) } } },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "引用的补剂不存在或非本人", content: { "application/json": { schema: ApiError } } },
    "409": { description: "requestId 冲突或对应记录已删除", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/supplements/intakes/batch",
  operationId: "createSupplementIntakesBatch",
  tags: ["补剂记录"],
  summary: "批量新增补剂服用记录（本时段全服）",
  description: "单事务写入 1–30 条记录，每条自带 requestId 独立幂等。",
  request: { body: { required: true, content: { "application/json": { schema: supplementIntakeDocs.batchCreate } } } },
  responses: {
    "201": { description: "批量创建成功", content: { "application/json": { schema: z.object({ entries: z.array(SupplementIntake) }) } } },
    "200": { description: "全部为幂等重放", content: { "application/json": { schema: z.object({ entries: z.array(SupplementIntake) }) } } },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "引用的补剂不存在或非本人", content: { "application/json": { schema: ApiError } } },
    "409": { description: "requestId 冲突或对应记录已删除", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/supplements/intakes/{id}",
  operationId: "updateSupplementIntake",
  tags: ["补剂记录"],
  summary: "修改单条补剂服用记录（乐观并发）",
  description: "可调整数量、时段、日期、服用时间与备注；version 冲突返回 409，丢失响应同内容重试直接返回最新结果。",
  request: {
    params: z.object({ id: uuid }),
    body: { required: true, content: { "application/json": { schema: supplementIntakeDocs.update } } },
  },
  responses: {
    "200": { description: "修改成功", content: { "application/json": { schema: z.object({ entry: SupplementIntake }) } } },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "不存在或非本人", content: { "application/json": { schema: ApiError } } },
    "409": { description: "版本冲突", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/supplements/intakes/{id}",
  operationId: "deleteSupplementIntake",
  tags: ["补剂记录"],
  summary: "软删除一条补剂服用记录",
  description: "保留删除标记防止旧 requestId 重放；相同 version 重试幂等返回 200，版本冲突返回 409。",
  request: {
    params: z.object({ id: uuid }),
    body: { required: true, content: { "application/json": { schema: supplementIntakeDocs.remove } } },
  },
  responses: {
    "200": { description: "删除成功", content: { "application/json": { schema: OkResult } } },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "不存在或非本人", content: { "application/json": { schema: ApiError } } },
    "409": { description: "版本冲突", content: { "application/json": { schema: ApiError } } },
  },
});

/* ───────────────────────────── 运动训练 ───────────────────────────── */

const WorkoutExercise = registry.register(
  "WorkoutExercise",
  z.object({
    id: uuid,
    name: z.string(),
    note: z.string().nullable(),
    mode: z.enum(WORKOUT_MODES),
    status: z.enum(WORKOUT_EXERCISE_STATUSES),
    sortOrder: z.number().int(),
    createdAt: dateTime,
    updatedAt: dateTime,
  }),
);

const WorkoutComparison = registry.register(
  "WorkoutComparison",
  z.object({
    isFirstRecord: z.boolean(),
    previousDate: z.string().nullable(),
    previousVolumeKg: z.number().nullable(),
    previousMaxWeightKg: z.number().nullable(),
    previousTotalReps: z.number().int().nullable(),
    previousSetCount: z.number().int().nullable(),
    volumeDeltaKg: z.number().nullable(),
    volumeDeltaPct: z.number().nullable(),
    maxWeightDeltaKg: z.number().nullable(),
    repsDelta: z.number().int().nullable(),
    setCountDelta: z.number().int().nullable(),
    isVolumePr: z.boolean(),
    isMaxWeightPr: z.boolean(),
    previousDurationMinutes: z.number().int().nullable(),
    durationDeltaMinutes: z.number().int().nullable(),
    isDurationPr: z.boolean(),
    previousCaloriesKcal: z.number().int().nullable(),
    caloriesDeltaKcal: z.number().int().nullable(),
  }),
);

const WorkoutLogEntry = registry.register(
  "WorkoutLogEntry",
  z.object({
    id: uuid,
    exerciseId: uuid.nullable(),
    exerciseName: z.string(),
    exerciseArchived: z.boolean(),
    date: z.string(),
    timeZone: z.string(),
    mode: z.enum(WORKOUT_MODES),
    sets: z.array(workoutSetSchema),
    setCount: z.number().int(),
    totalReps: z.number().int(),
    maxWeightKg: z.number(),
    totalVolumeKg: z.number(),
    durationMinutes: z.number().int().nullable(),
    intensity: z.enum(WORKOUT_INTENSITIES).nullable(),
    caloriesKcal: z.number().int().nullable(),
    note: z.string().nullable(),
    version: z.number().int(),
    createdAt: dateTime,
    updatedAt: dateTime,
    comparison: WorkoutComparison,
  }),
);

const WorkoutPreviousHint = registry.register(
  "WorkoutPreviousHint",
  z.object({
    logId: uuid,
    date: z.string(),
    mode: z.enum(WORKOUT_MODES),
    sets: z.array(workoutSetSchema),
    setCount: z.number().int(),
    totalReps: z.number().int(),
    maxWeightKg: z.number(),
    totalVolumeKg: z.number(),
    durationMinutes: z.number().int().nullable(),
    intensity: z.enum(WORKOUT_INTENSITIES).nullable(),
    caloriesKcal: z.number().int().nullable(),
  }),
);

const WorkoutWeekSummary = registry.register(
  "WorkoutWeekSummary",
  z.object({
    weekStart: z.string(),
    weekEnd: z.string(),
    trainingDays: z.number().int(),
    exerciseCheckins: z.number().int(),
    setsCheckins: z.number().int(),
    durationCheckins: z.number().int(),
    totalSets: z.number().int(),
    totalVolumeKg: z.number(),
    totalDurationMinutes: z.number().int(),
    totalCaloriesKcal: z.number().int().nullable(),
    prCount: z.number().int(),
  }),
);

const WorkoutWeekReview = registry.register(
  "WorkoutWeekReview",
  z.object({
    weekStart: z.string(),
    weekEnd: z.string(),
    previousWeekStart: z.string(),
    previousWeekEnd: z.string(),
    current: WorkoutWeekSummary,
    previous: WorkoutWeekSummary,
    entries: z.array(WorkoutLogEntry),
  }),
);

const WorkoutRecentDay = registry.register(
  "WorkoutRecentDay",
  z.object({
    date: z.string(),
    exerciseCount: z.number().int(),
    totalSets: z.number().int(),
    totalVolumeKg: z.number(),
    totalDurationMinutes: z.number().int(),
    totalCaloriesKcal: z.number().int().nullable(),
  }),
);

const WorkoutDashboard = registry.register(
  "WorkoutDashboard",
  z.object({
    date: z.string(),
    today: z.string(),
    timeZone: z.string(),
    exercises: z.array(WorkoutExercise),
    dayLogs: z.array(WorkoutLogEntry),
    previousByExercise: z.record(z.string(), WorkoutPreviousHint),
    recentDays: z.array(WorkoutRecentDay),
    weekReview: WorkoutWeekReview,
  }),
);

const WorkoutBestRecord = registry.register(
  "WorkoutBestRecord",
  z.object({
    valueKg: z.number(),
    date: z.string(),
    logId: uuid,
  }),
);

const WorkoutDurationBestRecord = registry.register(
  "WorkoutDurationBestRecord",
  z.object({
    valueMinutes: z.number().int(),
    date: z.string(),
    logId: uuid,
  }),
);

const WorkoutExerciseDetail = registry.register(
  "WorkoutExerciseDetail",
  z.object({
    exercise: WorkoutExercise,
    summary: z.object({
      totalSessions: z.number().int(),
      totalSets: z.number().int(),
      totalDurationMinutes: z.number().int(),
      totalCaloriesKcal: z.number().int().nullable(),
      bestVolume: WorkoutBestRecord.nullable(),
      bestMaxWeight: WorkoutBestRecord.nullable(),
      bestDuration: WorkoutDurationBestRecord.nullable(),
      latestComparison: WorkoutComparison.nullable(),
    }),
    history: z.array(WorkoutLogEntry),
  }),
);

const WorkoutLogCreateBody = z.object({
  requestId: uuid,
  log: z.object({
    exerciseId: uuid.optional().describe("已有项目编号，与 quickExercise 二选一"),
    quickExercise: workoutQuickExerciseSchema.optional().describe("一步直记项目信息（自动匹配/恢复或建项），与 exerciseId 二选一"),
    date: z.string().describe(BUSINESS_DATE),
    mode: workoutModeSchema.optional().describe("sets（力量逐组，默认）或 duration（按时长）"),
    sets: z.array(workoutSetSchema).optional().describe("力量模式必填 1–30 组；时长模式须省略或为空数组"),
    durationMinutes: workoutDurationMinutesSchema.nullable().optional().describe("时长模式必填 1–600 分钟；力量模式须省略或为 null"),
    intensity: workoutIntensitySchema.nullable().optional().describe("时长模式可选体感：easy / moderate / hard"),
    caloriesKcal: workoutCaloriesSchema.nullable().optional().describe("可选手动消耗热量（1–5000 整数，留空为 null，独立于 Apple Health 能量同步）"),
    note: z.string().max(300).nullable().optional(),
  }),
});

const WorkoutLogUpdateBody = z.object({
  version: z.number().int().min(1),
  log: z.object({
    mode: workoutModeSchema.optional(),
    sets: z.array(workoutSetSchema).optional(),
    durationMinutes: workoutDurationMinutesSchema.nullable().optional(),
    intensity: workoutIntensitySchema.nullable().optional(),
    caloriesKcal: workoutCaloriesSchema.nullable().optional().describe("省略时保留原值，传 null 清空"),
    note: z.string().max(300).nullable().optional(),
  }),
});

const WorkoutLogDeleteBody = z.object({
  version: z.number().int().min(1),
});

registry.registerPath({
  method: "get",
  path: "/api/v1/workouts",
  operationId: "getWorkoutDashboard",
  tags: ["力量训练"],
  summary: "读取指定日期与自然周的力量训练面板",
  description:
    "返回个人动作清单、当日打卡记录（含较上次对比与新高标记）、各动作上次参考、近 15 天摘要以及指定自然周的周复盘数据。",
  request: {
    query: z.object({
      date: z.string().optional().describe(`${BUSINESS_DATE}；省略时为今天`),
      weekStart: z.string().optional().describe("可选自然周基准日期 YYYY-MM-DD（自动对齐到所在周一），拒绝未来自然周"),
    }),
  },
  responses: {
    "200": { description: "训练面板", content: { "application/json": { schema: WorkoutDashboard } } },
    "400": { description: "日期参数不合法或为未来日期", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/workouts/exercises",
  operationId: "listWorkoutExercises",
  tags: ["力量训练"],
  summary: "列出个人力量训练动作清单",
  responses: {
    "200": {
      description: "动作列表",
      content: { "application/json": { schema: z.object({ exercises: z.array(WorkoutExercise) }) } },
    },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/workouts/exercises",
  operationId: "createWorkoutExercise",
  tags: ["力量训练"],
  summary: "新建个人力量训练动作",
  description:
    "新建动作追加在列表末尾；传入 requestId 时支持幂等重试（首次 201，同内容重放 200，编号冲突或动作已删除返回 409）。",
  request: { body: { required: true, content: { "application/json": { schema: workoutExerciseCreateSchema } } } },
  responses: {
    "201": { description: "创建成功", content: { "application/json": { schema: z.object({ exercise: WorkoutExercise }) } } },
    "200": { description: "幂等重放", content: { "application/json": { schema: z.object({ exercise: WorkoutExercise }) } } },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "409": { description: "requestId 冲突或对应动作已删除", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/workouts/exercises/reorder",
  operationId: "reorderWorkoutExercises",
  tags: ["力量训练"],
  summary: "批量调整个人动作清单顺序",
  request: { body: { required: true, content: { "application/json": { schema: workoutExerciseReorderSchema } } } },
  responses: {
    "200": { description: "排序已更新", content: { "application/json": { schema: OkResult } } },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "包含不存在或非本人动作", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/workouts/exercises/{id}",
  operationId: "getWorkoutExerciseDetail",
  tags: ["力量训练"],
  summary: "查看单动作详情与历次走势对比",
  description: "返回动作信息、历史最高单次容量/最大重量摘要，以及按日期倒序的历次记录与较上次对比。",
  request: { params: z.object({ id: uuid }) },
  responses: {
    "200": { description: "单动作详情", content: { "application/json": { schema: WorkoutExerciseDetail } } },
    "400": { description: "编号不合法", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "动作不存在或非本人", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/workouts/exercises/{id}",
  operationId: "updateWorkoutExercise",
  tags: ["力量训练"],
  summary: "编辑、归档或恢复个人动作",
  description: "修改名称保持历史曲线连续；归档后仍可查看单动作历史并随时恢复。",
  request: {
    params: z.object({ id: uuid }),
    body: { required: true, content: { "application/json": { schema: workoutExercisePatchSchema } } },
  },
  responses: {
    "200": { description: "更新成功", content: { "application/json": { schema: z.object({ exercise: WorkoutExercise }) } } },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "项目不存在或非本人", content: { "application/json": { schema: ApiError } } },
    "409": { description: "已有历史训练记录，不支持切换记录模式", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/workouts/exercises/{id}",
  operationId: "deleteWorkoutExercise",
  tags: ["力量训练"],
  summary: "删除个人动作",
  description: "删除后历史打卡记录的 exerciseId 置空，动作名、逐组数据和历史对比保留，可继续编辑或撤销打卡。",
  request: { params: z.object({ id: uuid }) },
  responses: {
    "200": { description: "删除成功", content: { "application/json": { schema: OkResult } } },
    "400": { description: "编号不合法", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "动作不存在或非本人", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/workouts/logs",
  operationId: "createWorkoutLog",
  tags: ["力量训练"],
  summary: "新增一条运动训练打卡记录（支持力量逐组、按时长与一步直记）",
  description:
    "同一项目同一业务日期最多一条有效打卡。支持已有 exerciseId 或一步直记 quickExercise（自动复用/恢复或建项），支持力量逐组（sets）与按时长（duration）双模式及可选手动消耗热量（caloriesKcal）。首次返回 201，同 requestId 与原始内容重放返回 200。拒绝未来日期。",
  request: { body: { required: true, content: { "application/json": { schema: WorkoutLogCreateBody } } } },
  responses: {
    "201": { description: "打卡成功", content: { "application/json": { schema: z.object({ entry: WorkoutLogEntry, exercise: WorkoutExercise.optional() }) } } },
    "200": { description: "幂等重放", content: { "application/json": { schema: z.object({ entry: WorkoutLogEntry, exercise: WorkoutExercise.optional() }) } } },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "项目不存在或非本人", content: { "application/json": { schema: ApiError } } },
    "409": { description: "requestId 冲突、对应记录已删、模式不匹配或同日已打卡", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/workouts/logs/{id}",
  operationId: "updateWorkoutLog",
  tags: ["力量训练"],
  summary: "修改单条运动训练打卡记录（乐观并发）",
  description: "按原记录模式更新逐组数据或时长/体感、可选手动消耗热量与备注；省略 caloriesKcal 时保留原值，传 null 清空；跨模式提交或 version 冲突返回 409。",
  request: {
    params: z.object({ id: uuid }),
    body: { required: true, content: { "application/json": { schema: WorkoutLogUpdateBody } } },
  },
  responses: {
    "200": { description: "修改成功", content: { "application/json": { schema: z.object({ entry: WorkoutLogEntry }) } } },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "记录不存在或非本人", content: { "application/json": { schema: ApiError } } },
    "409": { description: "版本冲突或记录模式不匹配", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/workouts/logs/{id}",
  operationId: "deleteWorkoutLog",
  tags: ["力量训练"],
  summary: "软删除一条运动训练打卡记录",
  description: "保留删除标记防止旧 requestId 重放；删除后允许同日重新打卡；相同 version 重试幂等返回 200，版本冲突返回 409。",
  request: {
    params: z.object({ id: uuid }),
    body: { required: true, content: { "application/json": { schema: WorkoutLogDeleteBody } } },
  },
  responses: {
    "200": { description: "删除成功", content: { "application/json": { schema: OkResult } } },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "记录不存在或非本人", content: { "application/json": { schema: ApiError } } },
    "409": { description: "版本冲突", content: { "application/json": { schema: ApiError } } },
  },
});

/* ───────────────────────────── 数据管理与合规 ───────────────────────────── */

const LegalSection = registry.register(
  "LegalSection",
  z.object({
    heading: z.string(),
    paragraphs: z.array(z.string()),
  }),
);

const LegalDocument = registry.register(
  "LegalDocument",
  z.object({
    title: z.string(),
    effectiveDate: z.string(),
    updatedAt: z.string(),
    sections: z.array(LegalSection),
  }),
);

registry.registerPath({
  method: "delete",
  path: "/api/v1/records",
  operationId: "clearAllRecords",
  tags: ["数据管理"],
  summary: "一键清空本人全部业务记录",
  description:
    "同一事务内硬删除全部饮食记录、餐次照片、身体指标、补剂服用记录、力量训练打卡记录、能量汇总与生理期记录（含此前软删除行），关闭能量云同步并关闭生理期记录（递增生理期 revision 防止旧请求复活数据）。保留搭子关系，撤销本人的推送和小组件令牌。个人食物库、个人补剂库配置、训练动作清单、每日目标和个人资料不受影响。重复调用成功；两次之间没有新写入时数量为 0。cleared 含已软删除的行，可能大于界面可见数量。硬删除会清除幂等编号占用：清空后重放旧新增请求可能重新创建记录，客户端应停止上传并刷新状态。",
  responses: {
    "200": {
      description: "清空结果",
      content: {
        "application/json": {
          schema: z.object({
            ok: z.literal(true),
            cleared: z.object({
              mealEntries: z.number().int(),
              measurements: z.number().int(),
              mealPhotos: z.number().int(),
              supplementIntakes: z.number().int(),
              workoutLogs: z.number().int(),
              energyDays: z.number().int(),
              periodEntries: z.number().int(),
              periodLogs: z.number().int(),
            }),
          }),
        },
      },
    },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/account",
  operationId: "requestAccountDeletion",
  tags: ["数据管理"],
  summary: "申请注销当前账号（7 天冷静期）",
  description:
    "支持网页 Cookie（需可信 Origin）与移动 App Bearer 会话。所有会话失效，解除饭搭子绑定并向 Apple 申请吊销授权。冷静期内重新登录可在同一事务恢复账号。满 168 小时后删除账号和个人记录，清理所有照片和缩略图，失败的外部清理将重试。30 天内凭回执查询进度。注销不会取消 App Store 自动续订。",
  responses: {
    "200": {
      description: "已受理注销申请并进入 7 天冷静期",
      content: {
        "application/json": {
          schema: z.object({
            ok: z.literal(true),
            graceDays: z.literal(7),
            deletionRequestedAt: dateTime,
            effectiveAt: dateTime,
            deletionReceipt: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
            receiptExpiresAt: dateTime,
          }),
        },
      },
    },
    "401": { description: "未登录、令牌已作废或 Origin 校验失败", content: { "application/json": { schema: ApiError } } },
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/legal",
  operationId: "getLegalDocuments",
  tags: ["合规与协议"],
  summary: "获取最新《隐私政策》与《用户协议》（公开免登录）",
  description:
    "公开免登录接口，供移动客户端云端动态同步协议正文（离线回退内置副本）及外部核验；内容与 /privacy、/terms 网页同源。",
  security: [],
  responses: {
    "200": {
      description: "隐私政策与用户协议结构化正文",
      content: {
        "application/json": {
          schema: z.object({
            updatedAt: z.string(),
            operatorName: z.string(),
            contactEmail: z.string(),
            privacy: LegalDocument,
            terms: LegalDocument,
          }),
        },
      },
    },
  },
});

/* ───────────────────────────── AI 授权、会员权益与订阅 ───────────────────────────── */

function jsonReply(description: string, schema: z.ZodType) {
  return { description, content: { "application/json": { schema } } };
}
function jsonBody(schema: z.ZodType, required = true) {
  return { required, content: { "application/json": { schema } } };
}

const privateHeaders = {
  "Cache-Control": { schema: { type: "string" as const, enum: ["private, no-store"] } },
};
function privateReply(description: string, schema: z.ZodType) {
  return { ...jsonReply(description, schema), headers: privateHeaders };
}

registry.registerPath({
  method: "get",
  path: "/api/v1/account/deletion-status",
  operationId: "getDeletionStatus",
  tags: ["数据管理"],
  summary: "凭注销回执查询处理进度",
  description: "仅凭 Authorization: Bearer <deletionReceipt> 查询。有效期为提交后 30 天，禁止通过 URL 或 Cookie 传递。",
  security: [{ deletionReceipt: [] }],
  responses: {
    "200": privateReply("注销进度，不含个人信息", z.object({
      status: z.enum(["pending", "processing", "cancelled", "completed"]),
      effectiveAt: dateTime, receiptExpiresAt: dateTime,
    })),
    "404": privateReply("回执缺失、无效或已过期", ApiError),
    "503": privateReply("查询服务不可用", ApiError),
  },
});

const serviceError = registry.register(
  "ServiceError",
  z.object({ error: z.string(), code: z.string().optional().describe("业务错误码。参数或服务异常可能仅返回 error") }),
);
const aiAccountHeaders = z.object({
  [AI_EXPECTED_USER]: z.string().max(255 * 12).optional().describe(
    "可选的账号核对值 encodeURIComponent(userId)。仅用于检测账号切换，身份和权限仍由当前会话决定。",
  ),
});
const grantedConsent = z.object({
  aiConsentGranted: z.literal(true),
  version: z.number().int().min(1).max(100),
  grantedAt: dateTime,
});
const noConsent = z.object({
  aiConsentGranted: z.literal(false),
  version: z.literal(0),
  grantedAt: z.null(),
});
const aiUnauthorized = jsonReply("未登录、会话失效、账号处于注销冷静期或账号核对失败", ApiError);
registry.registerPath({
  method: "get",
  path: "/api/v1/ai/consent",
  operationId: "getAiConsent",
  tags: ["AI 知情同意"],
  summary: "查询当前账号的云端 AI 授权状态",
  request: { headers: aiAccountHeaders },
  responses: {
    "200": privateReply("当前授权状态，禁止缓存", z.union([grantedConsent, noConsent])),
    "401": aiUnauthorized,
  },
});
registry.registerPath({
  method: "post",
  path: "/api/v1/ai/consent",
  operationId: "updateAiConsent",
  tags: ["AI 知情同意"],
  summary: "明确同意或撤回云端 AI 授权",
  description: "accepted 必须是 JSON 布尔值。撤回删除授权记录，重复撤回也会使正在提交的旧同意失效。写入时重新校验会话。",
  request: { headers: aiAccountHeaders, body: jsonBody(aiConsentInputSchema) },
  responses: {
    "200": privateReply("与操作一致的授权回执，禁止缓存", z.union([
      grantedConsent.extend({ ok: z.literal(true), accepted: z.literal(true) }),
      noConsent.extend({ ok: z.literal(true), accepted: z.literal(false) }),
    ])),
    "400": jsonReply("缺少显式布尔值、版本越界或请求体非法", ApiError),
    "401": aiUnauthorized,
    "409": privateReply("同意请求期间授权状态已变化，重新读取后由用户确认，勿自动重试", ApiError),
  },
});

const aiDailyQuota = registry.register("AiDailyQuota", z.object({
  dailyLimit: z.number().int().nonnegative(),
  usedToday: z.number().int().nonnegative(),
  remaining: z.number().int().nonnegative(),
}));
const storeHeaders = z.object({
  [APP_TRANSACTION_HEADER]: z.string().optional().describe(
    "沙盒原生客户端专用。仅 Bearer 会话携带 Apple 签名的 Sandbox AppTransaction JWS，正式环境省略。",
  ),
});
const entitlementSnapshot = registry.register("EntitlementSnapshot", z.object({
  storeEnvironment: z.enum(appleStoreEnvironments),
  restoredOriginalTransactionIds: z.array(z.string()).describe("仅本人本账本注销后已恢复的原始交易号，退款后也保留以核对回收。"),
  entitlement: z.object({
    isPro: z.boolean(),
    plan: z.enum(entitlementPlans),
    status: z.enum(entitlementStatuses),
    expiresAt: dateTime.nullable(),
    autoRenew: z.boolean().describe("兼容字段，仅在 autoRenewKnown 为 true 时可据此展示续订开关。"),
    autoRenewKnown: z.boolean().describe("有效 Apple 周期订阅的当前账期已有匹配的续订签名。为 false 时不能断言已关闭或开启续订。"),
    source: z.enum(entitlementSources).nullable(),
  }),
  quotas: z.object({ vision: aiDailyQuota, text: aiDailyQuota }),
  limits: z.object({
    maxFreeTrendDays: z.literal(30),
    allowDataExport: z.boolean(),
    allowProThemes: z.boolean(),
  }),
  aiConsentGranted: z.boolean(),
}));
const entitlementReply = privateReply("返回当前有效权益、今日配额、功能开关与 AI 授权状态", entitlementSnapshot);
const noSession = jsonReply("未登录或会话无效", ApiError);
registry.registerPath({
  method: "get",
  path: "/api/v1/entitlement",
  operationId: "getEntitlement",
  tags: ["会员权益与订阅"],
  summary: "查询当前账号权益快照",
  description: "周期订阅超过有效期时实时降级。以 isPro 和各功能开关判断权限，不能仅按 plan 开通。",
  request: { headers: storeHeaders },
  responses: {
    "200": entitlementReply,
    "400": jsonReply("应用凭据、原生会话或环境不匹配", serviceError),
    "401": noSession,
    "503": jsonReply("账本配置不一致或服务暂不可用", serviceError),
  },
});
registry.registerPath({
  method: "post",
  path: "/api/v1/entitlement/redeem",
  operationId: "redeemPromoCode",
  tags: ["会员权益与订阅"],
  summary: "核销兑换码（iOS 不提供自研兑换入口）",
  request: { body: jsonBody(redeemPromoCodeSchema) },
  responses: {
    "200": entitlementReply,
    "400": jsonReply("参数错误、兑换码已过期或额度耗尽", serviceError),
    "401": noSession,
    "404": jsonReply("账号或兑换码不存在", serviceError),
    "409": jsonReply("同一账号已兑换该码或已有终身权益", serviceError),
  },
});

// 仅客户端验签返回请求交易的独立回执。不能用已有会员快照确认另一笔待处理交易。
const appleVerification = entitlementSnapshot.extend({
  appleTransaction: z.object({
    transactionId: z.string(),
    originalTransactionId: z.string(),
    environment: z.enum(appleStoreEnvironments),
    productId: z.string(),
    revoked: z.boolean().describe("本次提交的已验签交易是否已被撤销"),
    recorded: z.literal(true).describe("事务中已确认此交易绑定当前账号且撤销状态一致"),
  }),
});
const appleErrors = {
  "400": jsonReply("请求体、签名链、交易字段、应用标识、商品或商店环境校验失败", serviceError),
  "409": jsonReply("交易与账号归属不匹配，禁止转移权益", serviceError),
  "413": jsonReply("请求体超过 272 KiB", ApiError),
  "503": jsonReply("商店配置、账本或服务不可用，或续期与改购待核对（APPLE_RENEWAL_PENDING、APPLE_REPLACEMENT_PENDING）", serviceError),
};
registry.registerPath({
  method: "post",
  path: "/api/v1/entitlement/apple-verify",
  operationId: "verifyApplePurchase",
  tags: ["会员权益与订阅"],
  summary: "核验 StoreKit 2 购买或恢复交易",
  description: "提交 Apple 签名的交易 JWS。普通订单的 appAccountToken 须属于当前用户。原账号删除后，仅用户主动恢复时提供 restoreAfterDeletion=true 与 15 分钟内新签发的 signedAppTransaction，校验同一 appTransactionId 与有效订单。已恢复链允许本人凭原令牌补单。正文上限 400 KiB。可附签名续订信息及用于核对的商品编号。事务内复核账号与会话。仅当 appleTransaction 与本次待处理交易一致且 recorded=true 时才可调用 finish()，不能只依据 200 或当前权益。",
  request: { headers: storeHeaders, body: jsonBody(appleVerifyInputSchema) },
  responses: {
    "200": privateReply("权益快照和已确认入账的交易回执", appleVerification),
    "422": privateReply("已验签的交易未确认入账，保留待处理订单", z.object({
      code: z.enum(["APPLE_TRANSACTION_NOT_RECORDED", "APPLE_RESTORE_PROOF_REQUIRED", "APPLE_RESTORE_NOT_ACTIVE"]), error: z.string(),
    })),
    "401": jsonReply("未登录或身份无效。事务内发现退出、会话过期或已申请注销时返回 SESSION_EXPIRED。", serviceError),
    ...appleErrors,
  },
});
registry.registerPath({
  method: "post",
  path: "/api/v1/webhooks/apple",
  operationId: "handleAppleNotification",
  tags: ["会员权益与订阅"],
  summary: "接收 App Store Server Notifications V2",
  description: "无需用户登录，可独立处理退款。校验 Apple 签名的通知及所附交易和续订信息，在签名所属环境内按 notificationUUID 幂等处理。成功回执不表示一定授予权益。",
  security: [],
  request: { body: jsonBody(appleWebhookBodySchema) },
  responses: {
    "200": jsonReply("通知已处理，重复通知额外返回 duplicate=true", z.object({
      ok: z.literal(true),
      handledType: z.string(),
      duplicate: z.literal(true).optional(),
    })),
    "404": jsonReply("交易所属账号不存在或已删除", serviceError),
    "500": jsonReply("通知处理异常", ApiError),
    ...appleErrors,
  },
});

const ExportMealEntry = registry.register("ExportMealEntry", mealEntryFields);

const ExportWorkoutLog = registry.register(
  "ExportWorkoutLog",
  z.object({
    id: uuid,
    exerciseId: uuid.nullable(),
    exerciseName: z.string(),
    exerciseArchived: z.boolean(),
    date: z.string(),
    timeZone: z.string(),
    mode: z.enum(WORKOUT_MODES),
    sets: z.array(workoutSetSchema),
    setCount: z.number().int(),
    totalReps: z.number().int(),
    maxWeightKg: z.number(),
    totalVolumeKg: z.number(),
    durationMinutes: z.number().int().nullable(),
    intensity: z.enum(WORKOUT_INTENSITIES).nullable(),
    caloriesKcal: z.number().int().nullable(),
    note: z.string().nullable(),
    version: z.number().int(),
    createdAt: dateTime,
    updatedAt: dateTime,
  }),
);

const JournalExportResponse = registry.register(
  "JournalExportResponse",
  z.object({
    storeEnvironment: z.enum(appleStoreEnvironments),
    today: z.string(),
    timeZone: z.string(),
    scope: z.enum(EXPORT_SCOPES),
    from: z.string().nullable().describe("全量导出（scope=all）时为 null，其余模式为区间起始业务日 YYYY-MM-DD"),
    to: z.string().describe("区间截止业务日 YYYY-MM-DD"),
    goals: Goals,
    meals: z.array(ExportMealEntry),
    measurements: z.array(Measurement),
    supplementIntakes: z.array(SupplementIntake),
    workoutLogs: z.array(ExportWorkoutLog),
  }),
);

registry.registerPath({
  method: "get",
  path: "/api/v1/export",
  operationId: "exportJournalData",
  tags: ["会员权益与订阅"],
  summary: "导出本人结构化手账数据（Pro 专属）",
  description:
    "按当前商店环境核验 allowDataExport 权益，在同一只读事务内返回指定时间窗口的饮食明细、身体指标、补剂打卡与力量训练快照。不包含餐照签名链接与 Apple HealthKit 能量同步表。",
  request: {
    headers: storeHeaders,
    query: z.object({
      scope: z.enum(EXPORT_SCOPES).optional().default("30d"),
      date: z.string().optional().describe("仅 scope=day 时可选传入非未来业务日 YYYY-MM-DD，省略默认今天"),
    }),
  },
  responses: {
    "200": privateReply("结构化手账导出快照", JournalExportResponse),
    "400": jsonReply("查询参数、日期范围或商店环境凭据校验失败", ApiError),
    "401": noSession,
    "403": privateReply("当前账号未开通数据导出权益（PRO_EXPORT_REQUIRED）", serviceError),
    "503": jsonReply("账本配置不一致或服务暂不可用", ApiError),
  },
});

/* ───────────────────────────── 饭搭子与推送设备 ───────────────────────────── */

const BuddyMealSlots = registry.register(
  "BuddyMealSlots",
  z.object({
    breakfast: z.boolean(),
    lunch: z.boolean(),
    dinner: z.boolean(),
    snack: z.boolean(),
  }),
);

const BuddyLatestMeal = registry.register(
  "BuddyLatestMeal",
  z.object({
    mealType: z.enum(MEAL_ORDER),
    label: z.string(),
    foodName: z.string(),
    calories: z.number().int().nullable(),
    timeHHmm: z.string(),
    thumbUrl: z.string().nullable().describe("缩略图签名链接，最长 900 秒有效，未共享或无法提供时为 null"),
    thumbKey: z.string().nullable(),
  }),
);

const buddyPhotoSummary = {
  photoCount: z.number().int().nonnegative().optional().describe("本时段未删除照片总数，关闭共享时为 0"),
  coverLowQuality: z.boolean().optional().describe("实际首图为自动选择的低质量照片时为 true"),
};

const BuddyPersonSummary = registry.register(
  "BuddyPersonSummary",
  z.object({
    displayName: z.string(),
    bizDate: z.string(),
    mealSlots: BuddyMealSlots,
    mealsCount: z.number().int().describe("当日餐次摘要数，与 meals.length 一致，最多 6 餐"),
    consumedKcal: z.number().int().nullable(),
    goalKcal: z.number().int().nullable(),
    remainingKcal: z.number().int().nullable(),
    caloriesShared: z.boolean(),
    photosShared: z.boolean(),
    latestMeal: z.union([BuddyLatestMeal, z.null()]),
    meals: z.array(
      z.object({
        mealType: z.enum(MEAL_ORDER),
        label: z.string(),
        foodSummary: z.string(),
        itemCount: z.number().int(),
        calories: z.number().int().nullable(),
        timeHHmm: z.string(),
        thumbUrl: z.string().nullable().describe("缩略图签名链接，最长 900 秒有效，未共享或无法提供时为 null"),
        thumbKey: z.string().nullable(),
        ...buddyPhotoSummary,
        photos: z.array(z.object({
          thumbKey: z.string(), thumbUrl: z.string().describe("缩略图签名链接，最长 900 秒有效"), isCover: z.boolean().describe("手动封面标记"),
        })).max(3).optional().describe("实际首图在前，签名失败跳过，关闭共享时为空"),
      }),
    ),
  }),
);

const BuddyNudge = registry.register(
  "BuddyNudge",
  z.object({
    id: uuid,
    presetKey: z.enum(BUDDY_NUDGE_PRESET_KEYS),
    message: z.string(),
    senderName: z.string(),
    isFromMe: z.boolean(),
    createdAt: dateTime,
    readAt: dateTime.nullable(),
  }),
);

const BuddyTodayResponse = registry.register(
  "BuddyTodayResponse",
  z.object({
    isBound: z.boolean(),
    bizDate: z.string(),
    linkId: uuid.nullable(),
    boundAt: dateTime.nullable(),
    streakDays: z.number().int(),
    activeInvite: z
      .object({ code: z.string(), expiresAt: dateTime, deepLink: z.string() })
      .nullable(),
    myPreferences: z.object({ sharePhotos: z.boolean(), shareCalories: z.boolean() }),
    buddy: z.union([BuddyPersonSummary, z.null()]),
    me: BuddyPersonSummary,
    latestReceivedNudge: z.union([BuddyNudge, z.null()]),
    latestSentNudge: z.union([BuddyNudge, z.null()]),
    todayNudges: z.array(BuddyNudge).max(12).optional().describe("当前绑定当日最新 12 条收发纸条，按创建时间、编号倒序"),
    unreadNudgeCount: z.number().int(),
    needsRemindBuddy: z.boolean(),
    nudgeCooldownSeconds: z.number().int(),
    nudgeRemainingToday: z.number().int(),
    presets: z.array(
      z.object({
        key: z.enum(BUDDY_NUDGE_PRESET_KEYS),
        label: z.string(),
        message: z.string(),
      }),
    ),
  }),
);

const BuddyWidgetPerson = registry.register(
  "BuddyWidgetPerson",
  z.object({
    displayName: z.string(),
    photosShared: z.boolean(),
    meals: z.array(
      z.object({
        mealType: z.enum(MEAL_ORDER),
        foodSummary: z.string(),
        timeHHmm: z.string(),
        thumbKey: z.string().nullable(),
        ...buddyPhotoSummary,
        thumbKeys: z.array(z.string()).max(3).optional().describe("与看板 photos 顺序相同，首项为 thumbKey，关闭共享时为空"),
      }),
    ),
  }),
);

const BuddyWidgetSnapshot = registry.register(
  "BuddyWidgetSnapshot",
  z.object({
    version: z.literal(2),
    linkId: uuid.nullable(),
    isAuthenticated: z.literal(true),
    isBound: z.boolean(),
    bizDate: z.string(),
    lastNudgePreset: z.enum(BUDDY_NUDGE_PRESET_KEYS).nullable(),
    remainingToday: z.number().int(),
    thumbnailUrls: z.record(z.string(), z.string()),
    cooldownUntilUtc: dateTime.nullable(),
    incomingNudge: z
      .object({
        id: uuid,
        senderName: z.string(),
        presetKey: z.enum(BUDDY_NUDGE_PRESET_KEYS),
        message: z.string(),
        createdAtUtc: dateTime,
      })
      .nullable(),
    buddy: z.union([BuddyWidgetPerson, z.null()]),
    me: BuddyWidgetPerson,
    updatedAtUtc: dateTime,
  }),
);

const expectedLinkNote =
  "新客户端可传当前看板的 expectedLinkId（UUID），仅操作已确认的绑定。关系失效时返回 409 BUDDY_LINK_CHANGED，须先刷新看板。";
const optionalBuddyNote =
  "兼容旧版无请求体或空对象。空白、损坏的 JSON、null 或多余字段均返回 400。";
const invalidBuddyRequest = jsonReply("JSON 或参数校验失败", ApiError);
const staleBuddyLink = jsonReply("绑定失效（BUDDY_LINK_CHANGED）", serviceError);
const retryAfterHeader = {
  "Retry-After": { description: "冷却剩余秒数，日上限错误可省略", schema: { type: "integer" as const } },
};

registry.registerPath({
  method: "get",
  path: "/api/v1/buddy/today",
  operationId: "getBuddyToday",
  tags: ["饭搭子与推送"],
  summary: "查询今日 1 对 1 饭搭子共享饮食看板",
  description:
    "仅返回当日饮食摘要、4 餐打卡点阵、受双方隐私开关控制的餐照缩略图/热量数值、连签天数与最新提醒；绝不暴露体重/体脂/血压或联系方式。",
  responses: {
    "200": privateReply("今日双人饮食看板", BuddyTodayResponse),
    "401": noSession,
    "409": staleBuddyLink,
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/buddy/invite",
  operationId: "createBuddyInvite",
  tags: ["饭搭子与推送"],
  summary: "生成 6 位数字绑定邀请码（24 小时有效）",
  responses: {
    "201": {
      description: "邀请码已生成",
      content: {
        "application/json": {
          schema: z.object({
            invite: z.object({ code: z.string(), expiresAt: dateTime, deepLink: z.string() }),
          }),
        },
      },
    },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "409": { description: "已绑定饭搭子", content: { "application/json": { schema: ApiError } } },
    "500": jsonReply("邀请码生成繁忙", ApiError),
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/buddy/bind",
  operationId: "bindBuddyByCode",
  tags: ["饭搭子与推送"],
  summary: "输入 6 位邀请码完成 1 对 1 绑定",
  request: { body: { required: true, content: { "application/json": { schema: buddyBindSchema } } } },
  responses: {
    "201": { description: "绑定成功并返回今日看板", content: { "application/json": { schema: BuddyTodayResponse } } },
    "400": { description: "邀请码格式非法或绑定本人", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "邀请码无效或过期", content: { "application/json": { schema: ApiError } } },
    "409": jsonReply("任一方已有绑定或确认时关系已变化（BUDDY_LINK_CHANGED）", serviceError),
    "429": { ...jsonReply("输错次数过多触发防爆破限频", ApiError), headers: retryAfterHeader },
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/buddy/preferences",
  operationId: "updateBuddyPreferences",
  tags: ["饭搭子与推送"],
  summary: "更新本人向搭子共享餐照缩略图或具体热量数值的隐私开关",
  description: expectedLinkNote + "至少提交一个共享开关。",
  request: {
    body: jsonBody(buddyPreferencesSchema.meta({
      // Zod 的 refine 不会自动转成 OpenAPI 条件，只提交绑定编号不能更新偏好。
      anyOf: [{ required: ["sharePhotos"] }, { required: ["shareCalories"] }],
    })),
  },
  responses: {
    "200": {
      description: "已更新并尝试通知对方刷新小组件",
      content: {
        "application/json": {
          schema: z.object({ preferences: z.object({ sharePhotos: z.boolean(), shareCalories: z.boolean() }) }),
        },
      },
    },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": { description: "未登录", content: { "application/json": { schema: ApiError } } },
    "404": { description: "尚未绑定饭搭子", content: { "application/json": { schema: ApiError } } },
    "409": staleBuddyLink,
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/buddy",
  operationId: "unbindBuddy",
  tags: ["饭搭子与推送"],
  summary: "解除当前 1 对 1 饭搭子绑定",
  description: expectedLinkNote + optionalBuddyNote,
  request: { body: jsonBody(buddyLinkMutationSchema, false) },
  responses: {
    "200": { description: "已解绑并撤销双方的推送及小组件令牌", content: { "application/json": { schema: OkResult } } },
    "400": invalidBuddyRequest,
    "401": noSession,
    "404": { description: "尚未绑定饭搭子", content: { "application/json": { schema: ApiError } } },
    "409": staleBuddyLink,
  },
});

const nudgeResult = z.object({
  nudge: BuddyNudge,
  cooldownSeconds: z.number().int(),
  remainingToday: z.number().int(),
  pushStatus: z.enum(["sent", "skipped_unconfigured", "no_devices", "failed"]),
});
const buddyNudgeReply = nudgeResult.extend({ linkId: uuid });

registry.registerPath({
  method: "post",
  path: "/api/v1/buddy/nudge",
  operationId: "sendBuddyNudge",
  tags: ["饭搭子与推送"],
  summary: "发送预设搭子消息（APNs 弹窗 + 静默刷新）",
  description: expectedLinkNote + optionalBuddyNote + "首次发送建议提供 requestId，重试必须沿用相同编号和预设。",
  request: { body: jsonBody(buddyNudgeSchema, false) },
  responses: {
    "200": jsonReply("幂等重放，不重复推送或扣减次数", buddyNudgeReply),
    "201": jsonReply("提醒已落库，pushStatus 表示推送结果", buddyNudgeReply),
    "400": invalidBuddyRequest,
    "401": noSession,
    "404": jsonReply("未绑定饭搭子", ApiError),
    "409": jsonReply("绑定失效（BUDDY_LINK_CHANGED）或请求编号冲突", serviceError),
    "429": { ...jsonReply("默认 15 分钟冷却或当日 6 次上限", ApiError), headers: retryAfterHeader },
  },
});

registry.registerPath({
  method: "post",
  path: "/api/v1/buddy/nudges/read",
  operationId: "markBuddyNudgesRead",
  tags: ["饭搭子与推送"],
  summary: "将未读饭搭子提醒标为已读",
  description: expectedLinkNote + optionalBuddyNote,
  request: { body: jsonBody(buddyLinkMutationSchema, false) },
  responses: {
    "200": { description: "当前关系标为已读的条数。未指定绑定且未配对时为 0", content: { "application/json": { schema: z.object({ ok: z.literal(true), marked: z.number().int() }) } } },
    "400": invalidBuddyRequest,
    "401": noSession,
    "409": staleBuddyLink,
  },
});

registry.registerPath({
  method: "get",
  path: "/api/v1/buddy/widget-snapshot",
  operationId: "getBuddyWidgetSnapshot",
  tags: ["饭搭子与推送"],
  summary: "获取 iOS 桌面小组件专用脱敏双人快照（支持 X-Widget-Token）",
  description: "显式携带 X-Widget-Token 时仅校验该令牌，失败返回 401。未携带时使用登录会话。成功响应禁止缓存。",
  security: [{ widgetToken: [] }, { cookieAuth: [] }, { bearerAuth: [] }],
  responses: {
    "200": privateReply("小组件脱敏快照", z.object({ snapshot: BuddyWidgetSnapshot })),
    "401": { description: "令牌无效或已吊销", content: { "application/json": { schema: ApiError } } },
    "409": staleBuddyLink,
  },
});

const widgetNudgeReply = nudgeResult.extend({ snapshot: BuddyWidgetSnapshot.optional() });
const widgetNudgeError = z.object({ ...serviceError.shape, snapshot: BuddyWidgetSnapshot.optional() });


registry.registerPath({
  method: "post",
  path: "/api/v1/buddy/widget-nudge",
  operationId: "sendBuddyWidgetNudge",
  tags: ["饭搭子与推送"],
  summary: "空餐盘邀请搭子吃饭（仅认 X-Widget-Token）",
  description: "必须使用快照中的 linkId、bizDate 和时段，沿用 requestId 重试。若读取失败或凭证已变，回执省略 snapshot。",
  security: [{ widgetToken: [] }],
  request: { body: { required: true, content: { "application/json": { schema: buddyWidgetNudgeSchema } } } },
  responses: {
    "200": privateReply("幂等重放，不重复推送", widgetNudgeReply),
    "201": privateReply("邀请发送成功", widgetNudgeReply),
    "400": { description: "缺少邀请上下文或参数无效", content: { "application/json": { schema: ApiError } } },
    "401": { description: "X-Widget-Token 无效或已吊销", content: { "application/json": { schema: ApiError } } },
    "409": privateReply("绑定、餐次或空位已变化，或请求编号冲突", widgetNudgeError),
    "429": { ...jsonReply("冷却或当日上限", widgetNudgeError), headers: { ...retryAfterHeader, ...privateHeaders } },
  },
});

registry.registerPath({
  method: "put",
  path: "/api/v1/devices/push-token",
  operationId: "upsertDevicePushToken",
  tags: ["饭搭子与推送"],
  summary: "注册/更新设备 APNs 令牌并签发受限小组件令牌",
  description: expectedLinkNote + "仅有效会话可登记。每次签发新 widgetToken。相同会话、设备和平台下省略 apnsToken 保留原令牌及环境，显式 null 清空。",
  request: { body: { required: true, content: { "application/json": { schema: devicePushTokenPutSchema } } } },
  responses: {
    "200": {
      description: "注册成功，仅本次返回受限 widgetToken 明文，禁止缓存",
      headers: privateHeaders,
      content: {
        "application/json": {
          schema: z.object({
            device: z.object({
              deviceId: z.string(),
              platform: z.enum(["ios", "android"]),
              apnsEnvironment: z.enum(["sandbox", "production"]),
              hasApnsToken: z.boolean(),
              widgetToken: z.string(),
              apnsConfigured: z.boolean(),
            }),
          }),
        },
      },
    },
    "400": { description: "参数校验失败", content: { "application/json": { schema: ApiError } } },
    "401": noSession,
    "409": jsonReply("绑定失效（BUDDY_LINK_CHANGED）、旧会话覆盖较新登记或迟到的登记已被撤销", serviceError),
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/devices/push-token",
  operationId: "deleteDevicePushToken",
  tags: ["饭搭子与推送"],
  summary: "退出登录/切服时注销设备 APNs 令牌并吊销受限 widgetToken",
  description: "只撤销当前会话或旧版未绑定会话的本人登记。可按 deviceId 限定设备，省略表示该范围内全部设备。" + optionalBuddyNote,
  request: { body: { required: false, content: { "application/json": { schema: devicePushTokenDeleteSchema } } } },
  responses: {
    "200": { description: "已注销", content: { "application/json": { schema: z.object({ ok: z.literal(true), removed: z.number().int() }) } } },
    "400": invalidBuddyRequest,
    "401": noSession,
  },
});

/* ───────────────────────────── 生理期记录 ───────────────────────────── */

const period = periodSchemas(todayStr());

const PeriodEntry = registry.register(
  "PeriodEntry",
  z.object({
    id: uuid,
    start: z.string().describe("经期开始日 YYYY-MM-DD（上海业务日）"),
    end: z.string().nullable().describe("经期结束日 YYYY-MM-DD，null 表示进行中至今天"),
  }),
);

const PeriodLog = registry.register(
  "PeriodLog",
  z.object({
    feelings: z.array(z.enum(PERIOD_FEELINGS)),
    flow: z.enum(PERIOD_FLOWS).nullable(),
    note: z.string(),
  }),
);

const PeriodJournalState = registry.register(
  "PeriodJournalState",
  z.object({
    enabled: z.boolean(),
    revision: z.number().int().nonnegative().describe("单调递增版本号，写操作需传 expectedRevision"),
    today: z.string().describe("服务端当前上海业务日 YYYY-MM-DD"),
    entries: z.array(PeriodEntry),
    logs: z.record(z.string(), PeriodLog),
  }),
);

const PeriodConflictError = registry.register(
  "PeriodConflictError",
  z.object({
    error: z.string(),
    state: PeriodJournalState,
  }),
);

const periodPrivateJson = (description: string, schema: z.ZodType) => ({
  description,
  headers: privateHeaders,
  content: { "application/json": { schema } },
});

const periodCommonErrors = {
  "400": periodPrivateJson("参数、日期或区间重叠校验失败", ApiError),
  "401": { description: "未登录或账号处于注销冷静期", content: { "application/json": { schema: ApiError } } },
  "409": periodPrivateJson("乐观锁版本过期或生理期已关闭，附带服务端最新完整状态", PeriodConflictError),
  "503": periodPrivateJson("生理期记录暂时不可用", ApiError),
};

registry.registerPath({
  method: "get",
  path: "/api/v1/period",
  operationId: "getPeriodJournal",
  tags: ["生理期记录"],
  summary: "查询当前用户的生理期完整状态",
  description: "从同一快照返回开关状态、乐观锁 revision、全部经期区间及每日体感、流量与笔记。响应禁止缓存。",
  responses: {
    "200": periodPrivateJson("当前生理期状态", PeriodJournalState),
    "401": periodCommonErrors["401"],
    "503": periodCommonErrors["503"],
  },
});

registry.registerPath({
  method: "patch",
  path: "/api/v1/period",
  operationId: "setPeriodEnabled",
  tags: ["生理期记录"],
  summary: "开启或关闭生理期记录（不删除历史）",
  description: "关闭后仅隐藏卡片，云端历史记录完整保留，随时可重新开启。须携带 expectedRevision。",
  request: { body: { required: true, content: { "application/json": { schema: period.toggle } } } },
  responses: {
    "200": periodPrivateJson("更新后的生理期状态", PeriodJournalState),
    ...periodCommonErrors,
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/period",
  operationId: "erasePeriodJournal",
  tags: ["生理期记录"],
  summary: "永久清除本人全部生理期记录并关闭",
  description: "须携带确认清除时看到的 expectedRevision。版本一致时在同一事务内删除全部经期区间及日志，关闭开关并递增 revision。冲突时保留数据并返回最新状态，需重新确认。",
  request: { body: { required: true, content: { "application/json": { schema: period.eraseJournal } } } },
  responses: {
    "200": periodPrivateJson("清空后的空白状态（revision 递增）", PeriodJournalState),
    ...periodCommonErrors,
  },
});

registry.registerPath({
  method: "put",
  path: "/api/v1/period/entries",
  operationId: "upsertPeriodEntry",
  tags: ["生理期记录"],
  summary: "新增或修改一段经期区间",
  description: "按客户端 UUID 新增或更新经期起止日，校验不晚于今天且不与其他经期重叠；移出经期的日期自动清除流量，保留体感与笔记。",
  request: { body: { required: true, content: { "application/json": { schema: period.upsertEntry } } } },
  responses: {
    "200": periodPrivateJson("保存后的生理期状态", PeriodJournalState),
    ...periodCommonErrors,
  },
});

registry.registerPath({
  method: "delete",
  path: "/api/v1/period/entries/{id}",
  operationId: "deletePeriodEntry",
  tags: ["生理期记录"],
  summary: "删除指定经期区间",
  description: "硬删除指定经期区间并自动清除对应日期上的流量，保留体感与笔记。须携带 expectedRevision。",
  request: {
    params: z.object({ id: uuid }),
    body: { required: true, content: { "application/json": { schema: period.deleteEntry } } },
  },
  responses: {
    "200": periodPrivateJson("删除后的生理期状态", PeriodJournalState),
    "404": periodPrivateJson("经期记录不存在", ApiError),
    ...periodCommonErrors,
  },
});

registry.registerPath({
  method: "put",
  path: "/api/v1/period/logs/{date}",
  operationId: "upsertPeriodLog",
  tags: ["生理期记录"],
  summary: "保存或清空指定日期的体感、流量与笔记",
  description: "仅允许在已记经期内设置 flow；当 feelings 为空、flow 为 null 且 note 为空时删除该日日志行。",
  request: {
    params: z.object({ date: z.string().describe(BUSINESS_DATE) }),
    body: { required: true, content: { "application/json": { schema: period.upsertLog } } },
  },
  responses: {
    "200": periodPrivateJson("保存后的生理期状态", PeriodJournalState),
    ...periodCommonErrors,
  },
});

/* ───────────────────────────── 组装输出 ───────────────────────────── */

registry.registerComponent("securitySchemes", "cookieAuth", {
  type: "apiKey",
  in: "cookie",
  name: "better-auth.session_token",
  description: "网页端登录会话 cookie（better-auth 默认名）；写请求还需携带可信 Origin。",
});
registry.registerComponent("securitySchemes", "widgetToken", {
  type: "apiKey",
  in: "header",
  name: "X-Widget-Token",
  description: "仅用于搭子小组件接口。须与有效的原登记会话、账号和设备一致。",
});
registry.registerComponent("securitySchemes", "deletionReceipt", {
  type: "http", scheme: "bearer", description: "仅查询注销进度的随机回执，不能用于登录。",
});
registry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  description: "App 登录（sign-in/email、phone-number/verify 或 apple/native）响应中的 token。",
});

const generator = new OpenApiGeneratorV31(registry.definitions);
const doc = generator.generateDocument({
  openapi: "3.1.0",
  info: {
    title: "BodyTrace API",
    version: "1.0.0",
    description: [
      "BodyTrace（饮食与身体指标记录）业务接口，供网页客户端与移动 App 共用。",
      "本文件由 npm run docs:api 从真实校验 schema 生成，请勿手改；契约以代码为准，背景说明见 docs/BodyTrace_API_Reference.md。",
      "",
      "## 通用约定",
      "",
      "- 业务接口前缀 /api/v1，认证接口前缀 /api/auth（better-auth 托管）。",
      "- 除公开接口、注销回执查询、Apple 签名通知和受限小组件接口外，业务接口需登录：网页走 cookie 会话（写请求还需携带可信 Origin）；App 登录后携带 Authorization: Bearer <token>（登录响应中的 token）。",
      "- 响应 JSON 为 camelCase，业务数据包在语义键里（{ foods }、{ entry } 等）。",
      "- /api/v1 业务错误包含 { error: 说明 }，部分接口附 code，状态码见各接口；404 表示不存在或不属于当前用户，不泄露其存在。",
      "- /api/auth 错误为 { code, message }。",
      "- 业务日期为 YYYY-MM-DD，按 APP_TIMEZONE（默认 Asia/Shanghai）计算今天；记录类接口拒绝未来日期。",
      "- 营养单位：热量 kcal，蛋白质/碳水/脂肪 g；食物库按每 100g 保存，饮食记录按实际克数折算为快照。",
      "",
      "## 在线调试（Try it out）",
      "",
      "1. 先调 POST /api/auth/sign-in/email（或手机号 verify）拿到 token；",
      "2. 点 Authorize 填入 Bearer token；",
      "3. 在顶部 Servers 选择你的应用地址。",
      "",
      "注意：应用当前未开启 CORS，浏览器会拦截跨域 Try it out；同源部署（把本文档放到应用同域静态目录）或用 curl 示例调试。",
    ].join("\n"),
  },
  servers: [
    { url: "http://localhost:3000", description: "本地开发" },
    { url: "https://your-deployment.example.com", description: "你的部署地址（可临时改成任意地址）" },
  ],
  tags: [
    { name: "认证", description: "better-auth 托管的注册 / 登录 / 会话接口，App 从这里获取 Bearer token" },
    { name: "食物库", description: "个人食物库按用户隔离；/reference 为共享只读官方参考库" },
    { name: "饮食记录", description: "保存写入时刻的食物名称与营养快照；改克数按快照等比缩放" },
    { name: "饮食照片", description: "照片独立归属 (userId, date, mealType)，每餐最多 6 张，文件存腾讯云 COS" },
    { name: "汇总与趋势", description: "首页 / 日记共用的当日汇总与最近 N 天趋势" },
    { name: "每日目标", description: "每个用户一行每日营养目标，未设置时使用默认值" },
    { name: "身体指标", description: "体重 kg / 体脂率 % / 血压 mmHg；乐观并发（version）与 requestId 幂等" },
    { name: "补剂记录", description: "个人补剂库（多时段/按星期/按需）与每日服用快照记录，支持批量全服与 requestId 幂等" },
    { name: "力量训练", description: "个人力量训练动作清单、按日期逐组打卡记录、单次总容量/新高对比、自然周复盘与单动作走势" },
    { name: "生理期记录", description: "可选个人生理期起止区间、每日流量、体感和笔记的跨端同步" },
    { name: "个人资料", description: "性别 / 身高 / 体重 / 目标体重，null 表示未填写；含冷静期恢复时间戳" },
    { name: "数据管理", description: "一键清空本人全部业务记录与 7 天冷静期账号注销" },
    { name: "合规与协议", description: "公开免登录的《隐私政策》与《用户协议》结构化内容接口" },
    { name: "AI 知情同意", description: "云端 AI 处理前查询、记录或撤回授权" },
    { name: "会员权益与订阅", description: "权益与配额、兑换、StoreKit 2 交易核验和 Apple 通知" },
    { name: "饭搭子与推送", description: "1 对 1 专属饭搭子邀请绑定、每日饮食共享看板、预设搭子消息与 Apple APNs 设备注册" },
  ],
  security: [{ cookieAuth: [] }, { bearerAuth: [] }],
  externalDocs: {
    description: "完整 API 参考（Markdown）",
    url: "https://github.com/SNTopdsddsad/bodytrace/blob/master/docs/BodyTrace_API_Reference.md",
  },
});

const yaml = "# ⚠️ 本文件由 npm run docs:api 从真实校验 schema 生成，请勿手改。\n" + stringify(doc, { lineWidth: 0, aliasDuplicateObjects: false });
const outPath = join(fileURLToPath(new URL("../docs/openapi.yaml", import.meta.url)));
writeFileSync(outPath, yaml, "utf8");
console.log(`已生成 ${outPath}：${Object.keys(doc.paths ?? {}).length} 个路径`);
// 服务层 schema 会连带引入数据库连接池，空闲句柄会挂住进程，生成完成后直接退出。
process.exit(0);
