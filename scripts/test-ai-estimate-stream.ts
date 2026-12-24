/**
 * POST /api/v1/ai/estimate/stream 流式饮食营养估算单元与契约测试。
 *
 * 覆盖范围：
 * 1. 多字节中文 UTF-8 与 Emoji 跨字节截断、`\\r\\n` 跨分块切分的 SSE 报文帧无损解析；
 * 2. 流式系统提示词字段重排（items 优先 -> name/grams -> per100g -> reply/quickReplies）与数字边界防截断；
 * 3. 单菜品与多菜品渐进事件序列（`stage` -> `partial_head` -> `partial_calories` -> `items_ready` -> `done`）、
 *    `sharp` 内存 EXIF/GPS 100% 剥离、个人库/参考库归属核验及伪造 ID 降级；
 * 4. 上游 502 / 流内网关报错自动触发 `refundAiQuotaBestEffort` 退回配额并推送 `event: error`；
 * 5. 前置同步 JSON 错误（401 未登录、403 `AI_CONSENT_REQUIRED`、413 超大图片、429 `AI_QUOTA_EXCEEDED`）与 Route Handler 响应头契约；
 * 6. 隐私与 Apple HealthKit 5.1.3 物理隔离静态源码审计。
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";
import sharp from "sharp";
import ts from "typescript";
import { z } from "zod";
import { matchesAiAccount } from "../src/lib/ai-request-account";
import {
  formatSseEvent,
  IncrementalMealEstimateSniffer,
  SseFrameParser,
  type SseFrame,
} from "../src/lib/ai-stream-parser";
import {
  LABEL_PHOTO_MAX_BYTES,
} from "../src/lib/label-photo-image";

// 为惰性 MySQL 连接池与 Better Auth 提供离线单元测试占位变量（所有用例均在纯内存环境下验证，不发起真实数据库连接）
process.env.DATABASE_URL ??=
  "mysql://unit_test:unit_test@127.0.0.1:3306/bodytrace_unit_test";
process.env.BETTER_AUTH_URL ??= "http://localhost:3000";
process.env.BETTER_AUTH_SECRET ??= "unit-test-stream-secret-32-chars!!";

type ParsedWireEvent = {
  event: string;
  data: Record<string, unknown>;
};

/** 模拟将上游 SSE 原始字节流按任意指定块大小切分（故意切碎 3 字节汉字与 4 字节 Emoji）。 */
function createChunkedByteStream(
  rawBytes: Uint8Array,
  chunkSizes: number[],
): ReadableStream<Uint8Array> {
  let offset = 0;
  let sizeIndex = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= rawBytes.byteLength) {
        controller.close();
        return;
      }
      const step = chunkSizes[sizeIndex % chunkSizes.length] ?? 3;
      sizeIndex += 1;
      const end = Math.min(rawBytes.byteLength, offset + step);
      controller.enqueue(rawBytes.subarray(offset, end));
      offset = end;
    },
  });
}

/** 将模型增量字符串数组包装为标准 OpenAI 兼容 `chat/completions` 上游 SSE 字节流。 */
function buildUpstreamOpenAiSseBytes(deltas: string[]): Uint8Array {
  const lines: string[] = [": keep-alive\r\n\r\n"];
  for (const delta of deltas) {
    const chunkPayload = {
      id: "chatcmpl-stream-test",
      object: "chat.completion.chunk",
      choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
    };
    lines.push(`data: ${JSON.stringify(chunkPayload)}\r\n\r\n`);
  }
  lines.push("data: [DONE]\r\n\r\n");
  return new TextEncoder().encode(lines.join(""));
}

/** 消费服务端输出的 `ReadableStream<Uint8Array>` 并解析全部 SSE 事件帧。 */
async function readAllWireEvents(
  stream: ReadableStream<Uint8Array>,
): Promise<ParsedWireEvent[]> {
  const parser = new SseFrameParser();
  const reader = stream.getReader();
  const rawFrames: SseFrame[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        rawFrames.push(...parser.feedChunk(value));
      }
    }
    rawFrames.push(...parser.flush());
  } finally {
    reader.releaseLock();
  }
  return rawFrames.map((frame) => ({
    event: frame.event,
    data: JSON.parse(frame.data) as Record<string, unknown>,
  }));
}

test.after(async () => {
  const globalDb = globalThis as unknown as {
    bodytraceMySqlPool?: { end?: () => Promise<void> };
  };
  if (globalDb.bodytraceMySqlPool?.end) {
    await globalDb.bodytraceMySqlPool.end().catch(() => {});
  }
});

