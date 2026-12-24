import { z } from "zod";
import { isValidDateStr } from "./date";

export const PERIOD_FEELINGS = [
  "well",
  "cramps",
  "swelling",
  "tired",
  "irritable",
  "sweet",
] as const;
export type PeriodFeeling = (typeof PERIOD_FEELINGS)[number];

export const PERIOD_FLOWS = ["light", "medium", "heavy"] as const;
export type PeriodFlow = (typeof PERIOD_FLOWS)[number];

export const PERIOD_MIN_DATE = "1000-01-01";
export const PERIOD_NOTE_MAX_LENGTH = 500;
export const PERIOD_IMPORT_MAX_ENTRIES = 500;
export const PERIOD_IMPORT_MAX_LOGS = 5000;

export type PeriodEntryDto = {
  id: string;
  start: string;
  end: string | null;
};

export type PeriodLogDto = {
  feelings: PeriodFeeling[];
  flow: PeriodFlow | null;
  note: string;
};

export type PeriodJournalState = {
  enabled: boolean;
  revision: number;
  today: string;
  entries: PeriodEntryDto[];
  logs: Record<string, PeriodLogDto>;
};

export function isPeriodDate(value: string): boolean {
  return isValidDateStr(value) && value >= PERIOD_MIN_DATE;
}

export function normalizePeriodFeelings(feelings: readonly PeriodFeeling[]): PeriodFeeling[] {
  const chosen = new Set(feelings);
  return PERIOD_FEELINGS.filter((item) => chosen.has(item));
}

export function normalizePeriodLog(input: PeriodLogDto): PeriodLogDto {
  return {
    feelings: normalizePeriodFeelings(input.feelings),
    flow: input.flow,
    note: input.note.trim(),
  };
}

export function isPeriodLogEmpty(log: PeriodLogDto): boolean {
  return log.feelings.length === 0 && log.flow === null && log.note.length === 0;
}

export function periodEntryContainsDay(
  entry: Pick<PeriodEntryDto, "start" | "end">,
  day: string,
  today: string,
): boolean {
  return entry.start <= day && day <= (entry.end ?? today);
}

export function findPeriodEntryOnDay(
  entries: readonly PeriodEntryDto[],
  day: string,
  today: string,
): PeriodEntryDto | undefined {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (periodEntryContainsDay(entries[i], day, today)) return entries[i];
  }
  return undefined;
}

export type ValidateEntriesResult =
  | { ok: true; sorted: PeriodEntryDto[] }
  | { ok: false; error: string };

/** 校验全部经期区间：日期合法、不晚于今天、开始不晚于结束、按开始日升序互不重叠。 */
export function validatePeriodEntries(
  entries: readonly PeriodEntryDto[],
  today: string,
): ValidateEntriesResult {
  const sorted = [...entries].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
  const ids = new Set<string>();
  let previousEnd: string | null = null;
  for (const item of sorted) {
    const effectiveEnd = item.end ?? today;
    if (
      !isPeriodDate(item.start) ||
      !isPeriodDate(effectiveEnd) ||
      item.start > effectiveEnd ||
      effectiveEnd > today ||
      ids.has(item.id)
    ) {
      return { ok: false, error: "请检查起止日期，不能晚于今天，结束日不能早于开始日。" };
    }
    ids.add(item.id);
    if (previousEnd !== null && previousEnd >= item.start) {
      return { ok: false, error: "日期与已记经期重叠，请先修改原记录。" };
    }
    previousEnd = effectiveEnd;
  }
  return { ok: true, sorted };
}

export type ApplyEntryMutationResult =
  | {
      ok: true;
      entries: PeriodEntryDto[];
      logs: Record<string, PeriodLogDto>;
      updatedLogs: { date: string; log: PeriodLogDto }[];
      deletedLogDates: string[];
    }
  | { ok: false; kind: "invalid" | "not_found"; error: string };

/**
 * 新增、修改或删除一段经期，并自动清理移出经期日期上的流量；
 * 若某日清除流量后无体感且无笔记则删除该日志，否则完整保留体感和笔记。
 */
export function applyPeriodEntryMutation(
  currentEntries: readonly PeriodEntryDto[],
  currentLogs: Record<string, PeriodLogDto>,
  mutation: { kind: "upsert"; entry: PeriodEntryDto } | { kind: "delete"; id: string },
  today: string,
): ApplyEntryMutationResult {
  const exists = currentEntries.some((item) => item.id === (mutation.kind === "upsert" ? mutation.entry.id : mutation.id));
  if (mutation.kind === "delete" && !exists) {
    return { ok: false, kind: "not_found", error: "经期记录不存在。" };
  }

  const nextList = currentEntries.filter(
    (item) => item.id !== (mutation.kind === "upsert" ? mutation.entry.id : mutation.id),
  );
  if (mutation.kind === "upsert") {
    nextList.push(mutation.entry);
  }

  const validated = validatePeriodEntries(nextList, today);
  if (!validated.ok) {
    return { ok: false, kind: "invalid", error: validated.error };
  }

  const nextLogs: Record<string, PeriodLogDto> = {};
  const updatedLogs: { date: string; log: PeriodLogDto }[] = [];
  const deletedLogDates: string[] = [];

  for (const [date, raw] of Object.entries(currentLogs)) {
    const normalized = normalizePeriodLog(raw);
    if (normalized.flow !== null && !findPeriodEntryOnDay(validated.sorted, date, today)) {
      const stripped: PeriodLogDto = { ...normalized, flow: null };
      if (isPeriodLogEmpty(stripped)) {
        deletedLogDates.push(date);
      } else {
        nextLogs[date] = stripped;
        updatedLogs.push({ date, log: stripped });
      }
    } else if (!isPeriodLogEmpty(normalized)) {
      nextLogs[date] = normalized;
    }
  }

  return { ok: true, entries: validated.sorted, logs: nextLogs, updatedLogs, deletedLogDates };
}

