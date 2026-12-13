/**
 * BodyTrace 隐私政策与用户协议单一数据源。
 *
 * 供以下入口统一复用，确保云端 API、Next.js 公开网页与独立静态 HTML 完全同源：
 * - GET /api/v1/legal
 * - /privacy 与 /terms 公开页面
 * - docs/legal_web/privacy.html 与 terms.html 独立零依赖导出
 */

// TODO(pre-release): 正式提审/上线前确认并替换最终运营主体名称与官方联系邮箱
export const LEGAL_OPERATOR_NAME = "BodyTrace（aigcwe.com）";
// TODO(pre-release): 正式提审/上线前替换为正式对外客服/隐私邮箱
export const LEGAL_CONTACT_EMAIL = "xuwudi404@outlook.com";

export const LEGAL_EFFECTIVE_DATE = "2026-12-09";
export const LEGAL_UPDATED_AT = "2026-12-13";

export type LegalDocKind = "privacy" | "terms";

export type LegalSection = {
  heading: string;
  paragraphs: string[];
};

export type LegalDocumentPayload = {
  title: string;
  effectiveDate: string;
  updatedAt: string;
  sections: LegalSection[];
};

export type LegalApiPayload = {
  updatedAt: string;
  operatorName: string;
  contactEmail: string;
  privacy: LegalDocumentPayload;
  terms: LegalDocumentPayload;
};