test("SseFrameParser：逐字节与跨汉字 UTF-8 多字节截断、跨块 CRLF 切分零乱码还原", () => {
  const wireText = [
    ": keep-alive\r\n\r\n",
    'event: partial_head\r\ndata: {"items":[{"name":"番茄炒鸡蛋🥗","grams":220}]}\r\n\r\n',
    'event: stage\r\ndata: {"stage":"calculating_calories"}\r\n\r\n',
  ].join("");
  const rawBytes = new TextEncoder().encode(wireText);

  // 极端逐字节喂入（每个 3 字节汉字与 4 字节 Emoji 均被彻底拆散，且所有 \r\n 均被从中间劈开）
  const byteByByteParser = new SseFrameParser();
  const collected1: SseFrame[] = [];
  for (let i = 0; i < rawBytes.byteLength; i += 1) {
    collected1.push(...byteByByteParser.feedChunk(rawBytes.subarray(i, i + 1)));
  }
  collected1.push(...byteByByteParser.flush());

  assert.equal(collected1.length, 2);
  assert.equal(collected1[0].event, "partial_head");
  assert.equal(collected1[0].data.includes("\uFFFD"), false, "严禁出现 UTF-8 替换乱码字符");
  assert.deepEqual(JSON.parse(collected1[0].data), {
    items: [{ name: "番茄炒鸡蛋🥗", grams: 220 }],
  });
  assert.equal(collected1[1].event, "stage");
  assert.deepEqual(JSON.parse(collected1[1].data), {
    stage: "calculating_calories",
  });

  // 校验 formatSseEvent 单行 JSON 线级格式
  assert.equal(
    formatSseEvent("stage", { stage: "recognizing" }),
    'event: stage\ndata: {"stage":"recognizing"}\n\n',
  );
});

test("IncrementalMealEstimateSniffer：数字未闭合防提前截断、转义引号/思考块免疫与提示词键顺序校验", async () => {
  const aiModule = await import("../src/services/ai");
  const prompt = aiModule.buildStreamingMealEstimateSystemPrompt({
    useVision: true,
    revising: true,
  });

  const itemsIdx = prompt.indexOf('"items":[');
  const nameIdx = prompt.indexOf('"name":');
  const gramsIdx = prompt.indexOf('"grams":');
  const servingIdx = prompt.indexOf('"servingGrams":');
  const per100gIdx = prompt.indexOf('"per100g":');
  const sourceIdx = prompt.indexOf('"source":');
  const replyIdx = prompt.indexOf('"reply":');
  const quickRepliesIdx = prompt.indexOf('"quickReplies":');

  assert.ok(itemsIdx > 0, "提示词必须包含 items 顶层键");
  assert.ok(
    itemsIdx < nameIdx &&
      nameIdx < gramsIdx &&
      gramsIdx < servingIdx &&
      servingIdx < per100gIdx &&
      per100gIdx < sourceIdx &&
      sourceIdx < replyIdx &&
      replyIdx < quickRepliesIdx,
    "流式提示词 JSON Schema 必须严格按 items(name->grams->servingGrams->per100g->source...)->reply->quickReplies 排序",
  );

  const reqBody = aiModule.buildStreamingMealEstimateRequestBody({
    modelConfig: {
      model: "qwen3-vl-flash",
      hostname: "dashscope.aliyuncs.com",
      enableThinking: false,
    },
    trimmedText: "",
    imageDataUris: ["data:image/jpeg;base64,AAA"],
    personalFoods: [],
    referenceFoods: [],
    previousDrafts: [],
    history: [],
    sources: [],
  });
  assert.equal(reqBody.stream, true);
  assert.equal(reqBody.enable_thinking, false);

  const sniffer = new IncrementalMealEstimateSniffer();

  // 思考块内含伪造花括号不应误触发顶层 JSON 解析
  assert.deepEqual(sniffer.feed('<think>思考 {"items":[{"name":"干扰项","grams":99}]}</think>\n'), []);

  // 数字 `2` 尚未遇到分隔符时，绝不可提前把 `250` 误发成 `2`！
  assert.deepEqual(
    sniffer.feed('{"items":[{"name":"山姆 \\"Member\'s Mark\\" 瑞士卷 [原味]","grams":2'),
    [],
  );

  // 补齐 `50,` 后立即吐出准确的 250g partial_head + stage: calculating_calories
  const headEvents = sniffer.feed("50,");
  assert.deepEqual(headEvents, [
    {
      event: "partial_head",
      data: {
        items: [{ name: '山姆 "Member\'s Mark" 瑞士卷 [原味]', grams: 250 }],
      },
    },
    {
      event: "stage",
      data: { stage: "calculating_calories" },
    },
  ]);

  // 同样验证 calories 数字 `34` 未闭合时不抢跑，补齐 `0,` 后折算 250 * 340 / 100 = 850 kcal
  assert.deepEqual(sniffer.feed('"servingGrams":85,"per100g":{"calories":34'), []);
  const calEvents = sniffer.feed('0,"protein":7.8,"carbs":39.5,"fat":16.8},');
  assert.deepEqual(calEvents, [
    {
      event: "partial_calories",
      data: {
        totalCalories: 850,
        items: [
          {
            name: '山姆 "Member\'s Mark" 瑞士卷 [原味]',
            grams: 250,
            calories: 850,
          },
        ],
      },
    },
    {
      event: "stage",
      data: { stage: "analyzing_macros" },
    },
  ]);

  // items 数组闭合 `]` 时，在 reply 还没开始生成前立刻吐出 items_ready + stage: thinking_tips
  const readyEvents = sniffer.feed(
    '"source":"ai","matchedFoodId":null,"matchedReferenceCode":null,"assumption":"按约3块估算","suggestSaveToLibrary":true}],',
  );
  assert.equal(readyEvents.length, 2);
  assert.equal(readyEvents[0].event, "items_ready");
  assert.deepEqual(readyEvents[1], {
    event: "stage",
    data: { stage: "thinking_tips" },
  });
});

