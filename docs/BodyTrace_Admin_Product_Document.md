# BodyTrace 后台管理系统产品文档（一期）

> 版本：v1.1（同仓内嵌 Next.js `/admin` 已交付基线）
>
> 适用范围：BodyTrace 运营、客服与研发团队
>
> 关联代码路径（同仓 `bodytrace` 单体工程）：
> - 内嵌后台页面与交互组件：`src/app/admin/*`（Server Components）与 `src/components/admin/*`（Client / Server UI）
> - 后台业务接口与核心服务：`src/app/api/v1/admin/*`、`src/lib/admin-auth.ts`、`src/services/{admin,admin-food-references,ai-config,foods}.ts`

---

## 1. 产品定位与背景

随着 BodyTrace 上线**云端托管 AI（拍营养表/配料表识图、文本估算）**、**BodyTrace Pro 会员权益与兑换码体系**以及**众包包装食品审核入库**能力，仅依赖命令行脚本或直接操作数据库已无法满足日常运营、用户支持与安全风控需求。

后台管理系统（BodyTrace Admin）定位为**面向内部人员的轻量化运营与治理工作台**，一期聚焦 4 类高频核心目标：

1. **看清盘子**：按业务日掌握有效注册用户、增长趋势、记餐活跃人数、有效 Pro 规模与待办审核量。
2. **用户与商业化运营**：支持客服通过完整手机号/邮箱/昵称快速定位用户，排查 Pro 权益、今日 AI 额度与订阅/核销流水，并支持安全可审计的人工开通、顺延、撤销和批量发放兑换码。
3. **食物数据质量治理**：审核、发布或驳回历史包装食品候选，同时支持运营直接维护公共食物参考库（新建精选食物、纠错营养值、调整搜索排序权重）。
4. **云端 AI 成本与可用性治理**：不改代码、不重启服务即可热更新视觉/文本模型网关与模型名称、加密更新 API Key、调整 Free/Pro 每日与每分钟配额、一键探测模型连通性，并在上游异常或成本突发时一键全局熔断。

---

## 2. 总体架构与安全红线

### 2.1 同仓内嵌 Next.js App Router 架构（路由与包体积物理隔离）

后台直接内嵌在 `bodytrace` Next.js 16 App Router 工程的 `/admin` 路由段下（独立于 C 端业务路由组 `src/app/(app)/` 与认证路由组 `src/app/(auth)/`），无需维护独立前端仓库或配置额外 Nginx 子路径静态分流，同时由 Next.js 按路由段自动完成 JS 代码分割（普通用户零后台代码体积负担）。

```mermaid
flowchart TD
  AdminUser["管理员浏览器"] -->|"/login?redirect=/admin"| AuthPage["主站登录页 (手机号验证码 / 邮箱密码 + 站内安全回跳)"]
  AdminUser -->|"/admin/*"| AdminPages["src/app/admin/* (Layout + 各 Page 双层 requireAdminPageSession 守卫)"]
  AdminPages -->|"未配置白名单 / 未登录 / 非白名单"| Stealth404["服务端直接 notFound() 返回 HTTP 404"]
  AdminPages -->|"Server Components 首屏与筛选直读"| Services["src/services/{admin,admin-food-references,ai-config,foods}.ts"]
  AdminUser -->|"客户端抽屉/弹窗写操作 (同源 Cookie + Origin 校验)"| AdminAPI["src/app/api/v1/admin/* (requireAdminAccess + no-store)"]
  AdminAPI --> Services
  Services --> MySQL["MySQL 8.4 业务库"]
  Services --> AIUpstream["上游视觉 / 文本大模型网关 (仅连通探测)"]
```

### 2.2 四条产品与合规红线