const PRIVACY_SECTIONS: LegalSection[] = [
  {
    heading: "一、引言与适用范围",
    paragraphs: [
      `欢迎使用 BodyTrace（以下简称“本应用”或“我们”）。本应用由 ${LEGAL_OPERATOR_NAME} 运营，致力于为您提供克制、清晰、无打扰的日常饮食、身体指标、补剂打卡与力量训练记录服务。`,
      `我们深知个人健康与饮食记录属于高度私密的信息，因此坚持“最小必要、透明可控、零广告追踪”的数据处理原则。在使用本应用网页端或移动客户端前，请仔细阅读本《隐私政策》。如对本政策有任何疑问，可随时发送邮件至 ${LEGAL_CONTACT_EMAIL} 与我们联系。`,
    ],
  },
  {
    heading: "二、我们收集与处理的个人信息",
    paragraphs: [
      "1. 账号认证信息（手机号 / 电子邮箱）：当您使用中国大陆手机号（+86）注册或登录时，我们会收集您的手机号码并通过阿里云短信服务发送一次性登录验证码；服务端仅保存带密钥的单向验证码摘要与防刷频控计数，不存储明文验证码。手机注册账号在数据库内自动生成的 .invalid 占位地址仅用于认证架构兼容，不会对外展示或用于邮件营销。若您使用历史邮箱账号登录，我们会保存您的注册邮箱及高强度单向哈希后的密码凭据。",
      "2. 饮食记录与餐次照片（Photos）：当您记录三餐与加餐时，我们会保存您录入的食物名称、克数、热量与三大营养素快照、个人食物库及每日营养目标。当您主动拍照或从系统相册选择餐次照片上传时，系统会自动按 EXIF 方向校正并剥离照片中的 EXIF 拍摄设备信息与 GPS 地理位置元数据，转码为 WebP 主图与缩略图存储于腾讯云对象存储（COS）。未在您主动选择照片时，我们绝不会在后台读取或扫描您的系统相册。",
      "3. 端侧离线白边贴纸抠图：移动客户端的食物白边贴纸效果在您的设备本地离线完成（基于端侧 U²-Netp ONNX 模型或 iOS Apple Vision 系统视觉能力）。生成的透明背景贴纸 PNG 仅缓存在您设备本机沙盒中用于日记展示，不会上传至第三方抠图服务。",
      "4. 身体指标与个人资料（Health）：当您主动填写或记录时，我们会保存您的个人基础资料（性别、身高、目标体重）以及持续测量的体重（kg）、体脂率（%）、晨间/晚间收缩压与舒张压（mmHg）、测量日期时段与备注，仅用于向您本人呈现身体变化曲线与目标差距。",
      "5. 每日补剂与本机本地提醒通知：我们会同步保存您的个人补剂库配置（名称、规格、常规时段/星期计划或按需模式）及每日补剂服用打卡快照。补剂按时提醒功能通过设备操作系统的本地通知（Local Notifications）在端侧直接调度，不接入第三方商业推送画像 SDK。",
      "6. 力量训练记录（Fitness）：当您使用训练打卡功能时，我们会保存您的个人动作清单、按日期逐组记录的重量（kg）与次数（reps）、单次总容量及个人历史最佳（PR）对比快照。",
    ],
  },
  {
    heading: "三、自带密钥（BYOK）AI 估算与本机加密存储",
    paragraphs: [
      "本应用的“AI 拍照估算”与“自然语言营养估算”属于完全可选的增强功能，采用用户自带 API Key（BYOK，支持 DeepSeek 或用户自行配置的 OpenAI 兼容多模态/文本端点）模式运行。",
      "您的 AI API Key 仅通过操作系统级安全存储（移动端 iOS Keychain / Android EncryptedSharedPreferences，即本机 SecureKeyValueStore；网页端仅限当前浏览器本地按账号隔离存储）加密保存在您的设备本机，绝不上传、中转、记录或备份至 BodyTrace 服务器。",
      "当您主动触发 AI 估算时，请求由您的设备直接发送至您所配置的第三方模型服务商接口（例如 api.deepseek.com 或您指定的兼容端点）。发送的食物描述或餐次图片将由该模型服务商按其隐私政策处理，请在启用前查阅并确认对应服务商的数据条款。",
    ],
  },
  {
    heading: "四、Apple HealthKit 健康同步（5.1.3 承诺）与桌面/锁屏小组件",
    paragraphs: [
      "1. Apple HealthKit 只读健康数据接入：仅当您在 iOS 设备上主动开启健康同步并明确授予 Apple Health（HealthKit）读取权限后，本应用才会在设备端只读访问两类数据：（a）活动与能量消耗数据（活动能量消耗 Active Energy Burned、静息/基础能量消耗 Basal Energy Burned、步数 Step Count 与体能训练记录 Workouts），默认仅在设备本机结合饮食记录计算热量收支；（b）身体测量样本（体重 Weight、体脂率 Body Fat Percentage、收缩压与舒张压 Blood Pressure），仅在您主动查看待导入预览并点击确认导入后，才写入您本人的个人健康手账。您可随时在 iOS“系统设置 → 健康 → 数据访问与设备”中撤回授权，撤回后不影响任何手动记录功能。",
      "可选的能量云同步默认关闭。仅在您另行同意后，将所选时段及后续每天的活动能量、静息能量、估算基础代谢与步数汇总按日期保存到当前服务器的个人账号，结合饮食记录计算个人热量收支与周期统计。不上传原始样本或训练明细。长期汇总可能反映作息和活动规律。可在设置中暂停上传或删除云端能量汇总，暂停或撤销系统读取权限不会删除历史。汇总保留至主动删除、清空记录或注销冷静期满后执行账号封存时删除。申请注销立即停传，恢复后需重新同意。",
      "2. Apple App Store 审核指南 5.1.3 专项承诺：通过 Apple HealthKit 读取的所有健康与运动数据绝不用于广告宣传、精准营销或数据挖掘，绝不发送给第三方 AI 模型，也绝不出售或共享给任何第三方广告商及数据经纪商。",
      "3. iOS 桌面与锁屏小组件（WidgetKit & App Group）：为提供 iOS 桌面与锁屏小组件的当日进度速览，本应用仅在设备本机受系统沙盒保护的 App Group 本地共享存储中写入非敏感的每日摘要数字（如当日热量进度、宏量营养素克数、补剂打卡进度、最新体重与热量收支摘要），绝不在小组件存储中保存任何身份认证令牌（Bearer Token）或 AI API Key，且在您退出登录、会话失效、清空全部历史记录或提交账号注销申请时立即清空。",
      "4. 可选的 1 对 1「饭搭子」共享小组件与 Apple APNs 推送：当您主动通过 6 位邀请码绑定一位专属饭搭子后，双方仅在绑定期间互相共享当日饮食记录与餐次打卡状态，绝不共享体重、体脂率、血压、手机号、邮箱或 AI 密钥；您可随时单独关闭「餐照缩略图」或「具体热量数值」共享，或一键解除绑定。为实现「提醒打卡」通知横幅与桌面小组件静默刷新，服务端会通过苹果原生 APNs 通道向您已注册的 iOS 设备发送推送（不接入任何第三方商业推送画像 SDK），并向设备签发仅限搭子小组件使用的受限刷新凭证（加密存于 iOS Shared Keychain，绝不写入明文 UserDefaults）；在解绑、退出登录、会话失效或提交账号注销申请时，相关推送令牌、受限凭证与本机搭子缩略图缓存均会立即清空。",
    ],
  },
  {
    heading: "五、Apple 隐私清单（PrivacyInfo.xcprivacy）对齐与零追踪承诺",
    paragraphs: [
      "我们严格遵循平台隐私规范（包括 iOS PrivacyInfo.xcprivacy 声明）：本应用收集并关联至您账号身份的数据类型仅限于手机号码（Phone Number）、电子邮箱（Email Address）、健康指标（Health）、健身训练（Fitness）以及您主动选择的餐次照片（Photos），且所有数据 100% 仅用于提供应用核心记录与同步功能（App Functionality）。",
      "我们不进行任何跨应用或跨网站追踪（NSPrivacyTracking = false），不接入任何第三方广告联盟 SDK、商业行为分析 SDK 或设备指纹追踪代码，亦不会将您的个人健康与饮食数据出售、出租或共享给广告商与数据经纪商。",
      "客户端仅因保存本地主题、离线缓存与桌面小组件脱敏快照（UserDefaults）、管理贴纸与缓存文件生命周期（FileTimestamp）以及计算动画帧与网络请求超时（SystemBootTime）调用必要的系统基础 API，绝不利用上述接口构建设备指纹。",
    ],
  },
  {
    heading: "六、数据存储安全、清空记录与账号注销（7 天冷静期）",
    paragraphs: [
      "1. 传输与存储安全：客户端与服务端通信全程采用 HTTPS/TLS 加密；云端数据库按用户唯一标识（userId）严格做资源归属隔离，单次写入支持幂等请求编号与乐观并发控制。",
      "2. 一键清空历史记录：您可随时在保持账号登录的状态下，通过“清空全部历史记录”（DELETE /api/v1/records）一次性硬删除名下全部饮食记录、餐次照片（同步清理腾讯云 COS 图片对象）、身体指标、补剂服用日志与力量训练打卡日志，同时立即清空本机桌面/锁屏小组件摘要快照。",
      "3. 账号注销与 7 天冷静期（DELETE /api/v1/account）：您可在移动客户端“设置 → 数据与账号 → 注销账号”提交注销申请。提交后：（a）服务端立即吊销该账号在所有设备上的登录会话令牌，当前客户端立即退出登录，并自动清除本机安全存储中的登录令牌、BYOK AI API Key、食物贴纸缓存、离线快照缓存、桌面/锁屏小组件（App Group）本地摘要及已调度的本地补剂提醒通知；（b）账号进入 7 天（168 小时）注销冷静期，以防误触操作；若您在 7 天冷静期内使用原手机号或原邮箱重新登录，系统将自动撤销注销申请并完整恢复您的历史数据；（c）若满 7 天未重新登录，账号将正式完成封存注销：原认证凭据将被清除，绑定的手机号与电子邮箱立即脱敏释放，社交搭子或桌面小组件等关联绑定关系一并解除；此后使用同一手机号或邮箱再次登录时，系统将为您创建全新的独立账号，绝不关联或读取已封存账号的任何历史数据。",
      `4. 彻底物理删除协助：若您希望在注销的同时立即物理清除全部云端业务记录与餐次照片，建议先执行“清空全部历史记录”再提交注销申请，或随时发送邮件至 ${LEGAL_CONTACT_EMAIL}，我们将在核实身份后于 15 个工作日内协助完成处理。`,
    ],
  },
  {
    heading: "七、未成年人保护、政策更新与联系方式",
    paragraphs: [
      "本应用主要面向成年用户提供日常健康记录工具。若您为未满 18 周岁的未成年人（尤其是未满 14 周岁的儿童），请在父母或法定监护人的陪同、指导及明确同意下使用本应用。",
      "当本应用的功能范围、数据处理方式或法律法规要求发生重大变更时，我们会同步更新本政策顶部“更新日期”，并通过客户端内协议页（支持云端动态同步与本机离线查阅）及网页端公开公示。",
      `运营主体：${LEGAL_OPERATOR_NAME}；隐私与个人信息保护联系邮箱：${LEGAL_CONTACT_EMAIL}。`,
    ],
  },
];

