import { timingSafeEqual } from "node:crypto";
import { normalizeMainlandPhoneNumber } from "@/lib/phone-number";
import { getSmsCodeSettings } from "@/lib/sms-config";

type AppleReviewAuthEnvironment = Readonly<{
  [name: string]: string | undefined;
  APPLE_REVIEW_PHONE?: string;
  APPLE_REVIEW_OTP?: string;
  SMS_CODE_LENGTH?: string;
  SMS_CODE_EXPIRE_MINUTES?: string;
  SMS_RATE_LIMIT_SECONDS?: string;
}>;

export interface AppleReviewAuthConfig {
  phoneNumber: string;
  otp: string;
}

/**
 * 读取苹果审核专用手机号与固定验证码配置。
 * 仅当 APPLE_REVIEW_PHONE（有效中国大陆手机号）与 APPLE_REVIEW_OTP（与当前 SMS_CODE_LENGTH 一致的纯数字）
 * 同时配置且合法时生效；任一留空或格式无效时静默关闭，不影响正常短信登录。
 */
export function getAppleReviewAuthConfig(
  environment: AppleReviewAuthEnvironment = process.env,
): AppleReviewAuthConfig | null {
  const rawPhone = environment.APPLE_REVIEW_PHONE?.trim();
  const rawOtp = environment.APPLE_REVIEW_OTP?.trim();
  if (!rawPhone || !rawOtp) return null;

  const phoneNumber = normalizeMainlandPhoneNumber(rawPhone);
  if (!phoneNumber) return null;

  const { codeLength } = getSmsCodeSettings(environment);
  if (!new RegExp(`^\\d{${codeLength}}$`).test(rawOtp)) return null;

  return { phoneNumber, otp: rawOtp };
}

/** 判断归一化后的手机号是否为当前启用的苹果审核演示号。 */
export function isAppleReviewPhone(
  phoneNumber: string,
  environment: AppleReviewAuthEnvironment = process.env,
): boolean {
  const config = getAppleReviewAuthConfig(environment);
  if (!config) return false;
  const normalized = normalizeMainlandPhoneNumber(phoneNumber);
  return normalized !== null && normalized === config.phoneNumber;
}

/** 使用常量时间比较校验苹果审核专用手机号的固定验证码。 */
export function verifyAppleReviewOtp(
  phoneNumber: string,
  code: string,
  environment: AppleReviewAuthEnvironment = process.env,
): boolean {
  const config = getAppleReviewAuthConfig(environment);
  if (!config) return false;
  const normalized = normalizeMainlandPhoneNumber(phoneNumber);
  if (!normalized || normalized !== config.phoneNumber) return false;

  const expected = Buffer.from(config.otp, "utf8");
  const actual = Buffer.from(code.trim(), "utf8");
  if (expected.length !== actual.length) return false;
  return timingSafeEqual(expected, actual);
}
