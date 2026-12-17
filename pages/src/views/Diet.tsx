import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { apiGet, ApiError, type DietDay } from "../api.ts";
import { TrendChart } from "../components/Charts.tsx";
import { RangePicker } from "../components/RangePicker.tsx";
import { Card, Empty, Loading, Notice, Stat } from "../components/ui.tsx";
import { isDate, rangeEnding, shanghaiToday } from "../dates.ts";
import { formatNum, mealLabel } from "../format.ts";

interface DietPayload {
  averages: { days: number; calories: number | null; protein: number | null; fat: number | null; carbs: number | null };
  days: DietDay[];
}

export function Diet() {
  const [params, setParams] = useSearchParams();
  const fallback = rangeEnding(28, shanghaiToday());
  const from = isDate(params.get("from") ?? "") ? (params.get("from") as string) : fallback.from;
  const to = isDate(params.get("to") ?? "") ? (params.get("to") as string) : fallback.to;
  const [data, setData] = useState<DietPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancel = false;
    apiGet<DietPayload>(`/api/diet?from=${from}&to=${to}`)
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
      {data ? (
        <>
          <Card title="时段日均" extra={<span className="text-xs text-muted">{data.averages.days} 天有记录</span>}>
            {data.averages.days === 0 ? (
              <Empty>这个时段没有饮食记录。</Empty>
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <Stat label="热量" value={formatNum(data.averages.calories)} unit="千卡" />
                <Stat label="蛋白质" value={formatNum(data.averages.protein, 1)} unit="克" />
                <Stat label="脂肪" value={formatNum(data.averages.fat, 1)} unit="克" />
                <Stat label="碳水" value={formatNum(data.averages.carbs, 1)} unit="克" />
              </div>
            )}
          </Card>
          <Card title="热量和营养素">
            <TrendChart
              data={data.days.map((day) => ({
                date: day.date.slice(5),
                calories: day.synced ? day.calories : null,
                protein: day.synced ? day.protein : null,
                fat: day.synced ? day.fat : null,
                carbs: day.synced ? day.carbs : null,
              }))}
              series={[
                { key: "calories", name: "热量", color: "var(--chart-kcal)", kind: "bar" },
                { key: "protein", name: "蛋白质", color: "var(--chart-protein)", kind: "line", axis: "right" },
                { key: "fat", name: "脂肪", color: "var(--chart-fat)", kind: "line", axis: "right" },
                { key: "carbs", name: "碳水", color: "var(--chart-carb)", kind: "line", axis: "right" },
              ]}
            />
          </Card>
          <Card title="每日明细">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[36rem] text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr>
                    <th className="py-2 font-medium">日期</th>
                    <th className="py-2 font-medium">热量</th>
                    <th className="py-2 font-medium">蛋白质</th>
                    <th className="py-2 font-medium">脂肪</th>
                    <th className="py-2 font-medium">碳水</th>
                    <th className="py-2 font-medium">条数</th>
                  </tr>
                </thead>
                <tbody>
                  {data.days.map((day) => (
                    <tr key={day.date} className="border-t border-line align-top">
                      <td className="py-2 tabular-nums">{day.date.slice(5)}</td>
                      <td className="tabular-nums">{day.synced ? formatNum(day.calories) : "未同步"}</td>
                      <td className="tabular-nums">{formatNum(day.protein, 1)}</td>
                      <td className="tabular-nums">{formatNum(day.fat, 1)}</td>
                      <td className="tabular-nums">{formatNum(day.carbs, 1)}</td>
                      <td className="tabular-nums">{day.recordCount ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4 grid gap-3">
              {data.days
                .filter((day) => day.meals.length > 0)
                .map((day) => (
                  <details key={`${day.date}-meals`} className="rounded-xl bg-bg px-3 py-2">
                    <summary className="cursor-pointer text-sm font-medium">{day.date} 的餐次</summary>
                    <ul className="mt-2 grid gap-1 text-sm text-muted">
                      {day.meals.map((meal) => (
                        <li key={meal.meal}>
                          {mealLabel(meal.meal)} · {formatNum(meal.totals.calories)} 千卡 · {meal.entries.length} 项
                        </li>
                      ))}
                    </ul>
                  </details>
                ))}
            </div>
          </Card>
        </>
      ) : null}
    </div>
  );
}