1. **个人健康隐私物理隔离**：后台允许查看用户账号基础信息（含完整手机号、邮箱、注销状态）以支撑客服与运营；**严禁向后台暴露单用户的饮食明细、餐照原图、体重/体脂/血压、补剂、力量训练及 Apple HealthKit 能量明细**。首页趋势仅统计匿名去重聚合人数；`scripts/admin-api.test.mjs` 对 `src/app/admin/**`、`src/components/admin/**`、`src/app/api/v1/admin/**` 及后台服务执行静态导入扫描，禁止引入上述个人健康或文件存储模块。
2. **零前端静态密钥与 C 端零入口**：`ADMIN_SECRET` 仅限受控服务端脚本或内部系统间调用，绝不写入浏览器端代码或 `NEXT_PUBLIC_*` 变量；浏览器端后台统一走 Better Auth 登录态 + 服务端 `ADMIN_USER_IDS` 白名单。C 端导航与页面对普通用户完全不展示任何后台字样或入口。
3. **写操作事务与审计闭环**：人工 Pro 授权/撤销、兑换码批量生成、众包审核入库与驳回均在数据库行锁事务内完成；涉及权益变动一律写入 `bodytrace_subscription_event` 幂等审计账本，记录操作人、变更前后快照与操作原因。
4. **响应禁缓存与密钥零明文**：`next.config.ts` 为 `/admin`、`/admin/:path*` 与 `/api/v1/admin/:path*` 统一配置 `Cache-Control: private, no-store`，全部 `/api/v1/admin/*` 接口亦返回 `Cache-Control: no-store`；云端 AI API Key 以 `AES-256-GCM` 密文持久化，管理端任何接口与日志绝不回显明文密钥或密文内容。

---

## 3. 角色、鉴权与访问流程

### 3.1 角色与鉴权方式（一期）

| 鉴权模式 | 配置方式 | 适用场景 | 权限说明 |
| --- | --- | --- | --- |
| **管理员会话白名单（主力）** | 服务端环境变量 `ADMIN_USER_IDS`（逗号分隔 `bodytrace_user.id`） | 管理员通过浏览器访问 `/admin` | 复用主站 Better Auth 会话 Cookie；所有写接口强制执行同源 `Origin` 与 `Sec-Fetch-Site` CSRF 校验 |
| **服务间令牌** | 服务端环境变量 `ADMIN_SECRET`（`Authorization: Bearer <token>`） | 内部脚本、受控自动化工具访问 `/api/v1/admin/*` | 常量时间比对；不面向浏览器端，亦不开放 `/admin` 页面渲染 |

### 3.2 全隐蔽 `404` 路由守卫与管理员登录流程

* **全隐蔽模式（防路径扫描探测）**：`/admin/layout.tsx` 与每个 `/admin/*/page.tsx`（含 `/admin/sign-in`）均在服务端首行调用 `requireAdminPageSession()`（内部先执行 `await connection()` 禁用构建期静态预渲染）：
  * 当服务端未配置 `ADMIN_USER_IDS`、当前请求**未登录**、或已登录账号**不在 `ADMIN_USER_IDS` 白名单内**时，服务端一律直接调用 `notFound()` 返回标准 HTTP `404`（不发生 `307` 登录重定向，不暴露 `/admin` 路由存在性）。
  * 当数据库尚未执行最新迁移（MySQL `1146` / `1054`）时，已通过白名单校验的管理员会看到结构化的「数据库待迁移提示卡」（提示执行 `npm run db:migrate`），不会因裸 `500` 白屏。
* **管理员登录入口**：管理员先通过主站 `/login`（或收藏书签 `/login?redirect=/admin`）完成**手机号 + 短信验证码**或**原邮箱 + 密码**登录，登录页通过 `sanitizeInternalRedirect()` 严格过滤站内单斜杠相对路径（拦截 `//`、外部协议与 `/login` 自循环），认证成功后自动跳入 `/admin`。

---

## 4. 信息架构与页面地图

