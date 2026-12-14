import { connection } from "next/server";
import { LoginForm } from "@/components/app/login-form";
import { isSmsConfigured } from "@/lib/aliyun-sms";
import { sanitizeInternalRedirect } from "@/lib/redirect";
import { getSmsCodeSettings } from "@/lib/sms-config";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ redirect?: string | string[] }>;
}) {
  await connection();
  const params = await searchParams;
  const redirectTo = sanitizeInternalRedirect(params.redirect);
  return (
    <LoginForm
      smsConfigured={isSmsConfigured()}
      smsSettings={getSmsCodeSettings()}
      redirectTo={redirectTo}
    />
  );
}
