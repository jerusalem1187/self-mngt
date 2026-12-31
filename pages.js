// V2 screens: Today, More, Calendar (daily journal), Stats, Modules, the entry form and the module editor.
// Everything shown is computed on the device by core.js from the merged records; text the user
// typed only ever goes into text nodes (dom.js), never into markup.
import { h, tpl, fill, cnDate, parseDay, bar, sizeBars } from "./dom.js";
import { box, dot, modHead, modSign, pageHead, seg } from "./parts.js";
import { currentWindow, fmtNum, homePage, openQuestions, quickField, quickRecord, reviewButton } from "./home.js";
import { mottoBlock } from "./motto.js";
import { pledgeStrip, rulesLine } from "./views.js";
import { todoCard, todoJournal, todoStats } from "./todo-ui.js";
import { moneyCard, moneyJournal, moneyStats } from "./money-ui.js";
import { filterMoney, summarize as totals, yuan } from "./money.js";
import * as C from "./core.js";

const WEEK = ["一", "二", "三", "四", "五", "六", "日"];
const WD_NAMES = ["日", "一", "二", "三", "四", "五", "六"];
const SEC = { now: "现在可以做", later: "稍后", past: "已过时段", done: "已完成", off: "今天不用做" };

function lab(status, extra = "") {
  if (!status) return null;
  return h("span", { class: `lab lab-${status}` }, C.LABEL[status] || status, extra);
}

function syncMark(status, mode) {
  if (status === "pending") return h("span", { class: "mark wait" }, mode === "demo" ? "演示，不上传" : "等待同步");
  if (status === "sent") return h("span", { class: "mark sent" }, "已同步，待读回");
  return null;
}

function progText(p, unit = "") {
  if (!p) return "";
  const u = p.unit || unit;
  if (p.target <= 1 && !u) return p.met ? "已完成" : "未完成";
  return `${fmtNum(p.value)} / ${fmtNum(p.target)} ${u}`.trim();
}

function scheduleText(def) {
  const s = def.schedule || {};
  switch (s.kind) {
    case "weekdays": return `每周${(s.days || []).map((d) => WD_NAMES[d]).join("、") || "（未选）"}`;
    case "weekly_n": return `每周任意 ${s.n || 1} 天`;
    case "every_n": return `每隔 ${s.n || 1} 天`;
    case "monthdays": return `每月 ${(s.days || []).join("、")} 日`;
    case "trading": return "A 股交易日";
    default: return "每天";
  }
}

function windowsText(def) {
  const ws = (def.windows || []).filter((w) => C.parseHM(w.s) !== null && C.parseHM(w.e) !== null);
  if (!ws.length) return "全天";
  const t = ws.map((w) => {
    const cross = C.parseHM(w.e) <= C.parseHM(w.s);
    const days = Array.isArray(w.days) && w.days.length ? `（周${w.days.map((d) => WD_NAMES[d]).join("、")}）` : "";
    return `${w.s}–${cross ? "次日 " : ""}${w.e}${days}`;
  }).join("、");
  return ws.length > 1 ? `${t} · ${def.windowMode === "each" ? "每个时段分别完成" : "任选一个时段"}` : t;
}

function goalText(def, target = null) {
  const g = def.goal || {};
  const f = (def.fields || []).find((x) => x.key === g.field);
  const unit = f ? (f.type === "duration" ? "分钟" : f.unit || (f.type === "count" ? "次" : "")) : "";
  switch (g.kind) {
    case "total": return `累计 ${target ?? g.target} ${unit}`;
    case "weekly": return `每周 ${g.target} ${unit || "次"}`;
    case "fields": return "必填项填齐";
    case "subtasks": return `子任务 ${(g.items || []).length} 项全部完成`;
    default: return "完成一次";
  }
}

// ---------------------------------------------------------------- Today

function linkTask(task, ctx) {
  const { state, overlay, rules, actions } = ctx;
  const link = (left, text, label, screen) => ({ section: left ? "now" : "done", node: h("section", { class: "card pad task", data: { mid: task.mid } },
    modHead(task.def), h("p", { class: "muted" }, text),
    left ? h("button", { type: "button", class: "btn soft wide", on: { click: () => actions.go(screen, "today") } }, label) : null) });
  if (task.def.template === "recall") {
    const left = state.recall.ready.filter((c) => !overlay.recall[c.id]).length;
    return link(left, left ? `今天还有 ${left} 张卡` : "今天没有要复习的卡了", "去复习", "recall");
  }
  if (task.def.template === "rules") return link(rules.left, rulesLine(rules), "去记规则", "rules");
  return null;
}

function windowLine(task) {
  const { def, windows, ev, section } = task;
  if (!windows || !windows.length) return null;
  const parts = [];
  for (const w of windows) {
    const mark = ev.each && w.progress.met ? "（已完成）" : "";
    if (w.allDay) parts.push(section === "done" ? "全天" : `全天 · 今天还剩 ${C.fmtLeft(w.left)}`);
    else if (w.state === "now") parts.push(`${w.label} · 还剩 ${C.fmtLeft(w.left)}${mark}`);
    else if (w.state === "later") parts.push(`${w.label} · ${C.fmtLeft(w.startsIn)}后开始${mark}`);
    else parts.push(`${w.label} · 已过${mark}`);
  }
  let rule = "";
  if (section === "past") rule = def.strict === "strict" ? "严格模式：窗口外记录不算完成" : def.strict === "free" ? "" : "柔性模式：现在补上会标注「超时」";
  return h("p", { class: "task-w muted" }, parts.join("；"), rule ? h("span", { class: "task-rule" }, ` · ${rule}`) : null);
}

function entryLine(ctx, def, date, e, { actions, mode, store }, withEdit = false) {
  const c = C.classify(def, date, e, ctx.ix.cutoff);
  const v = e.values || {};
  const at = C.localParts(e.at);
  const t = at.date === date ? C.fmtHM(at.min) : `${cnDate(at.date)} ${C.fmtHM(at.min)}`;
  let text;
  if (def.template === "exercise") text = [`${v.minutes || 0} 分钟`, v.item, v.intensity ? `${v.intensity}强度` : "", v.note].filter(Boolean).join(" · ");
  else text = summarize(def, v, e.level);
  const st = store.status(e.id);
  return h("li", {},
    h("span", { class: "entry-t" }, h("b", { class: "num" }, t), " ", text),
    c.label !== "ontime" ? lab(c.label, c.counts ? "" : " · 不计完成") : null,
    syncMark(st, mode),
    withEdit && def.template !== "exercise" ? h("button", { type: "button", class: "btn small", on: { click: () => actions.openForm(def.mid, date, { editId: e.id }) } }, "修改") : null,
    h("button", { type: "button", class: "btn small", data: { act: "undo" }, on: { click: () => actions.undoRecord(e.id, `${def.name} ${t} ${text}`) } }, st === "pending" ? "撤销" : "删除"));
}

function summarize(def, v, level) {
  const out = [];
  for (const f of C.fieldsFor(def, level)) {
    const x = v[f.key];
    if (!C.filled(f, x)) continue;
    if (f.type === "check") out.push(f.label);
    else if (Array.isArray(x)) out.push(`${f.label} ${x.join("、")}`);
    else if (f.type === "text") out.push(String(x).split("\n")[0].slice(0, 40));
    else out.push(`${f.label} ${x}${f.type === "duration" ? " 分钟" : f.unit || ""}`);
  }
  return out.join(" · ") || "（空）";
}

