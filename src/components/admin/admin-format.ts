/**
 * 后台管理系统通用展示文案、日期时间格式化与表单日期转换纯函数。
 */

export function formatAdminDateTime(
  iso: string | null | undefined,
  timeZone = "Asia/Shanghai",
): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(parsed);
  } catch {
    return iso;
  }
}

export function formatAdminShortDate(
  iso: string | null | undefined,
  timeZone = "Asia/Shanghai",
): string {
  if (!iso) return "—";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(parsed);
  } catch {
    return iso;
  }
}

export function isPhoneSyntheticEmail(email: string | null | undefined): boolean {
  return Boolean(email && email.endsWith("@phone.bodytrace.invalid"));
}

export function formatAdminPlanLabel(plan: string | null | undefined): string {
  switch (plan) {
    case "free":
      return "免费版";
    case "pro_monthly":
      return "Pro 月卡";
    case "pro_yearly":
      return "Pro 年卡";
    case "pro_lifetime":
      return "Pro 终身";
    default:
      return plan || "—";
  }
}

export function formatAdminEntitlementStatusLabel(
  status: string | null | undefined,
): string {
  switch (status) {
    case "none":
      return "未开通";
    case "trialing":
      return "试用中";
    case "active":
      return "生效中";
    case "grace_period":
      return "账单宽限期";
    case "expired":
      return "已过期";
    case "revoked":
      return "已撤销";
    default:
      return status || "—";
  }
}

export function formatAdminSourceLabel(source: string | null | undefined): string {
  switch (source) {
    case "app_store":
      return "App Store";
    case "promo_code":
      return "兑换码";
    case "admin_grant":
      return "后台人工授权";
    case "wechat":
      return "微信支付";
    case "alipay":
      return "支付宝";
    default:
      return source || "—";
  }
}

export function formatAdminAccountStatusLabel(
  status: "active" | "pending_deletion" | "archived",
): string {
  switch (status) {
    case "active":
      return "正常";
    case "pending_deletion":
      return "注销冷静期";
    case "archived":
      return "已封存";
  }
}

export function formatPromoStateLabel(
  state: "active" | "depleted" | "expired",
): string {
  switch (state) {
    case "active":
      return "可核销";
    case "depleted":
      return "已领完";
    case "expired":
      return "已过期";
  }
}

export function formatFoodReferenceSourceLabel(
  source: "cfcd" | "curated" | "community" | string,
): string {
  switch (source) {
    case "cfcd":
      return "官方成分表";
    case "curated":
      return "精选维护";
    case "community":
      return "社区众包";
    default:
      return source || "—";
  }
}

export function formatFoodCaptureSourceLabel(
  source: "nutrition_table" | "ingredients_estimate" | "manual" | string,
): string {
  switch (source) {
    case "nutrition_table":
      return "拍营养表";
    case "ingredients_estimate":
      return "配料表估算";
    case "manual":
      return "手动录入";
    default:
      return source || "—";
  }
}

export function formatFoodSubmissionStatusLabel(
  status: "pending" | "approved" | "rejected" | string,
): string {
  switch (status) {
    case "pending":
      return "待审核";
    case "approved":
      return "已发布";
    case "rejected":
      return "已驳回";
    default:
      return status || "—";
  }
}

export function formatApiKeySourceLabel(
  source: "db" | "env" | "none" | string,
): string {
  switch (source) {
    case "db":
      return "数据库加密覆盖";
    case "env":
      return "服务端环境变量 (.env)";
    case "none":
      return "未配置";
    default:
      return source || "—";
  }
}

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(utcMs));

  const values: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      values[part.type] = Number(part.value);
    }
  }
  const wallAsUtc = Date.UTC(
    values.year,
    values.month - 1,
    values.day,
    values.hour,
    values.minute,
    values.second,
  );
  return wallAsUtc - utcMs;
}

/**
 * 将 UTC ISO 字符串按指定业务时区（默认 Asia/Shanghai）转换为
 * `<input type="datetime-local">` 所需的 `YYYY-MM-DDTHH:mm`，不受浏览器本机时区影响。
 */
export function toDatetimeLocalInput(
  iso: string | null | undefined,
  timeZone = "Asia/Shanghai",
): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(d);
    const map: Record<string, string> = {};
    for (const p of parts) {
      if (p.type !== "literal") map[p.type] = p.value;
    }
    if (!map.year || !map.month || !map.day || !map.hour || !map.minute) {
      return "";
    }
    return `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}`;
  } catch {
    return "";
  }
}

/**
 * 将 `<input type="datetime-local">` 的字面时间按指定业务时区（默认 Asia/Shanghai）
 * 反解为后端 Zod `.datetime()` 所需的 UTC ISO 字符串。
 */
export function fromDatetimeLocalInput(
  raw: string,
  timeZone = "Asia/Shanghai",
): string | null {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(
      raw.trim(),
    );
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;

  const wallAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(wallAsUtc);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return null;
  }

  try {
    const guess1 = wallAsUtc - getTimeZoneOffsetMs(wallAsUtc, timeZone);
    const exactUtc = wallAsUtc - getTimeZoneOffsetMs(guess1, timeZone);
    return new Date(exactUtc).toISOString();
  } catch {
    return null;
  }
}

export function isFutureIsoTimestamp(iso: string): boolean {
  const ts = new Date(iso).getTime();
  return Number.isFinite(ts) && ts > Date.now();
}
