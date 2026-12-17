import { isDate, rangeEnding, shanghaiToday } from "../dates.ts";

const PRESETS = [
  { label: "近7天", days: 7 },
  { label: "近28天", days: 28 },
  { label: "近90天", days: 90 },
  { label: "近一年", days: 366 },
];

export function RangePicker({ from, to, onChange }: { from: string; to: string; onChange: (from: string, to: string) => void }) {
  const today = shanghaiToday();
  return (
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid text-xs text-muted">
        开始
        <input type="date" value={from} onChange={(event) => onChange(event.target.value, to)} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink" />
      </label>
      <label className="grid text-xs text-muted">
        结束
        <input type="date" value={to} onChange={(event) => onChange(from, event.target.value)} className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink" />
      </label>
      <div className="flex flex-wrap gap-1">
        {PRESETS.map((preset) => {
          const range = rangeEnding(preset.days, today);
          const active = from === range.from && to === range.to;
          return (
            <button
              key={preset.days}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(range.from, range.to)}
              className={`rounded-full px-3 py-2 text-sm ${active ? "bg-accent text-accent-ink" : "bg-surface text-muted ring-1 ring-line"}`}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
      {!isDate(from) || !isDate(to) ? <p className="text-sm text-danger">日期格式应为 YYYY-MM-DD。</p> : null}
    </div>
  );
}
