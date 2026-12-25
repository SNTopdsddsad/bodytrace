# BodyTrace · 饮食与健身记录

记录每天的饮食和身体变化。多用户，手机号验证码登录，首次验证自动注册；原邮箱账号继续使用邮箱密码登录。

当前版本（v1）支持**饮食与身体指标记录**：食物库、四餐记录、每日目标、营养趋势，以及体重、体脂率和血压的持续记录。

## 功能

- **今日总览**：热量环 + 蛋白/碳水/脂肪进度条，一眼看到"今天还能吃多少"
- **饮食日记**：按日期翻阅，早/午/晚/加餐四区；添加食物支持 **最近吃过 / 收藏 / 搜索 / 官方参考库 / AI 营养估算（DeepSeek 官方直连）**，并支持**一键复用历史餐次**（空餐直接提示近 14 天最近一次同餐次，标题栏「复用」可挑近 14 天同餐次或全部餐次，单事务原子写入且沿用原营养基准，不复制餐照）；克数可改可删，营养值自动重算；每餐可独立上传最多 6 张照片，没有食物也能保存；在餐次区查看、补传和删除，删除食物保留照片
- **AI 营养估算（DeepSeek 官方 BYOK）**：在主手账的「AI 估算」或食物库的「AI 帮填」使用自己的 DeepSeek API Key，默认模型为 `deepseek-flash`。密钥保存在本机浏览器，退出或切换账号时清除。每次生成草稿前都会调用官方 `POST /v1/tools/search`。搜索词取自当前描述和草稿食物名，超过查询长度预算时会额外调用一次模型，从全文提取食品、品牌和规格。帮填直接用表单里的名称和品牌检索，并保留等待期间手工更改的数值。浏览器将网页摘要、相关对话、公开成分表及匹配的个人食物交给模型生成草稿。对话中可查看检索到的网页，搜索无结果时会注明，搜索失败可手动重试。网页搜索有结果时按次计费，提取搜索词和生成草稿按模型用量计费。[官方搜索接口与计费说明](https://api-docs.deepseek.com/zh-cn/guides/search/)
- **AI 草稿记餐**：可以调整克数和营养值，选择一次性记入或同时存入个人库。修改个人库食物的名称或营养值后，本次按修改值保存快照。只改份量的追问沿用原来的营养基准。追问移除的待记食物会从当前清单删除，已记入项会保留。食物已存入个人库但记餐明确失败时，重试会复用已创建的食物。
- **食物参考库**：内置《中国食物成分表（标准版第6版）》1677 种食物（数据来自 [Sanotsu/china-food-composition-data](https://github.com/Sanotsu/china-food-composition-data)，个人学习研究用途），添加食物时可搜索官方数值一键抄录进自己的库。来源条目编号和营养值均匹配时复用已有副本
- **食物库**：响应式卡片网格，平板、桌面和大屏每行展示 2 / 3 / 4 种食物，窄屏单列；营养按每 100g 录入（照抄包装袋营养成分表即可）；可设"一份 = 多少克"快捷录入；注册时自动预置 24 种常见食物。保存个人食物时，即使填写品牌或条形码，也不会自动投递到公共食物候选池。
- **每日目标** + **30 天趋势图**（热量柱状 + 蛋白质折线 + 目标参考线）
- **个人资料**：身高/性别/目标体重，可分次填写；体重来自最新测量，数据齐全时自动计算 BMI（中国成人标准分级）和目标体重差距
- **身体变化**：持续记录体重、体脂率和血压，支持补录、同日多次测量、备注、修改和删除；血压分晨间/夜间记录，趋势同屏对比。按近 7 / 30 / 90 天或全部回看趋势和历史。最新体重同步到个人资料；原资料体重仅保留作参考，不自动生成历史。
- **每日补剂**：独立页面 `/supplements`，按服用时段（晨起空腹、随早/午/晚餐、训练前后、睡前、随时）一键勾选或“本时段全服”批量记录；支持同一补剂一天多时段与不同时段不同份数、按星期频率、按需常备快点与临时记录；计量极简（必填数量+单位，单份规格为可选短文本，不做跨补剂成分叠加），内置 8 个常见冷启动模板和近 14/30 天客观服用规律点阵；服用记录保存历史快照，修改、暂停或删除补剂库条目不影响历史记录。
- **力量训练**：在 `/workouts` 按日期打卡，逐组填写重量和次数，支持带入上次、复制上一组、全组加减 2.5 kg 或同步为首组重量。「管理动作」可从 12 个模板添加动作，也可改名、排序、归档、恢复或删除，历史打卡保留快照。「周复盘」按自然周比较训练天数、组数和容量。单动作详情可查看历次表现，走势图标出所选范围峰值和刷新历史新高的记录。
- **清空本餐**：首页或饮食日记中打开餐卡「⋯」，确认日期和数量后，一次清空这一餐的食物和照片。餐照加载失败时保留位置和计数，可点击重试。其他设备修改了这餐时会提示重新核对。
- **数据管理**：个人资料页一键清空全部饮食记录、餐次照片、身体指标、补剂服用日志与力量训练打卡日志（二次确认后同一事务硬删除，保留个人食物库、补剂库配置、训练动作清单、目标与资料）；历史训练表（`bodytrace_training_record`）、计划与身材照数据保留。
- **忘记密码**：登录页进入找回流程，使用一次性链接设置新密码；当前暂不发送邮件，本地开发时链接输出到终端。
- **历史不篡改**：饮食记录存营养快照，改/删食物库不影响旧记录。反复修改份量时从固定基准重算，支持小数克数

## 技术栈

| 用途 | 选型 |
|---|---|
| 框架 | Next.js 16.4.6（App Router）+ React 19 + TypeScript |
| UI | Tailwind CSS v4 + shadcn/ui（base-nova 风格）+ Recharts |
| 数据库 | MySQL 8.0 / 8.4 + Drizzle ORM + mysql2 |
| 认证 | better-auth（手机号验证码、原邮箱密码、iOS 通过 Apple 登录；Web 走 cookie，App 支持 Bearer） |
| 校验 | zod |

Next.js 与 `eslint-config-next` 固定为 16.4.6。更新依赖后需重启已有开发或生产进程，确保运行新版本；保留框架的安全升级检查。[安全公告](https://nextjs.org/blog/nextjs-security-update-october-14-2026)

## 本地开发

### 1. 准备数据库

开发运行时使用 Node.js 24 LTS（≥24.22.1）。仓库用根目录的 `.nvmrc`（`24`）和 `package.json` 的 `engines` 固定主版本：安装依赖或启动前先 `nvm use` / `fnm use`，避免本机、构建机与服务器跑在不同大版本。项目根目录已带 `docker-compose.yml`（MySQL 8.4 LTS，端口 3307，数据落在 `D:\docker\bodytrace-mysql`）：

```bash
docker compose up -d mysql     # 启动；停止用 docker compose stop mysql
```

使用云 MySQL 时，直接把 `.env` 里的 `DATABASE_URL` 换成云库连接串，无需启动 Docker。应用表统一使用 `bodytrace_` 前缀，与云库里其他应用的同名表分开；这个前缀不替代开发、预发和生产的数据库隔离。

### 2. 配置环境变量

```bash
cp .env.example .env   # Windows: copy .env.example .env
```

编辑 `.env`：

```
DATABASE_URL=mysql://bodytrace:bodytrace@localhost:3307/bodytrace
BETTER_AUTH_SECRET=<随机长字符串， openssl rand -base64 32 生成>
BETTER_AUTH_URL=http://localhost:3000
APP_TIMEZONE=Asia/Shanghai
```

云库格式为 `mysql://账号:URL编码后的密码@地址:3306/数据库名`。账号和密码只保存在本地 `.env` 或部署平台的密钥配置中。服务商启用 TLS 后设置 `DATABASE_SSL=require`；需要私有 CA 时设置 `DATABASE_SSL_CA_FILE`。连接会验证服务器证书，不默认放行自签名证书。每个应用连接的驱动及数据库会话时区统一为 UTC，饮食日期仍保存为 `YYYY-MM-DD`。

> 注意：`BETTER_AUTH_URL` 必须和你实际访问的地址（协议+域名+端口）一致，
> 换端口跑（如 3001）时要同步修改它，否则登录会因为 Origin 校验失败。

认证限流默认不读取客户端的转发 IP 头，缺少可信地址时使用共享限流桶。生产部署在受控反向代理后时，可以设置 `AUTH_TRUSTED_IP_HEADER`（例如 `x-bodytrace-client-ip`）按真实客户端 IP 限流；代理必须覆盖客户端传入的同名头，并阻止绕过代理直接访问应用。开发模式始终忽略此配置，使用本地共享限流桶。

### 3. 建表 + 启动

```bash
npm ci
npm run db:migrate  # 在目标 MySQL 上应用已审查的迁移
npm run dev         # 打开 http://localhost:3000
```

首次使用：手机号获取验证码并登录 → 自动创建账号、预置食物库 → 开始记录。仅支持中国大陆 +86 手机号；原邮箱账号从登录页的“原邮箱账号登录”进入。本次不提供绑定、改号或账号合并，手机号登录不会关联旧邮箱账号的数据。`/register` 跳转手机号登录；旧邮箱注册 API 为兼容现有调用保留。

### iOS 通过 Apple 登录

原生客户端向 `POST /api/auth/apple/native` 提交 Apple 凭据和原始随机数，详见 [API 参考](docs/BodyTrace_API_Reference.md#post-apiauthapplenative)。按 Apple 用户标识独立建号，同邮箱不合并。上线前按 `.env.example` 配置 `APPLE_BUNDLE_ID`、`APPLE_SIGNIN_KEY_ID`、`APPLE_SIGNIN_TEAM_ID`（可回退 `APNS_TEAM_ID`）和 Sign in with Apple 专用私钥（`APPLE_SIGNIN_PRIVATE_KEY` 或 `APPLE_SIGNIN_PRIVATE_KEY_PATH`）。生产环境缺少换码配置或私钥文件不可读时，Apple 登录返回 503。仅开发和测试环境可在未配置换码时只验签登录，此时无法获取及吊销刷新令牌。

刷新令牌用 `AI_CONFIG_ENCRYPTION_KEY` 或回退的 `BETTER_AUTH_SECRET` 加密保存，主密钥变更前需迁移已有密文。注销提交后立即向 Apple 申请吊销，保留绑定供 7 天内重新授权恢复。手机号、邮箱和 Apple 登录均须在注销申请后重新发起，只有新会话写入成功才会恢复账号。期满删除时释放绑定，对残留令牌建立持久化吊销任务。请先应用 0029 迁移。

### 阿里云短信登录配置

使用**阿里云中国站短信服务 SMS**（不是号码认证产品的“短信认证”接口）。需要企业资质、已完成审核和实名报备的签名、审核通过的验证码模板、可用余额或对应套餐。使用默认配置时，模板示例为：`您正在登录 BodyTrace，验证码为 ${code}，5 分钟内有效，请勿泄露给他人。` 模板变量固定为 `code`，有效期文案必须与 `SMS_CODE_EXPIRE_MINUTES` 一致；修改有效期时同步调整阿里云模板。

在本地 `.env` 和部署平台的服务端密钥配置中填写以下变量，勿提交凭证，也不要使用 `NEXT_PUBLIC_` 前缀：

```dotenv
ALIYUN_ACCESS_KEY_ID=<专用 RAM 用户的 AccessKey ID>
ALIYUN_ACCESS_KEY_SECRET=<AccessKey Secret>
ALIYUN_SMS_SIGN_NAME=<审核通过并完成报备的签名名称>
ALIYUN_SMS_TEMPLATE_CODE=<SMS_ 开头的模板 CODE>
SMS_CODE_LENGTH=6
SMS_CODE_EXPIRE_MINUTES=5
SMS_RATE_LIMIT_SECONDS=60
```

RAM 最小发送权限为 `dysms:SendSms`（资源 `*`）；使用 STS 临时凭证时另设 `ALIYUN_SECURITY_TOKEN` 并确保更新过期凭证。新增的三个运行依赖为官方短信 SDK `@alicloud/dysmsapi20170525`、配置库 `@alicloud/openapi-core` 和运行时 `@darabonba/typescript`，用于 HTTPS 签名请求、超时和错误处理。应用固定调用 `dysmsapi.aliyuncs.com`，不向浏览器暴露密钥。

首次部署本功能前，备份目标库并应用新增迁移 `npm run db:migrate`，再重启应用。迁移只增加可空唯一手机号、验证状态和短信频控表，保留旧用户 ID 及业务数据。未完整配置短信变量时，页面提示“短信登录暂未开放”，旧邮箱登录仍可用；配置完整不等于供应商审核、余额和实际送达已验证，需用自己的测试号码联调。

验证码位数、有效期和同号重发间隔分别由 `SMS_CODE_LENGTH`、`SMS_CODE_EXPIRE_MINUTES`、`SMS_RATE_LIMIT_SECONDS` 控制，未设置时默认 `6` 位、`5` 分钟、`60` 秒；必须分别为 `4–6`、`1–30`、`1–3600` 范围内的整数，非法配置会报错。位数范围遵循[阿里云验证码模板变量规范](https://help.aliyun.com/zh/sms/user-guide/verification-code-template-specifications/)。登录页的验证码输入、有效期提示和重发倒计时使用同一份服务端配置。验证码最多尝试 3 次，成功后一次性消费；重发作废旧验证码。服务端仅保存验证码的 HMAC 摘要，重发和验证通过同一记录的行锁串行更新，错误校验不会重新创建旧码。

服务端频控存入 MySQL：同手机号按配置的秒数间隔发送、每 24 小时最多 10 次；同可信来源每分钟最多 5 次。未配置可信代理时来源使用共享桶，生产代理配置参见前文。额度在取得行锁后按数据库 UTC 时钟计算窗口，失败和结果未知也占用额度；SDK 不自动重试短信请求。发送超时若已收到验证码可直接填写，登录结果未知时先核对会话。刷新页面后仍可填写已有验证码；重发倒计时按手机号独立记录，429 优先采用服务端返回的剩余等待时间。

测试命令 `npm run test:phone-auth` 无需数据库、不会发短信；`npm run test:phone-auth-integration` 使用 Docker MySQL 和独立测试应用，只在临时副本替换短信供应商，并清除继承的真实短信凭证。首次注册、账号隔离和验证码消费仍走实际认证接口。

### 腾讯云 COS 配置（饮食照片）

餐照主图和缩略图使用**私有读写**的 COS 存储桶。服务端核对账号或饭搭子共享范围后，按对象生成 HTTPS GET 签名链接，有效期默认且最长 15 分钟。签名失败时保留照片记录，不返回公开链接。应用不会自动修改腾讯云的权限。

#### 从公开访问切换为私有读写

1. **核对现有配置**。保留服务端的 `COS_SECRET_ID`、`COS_SECRET_KEY`、`COS_BUCKET`、`COS_REGION` 和 `COS_UPLOAD_PATH_PREFIX`，密钥不要加 `NEXT_PUBLIC_` 或放到客户端。建议使用 CAM 子账号，仅授权餐照路径需要的读取、写入和删除操作，孤儿清理还需要列举该前缀的权限。可选的 `COS_PHOTO_URL_TTL` 为整数秒，默认和上限均为 900。旧的 `COS_PHOTO_ACCESS` 与 `COS_PUBLIC_BASE_URL` 已停用，可移除。
2. **先部署签名版后端和网页**。测一张无个人信息的新餐照及旧测试照，确认主图和缩略图均可用签名 GET 读取，且响应头含 `Cache-Control: private, no-store`。该参数也会覆盖旧对象的长期缓存头。新版 iOS 和网页会在链接失效时自动重新取一次，旧版如保留了旧地址，可能需要重新打开页面。仅切换同一桶的权限无需迁移数据库或重新上传照片。
3. **收紧云端权限**。先检查桶内是否另有依赖公开读取的资源。混用时先隔离公开资源或把公开策略限定到明确的非餐照目录。餐照专用桶在 COS 控制台依次选择「存储桶列表 → 目标桶 → 权限管理 → 存储桶访问权限 → 私有读写」，保存。检查桶策略，移除允许匿名读取餐照或列举文件的授权。检查 `{prefix}/meal-photos/` 下所有月份的主图和缩略图，包括旧前缀。若旧文件单独设置过公有读，在「文件列表 → 更多操作 → 修改访问权限」批量改为继承私有桶权限或私有读写。[腾讯云 ACL 操作说明](https://cloud.tencent.com/document/product/436/30752)
4. **处理旧域名和缓存**。如果用过 CDN、自定义域名或反向代理，先关闭餐照目录的匿名访问，确认无法通过已授权的回源路径公开下载，再刷新所有旧餐照目录的缓存。新链接直接访问 COS 默认域名。已下载或缓存在用户设备上的副本无法远程撤回。[腾讯云 CDN 刷新说明](https://cloud.tencent.com/document/product/228/44389)
5. **切换后验收**。使用未登录的干净会话对同一张测试图发送 GET 请求。有效签名返回 200，去掉全部查询参数的 COS 原始地址和过期签名应被拒绝（通常为 403），旧公开域名也不能返回图片。主图和缩略图都要验证。再测上传、查看、到期后打开大图、关闭共享和解绑，确认停用共享后对方刷新拿不到新链接。不要把实际链接写入工单或日志。旧版曾签发的较长期限链接可能持续到原到期时间。

Nginx 反代时，需要允许照片上传的体积，例如在站点配置中加 `client_max_body_size 12m;`，否则 8 MB 的照片会在到达 Next.js 前被 413。照片不落本地磁盘，全部转存 COS；上传会消耗服务器 CPU 做 WebP 转码和缩略图。

部署前备份数据库并执行 `npm run db:migrate`。`0011` 为饮食记录添加可空的营养基准。新记录保存每 100g 营养值，旧记录首次改份量时固定当时可用的快照。

每日补剂需要迁移 `0012`（补剂库、服用记录）和 `0013`（新增补剂的幂等请求）。请在启动新版本前应用这两项迁移。网页打卡和新增补剂会复用原请求编号核对未知结果，“本时段全服”超过 30 项时自动分批保存。餐次历史复用需要迁移 `0014`（`bodytrace_meal_copy_request` 幂等表）。复用超时时可点「刷新核对」查看餐卡，再点「用原编号重试」确认这次记录。

力量训练依次应用迁移 `0015`（动作清单、创建请求和打卡）与 `0016`（打卡的原始载荷摘要和历史比较索引）。同一编号重放原始打卡内容会返回最新记录。编辑和撤销使用 `version` 乐观锁。升级前已编辑的旧记录无法还原其创建载荷，重放时返回 409，可按日期核对。升级前已删除动作的旧快照仍可编辑和撤销，但无法重建已丢失的动作关联。

餐次照片迁移：`0006` 新增 `bodytrace_meal_photo`，`0007` 增加可空的上传编号、文件摘要、删除标记及用户/上传编号唯一约束，保留已有照片。新网页上传与重试使用固定编号；响应丢失时先核对结果，避免重复保存。单独删除照片后保留删除标记，旧上传请求不能重新创建照片。删除食物保留照片；一键清空会显式硬删除照片行（含删除标记）并尽力清理 COS 对象；对象清理失败不影响主结果，可用 `npm run db:cleanup-photos` 先 dry-run 检查孤儿对象，再加 `--apply` 删除超过 24 小时且数据库没有有效照片引用的对象（包括已删照片清理失败留下的文件）。

### 每日能量云同步（0021）

上线顺序为备份并核对目标库、应用已审查的迁移、发布后端和隐私政策、发布新版客户端。迁移 `0021_daily_energy.sql` 新增按账号和业务日唯一的能量表、按账号唯一的授权表，不修改旧饮食或测量数据。服务器需使用 HTTPS，数据库与备份限制访问并启用加密，勿在代理日志中记录请求体。发布前核对隐私申报与存储配置。

通过 `GET /api/v1/energy?from=YYYY-MM-DD&to=YYYY-MM-DD` 查询个人逐日收支和区间汇总。详见 [API 参考](docs/BodyTrace_API_Reference.md)。运行 `npm run test:energy` 验证校准与缺失值规则，`npm run test:mysql` 在隔离库中验证授权、跨账号隔离、重放、改餐、暂停、删除与清空。

### 注销到期删除与恢复购买（0029）

1. 部署前核对目标库、访问控制和可恢复备份，暂停旧版写入，按序运行 `npm run db:migrate` 至 [0029](drizzle/mysql/0029_account_purge_restore.sql)。迁移仅新增表和可空字段，不回填或删除历史账号。核对所有用户外键已按历史迁移建好，新建表为 InnoDB 和 utf8mb4_bin，日期按 UTC 毫秒存储。再发布后端、协议与 iOS 客户端。更新反向代理，允许 Apple 验签接口 400 KiB 正文，禁止记录授权头、回执、请求体和签名。
2. 一台常驻 Node.js 生产实例需配置 `BODYTRACE_ARCHIVE_EXPIRED=1`，并具备正确的 COS 删除权限、Apple 登录签名配置与原令牌加密密钥。该实例启动时检查，之后每轮结束一小时再检查。开发、构建或未启用时只有认证入口触发数据库删除，不能代替无人登录时的删除与外部重试。
3. 申请后立即退出全部设备，7 天内重新登录可撤销。到期后每个账号独立事务，删除用户、密码重置凭据和所有关联业务数据，保留去关联的 Apple 交易链及退款审计。COS 所有原图、缩略图（含旧身材照和软删除行）及残留的加密 Apple 刷新令牌先写入清理队列，事务提交后异步处理。每轮最多 20 批，每批 500 个任务。领取后进程中断、缺少配置、远端部分失败均不会提前结案，30 分钟后可再领取。按下方查询监控积压，连续失败时核对桶、权限、加密密钥与网络，禁止手动清空任务。确认对象存储的版本管理、备份过期和 CDN 缓存设置与删除政策相符。
4. 回执在申请后 30 天失效，用户重登取消或删除完成后移除用户关联。后续以原 App Store 账号在新账号主动“恢复购买”，仅验证仍有效的订阅或未撤销的终身买断，详见 [API 参考](docs/BodyTrace_API_Reference.md#删除原账号后恢复购买)。保留原 Apple 交易令牌以核对后续续订和退款。系统不主动改写 Apple 令牌；同一原始订单出现不同令牌时拒绝自动认领。旧系统缺少可比对的 Apple 应用交易标识时请刷新凭证，仍无法核验则转人工支持。不得只凭订单号、截图或手机号改绑。
5. 上线前运行 `npm run test:compliance`、`node --test scripts/apple-signin.test.mjs`、`npm run test:apple-store` 和 `npm run test:openapi`。在隔离 MySQL 另跑 `npm run test:account-integration` 与 `npm run test:store-consent-integration`，复核真实外键、回执、事务回滚和并发认领。再用独立测试桶和 Apple 沙盒验证部分删除失败、重启、重装、同人恢复、退款与通知重投。服务端离线核对 Apple 签名和本地账本，务必监控漏送的退款通知。

```sql
SELECT kind, COUNT(*) AS pending, MIN(next_attempt_at) AS earliest_due
FROM bodytrace_account_cleanup GROUP BY kind;
SELECT COUNT(*) AS overdue FROM bodytrace_user
WHERE deleted_at IS NULL AND deletion_requested_at <= UTC_TIMESTAMP(3) - INTERVAL 7 DAY;
```

#### 历史封存账号的显式回填

旧版本 `deleted_at IS NOT NULL` 的账号不会被自动删除。上线前先审核历史范围和备份策略；在受控维护环境核对目标与执行权限，运行 `npm run db:purge-archived` 仅预览最早的 100 个已封存账号。脚本显示库名、封存时间范围、数量和本批摘要，不输出用户资料。审核通过后运行 `npm run db:purge-archived -- --apply=<本批摘要>`（替换含尖括号的占位符）。摘要绑定目标实例、库名、用户与封存时间。目标或批次变化时停止；每个账号在锁内再次核对，逐个提交。发生中断时重新预览余下批次。逐批核验至无剩余，最后核对外部任务清空。该操作不可撤销，不在迁移、启动或普通登录时自动执行。旧版仅存 Apple 权益快照的，保留去关联的原始单号、令牌标记和必要账期信息，直到双签名核验后建立完整交易链。

### 饭搭子餐照与纸条（0024）

部署前应用 `0024_buddy_photo_cover.sql`，旧照片默认为未指定封面、无评分。饭搭子看板和 v2 小组件每个时段最多返回 3 张缩略图，看板另含当天最新 12 条纸条。详见 [API 参考](docs/BodyTrace_API_Reference.md#饭搭子与推送设备buddy--devices)。`npm run test:buddy` 和 `npm run test:meal-photo` 无需 MySQL，并发设置封面和餐次版本检查通过 `npm run test:meal-photo-integration` 在隔离库执行。

### M4.5 会员、饭搭子与云端识别（0025–0026）

升级前先读[本地验收与上线清单](docs/m45_review.md)。暂停旧实例写入后按序执行 `npm run db:migrate`。主账本的 `APPLE_STORE_ENVIRONMENT` 保持 `Production`。迁移 [0028](drizzle/mysql/0028_apple_sandbox.sql) 为同一服务增加隔离的沙盒订单、事件与权益表。审核和 TestFlight 请求用 Apple 签名的 AppTransaction 选择沙盒，无需切换服务地址或修改旧库标记。推送和登录签名文件仅运行时挂载，构建不会复制 `APNS_PRIVATE_KEY_PATH` 或 `APPLE_SIGNIN_PRIVATE_KEY_PATH` 指向的文件。旧设备需重新登记。

使用 `npm run test:apple-store`、`npm run test:ai`、`npm run test:buddy` 做专项回归，隔离 MySQL 另跑 `npm run test:store-consent-integration` 和 `npm run test:buddy-integration`。契约变更后执行 `npm run docs:api` 和 `npm run test:openapi`。

### 按餐照片迁移与发布（0008）

`0008_calm_xorn.sql` 从原食物记录回填日期与餐次，合并餐内排序，保留照片、对象 key、请求编号和删除标记；历史超过六张不删除。新接口与网页必须一起发布，旧照片路由移除。`/meals` 返回 `{ entries, photos }`，`summary.byMeal[].photos` 返回分餐照片，食物记录不再带照片字段。

该迁移删除旧代码依赖的 `entry_id`，使用维护窗口：备份并验证恢复方案 → 停止旧实例接收请求并等在途请求结束 → 单次执行 `npm run db:migrate` → 启动新版本 → 用合成账号验证上传、重放、读取和删除 → 发布 iOS。先核对生产已应用的迁移及旧客户端使用情况；构建可提前完成，但不可在旧结构上启动新应用。迁移失败时保持维护状态，先核对已执行语句再修复，不能盲目重跑或只回滚应用代码。

应用回退需要匹配的数据库恢复方案；恢复备份可能丢失备份后的数据，实施前明确可接受范围。`401` JSON 只证明路由存在，不能替代登录后的完整验证。

清空返回增加 `cleared.mealPhotos`（含删除标记）；只有照片也可清空。硬清空释放上传编号，客户端应停止上传并丢弃旧重试队列；用户行锁不能阻止其他设备旧请求或在途上传在清空后重新创建照片。

## 常用命令


| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发模式（改代码自动热更新） |
| `npm run build` / `npm run start` | 生产构建 / 启动生产服务器 |
| `npm run db:push` | 表结构有改动后，把改动推到数据库 |
| `npm run db:generate` | 生成 MySQL SQL 迁移到 `drizzle/mysql/`，执行前审查 |
| `npm run db:migrate` | 应用 `drizzle/mysql/` 中尚未执行的迁移，生产使用此命令 |
| `npm run db:import-reference` | 导入《中国食物成分表》1677 种食物到参考库（数据在 `data/`，可重复执行） |
| `npm run db:cleanup-photos` | 对比数据库与 COS，报告饮食照片孤儿对象；加 `--apply` 才删除 |
| `npm run docs:api` | 从服务层 Zod schema 重新生成 `docs/openapi.yaml`（OpenAPI 3.1 接口文档，勿手改）；本地预览 `npx @redocly/cli@1.34.4 preview-docs docs/openapi.yaml` |
| `npm run test:openapi` | 无需数据库，验证生成文档的请求体必填声明、字段可选性和无请求体接口；修改契约后先执行 `npm run docs:api` |
| `node scripts/smoke-test.mjs` | 端到端冒烟测试（需先 `npm run start`） |
| `node scripts/debug-pages.mjs` | 检查五个页面是否正常渲染 |
| `npm run test:password-reset` | 自行启动独立测试应用，验证有效期、令牌作废、会话失效和伪造 IP 不能绕过限流 |
| `npm run test:mysql` | 自行启动独立测试应用，验证 MySQL 写入、upsert、日期、中文与 emoji、快照、级联删除、账号隔离及六个页面；默认本地库，也支持显式开启的独立云测试库 |
| `npm run test:test-isolation` | 验证测试不会采用云库配置，拒绝非本地测试连接 |
| `npm run test:request-timeout` | 无需数据库，验证登录响应体卡住时 15 秒取消请求，以及正常返回和计时器清理 |
| `npm run test:phone-auth` | 无需数据库，验证大陆号码规范、脱敏、官方短信 SDK 配置、失败与超时，不真实发送 |
| `node --test scripts/apple-signin.test.mjs` | 离线验证 Apple 登录、签名、换码、重放防护与注销吊销 |
| `npm run test:phone-auth-integration` | 独立 Docker MySQL 应用验证手机号登录、自动注册、限额、验证码消费、旧邮箱与账号隔离，不真实发送 |
| `npm run test:measurements` | 无需数据库，验证三类指标输入、日期、精度、变化计算和缺失日期 |
| `npm run test:supplements` | 无需数据库，验证补剂多时段校验、按星期频率、计量展示与 14/30 天规律点阵 |
| `npm run test:date` | 无需数据库，验证真实日历日期、闰年、跨月跨年及应用时区的午夜切换 |
| `npm run test:ai` | 无需数据库或真实密钥，验证 DeepSeek 连接探测、每轮搜索及失败取消、个人食物范围、本地密钥隔离、草稿修订与记餐数据 |
| `npm run test:meal-photo` | 无需数据库和 COS，验证真实 AVIF、WebP 转码、响应丢失核对、固定编号重试、餐次切换取消和保存结果未知 |
| `npm run test:meal-photo-integration` | 隔离 MySQL 应用，只替换 COS，验证旧表迁移、空餐、并发幂等与配额、账号隔离、删除重放与清空 |
| `npm run test:meal-reuse` | 无需数据库，验证历史餐次分组筛选、日期文案、参数校验、防重复提交、同编号重试，以及单条记录编辑和移动时的快照保留与冲突处理 |
| `npm run test:meal-reuse-integration` | 隔离 MySQL 应用，验证历史餐次查询、整餐事务复制、营养基准与快照保留、幂等重放、并发移动和编辑、餐照归属、版本变化、账号隔离与清空 |
| `npm run test:measurement-integration` | 独立本地 MySQL 测试应用，验证记录、重试、编辑冲突、删除与账号隔离 |
| `npm run test:supplement-integration` | 独立本地 MySQL 测试应用，验证补剂库、多时段打卡、批量全服、快照保护、乐观锁冲突、清空与账号隔离 |
| `npm run test:workouts` | 无需数据库，验证逐组容量与最大重量计算、首次基准与历史新高判定、自然周边界及参数校验 |
| `npm run test:workout-integration` | 独立本地 MySQL 测试应用，验证动作库、排序、归档/删除快照、逐组打卡幂等、同日唯一、乐观锁、周复盘环比、单动作走势、清空与账号隔离 |

MySQL 迁移位于 `drizzle/mysql/`，初始迁移显式采用 InnoDB、utf8mb4 与区分大小写的标识符比较。`drizzle/` 根目录里的旧 PostgreSQL SQL 和 meta 仅作存档，不能应用到 MySQL。后续新表也要审查字符集和排序规则。`db:push` 只用于可重建的开发库；切换驱动不会自动导入 PostgreSQL 的旧账号或记录，旧数据库及其数据目录保留。

MySQL 和密码找回测试默认不读取 `.env` 的云库连接，也不使用 `DATABASE_URL` 或 `SMOKE_BASE_URL` 指向已运行的应用。**默认仍用 Docker 本地测试库**：测试连 `docker-compose.yml` 里的 `bodytrace-mysql`，先启动容器并确认 `healthy`，再执行测试：

```powershell
docker compose up -d mysql   # 等容器 healthy 再往下：docker inspect --format='{{.State.Health.Status}}' bodytrace-mysql
npm run test:mysql
npm run test:password-reset
docker compose stop mysql    # 跑完停掉
```

默认测试库为 `mysql://bodytrace:bodytrace@127.0.0.1:3307/bodytrace`；需要其他本地测试库时设置 `TEST_DATABASE_URL`，只允许 `localhost` 或 `127.0.0.1`，并固定使用回环地址连接。测试会应用 MySQL 迁移，并在参考库为空时导入公开食物数据。不要把需要保留的业务资料放进这个测试库。

本机没有 Docker 时，也可以显式使用云上的**独立测试库**。必须同时设置 `TEST_DATABASE_URL` 和 `ALLOW_REMOTE_TEST_DATABASE=1`，库名必须包含 `test`（例如 `body_test`），并且不能与 `.env` 里的生产 `DATABASE_URL` 同库：

```bash
TEST_DATABASE_URL='mysql://用户:密码@数据库地址:3306/body_test' \
ALLOW_REMOTE_TEST_DATABASE=1 \
npm run test:mysql
```

规则在 `scripts/lib/local-test-app.mjs` 中强制检查；不满足条件会直接拒绝。集成测试会创建并清理合成账号、应用迁移、写入公开参考数据，因此只能指向独立的 `_test` 库，不要指向生产库。第一次使用远程测试库时，先由有权限的账号创建它（例如 `body_test`），测试会自动建表。

每次测试在 `.next/test-projects/` 创建独立应用副本，不复制 `.env`，以相同测试连接启动自己的服务器和 SQL 清理连接。服务器绑定自动端口并记录实际监听 PID，可与用户的 3000 开发服务器同时运行；退出时停止自己的进程、清理合成账号并移除临时副本。每次密码找回测试使用新进程，因此无需等待上一轮限流窗口结束。维护脚本使用 Node.js 24 的内置 TypeScript 支持。

### 本地测试忘记密码

运行 `npm run dev`，从登录页点击“忘记密码？”并填写注册邮箱。终端会输出一个 15 分钟内有效的重置链接，打开链接后输入并确认新密码即可。重置成功后，该账号其他重置链接和旧登录会话都会失效，需要重新登录。

这只是暂不发邮件时的本地调试渠道：只在开发模式、应用地址为 localhost、127.0.0.1 或 ::1 时启用。`npm run start` 的生产模式显示“暂未开放”，接口也不会签发重置链接。以后接入找回渠道时，替换 `src/lib/auth.ts` 中的 `sendResetPassword` 回调，并同步更新找回页提示即可。

## 目录导读（新手向）

```
src/
├─ app/                  页面和 API 都按"文件夹 = 网址路径"组织
│  ├─ (auth)/            登录、注册页（括号目录不影响 URL，仅共享布局）
│  ├─ (app)/             需要登录的页面：layout.tsx 里有登录守卫
│  │  ├─ page.tsx        /            今日总览
│  │  ├─ diary/          /diary       饮食日记
│  │  ├─ foods/          /foods       食物库
│  │  ├─ trends/         /trends      趋势
│  │  └─ goals/          /goals       目标设置
│  ├─ api/auth/[...all]/ better-auth 的认证接口（登录注册登出）
│  └─ api/v1/            业务 REST API（给未来手机 App 用）
├─ components/app/       业务组件（热量环、食物选择弹窗等）
├─ components/ui/        shadcn/ui 生成的基础组件，一般不用动
├─ db/                   schema.ts 定义表；seed.ts 预置食物
├─ lib/                  工具：认证配置、日期、营养计算等
└─ services/             业务逻辑层（页面和 API 共用，规则只写一遍）
```

**页面找数据流**：页面（`src/app/...`）→ 服务（`src/services/...`）→ 数据库（`src/db/...`）。
改业务规则动 services，加页面动 app，加字段动 db/schema.ts 然后 `npm run db:push`。

## REST API 一览（给未来的 App 用）

下表业务接口均需登录：Web 用 cookie；App 在登录后拿 token 放 `Authorization: Bearer <token>` 头（bearer 插件已启用）。业务写请求若携带 Origin，host 不匹配返回 401，预期错误为 `{error}`；认证接口使用 Better Auth 的来源校验与 `{code, message}`，Cookie 写请求应携带可信 Origin，来源校验失败返回 403。各接口的完整契约（参数校验、响应示例、错误码）见 [API 参考文档](docs/BodyTrace_API_Reference.md)。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/foods?q=` | 食物列表/搜索（q 可省略） |
| POST | `/api/v1/foods` | 新增食物 |
| PATCH | `/api/v1/foods/:id` | 修改（含 isFavorite 收藏开关） |
| DELETE | `/api/v1/foods/:id` | 删除 |
| GET | `/api/v1/foods/recents` | 最近吃过的食物 |
| GET | `/api/v1/foods/reference?q=` | 搜索官方参考库（公共只读数据） |
| GET | `/api/v1/meals?date=` | 某天记录 |
| GET | `/api/v1/meals/recent?date=&days=14&mealType=` | 近 N 天可复用历史餐次摘要 |
| POST | `/api/v1/meals` | 记一笔（按 `foodId` 或一次性每 100g 营养快照 `{date, mealType, name, grams, calories, ...}`） |
| POST | `/api/v1/meals/copy` | 单事务复用历史餐次（按 `requestId` 幂等，沿用原营养基准，不复制照片） |
| PATCH | `/api/v1/meals/:id` | 按版本编辑单条记录的名称、克数和指定营养值，兼容单独改克数或移动餐次 |
| DELETE | `/api/v1/meals/:id` | 删除 |
| POST | `/api/v1/meal-photos` | 上传单张照片；multipart `date`、`mealType`、`file` + 可选 `requestId` |
| GET | `/api/v1/meal-photos?requestId=` | 核对一次上传结果；不用于获取照片列表 |
| PATCH | `/api/v1/meal-photos/:photoId/cover` | 指定本人该时段的饭搭子封面 |
| DELETE | `/api/v1/meal-photos/:photoId` | 删除照片，保留删除标记防止旧请求重放 |
| GET | `/api/v1/summary?date=` | 某天汇总（分餐 + 合计 + 目标） |
| GET | `/api/v1/trends?days=30` | 近 N 天每日合计 |
| GET/PUT | `/api/v1/goals` | 每日目标 |
| GET/PUT | `/api/v1/profile` | 基础资料；读取的体重优先取最新测量 |
| GET/POST | `/api/v1/measurements` | 身体指标；GET 支持 `range=7/30/90/all`，默认 30 |
| GET/PATCH/DELETE | `/api/v1/measurements/:id` | 指标详情、修改、删除 |
| GET/POST | `/api/v1/supplements` | 补剂库与某日面板（`?date=`）；POST 新增补剂 |
| PATCH/DELETE | `/api/v1/supplements/:id` | 修改/暂停/恢复/删除补剂（保留历史记录快照） |
| POST | `/api/v1/supplements/intakes` | 记一条补剂服用记录（按补剂库或临时快照，`requestId` 幂等） |
| POST | `/api/v1/supplements/intakes/batch` | 批量记录（本时段全服，单事务、逐条 `requestId` 幂等） |
| PATCH/DELETE | `/api/v1/supplements/intakes/:id` | 修改或软删除单条补剂服用记录（`version` 乐观并发） |
| DELETE | `/api/v1/records` | 一键清空当前用户全部饮食记录、照片、身体指标与补剂服用日志（不影响食物库、补剂库、目标与资料） |

身体指标类型为 `weight`、`bodyFat`、`bloodPressure`。新增请求为 `{requestId, measurement}`，`requestId` 是本次操作的 UUID，网络重试复用同一编号；`measurement` 包含 `kind`、`date`、可选的 `time` 和 `note`。体重/体脂率使用十进制字符串 `value`（kg / %，最多两位小数）；血压使用整数 `systolic` 和 `diastolic`（mmHg），两项必须成对填写，并携带 `period`（`morning` 晨间 / `evening` 夜间），其他类型不接受该字段。修改请求为 `{version, measurement}`，删除请求为 `{version}`，旧版本冲突返回 409。

每种指标独立解析最新值；同日优先按测量时间排序，无时间时按录入顺序。图表按日取最近一条，血压的晨间、夜间各自取每天最近一条并画在同一趋势图中对比；概要卡血压的"较上一次"按同时段比较（晨与晨、夜与夜），未标记记录之间互相比较。列表保留全部原记录，缺失日期保持断开。迁移时已有测量时间的旧血压按 12:00 前后回填时段，无时间的保持未标记，编辑时可补选。删除后记录从读取、趋势和最新值中隐藏，保留删除标记避免旧请求重放；删除账号时随用户级联清理。首页的晨间和夜间血压各自从全部历史取最近两条。已有测量体重后，个人资料的 `weightKg` 为读取值，更新资料时省略该字段，改体重使用指标接口。

认证相关（better-auth 提供）：`POST /api/auth/apple/native`、`POST /api/auth/phone-number/send-otp`、`POST /api/auth/phone-number/verify`、原邮箱 `POST /api/auth/sign-in/email`、`POST /api/auth/sign-out`、`GET /api/auth/get-session`。完整契约及保留的邮箱 API 见 API 参考。

## 部署到自己的服务器

当前线上使用 Go 时，按维护窗口执行切换和回滚。[从 Go 切回 Next.js](docs/Restore_Nextjs_Deployment.md)

最简单的路线（已有云 MySQL）。服务器同样要 Node.js 24 LTS（≥24.22.1，以 `.nvmrc` 为准），先 `node -v` 核对；不要用发行版 apt 的 `nodejs`，用 nvm/fnm 装好再继续。

```bash
# 服务器上
git clone <你的仓库> && cd bodytrace
node -v        # 必须是 v24.22.1 及以上的 24.x
npm ci
npm run build

# 环境变量（生产值）
#   DATABASE_URL=<云库连接串>
#   BETTER_AUTH_SECRET=<新的随机串>
#   BETTER_AUTH_URL=https://你的域名
#   APP_TIMEZONE=Asia/Shanghai

npm run db:migrate     # 应用已审查的 MySQL 迁移

# 用 pm2 守护进程（或写个 systemd unit / Dockerfile 都行）
npm i -g pm2
# 完成 0029 迁移后在指定的一台常驻实例上启用到期删除和外部重试
BODYTRACE_ARCHIVE_EXPIRED=1 pm2 start "npm run start" --name bodytrace
```

换过 Node 大版本后要 `pm2 delete bodytrace` 再重新 `pm2 start`：pm2 记着旧解释器路径，直接 `pm2 restart` 可能还在用旧 node（核对：`pm2 describe bodytrace | grep -i interpreter`）。也不要在 macOS 上 `npm run build` 后把 `.next` 拷到服务器——`@next/swc-*` 原生二进制按平台区分，服务器要各自 `npm ci && npm run build`。

前面挂 Nginx 或 Caddy 反代到 3000 端口并配 HTTPS 即可。**务必上 HTTPS**，否则登录 cookie 不安全。

## 二期规划

- [x] 身体指标：体重、体脂率、血压持续记录与曲线
- [x] 复用历史餐次的一键记录（空餐提示最近一次同餐次 + 近 14 天历史餐次筛选）
- [ ] 常用组合（套餐模板）的一键记录
- [ ] 更多身体指标与设备数据接入
- [ ] 移动 App（直接消费现有 /api/v1）