| 导航分组 | 页面名称 | App Router 路由 | 服务端首屏直读 / 客户端交互调用 API |
| --- | --- | --- | --- |
| 兼容入口 | 管理员入口重定向 | `/admin/sign-in` | 仅白名单管理员重定向 `/admin`，其余一律 `404` |
| 运营总览 | 数据总览 | `/admin` | 服务端 `getAdminOverview` / URL `?days=7\|30\|90` |
| 运营总览 | 用户与会员 | `/admin/users` | 服务端 `listAdminUsers` / `GET /api/v1/admin/users/:id`、`POST .../:id/entitlement` |
| 商业化与审计 | Pro 兑换码 | `/admin/promo-codes` | 服务端 `listAdminPromoCodes` / `POST /api/v1/admin/promo-codes`、`PATCH .../promo-codes/:code` |
| 商业化与审计 | 订阅与授权流水 | `/admin/subscription-events` | 服务端 `listAdminSubscriptionEvents` / 本地 JSON 审计快照查看弹窗 |
| 食物库与 AI | 众包食物审核 | `/admin/food-submissions` | 服务端 `listFoodSubmissionsPage` / `POST .../:id/approve`、`POST .../:id/reject` |
| 食物库与 AI | 公共食物参考库 | `/admin/food-references` | 服务端 `listAdminFoodReferences` / `POST /api/v1/admin/food-references`、`PATCH / DELETE .../:id` |
| 食物库与 AI | 云端 AI 配置 | `/admin/ai-config` | 服务端 `getAdminAiConfig({ strictMigrationCheck: true })` / `PUT /api/v1/admin/ai-config`、`POST .../ai-config/test` |

全局能力：桌面端可折叠侧边栏与移动端抽屉导航（窗口拉宽自动释放焦点锁）、待审核众包食物实时徽章计数、深色/浅色主题切换、`⌘K` / `Ctrl+K` 全局快捷命令面板（支持中文输入法合成防误触与键盘上下键导航）、当前管理员身份展示、退出登录与「返回主站」快捷入口。

---

## 5. 各模块产品功能详述

### 5.1 数据总览（`/admin/`）

* **核心 KPI 卡片（4 组）**：
  1. **有效注册用户**：未封存账号总数，副文案展示「注销冷静期人数」与「已封存人数」。
  2. **近 7 日 / 30 日新增**：按应用时区（`APP_TIMEZONE`，默认 `Asia/Shanghai`）自然日归桶，确保跨午夜、跨月、跨年口径准确。
  3. **当前有效 Pro 会员**：按与客户端完全一致的实时口径计算（`status` 为 `trialing` / `active` / `grace_period`，且为终身档或周期订阅 `currentPeriodEnd > now`，同时排除已封存账号）；副文案展示当前可核销兑换码数。
  4. **待审核众包食物**：`status = pending` 条目数；副文案展示公共参考库总条数及精选/社区分布。
* **趋势图**：支持切换**近 7 天 / 30 天 / 90 天**，按连续业务日补零展示「每日新增注册人数」与「每日记餐去重活跃人数」。
* **系统状态与快捷入口**：直观展示「云端托管 AI 服务（运行中 / 已熔断）」实时状态，并提供待审食物（含红点计数）、发码、查用户、维护参考库与调 AI 配额的一键直达按钮。

### 5.2 用户与 Pro 会员管理（`/admin/users`）

* **检索与筛选**：
  * 关键词搜索：支持模糊匹配 `userId`、昵称、完整手机号、邮箱。
  * 账号状态筛选：全部 / 正常 / 注销冷静期 / 已封存。
  * 会员档位筛选（互斥全集划分）：全部 / 有效 Pro / 未开通（从未开通或 `status = none`）/ 过期或已撤销。
* **列表信息**：展示昵称与 `userId`、完整手机号与邮箱（手机注册的内部 `.invalid` 兼容邮箱自动标识为「手机号注册账号」）、账号状态徽章、当前 Pro 档位/实时状态/到期时间、注册时间。
* **单用户侧滑运营档案（详情抽屉）**：
  * 基础账号信息：ID、昵称、完整手机号、邮箱、账号状态、注销冷静期届满时间（如有）、当前有效会话数与推送设备数、注册时间。
  * Pro 权益与当日 AI 额度：实时套餐档位、来源渠道、到期时间、今日识图与文本的「已用 / 上限 / 剩余」实时快照、云端 AI 知情同意版本与授权时间。
  * 近期订阅与授权流水：展示该用户最近 20 条审计事件。
