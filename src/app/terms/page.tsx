import type { Metadata } from "next";
import { LegalDocumentView } from "@/components/app/legal-document-view";
import { TERMS_DOCUMENT } from "@/lib/legal";

export const metadata: Metadata = {
  title: `${TERMS_DOCUMENT.title} · BodyTrace`,
  description: "BodyTrace 用户协议、服务使用规则、自带密钥 AI 约定与非医疗健康参考免责声明。",
};

export default function TermsPage() {
  return <LegalDocumentView kind="terms" />;
}
