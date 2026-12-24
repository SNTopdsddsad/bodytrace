import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { periodEntry, periodLog, periodProfile, user } from "@/db/schema";
import { todayStr } from "@/lib/date";
import {
  applyPeriodEntryMutation,
  isPeriodLogEmpty,
  normalizePeriodLog,
  validatePeriodImport,
  validatePeriodLogUpdate,
  type PeriodEntryDto,
  type PeriodJournalState,
  type PeriodLogDto,
} from "@/lib/period";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type DbLike = typeof db | Tx;

export type PeriodMutationResult =
  | { status: "ok"; state: PeriodJournalState }
  | { status: "conflict"; error: string; state: PeriodJournalState }
  | { status: "invalid"; error: string }
  | { status: "not_found"; error: string }
  | { status: "unauthorized" };

/** 与能量同步、记录清空及注销使用相同的用户行锁顺序，确保同一账号变更严格串行。 */
async function lockActiveOwner(tx: Tx, userId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.id, userId), isNull(user.deletedAt), isNull(user.deletionRequestedAt)))
    .for("update");
  return Boolean(row);
}

async function readState(executor: DbLike, userId: string, today: string): Promise<PeriodJournalState> {
  const [[profile], entryRows, logRows] = await Promise.all([
    executor
      .select({
        enabled: periodProfile.enabled,
        revision: periodProfile.revision,
      })
      .from(periodProfile)
      .where(eq(periodProfile.userId, userId)),
    executor
      .select({
        id: periodEntry.id,
        startDate: periodEntry.startDate,
        endDate: periodEntry.endDate,
      })
      .from(periodEntry)
      .where(eq(periodEntry.userId, userId))
      .orderBy(asc(periodEntry.startDate), asc(periodEntry.id)),
    executor
      .select({
        date: periodLog.date,
        feelings: periodLog.feelings,
        flow: periodLog.flow,
        note: periodLog.note,
      })
      .from(periodLog)
      .where(eq(periodLog.userId, userId))
      .orderBy(asc(periodLog.date)),
  ]);

  const entries: PeriodEntryDto[] = entryRows.map((row) => ({
    id: row.id,
    start: row.startDate,
    end: row.endDate ?? null,
  }));

  const logs: Record<string, PeriodLogDto> = {};
  for (const row of logRows) {
    const normalized = normalizePeriodLog({
      feelings: Array.isArray(row.feelings) ? row.feelings : [],
      flow: row.flow ?? null,
      note: row.note ?? "",
    });
    if (!isPeriodLogEmpty(normalized)) {
      logs[row.date] = normalized;
    }
  }

  return {
    enabled: profile?.enabled ?? false,
    revision: profile?.revision ?? 0,
    today,
    entries,
    logs,
  };
}

async function saveProfileInTx(
  tx: Tx,
  userId: string,
  enabled: boolean,
  revision: number,
  now: Date,
): Promise<void> {
  const [existing] = await tx
    .select({ userId: periodProfile.userId })
    .from(periodProfile)
    .where(eq(periodProfile.userId, userId));
  if (existing) {
    await tx
      .update(periodProfile)
      .set({ enabled, revision, updatedAt: now })
      .where(eq(periodProfile.userId, userId));
  } else {
    await tx.insert(periodProfile).values({
      userId,
      enabled,
      revision,
      updatedAt: now,
    });
  }
}

export async function getPeriodJournal(
  userId: string,
  today: string = todayStr(),
): Promise<PeriodJournalState> {
  return readState(db, userId, today);
}

export async function setPeriodEnabled(
  userId: string,
  enabled: boolean,
  expectedRevision: number,
  today: string = todayStr(),
): Promise<PeriodMutationResult> {
  return db.transaction(async (tx) => {
    if (!(await lockActiveOwner(tx, userId))) return { status: "unauthorized" };
    const current = await readState(tx, userId, today);
    if (current.revision !== expectedRevision) {
      return { status: "conflict", error: "生理期设置已更新，请核对最新状态。", state: current };
    }
    const nextRevision = current.revision + 1;
    await saveProfileInTx(tx, userId, enabled, nextRevision, new Date());
    return {
      status: "ok",
      state: { ...current, enabled, revision: nextRevision },
    };
  });
}