* **人工开通 / 顺延 Pro（弹窗）**：
  * 支持选择 `Pro 月卡`、`Pro 年卡`、`Pro 终身`。
  * 周期套餐须指定有效天数（`1–3650` 天）或指定晚于当前时间的到期时刻；默认勾选「有效 Pro 时在原到期日基础上顺延」（防吞掉用户剩余时长），也可取消勾选从当前时刻重新起算。
  * 选填操作原因，提交后原子更新权益快照（`source = admin_grant`）并写入 `ADMIN_GRANT` 审计事件。
  * **边界保护**：已正式注销封存的账号禁止修改权益（后端返回 `409`）。
* **人工撤销 Pro（确认弹窗）**：
  * 填写撤销原因后，将权益状态置为 `revoked`、关闭自动续订、立即降级为免费额度，并写入 `ADMIN_REVOKE` 审计事件。

### 5.3 Pro 兑换码管理（`/admin/promo-codes`）

* **状态体系**：按优先级实时计算状态——`已过期`（超过截止时间）> `已领完`（`redeemedCount >= maxRedemptions`）> `可核销`。
* **列表与筛选**：按兑换码关键词、状态、赠送套餐筛选分页，展示核销进度（`已核销 / 上限` 与剩余名额）及有效期。
* **生成兑换码（双模式）**：
  * **批量随机码**：支持自定义前缀（如 `BT26`）与数量（`1–100` 个），后台使用密码学随机数生成并自动剔除 `0/O/1/I/L` 易混淆字符，事务内防重入库；生成完成后弹出汇总窗支持**一键复制全部**。
  * **自定义单码**：支持输入 4–64 位字母数字活动码（自动转大写，重码返回 `409`）。
  * 均支持配置套餐档位（非终身必填有效天数）、单码可核销人数上限（`1–100000`）和可选核销截止日期。
* **修改与作废**：支持单码复制、修改上限（不得低于已核销次数）、调整过期时间或**一键作废**（立即置为已过期阻止新核销；已核销用户权益不受影响，不硬删码以保留审计记录）。

### 5.4 订阅与授权审计流水（`/admin/subscription-events`）

* 汇总展示全部渠道（`App Store`、`兑换码`、`后台人工授权`、`微信支付`、`支付宝`）的幂等交易与授权事件账本。
* 支持按渠道筛选及关键词检索（匹配幂等事件号 `externalEventId`、事件类型、用户 ID/昵称/完整手机号/邮箱），用于高频客服排查（如「已付款未到账」「兑换码是否被他人核销」）。
* 每条记录可点击「查看」弹出格式化 JSON 审计快照（含人工授权操作人、原因、变更前后状态，或 Apple 交易/通知摘要）。

### 5.5 众包食物审核池（`/admin/food-submissions`）

* **历史候选**：个人食物自动投递已关闭。保存个人食物不会新增候选或增加历史提交次数。发布历史候选前，请核对名称、品牌和配料中是否含有个人信息。
* **审核队列与角标**：顶部 Tab 实时显示「待审核」「已发布」「已驳回」「全部」及各状态计数；支持按「热度优先（聚合提交次数降序）」或「最近更新」排序，以及按食物名/品牌/条码搜索。
* **审核并发布入库（弹窗）**：
  * 展示聚合提交次数、原始配料表与采集来源（拍营养表 / 配料表估算 / 手动录入）。
  * 运营可微调规范名称、品牌、检索别名（逗号分隔）、分类、每 100g 热量/蛋白/碳水/脂肪、单份克数与自然量词（填写量词时强制校验配对克数）、商品条码、搜索排序加权（`-100` 至 `200`）和审核备注。
  * **冲突保护与更新回填**：提交后事务内原子发布/更新至 `bodytrace_food_reference`（`source = community`），并回填 `publishedFoodCode`；若目标 `foodCode` 已被其他 `cfcd`/`curated`/`community` 条目占用则返回 `409 FOOD_CODE_EXISTS`，绝不静默覆盖既有官方或精选数据；对已发布记录点击「更新发布」时自动同步参考库当前真实字段回填，避免冲掉既有精修别名与加权。