const TERMS_SECTIONS: LegalSection[] = [
  {
    heading: "一、协议确认与服务说明",
    paragraphs: [
      `本《用户协议》（以下简称“本协议”）由您与 ${LEGAL_OPERATOR_NAME}（以下简称“我们”）就使用 BodyTrace 网页端及移动客户端所订立。您通过手机号验证码或邮箱注册、登录及实际使用本应用，即表示您已阅读、理解并同意受本协议及《BodyTrace 隐私政策》的约束。`,
      "BodyTrace 提供个人饮食营养记录、官方食物成分参考查询、餐次照片与端侧白边贴纸日记、身体指标（体重/体脂率/血压）追踪、每日补剂计划与本地提醒、力量训练逐组打卡及可选的端侧自带密钥（BYOK）AI 估算工具。",
    ],
  },
  {
    heading: "二、账号注册、安全与合理使用",
    paragraphs: [
      "1. 您应使用本人合法持有的中国大陆手机号码或电子邮箱注册并登录本应用，妥善保管短信验证码、登录密码及已登录设备，不得借用、盗用他人号码或利用自动化脚本恶意刷取短信验证码接口。",
      "2. 您上传的餐次照片、自定义食物名称、动作名称与备注内容归您本人所有，但不得上传任何违反法律法规、侵犯他人合法权益、含有恶意代码或危害平台存储与运行安全的内容。",
      "3. 您不得对本应用的认证接口、限流机制、对象存储签名链接或数据库服务实施逆向破解、越权探测、高频抓取或拒绝服务攻击。",
    ],
  },
  {
    heading: "三、自带密钥（BYOK）AI 功能特别约定",
    paragraphs: [
      "本应用的 AI 营养估算能力由您自行提供并保存在设备本机的第三方模型服务商 API Key（如 DeepSeek 或 OpenAI 兼容接口）驱动，相关模型调用额度与费用由您与该第三方模型服务商直接结算，本应用不代收、不托管亦不截留您的 API Key。",
      "请您自行确保 API Key 的保管安全及与第三方服务商使用条款的合规性；因第三方模型接口限流、欠费、网络中断或模型输出幻觉导致的估算偏差或调用失败，您仍可随时使用本应用的手动食物库与官方《中国食物成分表》参考库正常记录。",
    ],
  },
  {
    heading: "四、非医疗健康参考免责声明（重要）",
    paragraphs: [
      "1. 非医疗器械与非诊疗意见：BodyTrace 并非医疗器械，亦不提供执业医疗或临床营养诊疗服务。应用内展示的食物热量与宏量营养素数据（包括参考库数值与 AI 估算结果）、BMI 分级、体重/体脂率/血压变化趋势、补剂服用打卡与提醒、力量训练容量与历史最佳（PR）统计，仅供个人日常健康生活方式记录与自我管理参考，在任何情况下均不构成医疗诊断、疾病筛查、处方用药指导或临床治疗方案。",
      "2. AI 与估算局限性：AI 拍照或文本估算受食材烹饪用油、隐藏调味料、拍摄角度、光线遮挡及大模型自身局限影响，可能与真实营养成分存在较大误差，请勿将其作为医学控糖、肾病限蛋白、过敏原排查或其他临床饮食处方的依据。",
      "3. 就医与安全提示：若您患有高血压、心血管疾病、糖尿病、代谢或肾脏疾病，正处于孕期/哺乳期，存在进食障碍风险，或在减脂增肌、服用膳食补剂、进行力量训练过程中出现头晕、胸闷、血压异常波动等任何身体不适，请立即停止相关计划并咨询执业医师或注册营养师。切勿依据本应用的记录数据自行停药、增减处方药剂量或采取极端节食与超负荷训练；遇紧急医疗情况请立即拨打急救电话或前往医院急诊。",
    ],
  },
  {
    heading: "五、数据管理、7 天冷静期注销与服务变更",
    paragraphs: [
      "1. 您对个人记录享有充分控制权，可随时通过“清空全部历史记录”清空业务数据，或通过“注销账号”发起 7 天冷静期注销流程。",
      "2. 注销申请一旦提交，所有已登录会话立即失效并退出；7 天冷静期内重新登录将自动撤销注销并恢复原有账号数据；满 7 天未登录的，账号正式封存、认证凭据清除且原手机号/邮箱立即释放，后续使用同一手机号或邮箱登录将作为全新独立账号处理，无法找回或合并已封存账号的历史记录。",
      "3. 我们将尽力保障服务的连续性与数据安全，但因基础云服务商维护、电信网络故障、不可抗力或个人项目迭代调整导致的服务中断或功能变更，我们将在合理范围内提前提示或提供数据导出/清理协助。",
    ],
  },
  {
    heading: "六、适用法律与联系我们",
    paragraphs: [
      "本协议的订立、生效、解释与争议解决适用中华人民共和国大陆地区法律法规。因本协议或使用本应用产生的争议，双方应首先友好协商解决。",
      `如您对本协议、账号注销或服务内容有任何疑问、建议或投诉，请发送邮件至 ${LEGAL_CONTACT_EMAIL} 与 ${LEGAL_OPERATOR_NAME} 联系。`,
    ],
  },
];

