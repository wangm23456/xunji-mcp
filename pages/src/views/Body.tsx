import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { apiGet, ApiError, type BodyPayload } from "../api.ts";
import { TrendChart } from "../components/Charts.tsx";
import { RangePicker } from "../components/RangePicker.tsx";
import { Card, Empty, Loading, Notice } from "../components/ui.tsx";
import { isDate, rangeEnding, shanghaiToday } from "../dates.ts";
import { BODY_CHART_ORDER, bodyLabel, bodyUnit, formatNum } from "../format.ts";

export function Body() {
  const [params, setParams] = useSearchParams();
  const fallback = rangeEnding(90, shanghaiToday());
  const from = isDate(params.get("from") ?? "") ? (params.get("from") as string) : fallback.from;
  const to = isDate(params.get("to") ?? "") ? (params.get("to") as string) : fallback.to;
  const [data, setData] = useState<BodyPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancel = false;
    apiGet<BodyPayload>(`/api/body?from=${from}&to=${to}`)
      .then((payload) => {
        if (!cancel) setData(payload);
      })
      .catch((reason: unknown) => {
        if (!cancel) setError(reason instanceof ApiError ? reason.message : "读取失败。");
      });
    return () => {
      cancel = true;
    };
  }, [from, to]);

  const types = data ? orderedTypes(Object.keys(data.series)) : [];

  return (
    <div className="grid gap-4">
      <RangePicker
        from={from}
        to={to}
        onChange={(nextFrom, nextTo) => {
          const next = new URLSearchParams(params);
          next.set("from", nextFrom);
          next.set("to", nextTo);
          setParams(next);
        }}
      />
      {error ? <Notice message={error} /> : null}
      {!data && !error ? <Loading /> : null}
      {data && types.length === 0 ? (
        <Card title="身体">
          <Empty>这个时段没有身体测量。</Empty>
        </Card>
      ) : null}
      {data ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {types.map((type) => {
            const points = data.series[type] ?? [];
            const unit = bodyUnit(type, points[0]?.unit ?? null);
            return (
              <Card key={type} title={`${bodyLabel(type)}（${unit}）`} extra={<span className="text-xs text-muted">{points.length} 个点</span>}>
                <TrendChart
                  data={points.map((point) => ({ date: point.date.slice(5), value: point.value }))}
                  series={[{ key: "value", name: bodyLabel(type), color: "var(--chart-kcal)", kind: "line", dots: true }]}
                  height={200}
                  fitY
                />
              </Card>
            );
          })}
        </div>
      ) : null}
      {data && data.records.length > 0 ? (
        <Card title="测量记录">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[24rem] text-left text-sm">
              <thead className="text-xs text-muted">
                <tr>
                  <th className="py-2 font-medium">日期</th>
                  <th className="py-2 font-medium">项目</th>
                  <th className="py-2 font-medium">数值</th>
                </tr>
              </thead>
              <tbody>
                {data.records.map((record) => (
                  <tr key={`${record.date}-${record.seq}`} className="border-t border-line">
                    <td className="py-2 tabular-nums">{record.date}</td>
                    <td>{bodyLabel(record.type)}</td>
                    <td className="tabular-nums">
                      {formatNum(record.value, 1)} {bodyUnit(record.type, record.unit)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </div>
  );
}

function orderedTypes(types: string[]): string[] {
  return [...types].sort((a, b) => {
    const left = BODY_CHART_ORDER.indexOf(a);
    const right = BODY_CHART_ORDER.indexOf(b);
    return (left === -1 ? 99 : left) - (right === -1 ? 99 : right);
  });
}
