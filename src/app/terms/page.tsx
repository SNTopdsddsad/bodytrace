import type { Metadata } from "next";
import { LegalDocumentView } from "@/components/app/legal-document-view";
import { TERMS_DOCUMENT } from "@/lib/legal";

export const metadata: Metadata = {
  title: `${TERMS_DOCUMENT.title} · BodyTrace`,
  description: "BodyTrace 用户协议、服务使用规则、云端 AI 营养估算与食品标签识别约定及非医疗健康参考免责声明。",
};

export default function TermsPage() {
  return <LegalDocumentView kind="terms" />;
}
