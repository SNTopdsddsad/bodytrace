/**
 * GET /api/v1/profile  查询个人资料（未填写时返回全 null 字段）
 * PUT /api/v1/profile  保存资料 {gender, heightCm, weightKg, targetWeightKg}
 */
import { getSession, requireSession, unauthorized, invalidBody } from "@/lib/api-auth";
import { getProfile, profileSchema, upsertProfile, ProfileWeightConflict } from "@/services/profile";

export async function GET() {
  const session = await getSession();
  if (!session) return unauthorized();

  const profile = await getProfile(session.user.id);
  const resolved = profile ?? {
    gender: null,
    heightCm: null,
    weightKg: null,
    targetWeightKg: null,
    deletionRestoredAt: null,
  };
  return Response.json({
    profile: resolved,
    deletionRestoredAt: resolved.deletionRestoredAt,
  });
}

export async function PUT(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const parsed = profileSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const profile = await upsertProfile(session.user.id, parsed.data);
    const resolved = profile ?? {
      gender: null,
      heightCm: null,
      weightKg: null,
      targetWeightKg: null,
      deletionRestoredAt: null,
    };
    return Response.json({
      profile: resolved,
      deletionRestoredAt: resolved.deletionRestoredAt,
    });
  } catch (error) {
    if (error instanceof ProfileWeightConflict) return Response.json({ error: error.message }, { status: 409 });
    throw error;
  }
}
