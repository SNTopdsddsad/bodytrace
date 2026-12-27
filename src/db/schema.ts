/**
 * 数据库表定义（schema）。
 *
 * Drizzle 的玩法：这里用 TypeScript “描述”数据库里有哪些表和字段，
 * - `drizzle-kit generate` 能据此生成建表 SQL（存到 /drizzle 目录）
 * - 代码里查询结果的类型也自动推导出来，写错字段名会直接报编译错误
 */
import { randomUUID } from "node:crypto";
import type { MacroLike } from "@/lib/nutrition";
import type { PeriodFeeling, PeriodFlow } from "@/lib/period";
import type { SupplementScheduleItem } from "@/lib/supplements";
import type { WorkoutSet } from "@/lib/workouts";
import { sql } from "drizzle-orm";
import {
  mysqlTable,
  mysqlEnum,
  text,
  boolean,
  int,
  double,
  decimal,
  varchar,
  datetime,
  date,
  index,
  unique,
  check,
  foreignKey,
  primaryKey,
  json,
} from "drizzle-orm/mysql-core";

/**
 * better-auth 要求的四张认证表。
 * 字段名与 better-auth 默认 schema 对齐，适配器无需额外映射。
 */
export const user = mysqlTable(
  "bodytrace_user",
  {
    id: varchar("id", { length: 255 }).primaryKey().notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    email: varchar("email", { length: 255 }).notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    phoneNumber: varchar("phone_number", { length: 64 }).unique(),
    phoneNumberVerified: boolean("phone_number_verified").notNull().default(false),
    image: text("image"),
    /** 撤回仍删除授权记录，保留递增序号拒绝先前会话的迟到授权。 */
    aiConsentRevision: int("ai_consent_revision").notNull().default(0),
    deletionRequestedAt: datetime("deletion_requested_at", { mode: "date", fsp: 3 }),
    deletedAt: datetime("deleted_at", { mode: "date", fsp: 3 }),
    deletionRestoredAt: datetime("deletion_restored_at", { mode: "date", fsp: 3 }),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [index("user_deletion_lifecycle_idx").on(t.deletedAt, t.deletionRequestedAt)],
);

/** 只有冷静期内以用户 ID 定位回执。注销或撤销完成后仅凭随机令牌的摘要查询。 */
export const deletionReceipt = mysqlTable("bodytrace_deletion_receipt", {
  digest: varchar("digest", { length: 64 }).primaryKey(),
  userId: varchar("user_id", { length: 255 }),
  status: mysqlEnum("status", ["pending", "processing", "cancelled"]).notNull(),
  effectiveAt: datetime("effective_at", { mode: "date", fsp: 3 }).notNull(),
  expiresAt: datetime("expires_at", { mode: "date", fsp: 3 }).notNull(),
}, (t) => [
  unique("deletion_receipt_user_unique").on(t.userId),
  index("deletion_receipt_expiry_idx").on(t.expiresAt),
]);

/** 独立于用户外键。删除事务中写入，外部服务确认处理后才删除任务。 */
export const accountCleanup = mysqlTable("bodytrace_account_cleanup", {
  id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
  receiptDigest: varchar("receipt_digest", { length: 64 }),
  kind: mysqlEnum("kind", ["cos", "apple"]).notNull(),
  payload: text("payload").notNull(),
  nextAttemptAt: datetime("next_attempt_at", { mode: "date", fsp: 3 }).notNull(),
}, (t) => [
  index("account_cleanup_due_idx").on(t.nextAttemptAt),
  index("account_cleanup_receipt_idx").on(t.receiptDigest),
]);

export const session = mysqlTable("bodytrace_session", {
  id: varchar("id", { length: 255 }).primaryKey().notNull(),
  expiresAt: datetime("expires_at", { mode: "date", fsp: 3 }).notNull(),
  token: varchar("token", { length: 255 }).notNull().unique(),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  userId: varchar("user_id", { length: 255 })
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
});

export const account = mysqlTable("bodytrace_account", {
  id: varchar("id", { length: 255 }).primaryKey().notNull(),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  userId: varchar("user_id", { length: 255 })
    .notNull()
    .references(() => user.id, { onDelete: "cascade" }),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  idToken: text("id_token"),
  accessTokenExpiresAt: datetime("access_token_expires_at", { mode: "date", fsp: 3 }),
  refreshTokenExpiresAt: datetime("refresh_token_expires_at", { mode: "date", fsp: 3 }),
  scope: text("scope"),
  password: text("password"),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
});

export const verification = mysqlTable(
  "bodytrace_verification",
  {
    id: varchar("id", { length: 255 }).primaryKey().notNull(),
    identifier: varchar("identifier", { length: 255 }).notNull(),
    value: text("value").notNull(),
    expiresAt: datetime("expires_at", { mode: "date", fsp: 3 }).notNull(),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

/* ---------------- 业务表 ---------------- */

/** 短信额度跨进程共享；key 为用途或带服务端密钥的摘要，不保存原手机号/IP。 */
export const smsRateLimit = mysqlTable("bodytrace_sms_rate_limit", {
  id: varchar("id", { length: 64 }).primaryKey().notNull(),
  windowStartedAt: datetime("window_started_at", { mode: "date", fsp: 3 }).notNull(),
  count: int("count").notNull().default(0),
  nextAllowedAt: datetime("next_allowed_at", { mode: "date", fsp: 3 }).notNull(),
});

const mealTypes = [
  "breakfast",
  "lunch",
  "dinner",
  "snack",
] as const;

/** 食物库：营养值统一按每 100g 记录，servingGrams 与 servingUnit 定义“一份”的自然量词与克数便于快捷录入。 */
export const food = mysqlTable(
  "bodytrace_food",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 255 }).notNull(),
    brand: varchar("brand", { length: 100 }),
    calories: double("calories").notNull(),
    protein: double("protein").notNull().default(0),
    carbs: double("carbs").notNull().default(0),
    fat: double("fat").notNull().default(0),
    servingGrams: double("serving_grams"),
    servingUnit: varchar("serving_unit", { length: 16 }),
    sodiumMg: double("sodium_mg"),
    dietaryFiber: double("dietary_fiber"),
    sugar: double("sugar"),
    ingredients: varchar("ingredients", { length: 1000 }),
    barcode: varchar("barcode", { length: 32 }),
    isFavorite: boolean("is_favorite").notNull().default(false),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index("food_user_idx").on(t.userId),
    index("food_user_name_brand_idx").on(t.userId, t.name, t.brand),
    index("food_user_barcode_idx").on(t.userId, t.barcode),
    check(
      "food_values_valid",
      sql`
        ${t.calories} >= 0 AND ${t.calories} <= 2000
        AND ${t.protein} >= 0 AND ${t.protein} <= 200
        AND ${t.carbs} >= 0 AND ${t.carbs} <= 200
        AND ${t.fat} >= 0 AND ${t.fat} <= 200
        AND (${t.servingGrams} IS NULL OR (${t.servingGrams} >= 1 AND ${t.servingGrams} <= 5000))
        AND (${t.sodiumMg} IS NULL OR (${t.sodiumMg} >= 0 AND ${t.sodiumMg} <= 100000))
        AND (${t.dietaryFiber} IS NULL OR (${t.dietaryFiber} >= 0 AND ${t.dietaryFiber} <= 100))
        AND (${t.sugar} IS NULL OR (${t.sugar} >= 0 AND ${t.sugar} <= 200))
      `,
    ),
  ],
);

