import assert from "node:assert/strict";
import test from "node:test";
import { require as requireTs } from "tsx/cjs/api";

const {
  getAppleReviewAuthConfig,
  isAppleReviewPhone,
  verifyAppleReviewOtp,
} = requireTs("../src/lib/apple-review-auth.ts", import.meta.url);

test("未配置或仅配置单边环境变量时静默关闭审核演示号通路", () => {
  assert.equal(getAppleReviewAuthConfig({}), null);
  assert.equal(getAppleReviewAuthConfig({ APPLE_REVIEW_PHONE: "19900000001" }), null);
  assert.equal(getAppleReviewAuthConfig({ APPLE_REVIEW_OTP: "886622" }), null);
  assert.equal(isAppleReviewPhone("+8619900000001", {}), false);
  assert.equal(verifyAppleReviewOtp("+8619900000001", "886622", {}), false);
});

test("配置格式非法时（非大陆手机号或验证码位数不匹配）静默关闭", () => {
  assert.equal(
    getAppleReviewAuthConfig({
      APPLE_REVIEW_PHONE: "12345",
      APPLE_REVIEW_OTP: "886622",
    }),
    null,
  );
  assert.equal(
    getAppleReviewAuthConfig({
      APPLE_REVIEW_PHONE: "19900000001",
      APPLE_REVIEW_OTP: "8866",
      SMS_CODE_LENGTH: "6",
    }),
    null,
  );
  assert.equal(
    getAppleReviewAuthConfig({
      APPLE_REVIEW_PHONE: "19900000001",
      APPLE_REVIEW_OTP: "abcdef",
    }),
    null,
  );
});

test("合法配置下支持 +86 / 纯 11 位归一化匹配并严格校验固定验证码", () => {
  const env = {
    APPLE_REVIEW_PHONE: "19900000001",
    APPLE_REVIEW_OTP: "886622",
    SMS_CODE_LENGTH: "6",
  };
  assert.deepEqual(getAppleReviewAuthConfig(env), {
    phoneNumber: "+8619900000001",
    otp: "886622",
  });
  assert.equal(isAppleReviewPhone("19900000001", env), true);
  assert.equal(isAppleReviewPhone("+8619900000001", env), true);
  assert.equal(isAppleReviewPhone("13800138000", env), false);

  assert.equal(verifyAppleReviewOtp("19900000001", "886622", env), true);
  assert.equal(verifyAppleReviewOtp("+8619900000001", "886622", env), true);
  assert.equal(verifyAppleReviewOtp("+8619900000001", "000000", env), false);
  assert.equal(verifyAppleReviewOtp("+8619900000001", "88662", env), false);
  assert.equal(verifyAppleReviewOtp("13800138000", "886622", env), false);
});
