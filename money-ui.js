// The ledger (账本) on screen: its own page, the entry dialog, and the cards it adds to the full list of
// today, the daily journal and the stats. All sums come from money.js; text goes in as text nodes only.
import { h, fill, tpl, cnDate, bar, sizeBars } from "./dom.js";
import { addDays, latestDef, localParts, monthEnd } from "./core.js";
import { modHead, pageHead, roundButton, seg, sheetHead, sizeColumn } from "./parts.js";
import { FIRST_DAY, KINDS, categoriesOf, filterMoney, moneyProblem, monthTotals, parseAmount, percent, signed, summarize, yuan } from "./money.js";
import { confirmBox } from "./dialog.js";

const NOTE_MAX = 200;
const MONTHS = 6;
const button = (act, label, click, cls = "btn small") =>
  h("button", { type: "button", class: cls, data: { act }, on: { click } }, label);
const total = (value, label, kind = "") => h("span", { class: `stat sm${kind ? ` is-${kind}` : ""}` }, h("b", { class: "stat-n num" }, yuan(value)), h("span", { class: "stat-l" }, label));
const monthName = (m) => `${m.slice(0, 4)}年${Number(m.slice(5, 7))}月`;

/** The entry dialog. `item` is the entry to change; without one it adds a new entry. */
export function editMoney(ctx, item = null) {
  const { actions, store, ix } = ctx;
  const dialog = document.getElementById("money-dialog");
  const key = `money|${item ? item.id : "new"}`;
  const latest = localParts(ctx.now).date;
  const blank = { kind: "out", amount: "", category: "", date: ctx.today, note: "" };
  const draft = store.draft(key);
  const work = { ...blank, ...(item || {}), ...(draft || {}) };
  const error = h("output", { class: "todo-error", role: "alert" });
  // A draft is only left when the app was closed in the middle of an entry. It keeps its own date, so say so.
  const said = h("output", { class: "muted", id: "money-said", "aria-live": "polite" }, draft ? "这是上次没存完的一笔，日期也是那时填的。" : "");
  const persist = () => { error.textContent = ""; store.saveDraft(key, { kind: work.kind, amount: work.amount, category: work.category, date: work.date, note: work.note }); };
  const field = (id, attrs) => h("input", { id: `money-${id}`, class: "field", value: work[id], ...attrs,
    on: { input: (e) => { work[id] = e.target.value; persist(); } } });
  const amount = field("amount", { type: "text", inputmode: "decimal", autocomplete: "off", placeholder: "0.00", maxlength: "16", required: true });
  const note = field("note", { type: "text", autocomplete: "off", placeholder: "可不填", maxlength: String(NOTE_MAX) });
  const date = field("date", { type: "date", min: FIRST_DAY, max: latest, required: true });
  const radio = (name, value, label, on, pick) => h("label", { class: "tagopt" },
    h("input", { type: "radio", name: `money-${name}`, value, checked: on, on: { change: () => { pick(value); persist(); } } }), h("span", {}, label));

  const categories = h("fieldset", { class: "tags" });
  function drawCategories() {
    const names = categoriesOf(ix, work.kind);
    // An entry keeps a category that was since taken off the list.
    if (item && item.kind === work.kind && !names.includes(item.category)) names.push(item.category);
    if (!names.includes(work.category)) work.category = "";
    fill(categories, h("legend", {}, "分类"), names.map((c) => radio("category", c, c, work.category === c, (v) => { work.category = v; })));
  }
  drawCategories();
  const kinds = h("fieldset", { class: "tags" }, h("legend", {}, "类型"),
    Object.entries(KINDS).map(([k, label]) => radio("kind", k, label, work.kind === k, (v) => { work.kind = v; drawCategories(); })));

  const close = () => { store.dropDraft(key); dialog.close(); };
  const missing = { "请填金额": amount, "请选日期": date, "日期不能": date };
  function save(again) {
    const problem = moneyProblem(work, latest);
    if (problem) {
      error.textContent = problem;
      const at = Object.keys(missing).find((k) => problem.startsWith(k));
      if (at) missing[at].focus();
      return;
    }
    const next = { kind: work.kind, amount: parseAmount(work.amount), category: work.category, date: work.date, note: work.note.trim() };
    if (!actions.saveMoney(item, next, again)) { error.textContent = "没有保存。请检查本机存储，或重新打开这一笔。"; return; }
    if (!again) { close(); return; }
    store.dropDraft(key);
    said.textContent = `已记下：${next.category} ${signed(next)}`;
    Object.assign(work, { amount: "", note: "" });
    amount.value = "";
    note.value = "";
    amount.focus();
  }
  const submit = (e) => { e.preventDefault(); save(false); };
  async function remove() {
    const yes = await confirmBox({ title: "删除这一笔？", body: `${cnDate(item.date)} · ${item.category} ${signed(item)}。删除后不再计入汇总。`, ok: "删除" });
    if (!yes) return;
    if (actions.saveMoney(item, { deleted: true })) close();
    else error.textContent = "没有删除。请重新打开这一笔再试。";
  }

  fill(dialog, h("form", { class: "pad money-form", on: { submit } },
    sheetHead("money-heading", item ? "修改这一笔" : "记一笔", "money-cancel", "取消", close),
    kinds,
    h("label", {}, "金额（元）", amount),
    categories,
    h("div", { class: "todo-when" }, h("label", {}, "日期", date), h("label", {}, "备注", note)),
    error, said,
    h("div", { class: "sheet-end" }, h("button", { type: "submit", class: "btn primary big", data: { act: "money-save" } }, "保存"),
      item ? button("money-delete", "删除这一笔", remove, "btn quiet bad") : button("money-again", "存下，再记一笔", () => save(true), "btn"))));
  dialog.oncancel = () => store.dropDraft(key);
  dialog.onclose = () => fill(dialog);
  dialog.showModal();
  amount.focus();
}