function exerciseBody(task, ctx) {
  const { actions, store } = ctx;
  const { date, ev } = task;
  const opt = store.draft(`ex-opts|${date}`) || {};
  const pick = (key, label, options) => h("label", { class: "form-row" }, h("span", {}, label),
    h("select", { class: "field", data: { exopt: key }, on: { change: (e) => actions.saveDraft(`ex-opts|${date}`, { ...(store.draft(`ex-opts|${date}`) || {}), [key]: e.target.value }) } },
      h("option", { value: "" }, "（不填）"), options.map((o) => h("option", { value: o, selected: opt[key] === o }, o))));
  const note = h("input", { class: "field", placeholder: "备注（可不填）", value: opt.note || "", "aria-label": "备注",
    on: { input: (e) => actions.saveDraft(`ex-opts|${date}`, { ...(store.draft(`ex-opts|${date}`) || {}), note: e.target.value }, false) } });
  const add = (m) => actions.addExercise(date, Number(m), ev.each ? currentWindow(task)?.idx : undefined);
  const custom = h("input", { type: "number", inputmode: "numeric", min: "1", max: "600", class: "field", placeholder: "手填分钟数", "aria-label": "手填分钟数" });
  const entries = ev.entries;
  const legacy = ctx.ix.legacy.filter((r) => r.date === date);
  return [
    h("p", { class: "task-why" }, `今天目标 ${ev.floor.need} 分钟。${ev.floor.reason}`),
    ev.status === "exempt" ? h("p", { class: "muted" }, ev.autoRest ? "近 7 天中高强度够了，今天算计划休息。" : `今天${C.EXC[(ev.exception || {}).kind] || "请假"}，不算漏。`) : null,
    h("div", { class: "steps" }, [5, 10, 20, 30, 60].map((m) => h("button", { type: "button", class: "btn", data: { act: `ex-${m}` }, on: { click: () => add(m) } },
      h("b", { class: "num" }, String(m)), " ", h("small", {}, "分钟")))),
    h("div", { class: "row" }, custom, h("button", { type: "button", class: "btn soft", data: { act: "ex-custom" }, on: { click: () => {
      const n = Number.parseInt(custom.value, 10);
      if (!(n > 0 && n <= 600)) { custom.focus(); return; }
      add(n);
    } } }, "记下")),
    h("details", { class: "more", data: { keep: "ex-opts" } }, h("summary", {}, "项目与备注", tpl("i-chev")),
      pick("item", "项目", C.EXERCISE_FIELDS[1].options), pick("intensity", "强度", C.EXERCISE_FIELDS[2].options), note),
    entries.length || legacy.length ? h("ul", { class: "entries" },
      legacy.map((r) => h("li", {}, h("span", { class: "entry-t" }, `旧版记录：${{ move: "日常活动", hard: "中高强度", sick: "生病", travel: "出行", bed: "按时睡觉" }[r.kind] || r.kind}${r.minutes ? ` ${r.minutes} 分钟` : ""}`))),
      entries.map((e) => entryLine(ctx, task.def, date, e, ctx))) : null,
    h("details", { class: "more", data: { keep: "ex-exc" } }, h("summary", {}, "休息与调整", tpl("i-chev")),
      h("div", { class: "trio" }, ["rest", "sick", "travel"].map((k) => h("button", { type: "button", class: "btn", data: { act: `exc-${k}` },
        on: { click: () => actions.addException("exercise", date, k) } }, C.EXC[k]))),
      targetAdjust(ctx, "exercise", date),
      h("p", { class: "muted" }, "例外日不算漏，也不算接上，第二天的目标不变。")),
  ];
}

function targetAdjust(ctx, mid, date) {
  const box = h("input", { type: "number", inputmode: "numeric", min: "1", max: "600", class: "field", placeholder: "临时目标", "aria-label": "临时目标" });
  return h("div", { class: "row" }, box, h("button", { type: "button", class: "btn soft", data: { act: "exc-target" }, on: { click: () => {
    const n = Number.parseInt(box.value, 10);
    if (!(n > 0)) { box.focus(); return; }
    ctx.actions.addException(mid, date, "target", { value: n });
  } } }, "只改今天"));
}

/** Why today asks for less than usual, on the card of a module that was missed. */
function comebackLine(task) {
  const back = C.comeback(task);
  if (!back) return null;
  return h("p", { class: "task-why" }, task.ev.recovery.reason, back.need < back.full ? `平时是 ${C.doseText(task.def, back.full)}。` : "");
}

function customBody(task, ctx) {
  const { actions, store } = ctx;
  const { def, date, ev } = task;
  const { field, type } = quickField(def) || {};
  const tap = (act, amount, cls, ...label) => h("button", { type: "button", class: `btn ${cls}`, data: { act }, on: { click: () => quickRecord(task, ctx, amount) } }, label);
  const quick = type === "minutes" ? h("div", { class: "steps" }, [5, 10, 20, 30].map((m) => tap(`q-${def.mid}-${m}`, m, "", h("b", { class: "num" }, String(m)), " ", h("small", {}, "分钟"))))
    : type === "count" ? tap(`q-${def.mid}-1`, 1, "soft wide", `+1 ${C.goalUnit(def)}`)
      : type ? tap(`q-${def.mid}-check`, true, "soft wide", field ? `完成：${field.label}` : "完成") : null;
  const now = currentWindow(task);
  const win = now && !now.allDay ? now.idx : ev.each ? (task.windows || []).find((w) => !w.progress.met)?.idx : undefined;
  const hasDraft = Boolean(store.draft(`form|${def.mid}|${date}|`));
  return [
    comebackLine(task),
    quick,
    h("button", { type: "button", class: "btn wide", data: { act: `form-${def.mid}` }, on: { click: () => actions.openForm(def.mid, date, { win }) } }, hasDraft ? "继续填写（有草稿）" : "填写"),
    ev.entries.length ? h("ul", { class: "entries" }, ev.entries.map((e) => entryLine(ctx, def, date, e, ctx, true))) : null,
  ];
}

function marketBody(task, ctx) {
  const { def, date, ev } = task;
  const asked = openQuestions(task, ctx).length;
  return [
    comebackLine(task),
    asked ? h("p", { class: "task-why" }, `上个交易日留下 ${asked} 个待验证问题，写复盘时先核对。`) : null,
    reviewButton(task, ctx),
    ev.entries.length ? h("ul", { class: "entries" }, ev.entries.map((e) => entryLine(ctx, def, date, e, ctx, true))) : null,
  ];
}

/** `alone`: the page already carries the module's name. */
function taskCard(task, ctx, alone = false) {
  const { def, ev } = task;
  const labels = [ev.label ? lab(ev.label) : ev.status === "exempt" ? lab("exempt") : task.weekDone ? h("span", { class: "lab lab-ontime" }, "本周已够") : null,
    task.remindDue ? h("span", { class: "lab lab-remind" }, "提醒") : null].filter(Boolean);
  const head = !alone ? modHead(def, labels) : labels.length ? h("div", { class: "task-h" }, labels) : null;
  const p = ev.progress;
  const prog = def.template === "market" ? null : h("p", { class: "task-p" },
    h("span", { class: "num" }, progText(p)), p && p.target > 1 ? bar(p.value, p.target) : null,
    task.week ? h("span", { class: "muted" }, task.week.kind === "days" ? ` 本周 ${task.week.value} / ${task.week.target} 天` : ` 本周 ${fmtNum(task.week.value)} / ${task.week.target}`) : null);
  let body;
  if (task.section === "off") body = h("p", { class: "muted" }, ev.holiday ? "今天休市" : ev.plan === "paused" ? "已暂停" : "今天没有安排");
  else if (def.template === "exercise") body = exerciseBody(task, ctx);
  else if (def.template === "market") body = marketBody(task, ctx);
  else body = customBody(task, ctx);
  return h("section", { class: `card pad task sec-${task.section}`, data: { mid: task.mid, section: task.section } },
    head, windowLine(task), task.section === "off" ? null : prog, body);
}

export function renderToday(root, ctx) {
  const { ix, now, mode, actions, ui } = ctx;
  const tasks = C.todayTasks(ix, now);
  const back = ctx.back("today");
  if (ui.home !== "all") {
    const detail = tasks.find((t) => t.mid === ui.home && t.section !== "link");
    if (!detail) { fill(root, homePage(tasks, ctx)); return; }
    fill(root, h("div", { class: "col" }, pageHead(ctx, { title: detail.def.name, back }), taskCard(detail, ctx, true)));
    sizeBars(root);
    return;
  }
  const groups = { now: [], later: [], past: [], done: [], off: [] };
  let motto = null;
  let money = null;
  for (const t of tasks) {
    if (t.def.template === "todo") {
      if (t.def.status === "active") groups.now.push(todoCard(ctx, t.def));
      continue;
    }
    if (t.def.template === "motto") { if (t.def.status === "active") motto = mottoBlock(ctx.mottos, ctx.today); continue; }
    if (t.section === "link") {
      if (t.def.status !== "active") continue;
      if (t.def.template === "money") { money = moneyCard(ctx, t.def); continue; }
      const l = linkTask(t, ctx);
      if (l) groups[l.section].push(l.node);
      continue;
    }
    groups[t.section].push(taskCard(t, ctx));
  }
  const p = C.localParts(now);
  const reminders = tasks.filter((t) => t.remindDue);
  const fold = (key, list) => (list.length ? h("details", { class: "more today-fold", data: { keep: `today-${key}` } },
    h("summary", {}, `${SEC[key]}（${list.length}）`, tpl("i-chev")), h("div", { class: "stack" }, list)) : null);
  fill(root, h("div", { class: "col" },
    pageHead(ctx, { title: "全部安排", back, lead: `${cnDate(ctx.today)} ${C.fmtHM(p.min)} · 当前 ${groups.now.length} · 稍后 ${groups.later.length} · 已完成 ${groups.done.length}` }),
    motto,
    mode === "demo" && ui.demoNow ? h("p", { class: "notice" }, tpl("i-shield"), h("span", {}, `演示时间：${p.date} ${C.fmtHM(p.min)}`)) : null,
    reminders.length ? h("p", { class: "notice" }, tpl("i-shield"), h("span", {}, `提醒：${reminders.map((t) => t.def.name).join("、")} 到时间了。`)) : null,
    groups.now.length ? h("div", { class: "stack" }, groups.now) : h("p", { class: "empty" }, "现在这个时段没有要做的事。"),
    fold("later", groups.later), fold("past", groups.past), fold("done", groups.done), fold("off", groups.off),
    money,
    // Pledges still come from the state file (PR 2). They sit under the V2 list, not inside it.
    pledgeStrip(ctx),
    h("p", { class: "muted foot" }, "首页只显示没隐藏的模块；排期和进度在本机计算，离线也能记。"),
    h("button", { type: "button", class: "btn wide", on: { click: () => { actions.pickDate(ctx.today); actions.go("calendar", "today"); } } }, "看今天的手记")));
  sizeBars(root);
}