export const PRIVACY_DOCUMENT: LegalDocumentPayload = {
  title: "BodyTrace 隐私政策",
  effectiveDate: LEGAL_EFFECTIVE_DATE,
  updatedAt: LEGAL_UPDATED_AT,
  sections: PRIVACY_SECTIONS,
};

export const TERMS_DOCUMENT: LegalDocumentPayload = {
  title: "BodyTrace 用户协议",
  effectiveDate: LEGAL_EFFECTIVE_DATE,
  updatedAt: LEGAL_UPDATED_AT,
  sections: TERMS_SECTIONS,
};

export function getLegalDocument(kind: LegalDocKind): LegalDocumentPayload {
  return kind === "privacy" ? PRIVACY_DOCUMENT : TERMS_DOCUMENT;
}

export function getLegalApiPayload(): LegalApiPayload {
  return {
    updatedAt: LEGAL_UPDATED_AT,
    operatorName: LEGAL_OPERATOR_NAME,
    contactEmail: LEGAL_CONTACT_EMAIL,
    privacy: PRIVACY_DOCUMENT,
    terms: TERMS_DOCUMENT,
  };
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * 渲染零外部依赖、支持浅色（#F9F8F6 暖米灰杂志画布）与系统深色模式的独立静态 HTML。
 * 用于生成移动仓库 docs/legal_web/privacy.html 与 terms.html，确保与 API / Next.js 页面逐字同源。
 */
export function renderStandaloneLegalHtml(kind: LegalDocKind): string {
  const doc = getLegalDocument(kind);
  const siblingHref = kind === "privacy" ? "./terms.html" : "./privacy.html";
  const siblingLabel = kind === "privacy" ? "查阅《BodyTrace 用户协议》" : "查阅《BodyTrace 隐私政策》";
  const badgeLabel = kind === "privacy" ? "PRIVACY POLICY · 隐私与数据透明" : "TERMS OF SERVICE · 服务与使用约定";

  const sectionsHtml = doc.sections
    .map(
      (section) => `      <section class="card">
        <h2>${escapeHtml(section.heading)}</h2>
${section.paragraphs.map((p) => `        <p>${escapeHtml(p)}</p>`).join("\n")}
      </section>`,
    )
    .join("\n\n");

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(doc.title)} · BodyTrace</title>
  <!-- TODO(pre-release): 正式上架前请在单一数据源同步替换最终运营主体名称（当前 ${escapeHtml(LEGAL_OPERATOR_NAME)}）与官方联系邮箱（当前 ${escapeHtml(LEGAL_CONTACT_EMAIL)}）并重新导出 -->
  <style>
    :root {
      --bg: #F9F8F6;
      --surface: #FFFFFF;
      --ink: #1D1D1F;
      --muted: #6E6D70;
      --subtle: #8E8D92;
      --pill-bg: #EFECE6;
      --pill-ink: #315B43;
      --accent: #315B43;
      --shadow: 0 8px 24px rgba(0, 0, 0, 0.035);
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #141715;
        --surface: #1E2520;
        --ink: #EEF2E9;
        --muted: #A9B4A7;
        --subtle: #7F8B7E;
        --pill-bg: #28342C;
        --pill-ink: #B7D3A2;
        --accent: #B7D3A2;
        --shadow: 0 10px 28px rgba(0, 0, 0, 0.24);
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif;
      line-height: 1.75;
      -webkit-font-smoothing: antialiased;
    }
    .container {
      max-width: 720px;
      margin: 0 auto;
      padding: 40px 20px 72px;
    }
    header {
      margin-bottom: 28px;
    }
    .eyebrow {
      display: inline-block;
      padding: 6px 14px;
      border-radius: 999px;
      background: var(--pill-bg);
      color: var(--pill-ink);
      font-size: 12px;
      font-weight: 600;
      letter-spacing: 0.06em;
    }
    h1 {
      margin: 16px 0 10px;
      font-size: 30px;
      line-height: 1.28;
      letter-spacing: -0.02em;
    }
    .meta {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
    }
    .meta a, footer a {
      color: var(--accent);
      text-decoration: none;
      font-weight: 500;
    }
    .meta a:hover, footer a:hover {
      text-decoration: underline;
    }
    .stack {
      display: flex;
      flex-direction: column;
      gap: 16px;
    }
    .card {
      background: var(--surface);
      border-radius: 24px;
      padding: 24px 26px;
      box-shadow: var(--shadow);
    }
    .card h2 {
      margin: 0 0 12px;
      font-size: 17px;
      line-height: 1.45;
      letter-spacing: -0.01em;
    }
    .card p {
      margin: 0 0 12px;
      font-size: 14.5px;
      color: var(--muted);
      text-align: justify;
    }
    .card p:last-child {
      margin-bottom: 0;
    }
    footer {
      margin-top: 32px;
      padding: 0 4px;
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      font-size: 13px;
      color: var(--subtle);
    }
  </style>
</head>
<body>
  <main class="container">
    <header>
      <span class="eyebrow">${escapeHtml(badgeLabel)}</span>
      <h1>${escapeHtml(doc.title)}</h1>
      <p class="meta">
        生效日期：${escapeHtml(doc.effectiveDate)} · 更新日期：${escapeHtml(doc.updatedAt)} · 运营方：${escapeHtml(LEGAL_OPERATOR_NAME)} · 联系邮箱：<a href="mailto:${escapeHtml(LEGAL_CONTACT_EMAIL)}">${escapeHtml(LEGAL_CONTACT_EMAIL)}</a>
      </p>
    </header>

    <div class="stack">
${sectionsHtml}
    </div>

    <footer>
      <span>${escapeHtml(LEGAL_OPERATOR_NAME)} · 记录当下，看见变化</span>
      <a href="${siblingHref}">${escapeHtml(siblingLabel)} →</a>
    </footer>
  </main>
</body>
</html>
`;
}