/**
 * 饮食记录：营养值为写入时刻的快照（按实际克数折算），
 * 之后修改/删除食物库不影响历史记录；公共参考库直记使用 referenceCode 关联，不克隆个人库。
 */
export const mealEntry = mysqlTable(
  "bodytrace_meal_entry",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    date: date("date", { mode: "string" }).notNull(),
    mealType: mysqlEnum("meal_type", mealTypes).notNull(),
    /** 同一次记餐的业务时间，独立于写库、重试和照片处理时间。 */
    mealTime: varchar("meal_time", { length: 5 }),
    foodId: varchar("food_id", { length: 36 }).references(() => food.id, { onDelete: "set null" }),
    /** 命中公共食物参考库直记时的 food_code，不往个人库克隆冗余副本。 */
    referenceCode: varchar("reference_code", { length: 32 }),
    name: varchar("name", { length: 255 }).notNull(),
    grams: double("grams").notNull(),
    nutritionBasis: json("nutrition_basis").$type<MacroLike & { grams: number }>(),
    calories: double("calories").notNull(),
    protein: double("protein").notNull().default(0),
    carbs: double("carbs").notNull().default(0),
    fat: double("fat").notNull().default(0),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index("meal_entry_user_date_idx").on(t.userId, t.date),
    index("meal_entry_user_ref_idx").on(t.userId, t.referenceCode),
  ],
);

/** 餐次复用幂等记录：按 (userId, requestId) 防止弱网重试重复写入同一餐。 */
export const mealCopyRequest = mysqlTable(
  "bodytrace_meal_copy_request",
  {
    userId: varchar("user_id", { length: 255 }).notNull(),
    requestId: varchar("request_id", { length: 36 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    entryIds: json("entry_ids").$type<string[]>().notNull(),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.requestId] }),
    foreignKey({
      name: "meal_copy_request_user_fk",
      columns: [t.userId],
      foreignColumns: [user.id],
    }).onDelete("cascade"),
    check("meal_copy_request_entries_valid", sql`JSON_TYPE(${t.entryIds}) = 'ARRAY'`),
  ],
);

/**
 * 饮食照片归属用户、日期与餐次，每餐最多 6 张有效照片。
 * 与食物记录独立。照片表兼容历史身材照分组，清空记录仅处理餐次照片。
 */
export const mealPhoto = mysqlTable(
  "bodytrace_meal_photo",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    date: date("date", { mode: "string" }).notNull(),
    mealType: mysqlEnum("meal_type", [...mealTypes, "body"]).notNull(),
    mealTime: varchar("meal_time", { length: 5 }),
    /** 同一用户的请求编号只能用于同一餐和同一份上传文件。 */
    requestId: varchar("request_id", { length: 36 }),
    contentHash: varchar("content_hash", { length: 64 }),
    /** 保留幂等标记，避免照片删除后旧上传请求将其重新创建。 */
    deletedAt: datetime("deleted_at", { mode: "date", fsp: 3 }),
    /** COS 对象 key（主图） */
    objectKey: varchar("object_key", { length: 512 }).notNull(),
    /** COS 对象 key（列表用缩略图） */
    thumbKey: varchar("thumb_key", { length: 512 }).notNull(),
    mimeType: varchar("mime_type", { length: 64 }).notNull(),
    byteSize: int("byte_size").notNull(),
    width: int("width").notNull(),
    height: int("height").notNull(),
    /** 同一餐内的展示顺序，0 起；删除后不重排 */
    position: int("position").notNull(),
    isCover: boolean("is_cover").notNull().default(false),
    aestheticScore: decimal("aesthetic_score", { precision: 4, scale: 3, mode: "number" }),
    isUtility: boolean("is_utility"),
    isLowQuality: boolean("is_low_quality"),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    unique("meal_photo_meal_position_unique").on(t.userId, t.date, t.mealType, t.position),
    unique("meal_photo_object_unique").on(t.objectKey),
    unique("meal_photo_user_request_unique").on(t.userId, t.requestId),
    index("meal_photo_user_idx").on(t.userId),
  ],
);

/** 每用户一行每日目标，未设置时按代码里的默认值展示。 */
export const dailyGoal = mysqlTable("bodytrace_daily_goal", {
  userId: varchar("user_id", { length: 255 })
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  calories: int("calories").notNull().default(2000),
  protein: int("protein").notNull().default(120),
  carbs: int("carbs").notNull().default(220),
  fat: int("fat").notNull().default(60),
  updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
});

const genders = ["male", "female", "other"] as const;

/**
 * 每用户一行身体数据（个人资料）。字段全部可空：
 * 允许先填一部分，缺项时相关估算（如 BMI）就不展示。
 */
export const userProfile = mysqlTable("bodytrace_user_profile", {
  userId: varchar("user_id", { length: 255 })
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  gender: mysqlEnum("gender", genders),
  heightCm: double("height_cm"),
  weightKg: double("weight_kg"),
  targetWeightKg: double("target_weight_kg"),
  updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
});

/** 身体指标：每条是一项真实测量，血压的两项数值成对保存并标记晨间/夜间。 */
export const measurement = mysqlTable("bodytrace_measurement", {
  id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
  userId: varchar("user_id", { length: 255 }).notNull().references(() => user.id, { onDelete: "cascade" }),
  kind: varchar("kind", { length: 32, enum: ["weight", "bodyFat", "bloodPressure"] }).notNull(),
  date: date("date", { mode: "string" }).notNull(),
  time: varchar("time", { length: 5 }),
  timeZone: varchar("time_zone", { length: 64 }).notNull(),
  value: decimal("value", { precision: 5, scale: 2 }),
  systolic: int("systolic"),
  diastolic: int("diastolic"),
  /** 血压测量时段；旧数据未标记时为 NULL，新血压记录必填。 */
  period: varchar("period", { length: 16, enum: ["morning", "evening"] }),
  note: varchar("note", { length: 500 }),
  requestId: varchar("request_id", { length: 36 }).notNull(),
  version: int("version").notNull().default(1),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  deletedAt: datetime("deleted_at", { mode: "date", fsp: 3 }),
}, t => [
  index("measurement_user_kind_date_idx").on(t.userId, t.kind, t.date),
  unique("measurement_user_request_unique").on(t.userId, t.requestId),
  check("measurement_values_valid", sql`
    (${t.kind} = 'weight' AND ${t.value} IS NOT NULL AND ${t.value} > 0 AND ${t.value} <= 500 AND ${t.systolic} IS NULL AND ${t.diastolic} IS NULL AND ${t.period} IS NULL)
    OR (${t.kind} = 'bodyFat' AND ${t.value} IS NOT NULL AND ${t.value} > 0 AND ${t.value} <= 100 AND ${t.systolic} IS NULL AND ${t.diastolic} IS NULL AND ${t.period} IS NULL)
    OR (${t.kind} = 'bloodPressure' AND ${t.value} IS NULL AND ${t.systolic} IS NOT NULL AND ${t.diastolic} IS NOT NULL AND ${t.systolic} > ${t.diastolic} AND ${t.systolic} <= 400 AND ${t.diastolic} > 0 AND (${t.period} IS NULL OR ${t.period} IN ('morning', 'evening')))
  `),
]);

