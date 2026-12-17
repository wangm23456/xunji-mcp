import { dateRelation, isDate, shanghaiToday, shiftDate } from "../dates.ts";
import { RELATION_LABEL } from "../format.ts";

export function DatePager({ date, onChange }: { date: string; onChange: (date: string) => void }) {
  const today = shanghaiToday();
  const relation = isDate(date) ? dateRelation(date, today) : "today";
  const tone = relation === "past" ? "border-past text-past" : relation === "future" ? "border-future text-future" : "border-today text-today";
  return (
    <div className={`flex flex-wrap items-center gap-2 rounded-2xl border-2 bg-surface p-2 ${tone}`}>
      <button type="button" className="rounded-xl px-3 py-2 text-sm" onClick={() => onChange(shiftDate(date, -1))} aria-label="前一天">
        前一天
      </button>
      <label className="grid text-sm">
        <span className="sr-only">日期</span>
        <input
          type="date"
          value={isDate(date) ? date : today}
          onChange={(event) => onChange(event.target.value)}
          className="rounded-xl border border-line bg-bg px-3 py-2"
        />
      </label>
      <button type="button" className="rounded-xl px-3 py-2 text-sm" onClick={() => onChange(shiftDate(date, 1))} aria-label="后一天">
        后一天
      </button>
      <button type="button" className="rounded-xl px-3 py-2 text-sm" onClick={() => onChange(today)}>
        今天
      </button>
      <span className="ml-auto rounded-full px-2 py-1 text-xs font-medium">{RELATION_LABEL[relation]}</span>
    </div>
  );
}
