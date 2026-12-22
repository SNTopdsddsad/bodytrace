/**
 * 饮食营养估算 SSE 流式网关底层引擎：
 * 1. UTF-8 跨 TCP 分块安全的 SSE 帧解析器（使用 TextDecoder `{ stream: true }` 杜绝中文多字节截断乱码，并兼容跨分块 `\r\n` 换行）；
 * 2. OpenAI 兼容 `chat/completions` 上游流式消费者（提取 `delta.content`，识别 `[DONE]` 与流内上游报错）；
 * 3. 单遍 O(N) 栈式增量 JSON 嗅探状态机：无需等待完整 JSON 闭合，按 `name + grams` -> `per100g.calories` -> `items` 数组闭合顺序实时吐出渐进事件与单调阶段状态。
 */
import { round1 } from "./nutrition";

export type AiEstimateStreamStage =
  | "recognizing"
  | "calculating_calories"
  | "analyzing_macros"
  | "thinking_tips";

export type AiPartialHeadItem = {
  name: string;
  grams: number;
};

export type AiPartialCalorieItem = {
  name: string;
  grams: number;
  calories: number;
};

export type AiStreamErrorCode = "AI_UPSTREAM_ERROR" | "AI_PARSE_ERROR";

export type AiEstimateProgressiveEvent<TItem = unknown> =
  | { event: "stage"; data: { stage: AiEstimateStreamStage } }
  | { event: "partial_head"; data: { items: AiPartialHeadItem[] } }
  | {
      event: "partial_calories";
      data: { totalCalories: number; items: AiPartialCalorieItem[] };
    }
  | { event: "items_ready"; data: { items: TItem[] } };

export type AiEstimateSseEvent<TItem = unknown, TDone = unknown> =
  | AiEstimateProgressiveEvent<TItem>
  | { event: "done"; data: TDone }
  | { event: "error"; data: { code: AiStreamErrorCode; error: string } };

export type SseFrame = {
  event: string;
  data: string;
};

const sharedEncoder = new TextEncoder();

