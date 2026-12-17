import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import {
  apiGet,
  ApiError,
  type CalendarDay,
  type DailyTraining,
  type ExerciseDetail,
  type ExerciseSummary,
  type Workout,
} from "../api.ts";
import { TrendChart } from "../components/Charts.tsx";
import { RangePicker } from "../components/RangePicker.tsx";
import { Card, Empty, Loading, Notice } from "../components/ui.tsx";
import { isDate, rangeEnding, shanghaiToday } from "../dates.ts";
import { formatDuration, formatKg, formatNum, formatSet } from "../format.ts";

export function Workouts() {
  const [params, setParams] = useSearchParams();
  const today = shanghaiToday();
  const fallback = rangeEnding(28, today);
  const from = isDate(params.get("from") ?? "") ? (params.get("from") as string) : fallback.from;
  const to = isDate(params.get("to") ?? "") ? (params.get("to") as string) : fallback.to;
  const exercise = params.get("exercise");
  const [calendar, setCalendar] = useState<CalendarDay[] | null>(null);
  const [daily, setDaily] = useState<DailyTraining[] | null>(null);
  const [workouts, setWorkouts] = useState<Workout[] | null>(null);
  const [library, setLibrary] = useState<ExerciseSummary[] | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancel = false;
    setError(null);
    const range = `from=${from}&to=${to}`;
    Promise.all([
      apiGet<{ days: CalendarDay[] }>(`/api/calendar?${range}`),
      apiGet<{ daily: DailyTraining[]; workouts: Workout[] }>(`/api/workouts?${range}`),
      apiGet<{ exercises: ExerciseSummary[] }>(`/api/exercises?${range}`),
    ])
      .then(([cal, list, exercises]) => {
        if (cancel) return;
        setCalendar(cal.days);
        setDaily(list.daily);
        setWorkouts(list.workouts);
        setLibrary(exercises.exercises);
      })
      .catch((reason: unknown) => {
        if (!cancel) setError(reason instanceof ApiError ? reason.message : "读取失败。");
      });
    return () => {
      cancel = true;
    };
  }, [from, to]);

  function setRange(nextFrom: string, nextTo: string) {
    const next = new URLSearchParams(params);
    next.set("from", nextFrom);
    next.set("to", nextTo);
    setParams(next);
  }

  function openExercise(name: string | null) {
    const next = new URLSearchParams(params);
    if (name) next.set("exercise", name);
    else next.delete("exercise");
    setParams(next);
  }

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (library ?? []).filter((item) => (needle ? item.name.toLowerCase().includes(needle) : true));
  }, [library, query]);

  return (
    <div className="grid gap-4">
      <RangePicker from={from} to={to} onChange={setRange} />
      {error ? <Notice message={error} /> : null}
      {!calendar && !error ? <Loading /> : null}
      {calendar ? <Heatmap days={calendar} /> : null}
      {daily ? (
        <Card title="容量和完成组">
          {daily.some((day) => day.workoutCount > 0) ? (
            <TrendChart
              data={daily.map((day) => ({ date: day.date.slice(5), volumeKg: day.volumeKg, completedSets: day.completedSets }))}
              series={[
                { key: "volumeKg", name: "容量 kg", color: "var(--chart-volume)", kind: "bar" },
                { key: "completedSets", name: "完成组", color: "var(--chart-sets)", kind: "line", axis: "right" },
              ]}
            />
          ) : (
            <Empty>这个时段没有训练。</Empty>
          )}
        </Card>
      ) : null}
      {workouts ? <WorkoutList workouts={workouts} /> : null}
      {library ? (
        <Card title="动作库" extra={<span className="text-xs text-muted">{filtered.length} 个</span>}>
          <label className="mb-3 grid text-sm">
            <span className="sr-only">搜索动作</span>
            <input
              type="search"
              value={query}
              placeholder="搜索动作"
              onChange={(event) => setQuery(event.target.value)}
              className="rounded-xl border border-line bg-bg px-3 py-2"
            />
          </label>
          {filtered.length === 0 ? (
            <Empty>没有匹配的动作。</Empty>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[36rem] text-left text-sm">
                <thead className="text-xs text-muted">
                  <tr>
                    <th className="py-2 font-medium">动作</th>
                    <th className="py-2 font-medium">次数</th>
                    <th className="py-2 font-medium">完成组</th>
                    <th className="py-2 font-medium">最大重量</th>
                    <th className="py-2 font-medium">估算 1RM</th>
                    <th className="py-2 font-medium">最近</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((item) => (
                    <tr key={item.name} className="border-t border-line">
                      <td className="py-2">
                        <button type="button" className="text-left font-medium text-accent" onClick={() => openExercise(item.name)}>
                          {item.name}
                        </button>
                      </td>
                      <td className="tabular-nums">{item.sessions}</td>
                      <td className="tabular-nums">{item.completedSets}</td>
                      <td className="tabular-nums">{formatKg(item.maxWeightKg)}</td>
                      <td className="tabular-nums">{formatKg(item.estimated1rmKg)}</td>
                      <td className="tabular-nums">{item.lastDate.slice(5)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      ) : null}
      <ExerciseDialog name={exercise} from={from} to={to} onClose={() => openExercise(null)} />
    </div>
  );
}

function Heatmap({ days }: { days: CalendarDay[] }) {
  const navigate = useNavigate();
  const max = Math.max(1, ...days.map((day) => day.completedSets));
  return (
    <Card title="训练热力" extra={<span className="text-xs text-muted">按完成组着色</span>}>
      <div className="flex flex-wrap gap-1">
        {days.map((day) => (
          <button
            key={day.date}
            type="button"
            title={`${day.date} · ${day.completedSets} 组`}
            aria-label={`${day.date}，完成 ${day.completedSets} 组`}
            onClick={() => navigate(`/?date=${day.date}`)}
            className="size-3.5 rounded-sm"
            style={{ background: heatColor(day, max) }}
          />
        ))}
      </div>
      <p className="mt-2 text-xs text-muted">未同步是灰色。点一天可以打开当日页。</p>
    </Card>
  );
}

function heatColor(day: CalendarDay, max: number): string {
  if (!day.workoutSynced) return "var(--line)";
  if (day.completedSets <= 0) return "color-mix(in oklab, var(--accent) 16%, var(--surface))";
  const level = 28 + Math.round(72 * (day.completedSets / max));
  return `color-mix(in oklab, var(--accent) ${level}%, var(--surface))`;
}

function WorkoutList({ workouts }: { workouts: Workout[] }) {
  if (workouts.length === 0) return null;
  return (
    <Card title="训练列表">
      <ul className="grid gap-2">
        {workouts.map((workout, index) => (
          <li key={`${workout.date}-${workout.localid ?? index}`} className="flex flex-wrap items-baseline justify-between gap-2 border-t border-line py-2 text-sm first:border-t-0">
            <span>
              <span className="tabular-nums text-muted">{workout.date}</span>
              <span className="ml-2 font-medium">{workout.title || "未命名训练"}</span>
            </span>
            <span className="text-muted">
              {formatDuration(workout.durationSec)} · {workout.completedSets}/{workout.totalSets} 组 · {formatKg(workout.volumeKg)}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ExerciseDialog({ name, from, to, onClose }: { name: string | null; from: string; to: string; onClose: () => void }) {
  const [detail, setDetail] = useState<ExerciseDetail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = document.getElementById("exercise-dialog");
    if (!(dialog instanceof HTMLDialogElement)) return;
    if (!name) {
      if (dialog.open) dialog.close();
      return;
    }
    dialog.setAttribute("closedby", "any");
    if (!dialog.open) dialog.showModal();
    let cancel = false;
    setDetail(null);
    setError(null);
    apiGet<ExerciseDetail>(`/api/exercise?name=${encodeURIComponent(name)}&from=${from}&to=${to}`)
      .then((payload) => {
        if (!cancel) setDetail(payload);
      })
      .catch((reason: unknown) => {
        if (!cancel) setError(reason instanceof ApiError ? reason.message : "读取失败。");
      });
    return () => {
      cancel = true;
    };
  }, [name, from, to]);

  return (
    <dialog
      id="exercise-dialog"
      aria-labelledby="exercise-title"
      onClose={onClose}
      onPointerDown={(event) => {
        if (!("closedBy" in HTMLDialogElement.prototype)) {
          const dialog = event.currentTarget;
          const rect = dialog.getBoundingClientRect();
          const outside = event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
          if (outside) dialog.dataset.pressedOutside = "1";
        }
      }}
      onPointerUp={(event) => {
        if ("closedBy" in HTMLDialogElement.prototype) return;
        const dialog = event.currentTarget;
        const rect = dialog.getBoundingClientRect();
        const outside = event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
        if (dialog.dataset.pressedOutside === "1" && outside) dialog.close();
        delete dialog.dataset.pressedOutside;
      }}
    >
      <header className="mb-3 flex items-start justify-between gap-3">
        <h2 id="exercise-title" className="text-xl font-semibold">
          {name ?? "动作"}
        </h2>
        <button type="button" className="rounded-full px-3 py-1 text-sm ring-1 ring-line" onClick={onClose} autoFocus>
          关闭
        </button>
      </header>
      {error ? <Notice message={error} /> : null}
      {name && !detail && !error ? <Loading /> : null}
      {detail ? <ExerciseBody detail={detail} /> : null}
    </dialog>
  );
}

function ExerciseBody({ detail }: { detail: ExerciseDetail }) {
  return (
    <div className="grid gap-4">
      <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
        <Metric label="训练次数" value={String(detail.sessions)} />
        <Metric label="完成组" value={`${detail.completedSets}/${detail.totalSets}`} />
        <Metric label="最大重量" value={formatKg(detail.maxWeightKg)} />
        <Metric label="估算 1RM" value={formatKg(detail.estimated1rmKg)} />
      </dl>
      {detail.volume.length > 0 ? (
        <div>
          <h3 className="mb-2 text-sm font-medium">容量</h3>
          <TrendChart
            data={detail.volume.map((point) => ({ date: point.date.slice(5), volumeKg: point.volumeKg }))}
            series={[{ key: "volumeKg", name: "容量 kg", color: "var(--chart-volume)", kind: "line", dots: true }]}
            height={180}
          />
        </div>
      ) : null}
      {detail.maxWeight.length > 0 ? (
        <div>
          <h3 className="mb-2 text-sm font-medium">最大重量</h3>
          <TrendChart
            data={detail.maxWeight.map((point) => ({ date: point.date.slice(5), weightKg: point.weightKg }))}
            series={[{ key: "weightKg", name: "最大重量 kg", color: "var(--chart-sets)", kind: "line", dots: true }]}
            height={180}
            fitY
          />
        </div>
      ) : null}
      <div>
        <h3 className="mb-2 text-sm font-medium">个人记录</h3>
        {detail.prs.length === 0 ? (
          <Empty>这个时段没有完成组。</Empty>
        ) : (
          <ul className="grid gap-1 text-sm">
            {detail.prs.map((pr, index) => (
              <li key={`${pr.date}-${pr.metric}-${index}`}>
                {pr.date} · {pr.metric === "maxWeightKg" ? "最大重量" : "估算 1RM"} {formatKg(pr.valueKg)}
                {pr.reps !== null ? ` · ${formatNum(pr.reps, 0)} 次` : ""}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h3 className="mb-2 text-sm font-medium">历史</h3>
        <ul className="grid gap-3">
          {[...detail.history].reverse().map((day) => (
            <li key={day.date} className="border-t border-line pt-2 text-sm">
              <p className="font-medium">
                {day.date}
                {day.workoutTitle ? <span className="ml-2 font-normal text-muted">{day.workoutTitle}</span> : null}
              </p>
              <ul className="mt-1">
                {day.sets.map((set, index) => (
                  <li key={index} className={set.done === false ? "text-muted opacity-50" : ""}>
                    {formatSet(set.weightKg, set.reps)}
                    {set.done === false ? " · 未完成" : ""}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-bg px-3 py-2">
      <dt className="text-xs text-muted">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
