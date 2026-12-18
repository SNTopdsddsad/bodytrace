/**
 * 饮食照片服务：照片元数据在 MySQL，文件在 COS。
 *
 * 上传顺序是“处理图片 → 传 COS → 写数据库”；确认未入库时回删刚上传的对象。
 * 提交结果未知时保留对象并核对请求编号，不能误删已提交照片。
 * 照片独立于食物记录，删除照片或清空后尽力清理 COS 对象，
 * 失败不会让已经完成的删除接口返回错误（由清理脚本兜底）。
 */
import { createHash } from "node:crypto";
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { mealEntry, mealPhoto, user } from "@/db/schema";
import { groupBuddyMeals } from "@/lib/buddy";
import {
  buildMealPhotoKeys,
  deleteMealPhotoObjects,
  getMealPhotoUrl,
  isPhotoStorageConfigured,
  PhotoStorageError,
  putMealPhotoObjects,
} from "@/lib/cos";
import { processMealPhoto, MealPhotoImageError } from "@/lib/meal-photo-image";
import type { ProcessedMealPhoto } from "@/lib/meal-photo-image";
import { MEAL_PHOTO_MAX, MEAL_PHOTO_MAX_BYTES } from "@/lib/meal-photo";
import type { MealPhotoDto, MealSlot } from "@/lib/meal-photo";
import { MEAL_ORDER, type MealType } from "@/lib/nutrition";
import { mealWriteSlotSchema } from "./meal-slot";

export type { MealPhotoDto } from "@/lib/meal-photo";

export type AddMealPhotoResult =
  | { ok: true; photo: MealPhotoDto; created: boolean }
  | {
      ok: false;
      reason: "user_not_found" | "limit" | "invalid_image" | "invalid_slot" | "storage_unconfigured" | "storage_failed" | "conflict";
      message: string;
    };

type PhotoRow = typeof mealPhoto.$inferSelect;

async function resolvePhotoUrl(key: string): Promise<string | null> {
  try {
    return await getMealPhotoUrl(key);
  } catch (error) {
    console.error("[BodyTrace] 无法生成饮食照片地址", error);
    return null;
  }
}

async function toPhotoDto(row: PhotoRow): Promise<MealPhotoDto> {
  if (row.mealType === "body") throw new Error("历史身材照无法作为餐次照片读取");
  const [url, thumbUrl] = await Promise.all([
    resolvePhotoUrl(row.objectKey),
    resolvePhotoUrl(row.thumbKey),
  ]);
  return {
    id: row.id,
    date: row.date,
    mealType: row.mealType,
    url,
    thumbUrl,
    width: row.width,
    height: row.height,
    position: row.position,
    isCover: row.isCover,
  };
}

/**
 * 每条有效照片都进入餐次列表，数量、顺序及整餐版本只取决于已保存的记录。
 */
export async function getPhotosForDay(
  userId: string,
  date: string,
): Promise<Map<MealType, MealPhotoDto[]>> {
  const result = new Map<MealType, MealPhotoDto[]>();

  const rows = await db
    .select()
    .from(mealPhoto)
    .where(and(eq(mealPhoto.userId, userId), eq(mealPhoto.date, date), inArray(mealPhoto.mealType, MEAL_ORDER), isNull(mealPhoto.deletedAt)))
    .orderBy(asc(mealPhoto.mealType), asc(mealPhoto.position));

  for (const row of rows) {
    const dto = await toPhotoDto(row);
    const list = result.get(dto.mealType) ?? [];
    list.push(dto);
    result.set(dto.mealType, list);
  }
  return result;
}

export async function deletePhotoObjectsBestEffort(keys: string[]): Promise<void> {
  try {
    await deleteMealPhotoObjects(keys);
  } catch (error) {
    console.error("[BodyTrace] 饮食照片对象清理失败，留待清理脚本处理", error);
  }
}

class PhotoAbort extends Error {
  constructor(
    readonly reason: "user_not_found" | "limit" | "conflict",
    message: string,
  ) {
    super(message);
    this.name = "PhotoAbort";
  }
}

type PhotoWriteSlot = MealSlot & {
  mealTime?: string;
  aestheticScore?: number;
  isUtility?: boolean;
  isLowQuality?: boolean;
};

function validateReplay(row: PhotoRow, slot?: PhotoWriteSlot, contentHash?: string) {
  const changedSlot = slot && (
    row.date !== slot.date || row.mealType !== slot.mealType ||
    (row.mealTime ?? null) !== (slot.mealTime ?? null)
  );
  if (changedSlot || (contentHash !== undefined && row.contentHash !== contentHash)) {
    throw new PhotoAbort("conflict", "本次上传编号已用于其他内容，请重新选择照片");
  }
  if (row.deletedAt) {
    throw new PhotoAbort("conflict", "这张照片已删除，请重新选择照片");
  }
}

async function findRequest(userId: string, requestId: string) {
  const [row] = await db.select().from(mealPhoto)
    .where(and(eq(mealPhoto.userId, userId), eq(mealPhoto.requestId, requestId)));
  return row;
}