function moneyRow(ctx, r) {
  const status = ctx.store.status(r.id);
  return h("li", {}, h("button", { type: "button", class: "money-row", data: { act: "edit-money" }, on: { click: () => editMoney(ctx, r) } },
    h("span", { class: "money-t" }, h("b", {}, r.category), r.note ? h("span", { class: "muted" }, r.note) : null),
    status === "in" ? null : h("span", { class: "mark wait" }, ctx.mode === "demo" ? "演示" : status === "pending" ? "等待同步" : "待读回"),
    h("span", { class: `num money-n is-${r.kind}` }, signed(r))));
}
const rows = (ctx, list) => h("ul", { class: "money-list" }, list.map((r) => moneyRow(ctx, r)));

/** Ranked bars, one hue: how much of the total each category took. A tap filters the page by it. */
function breakdown(ctx, sum, kind) {
  const parts = sum.categories.filter((g) => g.kind === kind);
  if (!parts.length) return null;
  const { ui, actions } = ctx;
  return h("section", { class: "card pad money-parts", data: { kind } }, h("h2", { class: "card-h" }, `${KINDS[kind]}分类`),
    h("ul", {}, parts.map((g) => {
      const on = ui.moneyCat === g.category && ui.moneyKind === kind;
      return h("li", {}, h("button", { type: "button", "aria-pressed": String(on), "aria-label": `${g.category} ${yuan(g.cents)} 元，占${KINDS[kind]} ${percent(g.share)}，${g.count} 笔`,
        on: { click: () => actions.setUi(on ? { moneyCat: "", moneyKind: "" } : { moneyCat: g.category, moneyKind: kind }) } },
      h("span", { class: "money-cat" }, g.category), bar(g.cents, sum[kind], "占比"),
      h("span", { class: "num" }, yuan(g.cents)), h("span", { class: "num muted" }, percent(g.share))));
    })));
}

/**
 * The last months: columns to compare, and the same figures in a table. They end at this month as long as the month
 * on show is one of them, so tapping a column only moves the mark. Months before the first entry say nothing.
 */