export type ValidateLogResult =
  | { ok: true; log: PeriodLogDto; isEmpty: boolean }
  | { ok: false; error: string };

export function validatePeriodLogUpdate(
  entries: readonly PeriodEntryDto[],
  date: string,
  input: PeriodLogDto,
  today: string,
): ValidateLogResult {
  if (!isPeriodDate(date) || date > today) {
    return { ok: false, error: "业务日期无效或晚于今天。" };
  }
  const normalized = normalizePeriodLog(input);
  if (normalized.flow !== null && !findPeriodEntryOnDay(entries, date, today)) {
    return { ok: false, error: "只能在已记经期内填写流量。" };
  }
  return { ok: true, log: normalized, isEmpty: isPeriodLogEmpty(normalized) };
}

export type ValidateImportResult =
  | { ok: true; enabled: boolean; entries: PeriodEntryDto[]; logs: Record<string, PeriodLogDto> }
  | { ok: false; error: string };

export function validatePeriodImport(
  input: { enabled: boolean; entries: PeriodEntryDto[]; logs: Record<string, PeriodLogDto> },
  today: string,
): ValidateImportResult {
  const checkedEntries = validatePeriodEntries(input.entries, today);
  if (!checkedEntries.ok) {
    return checkedEntries;
  }
  const cleanLogs: Record<string, PeriodLogDto> = {};
  for (const [date, raw] of Object.entries(input.logs)) {
    const checkedLog = validatePeriodLogUpdate(checkedEntries.sorted, date, raw, today);
    if (!checkedLog.ok) {
      return checkedLog;
    }
    if (!checkedLog.isEmpty) {
      cleanLogs[date] = checkedLog.log;
    }
  }
  return {
    ok: true,
    enabled: input.enabled,
    entries: checkedEntries.sorted,
    logs: cleanLogs,
  };
}

export function periodSchemas(today: string) {
  const date = z
    .string()
    .refine((value) => isPeriodDate(value) && value <= today, "业务日期无效或晚于今天");
  const expectedRevision = z.int().nonnegative();
  const entryCore = z
    .strictObject({
      id: z.uuid().transform((value) => value.toLowerCase()),
      start: date,
      end: date.nullable(),
    })
    .refine((item) => item.end === null || item.start <= item.end, {
      message: "结束日不能早于开始日",
      path: ["end"],
    });
  const logCore = z.strictObject({
    feelings: z.array(z.enum(PERIOD_FEELINGS)).max(PERIOD_FEELINGS.length),
    flow: z.enum(PERIOD_FLOWS).nullable(),
    note: z.string().trim().max(PERIOD_NOTE_MAX_LENGTH, `笔记最多 ${PERIOD_NOTE_MAX_LENGTH} 字`),
  });

  return {
    date,
    toggle: z.strictObject({
      enabled: z.boolean(),
      expectedRevision,
    }),
    upsertEntry: z
      .strictObject({
        id: z.uuid().transform((value) => value.toLowerCase()),
        start: date,
        end: date.nullable(),
        expectedRevision,
      })
      .refine((item) => item.end === null || item.start <= item.end, {
        message: "结束日不能早于开始日",
        path: ["end"],
      }),
    deleteEntry: z.strictObject({
      expectedRevision,
    }),
    upsertLog: z.strictObject({
      feelings: z.array(z.enum(PERIOD_FEELINGS)).max(PERIOD_FEELINGS.length),
      flow: z.enum(PERIOD_FLOWS).nullable(),
      note: z.string().trim().max(PERIOD_NOTE_MAX_LENGTH, `笔记最多 ${PERIOD_NOTE_MAX_LENGTH} 字`),
      expectedRevision,
    }),
    importJournal: z
      .strictObject({
        enabled: z.boolean(),
        entries: z.array(entryCore).max(PERIOD_IMPORT_MAX_ENTRIES),
        logs: z.record(date, logCore),
        expectedRevision: z.literal(0),
      })
      .refine((value) => Object.keys(value.logs).length <= PERIOD_IMPORT_MAX_LOGS, {
        message: `单次迁移最多支持 ${PERIOD_IMPORT_MAX_LOGS} 天体感记录`,
        path: ["logs"],
      }),
  };
}