test("estimateMealStreamForUser：单菜品多字节分块流式输出、sharp EXIF 剥离与 reply 前提前推送 items_ready", async () => {
  const aiModule = await import("../src/services/ai");
  const aiConfigModule = await import("../src/services/ai-config");

  const runtime = aiConfigModule.mergeAiRuntimeConfig(null, {
    AI_VISION_API_KEY: "sk-vision-unit",
    AI_TEXT_API_KEY: "sk-text-unit",
  });

  // 构造带敏感设备 EXIF 元数据的原始照片
  const photoWithExif = await sharp({
    create: {
      width: 1200,
      height: 900,
      channels: 3,
      background: { r: 240, g: 236, b: 228 },
    },
  })
    .withExif({
      IFD0: {
        Make: "Apple",
        Model: "iPhone 17 Pro",
        Software: "SensitiveGpsExifMarker",
      },
    })
    .jpeg({ quality: 90 })
    .toBuffer();

  const beforeMeta = await sharp(photoWithExif).metadata();
  assert.ok(beforeMeta.exif, "测试原图须带 EXIF");

  let capturedUpstreamBody: Record<string, unknown> | null = null;
  let itemsReadyBeforeReplyFinished = false;
  let replyChunkYielded = false;

  const modelJson = JSON.stringify({
    items: [
      {
        name: "青菜牛肉汤面",
        grams: 350,
        servingGrams: 350,
        per100g: { calories: 130, protein: 7.2, carbs: 18.5, fat: 3.1 },
        source: "ai",
        matchedFoodId: null,
        matchedReferenceCode: null,
        assumption: "含面条、卤牛肉片、青菜与少油清汤共约350g",
        suggestSaveToLibrary: false,
      },
    ],
    reply: "这碗青菜牛肉汤面蛋白质与碳水比例均衡，少喝汤底还能进一步减少钠摄入。",
    quickReplies: ["面只吃了一半", "加了一个卤蛋"],
  });

  // 在 `items` 数组闭合点切开，验证 items_ready 在 reply 分块尚未发出前即已被下游收到
  const splitPoint = modelJson.indexOf(',"reply":');
  assert.ok(splitPoint > 0);
  const firstHalfBytes = new TextEncoder().encode(
    `data: ${JSON.stringify({
      choices: [{ delta: { content: modelJson.slice(0, splitPoint) } }],
    })}\r\n\r\n`,
  );
  const secondHalfBytes = new TextEncoder().encode(
    `data: ${JSON.stringify({
      choices: [{ delta: { content: modelJson.slice(splitPoint) } }],
    })}\r\n\r\ndata: [DONE]\r\n\r\n`,
  );

  const quotaSnapshot = {
    tier: "free" as const,
    dailyLimit: 10,
    usedToday: 2,
    remaining: 8,
  };

  let releaseSecondHalf!: () => void;
  const secondHalfGate = new Promise<void>((resolve) => {
    releaseSecondHalf = resolve;
  });

  const mockFetch: typeof fetch = async (_input, init) => {
    capturedUpstreamBody = JSON.parse(String(init?.body ?? "{}")) as Record<
      string,
      unknown
    >;
    assert.equal(
      String(init?.body ?? "").includes("user-stream-vision-1"),
      false,
      "发往上游大模型的载荷严禁包含 userId",
    );

    // 故意以 2/5/3 奇偶字节步长切碎 firstHalfBytes，打断中文 UTF-8 3 字节序列
    const subChunks: Uint8Array[] = [];
    const steps = [2, 5, 3, 7, 1];
    let pos = 0;
    let idx = 0;
    while (pos < firstHalfBytes.byteLength) {
      const step = steps[idx % steps.length];
      idx += 1;
      subChunks.push(
        firstHalfBytes.subarray(pos, Math.min(firstHalfBytes.byteLength, pos + step)),
      );
      pos += step;
    }

    const upstreamStream = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const piece of subChunks) {
          controller.enqueue(piece);
        }
        await secondHalfGate;
        replyChunkYielded = true;
        controller.enqueue(secondHalfBytes);
        controller.close();
      },
    });

    return new Response(upstreamStream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream; charset=utf-8" },
    });
  };

  const sseStream = await aiModule.estimateMealStreamForUser({
    userId: "user-stream-vision-1",
    text: "",
    rawImages: [photoWithExif],
    fetchImpl: mockFetch,
    deps: {
      getRuntimeConfig: async () => runtime,
      hasAiConsent: async () => true,
      resolveUserEntitlement: async () => ({ isPro: false }),
      reserveAiQuota: async () => quotaSnapshot,
      refundAiQuotaBestEffort: async () => {},
      listFoods: async () => [],
      searchFoodReference: async () => [],
    },
  });

  const reader = sseStream.getReader();
  const parser = new SseFrameParser();
  const events: ParsedWireEvent[] = [];

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        for (const frame of parser.feedChunk(value)) {
          const parsedEv: ParsedWireEvent = {
            event: frame.event,
            data: JSON.parse(frame.data) as Record<string, unknown>,
          };
          events.push(parsedEv);
          if (parsedEv.event === "items_ready") {
            itemsReadyBeforeReplyFinished = !replyChunkYielded;
            releaseSecondHalf();
          }
        }
      }
    }
    for (const frame of parser.flush()) {
      events.push({
        event: frame.event,
        data: JSON.parse(frame.data) as Record<string, unknown>,
      });
    }
  } finally {
    reader.releaseLock();
  }

  assert.equal(
    itemsReadyBeforeReplyFinished,
    true,
    "items_ready 必须在上游尚未发送 reply 字段前即刻实时推送",
  );

  // 校验上游收到的图片已 100% 剥离 EXIF
  assert.ok(capturedUpstreamBody);
  const messages = (capturedUpstreamBody as { messages: Array<{ content: unknown }> })
    .messages;
  const userParts = messages[1].content as Array<{
    type: string;
    image_url?: { url: string };
  }>;
  const sentDataUri = userParts[1]?.image_url?.url ?? "";
  assert.ok(sentDataUri.startsWith("data:image/jpeg;base64,"));
  const sentBuffer = Buffer.from(
    sentDataUri.replace(/^data:image\/jpeg;base64,/, ""),
    "base64",
  );
  const sentMeta = await sharp(sentBuffer).metadata();
  assert.equal(sentMeta.exif, undefined, "发往大模型的内存重编码 JPEG 必须零 EXIF 残留");

  assert.deepEqual(
    events.map((e) => e.event),
    [
      "stage",
      "partial_head",
      "stage",
      "partial_calories",
      "stage",
      "items_ready",
      "stage",
      "done",
    ],
  );
  assert.deepEqual(events[0].data, { stage: "recognizing" });
  assert.deepEqual(events[1].data, {
    items: [{ name: "青菜牛肉汤面", grams: 350 }],
  });
  assert.deepEqual(events[2].data, { stage: "calculating_calories" });
  assert.deepEqual(events[3].data, {
    totalCalories: 455,
    items: [{ name: "青菜牛肉汤面", grams: 350, calories: 455 }],
  });
  assert.deepEqual(events[4].data, { stage: "analyzing_macros" });
  assert.equal((events[5].data.items as unknown[]).length, 1);
  assert.deepEqual(events[6].data, { stage: "thinking_tips" });
  assert.equal(
    events[7].data.reply,
    "这碗青菜牛肉汤面蛋白质与碳水比例均衡，少喝汤底还能进一步减少钠摄入。",
  );
  assert.equal(events[7].data.visionUsed, true);
  assert.deepEqual(events[7].data.quota, quotaSnapshot);
});