function monthsCard(ctx, filter) {
  const current = localParts(ctx.now).date.slice(0, 7);
  const list = filterMoney(ctx.money, { ...filter, month: "" });
  const lately = monthTotals(list, current, MONTHS);
  const first = (ctx.money.at(-1)?.date || "").slice(0, 7);
  const months = (lately.some((m) => m.month === filter.month) ? lately : monthTotals(list, filter.month, MONTHS))
    .filter((m) => m.month >= first || m.month === filter.month);
  const kind = filter.kind || "out";
  const top = Math.max(1, ...months.map((m) => m[kind]));
  const cell = (label, v) => h("td", { "data-label": label }, h("b", { class: "num" }, yuan(v)));
  return h("section", { class: "card pad", data: { months: kind } }, h("h2", { class: "card-h" }, `近 ${MONTHS} 个月${KINDS[kind]}`),
    months.length > 1 ? h("div", { class: "months" }, months.map((m) => {
      const on = m.month === filter.month;
      return h("button", { type: "button", "aria-pressed": String(on), title: yuan(m[kind]), "aria-label": `${monthName(m.month)}：${KINDS[kind]} ${yuan(m[kind])}`,
        on: { click: () => ctx.actions.setUi({ moneyMonth: m.month }) } },
      h("span", { class: "months-b" }, sizeColumn(h("i", { class: on ? "on" : "" }), m[kind], top)), h("span", { class: "months-n" }, `${Number(m.month.slice(5))}月`));
    })) : null,
    h("details", { class: "more", data: { keep: "money-months" } }, h("summary", {}, `近 ${MONTHS} 个月收支表`, tpl("i-chev")),
      h("div", { class: "tw" }, h("table", { class: "rules money-months" },
        h("thead", {}, h("tr", {}, ["月份", "支出", "收入", "结余"].map((t) => h("th", { scope: "col" }, t)))),
        h("tbody", {}, [...months].reverse().map((m) => h("tr", {}, h("th", { scope: "row" }, monthName(m.month)),
          cell("支出", m.out), cell("收入", m.in), cell("结余", m.net))))))));
}

/** Everything under the filters: they apply to all of it. */
function results(ctx, filter) {
  const list = filterMoney(ctx.money, filter);
  const sum = summarize(list);
  const narrowed = filter.kind || filter.category || filter.text;
  const days = [...new Set(list.map((r) => r.date))];
  const label = [filter.kind && KINDS[filter.kind], filter.category, filter.text && `“${filter.text}”`].filter(Boolean).join(" · ");
  const sums = h("p", { class: "stats sums" },
    filter.kind === "in" ? null : total(sum.out, "支出"), filter.kind === "out" ? null : total(sum.in, "收入", "in"), filter.kind ? null : total(sum.net, "结余"),
    h("span", { class: "stat sm" }, h("b", { class: "stat-n num" }, String(sum.count)), h("span", { class: "stat-l" }, "笔")));
  // Three amounts share one row, so their size follows the longest.
  sums.style.setProperty("--n", String(Math.max(...[sum.out, sum.in, sum.net].map((c) => yuan(c).length))));
  return [
    narrowed ? h("p", { class: "money-narrowed muted" }, h("span", {}, `已筛选：${label}`),
      button("money-clear", "清除筛选", () => ctx.actions.setUi({ moneyKind: "", moneyCat: "", moneyText: "" }))) : null,
    h("section", { class: "card pad", data: { sum: "month" } }, sums),
    breakdown(ctx, sum, "out"), breakdown(ctx, sum, "in"),
    monthsCard(ctx, filter),
    days.length ? h("div", { class: "money-days" }, days.map((d) => {
      const of = list.filter((r) => r.date === d);
      const day = summarize(of);
      return h("section", { class: "money-day", data: { date: d } },
        h("h2", { class: "group-h" }, h("span", {}, cnDate(d)), h("span", { class: "num" }, [day.out ? `支出 ${yuan(day.out)}` : "", day.in ? `收入 ${yuan(day.in)}` : ""].filter(Boolean).join(" · "))),
        rows(ctx, of));
    })) : h("p", { class: "empty" }, narrowed ? "没有符合筛选的记录。" : "这个月还没有记录。点右上角的「＋」记一笔。"),
  ];
}

