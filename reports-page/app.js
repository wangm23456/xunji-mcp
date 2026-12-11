const tabs = [
  { id: "daily", button: document.querySelector("#tab-daily"), panel: document.querySelector("#panel-daily"), hint: "选要生成的那一天。", title: "生成这一天的日报" },
  { id: "weekly", button: document.querySelector("#tab-weekly"), panel: document.querySelector("#panel-weekly"), hint: "选这一周里的任意一天，按周一到周日生成。", title: "生成这一周的周报" },
  { id: "monthly", button: document.querySelector("#tab-monthly"), panel: document.querySelector("#panel-monthly"), hint: "选这个月里的任意一天，按整月生成。", title: "生成这个月的月报" },
];

const status = document.querySelector("#status");
const report = document.querySelector("#report");
const period = document.querySelector("#period");
const periodHint = document.querySelector("#period-hint");
const generateTitle = document.querySelector("#generate-title");
const generateButton = document.querySelector("#generate-form button");
let current = "daily";

document.querySelector("#passphrase-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const value = document.querySelector("#passphrase").value;
  sessionStorage.setItem("xunji-owner-passphrase", value);
  setStatus("口令已保存在这个标签页里。");
  loadList();
});

document.querySelector("#generate-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const periodStart = periodStartFor(current, period.value);
  if (!periodStart) {
    setStatus("先选择日期。");
    return;
  }
  setStatus("正在生成…");
  const result = await api("/reports/api/generate", { method: "POST", body: JSON.stringify({ type: current, periodStart }) });
  if (!result) return;
  renderReport(result);
  await loadList();
  setStatus("报告已写入。");
});

document.querySelector("#sync-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  setStatus("正在同步一天…");
  const result = await api("/sync", { method: "POST" });
  if (!result) return;
  setStatus(`同步 ${result.date}：${result.status}。下一轮是 ${result.progress.nextDate}。`);
});

for (const tab of tabs) {
  tab.button.addEventListener("click", () => select(tab.id));
  tab.panel.addEventListener("beforematch", () => select(tab.id));
}

const saved = sessionStorage.getItem("xunji-owner-passphrase");
if (saved) document.querySelector("#passphrase").value = saved;

function select(id) {
  current = id;
  const chosen = tabs.find((tab) => tab.id === id);
  for (const tab of tabs) {
    const selected = tab.id === id;
    tab.button.setAttribute("aria-selected", selected ? "true" : "false");
    tab.button.toggleAttribute("focusgroupstart", selected);
    if (selected) tab.panel.removeAttribute("hidden");
    else tab.panel.setAttribute("hidden", "until-found");
  }
  periodHint.textContent = chosen.hint;
  generateTitle.textContent = "生成报告";
  generateButton.textContent = chosen.title;
  report.replaceChildren();
  loadList();
}

async function loadList() {
  const panel = tabs.find((tab) => tab.id === current).panel;
  panel.replaceChildren();
  if (!passphrase()) {
    panel.append(paragraph("先输入主人口令。"));
    return;
  }
  const payload = await api(`/reports/api/reports?type=${current}`);
  if (!payload) return;
  if (payload.reports.length === 0) {
    panel.append(paragraph("还没有这一类报告。"));
    return;
  }
  const list = document.createElement("ul");
  for (const item of payload.reports) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = `${item.periodStart} 至 ${item.periodEnd}，${item.content.training.workoutCount} 次训练，${item.content.training.setCount} 组`;
    button.addEventListener("click", () => renderReport(item));
    const li = document.createElement("li");
    li.append(button);
    list.append(li);
  }
  panel.append(list);
}

