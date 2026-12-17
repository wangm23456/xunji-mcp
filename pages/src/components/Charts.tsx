import { Bar, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatNum } from "../format.ts";

export interface ChartSeries {
  key: string;
  name: string;
  color: string;
  kind: "bar" | "line";
  axis?: "left" | "right";
  dots?: boolean;
}

function fitDomain([dataMin, dataMax]: readonly [number, number]): [number, number] {
  if (!Number.isFinite(dataMin) || !Number.isFinite(dataMax)) return [0, 1];
  const span = dataMax - dataMin;
  const pad = span === 0 ? Math.max(Math.abs(dataMax) * 0.08, 0.5) : span * 0.25;
  return [Math.round((dataMin - pad) * 10) / 10, Math.round((dataMax + pad) * 10) / 10];
}

export function TrendChart({
  data,
  series,
  height = 240,
  fitY = false,
}: {
  data: Record<string, string | number | null>[];
  series: ChartSeries[];
  height?: number;
  fitY?: boolean;
}) {
  const right = series.some((item) => item.axis === "right");
  return (
    <div className="h-60 min-w-0" style={{ height }}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: right ? 8 : 4, left: 0, bottom: 0 }}>
          <CartesianGrid stroke="var(--line)" vertical={false} />
          <XAxis dataKey="date" tick={{ fill: "var(--muted)", fontSize: 11 }} minTickGap={24} />
          <YAxis yAxisId="left" domain={fitY ? fitDomain : undefined} tick={{ fill: "var(--muted)", fontSize: 11 }} width={42} />
          {right ? <YAxis yAxisId="right" orientation="right" domain={fitY ? fitDomain : undefined} tick={{ fill: "var(--muted)", fontSize: 11 }} width={36} /> : null}
          <Tooltip
            formatter={(value, name) => [typeof value === "number" ? formatNum(value, 1) : "—", String(name)]}
            contentStyle={{ background: "var(--surface)", border: "1px solid var(--line)", borderRadius: 12, color: "var(--ink)" }}
          />
          {series.map((item) =>
            item.kind === "bar" ? (
              <Bar key={item.key} yAxisId={item.axis ?? "left"} dataKey={item.key} name={item.name} fill={item.color} radius={[4, 4, 0, 0]} maxBarSize={18} isAnimationActive={false} />
            ) : (
              <Line
                key={item.key}
                yAxisId={item.axis ?? "left"}
                type="monotone"
                dataKey={item.key}
                name={item.name}
                stroke={item.color}
                strokeWidth={2}
                dot={item.dots ? { r: 3, fill: item.color } : false}
                connectNulls={false}
                isAnimationActive={false}
              />
            ),
          )}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