/** 将单个事件与载荷序列化为标准单行 JSON SSE 报文帧（`event: <name>\ndata: <json>\n\n`）。 */
export function formatSseEvent(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** 将单个 SSE 报文帧直接编码为 UTF-8 字节块供 ReadableStream 推送。 */
export function encodeSseEvent(
  event: string,
  data: unknown,
  encoder: TextEncoder = sharedEncoder,
): Uint8Array {
  return encoder.encode(formatSseEvent(event, data));
}

/**
 * UTF-8 分块安全的 SSE 报文帧解析器。
 * 支持任意字节边界切分（包含 3 字节汉字、4 字节 Emoji 以及被拆成两半的 `\r\n`）。
 */
export class SseFrameParser {
  private readonly decoder = new TextDecoder("utf-8", { fatal: false });
  private lineBuffer = "";
  private currentEvent = "";
  private dataLines: string[] = [];

  /** 喂入一段原始网络字节分块并返回本轮完整闭合的 SSE 帧列表。 */
  feedChunk(chunk: Uint8Array): SseFrame[] {
    const decoded = this.decoder.decode(chunk, { stream: true });
    return this.processText(decoded, false);
  }

  /** 直接喂入已解码的字符串分片（便于纯文本增量测试）。 */
  feedText(text: string): SseFrame[] {
    return this.processText(text, false);
  }

  /** 在流结束（EOF）时冲刷残余解码缓冲与末尾未带空行的事件帧。 */
  flush(): SseFrame[] {
    const tail = this.decoder.decode();
    return this.processText(tail, true);
  }

  private processText(incoming: string, isFinal: boolean): SseFrame[] {
    this.lineBuffer += incoming;
    const frames: SseFrame[] = [];

    // 若非流末尾且缓冲区恰好以 `\r` 结尾，暂留该 `\r` 等待下一块首字节是否为 `\n`，防止 `\r\n` 跨块拆成两次空行
    let trailingCr = "";
    if (!isFinal && this.lineBuffer.endsWith("\r")) {
      trailingCr = "\r";
      this.lineBuffer = this.lineBuffer.slice(0, -1);
    }

    const normalized = this.lineBuffer.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const parts = normalized.split("\n");
    const remainder = isFinal ? "" : (parts.pop() ?? "");
    this.lineBuffer = remainder + trailingCr;

    for (const line of parts) {
      this.consumeLine(line, frames);
    }

    if (isFinal && this.dataLines.length > 0) {
      this.dispatchCurrentFrame(frames);
    }

    return frames;
  }

  private consumeLine(line: string, frames: SseFrame[]): void {
    if (line === "") {
      if (this.dataLines.length > 0) {
        this.dispatchCurrentFrame(frames);
      } else {
        this.currentEvent = "";
      }
      return;
    }

    // 冒号开头为 SSE 心跳注释行（如 `: keep-alive`），直接忽略
    if (line.startsWith(":")) {
      return;
    }

    const colonIndex = line.indexOf(":");
    const field = colonIndex === -1 ? line : line.slice(0, colonIndex);
    let rawValue = colonIndex === -1 ? "" : line.slice(colonIndex + 1);
    if (rawValue.startsWith(" ")) {
      rawValue = rawValue.slice(1);
    }

    if (field === "event") {
      this.currentEvent = rawValue.trim();
    } else if (field === "data") {
      this.dataLines.push(rawValue);
    }
  }

  private dispatchCurrentFrame(frames: SseFrame[]): void {
    frames.push({
      event: this.currentEvent || "message",
      data: this.dataLines.join("\n"),
    });
    this.currentEvent = "";
    this.dataLines = [];
  }
}

/** 上游大模型流式传输中断或流内返回网关错误（标记是否可退回用户当日 AI 配额）。 */
export class UpstreamStreamError extends Error {
  constructor(
    message: string,
    public readonly refundable: boolean = true,
  ) {
    super(message);
    this.name = "UpstreamStreamError";
  }
}

function extractTextFromContentPart(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (
          part &&
          typeof part === "object" &&
          typeof (part as { text?: unknown }).text === "string"
        ) {
          return (part as { text: string }).text;
        }
        return "";
      })
      .join("");
  }
  return "";
}

function extractUpstreamChunkDelta(rawData: string): {
  done: boolean;
  delta: string;
} {
  const trimmed = rawData.trim();
  if (!trimmed) return { done: false, delta: "" };
  if (trimmed === "[DONE]") return { done: true, delta: "" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new UpstreamStreamError("AI 模型流式响应帧损坏，请稍后重试", true);
  }

  if (!parsed || typeof parsed !== "object") {
    return { done: false, delta: "" };
  }

  const record = parsed as Record<string, unknown>;
  if (record.error && typeof record.error === "object") {
    const errObj = record.error as { message?: unknown };
    const detail =
      typeof errObj.message === "string" && errObj.message.trim()
        ? errObj.message.trim()
        : "AI 模型网关流式生成中断，请稍后重试";
    throw new UpstreamStreamError(detail, true);
  }

  const choices = record.choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    return { done: false, delta: "" };
  }

  const first = choices[0] as {
    delta?: { content?: unknown };
    message?: { content?: unknown };
  };
  const deltaText =
    extractTextFromContentPart(first?.delta?.content) ||
    extractTextFromContentPart(first?.message?.content);
  return { done: false, delta: deltaText };
}

/**
 * 消费上游大模型 `chat/completions` 流式响应体（同时兼容标准 `text/event-stream` 与代理退化的单包 `application/json`）。
 */
