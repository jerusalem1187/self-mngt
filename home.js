// The home page: a bento of tiles in the order the user gave the modules. A tile has one figure and at most one
// button; a tap anywhere else on it opens the details. Tiles keep their place when their state changes. The
// quick-record sheet behind the "＋" is here too.
import { h, fill, tpl, cnDate } from "./dom.js";
import { columns, dot, kpi, modSign, pageHead, pill, ring, roundButton, sheetHead } from "./parts.js";
import { editTodo, todoTile } from "./todo-ui.js";
import { editMoney } from "./money-ui.js";
import { monthTotals, yuan } from "./money.js";
import * as C from "./core.js";

const LARGE = 2;          // modules shown with their figure and a button
const SMALL = 3;          // modules after those, one line each; the rest waits in 全部安排
const STEP = 10;          // the most minutes one tap records

export function fmtNum(n) { return Number.isInteger(n) ? String(n) : String(Math.round(n * 10) / 10); }

/** The window a record made now belongs to: one that is open and not done yet. */
export function currentWindow(task) {
  return (task.windows || []).find((w) => w.state === "now" && !(task.ev.each && w.progress.met));
}

/**
 * What a module can record without its form: { field, type } where type is minutes, count, check or done, or null
 * when something has to be filled in. A form that is nothing but one box to tick needs no form.
 */
export function quickField(def) {
  const g = def.goal || {};
  const fields = def.fields || [];
  const counted = fields.find((f) => f.key === g.field);
  const needed = fields.filter((f) => f.required && f !== counted);
  if (def.template === "exercise") return { field: null, type: "minutes" };
  if (g.kind === "subtasks") return null;
  if (needed.length === 1 && !counted && needed[0].type === "check") return { field: needed[0], type: "check" };
  if (needed.length) return null;
  if (counted) return { duration: { field: counted, type: "minutes" }, count: { field: counted, type: "count" }, check: { field: counted, type: "check" } }[counted.type] || null;
  return g.kind === "once" ? { field: null, type: "done" } : null;
}

/** Record `amount` for a module as it stands: exercise takes its item and note along, `each` windows get their own part. */
export function quickRecord(task, ctx, amount) {
  const { mid, def, date, ev, windows } = task;
  const { field, type } = quickField(def);
  const now = currentWindow(task);
  if (def.template === "exercise") { ctx.actions.addExercise(date, amount, ev.each ? now?.idx : undefined); return; }
  const win = now && !now.allDay ? now.idx : ev.each ? (windows || []).find((w) => !w.progress.met)?.idx : undefined;
  const much = { minutes: ` ${amount} 分钟`, count: ` ${amount} ${C.goalUnit(def)}` }[type] || "";
  ctx.actions.addEntry(mid, date, field ? { [field.key]: amount } : {}, { win, text: def.name + much });
}

/** Which review a tap opens: the one already written for this window, or a new one. */
function reviewTarget(task) {
  const { mid, date, ev } = task;
  const win = ev.each ? currentWindow(task)?.idx : undefined;
  const editId = Number.isInteger(win) ? ev.marked.filter(({ c }) => c.win === win).at(-1)?.e.id : ev.entries.at(-1)?.id;
  return { mid, date, editId, win };
}

/** What the button of the market review says. `brief` is for a tile. */
export function reviewButton(task, ctx, brief = false) {
  const { mid, date, editId, win } = reviewTarget(task);
  const draft = ctx.store.draft(`form|${mid}|${date}|`);
  const label = editId ? (brief ? "修改复盘" : "修改今天的复盘")
    : draft ? (brief ? "继续写" : "继续写复盘（有草稿）") : C.comeback(task) ? "写极简复盘" : "写复盘";
  return h("button", { type: "button", class: `btn${editId ? "" : " primary"} wide`, data: { act: `form-${mid}` },
    on: { click: () => ctx.actions.openForm(mid, date, { editId, win }) } }, label);
}

/** The questions the market review still has to check: due by now, and without a verdict from today. */
export function openQuestions(task, ctx) {
  const checked = new Set(task.ev.entries.flatMap((e) => (e.values?.checks || []).filter((c) => c?.verdict).map((c) => c.qid)));
  return C.questionsFor(ctx.ix, task.date, task.mid).due.filter((q) => !checked.has(q.qid));
}

// ---------------------------------------------------------------- one module

const goalKind = (def) => (def.goal || {}).kind;