// ---------------------------------------------------------------- More

/** Everything that is not on the tab bar, each with a line on how it stands. */
export function renderMore(root, ctx) {
  const { ix, today, actions, rules, money } = ctx;
  const month = totals(filterMoney(money, { month: today.slice(0, 7) }));
  const yesterday = C.addDays(today, -1);
  // Under 严格 a record written later never counts, so there is nothing to make up for.
  const missed = C.journal(ix, yesterday, today).modules.some(({ def, ev }) => ev.status === "missed" && def.strict !== "strict" && Number(def.backfill ?? 3) >= 1);
  const count = (status) => C.moduleIds(ix).filter((mid) => C.latestDef(ix, mid).status === status).length;
  const paused = count("paused");
  const row = (screen, icon, title, text) => h("button", { type: "button", class: "nav-row", data: { go: screen }, on: { click: () => actions.go(screen) } },
    box(tpl(icon)), h("span", { class: "nav-t" }, h("b", {}, title), h("span", {}, text)), tpl("i-next"));
  const group = (title, ...rows) => h("section", { class: "group-list" }, h("h2", { class: "group-h" }, title), h("div", { class: "flush" }, rows));
  fill(root, h("div", { class: "col" }, pageHead(ctx, { title: "更多", note: "功能与设置" }),
    group("记录", row("money", "i-wallet", "账本", month.count ? `本月支出 ${yuan(month.out)}` : "本月还没记账"),
      row("rules", "i-checks", "规则", rulesLine(rules))),
    group("回顾", row("calendar", "i-calendar", "日历与每日手记", missed ? "昨天有漏记，可以补记" : "选一天，看当天的手记"),
      row("stats", "i-stats", "统计", "每周、每月的完成和漏记")),
    group("管理", row("modules", "i-modules", "模块", `${count("active")} 个进行中${paused ? `，${paused} 个暂停` : ""}`),
      row("settings", "i-settings", "设置", "外观、私有仓库、提醒"))));
}

// ---------------------------------------------------------------- Calendar and the daily journal

const DAY = {
  done: ["done", "都完成"], part: ["part", "部分"], miss: ["miss", "有漏记"], open: ["open", "进行中"],
  free: ["free", "无安排"], some: ["some", "有记录"], future: ["next", "还没到"],
};

/** The days of a month: { cells, marks }, where `marks` are the states that occur (the legend explains those). */
function monthCells(ix, month, today, selected, actions, todoDates) {
  const first = C.monthStart(month);
  const marks = new Set();
  const cells = Array.from({ length: (C.weekday(first) + 6) % 7 }, () => h("span", { "aria-hidden": "true" }));
  for (const d of C.eachDay(first, C.monthEnd(month))) {
    const mark = C.dayMark(ix, d, today);
    const [kind, label] = DAY[mark];
    marks.add(mark);
    cells.push(h("button", { type: "button", class: `day${mark === "future" ? " future" : ""}${d === today ? " is-today" : ""}`,
      "aria-label": `${cnDate(d)}：${label}${todoDates.has(d) ? "，有待办" : ""}`, "aria-pressed": String(d === selected), data: { date: d },
      on: { click: () => actions.pickDate(d) } }, h("b", { class: "num" }, String(parseDay(d).d)),
      h("span", { class: "day-m" }, dot(kind), todoDates.has(d) ? h("i", { class: "has-todo", "aria-hidden": "true" }) : null)));
  }
  return { cells, marks };
}

function moduleJournal(item, ctx, date) {
  const { def, ev, legacy, questions } = item;
  const { actions, today, store, mode } = ctx;
  const kids = [];
  let target = "";
  if (def.template === "exercise") target = `当时目标：${ev.floor.need} 分钟 · ${ev.floor.reason}`;
  else target = `当时设置：${scheduleText(def)} · ${windowsText(def)} · ${goalText(def)} · ${C.STRICT[def.strict || "flex"]}`;
  kids.push(modHead(def, lab(ev.status === "none" ? (ev.entries.length ? null : "none") : ev.status)));
  kids.push(h("p", { class: "muted small" }, target));
  if (def.template !== "exercise" && ev.recovery && ev.recovery.need < ev.recovery.full && ev.plan === "due") kids.push(h("p", { class: "muted small" }, `当天目标：${ev.recovery.reason}`));
  if (ev.exception) kids.push(h("p", { class: "muted" }, `例外：${C.EXC[ev.exception.kind] || ev.exception.kind}${ev.exception.note ? ` · ${ev.exception.note}` : ""}`));
  if (def.template === "exercise") {
    const list = ev.entries;
    if (legacy.length || list.length) {
      kids.push(h("ul", { class: "entries" },
        legacy.map((r) => h("li", {}, h("span", { class: "entry-t" }, `旧版记录：${{ move: "日常活动", hard: "中高强度", sick: "生病", travel: "出行", bed: "按时睡觉" }[r.kind] || r.kind}${r.minutes ? ` ${r.minutes} 分钟` : ""}`), syncMark(store.status(r.id), mode))),
        list.map((e) => entryLine(ctx, def, date, e, ctx))));
    }
    kids.push(h("p", { class: "stat sm" }, h("b", { class: "stat-n num" }, `${ev.floor.minutes}`), h("span", { class: "stat-l" }, `分钟合计 / 目标 ${ev.floor.need}`)));
  } else if (def.template === "market") {
    for (const e of ev.entries) kids.push(marketView(def, e, ctx, date));
    if (questions && (questions.due.length || questions.later.length) && !ev.entries.length) {
      kids.push(h("p", { class: "muted" }, `待验证问题 ${questions.due.length} 个，未到验证期 ${questions.later.length} 个。`));
    }
  } else {
    for (const e of ev.entries) kids.push(customView(def, e, ctx, date));
  }
  const days = C.diffDays(date, today);
  const backfill = Number(def.backfill ?? 3);
  if (date === today || (days > 0 && days <= backfill && ev.plan !== "none")) {
    if (def.template === "exercise") {
      kids.push(h("button", { type: "button", class: "btn wide", data: { act: `j-add-${def.mid}` }, on: { click: () => actions.openForm(def.mid, date, {}) } }, date === today ? "记一笔" : "补记一笔"));
    } else if (!(def.template === "market" && ev.entries.length)) {
      kids.push(h("button", { type: "button", class: "btn wide", data: { act: `j-add-${def.mid}` }, on: { click: () => actions.openForm(def.mid, date, {}) } }, date === today ? "填写" : "补记"));
    }
  } else if (days > backfill && ev.status === "missed") {
    kids.push(h("p", { class: "muted small" }, `超过 ${backfill} 天，不能再补记。`));
  }
  return h("section", { class: "card pad jmod", data: { mid: def.mid } }, kids);
}

function fieldValueNode(f, v) {
  if (f.type === "check") return v === true ? "是" : "否";
  if (Array.isArray(v)) return v.join("、");
  if (f.type === "rating") return `${v} / 5`;
  if (f.type === "duration") return `${v} 分钟`;
  return `${v}${f.unit ? ` ${f.unit}` : ""}`;
}

function entryMeta(def, e, ctx, date) {
  const c = C.classify(def, date, e, ctx.ix.cutoff);
  const at = C.localParts(e.at);
  const rec = C.localParts(e.rec0 || e.rec);
  const st = ctx.store.status(e.id);
  return h("p", { class: "entry-meta muted" },
    `发生 ${at.date === date ? "" : `${cnDate(at.date)} `}${C.fmtHM(at.min)} · 录入 ${rec.date === at.date ? "" : `${cnDate(rec.date)} `}${C.fmtHM(rec.min)}`,
    e.replaces ? ` · 改过（${C.fmtHM(C.localParts(e.rec).min)}）` : "", " ", lab(c.label, c.counts ? "" : " · 不计完成"), syncMark(st, ctx.mode),
    h("button", { type: "button", class: "btn small", on: { click: () => ctx.actions.openForm(def.mid, date, { editId: e.id }) } }, "修改"),
    h("button", { type: "button", class: "btn small", data: { act: "undo" }, on: { click: () => ctx.actions.undoRecord(e.id, `${def.name} ${cnDate(date)}`) } }, st === "pending" ? "撤销" : "删除"));
}

function customView(def, e, ctx, date) {
  const v = e.values || {};
  return h("div", { class: "jentry" }, entryMeta(def, e, ctx, date),
    h("dl", { class: "kv" }, C.fieldsFor(def).filter((f) => C.filled(f, v[f.key])).map((f) => [h("dt", {}, f.label), h("dd", { class: "pre" }, fieldValueNode(f, v[f.key]))])));
}