export async function consumeUpstreamChatCompletionStream(
  body: ReadableStream<Uint8Array>,
  options: {
    contentType?: string | null;
    onContentDelta: (delta: string) => void | Promise<void>;
  },
): Promise<string> {
  const isPlainJson =
    typeof options.contentType === "string" &&
    options.contentType.toLowerCase().includes("application/json") &&
    !options.contentType.toLowerCase().includes("text/event-stream");

  const reader = body.getReader();
  let accumulated = "";

  if (isPlainJson) {
    const decoder = new TextDecoder("utf-8", { fatal: false });
    let rawJson = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) rawJson += decoder.decode(value, { stream: true });
      }
      rawJson += decoder.decode();
    } catch (error) {
      if (error instanceof UpstreamStreamError) throw error;
      throw new UpstreamStreamError("AI 识别服务连接中断或超时，请稍后重试", true);
    } finally {
      reader.releaseLock();
    }

    const { delta } = extractUpstreamChunkDelta(rawJson);
    if (delta) {
      accumulated += delta;
      await options.onContentDelta(delta);
    }
    return accumulated;
  }

  const parser = new SseFrameParser();
  let sawDone = false;
  let delivering = false;

  try {
    while (!sawDone) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      const frames = parser.feedChunk(value);
      for (const frame of frames) {
        const parsed = extractUpstreamChunkDelta(frame.data);
        if (parsed.delta) {
          accumulated += parsed.delta;
          delivering = true;
          await options.onContentDelta(parsed.delta);
          delivering = false;
        }
        if (parsed.done) {
          sawDone = true;
          break;
        }
      }
    }

    if (!sawDone) {
      for (const frame of parser.flush()) {
        const parsed = extractUpstreamChunkDelta(frame.data);
        if (parsed.delta) {
          accumulated += parsed.delta;
          delivering = true;
          await options.onContentDelta(parsed.delta);
          delivering = false;
        }
        if (parsed.done) break;
      }
    } else {
      await reader.cancel().catch(() => {});
    }
  } catch (error) {
    if (delivering) {
      // 消费方因授权变化而拒绝交付时停止读取，保留业务错误，不能伪装成断流。
      await reader.cancel().catch(() => {});
      throw error;
    }
    if (error instanceof UpstreamStreamError) throw error;
    throw new UpstreamStreamError("AI 识别服务连接超时或网络中断，请稍后重试", true);
  } finally {
    reader.releaseLock();
  }

  return accumulated;
}

/* ==================== 增量 JSON 流式结构嗅探器 ==================== */

type JsonStackFrame =
  | {
      kind: "object";
      currentKey: string | null;
      expectingKey: boolean;
      startOffset: number;
    }
  | {
      kind: "array";
      index: number;
      startOffset: number;
    };

type PartialItemProgress = {
  name?: string;
  grams?: number;
  caloriesPer100g?: number;
  headEmitted: boolean;
  caloriesEmitted: boolean;
};