/** 历史训练表，保留既有快照和迁移记录。 */
export const trainingRecord = mysqlTable("bodytrace_training_record", {
  id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
  userId: varchar("user_id", { length: 255 }).notNull().references(() => user.id, { onDelete: "cascade" }),
  title: varchar("title", { length: 100 }).notNull(),
  date: date("date", { mode: "string" }).notNull(),
  time: varchar("time", { length: 5 }),
  timeZone: varchar("time_zone", { length: 64 }).notNull(),
  mode: varchar("mode", { length: 16, enum: ["live", "manual"] }).notNull(),
  status: varchar("status", { length: 16, enum: ["inProgress", "completed"] }).notNull(),
  startedAt: datetime("started_at", { mode: "date", fsp: 3 }),
  durationMinutes: double("duration_minutes"),
  note: varchar("note", { length: 2000 }),
  items: json("items").notNull(),
  requestId: varchar("request_id", { length: 36 }).notNull(),
  version: int("version").notNull().default(1),
  createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  /** 保留请求编号，阻止删除后重放旧的创建请求。 */
  deletedAt: datetime("deleted_at", { mode: "date", fsp: 3 }),
}, t => [
  index("training_user_date_idx").on(t.userId, t.date),
  index("training_user_status_date_idx").on(t.userId, t.status, t.date),
  unique("training_user_request_unique").on(t.userId, t.requestId),
  check("training_values_valid", sql`
    ${t.version} > 0
    AND ${t.status} IN ('inProgress', 'completed')
    AND ((${t.mode} = 'live' AND ${t.startedAt} IS NOT NULL) OR (${t.mode} = 'manual' AND ${t.startedAt} IS NULL))
    AND (${t.durationMinutes} IS NULL OR ${t.durationMinutes} > 0)
    AND JSON_TYPE(${t.items}) = 'ARRAY'
    AND JSON_LENGTH(${t.items}) <= 50
  `),
]);

/* ---------------- 饮食计划（历史表） ---------------- */

/**
 * 历史表：饮食计划功能已取消，应用代码不再读写这三张表。
 * 表定义与已有数据保留；不要删除这里的定义，否则会生成删表迁移。
 */
export const dietPlan = mysqlTable(
  "bodytrace_diet_plan",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    startDate: date("start_date", { mode: "string" }).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [unique("diet_plan_user_unique").on(t.userId)],
);

/** 计划里一周七天的目标：weekday 0=周一 … 6=周日，每行只属于那一天。 */
export const dietPlanDay = mysqlTable(
  "bodytrace_diet_plan_day",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    planId: varchar("plan_id", { length: 36 })
      .notNull()
      .references(() => dietPlan.id, { onDelete: "cascade" }),
    weekday: int("weekday").notNull(),
    calories: int("calories").notNull(),
    protein: int("protein").notNull(),
    carbs: int("carbs").notNull(),
    fat: int("fat").notNull(),
  },
  (t) => [unique("diet_plan_day_plan_weekday_unique").on(t.planId, t.weekday)],
);

/**
 * 计划里某天某一餐的具体食物：只存食物引用、名称和克数，不存营养快照。
 * 营养按食物库当前值实时折算（Q2A）；食物被删则 foodId 置空，
 * name 与 grams 保留作为展示兜底，营养由服务层返回 null。
 */
export const dietPlanItem = mysqlTable(
  "bodytrace_diet_plan_item",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    planId: varchar("plan_id", { length: 36 })
      .notNull()
      .references(() => dietPlan.id, { onDelete: "cascade" }),
    /** 0=周一 … 6=周日 */
    weekday: int("weekday").notNull(),
    mealType: mysqlEnum("meal_type", mealTypes).notNull(),
    foodId: varchar("food_id", { length: 36 }).references(() => food.id, { onDelete: "set null" }),
    /** 写入时的食物名，食物被删后仍用于展示 */
    name: varchar("name", { length: 255 }).notNull(),
    grams: double("grams").notNull(),
    /**
     * 同一 weekday + mealType 内的显示顺序，由服务端按提交数组顺序赋值（0 起）。
     * created_at 在同一条多行 INSERT 里取值相同，不能用来稳定排序。
     */
    position: int("position").notNull().default(0),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [index("diet_plan_item_plan_weekday_idx").on(t.planId, t.weekday)],
);

export const foodReferenceSources = ["cfcd", "curated", "community"] as const;
export const foodCaptureSources = ["nutrition_table", "ingredients_estimate", "manual"] as const;
export const foodSubmissionStatuses = ["pending", "approved", "rejected"] as const;

/**
 * 食物参考库：包含官方《中国食物成分表（标准版第6版）》1677 种食物、精选条目与经人工审核入库的社区食物。
 * 全体用户共享、只读；支持 POST /api/v1/meals 传 referenceCode 直接记餐，不再污染个人食物库。
 */
export const foodReference = mysqlTable(
  "bodytrace_food_reference",
  {
    id: int("id").primaryKey().autoincrement(),
    foodCode: varchar("food_code", { length: 32 }).notNull().unique(),
    name: varchar("name", { length: 255 }).notNull(),
    aliases: varchar("aliases", { length: 255 }),
    englishName: text("english_name"),
    category: text("category"),
    /** 以下营养值均为每 100g 可食部 */
    calories: double("calories"),
    protein: double("protein"),
    carbs: double("carbs"),
    fat: double("fat"),
    dietaryFiber: double("dietary_fiber"),
    sodiumMg: double("sodium_mg"),
    sugar: double("sugar"),
    servingGrams: double("serving_grams"),
    servingUnit: varchar("serving_unit", { length: 16 }),
    barcode: varchar("barcode", { length: 32 }),
    source: mysqlEnum("source", foodReferenceSources).notNull().default("cfcd"),
    searchBoost: int("search_boost").notNull().default(0),
    edible: double("edible"),
  },
  (t) => [
    index("food_reference_name_idx").on(t.name),
    index("food_reference_barcode_idx").on(t.barcode),
  ],
);

