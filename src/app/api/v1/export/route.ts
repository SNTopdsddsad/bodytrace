/**
 * GET /api/v1/export
 * BodyTrace Pro 专属手账数据导出端点：
 * 按当前商店环境核验 `allowDataExport` 权益，返回指定时间窗口的四大核心记录快照（饮食、身体指标、补剂打卡、力量训练）。
 */
import { getSession, invalidBody } from "@/lib/api-auth";
import { todayStr } from "@/lib/date";
import { parseExportSearchParams } from "@/lib/export";
import { EntitlementError, storeEnvironmentForRequest } from "@/services/entitlement";
import { ExportValidationError, getJournalExportData } from "@/services/export";

export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const session = await getSession();
  if (!session) {
    return Response.json({ error: "未登录" }, { status: 401, headers });
  }

  const parsed = parseExportSearchParams(new URL(request.url).searchParams, todayStr());
  if (!parsed.success) {
    const res = invalidBody(parsed.error);
    return Response.json(await res.json(), { status: 400, headers });
  }

  try {
    const environment = storeEnvironmentForRequest(request);
    const payload = await getJournalExportData(session.user.id, parsed.data, environment);
    return Response.json(payload, { headers });
  } catch (error) {
    if (error instanceof ExportValidationError) {
      return Response.json({ error: error.message }, { status: 400, headers });
    }
    if (error instanceof EntitlementError) {
      return Response.json(
        { code: error.code, error: error.message },
        { status: error.httpStatus, headers },
      );
    }
    return Response.json({ error: "暂时无法导出手账数据，请稍后重试" }, { status: 503, headers });
  }
}