function marketView(def, e, ctx, date) {
  const v = e.values || {};
  const kids = [entryMeta(def, e, ctx, date), h("p", { class: "muted small" }, `${C.MARKET_LEVELS[e.level || def.level || "std"]}记录`)];
  const checks = (v.checks || []).filter((c) => c && c.qid);
  if (checks.length) {
    const asked = C.questionsFor(ctx.ix, C.addDays(date, 1), def.mid);
    const all = [...asked.due, ...asked.later, ...asked.closed];
    kids.push(h("h4", {}, "核对上次的问题"), h("ul", { class: "plain" }, checks.map((c) => {
      const q = all.find((x) => x.qid === c.qid);
      return h("li", {}, h("b", {}, C.VERDICT[c.verdict] || "已保留"), "：", q ? q.text : "（原问题已删除）", c.reason ? h("span", { class: "pre muted" }, `\n原因：${c.reason}`) : null);
    })));
  }
  const shown = C.fieldsFor(def, e.level).filter((f) => f.key !== "pnl" && C.filled(f, v[f.key]));
  kids.push(h("dl", { class: "kv" }, shown.map((f) => [h("dt", {}, f.label), h("dd", { class: "pre" }, fieldValueNode(f, v[f.key]))])));
  const qs = (v.questions || []).filter((q) => q && String(q.text || "").trim());
  if (qs.length) kids.push(h("h4", {}, "留给下个交易日验证"), h("ul", { class: "plain" }, qs.map((q) => h("li", { class: "pre" }, q.text, q.due ? h("span", { class: "muted" }, `（${q.due} 验证）`) : null))));
  if (C.filled({ type: "number" }, v.pnl)) kids.push(h("p", { class: "muted" }, `盈亏（单独记录）：${v.pnl} 元`));
  return h("div", { class: "jentry" }, kids);
}

export function renderCalendar(root, ctx) {
  const { ix, today, actions, ui, mode, store } = ctx;
  const selected = ui.calDate || today;
  const month = ui.calMonth || selected;
  const j = C.journal(ix, selected, today);
  const todoDates = new Set(ctx.todos.map((x) => x.done || x.due).filter(Boolean));
  const todos = todoJournal(ctx, selected);
  const money = moneyJournal(ctx, selected);
  const draftKey = `summary|${selected}`;
  const draft = store.draft(draftKey);
  const summaryBox = h("textarea", { class: "field area", rows: "4", id: "summary-box", "aria-label": "日末总结", placeholder: "日末总结（可不写）",
    on: { input: (e) => actions.saveDraft(draftKey, { text: e.target.value }, false) } }, draft ? draft.text : (j.summary ? j.summary.text : ""));
  const prevM = C.addDays(C.monthStart(month), -1);
  const nextM = C.addDays(C.monthEnd(month), 1);
  const [y, m] = month.split("-").map(Number);
  const { cells, marks } = monthCells(ix, month, today, selected, actions, todoDates);
  fill(root, h("div", { class: "col" },
    pageHead(ctx, { title: "日历", back: ctx.back("calendar") }),
    h("section", { class: "card pad", "aria-label": "月历" },
      h("div", { class: "monthnav" },
        h("button", { type: "button", class: "btn small", "aria-label": "上个月", on: { click: () => actions.setUi({ calMonth: prevM }) } }, "‹"),
        h("b", { class: "num grow" }, `${y}年${m}月`),
        h("button", { type: "button", class: "btn small", "aria-label": "下个月", on: { click: () => actions.setUi({ calMonth: nextM }) } }, "›"),
        h("button", { type: "button", class: "btn small", on: { click: () => actions.setUi({ calMonth: today, calDate: today }) } }, "今天")),
      h("div", { class: "days" }, WEEK.map((w) => h("span", { class: "days-h", "aria-hidden": "true" }, w)), cells),
      h("ul", { class: "legend" }, Object.keys(DAY).filter((k) => k !== "future" && marks.has(k)).map((k) => h("li", {}, dot(DAY[k][0]), DAY[k][1])),
        todoDates.size ? h("li", {}, h("i", { class: "has-todo", "aria-hidden": "true" }), "有待办") : null)),
    h("h2", { class: "group-h", id: "journal-h" }, `每日手记 · ${cnDate(selected)}`),
    selected > today ? h("p", { class: "muted" }, "这一天还没到。") : null,
    todos, money,
    j.modules.length ? j.modules.map((it) => moduleJournal(it, ctx, selected)) : !todos && !money && !j.summary ? h("p", { class: "empty" }, "这一天没有安排，也没有记录。") : null,
    selected <= today ? dayExceptions(ctx, selected, j) : null,
    selected <= today ? h("section", { class: "card pad", "aria-labelledby": "sum-h" }, h("h3", { id: "sum-h" }, "日末总结"),
      summaryBox,
      j.summary ? h("p", { class: "muted small" }, `已保存 ${C.fmtHM(C.localParts(j.summary.rec).min)}`, syncMark(store.status(j.summary.id), mode)) : null,
      h("button", { type: "button", class: "btn wide", data: { act: "save-summary" }, on: { click: () => actions.saveSummary(selected, summaryBox.value) } }, "保存总结")) : null));
}

function dayExceptions(ctx, date, j) {
  const { ix, actions, store, mode } = ctx;
  const mods = C.homeOrder(ix).ids.map((mid) => C.defAt(ix, mid, date)).filter((d) => d && C.TRACKED.has(d.template || "custom") && d.status !== "archived");
  const sel = h("select", { class: "field", "aria-label": "哪个模块" }, h("option", { value: "*" }, "全部模块"), mods.map((d) => h("option", { value: d.mid }, d.name)));
  const kinds = ["rest", "sick", "travel", "leave"];
  return h("details", { class: "more card pad", data: { keep: "day-exc" } }, h("summary", {}, `这一天的例外（${j.exceptions.length}）`, tpl("i-chev")),
    j.exceptions.length ? h("ul", { class: "entries" }, j.exceptions.map((e) => {
      const what = `${e.mid === "*" ? "全部模块" : (C.latestDef(ix, e.mid) || { name: e.mid }).name}：${C.EXC[e.kind] || e.kind}${e.kind === "target" ? ` ${e.value}` : ""}`;
      return h("li", {}, h("span", { class: "entry-t" }, what), syncMark(store.status(e.id), mode),
        h("button", { type: "button", class: "btn small", data: { act: "undo-exc" }, on: { click: () => actions.undoRecord(e.id, what) } }, "取消"));
    })) : null,
    sel, h("div", { class: "duo" }, kinds.map((k) => h("button", { type: "button", class: "btn", data: { act: `dexc-${k}` }, on: { click: () => actions.addException(sel.value, date, k) } }, C.EXC[k]))),
    dayTarget(ctx, date, sel),
    h("p", { class: "muted" }, "例外日不计入应完成次数。休市日在「模块 › 市场复盘」里设置。"));
}

/** 临时调整目标 for the module picked above (exercise minutes, or a custom module's daily total). */
function dayTarget(ctx, date, sel) {
  const box = h("input", { type: "number", inputmode: "numeric", min: "1", class: "field", placeholder: "这一天的临时目标", "aria-label": "这一天的临时目标" });
  return h("div", { class: "row" }, box, h("button", { type: "button", class: "btn soft", data: { act: "dexc-target" }, on: { click: () => {
    const n = Number(box.value);
    if (!(n > 0) || sel.value === "*") { (sel.value === "*" ? sel : box).focus(); return; }
    ctx.actions.addException(sel.value, date, "target", { value: n });
  } } }, "调整目标"));
}

// ---------------------------------------------------------------- Stats

const monthDay = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;

/** How often a single miss was made good the next time, and how many days were missed in each week. */
function comebackStats(r, span) {
  if (!r) return null;
  const closed = r.saves + r.breaches;
  const stat = (n, label) => h("span", { class: "stat sm" }, h("b", { class: "stat-n num" }, n), h("span", { class: "stat-l" }, label));
  return h("div", { class: "back-stats" },
    h("p", { class: "stats" },
      stat(closed ? `${Math.round((r.saves / closed) * 100)}%` : "—", closed ? `隔天接上（${r.saves} / ${closed} 次）` : r.open ? "隔天接上（等下一次）" : "隔天接上（没漏过）"),
      stat(String(r.missed), span === "week" ? "这周漏记" : "这个月漏记")),
    span === "month" && r.missed ? h("p", { class: "muted small" }, `每周漏记：${r.weeks.map((w) => `${monthDay(w.from)} 起 ${w.missed} 次`).join(" · ")}`) : null);
}

// A day that was not owed (rest, paused) has no mark, like one without a plan.
const STATUS_DOT = { ontime: "done", late: "late", backfill: "backfill", missed: "miss", exempt: "free", pending: "open", next: "next", some: "some" };
const MADE = ["ontime", "late", "backfill"];

/** A weekly goal is met or missed by the week. Its days only say that something was recorded. */
const byWeek = (def) => (def.goal || {}).kind === "weekly" && (def.schedule || {}).kind !== "weekly_n";