/**
 * 历史众包食物候选池。个人食物保存不再写入此表。
 * 已有候选仍可由管理员审核后发布到公共参考库。
 */
export const foodSubmission = mysqlTable(
  "bodytrace_food_submission",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    /** 归一化聚合键：优先取 "barcode:<ean>"，无条码时取 "bn:<lower(brand)>|<lower(name)>" */
    dedupeKey: varchar("dedupe_key", { length: 191 }).notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    brand: varchar("brand", { length: 100 }),
    barcode: varchar("barcode", { length: 32 }),
    calories: double("calories").notNull(),
    protein: double("protein").notNull().default(0),
    carbs: double("carbs").notNull().default(0),
    fat: double("fat").notNull().default(0),
    sodiumMg: double("sodium_mg"),
    dietaryFiber: double("dietary_fiber"),
    sugar: double("sugar"),
    servingGrams: double("serving_grams"),
    servingUnit: varchar("serving_unit", { length: 16 }),
    ingredients: varchar("ingredients", { length: 1000 }),
    captureSource: mysqlEnum("capture_source", foodCaptureSources).notNull(),
    submitCount: int("submit_count").notNull().default(1),
    status: mysqlEnum("status", foodSubmissionStatuses).notNull().default("pending"),
    publishedFoodCode: varchar("published_food_code", { length: 32 }),
    reviewedAt: datetime("reviewed_at", { mode: "date", fsp: 3 }),
    reviewNote: varchar("review_note", { length: 255 }),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    unique("food_sub_dedupe_key_unique").on(t.dedupeKey),
    index("food_sub_status_hot_idx").on(t.status, t.submitCount, t.updatedAt),
    index("food_sub_barcode_idx").on(t.barcode),
    check(
      "food_submission_values_valid",
      sql`
        ${t.calories} >= 0 AND ${t.calories} <= 2000
        AND ${t.protein} >= 0 AND ${t.protein} <= 200
        AND ${t.carbs} >= 0 AND ${t.carbs} <= 200
        AND ${t.fat} >= 0 AND ${t.fat} <= 200
        AND ${t.submitCount} >= 1
        AND (${t.servingGrams} IS NULL OR (${t.servingGrams} >= 1 AND ${t.servingGrams} <= 5000))
        AND (${t.sodiumMg} IS NULL OR (${t.sodiumMg} >= 0 AND ${t.sodiumMg} <= 100000))
      `,
    ),
  ],
);

export const supplement = mysqlTable(
  "bodytrace_supplement",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 100 }).notNull(),
    defaultQuantity: decimal("default_quantity", { precision: 6, scale: 2 }).notNull(),
    unit: varchar("unit", { length: 24 }).notNull(),
    /** 可选单份规格文本（如 "1000mg" 或 "D3 2000IU + K2 100mcg"），不参与成分叠加计算。 */
    spec: varchar("spec", { length: 100 }),
    mode: varchar("mode", { length: 16, enum: ["scheduled", "asNeeded"] }).notNull(),
    status: varchar("status", { length: 16, enum: ["active", "paused"] }).notNull().default("active"),
    /** 常规计划的每日多时段配置；按需常备为空数组 []。 */
    schedule: json("schedule").$type<SupplementScheduleItem[]>().notNull(),
    /** null 表示每天；数组元素 0=周一 … 6=周日。 */
    weekdays: json("weekdays").$type<number[] | null>(),
    note: varchar("note", { length: 255 }),
    /** 补剂建档的业务日期（YYYY-MM-DD），点阵在该日期之前展示为“未开始”。 */
    startDate: date("start_date", { mode: "string" }).notNull(),
    sortOrder: int("sort_order").notNull().default(0),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index("supplement_user_idx").on(t.userId, t.status, t.sortOrder),
    check(
      "supplement_values_valid",
      sql`
        ${t.defaultQuantity} > 0 AND ${t.defaultQuantity} <= 100
        AND ${t.mode} IN ('scheduled', 'asNeeded')
        AND ${t.status} IN ('active', 'paused')
        AND JSON_TYPE(${t.schedule}) = 'ARRAY'
      `,
    ),
  ],
);

/**
 * 每日补剂服用记录：保存写入时刻的名称、数量、单位与规格快照；
 * 之后修改/暂停/删除补剂库条目不影响历史记录。
 */
export const supplementIntake = mysqlTable(
  "bodytrace_supplement_intake",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    supplementId: varchar("supplement_id", { length: 36 }),
    date: date("date", { mode: "string" }).notNull(),
    slot: varchar("slot", {
      length: 24,
      enum: ["morningEmpty", "breakfast", "lunch", "dinner", "workout", "bedtime", "anytime"],
    }).notNull(),
    takenTime: varchar("taken_time", { length: 5 }),
    timeZone: varchar("time_zone", { length: 64 }).notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    quantity: decimal("quantity", { precision: 6, scale: 2 }).notNull(),
    unit: varchar("unit", { length: 24 }).notNull(),
    spec: varchar("spec", { length: 100 }),
    note: varchar("note", { length: 300 }),
    isAdhoc: boolean("is_adhoc").notNull().default(false),
    requestId: varchar("request_id", { length: 36 }).notNull(),
    version: int("version").notNull().default(1),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    /** 保留请求编号，阻止删除后重放旧的新增请求。 */
    deletedAt: datetime("deleted_at", { mode: "date", fsp: 3 }),
  },
  (t) => [
    foreignKey({
      columns: [t.supplementId],
      foreignColumns: [supplement.id],
      name: "supplement_intake_supplement_fk",
    }).onDelete("set null"),
    unique("supplement_intake_user_request_unique").on(t.userId, t.requestId),
    index("supplement_intake_user_date_idx").on(t.userId, t.date),
    index("supplement_intake_user_supplement_date_idx").on(t.userId, t.supplementId, t.date),
    check(
      "supplement_intake_values_valid",
      sql`
        ${t.quantity} > 0 AND ${t.quantity} <= 100
        AND ${t.version} > 0
        AND ${t.slot} IN ('morningEmpty', 'breakfast', 'lunch', 'dinner', 'workout', 'bedtime', 'anytime')
      `,
    ),
  ],
);

/** 建库请求与补剂分别保存；删除补剂后，迟到的重试仍可识别。 */
export const supplementCreateRequest = mysqlTable(
  "bodytrace_supplement_create_request",
  {
    userId: varchar("user_id", { length: 255 }).notNull(),
    requestId: varchar("request_id", { length: 36 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    supplementId: varchar("supplement_id", { length: 36 }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.requestId] }),
    foreignKey({ name: "supplement_request_user_fk", columns: [t.userId], foreignColumns: [user.id] }).onDelete("cascade"),
    foreignKey({ name: "supplement_request_supplement_fk", columns: [t.supplementId], foreignColumns: [supplement.id] }).onDelete("set null"),
  ],
);