* **驳回脏数据（弹窗）**：填写驳回原因后标记 `rejected` 并保留原有去重键 `dedupeKey`。

### 5.6 公共食物参考库维护（`/admin/food-references`）

* **检索与分类**：按来源 Tab（全部 / 精选维护 `curated` / 社区审核入库 `community` / 官方成分表 `cfcd`）切换并显示计数；支持空格多词联合匹配名称、别名、编码、条码与分类，支持按最新录入、权重降序或名称排序。
* **新增精选食物**：运营可直接录入高频热门食品（默认 `source = curated`，省略 `foodCode` 时自动生成 `CUR_<12位十六进制>`，编码冲突返回 `409`）。
* **编辑纠错与加权**：支持局部修正营养值、补全别名和条码、调整 `searchBoost` 搜索排序加权以优化 C 端检索体验。
* **删除与防误删保护**：
  * 精选与社区条目可直接确认删除；
  * 官方《中国食物成分表》（`cfcd`）条目默认受后端保护拒绝删除，须在弹窗显式勾选二次确认（携带 `?force=1`）才放行；
  * 历史饮食记录已保存独立营养快照，修改或删除参考库条目不影响用户既有记录。

### 5.7 云端托管 AI 动态配置（`/admin/ai-config`）

* **三级优先级融合**：`数据库覆盖 > .env 环境变量 > 代码内置默认值`；写库成功后立即刷新当前进程 15 秒内存缓存，多实例工作进程在 15 秒内自动同步。
* **全局紧急熔断开关**：关闭后，`/api/v1/ai/{food-label,estimate,prefill-food}` 在扣减用户配额和调用上游前统一返回 `503`。
* **视觉模型 & 文本模型分区配置**：
  * 分别支持覆盖 Base URL（后端强制执行防 SSRF 校验：仅允许 `https://` 公网域名，拦截内网 IP、环回、云元数据地址与路径穿越）、Free/Pro 分档模型名、视觉思考链开关与文本联网搜索开关。
  * API Key 留空保存即保持库内原密文不变；填入新明文经 `AES-256-GCM` 加密落库；支持一键标记「清空库内密钥并回退 `.env`」；若主密钥轮换导致解密异常，顶部自动展示告警条并安全降级。
* **一键双档位连通性探测**：视觉与文本通道均支持独立点击 **「探测免费」** 或 **「探测 Pro」** 发送极轻量探测请求；未填新密钥时自动复用当前生效密钥，清空表单覆盖项或勾选清空数据库密钥时按落库后的 `.env`/默认回退值实时模拟验证（“所测即所存”），页面即时反馈档位、模型名、耗时（ms）、请求端点或脱敏后的中文错误原因。
* **每日分层配额与防刷热更新**：支持动态覆盖 Free/Pro 每日识图次数、每日文本次数与单人每分钟突发上限，实时反映在客户端剩余额度展示与扣费行锁桶中。

---

## 6. 后端接口清单汇总（15 个路由文件 / 20 个 HTTP 端点）

