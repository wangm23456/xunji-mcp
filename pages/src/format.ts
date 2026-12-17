export function formatNum(value: number | null | undefined, digits = 0): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return value.toLocaleString("zh-CN", { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

export function formatKg(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const digits = Number.isInteger(value) ? 0 : 1;
  return `${formatNum(value, digits)} kg`;
}

export function formatSet(weightKg: number | null, reps: number | null): string {
  const weight = weightKg === null ? "—" : `${formatNum(weightKg, Number.isInteger(weightKg) ? 0 : 1)} kg`;
  const times = reps === null ? "—" : formatNum(reps, Number.isInteger(reps) ? 0 : 1);
  return `${weight} × ${times}`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || seconds < 0) return "—";
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (hours > 0 && minutes > 0) return `${hours} 小时 ${minutes} 分`;
  if (hours > 0) return `${hours} 小时`;
  if (minutes > 0) return `${minutes} 分钟`;
  return `${seconds} 秒`;
}

export const MEAL_BASE: Record<string, string> = {
  morning: "早餐",
  noon: "午餐",
  night: "晚餐",
  preworkout: "练前",
  postworkout: "练后",
  unknown: "未分餐",
};

export function mealLabel(meal: string): string {
  if (meal.endsWith("-added")) {
    const base = meal.slice(0, -"-added".length);
    return `${MEAL_BASE[base] ?? base}加餐`;
  }
  return MEAL_BASE[meal] ?? meal;
}

export const BODY_LABELS: Record<string, string> = {
  weight: "体重",
  bodyfat: "体脂",
  neck: "颈围",
  chest: "胸围",
  weist: "腰围",
  shoulder: "肩围",
  bot: "臀围",
  arm_left: "左上臂",
  arm_right: "右上臂",
  forearm_left: "左前臂",
  forearm_right: "右前臂",
  leg_left: "左大腿",
  leg_right: "右大腿",
  cav_left: "左小腿",
  cav_right: "右小腿",
};

export const BODY_CHART_ORDER = ["weight", "bodyfat", "weist", "bot", "chest", "shoulder", "neck", "arm_left", "arm_right", "forearm_left", "forearm_right", "leg_left", "leg_right", "cav_left", "cav_right"];

export function bodyLabel(type: string): string {
  return BODY_LABELS[type] ?? type;
}

export function bodyUnit(type: string, unit: string | null): string {
  if (unit) return unit;
  if (type === "weight") return "kg";
  if (type === "bodyfat") return "%";
  return "cm";
}

export const COVERAGE_LABEL: Record<string, string> = {
  missing: "未同步",
  empty: "没有记录",
  present: "有记录",
  unreadable: "无法读取",
};

export const SYNC_STATUS: Record<string, string> = {
  ok: "成功",
  partial: "部分成功",
  rate_limited: "被限速",
  error: "失败",
};

export const SYNC_TRIGGER: Record<string, string> = {
  cron: "定时",
  manual: "手动",
};

export const RELATION_LABEL = { past: "过去", today: "今天", future: "未来" } as const;