/** One dot per day, in weeks from Monday. A month leaves out the weeks in which nothing was planned. */
function dayStrip(ix, def, s, from, to, span) {
  const known = new Map(s.days.map((d) => [d.date, byWeek(def) && MADE.includes(d.status) ? "some" : d.status]));
  const status = (d) => known.get(d) || (d < from || d > to || d <= (s.days.at(-1)?.date || "") || ["none", "paused"].includes(C.planOn(ix, def.mid, d).plan) ? "none" : "next");
  const days = [...C.eachDay(C.weekStart(from), C.addDays(C.weekStart(to), 6))];
  const weeks = Array.from({ length: days.length / 7 }, (_, i) => days.slice(i * 7, i * 7 + 7).map((d) => [d, status(d)]))
    .filter((week) => span === "week" || week.some(([, st]) => !["none", "paused"].includes(st)));
  const cell = ([d, st]) => (STATUS_DOT[st] ? h("span", { title: `${d} ${{ some: "有记录", next: "还没到" }[st] || C.LABEL[st]}` }, dot(STATUS_DOT[st])) : h("span"));
  return h("div", { class: `strip strip-${span}`, "aria-hidden": "true" }, weeks.map((week) => h("div", {},
    span === "week" ? WEEK.map((w) => h("small", {}, w)) : h("small", {}, monthDay(week[0][0])), week.map(cell))));
}

/** How often each mark occurs. What is counted by the week has no mark, because no single day stands for it. */
function stripCounts(def, s) {
  const weekly = byWeek(def);
  const anyDay = (def.schedule || {}).kind === "weekly_n";
  const item = (k, n, { text = C.LABEL[k], mark = true, unit = "" } = {}) => h("li", { data: { k } }, mark ? dot(STATUS_DOT[k]) : null, text, " ", h("b", { class: "num" }, String(n)), unit);
  return h("ul", { class: "legend counts" }, weekly
    ? [item("some", s.days.filter((d) => MADE.includes(d.status)).length, { text: "有记录" }),
      item("ontime", s.ontime, { text: "达标", mark: false, unit: " 周" }), item("missed", s.missed, { mark: false, unit: " 周" })]
    : [...MADE.map((k) => item(k, s[k])), item("missed", s.missed, { mark: !anyDay })], item("exempt", s.exempt));
}

export function renderStats(root, ctx) {
  const { ix, today, actions, ui } = ctx;
  const span = ui.statsSpan || "week";
  const anchor = ui.statsAnchor || today;
  const from = span === "week" ? C.weekStart(anchor) : C.monthStart(anchor);
  const to = span === "week" ? C.addDays(from, 6) : C.monthEnd(anchor);
  const day = (iso) => cnDate(iso).split(" ")[0];
  const label = span === "week" ? `${day(from)} – ${day(to)}` : `${from.slice(0, 4)}年${Number(from.slice(5, 7))}月`;
  const prev = span === "week" ? C.addDays(from, -7) : C.addDays(from, -1);
  const next = span === "week" ? C.addDays(from, 7) : C.addDays(to, 1);
  const cards = [];
  for (const mid of C.homeOrder(ix).ids) {
    const def = C.latestDef(ix, mid);
    if (def?.template === "todo") { cards.push(todoStats(ctx, def, from, to)); continue; }
    if (def?.template === "money") { if (def.status === "active" || ctx.money.length) cards.push(moneyStats(ctx, def, from, to)); continue; }
    if (!def || !C.TRACKED.has(def.template || "custom")) continue;
    const created = C.createdOn(ix, mid);
    if (created && created > to) continue;
    const s = C.moduleStats(ix, mid, from, to, today);
    const has = s.expected || s.ontime || s.late || s.backfill || s.total;
    if (def.status === "archived" && !has) continue;
    const done = s.ontime + s.late + s.backfill;
    cards.push(h("section", { class: "card pad smod", data: { mid } },
      modHead(def, def.status !== "active" ? h("span", { class: "lab lab-none" }, def.status === "paused" ? "暂停中" : "已归档") : null),
      h("p", { class: "stats" },
        h("span", { class: "stat sm" }, h("b", { class: "stat-n num" }, `${done} / ${s.expected}`), h("span", { class: "stat-l" }, byWeek(def) ? "达标 / 应达标（周）" : "完成 / 应完成")),
        h("span", { class: "stat sm" }, h("b", { class: "stat-n num" }, fmtNum(s.total)), h("span", { class: "stat-l" }, `累计${s.unit}`))),
      dayStrip(ix, def, s, from, to, span), stripCounts(def, s),
      comebackStats(C.recoveryStats(ix, mid, from, to, today), span)));
  }
  fill(root, h("div", { class: "col" },
    pageHead(ctx, { title: "统计", back: ctx.back("stats"), lead: "休市、例外和暂停日不计。隔天接上：漏了一天，下一次就做到。" }),
    seg("统计范围", [["week", "周"], ["month", "月"]], span, (v) => actions.setUi({ statsSpan: v })),
    h("div", { class: "monthnav" },
      h("button", { type: "button", class: "btn small", "aria-label": "上一段", on: { click: () => actions.setUi({ statsAnchor: prev }) } }, "‹"),
      h("b", { class: "grow num" }, label),
      h("button", { type: "button", class: "btn small", "aria-label": "下一段", on: { click: () => actions.setUi({ statsAnchor: next }) } }, "›")),
    cards.length ? cards : h("p", { class: "empty" }, "这段时间没有要统计的模块。"),
    h("button", { type: "button", class: "btn wide", on: { click: () => actions.go("board") } }, "旧版总览（卡片复习、规则、时间预估）")));
}

// ---------------------------------------------------------------- Modules list

export function renderModules(root, ctx) {
  const { ix, actions, today, ui } = ctx;
  const { ids, hidden } = C.homeOrder(ix);
  const live = ids.filter((mid) => (C.latestDef(ix, mid) || {}).status !== "archived");
  const archived = ids.filter((mid) => (C.latestDef(ix, mid) || {}).status === "archived");
  const sorting = Boolean(ui.modSort);
  const row = (mid, i, list) => {
    const def = C.latestDef(ix, mid);
    const sub = def.template === "todo" ? "一次性任务，可设截止时间" : def.template === "money" ? "每日收支，按月和分类汇总" :
      C.TRACKED.has(def.template || "custom") ? `${scheduleText(def)} · ${windowsText(def)} · ${goalText(def)}` : "原有功能，可在这里停用或隐藏";
    const move = (label, sign, delta, off) => h("button", { type: "button", class: "btn small", "aria-label": `${def.name} ${label}`, disabled: off, on: { click: () => actions.moveModule(mid, delta) } }, sign);
    return h("li", { class: "modrow", data: { mid } }, box(modSign(def)),
      h("button", { type: "button", class: "modrow-t", data: { act: `edit-${mid}` }, on: { click: () => actions.openEditor(mid) } },
        h("b", {}, def.name), h("span", {}, `${def.status === "paused" ? "暂停中 · " : ""}${sub}`), def.from > today ? h("span", {}, `新设置 ${def.from} 起生效`) : null),
      !list ? null : sorting ? h("span", { class: "modrow-b" }, move("上移", "↑", -1, i === 0), move("下移", "↓", 1, i === list.length - 1))
        : h("button", { type: "button", class: "sw", role: "switch", "aria-checked": String(!hidden.has(mid)), "aria-label": `在首页显示${def.name}`, data: { act: `hide-${mid}` }, on: { click: () => actions.toggleHidden(mid) } }));
  };
  fill(root, h("div", { class: "col" },
    pageHead(ctx, { title: "模块", back: ctx.back("modules"), lead: "点名称编辑，开关决定首页显示不显示。暂停会停止排期，归档保留历史。" }),
    h("div", { class: "duo" },
      h("button", { type: "button", class: "btn soft", data: { act: "new-module" }, on: { click: () => actions.openEditor(null) } }, tpl("i-plus"), "新建模块"),
      h("button", { type: "button", class: "btn", "aria-pressed": String(sorting), data: { act: "sort-modules" }, on: { click: () => actions.setUi({ modSort: !sorting }) } }, sorting ? "排好了" : "调整顺序")),
    h("ul", { class: "flush" }, live.map((mid, i) => row(mid, i, live))),
    archived.length ? h("details", { class: "more", data: { keep: "mod-archived" } }, h("summary", {}, `已归档（${archived.length}）`, tpl("i-chev")),
      h("ul", { class: "flush" }, archived.map((mid, i) => row(mid, i, null)))) : null));
}

// ---------------------------------------------------------------- the entry form

function fieldInput(f, value, set, idp) {
  const id = `${idp}-${f.key}`;
  const label = `${f.label}${f.required ? " *" : ""}`;
  switch (f.type) {
    case "check":
      return h("label", { class: "tagopt check", for: id }, h("input", { type: "checkbox", id, checked: value === true, on: { change: (e) => set(e.target.checked) } }), h("span", {}, label));
    case "single":
      return h("fieldset", { class: "tags" }, h("legend", {}, label), (f.options || []).map((o) => h("label", { class: "tagopt" },
        h("input", { type: "radio", name: id, value: o, checked: value === o, on: { change: () => set(o) } }), h("span", {}, o))));
    case "multi": {
      const cur = Array.isArray(value) ? value : [];
      return h("fieldset", { class: "tags" }, h("legend", {}, label), (f.options || []).map((o) => h("label", { class: "tagopt" },
        h("input", { type: "checkbox", value: o, checked: cur.includes(o), on: { change: (e) => {
          const fieldset = e.target.closest("fieldset");
          set([...fieldset.querySelectorAll("input:checked")].map((x) => x.value));
        } } }), h("span", {}, o))));
    }
    case "rating":
      return h("fieldset", { class: "tags" }, h("legend", {}, label), [1, 2, 3, 4, 5].map((n) => h("label", { class: "tagopt" },
        h("input", { type: "radio", name: id, value: String(n), checked: Number(value) === n, on: { change: () => set(n) } }), h("span", {}, String(n)))));
    case "count": case "duration": case "number":
      return h("label", { class: "form-row", for: id }, h("span", {}, `${label}${f.type === "duration" ? "（分钟）" : f.unit ? `（${f.unit}）` : ""}`),
        h("input", { type: "number", id, class: "field", inputmode: "decimal", step: "any", value: value ?? "", on: { input: (e) => set(e.target.value === "" ? "" : Number(e.target.value)) } }));
    default:
      return h("label", { class: "form-row", for: id }, h("span", {}, label),
        f.multiline ? h("textarea", { id, class: "field area", rows: "4", on: { input: (e) => set(e.target.value) } }, value || "")
          : h("input", { id, class: "field", value: value || "", on: { input: (e) => set(e.target.value) } }));
  }
}