function clampNum(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function parseFlexNumberValue(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const cleaned = trimmed
      .replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, "")
      .replace(/\s*(?:g|ml|kcal|cal|千卡|大卡|克|毫升)$/i, "");
    const num = Number(cleaned);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function isJsonWhitespace(code: number): boolean {
  return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
}

function isJsonDelimiter(ch: string): boolean {
  return (
    ch === " " ||
    ch === "\t" ||
    ch === "\n" ||
    ch === "\r" ||
    ch === "," ||
    ch === "}" ||
    ch === "]" ||
    ch === ":"
  );
}

/**
 * 解码单个已闭合的 JSON 字符串字面量（容忍个别模型在字符串内直接输出未转义控制字符）。
 */
function decodeClosedJsonString(rawLiteral: string): string {
  try {
    return JSON.parse(rawLiteral) as string;
  } catch {
    let escaped = '"';
    for (let i = 1; i < rawLiteral.length - 1; i += 1) {
      const ch = rawLiteral[i];
      const code = ch.charCodeAt(0);
      if (ch === "\\") {
        escaped += ch;
        if (i + 1 < rawLiteral.length - 1) {
          escaped += rawLiteral[i + 1];
          i += 1;
        }
      } else if (code < 0x20) {
        if (ch === "\n") escaped += "\\n";
        else if (ch === "\r") escaped += "\\r";
        else if (ch === "\t") escaped += "\\t";
      } else {
        escaped += ch;
      }
    }
    escaped += '"';
    return JSON.parse(escaped) as string;
  }
}

/** 安全解析闭合的 JSON 数组切片（容忍字符串内未转义换行符）。 */
function safeParseClosedJsonArray(rawSlice: string): unknown[] | null {
  try {
    const parsed = JSON.parse(rawSlice);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    let repaired = "";
    let inString = false;
    for (let i = 0; i < rawSlice.length; i += 1) {
      const ch = rawSlice[i];
      if (inString) {
        if (ch === "\\") {
          repaired += ch;
          if (i + 1 < rawSlice.length) {
            repaired += rawSlice[i + 1];
            i += 1;
          }
          continue;
        }
        if (ch === '"') {
          inString = false;
          repaired += ch;
          continue;
        }
        const code = ch.charCodeAt(0);
        if (code < 0x20) {
          if (ch === "\n") repaired += "\\n";
          else if (ch === "\r") repaired += "\\r";
          else if (ch === "\t") repaired += "\\t";
          continue;
        }
        repaired += ch;
      } else {
        if (ch === '"') inString = true;
        repaired += ch;
      }
    }
    try {
      const parsed = JSON.parse(repaired);
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
}

/**
 * 饮食估算 JSON 输出的增量嗅探状态机：
 * - 实时监听 `items[i].name` + `items[i].grams` -> 立即发射 `partial_head` 并推进阶段至 `calculating_calories`；
 * - 实时监听 `items[i].per100g.calories` -> 立即折算克数热量发射 `partial_calories` 并推进阶段至 `analyzing_macros`；
 * - 实时监听 `items` 数组闭合 `]` -> 在 `reply` 尚未生成完前立即归一化食物库归属并发射 `items_ready`，同时推进阶段至 `thinking_tips`。
 */
export class IncrementalMealEstimateSniffer<TNormalizedItem = unknown> {
  private readonly normalizeItemsFn: (rawItems: unknown[]) => TNormalizedItem[];
  private readonly revising: boolean;

  private rawText = "";
  private cursor = 0;
  private rootStarted = false;
  private rootClosed = false;
  private stack: JsonStackFrame[] = [];
  private itemsArrayStartOffset: number | null = null;
  private readonly partialItems: PartialItemProgress[] = [];

  /** 阶段单调序号：0=recognizing, 1=calculating_calories, 2=analyzing_macros, 3=thinking_tips */
  private stageRank = 0;
  private emittedItemsReady = false;

  constructor(options?: {
    normalizeItems?: (rawItems: unknown[]) => TNormalizedItem[];
    revising?: boolean;
  }) {
    this.normalizeItemsFn =
      options?.normalizeItems ?? ((items) => items as TNormalizedItem[]);
    this.revising = Boolean(options?.revising);
  }

  get hasEmittedItemsReady(): boolean {
    return this.emittedItemsReady;
  }

  get hasEmittedPartialHead(): boolean {
    return this.partialItems.some((item) => item.headEmitted);
  }

  get hasEmittedPartialCalories(): boolean {
    return this.partialItems.some((item) => item.caloriesEmitted);
  }

  getAccumulatedText(): string {
    return this.rawText;
  }

  /** 喂入一段新到达的模型增量文本，返回本轮触发的渐进 SSE 事件列表。 */
  feed(delta: string): AiEstimateProgressiveEvent<TNormalizedItem>[] {
    if (!delta) return [];
    this.rawText += delta;
    return this.scan(false);
  }

  /** 在上游流结束时执行最终扫描（处理处于文本最末尾的原始值 Token）。 */
  finish(): AiEstimateProgressiveEvent<TNormalizedItem>[] {
    return this.scan(true);
  }

  private advanceStageTo(
    rank: 1 | 2 | 3,
    stage: AiEstimateStreamStage,
    events: AiEstimateProgressiveEvent<TNormalizedItem>[],
  ): void {
    if (this.stageRank < rank) {
      this.stageRank = rank;
      events.push({ event: "stage", data: { stage } });
    }
  }

  private ensurePartialItem(index: number): PartialItemProgress {
    while (this.partialItems.length <= index) {
      this.partialItems.push({
        headEmitted: false,
        caloriesEmitted: false,
      });
    }
    return this.partialItems[index];
  }

  private scan(isFinal: boolean): AiEstimateProgressiveEvent<TNormalizedItem>[] {
    const events: AiEstimateProgressiveEvent<TNormalizedItem>[] = [];
    if (this.rootClosed) return events;

    if (!this.rootStarted) {
      if (!this.seekRootObjectStart(isFinal)) {
        return events;
      }
    }

    const len = this.rawText.length;

    while (this.cursor < len && !this.rootClosed) {
      while (this.cursor < len && isJsonWhitespace(this.rawText.charCodeAt(this.cursor))) {
        this.cursor += 1;
      }
      if (this.cursor >= len) break;

      const ch = this.rawText[this.cursor];

      if (ch === "{") {
        this.onOpenObject(this.cursor);
        this.cursor += 1;
        continue;
      }
      if (ch === "}") {
        this.cursor += 1;
        this.onCloseObject();
        continue;
      }
      if (ch === "[") {
        this.onOpenArray(this.cursor);
        this.cursor += 1;
        continue;
      }
      if (ch === "]") {
        this.cursor += 1;
        this.onCloseArray(this.cursor, events);
        continue;
      }
      if (ch === ":") {
        const top = this.stack[this.stack.length - 1];
        if (top && top.kind === "object") {
          top.expectingKey = false;
        }
        this.cursor += 1;
        continue;
      }
      if (ch === ",") {
        const top = this.stack[this.stack.length - 1];
        if (top) {
          if (top.kind === "object") {
            top.currentKey = null;
            top.expectingKey = true;
          } else {
            top.index += 1;
          }
        }
        this.cursor += 1;
        continue;
      }
      if (ch === '"') {
        const stringEnd = this.findStringEnd(this.cursor);
        if (stringEnd === -1) {
          // 字符串尚未闭合，保持 cursor 指向开引号等待后续分块
          break;
        }
        const literal = this.rawText.slice(this.cursor, stringEnd + 1);
        this.cursor = stringEnd + 1;
        const decoded = decodeClosedJsonString(literal);
        this.onStringToken(decoded, events);
        continue;
      }

      // 数字、布尔值或 null 等裸字面量：必须等到其后出现分隔符（或流彻底结束）才能确认完整，防止将 `200` 截断为 `2`
      let end = this.cursor;
      while (end < len && !isJsonDelimiter(this.rawText[end])) {
        end += 1;
      }
      if (end >= len && !isFinal) {
        break;
      }
      const rawPrim = this.rawText.slice(this.cursor, end);
      this.cursor = end;
      let primValue: unknown = rawPrim;
      if (rawPrim === "true") primValue = true;
      else if (rawPrim === "false") primValue = false;
      else if (rawPrim === "null") primValue = null;
      else {
        const num = Number(rawPrim);
        if (Number.isFinite(num)) primValue = num;
      }
      this.onValueToken(primValue, events);
    }

    return events;
  }

  /**
   * 跳过前导空白、Markdown ```json 围栏以及可选的 `<think>...</think>` 思考块，定位顶层 JSON `{`。
   */
  private seekRootObjectStart(isFinal: boolean): boolean {
    const len = this.rawText.length;
    while (this.cursor < len) {
      const ch = this.rawText[this.cursor];
      if (ch === "\uFEFF" || isJsonWhitespace(ch.charCodeAt(0))) {
        this.cursor += 1;
        continue;
      }

      // 防御 `<think>...</think>` 块内部包含花括号干扰顶层 JSON 识别
      if (ch === "<") {
        const rest = this.rawText.slice(this.cursor);
        if (rest.length < 6 && "<think".startsWith(rest.toLowerCase()) && !isFinal) {
          return false;
        }
        if (/^<think\b/i.test(rest)) {
          const closeMatch = rest.match(/<\/think\s*>/i);
          if (!closeMatch || closeMatch.index === undefined) {
            return false;
          }
          this.cursor += closeMatch.index + closeMatch[0].length;
          continue;
        }
      }

      if (ch === "{") {
        this.rootStarted = true;
        this.stack.push({
          kind: "object",
          currentKey: null,
          expectingKey: true,
          startOffset: this.cursor,
        });
        this.cursor += 1;
        return true;
      }

      this.cursor += 1;
    }
    return false;
  }

  private findStringEnd(startQuoteIndex: number): number {
    const len = this.rawText.length;
    let i = startQuoteIndex + 1;
    while (i < len) {
      const ch = this.rawText[i];
      if (ch === "\\") {
        if (i + 1 >= len) return -1;
        if (this.rawText[i + 1] === "u") {
          if (i + 5 >= len) return -1;
          i += 6;
          continue;
        }
        i += 2;
        continue;
      }
      if (ch === '"') {
        return i;
      }
      i += 1;
    }
    return -1;
  }

  private isInsideRootItemsArray(): boolean {
    return (
      this.stack.length >= 2 &&
      this.stack[0].kind === "object" &&
      this.stack[0].currentKey === "items" &&
      this.stack[1].kind === "array"
    );
  }

  private onOpenObject(offset: number): void {
    if (this.stack.length === 2 && this.isInsideRootItemsArray()) {
      const arrFrame = this.stack[1] as Extract<JsonStackFrame, { kind: "array" }>;
      this.ensurePartialItem(arrFrame.index);
    }
    this.stack.push({
      kind: "object",
      currentKey: null,
      expectingKey: true,
      startOffset: offset,
    });
  }

  private onCloseObject(): void {
    this.stack.pop();
    if (this.stack.length === 0) {
      this.rootClosed = true;
    }
  }

  private onOpenArray(offset: number): void {
    const top = this.stack[this.stack.length - 1];
    if (this.stack.length === 1 && top?.kind === "object" && top.currentKey === "items") {
      this.itemsArrayStartOffset = offset;
    }
    this.stack.push({
      kind: "array",
      index: 0,
      startOffset: offset,
    });
  }

  private onCloseArray(
    endOffsetExclusive: number,
    events: AiEstimateProgressiveEvent<TNormalizedItem>[],
  ): void {
    const closingRootItems =
      this.stack.length === 2 &&
      this.isInsideRootItemsArray() &&
      this.itemsArrayStartOffset !== null;
    const arrayStart = this.itemsArrayStartOffset;

    this.stack.pop();

    if (closingRootItems && arrayStart !== null && !this.emittedItemsReady) {
      const rawArraySlice = this.rawText.slice(arrayStart, endOffsetExclusive);
      const rawItems = safeParseClosedJsonArray(rawArraySlice);
      if (rawItems !== null) {
        try {
          const normalized = this.normalizeItemsFn(rawItems);
          if (normalized.length > 0 || this.revising) {
            this.emittedItemsReady = true;
            events.push({
              event: "items_ready",
              data: { items: normalized },
            });
            this.advanceStageTo(3, "thinking_tips", events);
          }
        } catch {
          // 留待完整响应闭合后由顶层 parseHostedEstimateOutput 统一抛出结构化 AI_PARSE_ERROR
        }
      }
    }
  }

  private onStringToken(
    value: string,
    events: AiEstimateProgressiveEvent<TNormalizedItem>[],
  ): void {
    const top = this.stack[this.stack.length - 1];
    if (!top) return;

    if (top.kind === "object" && top.expectingKey) {
      top.currentKey = value;
      return;
    }

    this.onValueToken(value, events);
  }

  private onValueToken(
    value: unknown,
    events: AiEstimateProgressiveEvent<TNormalizedItem>[],
  ): void {
    if (!this.isInsideRootItemsArray()) return;
    const itemsArr = this.stack[1] as Extract<JsonStackFrame, { kind: "array" }>;
    const itemIndex = itemsArr.index;

    // 路径 `root.items[k].<key>`
    if (this.stack.length === 3 && this.stack[2].kind === "object") {
      const key = this.stack[2].currentKey;
      if (key === "name" && typeof value === "string") {
        const cleanName = value
          .replace(/[\x00-\x1F\x7F]/g, "")
          .trim()
          .slice(0, 100);
        if (cleanName.length > 0) {
          const partial = this.ensurePartialItem(itemIndex);
          partial.name = cleanName;
          this.tryEmitPartialProgress(events);
        }
      } else if (key === "grams") {
        const parsedGrams = parseFlexNumberValue(value);
        if (parsedGrams !== null) {
          const partial = this.ensurePartialItem(itemIndex);
          partial.grams = round1(clampNum(parsedGrams, 1, 5000));
          this.tryEmitPartialProgress(events);
        }
      }
      return;
    }

    // 路径 `root.items[k].per100g.calories`
    if (
      this.stack.length === 4 &&
      this.stack[2].kind === "object" &&
      this.stack[2].currentKey === "per100g" &&
      this.stack[3].kind === "object" &&
      this.stack[3].currentKey === "calories"
    ) {
      const parsedCal100 = parseFlexNumberValue(value);
      if (parsedCal100 !== null) {
        const partial = this.ensurePartialItem(itemIndex);
        partial.caloriesPer100g = round1(clampNum(parsedCal100, 0, 2000));
        this.tryEmitPartialProgress(events);
      }
    }
  }

  private tryEmitPartialProgress(
    events: AiEstimateProgressiveEvent<TNormalizedItem>[],
  ): void {
    let newlyReadyHead = false;
    for (const item of this.partialItems) {
      if (!item.headEmitted && item.name !== undefined && item.grams !== undefined) {
        item.headEmitted = true;
        newlyReadyHead = true;
      }
    }

    if (newlyReadyHead) {
      const headItems: AiPartialHeadItem[] = this.partialItems
        .filter((it) => it.headEmitted)
        .map((it) => ({
          name: it.name!,
          grams: it.grams!,
        }));
      events.push({
        event: "partial_head",
        data: { items: headItems },
      });
      this.advanceStageTo(1, "calculating_calories", events);
    }

    let newlyReadyCalories = false;
    for (const item of this.partialItems) {
      if (
        item.headEmitted &&
        !item.caloriesEmitted &&
        item.caloriesPer100g !== undefined
      ) {
        item.caloriesEmitted = true;
        newlyReadyCalories = true;
      }
    }

    if (newlyReadyCalories) {
      const calorieItems: AiPartialCalorieItem[] = this.partialItems
        .filter((it) => it.caloriesEmitted)
        .map((it) => ({
          name: it.name!,
          grams: it.grams!,
          calories: round1((it.grams! * it.caloriesPer100g!) / 100),
        }));
      const totalCalories = round1(
        calorieItems.reduce((sum, it) => sum + it.calories, 0),
      );
      events.push({
        event: "partial_calories",
        data: {
          totalCalories,
          items: calorieItems,
        },
      });
      this.advanceStageTo(2, "analyzing_macros", events);
    }
  }
}
