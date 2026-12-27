"use client";

import { useId, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Trophy } from "lucide-react";
import { shiftDate } from "@/lib/date";
import {
  formatCaloriesKcal,
  formatDurationMinutes,
  formatIntensityCn,
  formatKg,
  formatSetsCompact,
  formatVolumeKg,
  type WorkoutLogEntry,
  type WorkoutMode,
} from "@/lib/workouts";

type MetricMode = "volume" | "maxWeight";
type RangeMode = "recent10" | "days90" | "all";

type ChartPoint = {
  date: string;
  label: string;
  totalVolumeKg: number;
  maxWeightKg: number;
  durationMinutes: number;
  caloriesKcal: number | null;
  intensityLabel: string | null;
  setCount: number;
  setsText: string;
  isFirstRecord: boolean;
  isPr: boolean;
};

export function WorkoutExerciseChart({
  exerciseName,
  mode = "sets",
  historyDesc,
  today,
}: {
  exerciseName: string;
  mode?: WorkoutMode;
  historyDesc: WorkoutLogEntry[];
  today: string;
}) {
  const [metric, setMetric] = useState<MetricMode>("volume");
  const [range, setRange] = useState<RangeMode>("recent10");
  const gradientId = useId().replace(/:/g, "");

  const isDuration = mode === "duration";

  const points: ChartPoint[] = useMemo(() => {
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
      label: item.date.slice(5).replace("-", "/"),
      totalVolumeKg: item.totalVolumeKg,
      maxWeightKg: item.maxWeightKg,
      durationMinutes: item.durationMinutes ?? 0,
      caloriesKcal: item.caloriesKcal,
      intensityLabel: formatIntensityCn(item.intensity),
      setCount: item.setCount,
      setsText: formatSetsCompact(item.sets),
      isFirstRecord: item.comparison.isFirstRecord,
      isPr: isDuration
        ? item.comparison.isDurationPr
        : metric === "volume"
          ? item.comparison.isVolumePr
          : item.comparison.isMaxWeightPr,
    }));
  }, [historyDesc, range, today, metric, isDuration]);

  const peakValue = useMemo(() => {
    if (points.length < 2) return null;
    let best = 0;
    for (const p of points) {
      const v = isDuration
        ? p.durationMinutes
        : metric === "volume"
          ? p.totalVolumeKg
          : p.maxWeightKg;
      if (v > best) best = v;
    }
    return best > 0 ? best : null;
  }, [points, metric, isDuration]);

  const metricLabel = isDuration ? "训练时长" : metric === "volume" ? "单次总容量" : "最大重量";
  const unit = isDuration ? "分钟" : "kg";
  const dataKey = isDuration ? "durationMinutes" : metric === "volume" ? "totalVolumeKg" : "maxWeightKg";
  const strokeColor = isDuration || metric === "volume" ? "var(--chart-1)" : "var(--chart-2)";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!isDuration ? (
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
                  ? "bg-primary font-semibold text-primary-foreground shadow-xs"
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
                  ? "bg-primary font-semibold text-primary-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              最大重量
            </button>
          </div>
        ) : (
          <span className="rounded-xl border bg-background px-3 py-1.5 text-xs font-semibold text-foreground">
            训练时长（分钟）
          </span>
        )}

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
                  ? "bg-secondary font-semibold text-secondary-foreground"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      {points.length === 0 ? (
        <div className="flex h-60 flex-col items-center justify-center rounded-2xl border border-dashed bg-muted/25 px-4 text-center">
          <p className="text-sm font-medium">当前范围内还没有打卡记录</p>
          <p className="mt-1 text-xs text-muted-foreground">
            可以切换「全部」查看历史，或回到训练打卡页记录一次「{exerciseName}」。
          </p>
        </div>
      ) : points.length === 1 ? (
        <div className="flex h-60 flex-col items-center justify-center rounded-2xl border border-dashed bg-muted/25 px-4 text-center">
          <p className="font-mono text-3xl font-bold tabular-nums text-primary">
            {isDuration
              ? formatDurationMinutes(points[0].durationMinutes)
              : metric === "volume"
                ? `${formatVolumeKg(points[0].totalVolumeKg)} kg`
                : `${formatKg(points[0].maxWeightKg)} kg`}
          </p>
          <p className="mt-1.5 font-mono text-xs text-muted-foreground">
            {points[0].isFirstRecord ? "首次基准" : "所选范围内唯一一次打卡"} {points[0].date}
            {isDuration
              ? points[0].intensityLabel
                ? ` · ${points[0].intensityLabel}`
                : ""
              : ` · ${points[0].setsText}`}
          </p>
          <p className="mt-2 text-xs text-muted-foreground">
            再完成 1 次「{exerciseName}」打卡，这里就会连成{metricLabel}走势曲线。
          </p>
        </div>
      ) : (
        <div className="space-y-2">
          <div
            className="h-64 min-w-0 sm:h-72"
            role="img"
            aria-label={`${exerciseName}的${metricLabel}走势图，单位 ${unit}。完整数据见下方历史记录。`}
          >
            <ResponsiveContainer width="100%" height="100%" minWidth={0}>
              <AreaChart
                data={points}
                margin={{ top: 18, right: 16, bottom: 8, left: 0 }}
                accessibilityLayer
              >
                <defs>
                  <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={strokeColor} stopOpacity={0.26} />
                    <stop offset="100%" stopColor={strokeColor} stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--border)" strokeDasharray="3 4" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                  axisLine={false}
                  tickLine={false}
                  tickMargin={10}
                  minTickGap={24}
                />
                <YAxis
                  width={56}
                  domain={["auto", "auto"]}
                  tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(value) => (isDuration ? `${Math.round(Number(value))}` : formatKg(Number(value)))}
                />
                {peakValue !== null && (
                  <ReferenceLine
                    y={peakValue}
                    stroke="var(--chart-3)"
                    strokeDasharray="4 4"
                    strokeOpacity={0.75}
                    label={{
                      value: `区间最高 ${isDuration ? formatDurationMinutes(peakValue) : `${formatKg(peakValue)} kg`}`,
                      position: "insideTopRight",
                      fill: "var(--muted-foreground)",
                      fontSize: 11,
                    }}
                  />
                )}
                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const item = payload[0]?.payload as ChartPoint | undefined;
                    if (!item) return null;
                    return (
                      <div className="rounded-xl border bg-card px-3.5 py-2.5 text-xs shadow-sm">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-semibold text-foreground">
                            {item.date}
                          </span>
                          {!isDuration && item.isPr && (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-secondary px-1.5 py-0.2 text-[10px] font-semibold text-primary">
                              <Trophy className="size-2.5" aria-hidden />
                              新高
                            </span>
                          )}
                        </div>
                        {isDuration ? (
                          <>
                            <p className="mt-1.5 tabular-nums">
                              训练时长：
                              <strong className="font-mono text-primary">
                                {formatDurationMinutes(item.durationMinutes)}
                              </strong>
                            </p>
                            {item.intensityLabel && (
                              <p className="mt-0.5 text-muted-foreground">体感：{item.intensityLabel}</p>
                            )}
                            {item.caloriesKcal !== null && (
                              <p className="mt-0.5 tabular-nums">
                                手动消耗：<strong className="font-mono">{formatCaloriesKcal(item.caloriesKcal)}</strong>
                              </p>
                            )}
                          </>
                        ) : (
                          <>
                            <p className="mt-1.5 tabular-nums">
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
                          </>
                        )}
                      </div>
                    );
                  }}
                />
                <Area
                  type="monotone"
                  dataKey={dataKey}
                  name={metricLabel}
                  stroke={strokeColor}
                  strokeWidth={2.4}
                  fill={`url(#${gradientId})`}
                  isAnimationActive={false}
                  dot={(props) => {
                    const { cx, cy, payload } = props as {
                      cx?: number;
                      cy?: number;
                      payload?: ChartPoint;
                    };
                    if (typeof cx !== "number" || typeof cy !== "number" || !payload) {
                      return <g key="empty" />;
                    }
                    if (payload.isPr) {
                      return (
                        <circle
                          key={payload.date}
                          cx={cx}
                          cy={cy}
                          r={5}
                          fill={strokeColor}
                          stroke="var(--card)"
                          strokeWidth={2}
                        />
                      );
                    }
                    return (
                      <circle
                        key={payload.date}
                        cx={cx}
                        cy={cy}
                        r={3.5}
                        fill="var(--card)"
                        stroke={strokeColor}
                        strokeWidth={2}
                      />
                    );
                  }}
                  activeDot={{ r: 6, stroke: "var(--card)", strokeWidth: 2 }}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <p className="text-[11px] text-muted-foreground">
            {isDuration ? "虚线标注当前时间范围最长时长。" : "实心圆点代表该次刷新历史新高；虚线标注当前时间范围峰值。"}
          </p>
        </div>
      )}
    </div>
  );
}
