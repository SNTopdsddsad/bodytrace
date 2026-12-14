/**
 * GET /api/v1/foods/reference?q=关键词
 * 搜索公共食物参考库（《中国食物成分表》+ 精选 + 社区已审核条目，支持多词与别名相关性排序）。
 */
import { getSession, unauthorized } from "@/lib/api-auth";
import { searchFoodReference } from "@/services/foods";

const REFERENCE_CACHE_HEADERS = {
  "Cache-Control": "private, max-age=300",
};

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return unauthorized();

  const params = new URL(request.url).searchParams;
  const q = params.get("q")?.trim() ?? "";
  if (q === "") {
    return Response.json({ foods: [] }, { headers: REFERENCE_CACHE_HEADERS });
  }

  const rawLimit = Number(params.get("limit") ?? 20);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(50, Math.trunc(rawLimit))) : 20;

  return Response.json(
    { foods: await searchFoodReference(q, limit) },
    { headers: REFERENCE_CACHE_HEADERS },
  );
}