function toLocalInput(ts) { const p = C.localParts(ts); return `${p.date}T${C.fmtHM(p.min)}`; }

export function renderForm(root, ctx) {
  const { ix, ui, actions, today, now, store } = ctx;
  const f = ui.form;
  if (!f || !f.mid) { fill(root, h("div", { class: "col" }, h("p", { class: "empty" }, "没有打开的表单。"))); return; }
  const def = C.defAt(ix, f.mid, f.date) || C.latestDef(ix, f.mid);
  if (!def) { fill(root, h("div", { class: "col" }, h("p", { class: "empty" }, "这个模块不存在。"))); return; }
  const editing = f.editId ? ix.byId.get(f.editId) : null;
  const key = `form|${f.mid}|${f.date}|${f.editId || ""}`;
  const saved = store.draft(key);
  // Working copy: the draft if there is one, else the entry being edited, else empty.
  const open = C.belongDate(ix, f.mid, now);
  const back = !editing && def.template === "market" && def.recover !== false && C.evaluate(ix, f.mid, f.date, open > f.date ? open : f.date).recovery;
  const easy = Boolean(back && back.misses && back.kind === "open");
  const work = saved ? { ...saved } : {
    values: editing ? JSON.parse(JSON.stringify(editing.values || {})) : {},
    level: editing ? editing.level : easy ? "mini" : def.level || "std",
    at: editing ? toLocalInput(editing.at) : (f.date === open ? toLocalInput(now) : `${f.date}T${C.fmtHM(C.windowsOn(def, f.date, ix.cutoff)[0].s)}`),
    win: editing ? editing.win : f.win,
  };
  if (!work.values) work.values = {};
  const persist = () => actions.saveDraft(key, work, false);
  const set = (k) => (v) => { work.values[k] = v; persist(); };
  const kids = [];
  const backfill = f.date < open;
  kids.push(pageHead(ctx, { title: def.name, back: { label: "返回", go: () => actions.closeForm(store.draft(key) ? "没提交，草稿留在本机。" : "") },
    lead: `${cnDate(f.date)}${backfill ? " · 补记" : ""}${editing ? " · 修改（保留原始填写时间）" : ""}${saved ? " · 已从草稿恢复" : ""}` }));
  const atBox = h("input", { type: "datetime-local", class: "field", id: "f-at", value: work.at, on: { input: (e) => { work.at = e.target.value; persist(); } } });
  kids.push(h("section", { class: "card pad" },
    h("label", { class: "form-row", for: "f-at" }, h("span", {}, "活动发生时间"), atBox),
    h("p", { class: "muted small" }, `时段：${windowsText(def)} · ${C.STRICT[def.strict || "flex"]}。录入时间会自动记下。`),
    def.windowMode === "each" && (def.windows || []).length > 1 ? h("label", { class: "form-row" }, h("span", {}, "算在哪个时段"),
      h("select", { class: "field", on: { change: (e) => { work.win = e.target.value === "" ? undefined : Number(e.target.value); persist(); } } },
        h("option", { value: "" }, "按发生时间自动判断"),
        C.windowsOn(def, f.date, ix.cutoff).map((w) => h("option", { value: String(w.idx), selected: work.win === w.idx }, w.label)))) : null));

  if (def.template === "market") {
    const q = C.questionsFor(ix, f.date, def.mid);
    const checks = new Map((work.values.checks || []).map((c) => [c.qid, c]));
    const setCheck = (qid, patch) => {
      const cur = { qid, verdict: "", reason: "", ...(checks.get(qid) || {}), ...patch };
      checks.set(qid, cur);
      work.values.checks = [...checks.values()].filter((c) => c.verdict || c.reason);
      persist();
    };
    kids.push(h("section", { class: "card pad", "aria-labelledby": "verify-h" }, h("h2", { id: "verify-h", class: "card-h" }, "先核对上次的问题"),
      q.due.length ? q.due.map((item) => h("div", { class: "verify", data: { qid: item.qid } },
        h("p", { class: "pre" }, h("b", {}, item.text), h("span", { class: "muted" }, ` · ${cnDate(item.from)} 提出`)),
        item.history.length ? h("p", { class: "muted small" }, `之前：${item.history.map((x) => `${x.date} ${C.VERDICT[x.verdict] || "保留"}`).join("；")}`) : null,
        h("fieldset", { class: "tags" }, h("legend", {}, "结果"), Object.entries(C.VERDICT).map(([k, t]) => h("label", { class: "tagopt" },
          h("input", { type: "radio", name: `v-${item.qid}`, value: k, checked: (checks.get(item.qid) || {}).verdict === k, on: { change: () => setCheck(item.qid, { verdict: k }) } }), h("span", {}, t)))),
        h("textarea", { class: "field area", rows: "2", placeholder: "原因", "aria-label": "原因", on: { input: (e) => setCheck(item.qid, { reason: e.target.value }) } }, (checks.get(item.qid) || {}).reason || "")))
        : h("p", { class: "muted" }, "没有到期要验证的问题。"),
      q.later.length ? h("details", { class: "more" }, h("summary", {}, `未到验证期（${q.later.length}），先保留`, tpl("i-chev")),
        h("ul", { class: "plain" }, q.later.map((x) => h("li", { class: "pre" }, x.text, h("span", { class: "muted" }, ` · ${x.due} 验证`))))) : null,
      h("p", { class: "muted small" }, "「尚无法判断」会留到下个交易日继续核对。")));
    const levelSel = h("fieldset", { class: "tags" }, h("legend", {}, "记录深度"), Object.entries(C.MARKET_LEVELS).map(([k, t]) => h("label", { class: "tagopt" },
      h("input", { type: "radio", name: "f-level", value: k, checked: work.level === k, on: { change: () => { work.level = k; persist(); actions.rerender("form"); } } }), h("span", {}, t))));
    const fields = C.fieldsFor(def, work.level).filter((x) => x.key !== "pnl");
    const qs = Array.isArray(work.values.questions) ? work.values.questions : [];
    // Keep the original identities across edits and deletions, including older questions without a qid.
    if (editing && !saved) qs.forEach((q, i) => { q.qid ||= `${editing.id}:${i}`; });
    const nextDay = C.nextTradingDay(ix, f.date);
    kids.push(h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "今天的复盘"),
      easy ? h("p", { class: "task-why" }, `${back.lastMiss === C.addDays(f.date, -1) ? "昨天" : "上次"}空了，今天写「极简」就算接上。想多写，再选「标准」或「深度」。`) : null, levelSel,
      fields.map((x) => fieldInput(x, work.values[x.key], set(x.key), "f")),
      work.level !== "mini" ? h("div", { class: "group" }, h("h3", {}, `下个交易日（${nextDay}）待验证的问题`),
        qs.map((qq, i) => h("div", { class: "row qrow" },
          h("textarea", { class: "field area", rows: "2", "aria-label": `问题 ${i + 1}`, on: { input: (e) => { qs[i] = { ...qs[i], text: e.target.value }; work.values.questions = qs; persist(); } } }, qq.text || ""),
          h("input", { type: "date", class: "field", "aria-label": `问题 ${i + 1} 验证日`, value: qq.due || "", min: nextDay, on: { input: (e) => { qs[i] = { ...qs[i], due: e.target.value }; work.values.questions = qs; persist(); } } }),
          h("button", { type: "button", class: "btn small", on: { click: () => { qs.splice(i, 1); work.values.questions = qs; persist(); actions.rerender("form"); } } }, "删"))),
        h("button", { type: "button", class: "btn small", data: { act: "add-q" }, on: { click: () => { qs.push({ text: "" }); work.values.questions = qs; persist(); actions.rerender("form"); } } }, "加一个问题"),
        h("p", { class: "muted small" }, "不填验证日就是下个交易日。")) : null));
    kids.push(h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "盈亏（和纪律分开记）"),
      fieldInput(def.fields.find((x) => x.key === "pnl") || C.MARKET_FIELDS.find((x) => x.key === "pnl"), work.values.pnl, set("pnl"), "f"),
      h("p", { class: "muted small" }, "盈亏不影响「执行纪律」，也不影响复盘是否完成。")));
  } else if (def.template === "exercise") {
    kids.push(h("section", { class: "card pad" }, C.EXERCISE_FIELDS.map((x) => fieldInput(x, work.values[x.key], set(x.key), "f"))));
  } else {
    kids.push(h("section", { class: "card pad" }, (def.fields || []).map((x) => fieldInput(x, work.values[x.key], set(x.key), "f")),
      (def.goal || {}).kind === "subtasks" ? fieldInput({ key: (def.goal.field || "sub"), label: "子任务", type: "multi", options: def.goal.items || [] }, work.values[def.goal.field || "sub"], set(def.goal.field || "sub"), "f") : null));
  }
  const missing = C.missingFields(def, work.values, work.level);
  const err = h("output", { class: "note", id: "form-msg", "aria-live": "polite", hidden: !ui.formMsg }, ui.formMsg || "");
  kids.push(err, h("div", { class: "duo" },
    h("button", { type: "button", class: "btn primary big", data: { act: "submit" }, on: { click: () => actions.submitForm(def, f, work) } }, "提交"),
    h("button", { type: "button", class: "btn big", data: { act: "keep-draft" }, on: { click: () => { persist(); actions.closeForm("草稿已存在本机。") } } }, "存草稿")),
    h("p", { class: "muted small" }, missing.length ? `提交前还要填：${missing.join("、")}。草稿随打随存，刷新也在。` : "必填项都齐了。"),
    saved ? h("button", { type: "button", class: "btn quiet bad", data: { act: "drop-draft" }, on: { click: () => { actions.dropDraft(key); actions.closeForm("草稿已丢弃。"); } } }, "丢弃草稿") : null);
  fill(root, h("div", { class: "col" }, kids));
}