test("estimateMealStreamForUser：多菜品渐进累加、单调阶段不回退、食物库核验与伪造 foodId 防御", async () => {
  const aiModule = await import("../src/services/ai");
  const aiConfigModule = await import("../src/services/ai-config");

  const runtime = aiConfigModule.mergeAiRuntimeConfig(null, {
    AI_TEXT_API_KEY: "sk-text-unit",
  });

  const multiDishJson = JSON.stringify({
    items: [
      {
        name: "熟米饭",
        grams: 150,
        servingGrams: 150,
        per100g: { calories: 116, protein: 2.6, carbs: 25.9, fat: 0.3 },
        source: "personal",
        matchedFoodId: "food-personal-rice",
        matchedReferenceCode: null,
        assumption: "半碗熟白米饭约150g",
        suggestSaveToLibrary: true,
      },
      {
        name: "鸡蛋",
        grams: 100,
        servingGrams: 50,
        per100g: { calories: 144, protein: 13.3, carbs: 2.8, fat: 8.8 },
        source: "reference",
        matchedFoodId: null,
        matchedReferenceCode: "08-1-101",
        assumption: "2颗水煮蛋约100g",
        suggestSaveToLibrary: false,
      },
      {
        name: "清炒上海青",
        grams: 180,
        servingGrams: 180,
        per100g: { calories: 55, protein: 1.8, carbs: 3.2, fat: 4.0 },
        source: "personal",
        matchedFoodId: "forged-non-existent-id",
        matchedReferenceCode: null,
        assumption: "家常少油清炒约180g",
        suggestSaveToLibrary: false,
      },
    ],
    reply: "本餐包含主食、优质蛋白与绿叶蔬菜，营养搭配很扎实。",
    quickReplies: ["米饭吃了一整碗", "只有1个鸡蛋"],
  });

  // 按每 11 个字符切为多个 SSE delta，再用 3/4/5 字节流二次切碎
  const deltas: string[] = [];
  for (let i = 0; i < multiDishJson.length; i += 11) {
    deltas.push(multiDishJson.slice(i, i + 11));
  }
  const sseBytes = buildUpstreamOpenAiSseBytes(deltas);

  const stream = await aiModule.estimateMealStreamForUser({
    userId: "user-multi-1",
    text: "午饭吃了熟米饭、2个鸡蛋和清炒上海青",
    fetchImpl: async () =>
      new Response(createChunkedByteStream(sseBytes, [3, 4, 5, 2, 7]), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    deps: {
      getRuntimeConfig: async () => runtime,
      hasAiConsent: async () => true,
      resolveUserEntitlement: async () => ({ isPro: false }),
      reserveAiQuota: async () => ({
        tier: "free",
        dailyLimit: 20,
        usedToday: 5,
        remaining: 15,
      }),
      refundAiQuotaBestEffort: async () => {},
      listFoods: async () => [
        {
          id: "food-personal-rice",
          name: "熟米饭",
          brand: null,
          calories: 116,
          protein: 2.6,
          carbs: 25.9,
          fat: 0.3,
          servingGrams: 150,
        },
      ],
      searchFoodReference: async () => [
        {
          foodCode: "08-1-101",
          name: "鸡蛋（代表值）",
          calories: 144,
          protein: 13.3,
          carbs: 2.8,
          fat: 8.8,
        },
      ],
    },
  });

  const events = await readAllWireEvents(stream);

  const stages = events
    .filter((e) => e.event === "stage")
    .map((e) => (e.data as { stage: string }).stage);
  assert.deepEqual(stages, [
    "recognizing",
    "calculating_calories",
    "analyzing_macros",
    "thinking_tips",
  ]);

  const headEvents = events.filter((e) => e.event === "partial_head");
  assert.equal(headEvents.length, 3);
  assert.equal((headEvents[0].data.items as unknown[]).length, 1);
  assert.equal((headEvents[1].data.items as unknown[]).length, 2);
  assert.equal((headEvents[2].data.items as unknown[]).length, 3);

  const calorieEvents = events.filter((e) => e.event === "partial_calories");
  assert.equal(calorieEvents.length, 3);
  // 150*116/100 = 174; + 100*144/100 = 318; + 180*55/100 (99) = 417
  assert.equal(calorieEvents[0].data.totalCalories, 174);
  assert.equal(calorieEvents[1].data.totalCalories, 318);
  assert.equal(calorieEvents[2].data.totalCalories, 417);

  const itemsReady = events.find((e) => e.event === "items_ready");
  assert.ok(itemsReady);
  const readyItems = itemsReady.data.items as Array<Record<string, unknown>>;
  assert.equal(readyItems.length, 3);
  assert.equal(readyItems[0].source, "personal");
  assert.equal(readyItems[0].matchedFoodId, "food-personal-rice");
  assert.equal(readyItems[0].suggestSaveToLibrary, false, "命中个人库的条目 suggestSaveToLibrary 须置为 false");
  assert.equal(readyItems[1].source, "reference");
  assert.equal(readyItems[1].matchedReferenceCode, "08-1-101");
  assert.equal(readyItems[1].name, "鸡蛋（代表值）");
  assert.equal(readyItems[2].source, "ai", "伪造的 matchedFoodId 必须安全降级为 ai");
  assert.equal(readyItems[2].matchedFoodId, null);

  const doneEvent = events.find((e) => e.event === "done");
  assert.ok(doneEvent);
  assert.deepEqual(doneEvent.data.items, readyItems);
});

test("estimateMealStreamForUser：上游 502 自动退回配额并推送 AI_UPSTREAM_ERROR，非法 JSON 推送 AI_PARSE_ERROR", async () => {
  const aiModule = await import("../src/services/ai");
  const aiConfigModule = await import("../src/services/ai-config");

  const runtime = aiConfigModule.mergeAiRuntimeConfig(null, {
    AI_TEXT_API_KEY: "sk-text-unit",
  });

  const refundedCalls: Array<{ userId: string; kind: string }> = [];

  const badGatewayStream = await aiModule.estimateMealStreamForUser({
    userId: "user-refund-502",
    text: "一碗阳春面",
    fetchImpl: async () => new Response("Bad Gateway", { status: 502 }),
    deps: {
      getRuntimeConfig: async () => runtime,
      hasAiConsent: async () => true,
      resolveUserEntitlement: async () => ({ isPro: false }),
      reserveAiQuota: async () => ({
        tier: "free",
        dailyLimit: 20,
        usedToday: 1,
        remaining: 19,
      }),
      refundAiQuotaBestEffort: async (userId, kind) => {
        refundedCalls.push({ userId, kind });
      },
      listFoods: async () => [],
      searchFoodReference: async () => [],
    },
  });

  const errorEvents = await readAllWireEvents(badGatewayStream);
  assert.deepEqual(refundedCalls, [{ userId: "user-refund-502", kind: "text" }]);
  assert.equal(errorEvents.length, 2);
  assert.deepEqual(errorEvents[0], {
    event: "stage",
    data: { stage: "recognizing" },
  });
  assert.equal(errorEvents[1].event, "error");
  assert.equal(errorEvents[1].data.code, "AI_UPSTREAM_ERROR");
  assert.match(String(errorEvents[1].data.error), /HTTP 502/);
  assert.match(String(errorEvents[1].data.error), /未扣减额度/);

  // 测试模型返回无法解析的非 JSON 内容 -> 推送 AI_PARSE_ERROR 且不误退配额
  let parseErrorRefunded = false;
  const brokenJsonBytes = buildUpstreamOpenAiSseBytes(["抱歉，我无法输出JSON格式"]);
  const parseErrStream = await aiModule.estimateMealStreamForUser({
    userId: "user-parse-err",
    text: "测试异常文本",
    fetchImpl: async () =>
      new Response(createChunkedByteStream(brokenJsonBytes, [8]), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
    deps: {
      getRuntimeConfig: async () => runtime,
      hasAiConsent: async () => true,
      resolveUserEntitlement: async () => ({ isPro: false }),
      reserveAiQuota: async () => ({
        tier: "free",
        dailyLimit: 20,
        usedToday: 2,
        remaining: 18,
      }),
      refundAiQuotaBestEffort: async () => {
        parseErrorRefunded = true;
      },
      listFoods: async () => [],
      searchFoodReference: async () => [],
    },
  });

  const parseErrEvents = await readAllWireEvents(parseErrStream);
  assert.equal(parseErrorRefunded, false);
  const terminalErr = parseErrEvents[parseErrEvents.length - 1];
  assert.equal(terminalErr.event, "error");
  assert.equal(terminalErr.data.code, "AI_PARSE_ERROR");
});

test("前置同步 HTTP JSON 错误（401 / 403 知情同意 / 413 超限 / 429 配额耗尽）与 Route Handler 完整响应头契约", async () => {
  const aiModule = await import("../src/services/ai");
  const aiQuotaModule = await import("../src/services/ai-quota");
  const aiConfigModule = await import("../src/services/ai-config");

  const runtime = aiConfigModule.mergeAiRuntimeConfig(null, {
    AI_TEXT_API_KEY: "sk-text-unit",
    AI_VISION_API_KEY: "sk-vision-unit",
  });

  // 1) 未授权 AI 知情同意 -> 在流启动前同步抛出 403 AI_CONSENT_REQUIRED
  let quotaReservedWhenNoConsent = false;
  await assert.rejects(
    () =>
      aiModule.estimateMealStreamForUser({
        userId: "user-no-consent",
        text: "一杯美式咖啡",
        deps: {
          getRuntimeConfig: async () => runtime,
          hasAiConsent: async () => false,
          resolveUserEntitlement: async () => ({ isPro: false }),
          reserveAiQuota: async () => {
            quotaReservedWhenNoConsent = true;
            throw new Error("未同意隐私告知前严禁扣减配额");
          },
          refundAiQuotaBestEffort: async () => {},
          listFoods: async () => [],
          searchFoodReference: async () => [],
        },
      }),
    (err: unknown) => {
      assert.ok(err instanceof aiModule.AiGatewayError);
      assert.equal(err.code, "AI_CONSENT_REQUIRED");
      assert.equal(err.httpStatus, 403);
      return true;
    },
  );
  assert.equal(quotaReservedWhenNoConsent, false);

  // 2) 日配额耗尽 -> 在流启动前同步抛出 429 AI_QUOTA_EXCEEDED，并携带 quota 快照
  let upstreamCalledWhenQuotaExceeded = false;
  let quotaErrorResponse: Response | null = null;
  try {
    await aiModule.estimateMealStreamForUser({
      userId: "user-quota-full",
      text: "一份鸡胸肉沙拉",
      fetchImpl: async () => {
        upstreamCalledWhenQuotaExceeded = true;
        return new Response("should not be called", { status: 200 });
      },
      deps: {
        getRuntimeConfig: async () => runtime,
        hasAiConsent: async () => true,
        resolveUserEntitlement: async () => ({ isPro: false }),
        reserveAiQuota: async () => {
          throw new aiQuotaModule.AiQuotaExceededError("text", {
            tier: "free",
            dailyLimit: 20,
            usedToday: 20,
            remaining: 0,
          });
        },
        refundAiQuotaBestEffort: async () => {},
        listFoods: async () => [],
        searchFoodReference: async () => [],
      },
    });
    assert.fail("配额耗尽时必须同步拒绝");
  } catch (err) {
    quotaErrorResponse = aiModule.aiGatewayErrorToResponse(err);
  }
  assert.equal(upstreamCalledWhenQuotaExceeded, false);
  assert.ok(quotaErrorResponse);
  assert.equal(quotaErrorResponse.status, 429);
  assert.deepEqual(await quotaErrorResponse.json(), {
    code: "AI_QUOTA_EXCEEDED",
    error: "今日免费文本估算次数已用完（20/20），明日 00:00 自动恢复，您仍可手动填写",
    quota: {
      tier: "free",
      dailyLimit: 20,
      usedToday: 20,
      remaining: 0,
    },
  });

  // 3) 加载真实 Route Handler (`src/app/api/v1/ai/estimate/stream/route.ts`) 验证 HTTP 鉴权、JSON/Multipart 与 SSE 响应头
  function loadRoute(options: {
    loggedIn: boolean;
    onEstimateStream?: (args: Record<string, unknown>) => Promise<ReadableStream<Uint8Array>>;
  }): { POST: (req: Request) => Promise<Response> } {
    const transpile = (relPath: string) =>
      ts.transpileModule(
        readFileSync(new URL(relPath, import.meta.url), "utf8"),
        {
          compilerOptions: {
            module: ts.ModuleKind.CommonJS,
            target: ts.ScriptTarget.ES2022,
          },
        },
      ).outputText;

    const apiAuthExports: Record<string, unknown> = {};
    vm.runInNewContext(transpile("../src/lib/api-auth.ts"), {
      exports: apiAuthExports,
      Response,
      URL,
      process: { env: { BETTER_AUTH_URL: "http://localhost:3001" } },
      require: (name: string) => {
        if (name === "react") return { cache: (fn: unknown) => fn };
        if (name === "next/headers") return { headers: async () => new Headers() };
        if (name === "@/lib/auth") {
          return {
            auth: {
              api: {
                getSession: async () =>
                  options.loggedIn ? { user: { id: "user-route-1" }, session: { id: "session-route-1" } } : null,
              },
            },
          };
        }
        throw new Error(`Unexpected dependency in api-auth: ${name}`);
      },
    });

    const routeExports: Record<string, unknown> = {};
    vm.runInNewContext(
      transpile("../src/app/api/v1/ai/estimate/stream/route.ts"),
      {
        exports: routeExports,
        Response,
        File,
        require: (name: string) => {
          if (name === "zod") return { z };
          if (name === "@/lib/api-auth") return apiAuthExports;
          if (name === "@/lib/ai-request-account") return { matchesAiAccount };
          if (name === "@/lib/label-photo-image") return { LABEL_PHOTO_MAX_BYTES };
          if (name === "@/services/ai") {
            return {
              aiGatewayErrorToResponse: aiModule.aiGatewayErrorToResponse,
              bindAiPermission: async () => async () => {},
              chatTurnSchema: aiModule.chatTurnSchema,
              estimateJsonInputSchema: aiModule.estimateJsonInputSchema,
              previousDraftContextSchema: aiModule.previousDraftContextSchema,
              estimateMealStreamForUser: async (args: Record<string, unknown>) => {
                if (options.onEstimateStream) {
                  return options.onEstimateStream(args);
                }
                throw new Error("onEstimateStream not configured");
              },
            };
          }
          throw new Error(`Unexpected dependency in stream route: ${name}`);
        },
      },
    );

    return routeExports as { POST: (req: Request) => Promise<Response> };
  }

  // 未登录 -> 401 JSON
  const unauthRoute = loadRoute({ loggedIn: false });
  const unauthRes = await unauthRoute.POST(
    new Request("http://localhost:3001/api/v1/ai/estimate/stream", {
      method: "POST",
      headers: {
        Origin: "http://localhost:3001",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ message: "一碗牛肉面" }),
    }),
  );
  assert.equal(unauthRes.status, 401);

  // Content-Length 超出总上限 -> 413 JSON
  const authedRoute = loadRoute({
    loggedIn: true,
    onEstimateStream: async (args) => {
      const encoder = new TextEncoder();
      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encoder.encode(
              formatSseEvent("stage", { stage: "recognizing" }) +
                formatSseEvent("done", {
                  reply: `收到：${String(args.text)}`,
                  items: [],
                  quickReplies: [],
                  webSources: [],
                  sources: [],
                  searchWarning: null,
                  webSearchUsed: false,
                  visionUsed: Array.isArray(args.rawImages) && args.rawImages.length > 0,
                  quota: { tier: "free", dailyLimit: 20, usedToday: 1, remaining: 19 },
                }),
            ),
          );
          controller.close();
        },
      });
    },
  });

  const oversizeRes = await authedRoute.POST(
    new Request("http://localhost:3001/api/v1/ai/estimate/stream", {
      method: "POST",
      headers: {
        Origin: "http://localhost:3001",
        "Content-Type": "application/json",
        "Content-Length": String(4 * LABEL_PHOTO_MAX_BYTES),
      },
      body: JSON.stringify({ message: "超限请求" }),
    }),
  );
  assert.equal(oversizeRes.status, 413);
  assert.equal((await oversizeRes.json()).code, "AI_IMAGE_TOO_LARGE");

  // multipart/form-data 超过 3 张图片 -> 400 JSON
  const fourFilesForm = new FormData();
  for (let i = 0; i < 4; i += 1) {
    fourFilesForm.append(
      "images",
      new File([new Uint8Array([1, 2, 3])], `meal_${i}.jpg`, { type: "image/jpeg" }),
    );
  }
  const tooManyFilesRes = await authedRoute.POST(
    new Request("http://localhost:3001/api/v1/ai/estimate/stream", {
      method: "POST",
      headers: { Origin: "http://localhost:3001" },
      body: fourFilesForm,
    }),
  );
  assert.equal(tooManyFilesRes.status, 400);
  assert.equal((await tooManyFilesRes.json()).code, "AI_INVALID_INPUT");

  // 正常 multipart/form-data (携带 2 张餐照 + 文本) -> 200 text/event-stream 及完整 SSE 响应头
  const validForm = new FormData();
  validForm.append("message", "半瓶无糖乌龙茶");
  validForm.append(
    "images",
    new File([new Uint8Array([0xff, 0xd8, 0xff])], "meal_1.jpg", { type: "image/jpeg" }),
  );
  validForm.append(
    "images",
    new File([new Uint8Array([0xff, 0xd8, 0xff])], "meal_2.jpg", { type: "image/jpeg" }),
  );
  const sseRes = await authedRoute.POST(
    new Request("http://localhost:3001/api/v1/ai/estimate/stream", {
      method: "POST",
      headers: { Origin: "http://localhost:3001" },
      body: validForm,
    }),
  );

  assert.equal(sseRes.status, 200);
  assert.equal(
    sseRes.headers.get("content-type"),
    "text/event-stream; charset=utf-8",
  );
  assert.equal(
    sseRes.headers.get("cache-control"),
    "private, no-store, no-cache, no-transform",
  );
  assert.equal(sseRes.headers.get("connection"), "keep-alive");
  assert.equal(sseRes.headers.get("x-accel-buffering"), "no");
  assert.ok(sseRes.body);
  const routeEvents = await readAllWireEvents(sseRes.body);
  assert.equal(routeEvents[0].event, "stage");
  assert.equal(routeEvents[1].event, "done");
  assert.equal(routeEvents[1].data.reply, "收到：半瓶无糖乌龙茶");
  assert.equal(routeEvents[1].data.visionUsed, true);
});