/* ---------------- 运动训练动作打卡与对比 ---------------- */

/** 个人运动训练项目清单（支持按组次力量与按时长训练）；归档或删除不影响历史打卡快照。 */
export const workoutExercise = mysqlTable(
  "bodytrace_workout_exercise",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 100 }).notNull(),
    note: varchar("note", { length: 255 }),
    mode: varchar("mode", { length: 16, enum: ["sets", "duration"] }).notNull().default("sets"),
    status: varchar("status", { length: 16, enum: ["active", "archived"] }).notNull().default("active"),
    sortOrder: int("sort_order").notNull().default(0),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index("workout_exercise_user_idx").on(t.userId, t.status, t.sortOrder),
    check("workout_exercise_status_valid", sql`${t.status} IN ('active', 'archived')`),
    check("workout_exercise_mode_valid", sql`${t.mode} IN ('sets', 'duration')`),
  ],
);

/** 动作新建幂等记录；删除动作后迟到的同编号重试仍可识别。 */
export const workoutExerciseCreateRequest = mysqlTable(
  "bodytrace_workout_exercise_create_request",
  {
    userId: varchar("user_id", { length: 255 }).notNull(),
    requestId: varchar("request_id", { length: 36 }).notNull(),
    payloadHash: varchar("payload_hash", { length: 64 }).notNull(),
    exerciseId: varchar("exercise_id", { length: 36 }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.requestId] }),
    foreignKey({
      name: "workout_exercise_req_user_fk",
      columns: [t.userId],
      foreignColumns: [user.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "workout_exercise_req_exercise_fk",
      columns: [t.exerciseId],
      foreignColumns: [workoutExercise.id],
    }).onDelete("set null"),
  ],
);

/**
 * 力量训练按动作打卡记录：同一动作同一业务日期最多一条有效记录（在用户行锁事务内保障）；
 * 保留动作名快照，删除动作后历史数据仍可读、可编辑、可删除。
 */
export const workoutLog = mysqlTable(
  "bodytrace_workout_log",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    exerciseId: varchar("exercise_id", { length: 36 }),
    date: date("date", { mode: "string" }).notNull(),
    /** 保留原动作编号，删除动作后仍可按同一序列复算历史。旧孤立快照可能为空。 */
    seriesId: varchar("series_id", { length: 36 }),
    /** 首次创建的规范化载荷摘要。迁移前的记录可能为空。 */
    createPayloadHash: varchar("create_payload_hash", { length: 64 }),
    timeZone: varchar("time_zone", { length: 64 }).notNull(),
    exerciseName: varchar("exercise_name", { length: 100 }).notNull(),
    mode: varchar("mode", { length: 16, enum: ["sets", "duration"] }).notNull().default("sets"),
    sets: json("sets").$type<WorkoutSet[]>().notNull(),
    setCount: int("set_count").notNull(),
    totalReps: int("total_reps").notNull(),
    maxWeightKg: decimal("max_weight_kg", { precision: 7, scale: 2 }).notNull(),
    totalVolumeKg: decimal("total_volume_kg", { precision: 12, scale: 2 }).notNull(),
    durationMinutes: int("duration_minutes"),
    intensity: varchar("intensity", { length: 16, enum: ["easy", "moderate", "hard"] }),
    caloriesKcal: int("calories_kcal"),
    note: varchar("note", { length: 300 }),
    requestId: varchar("request_id", { length: 36 }).notNull(),
    version: int("version").notNull().default(1),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull().default(sql`CURRENT_TIMESTAMP(3)`),
    /** 保留请求编号，阻止删除后重放旧的新增请求。 */
    deletedAt: datetime("deleted_at", { mode: "date", fsp: 3 }),
  },
  (t) => [
    foreignKey({
      name: "workout_log_exercise_fk",
      columns: [t.exerciseId],
      foreignColumns: [workoutExercise.id],
    }).onDelete("set null"),
    unique("workout_log_user_request_unique").on(t.userId, t.requestId),
    index("workout_log_user_date_idx").on(t.userId, t.date),
    index("workout_log_user_exercise_date_idx").on(t.userId, t.exerciseId, t.date),
    index("workout_log_user_series_date_idx").on(t.userId, t.seriesId, t.date),
    check(
      "workout_log_values_valid",
      sql`
        ${t.version} > 0
        AND (${t.caloriesKcal} IS NULL OR (${t.caloriesKcal} >= 1 AND ${t.caloriesKcal} <= 5000))
        AND JSON_TYPE(${t.sets}) = 'ARRAY'
        AND (
          (
            ${t.mode} = 'sets'
            AND ${t.durationMinutes} IS NULL
            AND ${t.intensity} IS NULL
            AND ${t.setCount} >= 1 AND ${t.setCount} <= 30
            AND ${t.totalReps} >= 1
            AND ${t.maxWeightKg} >= 0 AND ${t.maxWeightKg} <= 1000
            AND ${t.totalVolumeKg} >= 0
            AND JSON_LENGTH(${t.sets}) >= 1
            AND JSON_LENGTH(${t.sets}) <= 30
          )
          OR
          (
            ${t.mode} = 'duration'
            AND ${t.durationMinutes} >= 1 AND ${t.durationMinutes} <= 600
            AND (${t.intensity} IS NULL OR ${t.intensity} IN ('easy', 'moderate', 'hard'))
            AND ${t.setCount} = 0
            AND ${t.totalReps} = 0
            AND ${t.maxWeightKg} = 0
            AND ${t.totalVolumeKg} = 0
            AND JSON_LENGTH(${t.sets}) = 0
          )
        )
      `,
    ),
  ],
);

export const buddyLinkStatuses = ["active", "unbound"] as const;
export const buddyNudgePresetKeys = [
  "remind_meal",
  "share_photo",
  "remind_supplement",
  "cheer",
] as const;
export const devicePlatforms = ["ios", "android"] as const;
export const apnsEnvironments = ["sandbox", "production"] as const;

/** 饭搭子 6 位绑定邀请码（24 小时有效，创建新码自动作废旧未用码）。 */
export const buddyInvite = mysqlTable(
  "bodytrace_buddy_invite",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    creatorUserId: varchar("creator_user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    code: varchar("code", { length: 6 }).notNull(),
    expiresAt: datetime("expires_at", { mode: "date", fsp: 3 }).notNull(),
    usedByUserId: varchar("used_by_user_id", { length: 255 }).references(
      () => user.id,
      { onDelete: "set null" },
    ),
    usedAt: datetime("used_at", { mode: "date", fsp: 3 }),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    unique("buddy_invite_code_unique").on(t.code),
    index("buddy_invite_creator_idx").on(t.creatorUserId),
  ],
);

