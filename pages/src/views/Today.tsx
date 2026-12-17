import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { apiGet, ApiError, type DayPayload, type SetItem, type Workout, type WorkoutSet } from "../api.ts";
import { DatePager } from "../components/DatePager.tsx";
import { Card, Empty, Loading, Notice, Stat } from "../components/ui.tsx";
import { formatClock, isDate, shanghaiToday } from "../dates.ts";
import { bodyLabel, bodyUnit, COVERAGE_LABEL, formatDuration, formatKg, formatNum, formatSet, mealLabel } from "../format.ts";

export function Today() {
  const [params, setParams] = useSearchParams();
  const today = shanghaiToday();
  const requested = params.get("date") || today;
  const date = isDate(requested) ? requested : today;
  const [data, setData] = useState<DayPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancel = false;
    setError(null);
    apiGet<DayPayload>(`/api/day?date=${date}`)
      .then((payload) => {
        if (!cancel) setData(payload);
      })
      .catch((reason: unknown) => {
        if (!cancel) setError(reason instanceof ApiError ? reason.message : "读取失败。");
      });
    return () => {
      cancel = true;
    };
  }, [date]);

  return (
    <div className="grid gap-4">
      <DatePager
        date={date}
        onChange={(next) => {
          const paramsNext = new URLSearchParams(params);
          paramsNext.set("date", next);
          setParams(paramsNext);
        }}
      />
      {error ? <Notice message={error} /> : null}
      {!data && !error ? <Loading /> : null}
      {data ? (
        <>
          <div className="flex flex-wrap gap-2 text-xs">
            <Chip label="训练" value={COVERAGE_LABEL[data.coverage.workouts] ?? data.coverage.workouts} />
            <Chip label="饮食" value={COVERAGE_LABEL[data.coverage.diet] ?? data.coverage.diet} />
            <Chip label="身体" value={COVERAGE_LABEL[data.coverage.body] ?? data.coverage.body} />
          </div>
          <Nutrition day={data} />
          <Meals day={data} />
          <Workouts workouts={data.workouts} coverage={data.coverage.workouts} />
          <BodyCard day={data} />
        </>
      ) : null}
    </div>
  );
}

function Chip({ label, value }: { label: string; value: string }) {
  return (
    <span className="rounded-full bg-surface px-3 py-1 ring-1 ring-line">
      {label} · {value}
    </span>
  );
}

function Nutrition({ day }: { day: DayPayload }) {
  const totals = day.diet.totals;
  if (day.coverage.diet === "missing") {
    return (
      <Card title="饮食">
        <Empty>这一天的饮食还没有同步。</Empty>
      </Card>
    );
  }
  return (
    <Card title="实际摄入" extra={<span className="text-xs text-muted">{totals.recordCount ?? 0} 条</span>}>
      {day.coverage.diet === "empty" ? <Empty>已同步，这一天没有饮食记录。</Empty> : null}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label="热量" value={formatNum(totals.calories)} unit="千卡" />
        <Stat label="蛋白质" value={formatNum(totals.protein, 1)} unit="克" />
        <Stat label="脂肪" value={formatNum(totals.fat, 1)} unit="克" />
        <Stat label="碳水" value={formatNum(totals.carbs, 1)} unit="克" />
      </div>
    </Card>
  );
}

