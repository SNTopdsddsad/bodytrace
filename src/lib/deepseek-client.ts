import { AI_EXPECTED_USER, encodeAiAccount } from "@/lib/ai-request-account";
import { z } from "zod";
import { round1, type MacroLike } from "@/lib/nutrition";

/**
 * 历史客户端 BYOK 模式遗留的本地存储键名。
 * 现已全面迁移至同源后端托管 AI 网关（/api/v1/ai/*），仅保留该常量用于在启动/登录/登出时静默清理历史遗留数据。
 */
export const DEEPSEEK_STORAGE_KEY = "bodytrace.deepseek.local.v1";

const AI_CONSENT_TIMEOUT_MS = 15_000;
const AI_ESTIMATE_TIMEOUT_MS = 45_000;
const AI_PREFILL_TIMEOUT_MS = 30_000;

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type FoodContextItem = {
  id: string;
  name: string;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  servingGrams: number | null;
  isFavorite?: boolean;
};

export type ReferenceContextItem = {
  id: number;
  foodCode: string;
  name: string;
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  fat: number | null;
};

export type EstimateSource = "personal" | "reference" | "ai";

export type NutritionDraft = {
  previousDraftId?: string;
  basisChanged?: boolean;
  name: string;
  source: EstimateSource;
  matchedFoodId: string | null;
  matchedReferenceCode: string | null;
  assumption: string;
  grams: number;
  servingGrams: number;
  per100g: MacroLike;
  suggestSaveToLibrary: boolean;
};

export type DeepSeekEstimateResult = {
  reply: string;
  items: NutritionDraft[];
  quickReplies: string[];
};

export type WebSearchSource = { title: string; url: string };

export type DeepSeekChatTurn = {
  role: "user" | "assistant";
  content: string;
};

export type AiQuotaInfo = {
  tier?: "free" | "pro";
  dailyLimit: number;
  usedToday?: number;
  remaining: number;
};

export type DeepSeekErrorCode =
  | "config"
  | "auth"
  | "consent_required"
  | "quota_exceeded"
  | "network"
  | "timeout"
  | "aborted"
  | "api"
  | "parse";

export class DeepSeekClientError extends Error {
  public readonly apiCode?: string;
  public readonly quota?: AiQuotaInfo;

  constructor(
    message: string,
    public readonly code: DeepSeekErrorCode,
    public readonly status?: number,
    options?: { apiCode?: string; quota?: AiQuotaInfo },
  ) {
    super(message);
    this.name = "DeepSeekClientError";
    this.apiCode = options?.apiCode;
    this.quota = options?.quota;
  }

  /** 是否需要先由用户阅读并确认云端 AI 数据处理说明（HTTP 403 AI_CONSENT_REQUIRED） */
  get isConsentRequired(): boolean {
    return this.code === "consent_required" || this.apiCode === "AI_CONSENT_REQUIRED";
  }

  /** 是否已触达当日 AI 配额上限（HTTP 429 AI_QUOTA_EXCEEDED） */
  get isQuotaExceeded(): boolean {
    return this.code === "quota_exceeded" || this.apiCode === "AI_QUOTA_EXCEEDED";
  }
}

