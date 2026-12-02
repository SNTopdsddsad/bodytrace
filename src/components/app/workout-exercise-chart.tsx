"use client";

import { useMemo, useState } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { shiftDate } from "@/lib/date";
import {
  formatKg,
  formatSetsCompact,
  formatVolumeKg,
  type WorkoutLogEntry,
} from "@/lib/workouts";

type MetricMode = "volume" | "maxWeight";
type RangeMode = "recent10" | "days90" | "all";

export function WorkoutExerciseChart({
  exerciseName,
  historyDesc,
  today,
}: {
  exerciseName: string;
  historyDesc: WorkoutLogEntry[];
  today: string;
}) {
  const [metric, setMetric] = useState<MetricMode>("volume");
  const [range, setRange] = useState<RangeMode>("recent10");

  const points = useMemo(() => {
    const asc = [...historyDesc].reverse();
    let sliced = asc;
    if (range === "recent10") {
      sliced = asc.slice(-10);
    } else if (range === "days90") {
      const cutoff = shiftDate(today, -89);
      sliced = asc.filter((item) => item.date >= cutoff);
    }
    return sliced.map((item) => ({
      date: item.date,
      label: item.date.slice(5),
      totalVolumeKg: item.totalVolumeKg,
      maxWeightKg: item.maxWeightKg,
      setCount: item.setCount,
      setsText: formatSetsCompact(item.sets),
      isPr: metric === "volume" ? item.comparison.isVolumePr : item.comparison.isMaxWeightPr,
    }));
  }, [historyDesc, range, today, metric]);

  const metricLabel = metric === "volume" ? "单次总容量" : "最大重量";
  const dataKey = metric === "volume" ? "totalVolumeKg" : "maxWeightKg";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          className="inline-flex rounded-xl border bg-background p-1 text-xs"
          role="group"
          aria-label="切换统计指标"
        >
          <button
            type="button"
            aria-pressed={metric === "volume"}
            onClick={() => setMetric("volume")}
            className={`rounded-lg px-3 py-1.5 font-medium transition-colors ${
              metric === "volume"
                ? "bg-primary text-primary-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            单次总容量
          </button>
          <button
            type="button"
            aria-pressed={metric === "maxWeight"}
            onClick={() => setMetric("maxWeight")}
            className={`rounded-lg px-3 py-1.5 font-medium transition-colors ${
              metric === "maxWeight"
                ? "bg-primary text-primary-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            最大重量
          </button>
        </div>

        <div
          className="inline-flex rounded-xl border bg-background p-1 text-xs"
          role="group"
          aria-label="切换时间范围"
        >
          {(
            [
              { id: "recent10", label: "近 10 次" },
              { id: "days90", label: "近 90 天" },
              { id: "all", label: "全部" },
            ] as const
          ).map((item) => (
            <button
              key={item.id}
              type="button"
              aria-pressed={range === item.id}
              onClick={() => setRange(item.id)}
              className={`rounded-lg px-2.5 py-1.5 font-medium transition-colors ${
                range === item.id
                  ? "bg-secondary text-secondary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {points.length === 0 ? (
        <div className="flex h-56 flex-col items-center justify-center rounded-2xl border border-dashed bg-muted/25 px-4 text-center">
          <p className="text-sm font-medium">当前范围内还没有打卡记录</p>
          <p className="mt-1 text-xs text-muted-foreground">
            可以切换「全部」查看历史，或回到训练打卡页记录一次「{exerciseName}」。
          </p>
        </div>
      ) : points.length === 1 ? (
        <div className="flex h-56 flex-col items-center justify-center rounded-2xl border border-dashed bg-muted/25 px-4 text-center">
          <p className="font-mono text-2xl font-bold tabular-nums text-foreground">
            {metric === "volume"
              ? `${formatVolumeKg(points[0].totalVolumeKg)} kg`
              : `${formatKg(points[0].maxWeightKg)} kg`}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            基准日期 {points[0].date} · {points[0].setsText}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            再完成 1 次「{exerciseName}」打卡，这里就会连成{metricLabel}走势曲线。
          </p>
        </div>
      ) : (
        <div
          className="h-64 min-w-0 sm:h-72"
          role="img"
          aria-label={`${exerciseName}的${metricLabel}走势图，单位 kg。完整数据见下方历史记录。`}
        >
          <ResponsiveContainer width="100%" height="100%" minWidth={0}>
            <LineChart
              data={points}
              margin={{ top: 12, right: 16, bottom: 8, left: 0 }}
              accessibilityLayer
            >
              <CartesianGrid stroke="var(--border)" strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                axisLine={false}
                tickLine={false}
                minTickGap={24}
              />
              <YAxis
                width={56}
                domain={["auto", "auto"]}
                tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                axisLine={false}
                tickLine={false}
                tickFormatter={(value) => formatKg(Number(value))}
              />
              <Tooltip
                content={({ active, payload }) => {
                  if (!active || !payload || payload.length === 0) return null;
                  const item = payload[0]?.payload as (typeof points)[number] | undefined;
                  if (!item) return null;
                  return (
                    <div className="rounded-xl border bg-card px-3 py-2.5 text-xs shadow-sm">
                      <p className="font-mono font-semibold text-foreground">{item.date}</p>
                      <p className="mt-1 tabular-nums">
                        单次总容量：
                        <strong className="font-mono text-primary">
                          {formatVolumeKg(item.totalVolumeKg)} kg
                        </strong>
                      </p>
                      <p className="mt-0.5 tabular-nums">
                        最大重量：
                        <strong className="font-mono">{formatKg(item.maxWeightKg)} kg</strong>
                      </p>
                      <p className="mt-1 max-w-56 font-mono text-[11px] text-muted-foreground">
                        {item.setsText}
                      </p>
                    </div>
                  );
                }}
              />
              <Line
                type="linear"
                dataKey={dataKey}
                name={metricLabel}
                stroke={metric === "volume" ? "var(--chart-1)" : "var(--chart-2)"}
                strokeWidth={2.2}
                dot={{ r: 3.5 }}
                activeDot={{ r: 5 }}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