/** The window a tile names: the open one, else the next to come, else the last one missed. What is done says nothing. */
function shownWindow(task) {
  const { ev, section, windows } = task;
  if (section === "now") return currentWindow(task);
  const left = windows.filter((w) => !(ev.each && w.progress.met)).sort((a, b) => a.s - b.s);
  return section === "later" ? left.find((w) => w.state === "later") : section === "past" ? left.at(-1) : null;
}

/** What a tile measures: the week of a weekly goal, the open window of an `each` module, or the day. */
function amount(task) {
  const { def, ev, week } = task;
  if (week && goalKind(def) === "weekly") return { ...week, unit: week.kind === "days" ? "天" : C.goalUnit(def), span: "本周" };
  return (ev.each && currentWindow(task)?.progress) || ev.progress;
}
/** Is there something to count, or only done and not done? */
const counts = ({ unit, target }) => Boolean(unit) || target > 1;
const tally = ({ value, target, unit, span }) => [span, `${fmtNum(value)} / ${fmtNum(target)}`, unit].filter(Boolean).join(" ");

/** How a module stands when there is nothing to press: { text, tone, dot }. */
function standing(task) {
  const { def, ev, section, week } = task;
  if (section === "later") return { text: `${C.fmtHM(shownWindow(task).s)} 开始`, dot: "next" };
  if (section === "past") return { text: "已过时段", dot: "free" };
  if (section === "done") {
    const kind = goalKind(def);
    // One record settles the day of a weekly goal, not the week.
    if (task.weekDone || (kind === "weekly" && week?.met)) return { text: "本周已够", tone: "ok", dot: "done" };
    if (ev.label) return { text: { weekly: "今天已记", total: "已达标" }[kind] || "已完成", tone: "ok", dot: "done" };
    return { text: ev.autoRest ? C.EXC.rest : C.EXC[(ev.exception || {}).kind] || "已豁免", dot: "free" };
  }
  const p = amount(task);
  const now = currentWindow(task);
  return { text: counts(p) ? tally(p) : now && !now.allDay ? `还剩 ${C.fmtLeft(now.left)}` : "还没记", dot: "open" };
}

function figure(task, ctx) {
  const { def } = task;
  if (def.template === "market") return kpi(String(openQuestions(task, ctx).length), "待验证");
  const p = amount(task);
  if (!counts(p)) return ring(p.met ? 1 : 0, 1, `${def.name}：${p.met ? "已完成" : "还没做"}`, h("span", { class: "ring-i" }, modSign(def)));
  const text = `${fmtNum(p.value)}/${fmtNum(p.target)}`;
  const under = [p.span, p.unit].filter(Boolean).join(" · ");
  return ring(p.value, p.target, `${def.name}：${tally(p)}`, h("b", { class: text.length > 6 ? "long" : "" }, text), under ? h("small", {}, under) : null);
}

/** The lines under the figure: how the week stands, and the window and what is left of it. */
function facts(task) {
  const { def, section, week } = task;
  const w = shownWindow(task);
  const lines = [week?.kind === "days" && goalKind(def) !== "weekly" ? `本周 ${week.value} / ${week.target} 天` : "", w && !w.allDay ? w.label : "",
    w && !w.allDay && section === "now" ? `还剩 ${C.fmtLeft(w.left)}` : ""].filter(Boolean);
  return lines.length ? h("p", { class: "facts" }, lines.map((t) => h("span", {}, t))) : null;
}

function mainButton(task, ctx) {
  const { mid, def, date, ev } = task;
  if (task.section !== "now") { const s = standing(task); return pill(s.text, s.tone); }
  if (def.template === "market") return reviewButton(task, ctx, true);
  const soft = (act, label, click) => h("button", { type: "button", class: "btn soft wide", data: { act }, on: { click } }, label);
  const quick = quickField(def);
  if (!quick) return soft(`form-${mid}`, ctx.store.draft(`form|${mid}|${date}|`) ? "继续填写" : "填写", () => ctx.actions.openForm(mid, date, { win: ev.each ? currentWindow(task)?.idx : undefined }));
  const { value, target, unit } = amount(task);
  if (["minutes", "count"].includes(quick.type)) {
    // Without a goal that adds them up, how much it was is for the user to say: the page of the module has the choices.
    if (def.template !== "exercise" && !["total", "weekly"].includes(goalKind(def))) return soft(`pick-${mid}`, "去记录", () => ctx.actions.showToday(mid));
    if (quick.type === "count") return soft(`quick-${mid}`, `+1 ${C.goalUnit(def)}`, () => quickRecord(task, ctx, 1));
    const left = unit === "分钟" ? Math.ceil(target - value) : STEP;
    const minutes = left > 0 ? Math.min(STEP, left) : STEP;
    return soft(`quick-${mid}`, `+${minutes} 分钟`, () => quickRecord(task, ctx, minutes));
  }
  return soft(`quick-${mid}`, target > 1 ? "+1 次" : "完成", () => quickRecord(task, ctx, true));
}

