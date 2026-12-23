// V2 screens: Today, Calendar (daily journal), Stats, Modules, the entry form and the module editor.
// Everything shown is computed on the device by core.js from the merged records; text the user
// typed only ever goes into text nodes (dom.js), never into markup.
import { h, tpl, fill, cnDate, parseDay, bar, sizeBars } from "./dom.js";
import { mottoBlock } from "./motto.js";
import { pledgeStrip } from "./views.js";
import { briefTodo, newTodoButton, todoCard, todoJournal, todoStats } from "./todo-ui.js";
import { editMoney, moneyCard, moneyJournal, moneyStats } from "./money-ui.js";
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
function fmtNum(n) { return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10); }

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
  if (task.def.template === "recall") {
    const left = state.recall.ready.filter((c) => !overlay.recall[c.id]).length;
    return { section: left ? "now" : "done", node: h("section", { class: "card pad task", data: { mid: task.mid } },
      h("div", { class: "task-h" }, h("h3", {}, `${task.def.icon || ""} ${task.def.name}`), left ? null : lab("ontime", "")),
      h("p", { class: "muted" }, left ? `今天还有 ${left} 张卡` : "今天没有要复习的卡了"),
      left ? h("button", { type: "button", class: "btn wide", on: { click: () => actions.go("recall") } }, "去复习") : null) };
  }
  if (task.def.template === "rules") {
    const { left } = rules;
    return { section: left ? "now" : "done", node: h("section", { class: "card pad task", data: { mid: task.mid } },
      h("div", { class: "task-h" }, h("h3", {}, `${task.def.icon || ""} ${task.def.name}`)),
      h("p", { class: "muted" }, left ? `还有 ${left} 条没记` : rules.due.length ? "今天的规则都记了" : "还没有规则"),
      left ? h("button", { type: "button", class: "btn wide", on: { click: () => actions.go("rules") } }, "去记规则") : null) };
  }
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

