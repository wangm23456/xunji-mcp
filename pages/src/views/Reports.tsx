import { useEffect, useState } from "react";
import { apiGet, apiPost, ApiError, type StoredReport, type SyncResult, type SyncStatus } from "../api.ts";
import { Card, Empty, Loading, Notice } from "../components/ui.tsx";
import { formatStamp, monthStart, shanghaiToday, shiftDate, weekStart } from "../dates.ts";
import { formatKg, formatNum, SYNC_STATUS, SYNC_TRIGGER } from "../format.ts";

const TYPES = [
  { id: "daily", label: "日报" },
  { id: "weekly", label: "周报" },
  { id: "monthly", label: "月报" },
] as const;

type ReportType = (typeof TYPES)[number]["id"];

export function Reports() {
  const [type, setType] = useState<ReportType>("daily");
  const [reports, setReports] = useState<StoredReport[] | null>(null);
  const [selected, setSelected] = useState<StoredReport | null>(null);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const today = shanghaiToday();
  const [period, setPeriod] = useState(shiftDate(today, -1));

  useEffect(() => {
    let cancel = false;
    setSelected(null);
    apiGet<{ reports: StoredReport[] }>(`/reports/api/reports?type=${type}`)
      .then((payload) => {
        if (!cancel) setReports(payload.reports);
      })
      .catch((reason: unknown) => {
        if (!cancel) setError(reason instanceof ApiError ? reason.message : "读取失败。");
      });
    return () => {
      cancel = true;
    };
  }, [type]);

  useEffect(() => {
    let cancel = false;
    apiGet<SyncStatus>("/api/sync/status")
      .then((payload) => {
        if (!cancel) setSync(payload);
      })
      .catch(() => {
        if (!cancel) setSync(null);
      });
    return () => {
      cancel = true;
    };
  }, [busy]);

  async function openReport(periodStart: string) {
    setError(null);
    try {
      setSelected(await apiGet<StoredReport>(`/reports/api/reports?type=${type}&periodStart=${periodStart}`));
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "读取失败。");
    }
  }

  async function generate() {
    const periodStart = type === "weekly" ? weekStart(period) : type === "monthly" ? monthStart(period) : period;
    setBusy(true);
    setError(null);
    try {
      const report = await apiPost<StoredReport>("/reports/api/generate", { type, periodStart });
      setSelected(report);
      const list = await apiGet<{ reports: StoredReport[] }>(`/reports/api/reports?type=${type}`);
      setReports(list.reports);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "生成失败。");
    } finally {
      setBusy(false);
    }
  }

  async function syncNow() {
    setBusy(true);
    setError(null);
    try {
      const result = await apiPost<SyncResult>("/sync");
      setSync(await apiGet<SyncStatus>("/api/sync/status"));
      setError(null);
      return result;
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "同步失败。");
      return null;
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap gap-2" role="tablist" aria-label="报告类型">
        {TYPES.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={type === item.id}
            onClick={() => setType(item.id)}
            className={`rounded-full px-4 py-2 text-sm ${type === item.id ? "bg-accent text-accent-ink" : "bg-surface ring-1 ring-line"}`}
          >
            {item.label}
          </button>
        ))}
      </div>
      {error ? <Notice message={error} /> : null}
      <Card title="生成">
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void generate();
          }}
        >
          <label className="grid text-xs text-muted">
            日期
            <input type="date" required value={period} onChange={(event) => setPeriod(event.target.value)} className="rounded-xl border border-line bg-bg px-3 py-2 text-sm text-ink" />
          </label>
          <button type="submit" disabled={busy} className="rounded-xl bg-accent px-4 py-2 text-sm font-medium text-accent-ink disabled:opacity-50">
            生成这份报告
          </button>
        </form>
        <p className="mt-2 text-xs text-muted">周报会对齐到所选日期所在的周一，月报对齐到当月 1 日。数字只来自已同步的副本。</p>
      </Card>
      <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
        <Card title="已保存">
          {!reports ? <Loading /> : null}
          {reports && reports.length === 0 ? <Empty>还没有这一类报告。</Empty> : null}
          <ul className="grid gap-1">
            {reports?.map((report) => (
              <li key={report.periodStart}>
                <button type="button" className="w-full rounded-lg px-2 py-1 text-left text-sm hover:bg-bg" onClick={() => void openReport(report.periodStart)}>
                  {report.periodStart}
                  <span className="ml-2 text-xs text-muted">{formatStamp(report.generatedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </Card>
        <Card title="报告内容">{selected ? <ReportView report={selected} /> : <Empty>从左边选一份，或生成一份。</Empty>}</Card>
      </div>
      <Card
        title="同步"
        extra={
          <button type="button" disabled={busy} onClick={() => void syncNow()} className="rounded-full bg-accent px-3 py-1 text-xs font-medium text-accent-ink disabled:opacity-50">
            同步下一天
          </button>
        }
      >
        <p className="mb-3 text-xs text-muted">每次只从训记拉取一个日历日，和每小时的定时任务共用进度。</p>
        {!sync ? <Loading /> : null}
        {sync?.state ? (
          <p className="mb-2 text-sm">
            进度 {sync.state.phase === "backfill" ? "回补" : "最近"} · 更新于 {formatStamp(sync.state.updatedAt)}
          </p>
        ) : null}
        {sync && sync.runs.length === 0 ? <Empty>还没有同步记录。</Empty> : null}
        <ul className="grid gap-1 text-sm">
          {sync?.runs.map((run) => (
            <li key={run.id} className="flex flex-wrap justify-between gap-2 border-t border-line py-1">
              <span>
                {SYNC_TRIGGER[run.trigger] ?? run.trigger} · {run.date ?? "—"}
              </span>
              <span className="text-muted">
                {SYNC_STATUS[run.status] ?? run.status} · {formatStamp(run.finishedAt)}
              </span>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function ReportView({ report }: { report: StoredReport }) {
  const training = report.content.training;
  const diet = report.content.diet.totals;
  const weight = report.content.body.weight;
  return (
    <div className="grid gap-4 text-sm">
      <p className="text-muted">
        {report.periodStart} 至 {report.periodEnd} · 生成于 {formatStamp(report.generatedAt)}
      </p>
      <p>
        训练 {training.workoutCount} 次 · 组数 {training.setCount}
      </p>
      {training.exercises.length === 0 ? (
        <Empty>没有完成的动作统计。</Empty>
      ) : (
        <ul className="grid gap-1">
          {training.exercises.map((exercise) => (
            <li key={exercise.name} className="flex justify-between gap-3">
              <span>{exercise.name}</span>
              <span className="text-muted">
                {exercise.setCount} 组 · {formatKg(exercise.maxWeightKg)} · 1RM {formatKg(exercise.estimated1rmKg)}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p>
        饮食合计 {formatNum(diet.calories)} 千卡 · 蛋白 {formatNum(diet.protein, 1)} · 脂肪 {formatNum(diet.fat, 1)} · 碳水 {formatNum(diet.carbs, 1)}
      </p>
      <p>
        体重 {weight.count} 次
        {weight.first ? ` · 从 ${weight.first.date} ${formatNum(weight.first.value, 1)}` : ""}
        {weight.last ? ` 到 ${weight.last.date} ${formatNum(weight.last.value, 1)}` : ""}
        {weight.delta !== null ? ` · 变化 ${formatNum(weight.delta, 1)}` : ""}
      </p>
      <Missing title="训练缺失" dates={report.completeness.missing.workouts} />
      <Missing title="饮食缺失" dates={report.completeness.missing.diet} />
      <Missing title="身体缺失" dates={report.completeness.missing.body} />
    </div>
  );
}

function Missing({ title, dates }: { title: string; dates: string[] }) {
  if (dates.length === 0) return null;
  const shown = dates.slice(0, 8).join("、");
  return (
    <p className="text-muted">
      {title}：{shown}
      {dates.length > 8 ? ` 等 ${dates.length} 天` : ""}
    </p>
  );
}