function resolveStorage(custom?: StorageLike): StorageLike | null {
  if (custom) return custom;
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * 静默清理浏览器 localStorage 中可能残留的旧版 BYOK API Key 配置。
 * 在页面启动、登录完成或退出登录时调用，隐私模式下若禁止访问存储则安全忽略。
 */
export function clearLegacyDeepSeekStorage(customStorage?: StorageLike): void {
  const storage = resolveStorage(customStorage);
  if (!storage) return;
  try {
    storage.removeItem(DEEPSEEK_STORAGE_KEY);
  } catch {
    // 浏览器隐私模式或禁用存储时静默忽略
  }
}

/** 兼容退出登录清理调用：彻底移除历史本地残留配置。 */
export function clearDeepSeekConfig(customStorage?: StorageLike): void {
  clearLegacyDeepSeekStorage(customStorage);
}

/** 兼容登录完成清理调用：无论何种账号登录，一律擦除历史本地残留密钥。 */
export function pruneForeignDeepSeekConfig(_userId?: string, customStorage?: StorageLike): void {
  clearLegacyDeepSeekStorage(customStorage);
}

/* ==================== 结构化营养草稿解析与范围护栏 ==================== */

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

const nutritionNumber = z.union([z.number(), z.string().trim().min(1)]).transform(Number).pipe(z.number().finite());

const rawPer100gSchema = z.object({
  calories: nutritionNumber,
  protein: nutritionNumber,
  carbs: nutritionNumber,
  fat: nutritionNumber,
});

const rawDraftItemSchema = z.object({
  previousDraftId: z.string().max(100).nullish(),
  basisChanged: z.boolean().optional(),
  name: z.string().trim().min(1),
  source: z.enum(["personal", "reference", "ai"]).optional().default("ai"),
  matchedFoodId: z.string().trim().optional().nullable(),
  matchedReferenceCode: z.string().trim().optional().nullable(),
  assumption: z.string().trim().optional().default(""),
  grams: nutritionNumber,
  servingGrams: nutritionNumber.nullish(),
  per100g: rawPer100gSchema,
  suggestSaveToLibrary: z.boolean().optional().default(false),
});

const rawEstimateResponseSchema = z.object({
  reply: z.string().trim().optional().default(""),
  items: z.array(rawDraftItemSchema).max(12),
  quickReplies: z.array(z.string().trim().min(1)).optional().default([]),
});

const quotaSchema = z
  .object({
    tier: z.enum(["free", "pro"]).optional(),
    dailyLimit: z.number().int().nonnegative(),
    usedToday: z.number().int().nonnegative().optional(),
    remaining: z.number().int().nonnegative(),
  })
  .optional();

const webSourcesSchema = z
  .array(
    z.object({
      title: z.string().default(""),
      url: z.url({ protocol: /^https?$/ }),
    }),
  )
  .optional()
  .default([]);

export function extractJsonObject(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced) return fenced[1].trim();
  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

/**
 * 解析并校验营养估算 JSON 字符串或对象。
 * - 当传入 `context.myFoods` / `context.referenceFoods` 时，严格核验匹配归属并用真实库值覆盖模型输出；
 * - 当未传入 `context.referenceFoods` 时，保留服务端托管网关已核验的 `matchedReferenceCode`。
 */
export function parseDeepSeekEstimateContent(
  rawContent: string,
  context?: { myFoods?: FoodContextItem[]; referenceFoods?: ReferenceContextItem[]; revising?: boolean },
): DeepSeekEstimateResult {
  let jsonValue: unknown;
  try {
    jsonValue = JSON.parse(extractJsonObject(rawContent));
  } catch {
    throw new DeepSeekClientError("AI 返回的内容不是合法 JSON，请重试或改用手动录入", "parse");
  }

  const parsed = rawEstimateResponseSchema.safeParse(jsonValue);
  if (!parsed.success || (!parsed.data.items.length && !context?.revising)) {
    throw new DeepSeekClientError("AI 返回的营养结构不完整，请重试或补充食物描述", "parse");
  }

  const myFoods = context?.myFoods;
  const referenceFoods = context?.referenceFoods;

  const items: NutritionDraft[] = parsed.data.items.map((item) => {
    let cleanName = item.name.slice(0, 100);
    const grams = round1(clampNumber(item.grams, 1, 5000));
    const servingGrams = round1(clampNumber(item.servingGrams ?? grams, 1, 5000));

    let source: EstimateSource = item.source;
    let matchedFoodId: string | null = null;
    let matchedReferenceCode: string | null = null;
    let per100g: MacroLike = {
      calories: round1(clampNumber(item.per100g.calories, 0, 2000)),
      protein: round1(clampNumber(item.per100g.protein, 0, 200)),
      carbs: round1(clampNumber(item.per100g.carbs, 0, 200)),
      fat: round1(clampNumber(item.per100g.fat, 0, 200)),
    };

    if (source === "personal") {
      if (myFoods) {
        const hit =
          (item.matchedFoodId ? myFoods.find((f) => f.id === item.matchedFoodId) : undefined) ??
          myFoods.find((f) => f.name.trim().toLowerCase() === cleanName.toLowerCase());
        if (hit) {
          matchedFoodId = hit.id;
          cleanName = hit.name;
          per100g = {
            calories: hit.calories,
            protein: hit.protein,
            carbs: hit.carbs,
            fat: hit.fat,
          };
        } else {
          source = "ai";
        }
      } else if (item.matchedFoodId) {
        matchedFoodId = item.matchedFoodId;
      } else {
        source = "ai";
      }
    } else if (source === "reference") {
      if (referenceFoods) {
        const hit =
          (item.matchedReferenceCode
            ? referenceFoods.find((r) => r.foodCode === item.matchedReferenceCode)
            : undefined) ??
          referenceFoods.find((r) => r.name.trim().toLowerCase() === cleanName.toLowerCase());
        if (hit && hit.calories != null) {
          matchedReferenceCode = hit.foodCode;
          per100g = {
            calories: round1(clampNumber(hit.calories, 0, 2000)),
            protein: round1(clampNumber(hit.protein ?? 0, 0, 200)),
            carbs: round1(clampNumber(hit.carbs ?? 0, 0, 200)),
            fat: round1(clampNumber(hit.fat ?? 0, 0, 200)),
          };
        } else {
          source = "ai";
        }
      } else if (item.matchedReferenceCode) {
        matchedReferenceCode = item.matchedReferenceCode;
      } else {
        source = "ai";
      }
    }

    const assumption =
      item.assumption ||
      (source === "personal"
        ? "已命中「我的食物库」精确数值"
        : source === "reference" && matchedReferenceCode
          ? `已命中《中国食物成分表》[${matchedReferenceCode}]`
          : `按约 ${grams}g 估算 · 仅供参考`);

    return {
      name: cleanName,
      previousDraftId: item.previousDraftId ?? undefined,
      basisChanged: item.basisChanged,
      source,
      matchedFoodId,
      matchedReferenceCode,
      assumption: assumption.slice(0, 140),
      grams,
      servingGrams,
      per100g,
      suggestSaveToLibrary: source === "personal" ? false : Boolean(item.suggestSaveToLibrary),
    };
  });

  const quickReplies = [...new Set(parsed.data.quickReplies.map((q) => q.slice(0, 24)))].slice(0, 4);

  return {
    reply:
      parsed.data.reply ||
      (items.length ? "已为你生成营养估算草稿，请核对克数与基准后再记入。" : "本轮没有待记食物。"),
    items,
    quickReplies,
  };
}

/** 从用户输入中提取适合检索官方参考库的短词（最多 3 个），用于辅助上下文对齐。 */
export function extractReferenceSearchTerms(message: string): string[] {
  const stopWords =
    /^(我吃了|刚吃了|今天吃了|午饭吃了|晚饭吃了|早饭吃了|吃了|喝了|帮我估算一下|帮我估算|估算一下|估一下|查一下|请问|一份|一碗|一杯|一个|两个|半碗|半份|大碗|中杯|大杯|小杯)+/;
  const parts = message
    .split(/[，,、；;+＋\s和与还有加配]+/)
    .map((part) => part.replace(stopWords, "").replace(/[0-9.]+[克份碗杯个块片gmlML]+/g, "").trim())
    .filter((part) => part.length >= 2 && part.length <= 14);
  return [...new Set(parts)].slice(0, 3);
}

/** 挑选与本次输入最相关的个人食物库条目（最多 16 条），避免上下文过大。 */
export function selectPersonalFoodContext(message: string, myFoods: FoodContextItem[]): FoodContextItem[] {
  const lower = message.trim().toLowerCase();
  if (!lower) return [];
  return myFoods
    .filter((f) => {
      const name = f.name.trim().toLowerCase();
      return name.length > 0 && (name === lower || (name.length >= 2 && lower.includes(name)));
    })
    .slice(0, 16);
}

/* ==================== 同源后端托管 AI 网关调用（/api/v1/ai/*） ==================== */

function parseQuotaFromPayload(raw: unknown): AiQuotaInfo | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const candidate = (raw as { quota?: unknown }).quota;
  const parsed = quotaSchema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

async function postHostedAiJson(
  path: string,
  body: Record<string, unknown>,
  timeoutMs: number,
  externalSignal?: AbortSignal,
  expectedUserId?: string,
): Promise<unknown> {
  const accountHeader: Record<string, string> = {};
  if (expectedUserId !== undefined) {
    const account = encodeAiAccount(expectedUserId);
    if (!account) throw new DeepSeekClientError("账号状态无效，请重新登录", "config");
    accountHeader[AI_EXPECTED_USER] = account;
  }
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      throw new DeepSeekClientError("已停止生成", "aborted");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    // 同意状态可能已在其他设备上撤回。只有拿到当前账号的有效回执才可发送餐食内容。
    if (path !== "/api/v1/ai/consent") {
      const status = await fetch("/api/v1/ai/consent", {
        headers: accountHeader,
        method: "GET", credentials: "same-origin", mode: "same-origin",
        cache: "no-store", redirect: "error", signal: controller.signal,
      });
      if (!status.ok) {
        throw new DeepSeekClientError(
          status.status === 401 ? "登录已失效，请重新登录" : "暂时无法核实 AI 授权，请稍后重试",
          "api", status.status,
        );
      }
      const permission: unknown = await status.json();
      if (!permission || typeof permission !== "object" || !("aiConsentGranted" in permission)
        || permission.aiConsentGranted !== true || !("version" in permission)
        || typeof permission.version !== "number" || !Number.isInteger(permission.version)
        || permission.version < 1 || permission.version > 100) {
        throw new DeepSeekClientError("请先阅读并同意云端 AI 数据处理说明", "consent_required", 403,
          { apiCode: "AI_CONSENT_REQUIRED" });
      }
    }
    const res = await fetch(path, {
      method: "POST",
      redirect: "error",
      mode: "same-origin",
      credentials: "same-origin",
      signal: controller.signal,
      headers: {
        ...accountHeader,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errJson = (await res.json().catch(() => null)) as
        | { error?: string; message?: string; code?: string; quota?: unknown }
        | null;
      const apiCode = typeof errJson?.code === "string" ? errJson.code : undefined;
      const serverMessage =
        (typeof errJson?.error === "string" && errJson.error.trim()) ||
        (typeof errJson?.message === "string" && errJson.message.trim()) ||
        "";
      const quota = parseQuotaFromPayload(errJson);

      if (res.status === 401) {
        throw new DeepSeekClientError(
          serverMessage || "登录会话已过期，请刷新页面重新登录",
          "auth",
          401,
          { apiCode },
        );
      }

      if (res.status === 403 && (apiCode === "AI_CONSENT_REQUIRED" || !apiCode)) {
        throw new DeepSeekClientError(
          serverMessage || "请先阅读并同意云端 AI 数据处理说明",
          "consent_required",
          403,
          { apiCode: apiCode ?? "AI_CONSENT_REQUIRED" },
        );
      }

      if (res.status === 429) {
        const isDailyQuota =
          apiCode === "AI_QUOTA_EXCEEDED" ||
          (quota !== undefined && quota.remaining <= 0 && apiCode !== "AI_RATE_LIMITED");
        if (isDailyQuota) {
          throw new DeepSeekClientError(
            serverMessage || "今日免费 AI 估算次数已用完，明日 00:00 自动恢复，您仍可手动录入",
            "quota_exceeded",
            429,
            { apiCode: apiCode ?? "AI_QUOTA_EXCEEDED", quota },
          );
        }
        throw new DeepSeekClientError(
          serverMessage || "请求过于频繁，请稍候几秒再试",
          "api",
          429,
          { apiCode, quota },
        );
      }

      throw new DeepSeekClientError(
        serverMessage || `AI 服务暂时不可用（HTTP ${res.status}），请稍后重试或改用手动录入`,
        "api",
        res.status,
        { apiCode, quota },
      );
    }

    return await res.json();
  } catch (error) {
    if (error instanceof DeepSeekClientError) throw error;
    if (timedOut) {
      throw new DeepSeekClientError("AI 服务响应超时，请稍后重试或简化描述", "timeout");
    }
    if (externalSignal?.aborted || (error instanceof Error && error.name === "AbortError")) {
      throw new DeepSeekClientError("已停止生成", "aborted");
    }
    if (error instanceof SyntaxError) {
      throw new DeepSeekClientError("AI 服务返回的响应不是有效 JSON", "parse");
    }
    throw new DeepSeekClientError("无法连接 BodyTrace AI 服务，请检查网络连接", "network");
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

/** 记录用户同意云端 AI 匿名数据处理说明（POST /api/v1/ai/consent），跨设备同步生效。 */
export async function acceptAiConsent(params?: {
  expectedUserId?: string;
  version?: number;
  signal?: AbortSignal;
}): Promise<{ accepted: boolean; version: number; grantedAt?: string }> {
  const version = params?.version ?? 1;
  const data: unknown = await postHostedAiJson(
    "/api/v1/ai/consent",
    { accepted: true, version },
    AI_CONSENT_TIMEOUT_MS,
    params?.signal,
    params?.expectedUserId,
  );
  if (!data || typeof data !== "object" || !("ok" in data) || data.ok !== true
    || !("accepted" in data) || data.accepted !== true
    || !("version" in data) || data.version !== version
    || ("aiConsentGranted" in data && data.aiConsentGranted !== true)) {
    throw new DeepSeekClientError("未能确认云端 AI 授权，请重新核对。", "parse");
  }
  return {
    accepted: true,
    version,
    grantedAt: "grantedAt" in data && typeof data.grantedAt === "string" ? data.grantedAt : undefined,
  };
}

/** 对话式饮食营养估算：请求同源后端托管网关 POST /api/v1/ai/estimate 并返回结构化草稿。 */
export async function estimateNutritionWithDeepSeek(params: {
  expectedUserId?: string;
  userMessage: string;
  previousDrafts?: Array<NutritionDraft & { localId?: string }>;
  history?: DeepSeekChatTurn[];
  myFoods?: FoodContextItem[];
  referenceFoods?: ReferenceContextItem[];
  signal?: AbortSignal;
}): Promise<DeepSeekEstimateResult & { webSources: WebSearchSource[]; quota?: AiQuotaInfo }> {
  const trimmed = params.userMessage.trim();
  if (!trimmed) {
    throw new DeepSeekClientError("请输入食物描述", "config");
  }

  const previous = params.previousDrafts ?? [];
  const revising = previous.length > 0;
  const historyTurns = (params.history ?? []).slice(-6);

  const data = await postHostedAiJson(
    "/api/v1/ai/estimate",
    {
      message: trimmed,
      userMessage: trimmed,
      previousDrafts: previous.map((draft) => ({
        previousDraftId: draft.localId ?? draft.previousDraftId,
        name: draft.name,
        source: draft.source,
        matchedFoodId: draft.matchedFoodId,
        matchedReferenceCode: draft.matchedReferenceCode,
        assumption: draft.assumption,
        grams: draft.grams,
        servingGrams: draft.servingGrams,
        per100g: draft.per100g,
        suggestSaveToLibrary: draft.suggestSaveToLibrary,
      })),
      history: historyTurns,
    },
    AI_ESTIMATE_TIMEOUT_MS,
    params.signal,
    params.expectedUserId,
  );

  const payloadObj =
    data && typeof data === "object" && "result" in data && data.result && typeof data.result === "object"
      ? (data.result as Record<string, unknown>)
      : (data as Record<string, unknown>);

  const estimate = parseDeepSeekEstimateContent(JSON.stringify(payloadObj), {
    myFoods: params.myFoods,
    referenceFoods: params.referenceFoods,
    revising,
  });

  const rawWebSources =
    (payloadObj && typeof payloadObj === "object" ? payloadObj.webSources : undefined) ??
    (data && typeof data === "object" ? (data as { webSources?: unknown }).webSources : undefined);
  const parsedSources = webSourcesSchema.safeParse(rawWebSources);
  const quota = parseQuotaFromPayload(data) ?? parseQuotaFromPayload(payloadObj);

  return {
    ...estimate,
    webSources: parsedSources.success ? parsedSources.data : [],
    ...(quota ? { quota } : {}),
  };
}

const prefillDirectSchema = z.object({
  calories: nutritionNumber,
  protein: nutritionNumber,
  carbs: nutritionNumber,
  fat: nutritionNumber,
  servingGrams: nutritionNumber.nullish(),
  assumption: z.string().trim().optional().default(""),
});

/** 自定义食物表单的「AI 帮填」：请求同源后端托管网关 POST /api/v1/ai/prefill-food。 */
export async function prefillFoodWithDeepSeek(params: {
  expectedUserId?: string;
  foodName: string;
  brand?: string;
  signal?: AbortSignal;
}): Promise<{
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  servingGrams: number;
  assumption: string;
  webSources?: WebSearchSource[];
  quota?: AiQuotaInfo;
}> {
  const name = params.foodName.trim();
  if (!name) {
    throw new DeepSeekClientError("请先填写食物名称", "config");
  }
  const brand = params.brand?.trim();

  const data = await postHostedAiJson(
    "/api/v1/ai/prefill-food",
    {
      name,
      ...(brand ? { brand } : {}),
    },
    AI_PREFILL_TIMEOUT_MS,
    params.signal,
    params.expectedUserId,
  );

  const quota = parseQuotaFromPayload(data);
  const rawSources = data && typeof data === "object" ? (data as { webSources?: unknown }).webSources : undefined;
  const parsedSources = webSourcesSchema.safeParse(rawSources);
  const webSources = parsedSources.success ? parsedSources.data : undefined;

  // 兼容后端返回 { draft: {...} }、扁平 { calories, protein, ... } 或 { items: [...] }
  const candidate =
    data && typeof data === "object" && "draft" in data && data.draft && typeof data.draft === "object"
      ? (data.draft as Record<string, unknown>)
      : data;

  const direct = prefillDirectSchema.safeParse(candidate);
  if (direct.success) {
    const d = direct.data;
    return {
      calories: round1(clampNumber(d.calories, 0, 2000)),
      protein: round1(clampNumber(d.protein, 0, 200)),
      carbs: round1(clampNumber(d.carbs, 0, 200)),
      fat: round1(clampNumber(d.fat, 0, 200)),
      servingGrams: round1(clampNumber(d.servingGrams ?? 100, 1, 5000)),
      assumption: (d.assumption || "按每 100g 参考营养值估算，保存前请核对").slice(0, 140),
      ...(webSources ? { webSources } : {}),
      ...(quota ? { quota } : {}),
    };
  }

  const parsed = parseDeepSeekEstimateContent(JSON.stringify(candidate));
  const first = parsed.items[0];
  return {
    calories: first.per100g.calories,
    protein: first.per100g.protein,
    carbs: first.per100g.carbs,
    fat: first.per100g.fat,
    servingGrams: first.servingGrams,
    assumption: first.assumption,
    ...(webSources ? { webSources } : {}),
    ...(quota ? { quota } : {}),
  };
}
