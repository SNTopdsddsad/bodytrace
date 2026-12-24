/**
 * POST /api/v1/ai/estimate
 * 云端托管多轮饮食营养估算（同时支持纯文本 JSON 与携带最多 3 张参考餐照的 multipart/form-data）。
 */
import { matchesAiAccount } from "@/lib/ai-request-account";
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { LABEL_PHOTO_MAX_BYTES } from "@/lib/label-photo-image";
import {
  aiGatewayErrorToResponse,
  bindAiPermission,
  chatTurnSchema,
  estimateJsonInputSchema,
  estimateMealForUser,
  previousDraftContextSchema,
} from "@/services/ai";
import { z } from "zod";

export const runtime = "nodejs";

const MULTIPART_MAX_TOTAL_BYTES = 3 * LABEL_PHOTO_MAX_BYTES + 1024 * 1024;

function parseJsonArrayField<T>(raw: FormDataEntryValue | null, schema: z.ZodType<T[]>): T[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const decoded = JSON.parse(raw);
    const parsed = schema.safeParse(decoded);
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session || !matchesAiAccount(request, session.user.id)) return unauthorized();
  const checkPermission = await bindAiPermission(session.user.id, session.session.id, request).catch(aiGatewayErrorToResponse);
  if (checkPermission instanceof Response) return checkPermission;

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MULTIPART_MAX_TOTAL_BYTES) {
    return Response.json(
      { code: "AI_IMAGE_TOO_LARGE", error: "上传的参考餐照体积超出上限（单张不超过 4 MB）" },
      { status: 413 },
    );
  }

  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";

  try {
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData().catch(() => null);
      if (!form) {
        return Response.json(
          { code: "AI_INVALID_INPUT", error: "无法解析 multipart/form-data 请求" },
          { status: 400 },
        );
      }

      const rawImages: File[] = [];
      for (const field of ["images", "images[]", "files", "files[]", "file", "image"]) {
        for (const entry of form.getAll(field)) {
          if (entry instanceof File && entry.size > 0) {
            rawImages.push(entry);
          }
        }
      }
      if (rawImages.length > 3) {
        return Response.json(
          { code: "AI_INVALID_INPUT", error: "单次最多上传 3 张参考餐照" },
          { status: 400 },
        );
      }

      // 支持通过 payload JSON 字段或扁平字段传参
      const rawPayload = form.get("payload");
      if (typeof rawPayload === "string" && rawPayload.trim()) {
        let decodedPayload: unknown;
        try {
          decodedPayload = JSON.parse(rawPayload);
        } catch {
          return Response.json(
            { code: "AI_INVALID_INPUT", error: "payload JSON 格式不合法" },
            { status: 400 },
          );
        }
        const parsed = estimateJsonInputSchema.safeParse(decodedPayload);
        if (!parsed.success) return invalidBody(parsed.error);
        const text = (
          parsed.data.text ??
          parsed.data.message ??
          parsed.data.userMessage ??
          parsed.data.description ??
          ""
        ).trim();
        const result = await estimateMealForUser({
          userId: session.user.id,
          checkPermission,
          text,
          rawImages,
          previousDrafts: parsed.data.previousDrafts,
          history: parsed.data.history,
        });
        return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
      }

      const rawText =
        form.get("text") ??
        form.get("message") ??
        form.get("userMessage") ??
        form.get("description") ??
        "";
      const text = typeof rawText === "string" ? rawText.slice(0, 2000).trim() : "";
      const previousDrafts = parseJsonArrayField(
        form.get("previousDrafts"),
        z.array(previousDraftContextSchema).max(20),
      );
      const history = parseJsonArrayField(
        form.get("history"),
        z.array(chatTurnSchema).max(12),
      );

      const result = await estimateMealForUser({
        userId: session.user.id,
        checkPermission,
        text,
        rawImages,
        previousDrafts,
        history,
      });
      return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
    }

    const body = await request.json().catch(() => null);
    const parsed = estimateJsonInputSchema.safeParse(body);
    if (!parsed.success) return invalidBody(parsed.error);

    const text = (
      parsed.data.text ??
      parsed.data.message ??
      parsed.data.userMessage ??
      parsed.data.description ??
      ""
    ).trim();

    const result = await estimateMealForUser({
      userId: session.user.id,
      checkPermission,
      text,
      rawImages: parsed.data.images,
      previousDrafts: parsed.data.previousDrafts,
      history: parsed.data.history,
    });
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return aiGatewayErrorToResponse(error);
  }
}
