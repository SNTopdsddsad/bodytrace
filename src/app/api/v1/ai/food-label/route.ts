/**
 * POST /api/v1/ai/food-label
 * 拍配料表 / 营养成分表自动提取每 100g 食物草稿（1~2 张图片，单张 <= 4 MiB，内存即焚零落盘）。
 */
import { matchesAiAccount } from "@/lib/ai-request-account";
import { requireSession, unauthorized } from "@/lib/api-auth";
import { LABEL_PHOTO_MAX_BYTES } from "@/lib/label-photo-image";
import { aiGatewayErrorToResponse, bindAiPermission, parseFoodLabelForUser } from "@/services/ai";

export const runtime = "nodejs";

const MULTIPART_MAX_TOTAL_BYTES = 2 * LABEL_PHOTO_MAX_BYTES + 1024 * 1024;

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session || !matchesAiAccount(request, session.user.id)) return unauthorized();
  const checkPermission = await bindAiPermission(session.user.id, session.session.id, request).catch(aiGatewayErrorToResponse);
  if (checkPermission instanceof Response) return checkPermission;

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (contentLength > MULTIPART_MAX_TOTAL_BYTES) {
    return Response.json(
      { code: "AI_IMAGE_TOO_LARGE", error: "上传图片总大小超出上限（单张不超过 4 MB）" },
      { status: 413 },
    );
  }

  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  const rawImages: (File | string)[] = [];
  let hint: string | null = null;

  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    if (!form) {
      return Response.json(
        { code: "AI_INVALID_INPUT", error: "无法解析 multipart/form-data 表单" },
        { status: 400 },
      );
    }

    for (const field of ["images", "images[]", "files", "files[]", "file", "image", "image1", "image2"]) {
      for (const entry of form.getAll(field)) {
        if (entry instanceof File && entry.size > 0) {
          rawImages.push(entry);
        }
      }
    }

    const rawHint = form.get("hint");
    if (typeof rawHint === "string") {
      hint = rawHint.trim().slice(0, 100);
    }
  } else {
    const json = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!json) {
      return Response.json(
        { code: "AI_INVALID_INPUT", error: "请通过 multipart/form-data 上传配料表图片" },
        { status: 400 },
      );
    }
    if (Array.isArray(json.images)) {
      for (const item of json.images) {
        if (typeof item === "string" && item.trim()) rawImages.push(item);
      }
    }
    if (typeof json.hint === "string") {
      hint = json.hint.trim().slice(0, 100);
    }
  }

  if (rawImages.length === 0 || rawImages.length > 2) {
    return Response.json(
      { code: "AI_INVALID_INPUT", error: "请上传 1~2 张清晰的配料表或营养成分表照片" },
      { status: 400 },
    );
  }

  try {
    const result = await parseFoodLabelForUser({
      userId: session.user.id,
      checkPermission,
      rawImages,
      hint,
    });
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return aiGatewayErrorToResponse(error);
  }
}
