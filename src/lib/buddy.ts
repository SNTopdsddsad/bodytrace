/**
 * 饭搭子（1 对 1 好友共享饮食与桌面小组件）纯领域规则、Zod 校验与聚合器。
 *
 * 隐私边界：
 * - 仅聚合当日（Asia/Shanghai）饮食摘要、4 餐打卡状态、最新餐食与可选餐照缩略图；
 * - 绝不返回体重、体脂率、血压、手机号原文、内部 `.invalid` 邮箱或任何敏感凭证；
 * - 提醒文案限定为服务端白名单内的 4 条温和手账预设语，兼顾体验与 App Store 1.2 合规。
 */
import { createHash, randomBytes, randomInt } from "node:crypto";
import { z } from "zod";
import { isValidDateStr, shiftDate } from "./date";
import { MEAL_LABELS, type MealType } from "./nutrition";

export const BUDDY_INVITE_TTL_HOURS = 24;
/** 生产默认 15 分钟防打扰冷却；本地/联调可通过环境变量 `BUDDY_NUDGE_COOLDOWN_SECONDS=0` 关闭。 */
export const BUDDY_NUDGE_COOLDOWN_SECONDS = 15 * 60;
/** 生产默认每日最多温和提醒 6 次；本地/联调可通过环境变量 `BUDDY_NUDGE_DAILY_LIMIT=999` 放宽。 */
export const BUDDY_NUDGE_DAILY_LIMIT = 6;

/** 读取生效的提醒冷却秒数（支持通过 `BUDDY_NUDGE_COOLDOWN_SECONDS` 环境变量动态调整，默认 900 秒）。 */
export function getBuddyNudgeCooldownSeconds(): number {
  const raw = process.env.BUDDY_NUDGE_COOLDOWN_SECONDS?.trim();
  if (!raw) return BUDDY_NUDGE_COOLDOWN_SECONDS;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : BUDDY_NUDGE_COOLDOWN_SECONDS;
}

/** 读取生效的每日提醒上限（支持通过 `BUDDY_NUDGE_DAILY_LIMIT` 环境变量动态调整，默认 6 次/日）。 */
export function getBuddyNudgeDailyLimit(): number {
  const raw = process.env.BUDDY_NUDGE_DAILY_LIMIT?.trim();
  if (!raw) return BUDDY_NUDGE_DAILY_LIMIT;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : BUDDY_NUDGE_DAILY_LIMIT;
}
export const BUDDY_BIND_FAIL_LIMIT = 5;
export const BUDDY_BIND_FAIL_WINDOW_MS = 15 * 60 * 1000;

export const BUDDY_NUDGE_PRESET_KEYS = [
  "remind_meal",
  "share_photo",
  "remind_supplement",
  "cheer",
] as const;

export type BuddyNudgePresetKey = (typeof BUDDY_NUDGE_PRESET_KEYS)[number];

export type BuddyNudgePreset = {
  key: BuddyNudgePresetKey;
  label: string;
  message: string;
  pushTitleSuffix: string;
};

/** 服务端受控温和提醒预设清单（杜绝自由文本骚扰与 UGC 审核风险）。 */
export const BUDDY_NUDGE_PRESETS: Record<BuddyNudgePresetKey, BuddyNudgePreset> = {
  remind_meal: {
    key: "remind_meal",
    label: "喊搭子吃饭",
    message: "我开饭啦，你吃了吗？",
    pushTitleSuffix: "喊你吃饭",
  },
  share_photo: {
    key: "share_photo",
    label: "晒晒餐照",
    message: "今天吃了什么好吃的？快晒一张呀 📸",
    pushTitleSuffix: "想看看你的餐桌",
  },
  remind_supplement: {
    key: "remind_supplement",
    label: "提醒补剂",
    message: "今天的每日补剂也别忘啦 💊",
    pushTitleSuffix: "温柔提醒",
  },
  cheer: {
    key: "cheer",
    label: "夸一夸",
    message: "今天打卡很认真，一起继续保持 ✨",
    pushTitleSuffix: "为你点了个赞",
  },
};

/* ---------------- Zod 校验 Schema ---------------- */

export const buddyBindSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^\d{6}$/, "请输入 6 位数字邀请码"),
  })
  .strict();