test("隐私与 Apple HealthKit 5.1.3 物理隔离审计：流式模块零健康数据导入且 finally 强制擦除内存图像", () => {
  const stripComments = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");

  for (const relPath of [
    "../src/lib/ai-stream-parser.ts",
    "../src/services/ai.ts",
    "../src/app/api/v1/ai/estimate/stream/route.ts",
  ]) {
    const code = stripComments(
      readFileSync(new URL(relPath, import.meta.url), "utf8"),
    );
    for (const forbidden of [
      /from\s+["'][^"']*energy[^"']*["']/,
      /from\s+["'][^"']*measurements[^"']*["']/,
      /from\s+["'][^"']*profile[^"']*["']/,
      /from\s+["'][^"']*cos["']/,
      /from\s+["']node:fs["']/,
      /\.withMetadata\s*\(/,
    ]) {
      assert.equal(
        forbidden.test(code),
        false,
        `${relPath} 严禁匹配隐私违规导入或落盘模式: ${forbidden}`,
      );
    }
  }

  const aiServiceCode = stripComments(
    readFileSync(new URL("../src/services/ai.ts", import.meta.url), "utf8"),
  );
  const finallyClears = aiServiceCode.match(/finally\s*\{[\s\S]*?sanitizedImages\.length\s*=\s*0/g);
  assert.ok(
    (finallyClears?.length ?? 0) >= 3,
    "parseFoodLabelForUser、estimateMealForUser 与 estimateMealStreamForUser 均须在 finally 中清空 sanitizedImages",
  );
});
