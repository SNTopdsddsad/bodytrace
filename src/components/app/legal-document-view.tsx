import Link from "next/link";
import { Brand } from "@/components/app/brand";
import {
  getLegalDocument,
  LEGAL_CONTACT_EMAIL,
  LEGAL_OPERATOR_NAME,
  type LegalDocKind,
} from "@/lib/legal";

export function LegalDocumentView({ kind }: { kind: LegalDocKind }) {
  const doc = getLegalDocument(kind);
  const isPrivacy = kind === "privacy";

  return (
    <main className="min-h-svh flex-1 bg-[#F9F8F6] text-[#1D1D1F] dark:bg-[#141715] dark:text-[#EEF2E9]">
      <div className="mx-auto max-w-3xl px-5 py-10 sm:px-8 sm:py-14">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <Brand />
          <nav aria-label="法律文档切换" className="flex items-center gap-2 text-xs font-medium">
            <Link
              href="/privacy"
              aria-current={isPrivacy ? "page" : undefined}
              className={`rounded-full px-4 py-2 transition-colors ${
                isPrivacy
                  ? "bg-[#222222] text-white dark:bg-[#EEF2E9] dark:text-[#141715]"
                  : "bg-[#EFECE6] text-[#5C5B5E] hover:text-[#1D1D1F] dark:bg-[#222B24] dark:text-[#A9B4A7]"
              }`}
            >
              隐私政策
            </Link>
            <Link
              href="/terms"
              aria-current={!isPrivacy ? "page" : undefined}
              className={`rounded-full px-4 py-2 transition-colors ${
                !isPrivacy
                  ? "bg-[#222222] text-white dark:bg-[#EEF2E9] dark:text-[#141715]"
                  : "bg-[#EFECE6] text-[#5C5B5E] hover:text-[#1D1D1F] dark:bg-[#222B24] dark:text-[#A9B4A7]"
              }`}
            >
              用户协议
            </Link>
            <Link
              href="/login"
              className="rounded-full px-3.5 py-2 text-[#315B43] hover:underline dark:text-[#B7D3A2]"
            >
              返回应用
            </Link>
          </nav>
        </div>

        <header className="mt-10 space-y-3">
          <span className="inline-block rounded-full bg-[#EFECE6] px-3.5 py-1.5 text-[11px] font-semibold tracking-[0.08em] text-[#315B43] dark:bg-[#243027] dark:text-[#B7D3A2]">
            {isPrivacy ? "PRIVACY POLICY · 隐私与数据透明" : "TERMS OF SERVICE · 服务与使用约定"}
          </span>
          <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{doc.title}</h1>
          <p className="text-xs leading-6 text-[#6E6D70] sm:text-sm dark:text-[#A3B09F]">
            生效日期：{doc.effectiveDate} · 更新日期：{doc.updatedAt} · 运营主体：{LEGAL_OPERATOR_NAME} · 联系邮箱：
            <a
              href={`mailto:${LEGAL_CONTACT_EMAIL}`}
              className="font-medium text-[#315B43] underline-offset-4 hover:underline dark:text-[#B7D3A2]"
            >
              {LEGAL_CONTACT_EMAIL}
            </a>
          </p>
        </header>

        <div className="mt-8 space-y-4 sm:space-y-5">
          {doc.sections.map((section) => (
            <section
              key={section.heading}
              className="rounded-3xl bg-white p-6 shadow-[0_8px_24px_rgba(0,0,0,0.03)] sm:p-8 dark:bg-[#1E2520] dark:shadow-[0_10px_28px_rgba(0,0,0,0.22)]"
            >
              <h2 className="text-base font-semibold tracking-tight sm:text-lg">{section.heading}</h2>
              <div className="mt-3 space-y-3 text-sm leading-7 text-[#555458] dark:text-[#BDC7BB]">
                {section.paragraphs.map((paragraph, index) => (
                  <p key={index}>{paragraph}</p>
                ))}
              </div>
            </section>
          ))}
        </div>

        <footer className="mt-10 flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-[#8E8D92] dark:text-[#7F8B7E]">
          <span>{LEGAL_OPERATOR_NAME} · 记录当下，看见变化</span>
          <Link
            href={isPrivacy ? "/terms" : "/privacy"}
            className="font-medium text-[#315B43] underline-offset-4 hover:underline dark:text-[#B7D3A2]"
          >
            {isPrivacy ? "查阅《BodyTrace 用户协议》 →" : "查阅《BodyTrace 隐私政策》 →"}
          </Link>
        </footer>
      </div>
    </main>
  );
}