export async function upsertPeriodEntry(
  userId: string,
  input: { id: string; start: string; end: string | null; expectedRevision: number },
  today: string = todayStr(),
): Promise<PeriodMutationResult> {
  return db.transaction(async (tx) => {
    if (!(await lockActiveOwner(tx, userId))) return { status: "unauthorized" };
    const current = await readState(tx, userId, today);
    if (current.revision !== input.expectedRevision) {
      return { status: "conflict", error: "生理期记录已更新，请核对最新内容。", state: current };
    }
    if (!current.enabled) {
      return { status: "conflict", error: "生理期记录已关闭，请先开启后再修改。", state: current };
    }

    const entry: PeriodEntryDto = { id: input.id, start: input.start, end: input.end };
    const applied = applyPeriodEntryMutation(
      current.entries,
      current.logs,
      { kind: "upsert", entry },
      today,
    );
    if (!applied.ok) {
      return { status: "invalid", error: applied.error };
    }

    const now = new Date();
    const exists = current.entries.some((item) => item.id === entry.id);
    if (exists) {
      await tx
        .update(periodEntry)
        .set({ startDate: entry.start, endDate: entry.end, updatedAt: now })
        .where(and(eq(periodEntry.userId, userId), eq(periodEntry.id, entry.id)));
    } else {
      await tx.insert(periodEntry).values({
        userId,
        id: entry.id,
        startDate: entry.start,
        endDate: entry.end,
        createdAt: now,
        updatedAt: now,
      });
    }

    if (applied.deletedLogDates.length > 0) {
      await tx
        .delete(periodLog)
        .where(and(eq(periodLog.userId, userId), inArray(periodLog.date, applied.deletedLogDates)));
    }
    for (const item of applied.updatedLogs) {
      await tx
        .update(periodLog)
        .set({
          feelings: item.log.feelings,
          flow: item.log.flow,
          note: item.log.note,
          updatedAt: now,
        })
        .where(and(eq(periodLog.userId, userId), eq(periodLog.date, item.date)));
    }

    const nextRevision = current.revision + 1;
    await saveProfileInTx(tx, userId, current.enabled, nextRevision, now);
    return {
      status: "ok",
      state: {
        enabled: current.enabled,
        revision: nextRevision,
        today,
        entries: applied.entries,
        logs: applied.logs,
      },
    };
  });
}

export async function deletePeriodEntry(
  userId: string,
  entryId: string,
  expectedRevision: number,
  today: string = todayStr(),
): Promise<PeriodMutationResult> {
  return db.transaction(async (tx) => {
    if (!(await lockActiveOwner(tx, userId))) return { status: "unauthorized" };
    const current = await readState(tx, userId, today);
    if (current.revision !== expectedRevision) {
      return { status: "conflict", error: "生理期记录已更新，请核对最新内容。", state: current };
    }
    if (!current.enabled) {
      return { status: "conflict", error: "生理期记录已关闭，请先开启后再操作。", state: current };
    }

    const applied = applyPeriodEntryMutation(
      current.entries,
      current.logs,
      { kind: "delete", id: entryId },
      today,
    );
    if (!applied.ok) {
      return applied.kind === "not_found"
        ? { status: "not_found", error: applied.error }
        : { status: "invalid", error: applied.error };
    }

    const now = new Date();
    await tx
      .delete(periodEntry)
      .where(and(eq(periodEntry.userId, userId), eq(periodEntry.id, entryId)));

    if (applied.deletedLogDates.length > 0) {
      await tx
        .delete(periodLog)
        .where(and(eq(periodLog.userId, userId), inArray(periodLog.date, applied.deletedLogDates)));
    }
    for (const item of applied.updatedLogs) {
      await tx
        .update(periodLog)
        .set({
          feelings: item.log.feelings,
          flow: item.log.flow,
          note: item.log.note,
          updatedAt: now,
        })
        .where(and(eq(periodLog.userId, userId), eq(periodLog.date, item.date)));
    }

    const nextRevision = current.revision + 1;
    await saveProfileInTx(tx, userId, current.enabled, nextRevision, now);
    return {
      status: "ok",
      state: {
        enabled: current.enabled,
        revision: nextRevision,
        today,
        entries: applied.entries,
        logs: applied.logs,
      },
    };
  });
}