/** 按本人请求编号核对；未落库返回 null，已删除返回 409。 */
export async function getMealPhotoRequest(userId: string, requestId: string) {
  try {
    const row = await findRequest(userId, requestId);
    if (!row || row.mealType === "body") return { ok: true, photo: null } as const;
    validateReplay(row);
    return { ok: true, photo: await toPhotoDto(row) } as const;
  } catch (error) {
    if (error instanceof PhotoAbort) {
      return { ok: false, reason: error.reason, message: error.message } as const;
    }
    throw error;
  }
}

/** 提交结果未知时先核对引用；数据库不可读则留给孤儿清理，不能误删已提交的对象。 */
async function cleanupUnusedUpload(userId: string, keys: { objectKey: string; thumbKey: string }) {
  try {
    const [stored] = await db.select({ id: mealPhoto.id }).from(mealPhoto)
      .where(and(eq(mealPhoto.userId, userId), eq(mealPhoto.objectKey, keys.objectKey)));
    if (!stored) await deletePhotoObjectsBestEffort([keys.objectKey, keys.thumbKey]);
  } catch (error) {
    console.error("[BodyTrace] 暂无法确认照片对象引用，留待清理脚本处理", error);
  }
}

export async function addMealPhoto(
  userId: string,
  slot: PhotoWriteSlot,
  file: File,
  requestId?: string,
): Promise<AddMealPhotoResult> {
  if (file.size === 0 || file.size > MEAL_PHOTO_MAX_BYTES) {
    return { ok: false, reason: "invalid_image", message: file.size === 0 ? "请选择一张照片" : "照片不能超过 8 MB" };
  }
  const parsed = mealWriteSlotSchema.safeParse(slot);
  if (!parsed.success) {
    return { ok: false, reason: "invalid_slot", message: parsed.error.issues[0].message };
  }

  const input = Buffer.from(await file.arrayBuffer());
  const contentHash = createHash("sha256").update(input).digest("hex");
  // 重放检查必须在数量限制、图片处理和 COS 上传之前，满六张也能重试成功请求。
  if (requestId) {
    const existing = await findRequest(userId, requestId);
    if (existing) {
      try {
        validateReplay(existing, slot, contentHash);
        return { ok: true, photo: await toPhotoDto(existing), created: false };
      } catch (error) {
        if (error instanceof PhotoAbort) return { ok: false, reason: error.reason, message: error.message };
        throw error;
      }
    }
  }

  const [existing] = await db.select({ value: count() }).from(mealPhoto)
    .where(and(eq(mealPhoto.userId, userId), eq(mealPhoto.date, slot.date), eq(mealPhoto.mealType, slot.mealType), isNull(mealPhoto.deletedAt)));
  if ((existing?.value ?? 0) >= MEAL_PHOTO_MAX) {
    return { ok: false, reason: "limit", message: `每餐最多 ${MEAL_PHOTO_MAX} 张照片` };
  }
  if (!isPhotoStorageConfigured()) {
    return { ok: false, reason: "storage_unconfigured", message: "照片功能尚未配置" };
  }

  let processed: ProcessedMealPhoto;
  try {
    processed = await processMealPhoto(input);
  } catch (error) {
    return {
      ok: false, reason: "invalid_image",
      message: error instanceof MealPhotoImageError ? error.message : "无法读取这张照片，请换一张再试",
    };
  }

  const keys = buildMealPhotoKeys();
  try {
    await putMealPhotoObjects(keys, processed.main, processed.thumb);
  } catch (error) {
    return {
      ok: false, reason: "storage_failed",
      message: error instanceof PhotoStorageError ? error.message : "照片上传失败，请稍后重试",
    };
  }

  let saved: { row: PhotoRow; created: boolean };
  try {
    saved = await db.transaction(async (tx) => {
      // 同一用户的上传、照片删除与清空按相同锁顺序串行；图片处理和 COS I/O 不持锁。
      const [locked] = await tx.select({ id: user.id }).from(user)
        .where(eq(user.id, userId)).for("update");
      if (!locked) throw new PhotoAbort("user_not_found", "用户不存在");
      if (requestId) {
        const [replay] = await tx.select().from(mealPhoto)
          .where(and(eq(mealPhoto.userId, userId), eq(mealPhoto.requestId, requestId))).for("update");
        if (replay) {
          validateReplay(replay, slot, contentHash);
          return { row: replay, created: false };
        }
      }
      const [aggregate] = await tx.select({
        total: count(sql`case when ${mealPhoto.deletedAt} is null then 1 end`),
        maxPosition: sql`coalesce(max(${mealPhoto.position}), -1)`.mapWith(Number),
      }).from(mealPhoto).where(and(eq(mealPhoto.userId, userId), eq(mealPhoto.date, slot.date), eq(mealPhoto.mealType, slot.mealType)));
      if ((aggregate?.total ?? 0) >= MEAL_PHOTO_MAX) {
        throw new PhotoAbort("limit", `每餐最多 ${MEAL_PHOTO_MAX} 张照片`);
      }
      const [{ id }] = await tx.insert(mealPhoto).values({
        userId, date: slot.date, mealType: slot.mealType, mealTime: slot.mealTime,
        requestId: requestId ?? null, contentHash,
        aestheticScore: slot.aestheticScore, isUtility: slot.isUtility, isLowQuality: slot.isLowQuality,
        objectKey: keys.objectKey, thumbKey: keys.thumbKey,
        mimeType: processed.mimeType, byteSize: processed.byteSize,
        width: processed.width, height: processed.height,
        position: (aggregate?.maxPosition ?? -1) + 1,
      }).$returningId();
      const [row] = await tx.select().from(mealPhoto).where(eq(mealPhoto.id, id));
      return { row, created: true };
    });
  } catch (error) {
    await cleanupUnusedUpload(userId, keys);
    if (error instanceof PhotoAbort) return { ok: false, reason: error.reason, message: error.message };
    // 唯一键竞争或 COMMIT 响应丢失：再次核对已提交的请求，不能盲目重建。
    if (requestId) {
      try {
        const replay = await findRequest(userId, requestId);
        if (replay) {
          validateReplay(replay, slot, contentHash);
          return { ok: true, photo: await toPhotoDto(replay), created: false };
        }
      } catch (replayError) {
        if (replayError instanceof PhotoAbort) return { ok: false, reason: replayError.reason, message: replayError.message };
      }
    }
    console.error("[BodyTrace] 饮食照片写库结果待核对", error);
    return { ok: false, reason: "storage_failed", message: "照片保存结果尚未确认，请重试核对" };
  }
  if (!saved.created) await cleanupUnusedUpload(userId, keys);
  // 地址生成失败不撤销已提交的照片；客户端可通过 requestId 重新读取。
  return { ok: true, photo: await toPhotoDto(saved.row), created: saved.created };
}