// ---------------------------------------------------------------- the module editor

const blankCustom = () => ({
  template: "custom", name: "", icon: "⭐", status: "active",
  fields: [{ key: "minutes", label: "时长", type: "duration", required: true }],
  schedule: { kind: "daily" }, windows: [], windowMode: "any", remind: [], strict: "flex",
  goal: { kind: "total", field: "minutes", target: 20 }, backfill: 3,
});

function slug(s, taken) {
  let base = String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 20);
  if (!base) base = "m";
  let k = base;
  let i = 1;
  while (taken.has(k)) { i += 1; k = `${base}${i}`; }
  return k;
}

/** 漏了以后: whether a missed day lowers the next goal, and by how much. */
function recoverEditor(d, { input, persist, redraw }) {
  if (d.recover === undefined) d.recover = {};
  const on = d.recover !== false;
  const auto = C.recoverySteps({ ...d, recover: {} });
  const amount = ["total", "subtasks"].includes(d.goal.kind);
  const step = (key, label) => input(label, d.recover[key], (v) => { if (Number(v) > 0) d.recover[key] = Number(v); else delete d.recover[key]; persist(); },
    { type: "number", min: "1", placeholder: String(auto[key]), id: `ed-${key}` });
  const what = d.template === "market" ? "漏了一天，下次默认写「极简」，写完就算接上。" : amount ? "漏了一天，下次的目标先降下来，做到就算接上。" : "漏了一天，首页会提醒你下次先接上。";
  return h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "漏了以后"),
    h("label", { class: "tagopt check" }, h("input", { type: "checkbox", id: "ed-recover", checked: on, on: { change: (e) => { d.recover = e.target.checked ? {} : false; redraw(); } } }), h("span", {}, "先做最低档")),
    h("p", { class: "muted small" }, what),
    on && amount ? [step("ret", "漏一天后的目标"), step("restart", "连漏两天以上的目标"),
      h("p", { class: "muted small" }, "留空就按平时的一半和四分之一算。有些事不能打折，例如按量吃药，就把这一项关掉。")] : null);
}