全部端点位于 `bodytrace` 项目的 `src/app/api/v1/admin/`，完整字段校验与响应示例见 [BodyTrace_API_Reference.md](BodyTrace_API_Reference.md#后台管理接口admin)。

| 模块 | 方法与路径 | 说明 |
| --- | --- | --- |
| 身份 | `GET /api/v1/admin/me` | 管理员登录态与白名单身份探测 |
| 总览 | `GET /api/v1/admin/overview` | 运营 KPI 与近 N 天按业务日聚合趋势 |
| 用户 | `GET /api/v1/admin/users` | 用户分页检索（含完整手机号与实时 Pro 状态） |
| 用户 | `GET /api/v1/admin/users/:id` | 单用户运营档案（权益、AI 配额、会话/设备、近 20 条流水） |
| 会员 | `POST /api/v1/admin/users/:id/entitlement` | 人工开通 / 顺延 / 撤销 Pro 会员并记审计账本 |
| 兑换码 | `GET / POST /api/v1/admin/promo-codes` | 兑换码分页查询与单码/批量生成（1–100） |
| 兑换码 | `PATCH /api/v1/admin/promo-codes/:code` | 调整核销上限、到期时间或一键作废 |
| 审计 | `GET /api/v1/admin/subscription-events` | 全局订阅、兑换、Webhook 与人工授权审计流水 |
| 审核 | `GET /api/v1/admin/food-submissions` | 众包候选食物分页列表、搜索与状态计数 |
| 审核 | `POST /api/v1/admin/food-submissions/:id/approve` | 微调并发布候选食物至公共参考库 |
| 审核 | `POST /api/v1/admin/food-submissions/:id/reject` | 驳回脏数据并拉黑去重键 |
| 参考库 | `GET / POST /api/v1/admin/food-references` | 公共食物参考库多词分页检索与新增精选条目 |
| 参考库 | `GET / PATCH / DELETE /api/v1/admin/food-references/:id` | 单条详情、字段纠错/加权更新与防误删删除 |
| AI 配置 | `GET / PUT /api/v1/admin/ai-config` | 读取脱敏配置与局部热更新（AES-256-GCM） |
| AI 配置 | `POST /api/v1/admin/ai-config/test` | 视觉 / 文本模型轻量连通性探测 |

---

## 7. 上线启用前置检查清单

原独立仓库方案下的跨仓回跳竞态与 Nginx 子路径部署复杂度已通过同仓内嵌 `/admin` 架构彻底消除。正式在生产或联调环境启用后台前，请核对以下 3 项：

1. **应用最新数据库迁移（必做）**
   * 后台依赖 `drizzle/mysql/0022_food_ai_pro_entitlement.sql`（众包食物审核池、Pro 会员权益、订阅审计、兑换码、AI 知情同意表及参考库扩展列）与 `drizzle/mysql/0023_ai_runtime_config.sql`（云端 AI 动态配置表）。
   * 备份并确认目标库无误后，执行 `npm run db:migrate`（未迁移前访问 `/admin` 各模块会自动展示迁移提示卡，写接口返回 `503 SCHEMA_NOT_MIGRATED`）。

2. **配置服务端管理员白名单 `ADMIN_USER_IDS`（必做）**
   * 在服务端 `.env`（切勿添加 `NEXT_PUBLIC_` 前缀）中配置管理员对应的 `bodytrace_user.id`（多个 ID 以英文逗号分隔）：
     ```dotenv
     ADMIN_USER_IDS=<管理员的 bodytrace_user.id>
     ```
   * 未配置 `ADMIN_USER_IDS` 时，所有 `/admin/*` 页面默认保持 `404` 隐蔽关闭状态。

3. **Node.js 24 LTS 运行时对齐**
   * 本地开发、构建机与生产服务器统一使用 `.nvmrc` / `package.json` 约定的 Node.js 24 LTS（`>=24.22.1 <25`）；服务器切换 Node 版本后需 `pm2 delete` 再 `pm2 start`。

---

## 8. 后续迭代规划建议（二期参考）

* **多角色权限体系**：团队扩容后，在 `bodytrace_user` 或独立角色表（如接入 Better Auth `admin` 插件）细分「超级管理员 / 内容审核员 / 客服 / 只读运营」。
* **更细颗粒度操作审计**：为 `bodytrace_food_submission` 增加 `reviewedBy` 记录审核人，补充公共参考库编辑操作日志。
* **批量与效率工具**：兑换码批次备注与 CSV 导出、公共食物参考库批量导入与重名/条码冲突检测、COS 餐照孤儿文件巡检统计（只读计数 + 受控清理）。