function Meals({ day }: { day: DayPayload }) {
  if (day.diet.meals.length === 0) {
    return day.coverage.diet === "present" ? (
      <Card title="餐次">
        <Empty>没有餐次明细，上面的合计仍来自当天汇总。</Empty>
      </Card>
    ) : null;
  }
  return (
    <div className="grid gap-3">
      {day.diet.meals.map((meal) => (
        <Card key={meal.meal} title={mealLabel(meal.meal)} extra={<span className="text-xs text-muted">{formatNum(meal.totals.calories)} 千卡</span>}>
          <ul className="grid gap-2">
            {meal.entries.map((entry, index) => (
              <li key={`${entry.name ?? "食物"}-${index}`} className="flex items-baseline justify-between gap-3 text-sm">
                <span>
                  {entry.name ?? "未命名"}
                  <span className="ml-2 text-muted">
                    {entry.amount === null ? "" : `${formatNum(entry.amount, 1)} ${entry.unit ?? ""}`.trim()}
                  </span>
                </span>
                <span className="shrink-0 tabular-nums text-muted">
                  {formatNum(entry.calories)} 千卡 · 蛋白 {formatNum(entry.protein, 1)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ))}
    </div>
  );
}

function Workouts({ workouts, coverage }: { workouts: Workout[]; coverage: string }) {
  if (coverage === "missing") {
    return (
      <Card title="训练">
        <Empty>这一天的训练还没有同步。</Empty>
      </Card>
    );
  }
  if (workouts.length === 0) {
    return (
      <Card title="训练">
        <Empty>{coverage === "unreadable" ? "训练记录无法读取。" : "已同步，这一天没有训练。"}</Empty>
      </Card>
    );
  }
  return (
    <div className="grid gap-3">
      {workouts.map((workout, index) => (
        <Card
          key={`${workout.localid ?? "workout"}-${index}`}
          title={workout.title || "未命名训练"}
          extra={<span className="text-xs text-muted">{clockAndDuration(workout)}</span>}
        >
          <p className="mb-3 text-xs text-muted">
            完成 {workout.completedSets}/{workout.totalSets} 组 · 容量 {formatKg(workout.volumeKg)}
          </p>
          <div className="grid gap-3">
            {workout.exercises.map((exercise) => (
              <div key={exercise.name}>
                <h3 className="text-sm font-medium">{exercise.name}</h3>
                <ol className="mt-1 grid gap-1">
                  {exercise.sets.map((set, setIndex) => (
                    <li key={setIndex}>{set.items.length > 0 ? <Superset set={set} /> : <StraightSet index={setIndex} set={set} />}</li>
                  ))}
                </ol>
              </div>
            ))}
          </div>
          {workout.note ? <p className="mt-3 text-sm text-muted">{workout.note}</p> : null}
        </Card>
      ))}
    </div>
  );
}

function StraightSet({ index, set }: { index: number; set: WorkoutSet }) {
  return (
    <p className={`text-sm ${set.done === false ? "text-muted opacity-50" : ""}`}>
      第 {index + 1} 组 {formatSet(set.weightKg, set.reps)}
      {set.done === false ? " · 未完成" : ""}
      {set.rpe ? ` · RPE ${set.rpe}` : ""}
    </p>
  );
}

function Superset({ set }: { set: WorkoutSet }) {
  return (
    <div className="border-l-2 border-accent pl-3">
      <p className="text-xs text-muted">超级组</p>
      {set.items.map((item, index) => (
        <ItemLine key={`${item.name}-${index}`} item={item} />
      ))}
    </div>
  );
}

function ItemLine({ item }: { item: SetItem }) {
  return (
    <p className={`text-sm ${item.done === false ? "text-muted opacity-50" : ""}`}>
      {item.name} {formatSet(item.weightKg, item.reps)}
      {item.done === false ? " · 未完成" : ""}
    </p>
  );
}

function BodyCard({ day }: { day: DayPayload }) {
  if (day.coverage.body === "missing") {
    return (
      <Card title="身体">
        <Empty>这一天的身体记录还没有同步。</Empty>
      </Card>
    );
  }
  if (day.body.records.length === 0) {
    return (
      <Card title="身体">
        <Empty>已同步，这一天没有测量。</Empty>
      </Card>
    );
  }
  return (
    <Card title="身体">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {day.body.records.map((record) => (
          <div key={`${record.type}-${record.seq}`}>
            <dt className="text-xs text-muted">{bodyLabel(record.type)}</dt>
            <dd className="text-lg font-semibold tabular-nums">
              {formatNum(record.value, 1)} <span className="text-sm font-normal text-muted">{bodyUnit(record.type, record.unit)}</span>
            </dd>
          </div>
        ))}
      </dl>
    </Card>
  );
}

function clockAndDuration(workout: Workout): string {
  const start = formatClock(workout.start);
  const end = formatClock(workout.end);
  const clock = start && end ? `${start}–${end}` : start;
  const duration = formatDuration(workout.durationSec);
  return [clock, duration === "—" ? null : duration].filter(Boolean).join(" · ");
}