export function renderMoney(root, ctx) {
  const { ui, actions, today } = ctx;
  const def = latestDef(ctx.ix, "money");
  const current = localParts(ctx.now).date.slice(0, 7);
  const filter = { month: ui.moneyMonth || today.slice(0, 7), kind: ui.moneyKind || "", category: ui.moneyCat || "", text: ui.moneyText || "" };
  const body = h("div", { class: "money-results" });
  const draw = () => { fill(body, results(ctx, filter)); sizeBars(body); };
  const move = (label, text, to, off = false) => h("button", { type: "button", class: "btn small", "aria-label": label, disabled: off, on: { click: () => actions.setUi({ moneyMonth: to }) } }, text);
  const kinds = [["", "全部"], ...Object.entries(KINDS)];
  const names = [...new Set([].concat(filter.kind || Object.keys(KINDS)).flatMap((k) => categoriesOf(ctx.ix, k, ctx.money)))];
  if (filter.category && !names.includes(filter.category)) names.push(filter.category);
  // Typing filters at once and redraws the results only, so the box keeps its focus.
  const search = h("input", { type: "search", class: "field", id: "money-text", placeholder: "搜备注或分类", "aria-label": "搜备注或分类", value: filter.text,
    on: { input: (e) => { filter.text = e.target.value; ui.moneyText = e.target.value; actions.keepUi({ moneyText: e.target.value }); draw(); } } });
  fill(root, h("div", { class: "col" },
    pageHead(ctx, { title: def.name, back: ctx.back("money"), action: roundButton("new-money", "记一笔", () => editMoney(ctx)) }),
    h("div", { class: "monthnav" },
      move("上个月", "‹", addDays(`${filter.month}-01`, -1).slice(0, 7)),
      h("b", { class: "num grow" }, monthName(filter.month)),
      move("下个月", "›", addDays(monthEnd(`${filter.month}-01`), 1).slice(0, 7), filter.month >= current),
      move("回到这个月", "本月", current)),
    h("div", { class: "money-filters" },
      seg("类型", kinds.map(([k, label]) => [k, label, `money-kind-${k || "all"}`]), filter.kind,
        (k) => actions.setUi({ moneyKind: k, moneyCat: k && !categoriesOf(ctx.ix, k, ctx.money).includes(filter.category) ? "" : filter.category })),
      h("select", { class: "field", id: "money-cat", "aria-label": "按分类筛选", on: { change: (e) => actions.setUi({ moneyCat: e.target.value }) } },
        h("option", { value: "" }, "全部分类"), names.map((c) => h("option", { value: c, selected: c === filter.category }, c))),
      search),
    body));
  draw();
}

// ---------------------------------------------------------------- cards on the other screens

const open = (ctx, label, from) => button("open-money", label, () => ctx.actions.go("money", from), "btn small quiet");

/** 全部安排: what was entered today. It is not a task, so it never counts as open or done. */
export function moneyCard(ctx, def) {
  const list = filterMoney(ctx.money, { from: ctx.today, to: ctx.today });
  const sum = summarize(list);
  return h("section", { class: "card pad task", data: { mid: "money" } },
    modHead(def, open(ctx, "打开账本 ›", "today"), button("new-money", "＋ 记一笔", () => editMoney(ctx), "btn small soft")),
    h("p", { class: "muted" }, list.length ? `今天 ${sum.count} 笔 · 支出 ${yuan(sum.out)}${sum.in ? ` · 收入 ${yuan(sum.in)}` : ""}` : "今天还没记账。"));
}

export function moneyJournal(ctx, date) {
  const list = filterMoney(ctx.money, { from: date, to: date });
  if (!list.length) return null;
  const def = latestDef(ctx.ix, "money");
  const sum = summarize(list);
  return h("section", { class: "card pad jmod", data: { mid: "money" } },
    modHead(def, open(ctx, "打开账本 ›")),
    h("p", { class: "muted small" }, [sum.out ? `支出 ${yuan(sum.out)}` : "", sum.in ? `收入 ${yuan(sum.in)}` : ""].filter(Boolean).join(" · ")),
    rows(ctx, list));
}

export function moneyStats(ctx, def, from, to) {
  const sum = summarize(filterMoney(ctx.money, { from, to }));
  const top = sum.categories.find((g) => g.kind === "out");
  return h("section", { class: "card pad smod", data: { mid: "money" } },
    modHead(def, open(ctx, "打开账本 ›")),
    h("p", { class: "stats" }, total(sum.out, "支出"), total(sum.in, "收入", "in"), total(sum.net, "结余")),
    h("p", { class: "muted small" }, sum.count ? `${sum.count} 笔${top ? ` · 支出最多的是${top.category}，${yuan(top.cents)}` : ""}` : "这段时间没有记账。"));
}
