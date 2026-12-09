import type { Metadata } from "next";
import { LegalDocumentView } from "@/components/app/legal-document-view";
import { PRIVACY_DOCUMENT } from "@/lib/legal";

export const metadata: Metadata = {
  title: `${PRIVACY_DOCUMENT.title} · BodyTrace`,
  description: "BodyTrace 隐私政策、个人信息处理规则、端侧自带密钥 AI 说明与 7 天账号注销冷静期说明。",
};

export default function PrivacyPage() {
  return <LegalDocumentView kind="privacy" />;
}