export async function upsertPeriodLog(
  userId: string,
  date: string,
  input: PeriodLogDto & { expectedRevision: number },
  today: string = todayStr(),
): Promise<PeriodMutationResult> {
  return db.transaction(async (tx) => {
    if (!(await lockActiveOwner(tx, userId))) return { status: "unauthorized" };
    const current = await readState(tx, userId, today);
    if (current.revision !== input.expectedRevision) {
      return { status: "conflict", error: "生理期记录已更新，请核对最新内容。", state: current };
    }
    if (!current.enabled) {
      return { status: "conflict", error: "生理期记录已关闭，请先开启后再记录。", state: current };
    }

    const validated = validatePeriodLogUpdate(current.entries, date, input, today);
    if (!validated.ok) {
      return { status: "invalid", error: validated.error };
    }

    const now = new Date();
    const nextLogs = { ...current.logs };
    if (validated.isEmpty) {
      await tx
        .delete(periodLog)
        .where(and(eq(periodLog.userId, userId), eq(periodLog.date, date)));
      delete nextLogs[date];
    } else {
      const [existingRow] = await tx
        .select({ date: periodLog.date })
        .from(periodLog)
        .where(and(eq(periodLog.userId, userId), eq(periodLog.date, date)));
      if (existingRow) {
        await tx
          .update(periodLog)
          .set({
            feelings: validated.log.feelings,
            flow: validated.log.flow,
            note: validated.log.note,
            updatedAt: now,
          })
          .where(and(eq(periodLog.userId, userId), eq(periodLog.date, date)));
      } else {
        await tx.insert(periodLog).values({
          userId,
          date,
          feelings: validated.log.feelings,
          flow: validated.log.flow,
          note: validated.log.note,
          updatedAt: now,
        });
      }
      nextLogs[date] = validated.log;
    }

    const nextRevision = current.revision + 1;
    await saveProfileInTx(tx, userId, current.enabled, nextRevision, now);
    return {
      status: "ok",
      state: {
        enabled: current.enabled,
        revision: nextRevision,
        today,
        entries: current.entries,
        logs: nextLogs,
      },
    };
  });
}

/** 首次升级云同步时将旧版本机生理期记录一次性迁移上云；仅云端处于初始空白状态（revision = 0）才接受。 */
export async function importPeriodJournal(
  userId: string,
  input: { enabled: boolean; entries: PeriodEntryDto[]; logs: Record<string, PeriodLogDto> },
  today: string = todayStr(),
): Promise<PeriodMutationResult> {
  return db.transaction(async (tx) => {
    if (!(await lockActiveOwner(tx, userId))) return { status: "unauthorized" };
    const current = await readState(tx, userId, today);
    if (
      current.revision !== 0 ||
      current.enabled ||
      current.entries.length > 0 ||
      Object.keys(current.logs).length > 0
    ) {
      return { status: "conflict", error: "云端已有生理期记录，已为你保留云端数据。", state: current };
    }

    const validated = validatePeriodImport(input, today);
    if (!validated.ok) {
      return { status: "invalid", error: validated.error };
    }

    const logEntries = Object.entries(validated.logs);
    if (!validated.enabled && validated.entries.length === 0 && logEntries.length === 0) {
      return { status: "ok", state: current };
    }

    const now = new Date();
    if (validated.entries.length > 0) {
      await tx.insert(periodEntry).values(
        validated.entries.map((entry) => ({
          userId,
          id: entry.id,
          startDate: entry.start,
          endDate: entry.end,
          createdAt: now,
          updatedAt: now,
        })),
      );
    }
    if (logEntries.length > 0) {
      await tx.insert(periodLog).values(
        logEntries.map(([date, log]) => ({
          userId,
          date,
          feelings: log.feelings,
          flow: log.flow,
          note: log.note,
          updatedAt: now,
        })),
      );
    }

    await saveProfileInTx(tx, userId, validated.enabled, 1, now);
    return {
      status: "ok",
      state: {
        enabled: validated.enabled,
        revision: 1,
        today,
        entries: validated.entries,
        logs: validated.logs,
      },
    };
  });
}

/**
 * 调用方已持有 user 行锁。硬删除所有经期与日志，并将开关置为关闭且递增 revision，
 * 防止清除前发出的旧写入或旧本地迁移请求复活已删除的记录。
 */
export async function clearPeriodInTx(
  tx: Tx,
  userId: string,
  now: Date = new Date(),
  options: { alwaysBumpRevision?: boolean } = {},
): Promise<{ periodEntries: number; periodLogs: number; revision: number }> {
  const [profile] = await tx
    .select({ revision: periodProfile.revision })
    .from(periodProfile)
    .where(eq(periodProfile.userId, userId));
  const [logsResult] = await tx.delete(periodLog).where(eq(periodLog.userId, userId));
  const [entriesResult] = await tx.delete(periodEntry).where(eq(periodEntry.userId, userId));
  const periodEntries = entriesResult.affectedRows;
  const periodLogs = logsResult.affectedRows;

  let revision = profile?.revision ?? 0;
  if (options.alwaysBumpRevision || profile || periodEntries > 0 || periodLogs > 0) {
    revision += 1;
    await saveProfileInTx(tx, userId, false, revision, now);
  }
  return { periodEntries, periodLogs, revision };
}

export async function erasePeriodJournal(
  userId: string,
  today: string = todayStr(),
): Promise<PeriodJournalState | null> {
  return db.transaction(async (tx) => {
    if (!(await lockActiveOwner(tx, userId))) return null;
    const { revision } = await clearPeriodInTx(tx, userId, new Date(), { alwaysBumpRevision: true });
    return {
      enabled: false,
      revision,
      today,
      entries: [],
      logs: {},
    };
  });
}