function renderReport(item) {
  const content = item.content;
  const completeness = item.completeness;
  report.replaceChildren();
  report.append(heading(`${label(item.type)} ${item.periodStart} 至 ${item.periodEnd}`));
  report.append(paragraph(`生成于 ${item.generatedAt}。训练 ${content.training.workoutCount} 次，共 ${content.training.setCount} 组。`));
  report.append(heading("动作", 3));
  if (content.training.exercises.length === 0) {
    report.append(paragraph("这段时间没有带重量的动作，或还没有训练记录。"));
  } else {
    const table = document.createElement("table");
    const head = document.createElement("tr");
    for (const name of ["动作", "组数", "最大重量 kg", "估算 1RM kg"]) {
      const cell = document.createElement("th");
      cell.scope = "col";
      cell.textContent = name;
      head.append(cell);
    }
    table.append(head);
    for (const exercise of content.training.exercises) {
      const row = document.createElement("tr");
      for (const value of [exercise.name, String(exercise.setCount), formatNumber(exercise.maxWeightKg), formatNumber(exercise.estimated1rmKg)]) {
        const cell = document.createElement("td");
        cell.textContent = value;
        row.append(cell);
      }
      table.append(row);
    }
    report.append(table);
  }
  report.append(heading("饮食", 3));
  const diet = content.diet.totals;
  report.append(paragraph(`已同步天数合计 ${diet.calories} kcal，蛋白质 ${diet.protein} g，脂肪 ${diet.fat} g，碳水 ${diet.carbs} g，${diet.recordCount} 条记录。`));
  report.append(heading("体重", 3));
  const weight = content.body.weight;
  if (!weight.first) report.append(paragraph("这段时间没有体重记录。"));
  else if (weight.delta === null) report.append(paragraph(`${weight.first.date} ${weight.first.value} ${weight.unit ?? ""}，只有一次，不算变化。`));
  else report.append(paragraph(`${weight.first.date} ${weight.first.value} → ${weight.last.date} ${weight.last.value} ${weight.unit ?? ""}，变化 ${weight.delta}。`));
  if (content.body.records.length > 0) {
    const records = document.createElement("ul");
    for (const entry of content.body.records) {
      const li = document.createElement("li");
      li.textContent = `${entry.date} ${entry.type} ${entry.value ?? "—"} ${entry.unit ?? ""}`;
      records.append(li);
    }
    report.append(records);
  }
  report.append(heading("数据是否齐全", 3));
  report.append(completenessList("没有同步到", completeness.missing));
  report.append(completenessList("同步过，但当天没有记录", completeness.empty));
  if (completeness.unreadable.workouts.length > 0) {
    report.append(paragraph(`训练原始数据无法读取：${completeness.unreadable.workouts.join("、")}`));
  }
}

function completenessList(title, groups) {
  const wrapper = document.createElement("div");
  const name = document.createElement("p");
  name.textContent = title;
  wrapper.append(name);
  const items = [
    ["训练", groups.workouts],
    ["饮食", groups.diet],
    ["身体", groups.body],
  ];
  const list = document.createElement("ul");
  for (const [labelText, dates] of items) {
    const li = document.createElement("li");
    li.textContent = dates.length === 0 ? `${labelText}：无` : `${labelText}：${dates.join("、")}`;
    if (dates.length > 0) li.className = "missing";
    list.append(li);
  }
  wrapper.append(list);
  return wrapper;
}

async function api(path, options = {}) {
  const secret = passphrase();
  if (!secret) {
    setStatus("先输入主人口令。");
    return null;
  }
  let response;
  try {
    response = await fetch(path, {
      ...options,
      headers: {
        Authorization: `Bearer ${secret}`,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
      },
    });
  } catch {
    setStatus("请求没有送到本站。");
    return null;
  }
  if (response.status === 401) {
    setStatus("口令不正确。");
    return null;
  }
  const text = await response.text();
  if (!response.ok) {
    setStatus(text || "请求失败。");
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    setStatus("响应不是 JSON。");
    return null;
  }
}

function periodStartFor(type, value) {
  if (!value) return "";
  if (type === "daily") return value;
  if (type === "monthly") return `${value.slice(0, 7)}-01`;
  const date = new Date(`${value}T00:00:00Z`);
  const weekday = date.getUTCDay();
  const mondayOffset = weekday === 0 ? -6 : 1 - weekday;
  date.setUTCDate(date.getUTCDate() + mondayOffset);
  return date.toISOString().slice(0, 10);
}

function passphrase() {
  return document.querySelector("#passphrase").value.trim();
}

function setStatus(message) {
  status.textContent = message;
}

function paragraph(message) {
  const node = document.createElement("p");
  node.textContent = message;
  return node;
}

function heading(message, level = 2) {
  const node = document.createElement(`h${level}`);
  node.textContent = message;
  return node;
}

function label(type) {
  if (type === "weekly") return "周报";
  if (type === "monthly") return "月报";
  return "日报";
}

function formatNumber(value) {
  return value === null || value === undefined ? "—" : String(value);
}