function currentWindow(task) {
  return task.windows.find((w) => w.state === "now" && !(task.ev.each && w.progress.met));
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
    h("div", { class: "chips" }, [5, 10, 20, 30, 60].map((m) => h("button", { type: "button", class: "btn", data: { act: `ex-${m}` }, on: { click: () => add(m) } },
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
  const { def, date, ev, windows } = task;
  const g = def.goal || {};
  const f = (def.fields || []).find((x) => x.key === g.field);
  const current = currentWindow(task);
  const win = current && !current.allDay ? current.idx : (ev.each ? ((windows || []).find((w) => !w.progress.met) || {}).idx : undefined);
  const quick = [];
  const requiredOthers = (def.fields || []).filter((x) => x.required && (!f || x.key !== f.key));
  if (!requiredOthers.length && f && g.kind !== "subtasks") {
    if (f.type === "duration") for (const m of [5, 10, 20, 30]) quick.push(h("button", { type: "button", class: "btn", data: { act: `q-${def.mid}-${m}` }, on: { click: () => actions.addEntry(def.mid, date, { [f.key]: m }, { win }) } }, h("b", { class: "num" }, String(m)), " ", h("small", {}, "分钟")));
    else if (f.type === "count") quick.push(h("button", { type: "button", class: "btn", on: { click: () => actions.addEntry(def.mid, date, { [f.key]: 1 }, { win }) } }, "+1 次"));
    else if (f.type === "check") quick.push(h("button", { type: "button", class: "btn primary", data: { act: `q-${def.mid}-check` }, on: { click: () => actions.addEntry(def.mid, date, { [f.key]: true }, { win }) } }, `完成：${f.label}`));
  } else if (!requiredOthers.length && !f && (def.fields || []).every((x) => !x.required) && g.kind === "once") {
    quick.push(h("button", { type: "button", class: "btn primary", on: { click: () => actions.addEntry(def.mid, date, {}, { win }) } }, "完成"));
  }
  const hasDraft = Boolean(store.draft(`form|${def.mid}|${date}|`));
  return [
    comebackLine(task),
    quick.length ? h("div", { class: "chips" }, quick) : null,
    h("button", { type: "button", class: "btn wide", data: { act: `form-${def.mid}` }, on: { click: () => actions.openForm(def.mid, date, { win }) } }, hasDraft ? "继续填写（有草稿）" : "填写"),
    ev.entries.length ? h("ul", { class: "entries" }, ev.entries.map((e) => entryLine(ctx, def, date, e, ctx, true))) : null,
  ];
}

function reviewButton(task, ctx, brief = false) {
  const { def, date, ev } = task;
  const win = ev.each ? currentWindow(task)?.idx : undefined;
  const editId = Number.isInteger(win) ? ev.marked.filter(({ c }) => c.win === win).at(-1)?.e.id : ev.entries.at(-1)?.id;
  const draft = ctx.store.draft(`form|${def.mid}|${date}|`);
  const label = editId ? (brief ? "修改复盘" : "修改今天的复盘")
    : draft ? (brief ? "继续写" : "继续写复盘（有草稿）") : "写复盘";
  return h("button", { type: "button", class: brief ? "brief-action" : `btn ${editId ? "" : "primary"} wide`,
    data: { act: `form-${def.mid}` }, on: { click: () => ctx.actions.openForm(def.mid, date, { editId, win }) } }, label);
}

function marketBody(task, ctx) {
  const { def, date, ev } = task;
  const q = C.questionsFor(ctx.ix, date, def.mid);
  return [
    comebackLine(task),
    q.due.length ? h("p", { class: "task-why" }, `上个交易日留下 ${q.due.length} 个待验证问题，写复盘时先核对。`) : null,
    reviewButton(task, ctx),
    ev.entries.length ? h("ul", { class: "entries" }, ev.entries.map((e) => entryLine(ctx, def, date, e, ctx, true))) : null,
  ];
}

function taskCard(task, ctx) {
  const { def, ev } = task;
  const head = h("div", { class: "task-h" },
    h("h3", {}, `${def.icon || ""} ${def.name}`),
    ev.label ? lab(ev.label) : ev.status === "exempt" ? lab("exempt") : task.weekDone ? h("span", { class: "lab lab-ontime" }, "本周已够") : null,
    task.remindDue ? h("span", { class: "lab lab-remind" }, "提醒") : null);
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

function briefTask(task, ctx) {
  const { mid, def, section, ev, date } = task;
  const open = () => ctx.actions.showToday(mid);
  const icon = { exercise: "i-floor", market: "i-market" }[def.template] || "i-rules";
  const current = ev.each ? currentWindow(task) : null;
  const progress = current?.progress || ev.progress;
  const name = h("button", { type: "button", class: "brief-name", data: { act: "open-" + mid }, on: { click: open } },
    tpl(icon), h("span", {}, def.name),
    mid === "exercise" && section === "now" && progress.value > 0
      ? h("small", {}, `已记 ${progress.value} 分钟`) : null);
  let action;
  if (section === "now" && mid === "exercise") {
    const minutes = Math.min(10, progress.target - progress.value);
    action = h("button", { type: "button", class: "brief-action", data: { act: "quick-exercise" },
      on: { click: () => ctx.actions.addExercise(date, minutes, current?.idx) } }, `＋${minutes} 分钟`);
  } else if (section === "now" && mid === "market") {
    action = reviewButton(task, ctx, true);
  } else {
    let text = "去记录";
    if (section === "later") {
      const starts = task.windows.filter((w) => w.state === "later" && !(ev.each && w.progress.met)).map((w) => w.s);
      text = C.fmtHM(Math.min(...starts)) + " 开始";
    } else if (section === "past") text = "已过时段";
    else if (section === "done") text = ev.status === "exempt" ? "已豁免" : mid === "exercise" ? "已达标" : "已完成";
    action = h("button", { type: "button", class: section === "now" ? "brief-action" : "brief-state", on: { click: open } }, text);
  }
  return h("li", { class: "brief-row", data: { mid, section } }, name, action);
}

/** 不连续漏两次: what was missed last time, with the smallest dose that counts today. One tap opens it. */
function comebackNotice(tasks, ctx) {
  const list = tasks.map((t) => ({ t, back: C.comeback(t) })).filter((x) => x.back);
  if (!list.length) return null;
  const { actions } = ctx;
  return h("section", { class: "comeback", "aria-label": "接上" },
    h("p", {}, `${list.some((x) => x.back.yesterday) ? "昨天" : "上次"}空了，今天做最低档就算接上`),
    list.slice(0, 3).map(({ t, back }) => h("button", { type: "button", class: "comeback-go", data: { act: `back-${t.mid}` }, on: { click: () => actions.showToday(t.mid) } },
      h("span", {}, t.def.name), h("b", {}, back.text))),
    list.length > 3 ? h("p", { class: "muted small" }, `还有 ${list.length - 3} 个，在「全部安排」里。`) : null);
}

function briefHome(tasks, ctx) {
  const { actions, today, rules } = ctx;
  const active = (mid) => tasks.some((t) => t.mid === mid && t.def.status === "active");
  const todo = active("todo") ? briefTodo(ctx) : null;
  // Reserve one row for a single to-do. Fill the rest in the user's module order.
  const rows = tasks.filter((t) => t.section !== "link" && t.section !== "off")
    .slice(0, todo ? 2 : 3).map((t) => briefTask(t, ctx));
  if (todo) rows.push(todo.row);
  return h("div", { class: "brief" },
    h("header", { class: "brief-head" }, h("time", { datetime: today }, cnDate(today)), todo && newTodoButton(ctx)),
    h("h1", {}, "今天"),
    comebackNotice(tasks, ctx),
    rows.length ? h("ul", { class: "brief-list" }, rows) : h("p", { class: "muted" }, "今天没有打卡安排。"),
    h("div", { class: "brief-links" },
      todo && h("button", { type: "button", data: { act: "all-todos" }, on: { click: () => actions.go("todos") } },
        `全部待办 · ${todo.count} 项未完`, tpl("i-chev")),
      active("rules") && rules.due.length ? h("button", { type: "button", data: { act: "home-rules" }, on: { click: () => actions.go("rules") } },
        rules.left ? `规则 · ${rules.left} 条没记` : "规则 · 都记了", tpl("i-chev")) : null,
      active("money") && h("button", { type: "button", data: { act: "home-money" }, on: { click: () => editMoney(ctx) } }, "记一笔账", tpl("i-chev")),
      h("button", { type: "button", data: { act: "show-all" }, on: { click: () => actions.showToday("all") } },
        "全部安排", tpl("i-chev"))));
}

export function renderToday(root, ctx) {
  const { ix, now, mode, actions, ui } = ctx;
  const tasks = C.todayTasks(ix, now);
  const back = h("button", { type: "button", class: "brief-back", on: { click: () => actions.showToday() } }, tpl("i-chev"), "今日");
  if (ui.home !== "all") {
    const detail = tasks.find((t) => t.mid === ui.home && t.section !== "link");
    if (!detail) return fill(root, briefHome(tasks, ctx));
    fill(root, h("div", { class: "col" }, back, taskCard(detail, ctx)));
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
  fill(root, h("div", { class: "col" }, back,
    h("header", { class: "screen-h" }, h("h1", {}, `今天 · ${cnDate(ctx.today)}`),
      h("p", { class: "muted" }, `${C.fmtHM(p.min)}　·　当前 ${groups.now.length}　·　稍后 ${groups.later.length}　·　已完成 ${groups.done.length}`)),
    motto,
    mode === "demo" && ui.demoNow ? h("p", { class: "notice" }, tpl("i-shield"), h("span", {}, `演示时间：${p.date} ${C.fmtHM(p.min)}`)) : null,
    reminders.length ? h("p", { class: "notice" }, tpl("i-shield"), h("span", {}, `提醒：${reminders.map((t) => t.def.name).join("、")} 到时间了。`)) : null,
    groups.now.length ? h("div", { class: "stack" }, groups.now) : h("p", { class: "empty" }, "现在这个时段没有要做的事。"),
    fold("later", groups.later), fold("past", groups.past), fold("done", groups.done), fold("off", groups.off),
    money,
    // Pledges still come from the state file (PR 2). They sit under the V2 list, not inside it.
    pledgeStrip(ctx),
    h("p", { class: "muted foot" }, "首页只显示没隐藏的模块；排期和进度在本机计算，离线也能记。"),
    h("button", { type: "button", class: "btn wide", on: { click: () => { actions.pickDate(ctx.today); actions.go("calendar"); } } }, "看今天的手记")));
  sizeBars(root);
}

// ---------------------------------------------------------------- Calendar and the daily journal

function monthCells(ix, month, today, selected, actions, todoDates) {
  const first = C.monthStart(month);
  const last = C.monthEnd(month);
  const pad = (C.weekday(first) + 6) % 7;
  const cells = [];
  for (let i = 0; i < pad; i += 1) cells.push(h("span", { class: "cell none", "aria-hidden": "true" }));
  for (const d of C.eachDay(first, last)) {
    const mark = C.dayMark(ix, d, today);
    const label = { done: "都完成了", part: "完成一部分", miss: "有漏记", open: "进行中", free: "没有安排", some: "有记录", future: "还没到" }[mark];
    cells.push(h("button", { type: "button", class: `cell jc-${mark}${d === selected ? " sel" : ""}${d === today ? " is-today" : ""}${todoDates.has(d) ? " has-todo" : ""}`,
      "aria-label": `${cnDate(d)}：${label}${todoDates.has(d) ? "，有待办记录" : ""}`, "aria-pressed": d === selected ? "true" : "false", data: { date: d },
      on: { click: () => actions.pickDate(d) } }, h("b", { class: "num" }, String(parseDay(d).d))));
  }
  return cells;
}

function moduleJournal(item, ctx, date) {
  const { def, ev, legacy, questions } = item;
  const { actions, today, store, mode } = ctx;
  const kids = [];
  let target = "";
  if (def.template === "exercise") target = `当时目标：${ev.floor.need} 分钟 · ${ev.floor.reason}`;
  else target = `当时设置：${scheduleText(def)} · ${windowsText(def)} · ${goalText(def)} · ${C.STRICT[def.strict || "flex"]}`;
  kids.push(h("div", { class: "task-h" }, h("h3", {}, `${def.icon || ""} ${def.name}`), lab(ev.status === "none" ? (ev.entries.length ? null : "none") : ev.status)));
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
  fill(root, h("div", { class: "col" },
    h("header", { class: "screen-h" }, h("h1", {}, "日历"), h("p", { class: "muted" }, "选择日期，查看或补记当天的手记。")),
    h("section", { class: "card pad", "aria-label": "月历" },
      h("div", { class: "row monthnav" },
        h("button", { type: "button", class: "btn small", "aria-label": "上个月", on: { click: () => actions.setUi({ calMonth: prevM }) } }, "‹"),
        h("b", { class: "num grow" }, `${y}年${m}月`),
        h("button", { type: "button", class: "btn small", "aria-label": "下个月", on: { click: () => actions.setUi({ calMonth: nextM }) } }, "›"),
        h("button", { type: "button", class: "btn small", on: { click: () => actions.setUi({ calMonth: today, calDate: today }) } }, "今天")),
      h("div", { class: "cal jcal" }, h("div", { class: "cal-head", "aria-hidden": "true" }, WEEK.map((w) => h("span", {}, w))),
        h("div", { class: "cal-cells" }, monthCells(ix, month, today, selected, actions, todoDates))),
      h("ul", { class: "legend" }, [["done", "都完成"], ["part", "部分"], ["miss", "有漏记"], ["free", "无安排"]].map(([k, t]) => h("li", {}, h("span", { class: `cell jc-${k}` }), t)),
        todoDates.size ? h("li", {}, "• 待办") : null)),
    h("header", { class: "screen-h" }, h("h2", { id: "journal-h" }, `每日手记 · ${cnDate(selected)}`),
      selected > today ? h("p", { class: "muted" }, "这一天还没到。") : null),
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

/** How often a single miss was made good the next time, and how many days were missed in each week. */
function comebackStats(r, span) {
  if (!r) return null;
  const closed = r.saves + r.breaches;
  const stat = (n, label) => h("span", { class: "stat sm" }, h("b", { class: "stat-n num" }, n), h("span", { class: "stat-l" }, label));
  const short = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return h("div", { class: "back-stats" },
    h("p", { class: "stats" },
      stat(closed ? `${Math.round((r.saves / closed) * 100)}%` : "—", closed ? `隔天接上（${r.saves} / ${closed} 次）` : r.open ? "隔天接上（等下一次）" : "隔天接上（没漏过）"),
      stat(String(r.missed), span === "week" ? "这周漏记" : "这个月漏记")),
    span === "month" && r.missed ? h("p", { class: "muted small" }, `每周漏记：${r.weeks.map((w) => `${short(w.from)} 起 ${w.missed} 次`).join(" · ")}`) : null);
}

export function renderStats(root, ctx) {
  const { ix, today, actions, ui } = ctx;
  const span = ui.statsSpan || "week";
  const anchor = ui.statsAnchor || today;
  const from = span === "week" ? C.weekStart(anchor) : C.monthStart(anchor);
  const to = span === "week" ? C.addDays(from, 6) : C.monthEnd(anchor);
  const label = span === "week" ? `${cnDate(from)} – ${cnDate(to)}` : `${from.slice(0, 4)}年${Number(from.slice(5, 7))}月`;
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
      h("div", { class: "task-h" }, h("h3", {}, `${def.icon || ""} ${def.name}`), def.status !== "active" ? h("span", { class: "lab lab-none" }, def.status === "paused" ? "暂停中" : "已归档") : null),
      h("p", { class: "stats" },
        h("span", { class: "stat sm" }, h("b", { class: "stat-n num" }, `${done} / ${s.expected}`), h("span", { class: "stat-l" }, "完成 / 应完成")),
        h("span", { class: "stat sm" }, h("b", { class: "stat-n num" }, fmtNum(s.total)), h("span", { class: "stat-l" }, `累计${s.unit}`))),
      h("ul", { class: "counts" }, [["ontime", s.ontime], ["late", s.late], ["backfill", s.backfill], ["missed", s.missed], ["exempt", s.exempt]].map(([k, n]) =>
        h("li", { data: { k } }, lab(k), h("b", { class: "num" }, String(n))))),
      comebackStats(C.recoveryStats(ix, mid, from, to, today), span),
      h("div", { class: "strip", "aria-hidden": "true" }, s.days.map((d) => h("span", { class: `cell st-${d.status}`, title: `${d.date} ${C.LABEL[d.status] || ""}` })))));
  }
  fill(root, h("div", { class: "col" },
    h("header", { class: "screen-h" }, h("h1", {}, "统计"), h("p", { class: "muted" }, "休市、例外和暂停日不计。隔天接上：漏了一天，下一次就做到。")),
    h("div", { class: "row monthnav" },
      h("button", { type: "button", class: `btn small${span === "week" ? " primary" : ""}`, "aria-pressed": String(span === "week"), on: { click: () => actions.setUi({ statsSpan: "week" }) } }, "周"),
      h("button", { type: "button", class: `btn small${span === "month" ? " primary" : ""}`, "aria-pressed": String(span === "month"), on: { click: () => actions.setUi({ statsSpan: "month" }) } }, "月"),
      h("button", { type: "button", class: "btn small", "aria-label": "上一段", on: { click: () => actions.setUi({ statsAnchor: prev }) } }, "‹"),
      h("b", { class: "grow num" }, label),
      h("button", { type: "button", class: "btn small", "aria-label": "下一段", on: { click: () => actions.setUi({ statsAnchor: next }) } }, "›")),
    cards.length ? cards : h("p", { class: "empty" }, "这段时间没有要统计的模块。"),
    h("button", { type: "button", class: "btn wide", on: { click: () => actions.go("board") } }, "旧版总览（卡片复习、规则、时间预估）")));
}

// ---------------------------------------------------------------- Modules list

export function renderModules(root, ctx) {
  const { ix, actions, today } = ctx;
  const { ids, hidden } = C.homeOrder(ix);
  const live = ids.filter((mid) => (C.latestDef(ix, mid) || {}).status !== "archived");
  const archived = ids.filter((mid) => (C.latestDef(ix, mid) || {}).status === "archived");
  const row = (mid, i, list) => {
    const def = C.latestDef(ix, mid);
    const status = def.status === "paused" ? "暂停中" : def.status === "archived" ? "已归档" : hidden.has(mid) ? "首页隐藏" : "进行中";
    const sub = def.template === "todo" ? "一次性任务，可设截止时间" : def.template === "money" ? "每日收支，按月和分类汇总" :
      C.TRACKED.has(def.template || "custom") ? `${scheduleText(def)} · ${windowsText(def)} · ${goalText(def)}` : "原有功能，可在这里停用或隐藏";
    return h("li", { class: "modrow", data: { mid } },
      h("div", { class: "modrow-t" }, h("b", {}, `${def.icon || ""} ${def.name}`), h("span", { class: "muted small" }, `${status} · ${sub}`),
        def.from > today ? h("span", { class: "muted small" }, `新设置 ${def.from} 起生效`) : null),
      h("div", { class: "modrow-b" },
        def.template === "todo" ? h("button", { type: "button", class: "btn small primary", on: { click: () => actions.go("todos") } }, "清单") : null,
        def.template === "money" ? h("button", { type: "button", class: "btn small primary", on: { click: () => actions.go("money") } }, "账本") : null,
        list ? h("button", { type: "button", class: "btn small", "aria-label": `${def.name} 上移`, disabled: i === 0, on: { click: () => actions.moveModule(mid, -1) } }, "↑") : null,
        list ? h("button", { type: "button", class: "btn small", "aria-label": `${def.name} 下移`, disabled: i === list.length - 1, on: { click: () => actions.moveModule(mid, 1) } }, "↓") : null,
        h("button", { type: "button", class: "btn small", data: { act: `hide-${mid}` }, on: { click: () => actions.toggleHidden(mid) } }, hidden.has(mid) ? "显示" : "隐藏"),
        h("button", { type: "button", class: "btn small", data: { act: `edit-${mid}` }, on: { click: () => actions.openEditor(mid) } }, "编辑")));
  };
  fill(root, h("div", { class: "col" },
    h("header", { class: "screen-h" }, h("h1", {}, "模块"), h("p", { class: "muted" }, "可调整首页顺序。暂停会停止排期，归档保留历史。")),
    h("button", { type: "button", class: "btn primary wide", data: { act: "new-module" }, on: { click: () => actions.openEditor(null) } }, "新建模块"),
    h("section", { class: "card pad" }, h("ul", { class: "modlist" }, live.map((mid, i) => row(mid, i, live)))),
    archived.length ? h("details", { class: "more card pad", data: { keep: "mod-archived" } }, h("summary", {}, `已归档（${archived.length}）`, tpl("i-chev")),
      h("ul", { class: "modlist" }, archived.map((mid, i) => row(mid, i, null)))) : null));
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
  kids.push(h("header", { class: "screen-h" }, h("h1", {}, `${def.icon || ""} ${def.name}`),
    h("p", { class: "muted" }, `${cnDate(f.date)}${backfill ? " · 补记" : ""}${editing ? " · 修改（保留原始填写时间）" : ""}${saved ? " · 已从草稿恢复" : ""}`)));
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
    saved ? h("button", { type: "button", class: "btn wide", data: { act: "drop-draft" }, on: { click: () => { actions.dropDraft(key); actions.closeForm("草稿已丢弃。"); } } }, "丢弃草稿") : null,
    h("button", { type: "button", class: "btn wide", on: { click: () => actions.closeForm("") } }, "返回"));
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
  const dayPicker = (cur, onChange, legend) => h("fieldset", { class: "tags" }, h("legend", {}, legend),
    [1, 2, 3, 4, 5, 6, 0].map((n) => h("label", { class: "tagopt" }, h("input", { type: "checkbox", value: String(n), checked: (cur || []).map(Number).includes(n),
      on: { change: (e) => onChange([...e.target.closest("fieldset").querySelectorAll("input:checked")].map((x) => Number(x.value))) } }), h("span", {}, WD_NAMES[n]))));

  const kids = [h("header", { class: "screen-h" }, h("h1", {}, mid ? `编辑：${base.name}` : "新建模块"),
    h("p", { class: "muted" }, "改动从「生效日期」起算，之前的日子仍按当时的设置判定。"))];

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