/** The title of a tile is the button that opens it, stretched over the whole tile (.tile-open::after). */
function largeTile(task, ctx) {
  const { mid, def, section } = task;
  return h("section", { class: "card tile", data: { mid, section } },
    h("div", { class: "tile-h" }, h("h2", {}, h("button", { type: "button", class: "tile-open", data: { act: `open-${mid}` }, on: { click: () => ctx.actions.showToday(mid) } }, def.name)),
      task.remindDue ? pill("提醒", "pri") : null),
    figure(task, ctx), facts(task), h("div", { class: "tile-end" }, mainButton(task, ctx)));
}

/** A tile that is one button. */
function buttonTile({ act, title, mid, section, click }, ...body) {
  return h("button", { type: "button", class: "card tile", data: { act, ...(mid && { mid }), ...(section && { section }) }, on: { click } },
    h("span", { class: "tile-t" }, title), body);
}

function smallTile(task, ctx) {
  const s = standing(task);
  return buttonTile({ act: `open-${task.mid}`, title: task.def.name, mid: task.mid, section: task.section, click: () => ctx.actions.showToday(task.mid) },
    h("span", { class: "tile-s" }, dot(s.dot), s.text));
}

// ---------------------------------------------------------------- rules, spending, coming back

const ANSWER_DOT = { y: "done", n: "miss", na: "free" };
/** Only the rules that need an answer are counted here; one that follows a module answers itself. */
function rulesTile(ctx) {
  const asked = ctx.rules.due.filter((r) => !r.auto);
  const list = asked.length ? asked : ctx.rules.due;
  const answered = list.filter((r) => r.answered).length;
  return buttonTile({ act: "home-rules", title: "规则", click: () => ctx.actions.go("rules", "today") },
    kpi(String(answered), `/ ${list.length} 已记`),
    h("span", { class: "dots" }, list.map((r) => dot(ANSWER_DOT[r.answered] || "open"))),
    h("span", { class: "tile-s small" }, ctx.rules.left ? `${ctx.rules.left} 条没记` : asked.length ? "都记了" : "由模块自动判断"));
}

/** This month's spending against the months before it, from the first month with an entry on. */
function moneyTile(ctx) {
  const month = ctx.today.slice(0, 7);
  const first = (ctx.money.at(-1)?.date || month).slice(0, 7);
  const months = monthTotals(ctx.money, month).filter((m) => m.month >= first || m.month === month);
  const { out, count, categories } = months.at(-1);
  const spent = categories.filter((g) => g.kind === "out").reduce((n, g) => n + g.count, 0);
  const [whole, part] = yuan(out).split(".");
  return buttonTile({ act: "home-money", title: "本月支出", click: () => { ctx.actions.keepUi({ moneyMonth: "", moneyKind: "", moneyCat: "", moneyText: "" }); ctx.actions.go("money", "today"); } },
    kpi(whole, `.${part}`, "sum"),
    months.length > 1 ? columns(months.map((m) => m.out), `近 ${months.length} 个月支出：${months.map((m) => `${Number(m.month.slice(5))}月 ${yuan(m.out)}`).join("，")}`)
      : h("span", { class: "tile-s small" }, spent ? `${spent} 笔` : count ? "只记了收入" : "还没记账"));
}

/** 不连续漏两次: what was missed last time, with the smallest dose that counts today. One tap opens it. */
function comebackTile(tasks, ctx) {
  const list = tasks.map((t) => ({ t, back: C.comeback(t) })).filter((x) => x.back);
  if (!list.length) return null;
  return h("section", { class: "card foc comeback w2", "aria-label": "接上" },
    h("p", {}, `${list.some((x) => x.back.yesterday) ? "昨天" : "上次"}空了，今天做最低档就算接上`),
    h("div", { class: "chips" }, list.slice(0, 3).map(({ t, back }) => h("button", { type: "button", class: "chip comeback-go", data: { act: `back-${t.mid}` }, on: { click: () => ctx.actions.showToday(t.mid) } },
      h("span", {}, t.def.name), h("b", {}, back.text)))),
    list.length > 3 ? h("p", { class: "muted small" }, `还有 ${list.length - 3} 个，在「全部安排」里。`) : null);
}

