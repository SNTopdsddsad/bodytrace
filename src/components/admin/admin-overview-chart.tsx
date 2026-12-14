"use client";

import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { AdminOverviewDailyPoint } from "@/services/admin";

export function AdminOverviewChart({
  data,
}: {
  data: AdminOverviewDailyPoint[];
}) {
  const chartData = data.map((point) => ({
    date: point.date,
    label: point.date.slice(5).replace("-", "/"),
    记餐活跃人数: point.activeMealUsers,
    新增注册人数: point.newUsers,
  }));

  return (
    <div className="h-72 w-full min-w-0 sm:h-80">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart
          data={chartData}
          margin={{ top: 10, right: 8, bottom: 0, left: -16 }}
        >
          <CartesianGrid
            strokeDasharray="3 5"
            vertical={false}
            stroke="var(--border)"
          />
          <XAxis
            dataKey="label"
            tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
            interval="preserveStartEnd"
            minTickGap={20}
            axisLine={false}
            tickLine={false}
            tickMargin={10}
          />
          <YAxis
            allowDecimals={false}
            tick={{ fontSize: 11, fill: "var(--muted-foreground)" }}
            axisLine={false}
            tickLine={false}
          />
          <Tooltip
            cursor={{ fill: "var(--muted)", opacity: 0.55 }}
            contentStyle={{
              border: "1px solid var(--border)",
              borderRadius: 12,
              background: "var(--card)",
              fontSize: 12,
              color: "var(--foreground)",
            }}
            labelFormatter={(_label, payload) => {
              const rawDate = payload?.[0]?.payload?.date;
              return typeof rawDate === "string" ? `业务日期：${rawDate}` : String(_label);
            }}
            formatter={(value, name) => [`${value} 人`, name]}
          />
          <Legend
            iconType="circle"
            iconSize={7}
            wrapperStyle={{ fontSize: 12, paddingTop: 14 }}
          />
          <Bar
            dataKey="记餐活跃人数"
            fill="var(--chart-1)"
            radius={[4, 4, 0, 0]}
            maxBarSize={22}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="新增注册人数"
            stroke="var(--chart-2)"
            strokeWidth={2.2}
            dot={data.length <= 14 ? { r: 3, fill: "var(--chart-2)" } : false}
            activeDot={{ r: 4 }}
            isAnimationActive={false}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