/** 旧版未发送绑定编号，新客户端限定只操作用户刚刚确认的那一桌。 */
export const buddyLinkMutationSchema = z.object({ expectedLinkId: z.string().uuid().optional() }).strict();

/** 只将真正没有请求体的旧版调用视为空对象。损坏的 JSON、空白和显式 null 都必须拒绝。 */
export async function optionalBuddyBody(request: Request): Promise<unknown> {
  try {
    const text = await request.text();
    return text.length === 0 ? {} : JSON.parse(text);
  } catch {
    return null;
  }
}

export const buddyPreferencesSchema = z
  .object({
    ...buddyLinkMutationSchema.shape,
    sharePhotos: z.boolean().optional(),
    shareCalories: z.boolean().optional(),
  })
  .strict()
  .refine(
    (v) => v.sharePhotos !== undefined || v.shareCalories !== undefined,
    "请至少提交一项共享设置",
  );

export const buddyNudgeSchema = z
  .object({
    ...buddyLinkMutationSchema.shape,
    presetKey: z.enum(BUDDY_NUDGE_PRESET_KEYS).default("remind_meal"),
    requestId: z.string().uuid().optional(),
  })
  .strict();

export const devicePushTokenPutSchema = z
  .object({
    ...buddyLinkMutationSchema.shape,
    deviceId: z.string().trim().min(8).max(128),
    platform: z.enum(["ios", "android"]).default("ios"),
    apnsToken: z
      .string()
      .trim()
      .regex(/^[0-9a-fA-F]{32,255}$/, "APNs 令牌格式无效")
      .nullable()
      .optional(),
    apnsEnvironment: z.enum(["sandbox", "production"]).default("production"),
  })
  .strict();

export const devicePushTokenDeleteSchema = z
  .object({
    deviceId: z.string().trim().min(8).max(128).optional(),
  })
  .strict();

/* ---------------- 领域辅助函数 ---------------- */

/** 生成 6 位数字邀请码（避免全相同数字等低熵组合）。 */
export function generateBuddyInviteCode(): string {
  for (let attempt = 0; attempt < 20; attempt++) {
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    if (!/^(\d)\1{5}$/.test(code)) return code;
  }
  return String(randomInt(100_000, 999_999));
}

/** 签发高熵受限小组件令牌（仅返回一次给客户端存入 iOS Shared Keychain，服务端只存哈希）。 */
export function generateWidgetToken(): string {
  return randomBytes(32).toString("base64url");
}

/** 计算受限小组件令牌的 SHA-256 十六进制摘要。 */
export function hashWidgetToken(rawToken: string): string {
  return createHash("sha256").update(rawToken.trim()).digest("hex");
}

/** 规范化双人配对顺序（userAId < userBId），确保关系表方向唯一且加锁无死锁。 */
export function normalizeBuddyPair(a: string, b: string): [string, string] {
  return a.localeCompare(b) <= 0 ? [a, b] : [b, a];
}

const PHONE_RE = /^(?:\+?86[- ]?)?(1[3-9]\d)(\d{4})(\d{4})$/;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

/** 对搭子展示昵称执行隐私兜底：脱敏手机号、剔除内部 `.invalid` 占位邮箱并限制展示长度。 */
export function sanitizeBuddyDisplayName(rawName: string | null | undefined): string {
  const trimmed = (rawName ?? "").trim();
  if (!trimmed || EMAIL_RE.test(trimmed)) return "食光好友";
  const phoneMatch = trimmed.match(PHONE_RE);
  if (phoneMatch) {
    return `${phoneMatch[1]}****${phoneMatch[3]}`;
  }
  const chars = Array.from(trimmed);
  return chars.length > 16 ? `${chars.slice(0, 16).join("")}…` : trimmed;
}

/** 格式化 UTC Date 为上海时区 HH:mm 字符串。 */
export function formatShanghaiHHmm(date: Date, timeZone = process.env.APP_TIMEZONE ?? "Asia/Shanghai"): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/**
 * 计算双方共同连续打卡天数：
 * 若今日双方均已记至少 1 餐，从今天起往前连续统计；
 * 若今日尚未完成共同打卡但昨日已完成，则从昨天起往前保留既有连续天数（次日断签前不提前清零）。
 */
