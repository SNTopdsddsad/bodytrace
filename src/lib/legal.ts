/**
 * BodyTrace 隐私政策与用户协议单一数据源。
 *
 * 供以下入口统一复用，确保云端 API、Next.js 公开网页与独立静态 HTML 完全同源：
 * - GET /api/v1/legal
 * - /privacy 与 /terms 公开页面
 * - docs/legal_web/privacy.html 与 terms.html 独立零依赖导出
 */

// TODO(pre-release): 每次发布前核对运营主体、联系邮箱及 iOS 隐私清单的披露内容。
// 正式对外运营主体名称与官方联系邮箱（与客户端 LegalConstants 保持单一数据源一致）
export const LEGAL_OPERATOR_NAME = "BodyTrace（aigcwe.com）";
export const LEGAL_CONTACT_EMAIL = "xuwudi404@outlook.com";

export const LEGAL_EFFECTIVE_DATE = "2026-12-09";
export const LEGAL_UPDATED_AT = "2026-12-25";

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
      "1. 账号认证信息（手机号 / 电子邮箱 / Apple 账号）：当您使用中国大陆手机号（+86）注册或登录时，我们会收集您的手机号码并通过阿里云短信服务发送一次性登录验证码；服务端仅保存带密钥的单向验证码摘要与防刷频控计数，不存储明文验证码。手机注册账号在数据库内自动生成的 .invalid 占位地址仅用于认证架构兼容，不会对外展示或用于邮件营销。若您使用历史邮箱账号登录，我们会保存您的注册邮箱及高强度单向哈希后的密码凭据。",
      "在 iOS 选择“通过 Apple 登录”时，我们向 Apple 验证您的身份，保存 Apple 为本应用提供的用户标识，并使用您首次授权分享的姓名生成初始昵称。若您选择“隐藏邮件地址”，Apple 会向我们提供邮件转发地址。我们仅使用经 Apple 验证且未被其他账号占用的邮箱，其他情况下使用内部占位地址，不会因邮箱相同而自动合并账号。为防止重复登录请求，我们短期保存身份令牌的摘要。为在注销时撤销授权，我们加密保存向 Apple 换取的刷新令牌。",
      "2. 饮食记录与餐次照片（Photos）。我们会保存您录入的食物名称、克数、热量与三大营养素快照、个人食物库及每日营养目标。手动录入或通过标签识别保存的个人食物，即使包含品牌或条形码，也不会自动提交到公共食物候选池。",
      "在 iOS 的「AI 拍记」中，「同时保存餐照到手账」首次默认勾选。本机会记住当前账号的选择。勾选时，您确认记餐后，本次全部餐照都会上传到云端手账，包括未选给 AI 识别的照片。取消勾选后，确认记餐只保存营养记录，不上传餐照到手账。您也可以选择「仅存餐照」，确认保存后只上传餐照到手账，不会自动调用 AI。",
      "手账餐照会按 EXIF 方向校正，移除拍摄设备和 GPS 定位信息，并转为 WebP 主图与缩略图，存储于腾讯云对象存储（COS）。查看餐照时，服务端会核对访问权限并生成临时链接。持有链接的人在有效期内可以查看对应图片，请勿转发。",
      "为方便恢复未提交的选图，本机会暂存餐照草稿。拍摄时是否另存到系统相册，取决于「同步保存到系统相册」设置和系统授权，与是否保存到手账相互独立。我们不会在后台读取或扫描您的系统相册。",
      "3. 端侧离线白边贴纸抠图：移动客户端的食物白边贴纸效果在您的设备本地离线完成（基于端侧 U²-Netp ONNX 模型或 iOS Apple Vision 系统视觉能力）。生成的透明背景贴纸 PNG 仅缓存在您设备本机沙盒中用于日记展示，不会上传至第三方抠图服务。",
      "4. 身体指标与个人资料（Health）：当您主动填写、记录或确认导入时，我们会保存您的个人基础资料（性别、身高、目标体重）以及持续测量的体重（kg）、体脂率（%）、晨间/晚间收缩压与舒张压（mmHg）、测量日期、时间及备注，用于展示身体变化趋势与目标差距。计算热量收支时，我们也会根据身高、体重及您填写的性别估算基础代谢。",
      "5. 每日补剂打卡：我们会同步保存您的个人补剂库配置（名称、规格、常规时段/星期计划或按需模式）及每日补剂服用打卡快照。",
      "6. 力量训练记录（Fitness）：当您使用训练打卡功能时，我们会保存您的个人动作清单、按日期逐组记录的重量（kg）与次数（reps）、单次总容量及个人历史最佳（PR）对比快照。",
      "7. 生理期记录（可选）：仅当您在健康页主动开启「生理期记录」功能后，我们才会通过 HTTPS 加密同步保存您主动录入的经期起止日期、当日流量、体感标签与个人笔记，以便您在多台设备间同步查看与统计历史周期。生理期记录严格按账号隔离，绝不与「饭搭子」共享，绝不写入桌面小组件，绝不发送给第三方 AI 模型，亦不用于任何广告或追踪。您可随时在「生理期设置」中关闭卡片（保留云端历史）或选择「清除生理期记录并关闭」立即永久删除云端数据；一键清空全部历史记录或账号注销冷静期满执行删除时亦会同步永久清除。",
    ],
  },
  {
    heading: "三、云端 AI 营养估算与食品标签识别隐私说明",
    paragraphs: [
      "1. 云端 AI 为可选功能。首次使用饮食估算、食物名称营养帮填或食品标签识别前，我们会征求您的同意。同意状态按账号跨设备同步，您可以在设置中撤回。不同意或撤回后仍可手动记餐或仅保存餐照。",
      "在已同意的情况下，使用「AI 拍记」拍照或选图后，1 至 3 张餐照会自动进入识别，超过 3 张时只发送您选中的最多 3 张。恢复餐照草稿不会自动识别。取消「同时保存餐照到手账」只影响手账保存，不会撤销已发出的识别请求。",
      "2. AI 识别与手账保存分开处理。图片经客户端压缩、移除 EXIF 和 GPS 信息后，通过 HTTPS 发送至 BodyTrace 服务端。AI 网关会再次清除元数据，识别用的图片仅在请求期间通过内存处理，即用即焚，绝不持久化存储于腾讯云对象存储（COS）、服务器磁盘、临时文件或数据库中，也不在日志中记录图片内容。您确认保存到手账的餐照按本政策第二章另行上传和存储。",
      "3. 为提供识图和营养估算服务，BodyTrace 会根据功能将您提交的餐照、食品标签图片或食物描述转发给中国境内的第三方 AI 服务商，包括阿里云百炼和 DeepSeek。多轮估算还可能发送本次对话最近 6 条消息、当前营养草稿及匹配的个人食物库条目（食物编号、名称、品牌、份量和营养值）。品牌联网查询可能使用食物描述、名称或品牌作为搜索词。",
      "我们不会附加您的账号资料（不含 userId、手机号、电子邮箱或设备标识符）。请避免在图片和描述中包含个人隐私信息。根据商业接口的数据安全承诺，您的输入与输出内容绝不用于第三方大模型训练。",
      "4. 严格遵守 Apple Guideline 5.1.3 与健康指标物理隔离：服务端 AI 处理模块在代码架构上与健康同步、生理期记录及身体测量模块实施严格物理隔离，绝不读取、拼接或将任何 Apple HealthKit 健康与运动数据、生理期记录以及您的体重、体脂率、血压、身高、性别等身体测量数据发送给第三方 AI 模型。",
    ],
  },
  {
    heading: "四、Apple 健康（HealthKit）与桌面、锁屏小组件",
    paragraphs: [
      "1. 关联 Apple 健康。您主动关联或补充授权时，BodyTrace 会请求读取权限。您可以逐项选择，也可以随时在“健康”App 中更改授权。未授权的项目可能无法显示，不影响手动记餐或记录身体指标。",
      "BodyTrace 会根据您的授权读取活动能量、静息能量和步数，用于展示运动情况和计算热量收支。经您授权读取的步行和跑步距离、爬楼层数、活动圆环、体能训练明细、睡眠、静息心率、心率变异性（HRV）、心肺适能（最大摄氧量）、血氧饱和度、呼吸频率、饮水量和咖啡因摄入量仅用于本机健康看板，不上传到 BodyTrace 账号。",
      "2. 导入身体指标。获得授权后，BodyTrace 会读取近 30 天的体重、体脂率和血压（收缩压、舒张压），在本机核对重复记录并提供预览。只有您勾选并确认导入后，我们才会将所选记录的数值、日期、时间及来源备注保存到您的 BodyTrace 账号。",
      "3. 记录饮水。仅当您主动记水时，BodyTrace 才会按需申请饮水写入权限。授权后，饮水量和时间会写入 Apple 健康。您可以在饮水详情中撤销列表内由 BodyTrace 写入的记录。BodyTrace 不会向 Apple 健康写入其他数据。Apple 健康中的记录是否通过 iCloud 同步，取决于您的系统设置。",
      "4. 能量云同步默认关闭。关联 Apple 健康后，您仍可只在本机查看数据。只有您在“能量云同步”中确认开启后，当前设备才会向您的 BodyTrace 账号上传每日活动能量、静息能量、估算基础代谢和步数汇总，用于热量收支和周期统计。此功能不上传原始样本或训练明细。长期汇总可能反映您的作息和活动规律。",
      "首次同步和手动补传可选择近 30 天或近 90 天。开启后，打开或返回应用时通常会自动更新近 7 天的汇总。未完成的同步会在近 90 天范围内重试。换设备时，确认由新设备接替同步后，原设备会停止上传。",
      "您可以在“设置与账号”中断开本机的 Apple 健康关联，或进入“能量云同步”暂停所有设备的上传、删除云端汇总。断开关联、暂停同步或撤销系统读取权限都不会删除已有云端汇总。清空历史记录会停传并删除云端汇总。申请注销后立即停传，冷静期满删除账号时一并删除汇总。重新开启同步需要您再次确认。",
      "5. 健康数据的用途限制。通过 Apple HealthKit 读取的所有健康与运动数据绝不用于广告宣传、精准营销或数据挖掘，绝不发送给第三方 AI 模型，也绝不出售或共享给任何第三方广告商及数据经纪商。",
      "6. 桌面与锁屏小组件（WidgetKit）。为展示当日进度，BodyTrace 会在本机的 App Group 共享目录中保存热量、营养素、补剂打卡进度及最近体重等摘要。主屏幕小组件可以显示体重。锁屏小组件可显示热量和补剂打卡进度，不显示体重。共享快照不包含主账号登录令牌。退出登录、会话失效、清空历史记录或申请注销时，应用会清除本机快照。",
      "7. 饭搭子共享与推送。通过 6 位邀请码与一位饭搭子绑定后，您和饭搭子可互相查看当日（北京时间）的饮食摘要和餐次打卡状态。每次绑定时，双方默认共享餐照缩略图和热量，范围包括绑定前已保存的当日记录。共享的热量包括每餐热量、当日总摄入、目标和剩余热量。我们不会向饭搭子共享您的体重、体脂率、血压、手机号或邮箱。",
      "开启餐照共享时，饭搭子和对方的桌面小组件每个用餐时段最多可看到 3 张餐照缩略图。即使未指定封面，系统也会自动选图。设置封面只决定哪张照片优先展示，其他餐照仍可能共享。",
      "您可在「饭搭子」的「同桌设置」中分别关闭餐照或热量共享，也可解除绑定。关闭餐照共享或解除绑定后，我们不再向对方签发新的餐照链接。已签发的链接自签发起最长 15 分钟有效，无法撤回对方已经保存的图片。",
      "为发送「提醒打卡」通知和静默刷新桌面小组件，我们通过 Apple 推送通知服务（APNs）向已注册的 iOS 设备发送推送，不接入第三方商业推送画像 SDK。设备持有的刷新凭证仅供饭搭子小组件使用，加密存储在 iOS 共享钥匙串中，不以明文写入 UserDefaults。解绑、退出登录、会话失效或申请注销时，应用会清除相关推送令牌、刷新凭证和本机搭子缩略图缓存。",
    ],
  },
  {
    heading: "五、Apple 隐私清单（PrivacyInfo.xcprivacy）对齐与零追踪承诺",
    paragraphs: [
      "我们严格遵循平台隐私规范（包括 iOS PrivacyInfo.xcprivacy 声明）：本应用收集并关联至您账号身份的数据类型仅限于手机号码（Phone Number）、电子邮箱（Email Address）、可选姓名（Name）、账号标识（User ID）、用于饭搭子推送和小组件刷新的设备标识（Device ID）及推送令牌、健康指标（Health）、健身训练（Fitness）、购买与权益核验记录（Purchases，在您购买、恢复或核销 BodyTrace Pro 会员时核验交易凭证并记录交易标识、状态与到期时间，绝不收集银行卡号或支付密码）以及您主动选择的餐次照片（Photos），且所有数据 100% 仅用于提供应用核心记录、权益核验与跨端同步功能（App Functionality）。",
      "我们不进行任何跨应用或跨网站追踪（NSPrivacyTracking = false），不接入任何第三方广告联盟 SDK、商业行为分析 SDK 或设备指纹追踪代码，亦不会将您的个人健康与饮食数据出售、出租或共享给广告商与数据经纪商。",
      "iOS 客户端通过 UserDefaults 保存界面偏好和小组件授权状态等设置，通过 FileTimestamp 管理贴纸与缓存文件，通过 SystemBootTime 计算动画帧和网络请求超时。我们不会利用这些接口构建设备指纹。账号离线快照、生理期缓存、餐照缓存和小组件快照保存在本机文件中，应用会将这些缓存目录标记为排除系统备份。",
    ],
  },
  {
    heading: "六、数据存储安全、清空记录与账号注销（7 天冷静期）",
    paragraphs: [
      "1. 传输与存储安全：客户端与服务端通信全程采用 HTTPS/TLS 加密；云端数据库按用户唯一标识（userId）严格做资源归属隔离，单次写入支持幂等请求编号与乐观并发控制。",
      "2. 一键清空历史记录：您可在登录后通过“清空全部历史记录”（DELETE /api/v1/records）一次性硬删除名下全部饮食记录、餐次照片（同步清理腾讯云 COS 图片对象）、身体指标、补剂服用日志、力量训练打卡日志、云端能量汇总与云端生理期记录，同时清空本机桌面和锁屏小组件摘要快照。iOS 客户端清空后需要重新登录。清空 BodyTrace 记录不会删除 Apple 健康中的记录。",
      "3. 账号注销与 7 天冷静期：在移动客户端提交注销申请后，我们会立即使所有设备的会话失效，解除饭搭子绑定并停用相应推送。当前客户端会退出登录并清除本机登录凭据、离线缓存和小组件摘要。7 天（168 小时）内使用原登录方式重新登录，将自动撤销申请并恢复原账号和历史记录。饭搭子关系和能量云同步需重新开启。",
      "冷静期满未重新登录，我们将删除账号、手机号、邮箱、认证凭据、个人资料、食物库、饮食和健康记录等个人数据，并删除云端照片及缩略图。再次注册将创建独立的新账号，无法找回或合并原有记录。通过 Apple 登录的用户提交申请时，我们会向 Apple 申请撤销授权。冷静期内保留登录关联以便恢复，期满后删除关联。若外部服务暂时不可用，仅保留重试所需的照片对象标识或加密授权令牌，处理成功后清除。",
      "您可在提交申请后 30 天内凭注销回执查询处理状态。iOS 查询入口仅限提交申请的本机登录页。重新登录、切换服务或卸载应用后，本机会清除回执。请妥善保管回执，持有者可查看进度，但不能访问账号资料。服务端仅保存回执摘要和必要的进度信息，回执到期后清理。如需协助，请通过下方邮箱联系我们。",
      "4. 购买记录：注销不会停止 App Store 订阅的自动续订。如需停止扣费，请在 iOS 系统订阅设置中取消。为处理恢复购买、续订、退款和防止重复领取，我们会保留与原账号解除关联的 Apple 交易标识、交易绑定标记、产品、状态、交易时间等必要账务信息。主动恢复购买时，我们向 Apple 核验应用与购买凭证，确认当前 App Store 账号拥有对应购买。恢复仅涉及会员权益，无法恢复已删除的个人记录。",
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
      `本《用户协议》（以下简称“本协议”）由您与 ${LEGAL_OPERATOR_NAME}（以下简称“我们”）就使用 BodyTrace 网页端及移动客户端所订立。您使用手机号验证码、邮箱或“通过 Apple 登录”功能注册、登录及实际使用本应用，即表示您已阅读、理解并同意受本协议及《BodyTrace 隐私政策》的约束。`,
      "BodyTrace 提供个人饮食营养记录、官方食物成分参考查询、餐次照片与端侧白边贴纸日记、身体指标（体重/体脂率/血压）追踪、每日补剂计划与打卡、力量训练逐组打卡、云端托管 AI 营养估算与食品标签识别，以及可选的 BodyTrace Pro 会员增值服务。",
    ],
  },
  {
    heading: "二、账号注册、安全与合理使用",
    paragraphs: [
      "1. 您应使用本人合法持有的中国大陆手机号码、电子邮箱或 Apple 账号注册并登录本应用，妥善保管短信验证码、登录密码及已登录设备，不得借用、盗用他人号码或利用自动化脚本恶意刷取短信验证码及云端 AI 识图/估算配额接口。",
      "2. 您上传的餐次照片、自定义食物名称、动作名称与备注内容归您本人所有，但不得上传任何违反法律法规、侵犯他人合法权益、含有恶意代码或危害平台存储与运行安全的内容。",
      "3. 您不得对本应用的认证接口、限流配额机制、会员权益核验凭证、兑换码、对象存储签名链接或数据库服务实施逆向破解、越权探测、高频抓取或拒绝服务攻击。",
    ],
  },
  {
    heading: "三、云端 AI 营养估算与食品标签识别服务约定",
    paragraphs: [
      "1. 托管算力与知情开启：本应用的 AI 饮食估算、食物名称帮填与食品配料表/营养成分表识别功能由 BodyTrace 服务端托管网关统一提供（底层调用中国大陆境内合规备案的商业视觉与文本大模型，包括阿里云百炼与 DeepSeek 官方商业接口），无需您自行配置或保管第三方 API Key。首次使用前须阅读并确认云端 AI 数据处理说明。AI 网关仅在处理请求期间使用识别图片。您确认保存到云端手账的餐照将按《隐私政策》第二章另行存储。",
      "2. 每日配额与免费托底保障：为保障服务稳定与算力公平分配，服务端按北京时间自然日（00:00 自动重置）及每分钟请求频率实行分层额度管理（免费版与 BodyTrace Pro 会员版分别享有对应的每日识图与文本估算次数，具体额度以应用内实时展示为准）。当当日免费 AI 次数用尽或上游模型接口出现网络波动时，您仍可随时免费使用手动录入、个人食物库与《中国食物成分表》官方参考库正常完成记账。",
    ],
  },
  {
    heading: "四、BodyTrace Pro 会员订阅规则",
    paragraphs: [
      "1. 会员权益与套餐类型：本应用的核心饮食、补剂、身体指标、力量训练打卡与每日基础 AI 拍记功能永久免费开放，您的历史记录绝不因未开通或停止续费会员而被锁定。您可自愿选购 BodyTrace Pro 会员增值服务（含更高每日 AI 识图与文本估算额度、高精视觉模型与品牌新品联网核查、90 天及以上长周期趋势对比、全套桌面小组件及专属手账高定装帧皮肤等）。Pro 会员还可导出饮食、身体指标、补剂打卡和力量训练四类记录的全部历史。会员方案包括连续包月、连续包年及终身买断（早鸟终身版），具体价格、权益与每日算力上限以应用内购买页公示为准（终身买断版一次性付费后永久解锁 Pro 功能，并享有每日专属高速识图与文本估算算力保障）。",
      "2. 自动续订与扣费规则：若您通过 Apple 应用内购买（App Store / StoreKit）订阅连续包月或连续包年方案，费用将在确认购买时从您的 Apple ID 账户扣取。除非您在当前订阅周期结束前至少 24 小时关闭自动续订，否则订阅将自动续期，Apple ID 账户会在当前周期届满前 24 小时内按所选方案价格扣取下一计费周期费用。",
      "3. 免费试用与取消规则：对于包含免费试用期（如连续包年方案附带的 7 天免费试用）的订阅，试用期内首次扣费为 0 元；若您不希望在试用期届满后转为正式付费订阅，请在免费试用期结束前至少 24 小时前往 iOS“系统设置 → 顶部 Apple ID 头像 → 订阅 → BodyTrace”中取消订阅，取消后不产生任何违约费用。若您在免费试用期内直接购买其他正式方案，尚未用完的免费试用期将自动失效；同一 Apple ID 或同一 BodyTrace 账号仅可享受一次免费试用。",
      "4. 兑换码按限定次数与有效期核销，不可折现或转让。更换设备后可在购买页选择“恢复购买”。原 BodyTrace 账号仍存在或处于注销冷静期时，请登录原账号恢复。原账号正式删除后，您可在新账号中使用原 App Store 购买账号恢复本人仍有效的订阅或未退款的终身买断。我们需要 Apple 提供的有效购买凭证与应用凭证来确认归属，无法核验时请联系支持。恢复购买不会找回原账号或历史记录。",
      "5. 注销 BodyTrace 账号不会自动取消 Apple 订阅。如需停止扣费，请在 iOS 系统设置中取消自动续订。涉及 App Store 账单的退款申请须按 Apple 官方规则向 Apple 提交，退款生效后对应会员权益将同步收回。",
    ],
  },
  {
    heading: "五、非医疗健康参考免责声明（重要）",
    paragraphs: [
      "1. 非医疗器械与非诊疗意见：BodyTrace 并非医疗器械，亦不提供执业医疗或临床营养诊疗服务。应用内展示的食物热量与宏量营养素数据（包括参考库数值、配料表识别换算结果与 AI 估算结果）、BMI 分级、体重/体脂率/血压变化趋势、补剂服用打卡、力量训练容量与历史最佳（PR）统计，仅供个人日常健康生活方式记录与自我管理参考，在任何情况下均不构成医疗诊断、疾病筛查、处方用药指导或临床治疗方案。",
      "2. AI 估算与食品标签识别局限性：AI 拍照估算、文本估算及食品配料表/营养成分表自动识别与单位折算（如千焦转千卡、按每份折算每 100g 或纯配料表排序估算），受食材烹饪用油、隐藏调味料、包装反光褶皱、厂家配方批次变更及大模型自身局限影响，可能与真实营养成分存在误差，保存前请对照实物包装原文核对，切勿将其作为医学控糖、控钠、肾病限蛋白、严重食物过敏原排查或其他临床饮食处方的依据。",
      "3. 就医与安全提示：若您患有高血压、心血管疾病、糖尿病、代谢或肾脏疾病，正处于孕期/哺乳期，存在进食障碍风险，或在减脂增肌、服用膳食补剂、进行力量训练过程中出现头晕、胸闷、血压异常波动等任何身体不适，请立即停止相关计划并咨询执业医师或注册营养师。切勿依据本应用的记录数据自行停药、增减处方药剂量或采取极端节食与超负荷训练；遇紧急医疗情况请立即拨打急救电话或前往医院急诊。",
    ],
  },
  {
    heading: "六、数据管理、7 天冷静期注销与服务变更",
    paragraphs: [
      "1. 您对个人记录享有充分控制权，可随时通过“清空全部历史记录”清空业务数据，或通过“注销账号”发起 7 天冷静期注销流程（若您持有自动续订中的 Apple ID 订阅，请先前往 iOS 系统订阅设置取消自动续订）。",
      "2. 注销申请一旦提交，所有已登录会话立即失效并退出；7 天冷静期内重新登录将自动撤销注销并恢复原有账号数据；满 7 天未登录的，我们将删除原账号、认证凭据、个人记录与照片，原手机号和邮箱可以重新注册。新账号无法找回或合并原有历史记录。您可在申请后 30 天内凭回执查询注销进度。",
      "3. 我们将尽力保障服务的连续性与数据安全，但因基础云服务商维护、电信网络故障、不可抗力或项目迭代调整导致的服务中断或功能变更，我们将在合理范围内提前提示或提供数据导出/清理协助。",
    ],
  },
  {
    heading: "七、适用法律与联系我们",
    paragraphs: [
      "本协议的订立、生效、解释与争议解决适用中华人民共和国大陆地区法律法规。因本协议或使用本应用产生的争议，双方应首先友好协商解决。",
      `如您对本协议、会员订阅、账号注销或服务内容有任何疑问、建议或投诉，请发送邮件至 ${LEGAL_CONTACT_EMAIL} 与 ${LEGAL_OPERATOR_NAME} 联系。`,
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