/** 1 对 1 饭搭子绑定关系主表（规范化 userAId < userBId，保留历史解绑审计）。 */
export const buddyLink = mysqlTable(
  "bodytrace_buddy_link",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    userAId: varchar("user_a_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    userBId: varchar("user_b_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    status: mysqlEnum("status", buddyLinkStatuses).notNull().default("active"),
    unboundByUserId: varchar("unbound_by_user_id", { length: 255 }).references(
      () => user.id,
      { onDelete: "set null" },
    ),
    unboundAt: datetime("unbound_at", { mode: "date", fsp: 3 }),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index("buddy_link_user_a_status_idx").on(t.userAId, t.status),
    index("buddy_link_user_b_status_idx").on(t.userBId, t.status),
  ],
);

/**
 * 当前生效的 1 对 1 饭搭子成员表：以 userId 为主键从数据库层强约束单人仅可绑定一位搭子，
 * 同时承载本人的共享隐私偏好（是否共享餐照缩略图、是否共享具体热量数值）。
 */
export const buddyMember = mysqlTable(
  "bodytrace_buddy_member",
  {
    userId: varchar("user_id", { length: 255 })
      .primaryKey()
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    linkId: varchar("link_id", { length: 36 })
      .notNull()
      .references(() => buddyLink.id, { onDelete: "cascade" }),
    buddyUserId: varchar("buddy_user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    sharePhotos: boolean("share_photos").notNull().default(true),
    shareCalories: boolean("share_calories").notNull().default(true),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    index("buddy_member_link_idx").on(t.linkId),
    index("buddy_member_buddy_idx").on(t.buddyUserId),
  ],
);

/** 饭搭子温和提醒打卡记录（仅存服务端白名单预设语，防自由文本滥用并支持 15 分钟冷却与每日限频）。 */
export const buddyNudge = mysqlTable(
  "bodytrace_buddy_nudge",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    linkId: varchar("link_id", { length: 36 })
      .notNull()
      .references(() => buddyLink.id, { onDelete: "cascade" }),
    senderUserId: varchar("sender_user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    receiverUserId: varchar("receiver_user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    presetKey: mysqlEnum("preset_key", buddyNudgePresetKeys).notNull(),
    message: varchar("message", { length: 120 }).notNull(),
    bizDate: date("biz_date", { mode: "string" }).notNull(),
    requestId: varchar("request_id", { length: 36 }),
    readAt: datetime("read_at", { mode: "date", fsp: 3 }),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    unique("buddy_nudge_sender_request_unique").on(t.senderUserId, t.requestId),
    index("buddy_nudge_link_sender_created_idx").on(t.linkId, t.senderUserId, t.createdAt),
    index("buddy_nudge_link_date_created_idx").on(t.linkId, t.bizDate, t.createdAt),
    index("buddy_nudge_receiver_read_created_idx").on(t.receiverUserId, t.readAt, t.createdAt),
  ],
);

/** 移动端设备 APNs 推送令牌与受限小组件同步令牌（仅存 SHA-256 摘要，登出/注销即吊销）。 */
export const deviceToken = mysqlTable(
  "bodytrace_device_token",
  {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    /** 历史登记留空，需用有效会话重新登记。会话删除后同时回收推送及桌面授权。 */
    sessionId: varchar("session_id", { length: 255 }).references(() => session.id, { onDelete: "cascade" }),
    deviceId: varchar("device_id", { length: 128 }).notNull(),
    platform: mysqlEnum("platform", devicePlatforms).notNull().default("ios"),
    apnsToken: varchar("apns_token", { length: 255 }),
    apnsEnvironment: mysqlEnum("apns_environment", apnsEnvironments)
      .notNull()
      .default("production"),
    widgetTokenHash: varchar("widget_token_hash", { length: 64 }),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    unique("device_token_user_device_unique").on(t.userId, t.deviceId),
    unique("device_token_widget_hash_unique").on(t.widgetTokenHash),
    index("device_token_user_idx").on(t.userId),
    index("device_token_apns_idx").on(t.apnsToken),
  ],
);

export type Food = typeof food.$inferSelect;
export type FoodReferenceRow = typeof foodReference.$inferSelect;
export type FoodSubmissionRow = typeof foodSubmission.$inferSelect;
export type MealEntry = Omit<typeof mealEntry.$inferSelect, "nutritionBasis">;
export type DailyGoal = typeof dailyGoal.$inferSelect;
export type DietPlanItem = typeof dietPlanItem.$inferSelect;
export type UserProfile = typeof userProfile.$inferSelect;
export type SupplementRow = typeof supplement.$inferSelect;
export type SupplementIntakeRow = typeof supplementIntake.$inferSelect;
export type WorkoutExerciseRow = typeof workoutExercise.$inferSelect;
export type WorkoutLogRow = typeof workoutLog.$inferSelect;
export type BuddyInviteRow = typeof buddyInvite.$inferSelect;
export type BuddyLinkRow = typeof buddyLink.$inferSelect;
export type BuddyMemberRow = typeof buddyMember.$inferSelect;
export type BuddyNudgeRow = typeof buddyNudge.$inferSelect;
export type DeviceTokenRow = typeof deviceToken.$inferSelect;

/* ---------------- 云端托管 AI 知情同意与 BodyTrace Pro 会员权益底座 ---------------- */

/** 用户同意云端 AI 匿名处理告知记录（满足 Apple Guideline 5.1.2(i)），跨设备同步。 */
export const aiConsent = mysqlTable("bodytrace_ai_consent", {
  userId: varchar("user_id", { length: 255 })
    .primaryKey()
    .references(() => user.id, { onDelete: "cascade" }),
  version: int("version").notNull().default(1),
  grantedAt: datetime("granted_at", { mode: "date", fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`),
});

export const entitlementPlans = ["free", "pro_monthly", "pro_yearly", "pro_lifetime"] as const;
export const promoGrantPlans = ["pro_monthly", "pro_yearly", "pro_lifetime"] as const;
export const entitlementStatuses = [
  "none",
  "trialing",
  "active",
  "grace_period",
  "expired",
  "revoked",
] as const;
export const entitlementSources = [
  "app_store",
  "wechat",
  "alipay",
  "promo_code",
  "admin_grant",
] as const;

export const appleStoreEnvironments = ["Production", "Sandbox"] as const;

/** 保留主账本的历史环境锁。正式库另用独立沙盒表接收审核与 TestFlight 交易。 */
export const appleStoreLedger = mysqlTable(
  "bodytrace_apple_store_ledger",
  {
    id: int("id").primaryKey(),
    environment: mysqlEnum("environment", appleStoreEnvironments).notNull(),
  },
  (t) => [
    check("apple_store_ledger_singleton", sql`${t.id} = 1`),
    unique("apple_store_ledger_environment_unique").on(t.environment),
  ],
);

/** 旧版仅有权益快照，没有可迁移的 Apple 签名交易。只保存核验所需的去关联字段。 */
export const detachedApplePurchase = mysqlTable("bodytrace_detached_apple_purchase", {
  ledger: mysqlEnum("ledger", ["primary", "sandbox"]).notNull(),
  originalTransactionId: varchar("original_transaction_id", { length: 191 }).notNull(),
  appAccountToken: varchar("app_account_token", { length: 36 }).notNull(),
  detachedAt: datetime("detached_at", { mode: "date", fsp: 3 }).notNull(),
  plan: mysqlEnum("plan", entitlementPlans).notNull(),
  status: mysqlEnum("status", entitlementStatuses).notNull(),
  currentPeriodEnd: datetime("current_period_end", { mode: "date", fsp: 3 }),
  updatedAt: datetime("updated_at", { mode: "date", fsp: 3 }).notNull(),
}, t => [primaryKey({ name: "detached_apple_pk", columns: [t.ledger, t.originalTransactionId] })]);

/** 独立保存每条原始交易链，切换计划或收到尚未认领的通知时仍保留归属及事件顺序。 */
function appleSubscriptionColumns() {
  return {
    originalTransactionId: varchar("original_transaction_id", { length: 191 }).primaryKey(),
    userId: varchar("user_id", { length: 255 }).references(() => user.id, { onDelete: "set null" }),
    environment: mysqlEnum("environment", appleStoreEnvironments).notNull(),
    /** 仅在原用户彻底删除时设置，区分从未认领的通知。后续续费、退款不覆盖。 */
    detachedAt: datetime("detached_at", { mode: "date", fsp: 3 }),
    appAccountToken: varchar("app_account_token", { length: 36 }).notNull(),
    transactionId: varchar("transaction_id", { length: 191 }).notNull(),
    plan: mysqlEnum("plan", entitlementPlans).notNull(),
    status: mysqlEnum("status", entitlementStatuses).notNull(),
    purchaseDate: datetime("purchase_date", { mode: "date", fsp: 3 }).notNull(),
    expiresDate: datetime("expires_date", { mode: "date", fsp: 3 }),
    currentPeriodEnd: datetime("current_period_end", { mode: "date", fsp: 3 }),
    revocationDate: datetime("revocation_date", { mode: "date", fsp: 3 }),
    signedDate: datetime("signed_date", { mode: "date", fsp: 3 }).notNull(),
    renewalSignedDate: datetime("renewal_signed_date", { mode: "date", fsp: 3 }),
    autoRenew: boolean("auto_renew").notNull().default(false),
  };
}

export const appleSubscription = mysqlTable(
  "bodytrace_apple_subscription",
  appleSubscriptionColumns(),
  (t) => [
    foreignKey({
      name: "apple_subscription_environment_fk",
      columns: [t.environment],
      foreignColumns: [appleStoreLedger.environment],
    }),
    unique("apple_subscription_tx_unique").on(t.transactionId),
    index("apple_subscription_user_idx").on(t.userId),
  ],
);

export const sandboxAppleSubscription = mysqlTable(
  "bodytrace_sandbox_apple_subscription",
  { ...appleSubscriptionColumns(), userId: varchar("user_id", { length: 255 }) },
  (t) => [
    foreignKey({ name: "sandbox_apple_user_fk", columns: [t.userId], foreignColumns: [user.id] }).onDelete("set null"),
    check("sandbox_apple_environment", sql`${t.environment} = 'Sandbox'`),
    unique("sandbox_apple_subscription_tx_unique").on(t.transactionId),
    index("sandbox_apple_subscription_user_idx").on(t.userId),
  ],
);

export type AppleSubscriptionRow = typeof appleSubscription.$inferSelect;

/** 用户当前会员权益 1:1 极速鉴权快照表（解耦具体支付渠道）。 */
function userEntitlementColumns() {
  return {
    userId: varchar("user_id", { length: 255 })
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    plan: mysqlEnum("plan", entitlementPlans).notNull().default("free"),
    status: mysqlEnum("status", entitlementStatuses).notNull().default("none"),
    source: mysqlEnum("source", entitlementSources),
    /** 外部订阅主标识（如 Apple originalTransactionId），防单份订阅绑定多账号刷额度。 */
    externalSubId: varchar("external_sub_id", { length: 191 }),
    trialUsedAt: datetime("trial_used_at", { mode: "date", fsp: 3 }),
    currentPeriodEnd: datetime("current_period_end", { mode: "date", fsp: 3 }),
    autoRenew: boolean("auto_renew").notNull().default(false),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  };
}

export const userEntitlement = mysqlTable(
  "bodytrace_user_entitlement",
  userEntitlementColumns(),
  (t) => [unique("user_entitlement_ext_sub_unique").on(t.externalSubId)],
);

export const sandboxUserEntitlement = mysqlTable(
  "bodytrace_sandbox_user_entitlement",
  userEntitlementColumns(),
  (t) => [unique("sandbox_user_entitlement_ext_sub_unique").on(t.externalSubId)],
);

/** 订阅交易、Webhook 与兑换码核销幂等审计账本（externalEventId 全局唯一防重放）。 */
function subscriptionEventColumns() {
  return {
    id: varchar("id", { length: 36 }).primaryKey().$defaultFn(randomUUID),
    userId: varchar("user_id", { length: 255 }).references(() => user.id, {
      onDelete: "set null",
    }),
    source: mysqlEnum("source", entitlementSources).notNull(),
    externalEventId: varchar("external_event_id", { length: 191 }).notNull(),
    eventType: varchar("event_type", { length: 64 }).notNull(),
    rawSummary: json("raw_summary").$type<Record<string, unknown> | null>(),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  };
}

export const subscriptionEvent = mysqlTable(
  "bodytrace_subscription_event",
  subscriptionEventColumns(),
  (t) => [
    unique("sub_event_external_id_unique").on(t.externalEventId),
    index("sub_event_user_created_idx").on(t.userId, t.createdAt),
  ],
);

export const sandboxSubscriptionEvent = mysqlTable(
  "bodytrace_sandbox_subscription_event",
  { ...subscriptionEventColumns(), userId: varchar("user_id", { length: 255 }) },
  (t) => [
    foreignKey({ name: "sandbox_event_user_fk", columns: [t.userId], foreignColumns: [user.id] }).onDelete("set null"),
    unique("sandbox_sub_event_external_id_unique").on(t.externalEventId),
    index("sandbox_sub_event_user_created_idx").on(t.userId, t.createdAt),
  ],
);

/** BodyTrace Pro 兑换码表（支持内测联调、早期种子用户与博主发放）。 */
export const promoCode = mysqlTable(
  "bodytrace_promo_code",
  {
    code: varchar("code", { length: 64 }).primaryKey(),
    grantPlan: mysqlEnum("grant_plan", promoGrantPlans).notNull(),
    durationDays: int("duration_days"),
    maxRedemptions: int("max_redemptions").notNull().default(1),
    redeemedCount: int("redeemed_count").notNull().default(0),
    expiresAt: datetime("expires_at", { mode: "date", fsp: 3 }),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    check(
      "promo_code_values_valid",
      sql`
        ${t.maxRedemptions} >= 1
        AND ${t.redeemedCount} >= 0
        AND ${t.redeemedCount} <= ${t.maxRedemptions}
        AND (${t.grantPlan} = 'pro_lifetime' OR (${t.durationDays} IS NOT NULL AND ${t.durationDays} > 0))
      `,
    ),
  ],
);

export type AiConsentRow = typeof aiConsent.$inferSelect;
export type UserEntitlementRow = typeof userEntitlement.$inferSelect;
export type SubscriptionEventRow = typeof subscriptionEvent.$inferSelect;
export type PromoCodeRow = typeof promoCode.$inferSelect;

/**
 * 云端托管 AI 运行时动态配置单行表（固定主键 id = 'default'）：
 * - 支持后台管理系统热更新全局熔断开关、视觉/文本模型地址与名称、思考/联网开关及 Free/Pro 动态配额；
 * - API Key 仅以 AES-256-GCM 密文（v1:<ivHex>:<tagHex>:<cipherHex>）落库，绝不明文持久化。
 */
export const aiRuntimeConfig = mysqlTable(
  "bodytrace_ai_runtime_config",
  {
    id: varchar("id", { length: 32 }).primaryKey().notNull(),
    aiEnabled: boolean("ai_enabled").notNull().default(true),
    visionBaseUrl: varchar("vision_base_url", { length: 512 }),
    visionApiKeyCipher: text("vision_api_key_cipher"),
    visionModel: varchar("vision_model", { length: 128 }),
    proVisionModel: varchar("pro_vision_model", { length: 128 }),
    visionEnableThinking: boolean("vision_enable_thinking").notNull().default(false),
    textBaseUrl: varchar("text_base_url", { length: 512 }),
    textApiKeyCipher: text("text_api_key_cipher"),
    textModel: varchar("text_model", { length: 128 }),
    proTextModel: varchar("pro_text_model", { length: 128 }),
    enableWebSearch: boolean("enable_web_search").notNull().default(true),
    freeDailyVisionLimit: int("free_daily_vision_limit"),
    freeDailyTextLimit: int("free_daily_text_limit"),
    proDailyVisionLimit: int("pro_daily_vision_limit"),
    proDailyTextLimit: int("pro_daily_text_limit"),
    perMinuteLimit: int("per_minute_limit"),
    updatedBy: varchar("updated_by", { length: 255 }),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    check(
      "ai_runtime_config_limits_valid",
      sql`
        (${t.freeDailyVisionLimit} IS NULL OR (${t.freeDailyVisionLimit} >= 1 AND ${t.freeDailyVisionLimit} <= 100000))
        AND (${t.freeDailyTextLimit} IS NULL OR (${t.freeDailyTextLimit} >= 1 AND ${t.freeDailyTextLimit} <= 100000))
        AND (${t.proDailyVisionLimit} IS NULL OR (${t.proDailyVisionLimit} >= 1 AND ${t.proDailyVisionLimit} <= 100000))
        AND (${t.proDailyTextLimit} IS NULL OR (${t.proDailyTextLimit} >= 1 AND ${t.proDailyTextLimit} <= 100000))
        AND (${t.perMinuteLimit} IS NULL OR (${t.perMinuteLimit} >= 1 AND ${t.perMinuteLimit} <= 10000))
      `,
    ),
  ],
);

export type AiRuntimeConfigRow = typeof aiRuntimeConfig.$inferSelect;

/** 每次主动授权生成新编号。关闭、清空或注销后，旧批次不能恢复历史记录。 */
export const energyConsent = mysqlTable("bodytrace_energy_consent", {
  userId: varchar("user_id", { length: 255 }).primaryKey().references(() => user.id, { onDelete: "cascade" }),
  syncId: varchar("sync_id", { length: 36 }),
  revision: int("revision").notNull(),
  version: int("version").notNull(),
  grantedAt: datetime("granted_at", { mode: "date", fsp: 3 }),
});

/** 上海业务日的健康汇总。摄入来自饮食快照，按查询时的最新记录计算差值。 */
export const dailyEnergy = mysqlTable(
  "bodytrace_daily_energy",
  {
    userId: varchar("user_id", { length: 255 }).notNull().references(() => user.id, { onDelete: "cascade" }),
    date: date("date", { mode: "string" }).notNull(),
    activeKcal: int("active_kcal"),
    basalKcal: int("basal_kcal"),
    estimatedBmr: int("estimated_bmr"),
    steps: int("steps"),
    syncedAt: datetime("synced_at", { mode: "date", fsp: 3 }).notNull(),
    lastCompleteAt: datetime("last_complete_at", { mode: "date", fsp: 3 }),
    finalized: boolean("finalized").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.date] })],
);

/* ---------------- 生理期云同步记录 ---------------- */

/** 每用户一行生理期开关与乐观锁版本号；清空或删除时递增 revision 防止旧请求复活数据。 */
export const periodProfile = mysqlTable(
  "bodytrace_period_profile",
  {
    userId: varchar("user_id", { length: 255 })
      .primaryKey()
      .references(() => user.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    revision: int("revision").notNull().default(0),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [check("period_profile_revision_valid", sql`${t.revision} >= 0`)],
);

/** 经期起止区间（上海业务日，首末两天均包含，endDate 为空表示进行中至今天）。 */
export const periodEntry = mysqlTable(
  "bodytrace_period_entry",
  {
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    id: varchar("id", { length: 36 }).notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }),
    createdAt: datetime("created_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.id] }),
    unique("period_entry_user_start_unique").on(t.userId, t.startDate),
    index("period_entry_user_idx").on(t.userId, t.startDate),
    check("period_entry_dates_valid", sql`${t.endDate} IS NULL OR ${t.startDate} <= ${t.endDate}`),
  ],
);

/** 每日生理期体感、流量与笔记日志（仅在已记经期内允许填写流量）。 */
export const periodLog = mysqlTable(
  "bodytrace_period_log",
  {
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    date: date("date", { mode: "string" }).notNull(),
    feelings: json("feelings").$type<PeriodFeeling[]>().notNull(),
    flow: varchar("flow", { length: 16, enum: ["light", "medium", "heavy"] }).$type<PeriodFlow | null>(),
    note: varchar("note", { length: 500 }).notNull().default(""),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.date] }),
    check(
      "period_log_values_valid",
      sql`JSON_TYPE(${t.feelings}) = 'ARRAY' AND (${t.flow} IS NULL OR ${t.flow} IN ('light', 'medium', 'heavy'))`,
    ),
  ],
);

export type PeriodProfileRow = typeof periodProfile.$inferSelect;
export type PeriodEntryRow = typeof periodEntry.$inferSelect;
export type PeriodLogRow = typeof periodLog.$inferSelect;