export function computeMutualStreakDays(
  userADates: Iterable<string>,
  userBDates: Iterable<string>,
  today: string,
  maxLookbackDays = 90,
): number {
  const setA = new Set(userADates);
  const setB = new Set(userBDates);
  const bothOn = (d: string) => setA.has(d) && setB.has(d);

  let cursor = today;
  if (!bothOn(today)) {
    const yesterday = shiftDate(today, -1);
    if (!bothOn(yesterday)) return 0;
    cursor = yesterday;
  }

  let streak = 0;
  for (let i = 0; i < maxLookbackDays; i++) {
    if (!bothOn(cursor)) break;
    streak++;
    cursor = shiftDate(cursor, -1);
  }
  return streak;
}

/* ---------------- 今日双人摘要聚合模型 ---------------- */

export type BuddyMealSlots = {
  breakfast: boolean;
  lunch: boolean;
  dinner: boolean;
  snack: boolean;
};

export type BuddyLatestMealDto = {
  mealType: MealType;
  label: string;
  foodName: string;
  calories: number | null;
  timeHHmm: string;
  thumbUrl: string | null;
  thumbKey: string | null;
};

export type BuddyMealSlotDetailDto = {
  mealType: MealType;
  label: string;
  foodSummary: string;
  itemCount: number;
  calories: number | null;
  timeHHmm: string;
  thumbUrl: string | null;
  thumbKey: string | null;
  photos: { thumbKey: string; thumbUrl: string; isCover: boolean }[];
  photoCount: number;
  coverLowQuality: boolean;
};

export type BuddyPersonSummaryDto = {
  displayName: string;
  bizDate: string;
  mealSlots: BuddyMealSlots;
  mealsCount: number;
  consumedKcal: number | null;
  goalKcal: number | null;
  remainingKcal: number | null;
  caloriesShared: boolean;
  photosShared: boolean;
  latestMeal: BuddyLatestMealDto | null;
  meals: BuddyMealSlotDetailDto[];
};

export type BuddyNudgeDto = {
  id: string;
  presetKey: BuddyNudgePresetKey;
  message: string;
  senderName: string;
  isFromMe: boolean;
  createdAt: string;
  readAt: string | null;
};

export type BuddyMealMoment = {
  mealType: MealType;
  mealTime?: string | null;
  createdAt: Date;
};

export type RawMealForBuddy = BuddyMealMoment & {
  name: string;
  calories: number;
};

export type RawPhotoForBuddy = BuddyMealMoment & {
  thumbUrl: string | null;
  thumbKey: string;
  position: number;
  isCover: boolean;
  aestheticScore: number | null;
  isUtility: boolean | null;
  isLowQuality: boolean | null;
};

export const BUDDY_MEAL_PERIODS = ["early", "breakfast", "lunch", "tea", "dinner", "late"] as const;
export type BuddyMealPeriod = (typeof BUDDY_MEAL_PERIODS)[number];

/** 桌面只允许对当前绑定、当日、当前餐次发开饭邀请。 */
export const buddyWidgetNudgeSchema = z.object({
  presetKey: z.literal("remind_meal"),
  requestId: z.string().uuid(),
  linkId: z.string().uuid(),
  bizDate: z.string().refine(isValidDateStr, "无效的业务日期"),
  period: z.enum(BUDDY_MEAL_PERIODS),
}).strict();
export type BuddyWidgetNudge = z.infer<typeof buddyWidgetNudgeSchema>;

export function currentBuddyMealPeriod(now: Date): BuddyMealPeriod {
  const time = formatShanghaiHHmm(now);
  if (time < "05:00") return "early";
  if (time < "11:00") return "breakfast";
  if (time < "15:00") return "lunch";
  if (time < "17:00") return "tea";
  if (time < "21:00") return "dinner";
  return "late";
}

function timedMeal<T extends BuddyMealMoment>(item: T) {
  const time = item.mealTime ?? formatShanghaiHHmm(item.createdAt);
  const period: BuddyMealPeriod = item.mealType !== "snack"
    ? item.mealType
    : time < "05:00" ? "early" : time < "21:00" ? "tea" : "late";
  return { item, time, period };
}

