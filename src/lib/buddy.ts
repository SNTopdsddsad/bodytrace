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
import { shiftDate } from "./date";
import { MEAL_LABELS, MEAL_ORDER, type MealType } from "./nutrition";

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
    label: "提醒吃饭",
    message: "记得按时吃饭，好好照顾自己呀 🥗",
    pushTitleSuffix: "提醒你打卡",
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

export const buddyPreferencesSchema = z
  .object({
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
    presetKey: z.enum(BUDDY_NUDGE_PRESET_KEYS).default("remind_meal"),
    requestId: z.string().uuid().optional(),
  })
  .strict();

export const devicePushTokenPutSchema = z
  .object({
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

export type RawMealForBuddy = {
  mealType: MealType;
  name: string;
  calories: number;
  createdAt: Date;
};

export type RawPhotoForBuddy = {
  mealType: MealType;
  thumbUrl: string | null;
  thumbKey: string;
  createdAt: Date;
};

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

  const entriesBySlot = new Map<MealType, RawMealForBuddy[]>();
  const latestPhotoBySlot = new Map<MealType, RawPhotoForBuddy>();
  let totalCalories = 0;

  for (const entry of entries) {
    slots[entry.mealType] = true;
    totalCalories += entry.calories;
    const list = entriesBySlot.get(entry.mealType) ?? [];
    list.push(entry);
    entriesBySlot.set(entry.mealType, list);
  }

  for (const photo of photos) {
    slots[photo.mealType] = true;
    const prev = latestPhotoBySlot.get(photo.mealType);
    if (!prev || photo.createdAt.getTime() >= prev.createdAt.getTime()) {
      latestPhotoBySlot.set(photo.mealType, photo);
    }
  }

  const meals: BuddyMealSlotDetailDto[] = [];
  for (const mealType of MEAL_ORDER) {
    const slotEntries = entriesBySlot.get(mealType) ?? [];
    const slotPhoto = latestPhotoBySlot.get(mealType) ?? null;
    if (slotEntries.length === 0 && !slotPhoto) continue;

    const slotKcal = Math.round(slotEntries.reduce((sum, item) => sum + item.calories, 0));
    const names = slotEntries.map((item) => item.name.trim()).filter(Boolean);
    const foodSummary =
      names.length === 0
        ? sharePhotos
          ? `${MEAL_LABELS[mealType]}已晒图`
          : `${MEAL_LABELS[mealType]}已打卡`
        : names.length <= 2
          ? names.join(" · ")
          : `${names[0]} 等 ${names.length} 项`;
    const latestEntryTime = slotEntries.reduce<Date | null>(
      (acc, item) => (!acc || item.createdAt > acc ? item.createdAt : acc),
      null,
    );
    const latestTime =
      latestEntryTime && slotPhoto
        ? latestEntryTime >= slotPhoto.createdAt
          ? latestEntryTime
          : slotPhoto.createdAt
        : (latestEntryTime ?? slotPhoto!.createdAt);

    meals.push({
      mealType,
      label: MEAL_LABELS[mealType],
      foodSummary,
      itemCount: slotEntries.length,
      calories: shareCalories ? slotKcal : null,
      timeHHmm: formatShanghaiHHmm(latestTime),
      thumbUrl: sharePhotos ? (slotPhoto?.thumbUrl ?? null) : null,
    });
  }

  // 计算最新一餐（优先按最新录入时间；若有餐照优先展示该餐最新缩略图）。
  let latestMeal: BuddyLatestMealDto | null = null;
  let latestEntry: RawMealForBuddy | null = null;
  for (const entry of entries) {
    if (!latestEntry || entry.createdAt.getTime() >= latestEntry.createdAt.getTime()) {
      latestEntry = entry;
    }
  }
  let latestPhoto: RawPhotoForBuddy | null = null;
  for (const photo of photos) {
    if (!latestPhoto || photo.createdAt.getTime() >= latestPhoto.createdAt.getTime()) {
      latestPhoto = photo;
    }
  }

  if (latestEntry || latestPhoto) {
    const usePhotoSlot =
      latestPhoto && (!latestEntry || latestPhoto.createdAt.getTime() > latestEntry.createdAt.getTime());
    const targetSlot = usePhotoSlot ? latestPhoto!.mealType : latestEntry!.mealType;
    const slotEntries = entriesBySlot.get(targetSlot) ?? [];
    const slotPhoto = latestPhotoBySlot.get(targetSlot) ?? (sharePhotos ? latestPhoto : null);
    const slotCalories = Math.round(slotEntries.reduce((sum, item) => sum + item.calories, 0));
    const primaryName =
      slotEntries.length > 0
        ? slotEntries[slotEntries.length - 1].name
        : sharePhotos
          ? `${MEAL_LABELS[targetSlot]}餐照`
          : `${MEAL_LABELS[targetSlot]}已打卡`;
    const latestAt = usePhotoSlot ? latestPhoto!.createdAt : latestEntry!.createdAt;

    latestMeal = {
      mealType: targetSlot,
      label: MEAL_LABELS[targetSlot],
      foodName: primaryName,
      calories: shareCalories && slotEntries.length > 0 ? slotCalories : null,
      timeHHmm: formatShanghaiHHmm(latestAt),
      thumbUrl: sharePhotos ? (slotPhoto?.thumbUrl ?? null) : null,
      thumbKey: sharePhotos ? (slotPhoto?.thumbKey ?? null) : null,
    };
  }

  const mealsCount = MEAL_ORDER.filter((m) => slots[m]).length;
  const roundedConsumed = Math.max(0, Math.round(totalCalories));
  const safeGoal = Math.max(0, Math.round(goalCalories));

  return {
    displayName: sanitizeBuddyDisplayName(displayName),
    bizDate,
    mealSlots: slots,
    mealsCount,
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
