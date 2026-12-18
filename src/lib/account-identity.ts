import { maskPhoneNumber } from "@/lib/phone-number";

/** 内部邮箱只用于账号存储。Apple 隐藏邮件转发地址仍是可用邮箱。 */
export function syntheticAccountLabel(email: string): string | null {
  const normalized = email.toLowerCase();
  if (normalized.endsWith("@apple.bodytrace.invalid")) return "Apple 登录账号";
  if (normalized.endsWith("@phone.bodytrace.invalid")) return "手机号注册账号";
  if (normalized.endsWith("@deleted.bodytrace.invalid")) return "已封存账号";
  return null;
}

export function accountIdentity(user: {
  email: string;
  phoneNumber?: string | null;
  phoneNumberVerified?: boolean | null;
}) {
  if (user.phoneNumber && user.phoneNumberVerified) {
    return { label: "登录手机号", value: maskPhoneNumber(user.phoneNumber) };
  }
  const synthetic = syntheticAccountLabel(user.email);
  return synthetic
    ? { label: "登录方式", value: synthetic }
    : { label: "注册邮箱", value: user.email };
}