/** 展示和发送邀请共用分组，主餐始终按用户选择的餐次归类。 */
export function groupBuddyMeals<E extends BuddyMealMoment, P extends BuddyMealMoment>(
  entries: E[], photos: P[],
) {
  const foods = entries.map(timedMeal);
  const snacks = foods.filter(({ item }) => item.mealType === "snack");
  const pictures = photos.map((photo) => {
    const timed = timedMeal(photo);
    if (photo.mealType !== "snack" || photo.mealTime) return timed;
    // 无明确时间时，仅跟随两分钟内最近的加餐。距离相同优先本时段，避免之后的夜宵挪走旧照片。
    let nearest: typeof snacks[number] | undefined;
    let bestDistance = 120_000;
    for (const food of snacks) {
      const distance = Math.abs(food.item.createdAt.getTime() - photo.createdAt.getTime());
      if (distance > bestDistance) continue;
      if (food.item.mealTime && food.time !== formatShanghaiHHmm(food.item.createdAt)) continue;
      if (distance === bestDistance && nearest?.period === timed.period) continue;
      nearest = food;
      bestDistance = distance;
    }
    if (nearest && nearest.period !== timed.period) {
      timed.period = nearest.period;
      timed.time = nearest.time;
    }
    return timed;
  });
  function newest<T extends { item: BuddyMealMoment }>(items: T[]): T | undefined {
    return items.reduce<T | undefined>(
      (best, row) => !best || row.item.createdAt >= best.item.createdAt ? row : best, undefined,
    );
  }

  return BUDDY_MEAL_PERIODS.flatMap((period) => {
    const items = foods.filter((food) => food.period === period);
    const periodPhotos = pictures.filter((picture) => picture.period === period);
    // 最新录入决定时间和最新一餐，切换封面不会改变时间。
    const photo = newest(periodPhotos);
    const last = newest(items);
    const latest = last && (!photo || last.item.createdAt >= photo.item.createdAt) ? last : photo;
    if (!latest) return [];
    return [{ period, latest, last, photos: periodPhotos.map(({ item }) => item), entries: items.map(({ item }) => item) }];
  });
}

/** 按上传顺序传入，分数相同或加餐重新分组出现多个手动标记时保留较早的一张。 */
function pickCover(sorted: RawPhotoForBuddy[]) {
  const explicit = sorted.find((p) => p.isCover);
  if (explicit) return explicit;
  const nonUtility = sorted.filter((p) => !p.isUtility);
  const clean = nonUtility.filter((p) => !p.isLowQuality);
  const pool = clean.length ? clean : nonUtility.length ? nonUtility : sorted;
  return pool.reduce((best, cur) => (cur.aestheticScore ?? 0) > (best.aestheticScore ?? 0) ? cur : best);
}

function orderMealPhotos(items: RawPhotoForBuddy[]) {
  if (!items.length) return [];
  const sorted = [...items].sort((a, b) => a.position - b.position);
  const cover = pickCover(sorted);
  return [cover, ...sorted.filter((p) => p !== cover)]
    .filter((p): p is RawPhotoForBuddy & { thumbUrl: string } => p.thumbUrl !== null)
    .slice(0, 3);
}

/** 只保留各餐展示字段。签名地址单独供原生下载，避免写入共享快照。 */
export function toBuddyWidgetPerson(person: BuddyPersonSummaryDto, thumbnailUrls: Record<string, string>) {
  return {
    displayName: person.displayName,
    photosShared: person.photosShared,
    meals: person.meals.map((meal) => {
      const thumbKeys = person.photosShared ? meal.photos.map(({ thumbKey, thumbUrl }) => {
        thumbnailUrls[thumbKey] = thumbUrl;
        return thumbKey;
      }) : [];
      return {
        mealType: meal.mealType,
        foodSummary: meal.itemCount > 0 ? meal.foodSummary : "",
        timeHHmm: meal.timeHHmm,
        thumbKey: thumbKeys[0] ?? null,
        thumbKeys,
        photoCount: person.photosShared ? meal.photoCount : 0,
        coverLowQuality: person.photosShared && meal.coverLowQuality,
      };
    }),
  };
}