// ---------------------------------------------------------------- the page

const active = (tasks, mid) => tasks.find((t) => t.mid === mid && t.def.status === "active");

export function homePage(tasks, ctx) {
  const { today, now, rules, actions } = ctx;
  const planned = tasks.filter((t) => t.section !== "link" && t.section !== "off");
  const small = planned.slice(LARGE, LARGE + SMALL);
  const more = planned.length - LARGE - small.length;
  const all = buttonTile({ act: "show-all", title: "全部安排", click: () => actions.showToday("all") },
    h("span", { class: "tile-s" }, more > 0 ? `还有 ${more} 项` : "分组、进度和提醒"));
  const halves = [...planned.slice(0, LARGE).map((t) => largeTile(t, ctx)),
    active(tasks, "rules") && rules.due.length ? rulesTile(ctx) : null, active(tasks, "money") ? moneyTile(ctx) : null,
    ...small.map((t) => smallTile(t, ctx)), all].filter(Boolean);
  // No hole at the end of the grid: the last tile takes the whole row when it is alone in it.
  if (halves.length % 2) all.classList.add("w2");
  const clock = C.localParts(now);
  return h("div", { class: "col" },
    pageHead(ctx, { title: "今日", note: [h("time", { datetime: today }, cnDate(today)), ` · ${clock.date === today ? "" : "次日 "}${C.fmtHM(clock.min)}`],
      action: roundButton("quick", "快速记录", () => openQuick(ctx)) }),
    planned.length ? null : h("p", { class: "muted" }, "今天没有打卡安排。"),
    h("div", { class: "bento" }, comebackTile(tasks, ctx), halves.slice(0, 2), active(tasks, "todo") ? todoTile(ctx) : null, halves.slice(2)));
}

/** 快速记录: the four things written down most often, and minutes for whatever counts them. */
function openQuick(ctx) {
  const { actions, ix, now, rules } = ctx;
  const dialog = document.getElementById("quick-dialog");
  const tasks = C.todayTasks(ix, now);
  const then = (fn) => () => { dialog.close(); fn(); };
  const item = (act, icon, label, fn) => h("button", { type: "button", data: { act }, on: { click: then(fn) } }, tpl(icon), label);
  const market = tasks.find((t) => t.def.template === "market" && (t.section === "now" || t.ev.entries.length || (t.section === "past" && t.def.strict !== "strict")));
  const review = market && reviewTarget(market);
  const items = [
    active(tasks, "todo") && item("new-todo", "i-todo", "新待办", () => editTodo(ctx)),
    active(tasks, "money") && item("new-money", "i-wallet", "记一笔", () => editMoney(ctx)),
    active(tasks, "rules") && rules.due.length ? item("quick-rules", "i-checks", "答规则", () => actions.go("rules", "today")) : null,
    review && item("quick-review", "i-market", review.editId ? "改复盘" : "写复盘", () => actions.openForm(review.mid, review.date, review)),
  ].filter(Boolean);
  const minutes = tasks.filter((t) => quickField(t.def)?.type === "minutes" && (t.section === "now" || (t.mid === "exercise" && t.section !== "off")));
  fill(dialog, h("div", { class: "pad" }, sheetHead("quick-heading", "快速记录", "quick-close", "关闭", () => dialog.close()),
    items.length ? h("div", { class: "quick" }, items) : null,
    minutes.map((t) => h("div", { class: "quick-m" }, h("h3", {}, t.def.name),
      h("div", { class: "chips" }, [5, 10, 20].map((m) => h("button", { type: "button", class: "chip", data: { act: `add-${t.mid}-${m}` }, on: { click: then(() => quickRecord(t, ctx, m)) } }, `+${m} 分钟`))))),
    items.length || minutes.length ? null : h("p", { class: "muted" }, "现在没有可以快速记录的内容。")));
  dialog.onclick = (e) => { if (e.target === dialog) dialog.close(); };      // a tap beside the sheet
  dialog.onclose = () => fill(dialog);
  dialog.showModal();
}