export function renderEditor(root, ctx) {
  const { ix, ui, actions, today, store } = ctx;
  const ed = ui.editor || {};
  const mid = ed.mid || null;
  const key = `editor|${mid || "new"}`;
  const saved = store.draft(key);
  const base = mid ? C.latestDef(ix, mid) : blankCustom();
  const work = saved && saved.def ? saved : { def: JSON.parse(JSON.stringify(base)), from: base.from > today ? base.from : today };
  const d = work.def;
  d.schedule = d.schedule || { kind: "daily" };
  d.goal = d.goal || { kind: "once" };
  d.windows = d.windows || [];
  d.fields = d.fields || [];
  const persist = () => actions.saveDraft(key, work, false);
  const redraw = () => { persist(); actions.rerender("editor"); };
  const tpl0 = d.template || "custom";
  const isCustom = tpl0 === "custom";
  const tracked = C.TRACKED.has(tpl0);
  const input = (label, value, onInput, extra = {}) => h("label", { class: "form-row" }, h("span", {}, label),
    h("input", { class: "field", value: value ?? "", ...extra, on: { input: (e) => onInput(e.target.value) } }));
  const select = (label, value, options, onChange) => h("label", { class: "form-row" }, h("span", {}, label),
    h("select", { class: "field", on: { change: (e) => onChange(e.target.value) } }, Object.entries(options).map(([k, t]) => h("option", { value: k, selected: String(value) === k }, t))));
  const dayPicker = (cur, onChange, legend) => h("fieldset", { class: "tags weekdays" }, h("legend", {}, legend),
    [1, 2, 3, 4, 5, 6, 0].map((n) => h("label", { class: "tagopt" }, h("input", { type: "checkbox", value: String(n), checked: (cur || []).map(Number).includes(n),
      on: { change: (e) => onChange([...e.target.closest("fieldset").querySelectorAll("input:checked")].map((x) => Number(x.value))) } }), h("span", {}, WD_NAMES[n]))));

  const kids = [pageHead(ctx, { title: mid ? base.name : "新建模块", back: { label: "模块", go: () => actions.closeEditor(store.draft(key) ? "没保存，改动留在草稿里。" : "") },
    lead: "改动从「生效日期」起算，之前的日子仍按当时的设置判定。" })];

  kids.push(h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "内容"),
    input("名称", d.name, (v) => { d.name = v; persist(); }, { id: "ed-name", maxlength: "30" }),
    input("图标（一个表情或字）", d.icon, (v) => { d.icon = v; persist(); }, { maxlength: "4" }),
    isCustom ? h("div", { class: "group" }, h("h3", {}, "字段"),
      d.fields.map((fld, i) => h("div", { class: "fieldrow" },
        h("div", { class: "row" },
          h("input", { class: "field", value: fld.label, "aria-label": `字段 ${i + 1} 名称`, placeholder: "字段名", on: { input: (e) => { fld.label = e.target.value; persist(); } } }),
          h("select", { class: "field", "aria-label": `字段 ${i + 1} 类型`, on: { change: (e) => { fld.type = e.target.value; redraw(); } } },
            Object.entries(C.FIELD_TYPES).map(([k, t]) => h("option", { value: k, selected: fld.type === k }, t)))),
        fld.type === "number" ? input("单位", fld.unit, (v) => { fld.unit = v; persist(); }) : null,
        fld.type === "single" || fld.type === "multi" ? h("label", { class: "form-row" }, h("span", {}, "选项（每行一个）"),
          h("textarea", { class: "field area", rows: "3", on: { input: (e) => { fld.options = e.target.value.split("\n").map((x) => x.trim()).filter(Boolean); persist(); } } }, (fld.options || []).join("\n"))) : null,
        fld.type === "text" ? h("label", { class: "tagopt" }, h("input", { type: "checkbox", checked: Boolean(fld.multiline), on: { change: (e) => { fld.multiline = e.target.checked; persist(); } } }), h("span", {}, "多行")) : null,
        h("div", { class: "row" },
          h("label", { class: "tagopt" }, h("input", { type: "checkbox", checked: Boolean(fld.required), on: { change: (e) => { fld.required = e.target.checked; persist(); } } }), h("span", {}, "必填")),
          h("button", { type: "button", class: "btn small", disabled: i === 0, on: { click: () => { d.fields.splice(i - 1, 0, d.fields.splice(i, 1)[0]); redraw(); } } }, "↑"),
          h("button", { type: "button", class: "btn small", on: { click: () => { d.fields.splice(i, 1); redraw(); } } }, "删除")))),
      h("button", { type: "button", class: "btn small", data: { act: "add-field" }, on: { click: () => {
        const taken = new Set(d.fields.map((x) => x.key));
        let k = 1; while (taken.has(`f${k}`)) k += 1;
        d.fields.push({ key: `f${k}`, label: "", type: "text" }); redraw();
      } } }, "加一个字段"),
      h("p", { class: "muted small" }, "已有记录里的旧字段不会被删掉，回看时照样显示。")) : h("p", { class: "muted small" }, tpl0 === "exercise" ? "锻炼的字段固定：时长、项目、强度、备注。" : tpl0 === "market" ? "复盘字段按「极简 / 标准 / 深度」三档固定。" : tpl0 === "todo" ? "每项待办可单独设截止时间。暂停或归档会收起首页入口，清单与记录仍可查看。" : tpl0 === "money" ? "暂停或归档会收起首页入口，账本与记录仍可从「更多」查看。" : "这是原有功能，只能启用、暂停或隐藏。")));

  if (tpl0 === "money") {
    d.categories = { out: [], in: [], ...(d.categories || {}) };
    const lines = (kind, label) => h("label", { class: "form-row" }, h("span", {}, `${label}（每行一个）`),
      h("textarea", { class: "field area", rows: "6", id: `ed-cat-${kind}`, on: { input: (e) => { d.categories[kind] = [...new Set(e.target.value.split("\n").map((x) => x.trim().slice(0, 20)).filter(Boolean))]; persist(); } } }, d.categories[kind].join("\n")));
    kids.push(h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "分类"), lines("out", "支出分类"), lines("in", "收入分类"),
      h("p", { class: "muted small" }, "去掉一个分类不会改旧记录：旧的那几笔照样显示，也能按它筛选。")));
  }

  if (tracked) {
    const s = d.schedule;
    kids.push(h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "周期"),
      select("怎么排", s.kind, C.SCHEDULE_KINDS, (v) => { d.schedule = { ...s, kind: v }; redraw(); }),
      s.kind === "weekdays" ? dayPicker(s.days, (v) => { s.days = v; persist(); }, "哪几天") : null,
      s.kind === "weekly_n" || s.kind === "every_n" ? input(s.kind === "weekly_n" ? "每周几天" : "隔几天", s.n || 1, (v) => { s.n = Math.max(1, Number.parseInt(v, 10) || 1); persist(); }, { type: "number", min: "1", max: s.kind === "weekly_n" ? "7" : "365", id: "ed-n" }) : null,
      s.kind === "monthdays" ? input("每月几号（用逗号或空格分开）", (s.days || []).join(" "), (v) => { s.days = v.split(/[^\d]+/).map(Number).filter((x) => x >= 1 && x <= 31); persist(); }) : null,
      s.kind === "trading" ? h("p", { class: "muted small" }, "周一到周五，去掉下面设置的休市日。") : null,
      h("div", { class: "duo" }, input("计划开始", s.start, (v) => { s.start = v; persist(); }, { type: "date" }), input("计划结束", s.end, (v) => { s.end = v; persist(); }, { type: "date" }))));

    kids.push(h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "时段"),
      d.windows.length ? null : h("p", { class: "muted" }, "没有时段 = 全天都可以。"),
      d.windows.map((w, i) => h("div", { class: "fieldrow" },
        h("div", { class: "row" },
          h("input", { type: "time", class: "field", value: w.s, "aria-label": `时段 ${i + 1} 开始`, on: { input: (e) => { w.s = e.target.value; persist(); } } }),
          h("span", {}, "至"),
          h("input", { type: "time", class: "field", value: w.e, "aria-label": `时段 ${i + 1} 结束`, on: { input: (e) => { w.e = e.target.value; persist(); } } }),
          h("button", { type: "button", class: "btn small", on: { click: () => { d.windows.splice(i, 1); redraw(); } } }, "删")),
        dayPicker(w.days, (v) => { w.days = v; persist(); }, "只在这几天用（不选 = 每天）"),
        h("p", { class: "muted small" }, "结束早于开始，就是跨到第二天；跨夜时段的记录算在开始那天。"))),
      h("button", { type: "button", class: "btn small", data: { act: "add-window" }, on: { click: () => { d.windows.push({ s: "07:00", e: "09:00" }); redraw(); } } }, "加一个时段"),
      d.windows.length > 1 ? select("多个时段", d.windowMode, { any: "任选一个完成", each: "每个时段分别完成" }, (v) => { d.windowMode = v; persist(); }) : null,
      input("提醒时间（如 20:30，多个用逗号）", (d.remind || []).join(", "), (v) => { d.remind = v.split(/[,，\s]+/).filter((x) => C.parseHM(x) !== null); persist(); }),
      select("超时怎么算", d.strict || "flex", C.STRICT, (v) => { d.strict = v; persist(); }),
      input("可以补记几天前的", d.backfill ?? 3, (v) => { d.backfill = Math.max(0, Number.parseInt(v, 10) || 0); persist(); }, { type: "number", min: "0", max: "60" })));

    if (isCustom) {
      const numeric = d.fields.filter((x) => ["count", "duration", "number", "check"].includes(x.type));
      const multi = d.fields.filter((x) => x.type === "multi");
      kids.push(h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "达标"),
        select("怎样算完成", d.goal.kind, C.GOALS, (v) => { d.goal = { ...d.goal, kind: v }; redraw(); }),
        d.goal.kind === "total" || d.goal.kind === "weekly" ? [
          select("累计哪个字段", d.goal.field || "", Object.fromEntries([["", "（每条记录算 1 次）"], ...numeric.map((x) => [x.key, x.label || x.key])]), (v) => { d.goal.field = v; persist(); }),
          input(d.goal.kind === "weekly" ? "每周目标" : "每天目标", d.goal.target ?? 1, (v) => { d.goal.target = Number(v) || 1; persist(); }, { type: "number", min: "1", id: "ed-target" })] : null,
        d.goal.kind === "subtasks" ? h("label", { class: "form-row" }, h("span", {}, "子任务（每行一个）"),
          h("textarea", { class: "field area", rows: "3", on: { input: (e) => { d.goal.items = e.target.value.split("\n").map((x) => x.trim()).filter(Boolean); d.goal.field = d.goal.field || "sub"; persist(); } } }, (d.goal.items || []).join("\n"))) : null,
        d.goal.kind === "fields" ? h("p", { class: "muted small" }, "提交时所有必填字段都填了才算完成。") : null,
        multi.length && d.goal.kind === "subtasks" ? null : null));
    }
    if (tpl0 !== "exercise" && C.owedDaily(d)) kids.push(recoverEditor(d, { input, persist, redraw }));
    if (tpl0 === "exercise") {
      const fl = d.floor = { ...C.FLOOR_RULE, ...(d.floor || {}) };
      kids.push(h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "目标与恢复"),
        input("平时（分钟）", fl.min, (v) => { fl.min = Number(v) || 20; persist(); }, { type: "number" }),
        input("漏一天后（分钟）", fl.ret, (v) => { fl.ret = Number(v) || 10; persist(); }, { type: "number" }),
        input("连漏两天以上（分钟）", fl.restart, (v) => { fl.restart = Number(v) || 5; persist(); }, { type: "number" }),
        input("近 7 天中高强度满几次算计划休息", fl.weeklyHard, (v) => { fl.weeklyHard = Number(v) || 3; persist(); }, { type: "number" })));
    }
    if (tpl0 === "market") {
      kids.push(h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "复盘"),
        select("默认记录深度", d.level || "std", C.MARKET_LEVELS, (v) => { d.level = v; persist(); }),
        holidayEditor(ctx)));
    }
  }

  kids.push(h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "状态与生效"),
    select("状态", d.status || "active", { active: "进行中", paused: "暂停（不再排期）", archived: "归档（保留历史）" }, (v) => { d.status = v; persist(); }),
    input("从哪天起生效", work.from, (v) => { work.from = v < today ? today : v; persist(); }, { type: "date", min: today, id: "ed-from" })));
  const msg = h("output", { class: "note", id: "ed-msg", "aria-live": "polite", hidden: !ui.editorMsg }, ui.editorMsg || "");
  kids.push(msg, h("div", { class: "duo" },
    h("button", { type: "button", class: "btn primary big", data: { act: "save-module" }, on: { click: () => {
      const taken = new Set(C.moduleIds(ix));
      actions.saveModule(mid || slug(d.name, taken), work, key);
    } } }, "保存"),
    h("button", { type: "button", class: "btn big", on: { click: () => { actions.dropDraft(key); actions.closeEditor(""); } } }, "取消")));
  fill(root, h("div", { class: "col" }, kids));
}

function holidayEditor(ctx) {
  const { ix, actions, today, store, mode } = ctx;
  const list = ix.exceptions.filter((e) => e.kind === "holiday").sort((a, b) => (a.date < b.date ? -1 : 1));
  const box = h("input", { type: "date", class: "field", "aria-label": "休市日", id: "ed-holiday" });
  const to = h("input", { type: "date", class: "field", "aria-label": "休市到", id: "ed-holiday-to" });
  return h("div", { class: "group" }, h("h3", {}, "休市日"),
    list.length ? h("ul", { class: "entries" }, list.map((e) => h("li", {},
      h("span", { class: "entry-t num" }, e.to && e.to !== e.date ? `${e.date} 至 ${e.to}` : e.date, e.note ? ` · ${e.note}` : ""),
      syncMark(store.status(e.id), mode),
      e.date >= today ? h("button", { type: "button", class: "btn small", data: { act: "undo-exc" }, on: { click: () => actions.undoRecord(e.id, `休市日 ${e.date}${e.to && e.to !== e.date ? ` 至 ${e.to}` : ""}`) } }, "删除") : null))) : h("p", { class: "muted small" }, "还没有设置。周一到周五默认开市。"),
    h("div", { class: "row" }, box, to),
    h("button", { type: "button", class: "btn small", data: { act: "add-holiday" }, on: { click: () => {
      if (!C.isIsoDate(box.value)) { box.focus(); return; }
      actions.addException("*", box.value, "holiday", { to: C.isIsoDate(to.value) && to.value > box.value ? to.value : undefined });
    } } }, "加休市日"),
    h("p", { class: "muted small" }, "休市日不生成复盘任务，也不计入应完成。"));
}