/** 将单人当日饮食记录、餐照与目标按隐私开关聚合为双栏明信片摘要。 */
export function summarizeBuddyPersonToday(params: {
  displayName: string;
  bizDate: string;
  entries: RawMealForBuddy[];
  photos: RawPhotoForBuddy[];
  goalCalories: number;
  sharePhotos: boolean;
  shareCalories: boolean;
}): BuddyPersonSummaryDto {
  const { displayName, bizDate, entries, photos, goalCalories, sharePhotos, shareCalories } = params;
  const slots: BuddyMealSlots = {
    breakfast: false,
    lunch: false,
    dinner: false,
    snack: false,
  };

  const meals: BuddyMealSlotDetailDto[] = [];
  let latestMeal: BuddyLatestMealDto | null = null;
  let latestAt = -Infinity;
  let totalCalories = 0;

  for (const group of groupBuddyMeals(entries, photos)) {
    const { latest, last, entries: foods } = group;
    const visible = sharePhotos ? orderMealPhotos(group.photos) : [];
    const shared = visible.map(({ thumbKey, thumbUrl, isCover }) => ({
      thumbKey: createHash("sha256").update(thumbKey).digest("hex"),
      thumbUrl,
      isCover,
    }));
    // 签名失败时，旧客户端的单图字段和质量标记都跟随实际首图。
    const first = visible[0];
    const mealType = latest.item.mealType;
    const label = MEAL_LABELS[mealType];
    slots[mealType] = true;
    const calories = foods.reduce((sum, item) => sum + item.calories, 0);
    totalCalories += calories;
    const names = foods.map((item) => item.name.trim()).filter(Boolean);
    const foodSummary =
      names.length === 0
        ? sharePhotos ? `${label}已晒图` : `${label}分享`
        : names.length <= 2
          ? names.join(" · ")
          : `${names[0]} 等 ${names.length} 项`;
    const common = {
      mealType,
      label,
      timeHHmm: latest.time,
      thumbKey: shared[0]?.thumbKey ?? null,
      thumbUrl: shared[0]?.thumbUrl ?? null,
    };
    meals.push({
      ...common,
      foodSummary,
      itemCount: foods.length,
      photos: shared,
      photoCount: sharePhotos ? group.photos.length : 0,
      coverLowQuality: first?.isLowQuality === true && !first.isCover,
      calories: shareCalories ? Math.round(calories) : null,
    });

    // 最近录入只决定看板的最新一餐，不改变所属时段或借用其他组的缩略图。
    if (latest.item.createdAt.getTime() >= latestAt) {
      latestAt = latest.item.createdAt.getTime();
      latestMeal = {
        ...common,
        foodName: last?.item.name ?? (sharePhotos ? `${label}餐照` : `${label}分享`),
        calories: shareCalories && foods.length > 0 ? Math.round(calories) : null,
      };
    }
  }

  const roundedConsumed = Math.max(0, Math.round(totalCalories));
  const safeGoal = Math.max(0, Math.round(goalCalories));

  return {
    displayName: sanitizeBuddyDisplayName(displayName),
    bizDate,
    mealSlots: slots,
    mealsCount: meals.length,
    consumedKcal: shareCalories ? roundedConsumed : null,
    goalKcal: shareCalories ? safeGoal : null,
    remainingKcal: shareCalories ? safeGoal - roundedConsumed : null,
    caloriesShared: shareCalories,
    photosShared: sharePhotos,
    latestMeal,
    meals,
  };
}

/** 按上海当前小时判断搭子是否处于“可温柔提醒打卡”状态（12:30 后缺午餐或 19:00 后缺晚餐）。 */
export function shouldPromptRemindBuddy(
  slots: BuddyMealSlots,
  now: Date = new Date(),
  timeZone = process.env.APP_TIMEZONE ?? "Asia/Shanghai",
): boolean {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  const minutesOfDay = hour * 60 + minute;

  if (minutesOfDay >= 19 * 60 && !slots.dinner) return true;
  if (minutesOfDay >= 12 * 60 + 30 && !slots.lunch) return true;
  if (minutesOfDay >= 9 * 60 + 30 && !slots.breakfast && !slots.lunch) return true;
  return false;
}