/** 沿用上传、删除和清空的用户锁顺序，签名放在提交之后。 */
export async function setMealPhotoCover(userId: string, photoId: string) {
  const row = await db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: user.id }).from(user)
      .where(eq(user.id, userId)).for("update");
    if (!owner) return null;
    const [photo] = await tx.select().from(mealPhoto)
      .where(and(eq(mealPhoto.id, photoId), eq(mealPhoto.userId, userId))).for("update");
    if (!photo || photo.mealType === "body") return null;
    if (photo.deletedAt) return photo;

    const slot = and(eq(mealPhoto.userId, userId), eq(mealPhoto.date, photo.date),
      eq(mealPhoto.mealType, photo.mealType), isNull(mealPhoto.deletedAt));
    let scope = slot;
    if (photo.mealType === "snack") {
      // 与看板共用两分钟跨时段归组规则，避免夜宵覆盖下午茶。
      const foods = await tx.select({ mealType: mealEntry.mealType, mealTime: mealEntry.mealTime, createdAt: mealEntry.createdAt })
        .from(mealEntry).where(and(eq(mealEntry.userId, userId), eq(mealEntry.date, photo.date), eq(mealEntry.mealType, "snack")));
      const pictures = await tx.select({ id: mealPhoto.id, mealTime: mealPhoto.mealTime, createdAt: mealPhoto.createdAt })
        .from(mealPhoto).where(slot);
      const group = groupBuddyMeals(foods, pictures.map((p) => ({ ...p, mealType: "snack" as const })))
        .find((g) => g.photos.some((p) => p.id === photoId));
      if (!group) return null;
      scope = and(slot, inArray(mealPhoto.id, group.photos.map((p) => p.id)));
    }
    await tx.update(mealPhoto).set({ isCover: false }).where(and(scope, eq(mealPhoto.isCover, true)));
    await tx.update(mealPhoto).set({ isCover: true }).where(and(scope, eq(mealPhoto.id, photoId)));
    return { ...photo, isCover: true };
  });
  if (!row) return { ok: false, status: 404, error: "照片不存在" } as const;
  if (row.deletedAt) return { ok: false, status: 409, error: "这张照片已删除，请重新选择照片" } as const;
  return { ok: true, photo: await toPhotoDto(row) } as const;
}

export async function removeMealPhoto(
  userId: string,
  photoId: string,
): Promise<string | null> {
  const row = await db.transaction(async (tx) => {
    const [owner] = await tx.select({ id: user.id }).from(user)
      .where(eq(user.id, userId)).for("update");
    if (!owner) return null;

    const [photo] = await tx
      .select()
      .from(mealPhoto)
      .where(
        and(
          eq(mealPhoto.id, photoId),
          inArray(mealPhoto.mealType, MEAL_ORDER),
          eq(mealPhoto.userId, userId),
          isNull(mealPhoto.deletedAt),
        ),
      )
      .for("update");
    if (!photo) return null;

    await tx
      .update(mealPhoto)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(mealPhoto.id, photoId),
          inArray(mealPhoto.mealType, MEAL_ORDER),
          eq(mealPhoto.userId, userId),
          isNull(mealPhoto.deletedAt),
        ),
      );
    return photo;
  });

  if (!row) return null;
  await deletePhotoObjectsBestEffort([row.objectKey, row.thumbKey]);
  return row.date;
}
