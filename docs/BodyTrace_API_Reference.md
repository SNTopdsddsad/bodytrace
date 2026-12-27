# BodyTrace API 参考

本文档整理**当前已实现**的 HTTP 接口，按业务模块分类，供网页客户端与未来移动 App 共用。契约以代码为准（`src/app/api/v1/` 路由 + `src/services/` 校验），新增或修改接口时同步更新本文档。规划中尚未实现的接口见[开发指南](BodyTrace_Nextjs_MySQL_Development_Guide.md)第 5 节。

本文中的示例数据均为虚构合成数据，不代表任何真实用户。

## 目录

- [通用约定](#通用约定)
- [认证（auth）](#认证auth)
- [食物库（foods）](#食物库foods)
- [饮食记录与汇总（meals / summary / trends）](#饮食记录与汇总)
- [饮食照片接口](#饮食照片接口)
- [每日目标（goals）](#每日目标goals)
- [身体指标（measurements）](#身体指标measurements)
- [个人资料（profile）](#个人资料profile)
- [补剂记录（supplements）](#补剂记录supplements)
- [力量训练（workouts）](#力量训练workouts)
- [云端托管 AI 与配料表识别（ai）](#云端托管-ai-与配料表识别ai)
- [会员权益与订阅核验（entitlement / webhooks）](#会员权益与订阅核验entitlement--webhooks)
- [数据管理与账号注销（records / account）](#数据管理与账号注销records--account)
- [合规与协议（legal）](#合规与协议legal)
- [饭搭子与推送设备（buddy / devices）](#饭搭子与推送设备buddy--devices)
- [后台管理接口（admin）](#后台管理接口admin)

## 通用约定

| 项 | 约定 |
| --- | --- |
| Base URL | 应用部署地址，业务接口统一前缀 `/api/v1`，认证接口前缀 `/api/auth` |
| 认证 | 除公开协议、Apple 签名通知和受限小组件接口外，业务接口需登录。网页走 cookie 会话；App 登录后可携带 `Authorization: Bearer <token>`（better-auth bearer 插件已启用） |
| 业务接口 CSRF | `/api/v1` 依赖登录会话的写方法（POST/PATCH/PUT/DELETE）拒绝 `Sec-Fetch-Site: cross-site`；携带非空 `Origin` 头时，完整 `origin`（协议 + 主机 + 端口）必须与应用地址一致，否则 401；依赖浏览器 Cookie 会话（无 `Authorization: Bearer`）的写请求必须携带同源 `Origin`，原生 App 纯 Bearer 请求无需携带 `Origin` |
| 认证接口 CSRF | `/api/auth` 使用 Better Auth 自身的可信源与 CSRF 校验，包含协议、Origin/Referer 与 Fetch Metadata 规则；来源校验失败返回 403，不能套用业务接口的 host 比较和 401 约定 |
| 命名 | 请求与响应 JSON 均为 camelCase |
| 成功响应 | 业务数据通常包在语义键里，如 `{ foods }`、`{ entry }`、`{ goals }`；summary、trends 和 measurements 面板按各自示例返回对象 |
| 业务错误响应 | `/api/v1` 的预期业务错误包含 `{ "error": "说明" }`，部分接口附带 `code`，配合 400 / 401 / 404 / 409 等状态码；照片接口另有 413 / 502 / 503 |
| 认证错误响应 | `/api/auth` 采用 Better Auth 的 `{ "code": "错误代码", "message": "说明" }`；可返回 400 / 401 / 403 / 404 / 429 / 503 等状态，详见认证章节 |
| 业务日期 | 真实日历日期 `YYYY-MM-DD`，拒绝 `2026-02-30` 等溢出日期；按 `APP_TIMEZONE`（默认 `Asia/Shanghai`）计算"今天" |
| 测量时间 | `HH:mm` 字符串，可空；创建/更新时间戳为 ISO-8601 UTC |
| 营养单位 | 热量 kcal，蛋白质/碳水/脂肪 g；食物库营养值按**每 100g** 保存，饮食记录按实际克数折算为快照 |
| 所有权 | `userId` 一律来自服务端会话；单条资源访问他人数据按 404 处理，不泄露其存在 |

身体指标写入接口拒绝多余 JSON 字段；其他业务写入接口会忽略 schema 未定义的字段，这些字段不会被保存。手机号接口同样拒绝多余字段。客户端仍应只提交各接口定义的请求字段，不能依赖返回的 ORM 字段作为可写字段。

以下为 `/api/v1` 常见错误码（各接口不再重复列出，仅列特有行为）；错误说明供人阅读，不作为稳定的机器错误代码：

| 状态码 | 含义 |
| --- | --- |
| 400 | 请求体或参数校验失败；请求体错误通常为 `字段路径: 说明`，路径由实际校验结果决定 |
| 401 | 未登录、会话过期，或写方法 Origin 校验失败 |
| 404 | 资源不存在或不属于当前用户 |
| 409 | 并发或幂等冲突（版本号、请求编号、体重来源等） |

## 认证（auth）

认证由 [better-auth](https://www.better-auth.com/) 提供并托管在 `/api/auth/*`，请求/响应字段以 better-auth 文档为准。当前应用实际使用以下端点：

Cookie 认证的写请求应携带可信 `Origin`（协议、主机、端口与应用地址一致）；缺少有效 Origin/Referer 或来源不可信时可能得到 `403`，错误代码如 `MISSING_OR_NULL_ORIGIN`、`INVALID_ORIGIN`。原生 App 不携带浏览器 Cookie 和 Fetch Metadata 时可使用 Bearer 调用，不能据此推断 Cookie 请求也跳过来源校验。认证错误直接返回 `{code, message}`，例如短信未开放时为 `503 {"code":"SMS_UNAVAILABLE","message":"短信登录暂未开放，请稍后再试；原邮箱账号可使用邮箱登录。"}`。

| 方法与路径 | 用途 |
| --- | --- |
| `POST /api/auth/phone-number/send-otp` | 发送登录验证码，`{phoneNumber}`；支持大陆 11 位号码或 `+86` 格式，内部统一为 `+86`，成功返回 `{message:"code sent"}`，不返回验证码 |
| `POST /api/auth/phone-number/verify` | 验证并登录，`{phoneNumber, code}`；`code` 为数字字符串，位数由 `SMS_CODE_LENGTH` 决定（默认 6 位）；首次验证自动注册，成功返回 `{status:true, token, user}` 并设置会话 cookie |
| `POST /api/auth/apple/native` | iOS 通过 Apple 登录，返回 `{status:true, token, user}`、会话 cookie 和签名响应头 `set-auth-token` |
| `POST /api/auth/sign-up/email` | 保留的邮箱注册 API，`{name, email, password}`；网页注册入口已统一到手机号，不接受手机号相关字段 |
| `POST /api/auth/sign-in/email` | 登录，`{email, password}`；App 可从响应取 token 供 Bearer 调用 |
| `POST /api/auth/sign-out` | 退出登录，作废当前会话 |
| `GET /api/auth/get-session` | 查询当前会话与用户，未登录返回 `null` |
| `POST /api/auth/request-password-reset` | 申请密码重置，`{email, redirectTo}`；仅在开发模式且应用地址为回环地址时启用，链接输出到服务端终端，不发送邮件 |
| `POST /api/auth/reset-password` | 使用一次性令牌设置新密码，`{token, newPassword}`；成功后旧会话全部失效 |

密码长度为 8–128 字符；密码找回令牌 15 分钟有效，成功后其他重置令牌和旧会话作废。申请接口仅在 `NODE_ENV=development` 且 `BETTER_AUTH_URL` 的主机为 `localhost`、`127.0.0.1` 或 `::1` 时开放，其他环境返回 `400 {"code":"RESET_PASSWORD_DISABLED","message":"Reset password isn't enabled"}`，不会签发链接。

手机号验证码接口只接受表中字段，不开放 `updatePhoneNumber`、`disableSession` 或额外用户字段。手机号仅支持大陆 +86；`/sign-in/phone-number`（手机密码登录）、`/phone-number/request-password-reset` 和 `/phone-number/reset-password` 未开放，返回 404。不支持邮箱账号绑定手机号、改号或账号合并，旧邮箱账号继续使用邮箱登录。

验证码有效期由 `SMS_CODE_EXPIRE_MINUTES` 决定（默认 5 分钟），最多 3 次错误尝试、成功一次性消费，重发作废旧码。验证码摘要和错误次数在独立命名空间按固定主键保存，通过事务行锁处理重发与验证；错误次数原地更新，不能复活被重发替换的旧码。格式错误返回 400 `INVALID_PHONE_INPUT`；错码/过期/已消费返回 `INVALID_OTP`、`OTP_EXPIRED`、`OTP_NOT_FOUND` 等 400，尝试耗尽返回 403 `TOO_MANY_ATTEMPTS`。未配置短信返回 503 `SMS_UNAVAILABLE`，发送失败或结果未知返回 503 `SMS_SEND_FAILED`；收到短信后仍可验证，不自动重发，也不要求本次页面曾发起发送。

同号发送间隔由 `SMS_RATE_LIMIT_SECONDS` 决定（默认 60 秒），另有同号每 24 小时 10 次、同来源每分钟 5 次的限制。窗口从首次占用起计算，失败/结果未知也占额度。数据库频控返回 429 `SMS_RATE_LIMITED` 并带 `Retry-After` 秒数；另有 Better Auth 自身接口限流。只有受控生产代理配置的来源头会被信任，否则使用共享桶。

上述配置均为整数：`SMS_CODE_LENGTH` 允许 4–6（遵循[阿里云验证码模板变量规范](https://help.aliyun.com/zh/sms/user-guide/verification-code-template-specifications/)），`SMS_CODE_EXPIRE_MINUTES` 允许 1–30，`SMS_RATE_LIMIT_SECONDS` 允许 1–3600；非法配置会报错。登录页使用服务端传入的同一份配置。

手机注册用户的 `user` 含 `phoneNumber`（规范化 `+86` 号码）和 `phoneNumberVerified:true`；`email` 为兼容认证模型而生成的内部 `.invalid` 地址，不能用于邮件联系或当作已填写邮箱展示。旧邮箱用户的 `phoneNumber` 可为 null，业务归属仍统一使用 `user.id`。请求与响应包含私人身份信息，不能记录验证码、会话 token 或完整手机号。

### POST /api/auth/apple/native

iOS 原生登录，无需已有会话。每次授权使用安全随机源生成新的高熵 `rawNonce`（例如 32 个随机字节编码为十六进制），将其 SHA-256 小写十六进制摘要赋给 Apple 授权请求的 `nonce`，回调后提交原始值。请求体只接受以下 JSON 字段。

| 字段 | 约束 |
| --- | --- |
| `identityToken` | 必填，Apple 返回的 UTF-8 JWT，1–8192 字符 |
| `rawNonce` | 必填，16–256 个可见 ASCII 字符（不含空格） |
| `authorizationCode` | 最多 4096 字符，生产环境或已配置换码时必填且非空，建议客户端始终提交 |
| `givenName`、`familyName` | 各最多 120 字符，可省略或为 `null`，仅首次建号用于合成昵称 |

服务端使用 Apple 公钥校验 RS256 签名、签发方、包名、签发与过期时间、用户标识及 nonce。令牌签发年龄最多 1 小时，时钟偏移容差 60 秒。验签后一次性消费，换码失败也不能重用。生产环境必须向 Apple 换取刷新令牌并加密保存，缺少换码配置时在消费身份令牌前返回 503。仅 `development` 或 `test` 环境允许缺少换码配置时只验签登录。生产配置见 `.env.example`。Web 社交入口 `/api/auth/sign-in/social` 继续返回 404。

首次按 Apple `sub` 建立独立账号。已验证、合法且未占用的邮箱（含 Apple 隐藏邮件转发地址）转为小写保存，否则分配 `<UUID>@apple.bodytrace.invalid` 并置 `emailVerified: false`，不用于联系或展示。不会按邮箱自动合并账号，重登不覆盖昵称或邮箱。首次姓名均为汉字时姓在前，否则名在前，最多 32 个码点，缺省为“Apple 用户”。

成功返回 200 和 `{status:true, token, user}`，字段与手机号验证登录相同。App 可将签名响应头 `set-auth-token` 安全保存后放入 `Authorization: Bearer <token>`。不要记录请求体、令牌或授权码。结果未知时先核对会话，需要重试请重新发起 Apple 授权。

| HTTP | 错误 |
| --- | --- |
| 400 | `INVALID_APPLE_INPUT`，字段错误或配置换码后缺少授权码 |
| 401 | `INVALID_APPLE_NONCE` 随机数缺失、非法或不匹配，`INVALID_APPLE_ID_TOKEN` 身份令牌无效，`APPLE_TOKEN_REPLAYED` 已消费，`INVALID_APPLE_AUTH_CODE` 授权码被拒绝，`UNAUTHORIZED` 会话创建失败 |
| 403 / 429 | 来源校验失败或触发 Better Auth 限流（每 60 秒 20 次） |
| 503 | `APPLE_SIGNIN_UNAVAILABLE`，换码配置缺失、Apple 返回 `invalid_client` 或 `invalid_request`、网络或服务异常。授权码失效（`invalid_grant`）返回 401 |

## 食物库（foods）

个人食物库按用户隔离；`/reference` 为全体用户共享的只读公共参考库（包含《中国食物成分表》官方数据、精选条目与经管理员审核通过的社区包装食品）。所有营养值严格按**每 100g** 为基准存储。

### GET /api/v1/foods

搜索自己的个人食物库。查询参数：

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `q` | 否 | 先转义 SQL LIKE 通配符（`\`、`%`、`_` 按字面字符处理），去除首尾空白后按空白拆分为最多 4 个关键词（`AND` 同时命中），每个词做不区分大小写的 `name` 或 `brand` 包含匹配；省略或空白返回全部 |
| `favorite` | 否 | 只有字符串 `true` 启用收藏筛选；省略或其他值不筛选，不返回参数错误 |

排序优先级：收藏优先（`isFavorite DESC`）→ 名称完全相等 → 名称或品牌前缀匹配 → 名称字数更短优先 → 名称字典序升序。

例如 `GET /api/v1/foods?q=盒马 荞麦`：

```json
{
  "foods": [
    {
      "id": "0b6b2c6e-6d61-4b0f-9e6f-0b9e6f0b9e6f",
      "userId": "3RglEM0eLzPXnXkm8jKYJptuY",
      "name": "高蛋白鸡胸肉荞麦面包",
      "brand": "盒马",
      "calories": 236.6,
      "protein": 14.8,
      "carbs": 35.2,
      "fat": 4.1,
      "servingGrams": 65,
      "servingUnit": "袋",
      "sodiumMg": 285,
      "dietaryFiber": 4.2,
      "sugar": 1.5,
      "ingredients": "全麦粉、鸡胸肉、饮用水、荞麦粉、鸡蛋、赤藓糖醇",
      "barcode": "6970000000001",
      "isFavorite": true,
      "createdAt": "2026-10-01T08:00:00.000Z",
      "updatedAt": "2026-10-01T08:00:00.000Z"
    }
  ]
}
```

### POST /api/v1/foods

新增个人食物。营养值统一按**每 100g** 填写。通过「拍配料表 / 营养成分表」创建的包装食品可在个人库中一并保存自然量词（`servingUnit`）及钠、膳食纤维、糖、配料表与条形码等扩展字段。

```json
{
  "name": "高蛋白鸡胸肉荞麦面包",
  "brand": "盒马",
  "calories": 236.6,
  "protein": 14.8,
  "carbs": 35.2,
  "fat": 4.1,
  "servingGrams": 65,
  "servingUnit": "袋",
  "sodiumMg": 285,
  "dietaryFiber": 4.2,
  "sugar": 1.5,
  "ingredients": "全麦粉、鸡胸肉、饮用水、荞麦粉",
  "barcode": "6970000000001",
  "captureSource": "nutrition_table"
}
```

| 字段 | 类型 | 校验与说明 |
| --- | --- | --- |
| `name` | string | 必填，去空格后 1–100 字 |
| `brand` | string \| null | 可选，去空格后 ≤100 字（空白字符串自动转为 `null`） |
| `calories` | number | 必填，0–2000（每 100g 千卡） |
| `protein` / `carbs` / `fat` | number | 可选，默认 0，0–200（每 100g 克） |
| `servingGrams` | number \| null | 可选，1–5000，单份克数 |
| `servingUnit` | string \| null | 可选，≤16 字，自然量词标签（如 `"袋"`、`"颗"`、`"片"`）；省略或 `null` 时客户端默认展示“一份” |
| `sodiumMg` | number \| null | 可选，0–100000（每 100g 钠毫克数） |
| `dietaryFiber` | number \| null | 可选，0–100（每 100g 膳食纤维克数） |
| `sugar` | number \| null | 可选，0–200（每 100g 糖克数） |
| `ingredients` | string \| null | 可选，≤1000 字，配料表摘要原文 |
| `barcode` | string \| null | 可选，≤32 字，商品条形码 |
| `captureSource` | enum \| null | 可选，`nutrition_table` / `ingredients_estimate` / `manual`，为兼容已有客户端，仅校验来源，不保存该字段 |

- **防连点幂等保护**：同一用户下若已存在 `LOWER(TRIM(name))` + `LOWER(TRIM(COALESCE(brand, '')))` 完全一致且四项基础宏量（`calories`、`protein`、`carbs`、`fat`）相同的食物，直接幂等返回已有条目，避免弱网重复点击产生双胞胎记录。
- **个人食物保存范围**：新建、重复补录和编辑均只写入本人食物库。即使携带品牌、条码或标签识别结果，也不会向 `bodytrace_food_submission` 添加候选或增加历史候选的 `submitCount`。
- 成功返回 `201 { food }`（幂等命中既有条目时亦返回 `{ food }`）。

### PATCH /api/v1/foods/:id

部分更新，未提交的字段保持原值；`isFavorite` 用于收藏开关。

```json
{ "isFavorite": true, "servingGrams": 65, "servingUnit": "袋" }
```

| 字段 | 类型 | 校验 |
| --- | --- | --- |
| 同 POST 的字段（`captureSource` 仅校验） | — | 均可选；`protein`/`carbs`/`fat` 不再默认 0，省略即保持原值 |
| `isFavorite` | boolean | 可选 |

成功返回 `{ food }`；食物不存在或不属于当前用户返回 `404 {"error":"食物不存在"}`。

### DELETE /api/v1/foods/:id

删除食物。历史饮食记录保留写入时的营养快照，不受影响。成功返回 `{ "ok": true }`，不存在返回 404。

### GET /api/v1/foods/recents

最近吃过的食物：按当前用户全部饮食记录中的 `createdAt` 求每种食物最近一次录入时间，倒序返回最多 12 种；时间相同时按食物 `id` 升序稳定排序。先去重再取 12 种，不截断原始记录数量；不按饮食业务日期排序。只返回本人食物库中仍存在的食物，已删除的食物不返回。返回 `{ foods }`，元素结构同上。

### GET /api/v1/foods/reference?q=

搜索公共食物参考库（《中国食物成分表（标准版第6版）》1677 种基础食物 + 经审核发布的精选/社区包装食品）。响应携带 `Cache-Control: private, max-age=300`（5 分钟客户端缓存）。

- `q` 省略或去除首尾空白后为空时返回空数组。
- **分词与相关性排序**：先转义 SQL LIKE 通配符，再按空白拆分为最多 4 个关键词（`AND` 同时命中），联合匹配 `name` 与 `aliases`（俗称别名，如 `"白米饭,熟米饭"`、`"西红柿"`）。按多级相关性得分降序排列（精确命中 `name` `+100`、精确命中 `alias` `+85`、前缀命中 `name` `+60`、前缀命中 `alias` `+35`、`+ searchBoost - CHAR_LENGTH(name)`），使高频基础熟食排在最前，最多返回 20 条。

```json
{
  "foods": [
    {
      "id": 810,
      "foodCode": "08-1-101",
      "name": "鸡蛋（红皮）",
      "aliases": "鸡蛋,水煮蛋",
      "englishName": "Egg, red shell",
      "category": "蛋类及制品",
      "calories": 156,
      "protein": 12.8,
      "carbs": 2.4,
      "fat": 11.1,
      "dietaryFiber": 0,
      "sodiumMg": 131.5,
      "sugar": null,
      "edible": 88,
      "servingGrams": 50,
      "servingUnit": "颗",
      "barcode": null,
      "source": "cfcd",
      "searchBoost": 30
    }
  ]
}
```

## 饮食记录与汇总

记录保存当时的食物名称与营养快照。修改克数时按该记录当前的固定基准折算，结果保留一位小数。旧记录首次修改克数或营养时，以修改前的克数和营养值固定基准。餐次固定为 `breakfast` / `lunch` / `dinner` / `snack`。照片独立归属用户、日期和餐次，每餐最多上传 6 张有效照片。照片文件存腾讯云 COS，数据库只保存对象 key 与尺寸等元数据。

本人单日记录、日汇总、创建、编辑及整餐复制返回的完整记录带有 `editVersion` 和 `per100g`。前者是单条编辑的版本，后者是该条记录每 100g 的热量、蛋白质、碳水和脂肪。预览改份量时应使用 `per100g` 的原始精度，避免用已舍入的本份数值反推。食物库配方变化不会更新历史快照。

### GET /api/v1/meals?date=YYYY-MM-DD

某天的全部记录，按创建顺序排列。`date` 必填且格式合法，否则 400。

```json
{
  "entries": [
    {
      "id": "5a1f7c2e-1111-4c8a-9d3d-2f4b5a6c7d8e",
      "userId": "3RglEM0eLzPXnXkm8jKYJptuY",
      "date": "2026-10-18",
      "mealType": "breakfast",
      "mealTime": "08:30",
      "foodId": "0b6b2c6e-6d61-4b0f-9e6f-0b9e6f0b9e6f",
      "referenceCode": null,
      "name": "鸡胸肉",
      "grams": 200,
      "calories": 236,
      "protein": 49.2,
      "carbs": 1.2,
      "fat": 3.8,
      "per100g": { "calories": 118, "protein": 24.6, "carbs": 0.6, "fat": 1.9 },
      "editVersion": "d676b34f890dfdae5c99bf73a198abaed3e017ce10f1d24c96c0735cfb019daa",
      "createdAt": "2026-10-18T00:30:00.000Z"
    }
  ],
  "photos": [
    {
      "id": "9b7f2a41-2222-4a9b-8c1d-3e4f5a6b7c8d",
      "date": "2026-10-18",
      "mealType": "breakfast",
      "url": "https://images.example.com/main.webp",
      "thumbUrl": "https://images.example.com/thumb.webp",
      "width": 1600,
      "height": 1200,
      "position": 0
    }
  ]
}
```

`foodId` 在食物被删除后为 `null`，记录仍可改克数、可删除。顶层 `photos` 为当天全部照片，按早/午/晚/加餐及餐内 `position` 排序，始终是数组，没有照片时为空数组；元素结构和排序见[饮食照片接口](#饮食照片接口)。

餐照存放于私有读写的 COS 桶。大图 `url` 和缩略图 `thumbUrl` 为仅用于对应对象的 HTTPS GET 签名链接，自签发起默认且最长 900 秒有效。生成失败的字段为 `null`。不得持久化、记录或转发链接。下载地址失效时可重新读取 `GET /api/v1/meals?date=YYYY-MM-DD`，按日期、餐次和照片 ID 匹配新地址后重试一次。饭搭子只通过 `GET /api/v1/buddy/today` 重新核对共享范围并获取缩略图，关闭共享或解绑后对方不能获得新链接。COS 的 401、403、404 不代表 BodyTrace 登录失效，不向 COS 发送账号令牌或 Cookie。

### POST /api/v1/meals

三种写入方式均可传 `mealTime`，格式为业务日期内的 24 小时时分 `HH:mm`。同一次记餐开始时取一次上海时间，所有食物、复用记录和餐照请求复用这个值，上传或重试时不要重新取时间。此值不改变业务日期或实际创建时间。未指定时按创建时间分组。

记一笔饮食，支持三种请求形态（均拒绝未来日期）：

**形态 1：从本人食物库记餐**

```json
{ "date": "2026-10-18", "mealType": "breakfast", "foodId": "0b6b2c6e-6d61-4b0f-9e6f-0b9e6f0b9e6f", "grams": 200 }
```

| 字段 | 类型 | 校验 |
| --- | --- | --- |
| `date` | string | 合法日历日期，且不能是未来日期 |
| `mealType` | enum | `breakfast` / `lunch` / `dinner` / `snack` |
| `foodId` | uuid | 必须存在于本人食物库 |
| `grams` | number | 1–5000 |

**形态 2：一次性快照记餐（不写入个人食物库）**

适用于外食、AI 估算等无需沉淀进个人食物库的记录；`calories` / `protein` / `carbs` / `fat` 沿用每 100g 基准，服务端按 `grams` 折算并固定每 100g 基准快照（后续 `PATCH /api/v1/meals/:id` 改克数可精确重算）。

```json
{
  "date": "2026-10-18",
  "mealType": "lunch",
  "foodId": null,
  "referenceCode": null,
  "name": "兰州牛肉面（普通碗）",
  "grams": 450,
  "calories": 116,
  "protein": 5,
  "carbs": 16.4,
  "fat": 3.2
}
```

| 字段 | 类型 | 校验 |
| --- | --- | --- |
| `date` | string | 合法日历日期，且不能是未来日期 |
| `mealType` | enum | `breakfast` / `lunch` / `dinner` / `snack` |
| `foodId` | `null`（可选） | 省略或 `null`；传非空字符串会触发形态 1 食物库校验 |
| `referenceCode` | `null`（可选） | 省略或 `null`；传非空字符串会触发形态 3 公共库校验 |
| `name` | string | 1–100 字符（自动 trim） |
| `grams` | number | 1–5000 |
| `calories` | number | 0–2000（每 100g 千卡） |
| `protein` / `carbs` / `fat` | number（可选，默认 0） | 0–200（每 100g 克） |

**形态 3：从公共食物参考库直记（`referenceCode`，不克隆进个人食物库）**

适用于直接从 `GET /api/v1/foods/reference` 结果记餐。服务端按 `referenceCode`（对应 `bodytrace_food_reference.foodCode`）读取每 100g 营养基准并折算写入饮食快照，记录 `entry.referenceCode`（`entry.foodId` 为 `null`），**绝不向用户个人 `bodytrace_food` 插入系统克隆副本**。

```json
{ "date": "2026-10-18", "mealType": "breakfast", "mealTime": "08:10", "referenceCode": "08-1-101", "grams": 100 }
```

| 字段 | 类型 | 校验 |
| --- | --- | --- |
| `date` | string | 合法日历日期，且不能是未来日期 |
| `mealType` | enum | `breakfast` / `lunch` / `dinner` / `snack` |
| `referenceCode` | string | 必填，1–32 字符，必须命中 `bodytrace_food_reference.foodCode` 且具有有效热量值 |
| `grams` | number | 1–5000 |

成功 `201` 返回 `{ entry }`（营养按克数折算后的快照，不含 `photos`）；使用形态 1 但食物不存在或非本人、或使用形态 3 但 `referenceCode` 不存在/无有效热量时返回 `404 {"error":"食物不存在"}`。

### PATCH /api/v1/meals/:id

每次请求只能执行一种操作，成功返回 `200 { entry }`（不含 `photos`）。

- 按字段编辑时提交 `{ "expectedVersion": "d676b34f890dfdae5c99bf73a198abaed3e017ce10f1d24c96c0735cfb019daa", "changes": { "name": "烤鸡胸肉" } }`。`expectedVersion` 取自打开表单时的 `entry.editVersion`（64 位小写十六进制）。`changes` 至少包含一个改动，可选名称 `name`（去除首尾空白后 1–100 字符）、份量 `grams`（1–5000）、每 100g 的热量 `calories`（0–2000）和 `protein`、`carbs`、`fat`（各 0–200）。营养字段传 0 表示清零，省略表示不改该项基准。只改名称保留所有营养数值。份量改变时按新份量和更新后的基准折算整份营养。保留原 ID、来源、时间和餐次，不修改任何食物库。
- 兼容旧版单独提交 `{ "grams": 12.5 }`（1–5000，支持小数）。新版编辑份量也使用 `expectedVersion` 和 `changes`。
- 移动单条记录时提交 `{ "expectedMealType": "lunch", "mealType": "dinner" }`，分别指定客户端看到的原餐次和目标餐次。服务端只修改原记录的 `mealType`，保留 ID、日期、用餐时间、创建时间、食物来源、名称、克数、营养快照及折算基准。餐照留在原餐次。移动后应刷新当日汇总以获取两餐的新版本号。

重复移动到当前所属餐次会直接返回该记录。记录已移至第三个餐次或单条编辑版本已变化时返回 `409`，客户端应刷新并让用户核对，不能自动套用新版本覆盖。混用操作、空修改、字段缺失、多传字段、编号格式错误或修改未来的记录返回 `400`。记录不存在或不属于当前用户返回 `404`。

### DELETE /api/v1/meals/:id

删除一条记录，返回 `{ "ok": true }`；不存在（含重复删除）返回 404。该餐的照片及删除标记不受影响，即使删除最后一条食物记录也保留照片。

### DELETE /api/v1/meals

清空当前用户指定日期的一餐。先从 `GET /api/v1/summary?date=YYYY-MM-DD` 取该餐的 `byMeal[].version`，在用户确认食物和照片数量后提交当时的版本。

```json
{ "date": "2026-10-18", "mealType": "lunch", "version": "81ad31f4d90fdc882fa93d9661998908badb53667a3f56e68d558babeadbe450" }
```

成功返回 `200 { "cleared": { "mealEntries": 3, "mealPhotos": 2 } }`。同一事务内删除食物记录并为有效餐照设置删除标记，提交后清理主图和缩略图。支持只有照片的餐次。确认的餐次本来就为空时，两项计数都为 0。

餐内记录增删、编辑名称、份量或营养基准以及照片增删都会使旧的整餐版本失效，返回 409 并保留当前记录。成功删除后用原版本重试也返回 409。客户端应重新读取汇总，仍需删除时请用户再次确认。日期无效或在未来、餐次非法、版本缺失或格式错误及多余字段均返回 400。未登录或 Origin 校验失败返回 401。

### GET /api/v1/meals/recent

查询某基准日期往前近 N 天（含当天）可复用的历史餐次摘要，按日期倒序、同日早/午/晚/加餐顺序排列，每餐内保留原条目顺序。

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `date` | 否 | 合法日历日期 `YYYY-MM-DD`，省略默认应用时区今天；非法返回 400 |
| `days` | 否 | `1–30` 的整数，默认 `14`。传 `1` 只查基准日，默认窗口从基准日前 13 天起算。非法返回 400 |
| `mealType` | 否 | `breakfast` / `lunch` / `dinner` / `snack`；传入时仅返回该餐次并自动排除 `(date, mealType)` 自身 |

```json
{
  "date": "2026-10-18",
  "days": 14,
  "meals": [
    {
      "date": "2026-10-17",
      "mealType": "breakfast",
      "label": "早餐",
      "itemCount": 2,
      "totals": { "calories": 386, "protein": 31.2, "carbs": 42, "fat": 9.8 },
      "items": [
        { "id": "5a1f7c2e-1111-4c8a-9d3d-2f4b5a6c7d8e", "foodId": "0b6b2c6e-6d61-4b0f-9e6f-0b9e6f0b9e6f", "name": "鸡蛋", "grams": 100, "calories": 156, "protein": 12.8, "carbs": 2.4, "fat": 11.1 }
      ]
    }
  ]
}
```

### POST /api/v1/meals/copy

可传目标餐次的 `mealTime`，复制出的所有条目共用这个时间。相同请求编号携带不同的目标时间返回 `409`。

将某历史餐次的全部食物条目在单事务内原子复制到目标日期与餐次，沿用源记录当时的名称与营养基准（支持已删除食物、迁移前旧记录和 AI 一次性快照），不复制餐次照片。请求体拒绝多余字段，按当前用户内的 `requestId` 幂等：

```json
{
  "requestId": "7f3a9c1e-3333-4d8a-b6f5-9e8d7c6b5a4f",
  "date": "2026-10-18",
  "mealType": "breakfast",
  "sourceDate": "2026-10-17",
  "sourceMealType": "breakfast"
}
```

| 字段 | 类型 | 校验 |
| --- | --- | --- |
| `requestId` | UUID | 必填，当前用户内唯一；重试复用同一编号 |
| `date` | string | 目标业务日期，合法日历日期且不能是未来日期 |
| `mealType` | enum | 目标餐次：`breakfast` / `lunch` / `dinner` / `snack` |
| `sourceDate` | string | 源历史日期，合法日历日期 |
| `sourceMealType` | enum | 源餐次；禁止与 `(date, mealType)` 完全相同（400） |

- 首次复制成功返回 `201 { entries }`（数组顺序与源餐一致，不含 `photos` 与内部 `nutritionBasis`）。
- 相同用户、相同 `requestId` 与相同载荷重放返回 `200 { entries }`，不重复创建记录。
- 源历史餐次为空返回 `404`。
- `requestId` 已用于其他餐次、或该次复制生成的记录已全部删除时返回 `409`。

### 饮食照片接口

上传、按请求编号核对和删除的响应均带 `Cache-Control: private, no-store`，包括错误响应。

照片属于 `(userId, date, mealType)`，一餐可以只有照片。三个接口均需登录；POST / DELETE 沿用 Origin 检查，`userId` 只来自服务端会话。旧 `/api/v1/meals/:id/photos` 及其删除子路由已移除。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| POST | `/api/v1/meal-photos` | 上传单张照片，支持按 `requestId` 幂等重试 |
| GET | `/api/v1/meal-photos?requestId=UUID` | 核对一次上传是否已经保存 |
| PATCH | `/api/v1/meal-photos/:photoId/cover` | 指定本人该时段的饭搭子封面 |
| DELETE | `/api/v1/meal-photos/:photoId` | 删除本人照片 |

照片列表从 `GET /api/v1/meals?date=` 的顶层 `photos`、`GET /api/v1/summary?date=` 的 `byMeal[].photos` 读取。食物记录对象不再附带 `photos`。照片不产生热量或营养估计。

**照片对象 `MealPhotoDto`**

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `id` | UUID string | 照片 ID，与上传的请求编号不同 |
| `date` | string | 业务日期 `YYYY-MM-DD` |
| `mealType` | enum | breakfast / lunch / dinner / snack |
| `url` / `thumbUrl` | string 或 null | WebP 主图 / 缩略图地址，各自生成失败时返回 null |
| `width` / `height` | number | 主图宽高，单位 px |
| `position` | number | 餐内排序值，从 0 递增；删除后不重排，可能不连续或大于 5 |
| `isCover` | boolean | 是否带有手动封面标记，自动选中不会写入标记 |

列表包含四个餐次的全部未删除照片。地址生成失败时保留照片的 ID、顺序和尺寸，已入库的上传仍可按编号核对成功。照片数量和餐次 `version` 取决于实际记录，链接失败、恢复或续签均不改变版本。客户端可重新读取餐次以获取地址。响应与图片均禁止缓存。响应不单独返回对象 key，不包含密钥、文件摘要或 `requestId`。

#### POST /api/v1/meal-photos

请求类型为 `multipart/form-data`：

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `date` | 是 | 真实日历日期 `YYYY-MM-DD`，不能晚于 `APP_TIMEZONE`（默认 Asia/Shanghai）的今天 |
| `mealType` | 是 | breakfast / lunch / dinner / snack |
| `mealTime` | 否 | 与食物记录共用的业务时间 `HH:mm`，重放时改变该字段返回 `409` |
| `requestId` | 否，新客户端必传 | UUID，当前用户内唯一，重试复用编号和同一份实际上传文件字节 |
| `aestheticScore` | 否 | 本机美学评分，十进制字符串，范围 `[-1, 1]`，校验后按 `Math.round(v * 1000) / 1000` 保留三位小数 |
| `isUtility` | 否 | 是否为截图、小票或文档，只接受字符串 `true` 或 `false` |
| `isLowQuality` | 否 | 是否模糊或过暗，只接受字符串 `true` 或 `false` |
| `file` | 是 | 单张非空文件，1 B–8 MiB |

上传时省略顶层表单字段 `type`。只要提交该字段，即使值为空或同时提供有效的 `mealType`，接口也返回 400。文件部分可以照常声明 MIME 类型，如下例的 `type=image/png`。

输入实际解码支持 JPEG / PNG / WebP / AVIF，最多 40,000,000 像素；HEVC 编码的 HEIC 需客户端先转换。服务端按 EXIF 方向旋转、去 EXIF/GPS、转 WebP，主图长边最多 1600px，缩略图最多 480px，小图不放大。每餐最多六张有效照片；迁移得到的历史超额照片保留，但不允许继续上传。

为每张照片生成一次请求编号，重新压缩可能改变摘要，不应在重试时重新压缩。省略编号仍可上传，但不具备幂等保证。

```bash
curl --request POST "$BASE_URL/api/v1/meal-photos" \
  --header "Authorization: Bearer $SESSION_TOKEN" \
  --form "date=$MEAL_DATE" \
  --form "mealType=lunch" \
  --form "requestId=$PHOTO_REQUEST_ID" \
  --form "file=@./synthetic-photo.png;type=image/png"
```

使用合成图片；变量只在本地设置，勿提交真实会话。不要手动设置 multipart Content-Type。

首次成功为 `201 { photo }`。同一用户、编号、日期、餐次、`mealTime` 和文件字节重放为 `200 { photo }`，即使满六张仍可重放。评分字段缺省时存为 `null`，空串、非法布尔值或越界评分返回 `400`。合法评分差异不影响重放，也不覆盖首次入库值。相同文件配新编号是新上传，不同用户可以使用相同编号。

| 状态 | 场景 |
| --- | --- |
| 400 | 提交了顶层 `type` 字段、日期/餐次/UUID 非法、未来日期、非 multipart、缺少或空文件、解码/格式/像素数失败、该餐满六张 |
| 401 | 未登录、会话过期或 Origin 校验失败 |
| 404 | 上传提交前用户已被删除 |
| 409 | 编号用于其他日期/餐次/文件，或对应照片已删除 |
| 413 | 文件超过 8 MiB，或 Content-Length 超过 8 MiB + 512 KiB multipart 开销 |
| 502 | 对象上传失败或数据库写入结果待核对 |
| 503 | 新上传所需 COS 配置不完整 |

预期错误均为 `{ "error": "说明" }`。

#### GET /api/v1/meal-photos?requestId=UUID

只按当前用户和编号核对，不需要传日期、餐次或文件，不比较文件摘要。已保存且未删除返回 `200 { photo }`，地址暂不可用时对应字段为 `null`。尚未查到（含只有其他用户使用过该编号）返回 `200 { "photo": null }`。缺少或非法编号为 400，未登录为 401，照片已删除为 409，数据库暂时无法核对为 502。

`null` 不代表旧请求已取消，它可能仍在执行。查询错误、超时、非 JSON 响应不能当成 `null`。

客户端为每张照片保存 `date + mealType + requestId + file`。重试先 GET 核对，核对到照片时检查所属餐次并视为完成；返回 `null` 才用原编号、原文件 POST。POST 结果未知时先查询，核对失败保留待重试项，不自动重建。409 不得通过更换编号静默重传。关闭页面或取消请求不撤销服务端上传，重新进入时刷新照片列表。

#### PATCH /api/v1/meal-photos/:photoId/cover

无请求体。成功返回 `200 { photo }`，其中 `photo.isCover = true`。非法 UUID 返回 400，未登录或来源校验失败返回 401，照片不存在、非本人或历史身材照返回 404，本人已软删除的餐照返回 409。

主餐按日期和餐次互斥，加餐按下文饭搭子的三个时段分别设置。切换封面不改变餐次 `version`、最新一餐或打卡时间。设置封面和删除照片都只在照片属于今天时通知搭子刷新小组件。

#### DELETE /api/v1/meal-photos/:photoId

无请求体。成功为 `200 { "ok": true }`；非法 UUID 为 400，未登录或 Origin 失败为 401；不存在、非本人或已删除（含重复删除）均为 404。

事务内设置删除标记，提交后尽力清理 COS 主图和缩略图，清理失败由孤儿清理脚本兜底。删除释放有效照片配额，保留原编号和排序位置；旧编号 GET / POST 返回 409。删除食物不会删除照片。一键清空则硬删除所有照片及标记，边界见下文数据管理。

历史身材照按上传编号核对返回 `{ "photo": null }`，以照片 ID 删除返回 404。清空记录保留历史身材照及其对象。

### GET /api/v1/summary?date=YYYY-MM-DD

某天汇总：按餐次分组的记录 + 全天合计 + 当天生效目标。首页与日记共用。

```json
{
  "date": "2026-10-18",
  "byMeal": [
    { "mealType": "breakfast", "label": "早餐", "version": "…", "entries": [ /* MealEntry */ ], "photos": [ /* MealPhotoDto */ ] },
    { "mealType": "lunch", "label": "午餐", "version": "…", "entries": [], "photos": [] },
    { "mealType": "dinner", "label": "晚餐", "version": "…", "entries": [], "photos": [] },
    { "mealType": "snack", "label": "加餐", "version": "…", "entries": [], "photos": [] }
  ],
  "totals": { "calories": 236, "protein": 49.2, "carbs": 1.2, "fat": 3.8 },
  "goals": { "calories": 2200, "protein": 140, "carbs": 230, "fat": 70 },
  "goalSource": "base"
}
```

目标固定取每日目标，`goalSource` 恒为 `"base"`。`date` 必填且格式合法，否则 400。

> 范围调整：饮食计划已取消，`GET/PUT/DELETE /api/v1/plan` 已移除。库里即使留有历史计划数据，也不再参与目标解析。

### GET /api/v1/trends?days=30

最近 N 天每天的营养合计与每日热量目标（`goalCalories` 各天相同）。`days` 为 7–180 的整数，非法时回落 30。`hasMealEntries` 表示当天是否有饮食条目，零热量食物也计为已记录。无记录的日期补 0（仅表示当天没有已记录的摄入，不代表完整记录）。

```json
{
  "days": 30,
  "trends": [
    { "date": "2026-09-19", "calories": 0, "protein": 0, "carbs": 0, "fat": 0, "hasMealEntries": false, "goalCalories": 2200 },
    { "date": "2026-09-20", "calories": 1980.5, "protein": 132.4, "carbs": 210.1, "fat": 58.3, "hasMealEntries": true, "goalCalories": 2200 }
  ]
}
```

### 每日能量与区间统计 /api/v1/energy

仅限当前账号。读请求不缓存，写请求沿用 Bearer 或同源会话。默认不授权。授权编号仅用于防止旧设备或旧任务写入，不能代替登录。请求和返回值不得写入调试日志、饭搭子快照或 AI 请求。

- `GET` 不带参数时返回 `{syncId, revision}`。初始值为 `{ "syncId": null, "revision": 0 }`。在向用户展示开启确认前读取版本。自动上传前比对本机授权编号，禁止使用查询结果在新设备上自动开启。
- `POST` 开启需提交 `{"enabled":true,"version":1,"expectedRevision":0}`，其中 version 是同意条款版本，expectedRevision 是确认前取得的账号授权版本。成功后返回新 syncId 和递增的 revision，并使旧设备授权失效。版本不符返回 409，须重新确认，禁止自动换版本重试。
- `POST` 暂停时提交 `{"enabled":false,"version":1}`，返回空 syncId 和新 revision。暂停保留已有健康汇总。暂停、删除汇总、清空所有记录、申请注销均会递增版本，即使从未开启也能阻止在途的旧授权请求。
- `PUT` 提交按上海日期查询的完整区间，from 至 asOf 最多 90 天，asOf 必须为当前上海业务日。跨日后重新读取。days 包含该范围内有读数的日期，不得重复。能量按整数 kcal、步数按整数步，缺失字段使用 null，真实零值有效。每行至少有一项实测值。请将示例日期替换为实际读取的范围。

```json
{"syncId":"53346b3a-e7bd-49ec-90ae-ec32aa9426d3","from":"2026-12-12","asOf":"2026-12-13","days":[{"date":"2026-12-12","activeKcal":380,"basalKcal":1400,"estimatedBmr":null,"steps":7200}]}
```

- 只有成功读取完整区间才可提交，查询异常时跳过上传。成功读取但没有样本时允许 days 为空。区间内未出现或能量不全的历史日期保留上次完整快照，标为待校准，直到再次收到同一批次的活动能量和静息能量或基础代谢估算。步数独立更新，缺失时保留已有步数。
- 写入成功返回 `{saved, syncedAt}`，saved 为收到的日期数。无效输入返回 400，未登录返回 401，授权过期返回 409，写入失败返回 503。
- `GET ?from=2026-12-01&to=2026-12-07` 按闭区间返回 `{from,to,days,summary}`，最多 366 天。起止相同为单日。每天返回 date、intakeKcal、activeKcal、basalKcal、basalSource（healthkit / estimated / null）、totalBurnedKcal、balanceKcal、steps、syncedAt（最近同步）、lastCompleteAt（最近完整跨日校准）、pending 和 included。摄入按已保存的饮食快照现算，删餐和补记立即生效。热量差为摄入减静息和活动消耗之和。今日静息取估算与实测较大值，往日优先实测。缺项用 null 表示。
- 过午夜后，未校准的历史记录返回 pending 为 true，静息、总消耗和热量差为 null。summary 含 validDays、estimatedDays、intakeKcal、totalBurnedKcal、balanceKcal、averageBalanceKcal。只计跨日校准、有饮食记录且消耗可计算的日期（included），不保证三餐全部记完。零个有效日时能量值均为 null。今日仅预览。
- `DELETE` 撤销授权并永久删除本人的全部云端能量汇总，返回空 syncId 和新 revision，保留饮食与其他记录。清空全部记录也会关闭同步并删除这些汇总。申请注销立即停传，冷静期内恢复后需重新同意，期满执行账号删除时清除汇总和授权版本。

## 每日目标（goals）

### GET /api/v1/goals

查询每日目标，返回 `{ goals }`。从未设置过时使用默认值且不落库：

```json
{ "goals": { "calories": 2000, "protein": 120, "carbs": 220, "fat": 60 } }
```

### PUT /api/v1/goals

整体保存每日目标，upsert 语义，返回 `{ goals }`。

```json
{ "calories": 2200, "protein": 140, "carbs": 230, "fat": 70 }
```

| 字段 | 校验 |
| --- | --- |
| `calories` | 整数，500–8000 |
| `protein` | 整数，0–600 |
| `carbs` | 整数，0–1200 |
| `fat` | 整数，0–500 |

## 身体指标（measurements）

指标类型 `kind`：`weight`（体重 kg）、`bodyFat`（体脂率 %）、`bloodPressure`（血压 mmHg）。小数值以十进制字符串传输（最多两位小数，保存统一补齐为两位，如 `"79.50"`）；血压两项成对保存并必填测量时段。

记录带 `version` 版本号：每次修改或删除递增。修改和删除请求中的 `version` 必填，必须为 ≥1 的整数；冲突及重试行为见各接口。

### GET /api/v1/measurements?range=30

读取指标面板数据。`range` 为 `7` / `30` / `90` / `all`，默认 `30`，其他值 400。

```json
{
  "range": "30",
  "entries": [ /* Measurement[]，按日期/时间/创建时间倒序 */ ],
  "latest": { "weight": { /* Measurement */ }, "bodyFat": null, "bloodPressure": null },
  "previous": { "weight": null, "bodyFat": null, "bloodPressure": null },
  "targetWeightKg": 70,
  "legacyWeightKg": 80,
  "today": "2026-10-18",
  "timeZone": "Asia/Shanghai"
}
```

- `entries` 按 `range` 筛选，日期、测量时间、创建时间和 `id` 均倒序；同日有测量时间的记录排在没有测量时间的记录之前。
- `latest` / `previous`：始终从全部未删除记录中按上述顺序独立解析，不受 `range` 限制；血压的"上一次"按同时段（晨与晨、夜与夜，未标记与未标记）比较。
- `targetWeightKg` 来自个人资料；`legacyWeightKg` 为旧资料体重，仅作参考展示，不自动生成历史测量。

`Measurement` 结构：

```json
{
  "id": "9c2d4e6f-2222-4a9b-8e7c-1a2b3c4d5e6f",
  "kind": "weight",
  "date": "2026-10-18",
  "time": "08:15",
  "timeZone": "Asia/Shanghai",
  "value": "79.50",
  "systolic": null,
  "diastolic": null,
  "period": null,
  "note": "晨起",
  "version": 1,
  "createdAt": "2026-10-18T00:20:00.000Z",
  "updatedAt": "2026-10-18T00:20:00.000Z"
}
```

血压记录的 `value` 为 `null`，`systolic`/`diastolic` 有值并带 `period`（`morning` 晨间 / `evening` 夜间）；迁移前的旧血压可能 `period` 为 `null`（未标记时段），编辑时必须补选。体重/体脂的 `systolic`/`diastolic`/`period` 恒为 `null`。

### POST /api/v1/measurements

新增一条测量。`requestId` 是本次操作的 UUID，在当前用户内唯一；幂等编号放在 JSON 请求体中，不读取 `Idempotency-Key` 请求头。网络重试复用同一编号：内容与该记录当前保存值一致时返回同一记录（`200`），首次创建返回 `201`；相同编号换内容、或该编号对应的记录仍有软删除标记时返回 409。记录编辑后，重试原先的旧内容也会冲突；一键清空会移除幂等编号，见数据管理章节。

```json
{
  "requestId": "7f3a9c1e-3333-4d8a-b6f5-9e8d7c6b5a4f",
  "measurement": { "kind": "weight", "date": "2026-10-18", "time": "08:15", "value": "79.5", "note": "晨起" }
}
```

`measurement` 校验（按 `kind` 互斥，多余字段拒绝）：

| 字段 | weight | bodyFat | bloodPressure |
| --- | --- | --- | --- |
| `value` | 十进制字符串，>0 且 ≤500，≤2 位小数 | 同左，≤100 | 不接受 |
| `systolic` / `diastolic` | 不接受 | 不接受 | 整数 1–400，且收缩压 > 舒张压 |
| `period` | 不接受 | 不接受 | 必填，`morning` / `evening` |
| `date` | 合法日历日期，不能是未来日期（三者相同） | | |
| `time` | 可选，`HH:mm` 或 `null`，省略存为 `null`（三者相同） | | |
| `note` | 可选，去除首尾空白后 ≤500 字，可为 `null`；省略或空字符串存为 `null`（三者相同） | | |

成功返回 `{ entry }`。

### GET /api/v1/measurements/:id

单条详情。`:id` 非 UUID 返回 400；不存在、已删除或非本人返回 404。返回 `{ entry }`。

### PATCH /api/v1/measurements/:id

修改一条记录，乐观并发控制。

```json
{ "version": 1, "measurement": { "kind": "weight", "date": "2026-10-18", "time": "09:00", "value": "78.9", "note": null } }
```

- `measurement` 校验同 POST。
- 成功返回 `{ entry }`，`version` 递增为提交值 +1。
- 提交旧 `version` 得到 409（记录已被他人/其他标签页修改）；丢失响应后同内容重试（`version` 差 1 且内容一致）直接返回最新结果。
- 修改时不能更换 `kind`，需新增另一条。
- 不存在返回 404。

### DELETE /api/v1/measurements/:id

软删除一条记录（从读取、趋势和最新值中隐藏，保留删除标记避免旧请求重放）。请求体 `{ "version": 1 }`：

- 成功返回 `{ "ok": true }`；相同 `version` 的重试幂等地返回 200，不产生其他变更。
- 记录不存在（含已被一键清空硬删除）返回 404。
- 已删除记录搭配不匹配的 `version` 返回 404；未删除记录 `version` 不匹配返回 409。

## 个人资料（profile）

每用户一行，字段可空（`null` 表示未填写），允许分次填写资料；PUT 仍按下表提交必填字段，`null` 不等于可以省略。

### GET /api/v1/profile

```json
{
  "profile": {
    "gender": "male",
    "heightCm": 175,
    "weightKg": 79.5,
    "targetWeightKg": 70,
    "deletionRestoredAt": null
  },
  "deletionRestoredAt": null
}
```

从未填写时返回全 `null` 字段。已有测量记录时 `weightKg` 为最新测量体重；无测量时为旧资料值。`deletionRestoredAt`（ISO-8601 UTC 字符串或 `null`，同时存在于 `profile.deletionRestoredAt` 与顶层 `deletionRestoredAt`）记录最近一次在 7 天注销冷静期内重新登录自动撤销注销的时间，供客户端弹出一次恢复提示；`PUT /api/v1/profile` 无需回传该字段。

### PUT /api/v1/profile

保存时 `gender`、`heightCm`、`targetWeightKg` 必须同时提交，未填写的字段传 `null`；不是 PATCH 语义，传 `null` 会清空相应旧值。只有 `weightKg` 可以省略，省略时保留旧资料体重。

```json
{ "gender": "male", "heightCm": 175, "weightKg": 79.5, "targetWeightKg": 70 }
```

| 字段 | 校验 |
| --- | --- |
| `gender` | 必填，`male` / `female` / `other` 或 `null` |
| `heightCm` | 必填，50–280 或 `null` |
| `weightKg` | 20–500 或 `null`；**可选**，兼容旧客户端 |
| `targetWeightKg` | 必填，20–500 或 `null` |

已有测量体重时，提交 `weightKg` 且与最新测量值不同返回 `409`（体重应通过身体指标接口修改）；省略该字段或值一致则正常保存。成功返回 `{ profile }`（读取语义同 GET）。

## 补剂记录（supplements）

管理个人补剂库与每日服用记录。补剂不参与饮食热量/三大营养素统计；每条服用记录保存写入时刻的名称、数量、单位与可选规格快照，后续修改、暂停或删除补剂库条目不影响历史记录。

服用时段（`slot`）取值：`morningEmpty`（晨起空腹）、`breakfast`（随早餐）、`lunch`（随午餐）、`dinner`（随晚餐）、`workout`（训练前后）、`bedtime`（睡前）、`anytime`（随时）。星期索引（`weekdays`）：`0`=周一 … `6`=周日，`null` 表示每天。

### GET /api/v1/supplements?date=YYYY-MM-DD

返回补剂面板数据：`{ date, today, timeZone, supplements, intakes, windowIntakes, recentDays }`。`date` 省略时默认今天，非法日历日期返回 400。`windowIntakes` 返回近 30 天（含今天）有效记录供 14/30 天规律点阵展示。

### POST /api/v1/supplements

新增补剂到个人补剂库，成功返回 `201 { supplement }`。可选的 `requestId` 为 UUID，作用域为当前账号。响应丢失时原样重发相同编号，返回 `200 { supplement }` 和该补剂的当前配置。同一编号改传其他内容或重放已删除的补剂返回 409。省略编号时每次请求都会新建。

```json
{
  "name": "甘氨酸镁",
  "defaultQuantity": 1,
  "unit": "粒",
  "spec": "200mg",
  "mode": "scheduled",
  "schedule": [
    { "slot": "breakfast", "quantity": 1 },
    { "slot": "bedtime", "quantity": 2 }
  ],
  "weekdays": null,
  "note": "晚间助眠"
}
```

- `mode`：`scheduled`（常规计划，须至少 1 个不重复时段）或 `asNeeded`（按需常备，`schedule` 为空数组、`weekdays` 为 `null`）。
- `defaultQuantity` / `schedule[].quantity`：`(0, 100]` 最多两位小数；`unit` 1–16 字；`spec` 可选（≤80 字自由文本，不拆成分计算）。

### PATCH /api/v1/supplements/:id

部分更新补剂配置或切换 `status`（`active` / `paused`）。`:id` 非 UUID 返回 400；不存在或非本人返回 404；返回 `{ supplement }`。

### DELETE /api/v1/supplements/:id

从个人补剂库删除该补剂，返回 `{ "ok": true }`。历史服用记录的 `supplementId` 置为 `null`，快照保留。

### POST /api/v1/supplements/intakes

新增一条补剂服用记录，携带 `requestId`（当前用户内唯一 UUID）实现幂等：首次 201，同内容重放 200，编号冲突或已删除返回 409；`date` 拒绝未来日期。

- **按补剂库记录**：`{ "requestId": "...", "intake": { "supplementId": "...", "date": "2026-11-24", "slot": "breakfast", "quantity": 2, "takenTime": "08:20", "note": null } }`（`quantity` 省略时按对应时段或默认份数；引用不存在或他人补剂返回 404）。
- **临时记录**：`{ "requestId": "...", "intake": { "supplementId": null, "date": "2026-11-24", "slot": "anytime", "name": "维C泡腾片", "quantity": 1, "unit": "片", "spec": "1000mg", "takenTime": "15:10", "note": null } }`。

成功返回 `{ entry }`。

### POST /api/v1/supplements/intakes/batch

批量新增 1–30 条补剂服用记录，请求体 `{ "items": [ { "requestId": "...", "intake": { ... } } ] }`。每批在一个事务内执行，每条独立幂等。成功返回 `201`，全重放返回 `200`，响应均为 `{ entries }`。网页的“本时段全服”会依次发送最多 30 项的小批次，遇到不确定结果时保留剩余请求及其原编号。

### PATCH /api/v1/supplements/intakes/:id

乐观并发修改单条服用记录。请求体 `{ "version": 1, "intake": { "date": "2026-11-24", "slot": "breakfast", "quantity": 1, "takenTime": "08:30", "note": "减半" } }`。成功返回 `{ entry }`（`version + 1`）；版本冲突返回 409，丢失响应同内容重试直接返回最新结果。

### DELETE /api/v1/supplements/intakes/:id

软删除单条服用记录，请求体 `{ "version": 1 }`。成功返回 `{ "ok": true }`；同 `version` 重试幂等返回 200，版本冲突返回 409。

## 力量训练（workouts）

个人运动训练项目清单（支持力量逐组 `sets` 与按时长 `duration` 双模式，如瑜伽、拉伸、普拉提、有氧）与按日期打卡记录。提供单次总容量、最大重量、训练时长、可选手动消耗热量（`caloriesKcal`，独立统计不叠加 `/api/v1/energy` Apple Health 能量同步）、较上次对比、历史新高、自然周复盘与单项目走势。写操作统一支持 `requestId` 幂等或 `version` 乐观锁；`date` 与 `weekStart` 拒绝未来日期。

### GET /api/v1/workouts

读取指定日期与自然周的运动训练面板。查询参数：`date`（默认今天）、`weekStart`（可选，自然周任意日期自动对齐到周一）。返回 `{ date, today, timeZone, exercises, dayLogs, previousByExercise, recentDays, weekReview }`，其中 `recentDays` 与 `weekReview.{current,previous}` 同步聚合 `totalDurationMinutes`、`totalCaloriesKcal`（无手填热量时为 `null`）及力量组数/容量。

### GET /api/v1/workouts/exercises

列出本人全部训练项目清单（`active` 在前，按 `sortOrder`、`createdAt` 排序），每项含 `mode`（`sets` / `duration`），返回 `{ exercises }`。

### POST /api/v1/workouts/exercises

新建个人训练项目，请求体 `{ "requestId"?: "uuid", "name": "流瑜伽", "note"?: "身心柔韧", "mode"?: "sets" | "duration" }`（省略 `mode` 默认 `"sets"` 兼容旧版客户端）。携带 `requestId` 时首次返回 `201`，同载荷重放返回 `200`，编号冲突或项目已删除返回 `409`；响应 `{ exercise }`。

### POST /api/v1/workouts/exercises/reorder

批量更新项目顺序，请求体 `{ "exerciseIds": ["uuid-1", "uuid-2"] }`。若包含不存在或他人项目返回 `404`，成功返回 `{ "ok": true }`。

### GET /api/v1/workouts/exercises/:id

查看单项目详情与历次走势，返回 `{ exercise, summary: { totalSessions, totalSets, totalDurationMinutes, totalCaloriesKcal, bestVolume, bestMaxWeight, bestDuration, latestComparison }, history }`（`history` 按日期倒序）。

### PATCH /api/v1/workouts/exercises/:id

修改项目名称、备注、记录模式（`mode`，仅尚无历史打卡记录时允许切换，已有记录返回 `409`）、归档状态（`active` / `archived`）或 `sortOrder`。改名保持历史曲线连续；返回 `{ exercise }`。

### DELETE /api/v1/workouts/exercises/:id

删除个人项目，返回 `{ "ok": true }`。历史打卡记录的 `exerciseId` 置为 `null`，保留项目名、模式、逐组/时长/消耗热量快照和历史对比。仍可按打卡记录 ID 编辑或撤销。后来创建的同名项目单独计算历史新高。

### POST /api/v1/workouts/logs

新增一条按项目打卡记录，同一项目同一业务日期最多一条有效打卡。支持已有 `exerciseId` 或一步直记 `quickExercise: { name, mode, note? }`（服务端行锁内自动按同名同模式复用、恢复已归档项目或新建项目）。

力量逐组示例（`mode` 可省略，默认 `"sets"`）：

```json
{
  "requestId": "6f7b9a18-4f2d-4c88-b4cb-0d634e2bc540",
  "log": {
    "exerciseId": "0b6b2c6e-6d61-4b0f-9e6f-0b9e6f0b9e6f",
    "date": "2026-12-01",
    "mode": "sets",
    "sets": [
      { "weightKg": 62.5, "reps": 8 },
      { "weightKg": 62.5, "reps": 8 },
      { "weightKg": 60, "reps": 8 }
    ],
    "caloriesKcal": 150,
    "note": null
  }
}
```

按时长一步直记示例（瑜伽/拉伸/有氧等，无组数与组间歇）：

```json
{
  "requestId": "8b7c5a18-4f2d-4c88-b4cb-0d634e2bc999",
  "log": {
    "quickExercise": { "name": "流瑜伽", "mode": "duration", "note": "身心柔韧" },
    "date": "2026-12-01",
    "durationMinutes": 45,
    "intensity": "easy",
    "caloriesKcal": 160,
    "note": "开肩开髋"
  }
}
```

- 力量模式：每组重量 `[0, 1000]` kg（`0` 表示自重），最多两位小数；次数 `[1, 200]` 整数；每次 `1–30` 组。
- 时长模式：`durationMinutes` 为 `[1, 600]` 整数，`intensity` 可选 `easy` / `moderate` / `hard` / `null`，`sets` 恒为空数组 `[]`。
- 可选手动消耗热量：`caloriesKcal` 为 `[1, 5000]` 整数或 `null`（不填不写 `0`，且不叠加进 `/api/v1/energy`）。
- 首次返回 `201`（响应含 `{ entry, exercise? }`）；同 `requestId` 原内容重放返回 `200`；载荷冲突、已撤销、跨模式或同日重复打卡返回 `409`。

### PATCH /api/v1/workouts/logs/:id

乐观并发修改单条打卡记录，请求体 `{ "version": 1, "log": { ... } }`（力量模式传 `sets`，时长模式传 `mode: "duration", durationMinutes, intensity?`，均支持可选 `caloriesKcal` 与 `note`；旧版客户端省略 `caloriesKcal` 键时保留服务端原值，显式传 `null` 清空）。跨模式或版本冲突返回 `409`，丢包同内容重试直接返回最新结果。

### DELETE /api/v1/workouts/logs/:id

软删除单条打卡记录，请求体 `{ "version": 1 }`。保留删除标记阻止旧 `requestId` 重放，并释放该项目当天可重新打卡；同 `version` 重试幂等返回 `200`，版本冲突返回 `409`。

## 云端托管 AI 与配料表识别（ai）

所有 AI 能力均由后端 `/api/v1/ai/*` 托管网关统一提供，客户端与网页端均不再保存或传输任何第三方模型 API Key（无 BYOK）。

**隐私、安全与配额通用规则**：

1. **首次知情同意门控（Apple Guideline 5.1.2(i)）**：调用 `/api/v1/ai/food-label`、`/api/v1/ai/estimate`、`/api/v1/ai/estimate/stream` 或 `/api/v1/ai/prefill-food` 前，当前账号必须已记录 `bodytrace_ai_consent` 授权；未授权时统一返回 `403`：
   ```json
   { "code": "AI_CONSENT_REQUIRED", "error": "请先阅读并同意云端 AI 数据处理说明" }
   ```
2. **图片内存即焚与 EXIF 物理剥离**：上传至 AI 网关的配料表或餐次参考图片经 `sharp` 安全解码（`limitInputPixels: 40_000_000`，缩放长边至 `1600px` 以内，重编码 JPEG 彻底剥离 EXIF/GPS 元数据）后，**仅在当前请求内存中流式转发至中国大陆境内合规商业视觉大模型（显式携带 `enable_thinking: false` 禁用推理思考链），请求结束即刻释放，0 调用腾讯云 COS、0 写临时文件、0 打印 Base64 日志**。
3. **匿名转发与 HealthKit 5.1.3 物理隔离**：发往上游商业模型（阿里云百炼视觉模型与 DeepSeek 官方文本模型）的载荷不含 `userId`、手机号或电子邮箱，商业 API 零训练留存；AI 服务模块在代码层严禁读取或拼接 `energy`、`measurements`、`profile` 等任何健康与身体测量数据。
4. **分层每日配额与突发防刷（`Asia/Shanghai` 自然日 `00:00` 重置）**：基于 MySQL `FOR UPDATE` 行锁与 `UTC_TIMESTAMP(3)` 先占额度（上游 `502/503/504` 故障或调用上游前授权失效时可回退）：
   - **Free 免费档**：默认每日 **10 次识图**（`AI_FREE_DAILY_VISION_LIMIT`）、**20 次文本**（`AI_FREE_DAILY_TEXT_LIMIT`）；
   - **Pro 会员档**：默认每日 **80 次识图**（`AI_PRO_DAILY_VISION_LIMIT`，自动升档高精视觉模型 `AI_PRO_VISION_MODEL`）、**150 次文本**（`AI_PRO_DAILY_TEXT_LIMIT`）；
   - **短时突发桶**：每用户每分钟最多 **6 次**（`AI_PER_MINUTE_LIMIT`），超频返回 `429 {"code":"AI_RATE_LIMITED","error":"AI 请求过于频繁，请稍后再试"}`（带 `Retry-After`）；
   - **日配额耗尽**：返回 `429` 及当前桶配额快照：
     ```json
     {
       "code": "AI_QUOTA_EXCEEDED",
       "error": "今日免费识图次数已用完（10/10），明日 00:00 自动恢复，您仍可手动填写",
       "quota": { "tier": "free", "dailyLimit": 10, "usedToday": 10, "remaining": 0 }
     }
     ```
5. **动态热配置与全局紧急熔断**：视觉/文本模型 Base URL、API Key（数据库 AES-256-GCM 密文存储）、Free/Pro 模型名称、思考/联网开关及每日配额均按「`数据库动态配置 > .env 环境变量 > 内置默认值`」三级优先级实时生效（15 秒内存短缓存，管理端修改立即刷新）；当后台将 `aiEnabled` 置为 `false` 时，`/api/v1/ai/{food-label,estimate,estimate/stream,prefill-food}` 在扣减用户配额前统一返回 `503`：
   ```json
   { "code": "AI_UNCONFIGURED", "error": "云端 AI 服务正在维护中，请稍后再试或使用手动录入" }
   ```

### GET /api/v1/ai/consent

返回当前登录账号的授权状态。`200` 响应含 `aiConsentGranted`、`version` 和 `grantedAt`。已同意时分别为 `true`、告知版本（1–100 的整数）和 UTC 时间戳，未授权或已撤回时为 `false`、`0` 和 `null`。授权查询与写入成功响应均带 `Cache-Control: private, no-store`。

`/api/v1/ai/*` 可携带 **可选** 请求头 `X-BodyTrace-Expected-User`。值为 `encodeURIComponent(userId)`（最多 255 个 Unicode 码点，编码后最多 3060 字符），仅用于发现旧页面与当前登录账号不一致。身份、数据归属和权限始终来自服务端会话。省略此头兼容旧客户端，显式发送但不匹配返回 `401`。不得将核对值当作凭证。

沙盒原生客户端对 `estimate`、`estimate/stream`、`food-label`、`prefill-food` 同样发送[商店环境凭据](#商店环境与沙盒请求)。同意查询与撤回按业务账号生效，无需商店头。网关复用现有 Pro 限额和模型配置，按环境分开统计和退回每日次数，账号级分钟防刷仍由两种环境共享。环境凭据无效时不扣额度也不调用模型。

### POST /api/v1/ai/consent

必须显式提交布尔值 `accepted`。`true` 表示同意，`false` 表示撤回。`version` 可省略，默认 `1`。若提交，必须是 1–100 的整数。无请求体、损坏的 JSON、缺少 `accepted`、字符串布尔值、`null`、无效版本均返回 `400`，不会变更授权。

同意请求与对应的 `200` 回执

```json
{ "accepted": true, "version": 1 }
```

```json
{ "ok": true, "accepted": true, "aiConsentGranted": true, "version": 1, "grantedAt": "2026-12-14T08:00:00.000Z" }
```

撤回请求与对应的 `200` 回执

```json
{ "accepted": false }
```

```json
{ "ok": true, "accepted": false, "aiConsentGranted": false, "version": 0, "grantedAt": null }
```

服务端在事务内重新检查账号与原会话。已退出、过期、注销冷静期或无效账号返回 `401`。撤回删除授权记录，重复撤回也会阻止更早读取旧状态的同意请求提交。发生冲突时，旧同意请求返回 `409`，客户端需重新查询并由用户再次确认。`version` 是告知版本，客户端无需传内部修订号。

AI 处理前及后续关键步骤复核会话、授权和修订号。会话失效可返回 `401 AI_SESSION_EXPIRED`，缺少同意或处理中授权已变化返回 `403 AI_CONSENT_REQUIRED`。SSE 已开始后用 `error` 事件结束。撤回会阻止后续核验未通过的调用和输出，无法撤销此前已经发出的请求。

### POST /api/v1/ai/food-label

拍摄或上传包装食品「营养成分表 + 配料表」图片（支持背面营养表 + 正面商品名 1–2 张照片或网购详情页截图），自动识别并由服务端 TypeScript 纯函数确定性折算为**每 100g 营养草稿**（扣减 `vision` 识图配额 1 次）。

请求类型为 `multipart/form-data`：

| 字段 | 必填 | 校验与说明 |
| --- | --- | --- |
| `images`（或 `files`） | 是 | `1–2` 张非空图像文件（JPEG / PNG / WebP / AVIF），单张 `≤ 4 MiB`，像素 `≤ 40,000,000` |
| `hint` | 否 | 用户补充提示文本，去空格后 `≤ 100` 字 |

服务端国标归一化规则：
- 标签能量单位为 `kJ` 时按 `kcal = round1(kJ / 4.184)` 换算；若模型误标 `kcal` 但满足 Atwater 交叉防呆（`E_raw > 1.8 * (4P+4C+9F)` 且 `E_raw / 4.184` 与宏量理论热量偏差在 `±25%` 内），自动按千焦纠偏并在 `warnings` 提示核对。
- `per_serving`（每份 `basisGrams` 克）自动按 `100 / basisGrams` 折算为每 100g 数值，同时填入 `servingGrams` 与可选自然量词 `servingUnit`（如 `"袋"`、`"片"`）；`per_100ml` 液态饮品按 `100mL ≈ 100g` 对齐。
- 校验 `protein + carbs + fat <= 103g` 质量守恒，超界写入 `warnings` 并安全夹紧至合法区间。
- 若图片仅有配料表而无营养成分表，按 GB 7718 配料递减顺序估算每 100g 营养，标记 `source = "ingredients_estimate"`。
- 按清洗后的 `name + brand` 在当前用户 `bodytrace_food` 中精确查重，命中时返回 `existingFoodId` 供客户端一键切换更新已有食物。

成功返回 `200`：

```json
{
  "draft": {
    "name": "高蛋白鸡胸肉荞麦面包",
    "brand": "盒马",
    "calories": 236.6,
    "protein": 14.8,
    "carbs": 35.2,
    "fat": 4.1,
    "servingGrams": 65,
    "servingUnit": "袋",
    "sodiumMg": 285,
    "dietaryFiber": 4.2,
    "sugar": 1.5,
    "ingredients": "全麦粉、鸡胸肉、饮用水、荞麦粉、鸡蛋、赤藓糖醇",
    "barcode": null,
    "source": "nutrition_table",
    "basisNote": "营养成分表提取 · 已由每份 65g（643 kJ）折算为每 100g 基准",
    "warnings": [],
    "existingFoodId": null
  },
  "quota": {
    "tier": "free",
    "dailyLimit": 10,
    "usedToday": 1,
    "remaining": 9
  }
}
```

### POST /api/v1/ai/estimate

多轮对话或餐照辅助饮食营养估算：服务端内聚直查当前用户的 `bodytrace_food` 与公共 `bodytrace_food_reference` 上下文。纯文本请求扣减 `text` 配额 1 次；携带餐照时路由至视觉多模态模型并扣减 `vision` 配额 1 次。

支持 `application/json`（纯文本/追问）或 `multipart/form-data`（文本 + 最多 `3` 张压缩餐照 `images`，单张 `≤ 4 MiB`）：

```json
{
  "message": "午饭吃了2个水煮蛋和半碗米饭",
  "previousDrafts": [],
  "history": []
}
```

成功返回 `200`：

```json
{
  "reply": "已按2颗水煮蛋（约100g）和半碗熟米饭（约120g）为你拆分营养草稿。",
  "items": [
    {
      "name": "鸡蛋（红皮）",
      "source": "reference",
      "matchedFoodId": null,
      "matchedReferenceCode": "08-1-101",
      "assumption": "2颗水煮蛋约 100g",
      "grams": 100,
      "servingGrams": 50,
      "per100g": { "calories": 156, "protein": 12.8, "carbs": 2.4, "fat": 11.1 },
      "suggestSaveToLibrary": false
    }
  ],
  "quickReplies": ["只吃了1个蛋", "米饭是一整碗"],
  "webSources": [],
  "quota": {
    "tier": "free",
    "dailyLimit": 20,
    "usedToday": 3,
    "remaining": 17
  }
}
```

### POST /api/v1/ai/estimate/stream

基于真实 Server-Sent Events（SSE）的渐进式饮食营养估算流式接口，保持原非流式 `POST /api/v1/ai/estimate` 完全兼容不变。

- **输入格式**：与 `POST /api/v1/ai/estimate` 100% 一致，同时支持 `application/json`（纯文本/多轮追问）与 `multipart/form-data`（文本 + 最多 `3` 张压缩参考餐照 `images`，单张 `≤ 4 MiB`）。
- **前置同步错误契约**：身份鉴权、参数校验、`sharp` 内存 EXIF/GPS 剥离、知情同意门控与每日配额预占均在开启 SSE 流**之前**同步完成；因此 `400`、`401`、`403 AI_CONSENT_REQUIRED`、`413 AI_IMAGE_TOO_LARGE`、`429 AI_QUOTA_EXCEEDED` / `AI_RATE_LIMITED` 及 `503 AI_UNCONFIGURED` 均直接返回标准 `application/json` 错误响应。
- **流式响应头**：
  - `Content-Type: text/event-stream; charset=utf-8`
  - `Cache-Control: private, no-store, no-cache, no-transform`
  - `Connection: keep-alive`
  - `X-Accel-Buffering: no`
- **SSE 报文帧格式**（每帧严格遵循 `event: <name>\ndata: <single-line-json>\n\n`）：
  1. `event: stage` — 阶段指示胶囊（单调递进）：
     ```json
     { "stage": "recognizing" }
     ```
     枚举值依次为 `"recognizing"` → `"calculating_calories"` → `"analyzing_macros"` → `"thinking_tips"`。
  2. `event: partial_head` — 一旦解析出已发现菜品的 `name` 与 `grams` 即刻推送：
     ```json
     { "items": [{ "name": "番茄炒蛋", "grams": 200 }] }
     ```
  3. `event: partial_calories` — 一旦解析出已发现菜品的 `per100g.calories` 即刻按食用克数折算推送：
     ```json
     { "totalCalories": 280, "items": [{ "name": "番茄炒蛋", "grams": 200, "calories": 280 }] }
     ```
  4. `event: items_ready` — `items` 数组一闭合（早于 `reply` 与 `quickReplies` 生成完毕）即刻完成个人食物库 / 公共参考库归属核验并推送归一化 `HostedEstimateDraftItem[]`：
     ```json
     { "items": [{ "name": "番茄炒蛋", "source": "ai", "matchedFoodId": null, "matchedReferenceCode": null, "assumption": "家常做法含烹调用油约200g", "grams": 200, "servingGrams": 200, "per100g": { "calories": 140, "protein": 8, "carbs": 15, "fat": 5 }, "suggestSaveToLibrary": false }] }
     ```
  5. `event: done` — 完整 `HostedEstimateResponse` 最终载荷（包含 `reply`、`items`、`quickReplies`、`webSources`、`sources`、`searchWarning`、`webSearchUsed`、`visionUsed`、`quota`）。
  6. `event: error` — 流建立后若上游大模型返回可退费 `5xx/429` 或网络中断，服务端先调用 `refundAiQuotaBestEffort` 自动退回本次配额，再推送流内错误事件并闭合连接；若模型输出无法解析为合法营养结构，则推送 `AI_PARSE_ERROR`：
     ```json
     { "code": "AI_UPSTREAM_ERROR", "error": "AI 模型网关繁忙（HTTP 502），请稍后重试（本次未扣减额度）" }
     ```

### POST /api/v1/ai/prefill-food

新建/编辑自定义食物时按「食物名称 + 可选品牌」联网检索并预填每 100g 参考营养值与常见单份克数（扣减 `text` 配额 1 次）。

请求体：

```json
{ "name": "原味瑞士卷", "brand": "山姆" }
```

成功返回 `200`：

```json
{
  "draft": {
    "name": "原味瑞士卷",
    "brand": "山姆",
    "calories": 342,
    "protein": 7.8,
    "carbs": 39.5,
    "fat": 16.8,
    "servingGrams": 85,
    "assumption": "按山姆原味伯爵瑞士卷常见单块约 85g 估算，保存前请对照包装核对"
  },
  "webSources": [],
  "quota": {
    "tier": "free",
    "dailyLimit": 20,
    "usedToday": 4,
    "remaining": 16
  }
}
```

## 会员权益与订阅核验（entitlement / webhooks）

采用「支付渠道」与「权益快照」解耦设计：账号权益存于 `bodytrace_user_entitlement`，Apple 交易按原始订单分别维护，交易流水与通知幂等记录于 `bodytrace_subscription_event`。

- `plan`：`free` / `pro_monthly` / `pro_yearly` / `pro_lifetime`
- `status`：`none` / `trialing` / `active` / `grace_period` / `expired` / `revoked`
- `source`：`app_store` / `wechat` / `alipay` / `promo_code` / `admin_grant` / `null`
- `isPro` 判定：`status` 属于 `["trialing", "active", "grace_period"]`，方案为终身或尚未过期的月度、年度方案。周期方案到期即使尚未收到通知也按 `expired` 返回，保留原方案标识。

### 商店环境与沙盒请求

- 主账本默认 `Production`。旧客户端和网页均省略商店环境请求头。正式库完成 [0028](../drizzle/mysql/0028_apple_sandbox.sql) 迁移后，同一服务可同时处理生产和沙盒订单。`bodytrace_sandbox_apple_subscription`、`bodytrace_sandbox_subscription_event` 和 `bodytrace_sandbox_user_entitlement` 分别保存沙盒交易链、幂等事件和用户权益。主账本中的正式收入、管理操作、兑换码、历史退款记录不受影响。
- 仅当 StoreKit 已在本机核实 AppTransaction 为 Sandbox，才在同一可信服务的 `GET /api/v1/entitlement`、`POST /api/v1/entitlement/apple-verify`、`GET /api/v1/export` 和四个 AI 请求中携带 `X-BodyTrace-App-Transaction`。值为原始的 Apple [AppTransaction JWS](https://developer.apple.com/documentation/appstoreserverapi/jwsapptransactiondecodedpayload)，用于选择当前请求的环境。客户端仅发送 `Authorization: Bearer <token>` 作为登录凭据，不携带 Cookie。重定向不得将凭据转发到其他来源。客户端、代理和服务端均不得记录凭据明文。
- 服务端验证应用签名链、`receiptCreationDate`、`bundleId` 和 `receiptType=Sandbox`。该凭据仅选择沙盒，不能代表某个用户或代替订阅交易。业务会话、交易归属、实际商店环境、续订及签名均独立核对。错误或伪造的应用凭据返回 `400`，不会回退到主账本。自研兑换接口拒绝带该头的请求。旧版独立沙盒服务可继续使用匹配独立库的 `APPLE_STORE_ENVIRONMENT=Sandbox`。
- 权益响应顶层返回 `storeEnvironment`，取值为 `Production` 或 `Sandbox`。客户端按来源、账号与环境隔离缓存，服务端返回环境与当前环境不符时禁止应用该快照。服务端以 `Cache-Control: private, no-store` 禁止缓存。商店主账本标记与服务配置不一致返回 `503`。
- 生产与沙盒的 App Store Server Notifications V2 可配置同一回调地址，服务端读取外层签名中的环境，再核对内层交易和续订。通知不使用应用凭据请求头。

### GET /api/v1/entitlement

读取当前登录账号的会员权益、今日 AI 配额、功能开关和云端 AI 授权状态。配额按当前配置计算，导出和装帧分别读取 `allowDataExport` 和 `allowProThemes`。下列三个权益接口均需有效登录，缺失会话返回 `401`。

查询、兑换和 Apple 验签回执都用 `entitlement.autoRenewKnown` 表示续订状态能否确认。仅当当前权益是有效的 Apple 月费或年费订阅，且同一账号、商店环境、原始订单及账期有相符的已验签续订信息时返回 `true`。此时 `autoRenew=true` 表示自动续订，`false` 表示已关闭。缺少签名、新账期尚未收到凭证、历史数据不足、非 Apple 订阅、买断或权益失效均返回 `autoRenewKnown=false`。旧服务缺此字段时也按未知处理。对于状态未知的 Apple 周期订阅，应提示用户前往 Apple 订阅中确认。续订字段均不能用于判断当前会员权益。

```json
{
  "storeEnvironment": "Production",
  "restoredOriginalTransactionIds": [],
  "entitlement": {
    "isPro": false,
    "plan": "free",
    "status": "none",
    "expiresAt": null,
    "autoRenew": false,
    "autoRenewKnown": false,
    "source": null
  },
  "quotas": {
    "vision": { "dailyLimit": 10, "usedToday": 2, "remaining": 8 },
    "text": { "dailyLimit": 20, "usedToday": 4, "remaining": 16 }
  },
  "limits": {
    "maxFreeTrendDays": 30,
    "allowDataExport": false,
    "allowProThemes": false
  },
  "aiConsentGranted": true
}
```

### POST /api/v1/entitlement/redeem

请求体必填 `code`，去除首尾空白后长度为 4–64，服务端统一转大写。iOS 不提供自研兑换码入口。

- 同一账号不能重复核销同一码。已有未到期周期权益时从现有到期时间顺延，终身码升级为 `pro_lifetime`（`expiresAt: null`）。
- 成功返回 `200`，结构与 `GET /api/v1/entitlement` 相同。参数错误、过期或额度耗尽返回 `400`；账号或兑换码不存在返回 `404`；已核销或已享有终身权益返回 `409`。

### POST /api/v1/entitlement/apple-verify

iOS 客户端购买或恢复时提交 StoreKit 2 原始签名凭证。请求体为 JSON，凭证以原始 JWS 字符串提交。此接口请求体上限为 400 KiB，通知接口为 272 KiB，超过返回 `413`。

| 字段 | 必填 | 校验 |
| --- | --- | --- |
| `signedTransactionInfo` | 是 | Apple 签名交易，去除首尾空白后 10–131072 字符 |
| `signedRenewalInfo` | 否 | 签名续订信息，长度同上，仅适用于周期方案 |
| `productId` | 否 | 1–128 字符，须与已签名交易一致，仅用于核对 |
| `restoreAfterDeletion` | 否 | 仅主动恢复已注销账号的有效购买时提交 `true` |
| `signedAppTransaction` | 条件必填 | 仅与上述标记一起提交。用户主动恢复时用 `AppTransaction.refresh()` 取得的 Apple 原始 JWS，10–131072 字符 |

- 服务端校验 ES256 签名、`x5c` 证书链、证书用途、受信任根及签发时刻的证书有效期。交易内 `bundleId` 必须匹配 `APPLE_BUNDLE_ID`（默认 `com.aigcwe.bodytrace`），交易及续订环境须与本次请求核实的商店环境一致，数据库主账本标记须与服务配置一致。
- 服务端按 `APPLE_PRODUCT_*` 映射商品。默认月、年、终身依次为 `com.aigcwe.bodytrace.pro.monthly`、`com.aigcwe.bodytrace.pro.yearly`、`com.aigcwe.bodytrace.pro.lifetime`。周期交易类型为 `Auto-Renewable Subscription`，要求到期时间晚于购买时间。终身交易为 `Non-Consumable`，无到期时间。试用按已签名的 `FREE_TRIAL` 判断。
- 已签名交易必须含 `appAccountToken`。购买时按 RFC 4122 UUID v5 的 URL 命名空间，使用 `bodytrace:user:` 与去除首尾空白的当前 `userId` 拼接作为名称生成。服务端核对当前账号及 `originalTransactionId` 归属。缺失或格式错误返回 `400 INVALID_TX_PAYLOAD`，跨账号返回 `409 SUBSCRIPTION_BOUND_TO_OTHER_ACCOUNT`。
- 提交续订 JWS 时，额外校验签名、原始交易号、商店环境、商品、签署时间及其中可能携带的账号令牌。`autoRenewStatus` 仅接受 `0` 或 `1`。重复提交旧交易不能覆盖较新的续订状态。同一账期补单未附续订凭证时，保留该账期已核验的续订状态。
- 客户端验签事务内复核账号与原会话。已退出、会话过期或已申请注销时返回 `401 SESSION_EXPIRED`。入口未通过登录校验时也会返回 `401`，可能仅有 `error`。
- 请求体、签名、商品、应用标识或商店环境不符返回 `400`。商店配置、账本或服务暂时不可用返回 `503`。遇到 `503 APPLE_RENEWAL_PENDING` 或 `503 APPLE_REPLACEMENT_PENDING` 表示旧账期或改购退款仍待核对，保留待完成的交易并稍后重试。业务错误可附带 `code`，参数错误或服务故障可能仅有 `error`。

#### 删除原账号后恢复购买

1. 只在用户主动恢复、当前 StoreKit 本人有效交易仍带旧账号令牌时，提交上述两项附加字段。沙盒照常另带环境请求头。独立核验两份签名、包名、环境和一致的 [appTransactionId](https://developer.apple.com/documentation/storekit/apptransaction/apptransactionid)，要求 `inAppOwnershipType=PURCHASED`。新应用凭证的 `receiptCreationDate` 必须晚于最近一次删除，且在服务端当前时间前 15 分钟内。禁止记录或转发原始 JWS。
2. 必须已完成原账号的数据库删除，所属账本能查到解绑的旧订单，原始交易号和交易令牌均须一致。有效账号、冷静期、历史封存未回填、未认领通知、已由其他账号恢复的订单均不得转移。兼容仅有原始单号和权益快照的旧账本，核对原账期或后续新购的有效凭证。交易必须仍有效，退款、撤销、被升级替代或已过期的订单不可恢复。原有人工授权和兑换码不转移。
3. 服务端按当前持有人处理后续补单、续订和退款。已恢复的订单后续核验可只提交原交易凭证，无需再次提供应用凭证。查询和核验成功响应中的 `restoredOriginalTransactionIds` 仅含本人在当前账本已恢复的原始交易号。即使退款也保留，以识别旧令牌的回收交易。不得以该列表判断权益或跨账号、跨账本缓存。
4. 凭证缺失、过旧或缺少可比对的应用交易标识返回 `422 APPLE_RESTORE_PROOF_REQUIRED`，提示重新连接原 App Store 账号并刷新有效购买。仍无法提供时联系支持核对，不接受截图、订单号或自报账号直接改绑。已失效交易返回 `422 APPLE_RESTORE_NOT_ACTIVE`。签名验证失败、商店环境不匹配返回 `400`，归属冲突返回 `409`。恢复不会关联或恢复历史业务数据，也不会替用户取消订阅。

同一交易可重放。`200` 响应带 `Cache-Control: private, no-store`。响应体除 `GET /api/v1/entitlement` 的快照字段外，还必须包含顶层 `appleTransaction`。它描述本次请求内经服务端验签的交易，可能与当前提供权益的交易不同。权益查询与兑换接口不提供这一回执。

| `appleTransaction` 必填字段 | 类型 | 含义 |
| --- | --- | --- |
| `transactionId` | 字符串 | 本次交易编号 |
| `originalTransactionId` | 字符串 | 原始交易编号 |
| `environment` | 字符串 | `Production` 或 `Sandbox` |
| `productId` | 字符串 | 签名交易中的商品编号 |
| `revoked` | 布尔值 | 本次提交的交易是否已撤销 |
| `recorded` | 布尔值 | 仅在事务内确认此交易已绑定当前账号且撤销状态一致时为 `true` |

客户端须将回执中的交易编号、原始交易编号、环境、商品和撤销状态与待处理的 StoreKit 交易逐项核对。只有全部一致并且 `recorded: true` 时，才可对该笔交易调用 `finish()`。历史、已被覆盖或状态不匹配的交易若无法确认入账，返回 `422 APPLE_TRANSACTION_NOT_RECORDED`，不附带权益快照。只有已核实入账的交易才返回 `200`，保证旧客户端不会提前结束交易。收到 422 或回执缺失时保留待处理交易，不能仅凭 HTTP `200`、当前会员权益或另一次权益查询结束交易。是否开通 Pro 仍以权益快照为准。

### POST /api/v1/webhooks/apple

App Store Server Notifications V2 接收端点，不依赖用户登录会话，可独立处理退款和撤销。请求体唯一必填字段为 `signedPayload`，即 Apple 签名通知 JWS，去除首尾空白后 10–131072 字符。外层通知及所附交易、续订凭证分别验签。

- 在各自环境内按 `notificationUUID` 幂等处理。非 `TEST` 通知必须含匹配的 `data.bundleId` 和 `data.environment`。`TEST` 可省略，若提供仍需匹配。支持更新权益的通知或附带续订信息时必须提供已签名交易。先收到通知时可记录未归属的原始订单，不能仅凭通知指定任意用户。
- 处理 `SUBSCRIBED`、`DID_RENEW`、`ONE_TIME_CHARGE`、`OFFER_REDEEMED` 等事件。`DID_FAIL_TO_RENEW` 需同时满足 `GRACE_PERIOD` 子类型和有效宽限期凭证才进入宽限期。`EXPIRED`、`GRACE_PERIOD_EXPIRED` 处理到期。`DID_CHANGE_RENEWAL_STATUS` 须与已签名续订状态一致。`REFUND`、`REVOKE` 须含有效撤销时间。保留有效的终身订单，不因旧周期到期而降级。
- 成功返回 `200`，含 `ok: true` 和 `handledType`（通知类型），重复通知额外含 `duplicate: true`。通过验签但未支持的类型只留事件记录，不据此发放权益。响应不包含用户快照。
- 校验、归属、大小和配置错误同上。通知已关联的账号不存在或已删除时返回 `404`，未预期的通知处理异常返回 `500`。

### GET /api/v1/export

Pro 会员专属结构化手账数据导出接口。服务端按本次请求的商店环境（`Production` / `Sandbox`）实时核验当前账号的 `limits.allowDataExport` 权益，并在单个只读事务内返回四大核心记录的一致性快照（饮食明细、身体指标、补剂打卡、力量训练）。所有响应均带 `Cache-Control: private, no-store`。

| 查询参数 | 必填 | 校验与说明 |
| --- | --- | --- |
| `scope` | 否 | `all`（全量历史）/ `90d`（含今日近 90 天）/ `30d`（默认，含今日近 30 天）/ `day`（指定单日） |
| `date` | 否 | 仅 `scope=day` 时可传合法非未来日历日期 `YYYY-MM-DD`（省略默认上海时区今天）；其他 `scope` 传入 `date`、未知参数或重复参数均返回 `400` |

```json
{
  "storeEnvironment": "Production",
  "today": "2026-12-25",
  "timeZone": "Asia/Shanghai",
  "scope": "all",
  "from": null,
  "to": "2026-12-25",
  "goals": { "calories": 2000, "protein": 120, "carbs": 220, "fat": 60 },
  "meals": [ /* ExportMealEntry[]，按日期倒序、同日早/午/晚/加餐、餐内录入时间升序 */ ],
  "measurements": [ /* Measurement[]，排除软删除，按日期/时间/创建时间倒序 */ ],
  "supplementIntakes": [ /* SupplementIntake[]，排除软删除，按日期倒序、时段与服用时间升序 */ ],
  "workoutLogs": [ /* ExportWorkoutLog[]，排除软删除，按日期倒序、同日创建时间升序，保留自重 0kg 与动作名快照 */ ]
}
```

- 未登录返回 `401`；未开通或已失去导出权益返回 `403 { "code": "PRO_EXPORT_REQUIRED", "error": "当前账号未开通数据导出权益" }`；非法日期、未来日期或商店环境凭据无效返回 `400`。
- 严格保护用户隐私：响应不包含餐照 COS 签名链接、内部营养基准对象，也不包含 Apple HealthKit 能量同步表（`/api/v1/energy`）与生理期表。

## 数据管理与账号注销（records / account）

### DELETE /api/v1/records

一键清空当前用户的**全部饮食记录、餐次照片、身体指标、补剂服用记录、力量训练打卡记录、能量汇总与生理期记录**：同一事务内硬删除，包含此前软删除行。个人食物库、个人补剂库配置、训练动作清单、每日目标和个人资料不受影响。重复调用成功；两次之间没有新写入时返回数量 0。清空与照片写入先锁同一用户行，在事务内取得对象 key 并删除记录，COS 对象在事务提交后批量清理；对象清理失败只记录日志，不影响清空结果。

同时撤销能量云同步授权、关闭生理期记录（并递增其 `revision` 防止旧请求复活数据）及撤销本人的推送、小组件令牌，保留饭搭子绑定。`cleared.energyDays` 为删除的汇总天数，`cleared.periodEntries` / `cleared.periodLogs` 分别为删除的经期区间数与每日体感日志数。返回的 `cleared.measurements` / `cleared.mealPhotos` / `cleared.supplementIntakes` / `cleared.workoutLogs` 包括各自已软删除的行，所以可能大于清空前界面可见的记录数。硬删除会清除测量、照片、补剂、训练记录和餐次复用的 `requestId` 占用与删除标记；清空后重放旧新增请求可能重新创建记录，客户端应停止上传、丢弃待重试的旧新增操作并刷新状态。用户行锁只保证事务串行，不会使尚在转码/上传或其他设备保留的旧请求失效；这些请求在清空后提交仍可能创建照片。跨设备阻止恢复需要另外的服务端失效机制。

```json
{ "ok": true, "cleared": { "mealEntries": 42, "measurements": 17, "mealPhotos": 8, "supplementIntakes": 35, "workoutLogs": 24, "energyDays": 30, "periodEntries": 3, "periodLogs": 12 } }
```

## 生理期记录（period）

可选的跨端生理期记录与同步接口。全部响应均携带 `Cache-Control: private, no-store`，严格按 `userId` 隔离，不参与饭搭子共享、桌面小组件及 AI 上下文。所有写操作基于账户级单调递增的 `revision` 实施乐观并发控制。客户端应提交开始编辑时看到的版本号。冲突时返回 `409 { error, state }` 附带服务端最新完整状态。请保留未提交的修改，待用户核对后再处理，避免自动使用新版本号重发旧内容。

状态结构 `PeriodJournalState`：

```json
{
  "enabled": true,
  "revision": 3,
  "today": "2026-12-24",
  "entries": [
    { "id": "8e23f4d8-1b9c-49d0-94c8-51e6d2c1b0a1", "start": "2026-12-01", "end": "2026-12-05" }
  ],
  "logs": {
    "2026-12-01": { "feelings": ["cramps", "tired"], "flow": "medium", "note": "注意保暖" }
  }
}
```

- `feelings` 枚举：`well`（状态不错）、`cramps`（轻微腹痛）、`swelling`（轻微水肿）、`tired`（疲惫）、`irritable`（易烦躁）、`sweet`（嗜甜）。
- `flow` 枚举：`light`（少）、`medium`（中）、`heavy`（多）或 `null`；仅允许在已记经期区间 `[start, end ?? today]` 内填写。

### GET /api/v1/period

在同一只读事务中读取版本号、经期和日志，返回当前账号完整 `PeriodJournalState`（未启用过时返回 `enabled: false, revision: 0, entries: [], logs: {}`）。

### PATCH /api/v1/period

开启或关闭生理期记录（保留历史记录），请求体 `{ "enabled": true, "expectedRevision": 0 }`。成功返回最新 `PeriodJournalState`（`revision + 1`），版本冲突返回 `409`。

### DELETE /api/v1/period

必须提交 JSON 请求体 `{ "expectedRevision": 3 }`，填写用户确认清除时看到的版本号。版本号必须是非负整数，缺失或格式错误时返回 `400`。版本冲突时返回 `409 { error, state }` 并保留所有数据，用户核对最新状态后需重新确认。版本匹配时硬删除当前账号全部经期区间及每日体感、流量和笔记，关闭开关并递增 `revision`，返回清空后的 `PeriodJournalState`。

### PUT /api/v1/period/entries

按客户端 UUID 新增或修改一段经期，请求体 `{ "id": "uuid", "start": "YYYY-MM-DD", "end": "YYYY-MM-DD" | null, "expectedRevision": 1 }`。校验不晚于上海今天且不与其他经期重叠；移出经期区间的日期自动清除 `flow`，若清除后无体感且无笔记则删除该日日志，否则保留体感和笔记。

### DELETE /api/v1/period/entries/:id

删除指定 UUID 的经期区间，请求体 `{ "expectedRevision": 2 }`。自动清除移出经期日期上的 `flow` 并保留体感和笔记；不存在返回 `404`，版本冲突返回 `409`。

### PUT /api/v1/period/logs/:date

保存或清空指定日期（`YYYY-MM-DD`，不晚于今天）的体感、流量与笔记，请求体 `{ "feelings": [...], "flow": "light"|"medium"|"heavy"|null, "note": "...", "expectedRevision": 3 }`。当 `feelings` 为空、`flow` 为 `null` 且 `note` 去空白后为空时删除该日记录；在已记经期外设置 `flow` 返回 `400`。

### DELETE /api/v1/account

申请注销当前账号并进入 **7 天（168 小时）冷静期**。无需请求体；网页端携带 Cookie 与同源 `Origin`，移动端携带 `Authorization: Bearer <token>`（不携带 `Origin` 同样放行）。

```json
{
  "ok": true,
  "graceDays": 7,
  "deletionRequestedAt": "2026-12-09T14:00:00.000Z",
  "effectiveAt": "2026-12-16T14:00:00.000Z",
  "deletionReceipt": "<43 位随机 base64url 凭据>",
  "receiptExpiresAt": "2027-01-08T14:00:00.000Z"
}
```

服务端与认证联动规则：

- **立即登出与令牌吊销**：在 `bodytrace_user` 行锁事务内写入 `deletionRequestedAt = deletionRequestedAt ?? now`、清空 `deletionRestoredAt = null`，并硬删除该用户的全部 `bodytrace_session` 行，使所有设备上的 Bearer token 与 Cookie 立即返回 `401`；期间**不删除**饮食记录、餐次照片及 COS 对象、个人食物库、身体指标、补剂或力量训练历史记录。
- **饭搭子和推送**：申请注销时在同一事务内解除配对，撤销本人及已绑定搭子的推送和小组件令牌。恢复登录不会恢复原配对，也不会自动恢复已撤销的设备令牌。
- **Apple 授权吊销**：注销事务提交后立即使用已加密保存的刷新令牌向 Apple 申请吊销，超时 5 秒，不阻塞注销响应。成功仅清除该令牌，保留 `sub` 绑定。期满删除时，对残留密文建立独立重试任务，成功后清除。注销响应表示申请已受理，不能据此推断 Apple 侧吊销结果。
- **7 天内重新登录自动恢复**。手机号、邮箱和 Apple 登录均以服务端收到登录请求的时间为准。仅当 `0 < startedAt - deletionRequestedAt < 7 天` 且账号仍存在时允许恢复。注销前或同一毫秒发起的登录返回 401，须重新登录。会话写入、账号恢复及已有 Apple 绑定的令牌更新在同一事务内提交，写入失败时保留注销申请。恢复成功后清空 `deletionRequestedAt` 并写入 `deletionRestoredAt`。
- **期满删除**。满 168 小时即停止恢复，认证入口或常驻定时任务按用户行锁删除账号、凭据和全部关联个人记录，释放手机号、邮箱和 Apple 登录绑定。主图、缩略图和失败的 Apple 授权吊销由持久任务重试。必要的交易和退款信息与原账号解除关联，再注册使用新账号。注销不会取消 App Store 自动续订。

部署前完成 [0029 迁移](../drizzle/mysql/0029_account_purge_restore.sql)，在一台常驻生产实例配置 `BODYTRACE_ARCHIVE_EXPIRED=1` 并监控清理队列。历史已封存账号需使用 `npm run db:purge-archived` 审核批次后显式回填，详见 [部署和回填说明](../README.md#历史封存账号的显式回填)。

### GET /api/v1/account/deletion-status

只接受 `Authorization: Bearer <deletionReceipt>`，无需登录会话。注销回执是 32 字节随机值的 base64url 编码，服务端仅持久化摘要。并发申请保留首次截止时间，仅最后签发的回执有效。有效期为首次申请后 30 天，禁止放入 URL、Cookie、日志或分析事件。注销及进度响应均禁止缓存。

```json
{
  "status": "processing",
  "effectiveAt": "2026-12-16T14:00:00.000Z",
  "receiptExpiresAt": "2027-01-08T14:00:00.000Z"
}
```

`pending` 表示尚在冷静期，`processing` 表示已到期等待删除，或尚有外部删除任务，`cancelled` 表示重登撤销，`completed` 表示数据库删除和外部清理全部完成。回执缺失、无效或已过期统一返回 `404`。查询故障返回 `503`，不得视为删除成功。

## 合规与协议（legal）

### GET /api/v1/legal

公开免登录接口（`HTTP 200`），返回最新《BodyTrace 隐私政策》与《BodyTrace 用户协议》结构化正文，与公开网页 `/privacy`、`/terms` 同源，供移动客户端云端动态覆盖本机离线回退副本。

```json
{
  "updatedAt": "2026-12-13",
  "operatorName": "BodyTrace（aigcwe.com）",
  "contactEmail": "xuwudi404@outlook.com",
  "privacy": {
    "title": "BodyTrace 隐私政策",
    "effectiveDate": "2026-12-09",
    "updatedAt": "2026-12-13",
    "sections": [
      { "heading": "一、引言与适用范围", "paragraphs": ["..."] }
    ]
  },
  "terms": {
    "title": "BodyTrace 用户协议",
    "effectiveDate": "2026-12-09",
    "updatedAt": "2026-12-13",
    "sections": [
      { "heading": "一、协议确认与服务说明", "paragraphs": ["..."] }
    ]
  }
}
```

## 饭搭子与推送设备（buddy / devices）

1 对 1 专属饭搭子共享饮食与 iOS 桌面小组件（同桌双盘、拍立得）接口。仅共享当日（`Asia/Shanghai`）饮食摘要与受隐私开关控制的餐照缩略图/热量数值；**绝不共享体重、体脂率、血压、手机号或邮箱**。

除小组件专用入口外，以下接口均需登录。`PATCH /buddy/preferences`、`DELETE /buddy`、`POST /buddy/nudge`、`POST /buddy/nudges/read`、`PUT /devices/push-token` 均允许在 JSON 请求体内携带 **可选** 的 `expectedLinkId`（UUID）。新客户端应使用用户确认时看板中的 `linkId`。服务端只操作这个绑定；若已解除、换绑或已失效，返回 `409` 和 `code: "BUDDY_LINK_CHANGED"`。刷新看板后由用户重新操作，不能去掉编号自动重试。旧客户端省略编号时按当前关系处理。

允许省略请求体的接口兼容完全无请求体或 `{}`。空白、损坏的 JSON、显式 `null` 和额外字段均返回 `400`。

### GET /api/v1/buddy/today

成功返回 `200`，带 `Cache-Control: private, no-store`。生成看板过程中若已解绑，返回未绑定状态；换绑返回 `409 BUDDY_LINK_CHANGED`。若期间关闭了共享，按更严格的权限返回。`mealsCount` 是实际摘要数量，等于 `meals.length`，每天最多六组。`mealSlots` 描述早、午、晚、加四种类型的覆盖情况。多次加餐可以有多个摘要，只占一个类型。双方必须仍处于同一有效绑定中，解除或更换绑定后不返回原搭子的内容。

查询当前用户的绑定状态、当日双人饮食摘要、共同连续打卡天数、最新收发提醒、未读提醒数、15 分钟冷却剩余秒数与本人隐私偏好（`sharePhotos` / `shareCalories`）。未绑定时返回 `isBound: false` 及当前有效的 6 位邀请码（如有）。

每个 `meals[]` 摘要保留单图字段，并增加以下可选字段。

| 字段 | 说明 |
| --- | --- |
| `photos` | 最多 3 项，每项含 `thumbKey`、`thumbUrl` 和手动标记 `isCover`。顶层 `thumbKey`、`thumbUrl` 与实际首图一致，无图时均为 `null` |
| `photoCount` | 当前时段未删除照片总数，签名失败仍计数 |
| `coverLowQuality` | 仅当实际首图未手动指定且标记为低质量时为 `true` |

优先选手动封面。自动选择时先排除 `isUtility` 和 `isLowQuality` 标记的照片，候选为空时先放宽低质量限制，仍为空时使用全部照片。候选中评分最高者优先，缺分按 0 计。同分或时段重分组后出现多个手动标记时取 `position` 最小者。其余照片按 `position` 升序排列，跳过签名失败的照片后取前三张。

关闭餐照共享后，搭子仍能看到纯照片餐的打卡状态，但 `photos = []`、`photoCount = 0`、`coverLowQuality = false`，单图字段为空。本人看板仍可查看自己的照片。

顶层 `todayNudges` 返回当前绑定、当前业务日收发的最新 12 条纸条，按 `createdAt` 和 `id` 倒序排列。每条含 `id`、`presetKey`、`message`、`senderName`、`isFromMe`、`createdAt` 和 `readAt`。未绑定时为 `[]`。保留 `latestReceivedNudge` 和 `latestSentNudge`。冷却按当前绑定下本人最近一次发送时间计算，跨零点继续生效。

### POST /api/v1/buddy/invite

生成 6 位数字邀请码（24 小时有效，自动作废本人旧未用码）及深链 `bodytrace://buddy/join?code=XXXXXX`；成功返回 `201`，`invite` 含 `code`、`expiresAt`、`deepLink`。已绑定返回 `409`，生成繁忙返回 `500`。

### POST /api/v1/buddy/bind

请求体：`{ "code": "482916" }`。按排序后的 `userId` 行锁在单事务内原子完成 1 对 1 绑定（防并发互绑死锁），并向邀请方异步发送 APNs 绑定通知。成功返回 `201` 和今日看板。格式有误或输入自己的邀请码返回 `400`，无效或已过期返回 `404`，已有绑定或读取看板前关系再次发生变化返回 `409`。连续输错 5 次触发 15 分钟 `429` 防爆破频控（带 `Retry-After`）。

### PATCH /api/v1/buddy/preferences

`sharePhotos`、`shareCalories` 至少提交一个布尔值，另可传 `expectedLinkId`。成功返回 `200`，`preferences` 含更新后的两个开关，并尝试通知对方刷新桌面小组件。未指定绑定且尚未配对返回 `404`。

### DELETE /api/v1/buddy

请求体可省略，仅接受可选 `expectedLinkId`。成功返回 `200 { "ok": true }`。解绑时撤销双方的推送与小组件令牌，尝试通知原设备刷新。未指定绑定且尚未配对返回 `404`。

### POST /api/v1/buddy/nudge

请求体可省略。除 `expectedLinkId` 外可传 `presetKey`（默认 `remind_meal`，另支持 `share_photo`、`remind_supplement`、`cheer`）与 `requestId`（UUID）。弱网重试复用原请求编号和同一预设。

- 新建返回 `201`，幂等重放返回 `200`，不重复发送或计次。回执含 `nudge`、`linkId`、`cooldownSeconds`、`remainingToday` 和 `pushStatus`。推送状态为 `sent`、`skipped_unconfigured`、`no_devices` 或 `failed`。重放未再次推送，`pushStatus` 为 `no_devices`，不能据此判断首次送达情况。
- 未指定绑定且未配对返回 `404`。绑定失效或请求编号已用于其他关系、预设时返回 `409`。默认冷却 15 分钟、每日最多 6 次，超限返回 `429`，冷却期附 `Retry-After` 秒数。
- 推送仅使用受控预设。`remind_meal` 标题为「饭搭子 喊你吃饭」，正文为「我开饭啦，你吃了吗？」。

### POST /api/v1/buddy/nudges/read

请求体可省略，仅接受可选 `expectedLinkId`。只标记当前绑定中对方发给本人的未读提醒。`200` 返回 `ok: true` 和 `marked`（实际更新条数），未指定绑定且未配对时为零。

### PUT / DELETE /api/v1/devices/push-token

登记和撤销都在写入时复核账号与原登录会话。账号已进入注销冷静期、已删除或会话已失效返回 `401`。`sessionId` 取自认证会话，客户端不得在请求体中指定。旧版未关联有效会话的登记不能用于推送或小组件访问。

**PUT** 注册或更新设备，字段如下。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `deviceId` | 是 | 去除首尾空白后 8–128 字符 |
| `platform` | 否 | `ios`（默认）或 `android` |
| `apnsToken` | 否 | 32–255 位十六进制字符串或 `null`。同一会话、设备和平台下省略时保留原令牌与环境，显式 `null` 清除 APNs 令牌 |
| `apnsEnvironment` | 否 | `sandbox` 或 `production`（默认），保留原令牌时沿用原值 |
| `expectedLinkId` | 否 | 当前已确认的绑定 UUID |

成功返回 `200` 和 `Cache-Control: private, no-store`，`device` 含 `deviceId`、`platform`、`apnsEnvironment`、`hasApnsToken`、`widgetToken` 和 `apnsConfigured`。每次登记轮换受限 `widgetToken`，服务端只存令牌摘要。客户端应将新令牌保存至共享 Keychain。设备或 APNs 通道已有更新的有效会话登记、旧请求尝试恢复已撤销登记时返回 `409`，此类冲突不一定带 `code`。

**DELETE** 请求体可省略，唯一可选字段为 `deviceId`（长度同上），不接受 `expectedLinkId`。登出或切服前注销推送并撤销受限令牌。仅处理当前账号原会话及历史未关联会话的设备，省略 `deviceId` 覆盖该范围内全部设备。`200` 返回 `ok: true` 和 `removed`（撤销条数）。迟到的撤销不能删除其他有效会话的新登记。

### GET /api/v1/buddy/widget-snapshot & POST /api/v1/buddy/widget-nudge

供 iOS 静默推送和 WidgetKit `AppIntent` 使用。`X-Widget-Token` 仅允许访问这两个入口，须与有效原登记会话、账号和设备一致。显式携带失效令牌返回 `401`，不回退到登录会话。仅 `GET` 允许在未携带受限令牌时使用常规登录会话。两个接口的成功响应都禁止缓存。

`GET` 成功返回 `200` 和 `snapshot`，生成快照时若换绑返回 `409 BUDDY_LINK_CHANGED`。使用受限令牌时，返回前再次核对令牌与设备。`snapshot.version = 2`。未绑定时 `linkId` 与 `buddy` 都为 `null`，餐食和照片地址为空。绑定后，`me` 与 `buddy` 均含 `displayName`、`photosShared` 和当日各餐的 `meals[]`（`mealType`、`foodSummary`、`timeHHmm`、`thumbKey`）。主餐按所选餐次归组，`snack` 按上海时间 05:00、21:00 分为凌晨、日间与夜间三个独立摘要。如果加餐照片未传 `mealTime`，按两分钟内最近的加餐判断是否跨界上传，距离相同时优先本时段。手动补记到其他时间的食物不参与推断。纯照片的菜名为空。关闭照片共享时不下发缩略图标识或地址。和 `/buddy/today` 一样，标识为对象键的 SHA-256 摘要。`thumbnailUrls` 按标识提供临时下载地址，客户端应在写入共享快照前移除。小组件按 `cooldownUntilUtc`、`lastNudgePreset` 和 `remainingToday` 显示邀请状态，不展示热量、连签或打卡进度。

空餐盘邀请仅支持 `remind_meal`。请求示例

```json
{
  "linkId": "1740a65d-0025-4fd1-b437-22be6743849b",
  "bizDate": "2026-12-12",
  "period": "lunch",
  "presetKey": "remind_meal",
  "requestId": "7f3a9c1e-3333-4d8a-b6f5-9e8d7c6b5a4f"
}
```

使用桌面展示该入口时的 `linkId`、`bizDate` 与 `period`。按上海时间，00:00 起为 `early`，05:00 起为 `breakfast`，11:00 起为 `lunch`，15:00 起为 `tea`，17:00 起为 `dinner`，21:00 起为 `late`。令牌有效时，两人均未分享、本人未分享、对方已分享、绑定不符或跨时段时返回 `409`，不发推送，不占额度。缺少参数返回 `400`。成功创建返回 `201`，原请求重放返回 `200`，不会重复推送。成功回执含 `nudge`、`cooldownSeconds`、`remainingToday`、`pushStatus`。成功和 `409`、`429` 均仅在可用时附带最新 `snapshot`，读取失败或凭证已变时省略。App 主动捎话仍使用 `/api/v1/buddy/nudge`。

快照版本仍为 2。每个餐次新增 `thumbKeys`（与看板 `photos` 顺序相同，最多 3 个）、`photoCount`、`coverLowQuality`。旧字段 `thumbKey` 取首项或 `null`。`thumbnailUrls` 包含每个下发标识的临时地址。关闭共享时，搭子收到的 `thumbKeys` 为空，地址表不含该用户的照片。

升级前按部署说明完成全部数据库迁移，包含设备与会话关联。小组件必须采用新版邀请请求体。

## 后台管理接口（admin）

供同仓内嵌管理后台（`/admin`，未配置白名单、未登录或非白名单访问页面均隐蔽返回 `404`）及受控内部工具执行身份校验、运营总览、用户查询、BodyTrace Pro 人工授权与兑换码管理、订阅审计流水、众包包装食品审核、公共食物参考库维护，以及云端托管 AI 模型网关与配额热配置。

**管理员鉴权（二选一）**：
1. 服务间或内部工具携带 `Authorization: Bearer <ADMIN_SECRET>`（常量时间比对服务端环境变量 `ADMIN_SECRET`；切勿打包进浏览器前端）；
2. 已登录管理员会话（`session.user.id` 位于环境变量 `ADMIN_USER_IDS` 逗号分隔白名单内，写操作沿用同源 `Origin` 校验）。

未提供有效凭据返回 `401`，已登录但不在管理员白名单内返回 `403`。全部管理接口响应均携带 `Cache-Control: no-store`。

**隐私边界**：后台允许查看用户账号资料（含完整手机号、邮箱、注销冷静期状态）、Pro 权益、当日 AI 剩余配额与聚合活跃计数；**严禁暴露单用户的饮食明细、餐照、身体指标、补剂、力量训练与 Apple HealthKit 能量数据**。

### GET /api/v1/admin/me

探测当前会话或令牌是否具有管理员访问权限，供后台路由守卫与侧边栏头像展示使用。成功返回 `200`：

```json
{
  "admin": {
    "actor": "user_id_or_admin_secret",
    "authMode": "session",
    "user": {
      "id": "user_id",
      "name": "管理员",
      "email": "admin@example.com",
      "phoneNumber": "+8613800138000"
    }
  }
}
```

### GET /api/v1/admin/overview

查询首页 Dashboard KPI 与近 N 天按业务日（`APP_TIMEZONE`，默认 `Asia/Shanghai`）聚合趋势。查询参数：`days`（`7–90` 整数，默认 `30`）。

成功返回 `200 { overview }`：
- `overview.kpis`：`totalUsers`（未归档总数）、`pendingDeletionUsers`、`archivedUsers`、`newUsers7d`、`newUsers30d`、`activeProUsers`、`pendingFoodSubmissions`、`activePromoCodes`、`foodReferences: { total, cfcd, curated, community }`、`aiEnabled`。
- `overview.dailySeries`：连续 `days` 天的 `[{ date, newUsers, activeMealUsers }]`（缺失日期补零）。

### GET /api/v1/admin/users

分页检索用户列表（含完整手机号与实时 Pro 权益视图）。查询参数：

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `q` | 否 | 按 `id` / `name` / `email` / `phoneNumber` 模糊搜索 |
| `accountStatus` | 否 | `all`（默认）/ `active` / `pending_deletion` / `archived` |
| `tier` | 否 | `all`（默认）/ `free`（未开通过 Pro）/ `pro`（当前有效 Pro）/ `expired`（已过期或已撤销） |
| `page` | 否 | 正整数，默认 `1` |
| `pageSize` | 否 | `1–100` 整数，默认 `20` |

成功返回 `200 { items, total, page, pageSize }`。每项包含 `id`, `name`, `email`, `emailVerified`, `phoneNumber`, `phoneNumberVerified`, `accountStatus`, `deletionRequestedAt`, `deletionEffectiveAt`, `deletedAt`, `deletionRestoredAt`, `createdAt`, `updatedAt`, `entitlement`。

### GET /api/v1/admin/users/:id

查询单用户运营档案（不含个人健康明细）。成功返回 `200 { user, entitlement, aiQuotas, aiConsent, activeSessionCount, deviceCount, recentSubscriptionEvents }`；不存在返回 `404`。

### POST /api/v1/admin/users/:id/entitlement

行锁事务内人工发放、顺延或撤销用户 Pro 会员，同步写入 `bodytrace_subscription_event` 审计账本（`source = "admin_grant"`）。已归档封存账号返回 `409`。

* **发放 / 顺延**：
  ```json
  {
    "action": "grant",
    "plan": "pro_monthly",
    "durationDays": 30,
    "extendFromCurrent": true,
    "reason": "内测体验补偿"
  }
  ```
  - `plan`：`pro_monthly` / `pro_yearly` / `pro_lifetime`。非终身档位必须在 `durationDays`（`1–3650`）与 `expiresAt`（晚于当前时间的 ISO datetime）中二选一。
  - `extendFromCurrent`：默认 `true`；使用 `durationDays` 且当前为未过期周期 Pro 时在原到期时间上顺延。
* **撤销**：
  ```json
  {
    "action": "revoke",
    "reason": "误操作回退"
  }
  ```

成功返回 `200 { entitlement, quotas, event }`。

### GET /api/v1/admin/promo-codes

分页查询兑换码列表。查询参数：`q`（兑换码模糊搜索）、`status`（`all` / `active` / `depleted` / `expired`）、`grantPlan`（`all` / `pro_monthly` / `pro_yearly` / `pro_lifetime`）、`page`（默认 `1`）、`pageSize`（`1–100`，默认 `20`）。

成功返回 `200 { items, total, page, pageSize }`，每项附带派生字段 `remainingRedemptions` 与 `state`。

### POST /api/v1/admin/promo-codes

单张自定义或批量随机生成兑换码（事务内去重，随机码排除 `0/O/1/I/L` 易混淆字符）。请求体：

```json
{
  "prefix": "BT26",
  "count": 10,
  "grantPlan": "pro_monthly",
  "durationDays": 30,
  "maxRedemptions": 1,
  "expiresAt": "2027-01-31T15:59:59.000Z"
}
```

- 自定义单码可传 `code`（`4–64` 位，自动转大写，不允许同时传 `prefix` 或 `count > 1`，已存在返回 `409`）。
- `grantPlan === "pro_lifetime"` 时忽略 `durationDays` 并落库 `null`；非终身档位必填正整数 `durationDays`（`1–3650`）。
- 成功返回 `201 { promoCodes }`。

### PATCH /api/v1/admin/promo-codes/:code

修改兑换码核销上限（不得低于已核销次数 `redeemedCount`）、到期时间，或传 `{ "revoke": true }` 立即作废停用。成功返回 `200 { promoCode }`；不存在返回 `404`。

### GET /api/v1/admin/subscription-events

分页查询全局订阅、兑换码核销、Apple Webhook 与人工授权审计流水。查询参数：`userId`、`source`（`all` / `app_store` / `wechat` / `alipay` / `promo_code` / `admin_grant`）、`eventType`、`q`（匹配事件编号、事件类型、用户 ID/昵称/手机号/邮箱）、`page`、`pageSize`。

成功返回 `200 { items, total, page, pageSize }`，每项附带关联用户快照 `user`（账号删除时为 `null`）。

### GET /api/v1/admin/food-submissions

分页查询历史众包包装食品候选列表并返回各状态角标计数。个人食物保存已关闭自动投递，历史候选仍可人工审核。查询参数：

| 参数 | 必填 | 说明 |
| --- | --- | --- |
| `status` | 否 | `pending`（默认）/ `approved` / `rejected` / `all` |
| `sort` | 否 | `popular`（默认，按 `submitCount DESC, updatedAt DESC` 优先展示高热度爆款食品）/ `recent`（按 `updatedAt DESC`） |
| `q` | 否 | 按食物名、品牌、条码或 `dedupeKey` 模糊搜索 |
| `page` | 否 | 正整数，默认 `1` |
| `pageSize` / `limit` | 否 | `1–100` 的整数，默认 `50`（`pageSize` 优先，保留 `limit` 兼容旧调用） |

成功返回 `200 { submissions, total, page, pageSize, counts: { pending, approved, rejected } }`（每项含 `id`, `dedupeKey`, `name`, `brand`, `barcode`, `calories`, `protein`, `carbs`, `fat`, `sodiumMg`, `dietaryFiber`, `sugar`, `servingGrams`, `servingUnit`, `ingredients`, `captureSource`, `submitCount`, `status`, `publishedFoodCode`, `reviewedAt`, `reviewNote`, `createdAt`, `updatedAt`）。

### POST /api/v1/admin/food-submissions/:id/approve

审核通过一条候选记录，支持在请求体中微调规范化字段后原子写入/更新 `bodytrace_food_reference`（`source = "community"`）。所有覆写字段均可选：

```json
{
  "name": "高蛋白鸡胸肉荞麦面包",
  "brand": "盒马",
  "aliases": "盒马荞麦鸡胸包",
  "category": "包装烘焙（社区精选）",
  "servingGrams": 65,
  "servingUnit": "袋",
  "searchBoost": 15,
  "reviewNote": "已核对实物营养成分表"
}
```

成功返回 `200 { submission, referenceFood }`；候选记录不存在返回 `404`；指定 `foodCode` 与其他既有参考库条目冲突返回 `409 { error, code: "FOOD_CODE_EXISTS" }`（保护官方 `cfcd` 与精选条目不被覆盖）；填写 `servingUnit` 但 `servingGrams` 为空或 `foodCode` 格式非法返回 `400`。

### POST /api/v1/admin/food-submissions/:id/reject

将历史候选标记为 `rejected` 并保留其 `dedupeKey`。请求体 `{ "reviewNote"?: "营养数值异常" }`（可选）。成功返回 `200 { submission }`；不存在返回 `404`。

### GET /api/v1/admin/food-references

分页检索公共食物参考库（`bodytrace_food_reference`）。查询参数：`q`（多词匹配名称/别名/编号/条码/分类）、`source`（`all` / `cfcd` / `curated` / `community`）、`category`、`sort`（`recent` / `boost` / `name`）、`page`（默认 `1`）、`pageSize`（`1–100`，默认 `20`）。

成功返回 `200 { items, total, page, pageSize, counts: { cfcd, curated, community } }`。

### POST /api/v1/admin/food-references

运营直接新增公共参考库食物（默认 `source = "curated"`，省略 `foodCode` 时自动生成 `CUR_<12位十六进制>`；编号冲突返回 `409`）。成功返回 `201 { referenceFood }`。

### GET / PATCH / DELETE /api/v1/admin/food-references/:id

- `GET`：读取单条公共参考库详情，返回 `200 { referenceFood }`（非法 ID 返回 `400`，不存在返回 `404`）。
- `PATCH`：局部纠错名称、别名、营养值、每份克数、条码、来源或 `searchBoost` 搜索权重（`foodCode` 冲突返回 `409`），返回 `200 { referenceFood }`。
- `DELETE`：删除参考库条目，返回 `200 { ok: true, deletedId, foodCode }`。为防误删，官方 `cfcd` 条目默认拒绝删除（返回 `400 CFCD_DELETE_REQUIRES_FORCE`），确需删除须显式传 `?force=1`。历史饮食记录已存快照不受影响。

### GET /api/v1/admin/ai-config

读取当前生效的云端托管 AI 运行时配置（`bodytrace_ai_runtime_config` 单行 `id = "default"` + `process.env` 环境变量 + 内置默认值三级融合结果）。

**安全脱敏约定**：响应头携带 `Cache-Control: no-store`，**绝不在任何响应或日志中回显明文 API Key 或数据库密文**，密钥仅返回布尔配置状态、脱敏掩码与来源标识（`"db"` / `"env"` / `"none"`）。

成功返回 `200`：

```json
{
  "config": {
    "aiEnabled": true,
    "visionBaseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "visionBaseUrlOverride": null,
    "visionApiKeyConfigured": true,
    "visionApiKeyMasked": "sk-••••••9a2f",
    "visionApiKeySource": "db",
    "visionModel": "qwen3-vl-flash",
    "visionModelOverride": null,
    "proVisionModel": "qwen3-vl-plus",
    "proVisionModelOverride": null,
    "visionEnableThinking": false,
    "textBaseUrl": "https://api.deepseek.com",
    "textBaseUrlOverride": null,
    "textApiKeyConfigured": true,
    "textApiKeyMasked": "sk-••••••3c1b",
    "textApiKeySource": "env",
    "textModel": "deepseek-flash",
    "textModelOverride": null,
    "proTextModel": "deepseek-flash",
    "proTextModelOverride": null,
    "enableWebSearch": true,
    "freeDailyVisionLimit": 10,
    "freeDailyVisionLimitOverride": null,
    "freeDailyTextLimit": 20,
    "freeDailyTextLimitOverride": null,
    "proDailyVisionLimit": 80,
    "proDailyVisionLimitOverride": null,
    "proDailyTextLimit": 150,
    "proDailyTextLimitOverride": null,
    "perMinuteLimit": 6,
    "perMinuteLimitOverride": null,
    "configSource": "db",
    "updatedBy": "admin_secret",
    "updatedAt": "2026-12-14T16:10:00.000Z"
  }
}
```

### PUT /api/v1/admin/ai-config

局部热更新云端 AI 运行时配置（行锁事务写入 `bodytrace_ai_runtime_config`，写库成功后立即刷新本进程 15 秒内存缓存，其他工作进程在 ≤15 秒内自动同步）。所有字段均可选（未知多余字段返回 `400`）：

| 字段 | 类型与校验 | 局部更新与回退语义 |
| --- | --- | --- |
| `aiEnabled` | `boolean` | 全局紧急熔断开关；设为 `false` 时 `/api/v1/ai/{food-label,estimate,prefill-food}` 在扣配额前返回 `503 AI_UNCONFIGURED` |
| `visionBaseUrl` / `textBaseUrl` | `string \| null`（`≤ 512`） | 非空时执行严格防 SSRF 校验（必须 `https://`，禁凭据、`?`、`#`、`..` 及一切 `localhost`/`*.local`/私网/环回/`169.254.169.254` 云元数据与 IPv6 映射内网段）；传 `null` 或 `""` 清空数据库覆盖并回退 `.env` |
| `visionApiKey` / `textApiKey` | `string \| null`（`≤ 512`） | 省略（`undefined`）保持原库内密文不变；传非空明文则经 `AI_CONFIG_ENCRYPTION_KEY \|\| BETTER_AUTH_SECRET` 派生的 32 字节密钥以 `AES-256-GCM`（`v1:<ivHex>:<tagHex>:<cipherHex>`）加密落库；传 `null` 或 `""` 清空数据库密钥并自动回退 `.env`；禁止误传含 `••` 的脱敏掩码 |
| `visionModel` / `proVisionModel` / `textModel` / `proTextModel` | `string \| null`（`≤ 128`） | 非空更新模型标识；传 `null` 或 `""` 清空数据库覆盖并回退 `.env` / 内置默认模型 |
| `visionEnableThinking` | `boolean` | 视觉多模态推理思考链开关（默认 `false`） |
| `enableWebSearch` | `boolean` | 文本估算与食物帮填联网检索开关（默认 `true`） |
| `freeDailyVisionLimit` / `freeDailyTextLimit` / `proDailyVisionLimit` / `proDailyTextLimit` | `int \| null`（`1–100000`） | 非空时动态覆盖对应档位每日配额（同步反映在 `GET /api/v1/entitlement` 与扣费行锁桶）；传 `null` 回退 `.env` |
| `perMinuteLimit` | `int \| null`（`1–10000`） | 非空时动态覆盖单用户每分钟突发防刷上限；传 `null` 回退 `.env`（默认 `6`） |

成功返回 `200 { config }`（脱敏结构同 `GET /api/v1/admin/ai-config`）。

### POST /api/v1/admin/ai-config/test

向目标视觉或文本模型的 OpenAI 兼容 `chat/completions` 接口发送一次极轻量连通性探测（`max_tokens: 16`, `messages: [{ role: "user", content: "Reply with OK." }]`，关闭思考链并禁止自动跟随 HTTP 重定向）。

请求体：

```json
{
  "target": "vision",
  "tier": "pro",
  "baseUrl": "https://dashscope.aliyuncs.com/compatible-mode/v1",
  "model": "qwen3-vl-plus"
}
```

- `target`：必填，`"vision"` 或 `"text"`；
- `tier`：可选，`"free"`（默认）或 `"pro"`，未显式指定 `model` 时按对应会员档位解析生效模型；
- `baseUrl`、`model`、`apiKey`：均可选（支持 `string | null`）。省略（`undefined`）时沿用当前数据库 > `.env` > 默认值；显式传 `null` 或 `""` 时模拟“清空数据库覆盖项回退 `.env` / 默认值”的待保存状态；`baseUrl` 强制执行防 SSRF 校验；
- `fallbackFreeModel`（可选 `string | null`）与 `clearCrossChannelDbKey`（可选 `boolean`）：供后台表单在未保存状态下模拟文本 Pro 模型回退与跨通道密钥清空。

探测成功返回 `200`：

```json
{
  "ok": true,
  "target": "vision",
  "endpoint": "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  "model": "qwen3-vl-plus",
  "latencyMs": 318
}
```

参数非法（如 SSRF 违规 URL 或未配置密钥）返回 `400 { ok: false, code, error }`；上游鉴权失败、模型不存在或超时返回 `502 { ok: false, target, endpoint, model, latencyMs, upstreamStatus, code: "AI_PROBE_FAILED", error }`（任何反射密钥片段均自动脱敏）。
