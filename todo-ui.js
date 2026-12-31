// A task has a single current state, independent of recurring check-in targets.
import { h, fill, tpl, cnDate } from "./dom.js";
import { localParts, addDays, defAt } from "./core.js";
import { modHead, pageHead, pill, roundButton, sheetHead } from "./parts.js";
import { todoGroup } from "./todos.js";

const groups = { overdue: "已逾期", today: "今天到期", inbox: "未设日期", later: "以后到期", done: "已完成" };
const button = (act, label, click, cls = "btn small") =>
  h("button", { type: "button", class: cls, data: { act }, on: { click } }, label);

export function editTodo(ctx, item = null) {
  const { actions, store } = ctx;
  const dialog = document.getElementById("todo-dialog");
  const key = "todo|" + (item?.id || "new");
  const draft = store.draft(key);
  const initial = draft || item || {};
  const error = h("output", { class: "todo-error", role: "alert" });
  const field = (id, type, attrs = {}) => h("input", { id: "todo-" + id, class: "field", type, value: initial[id] || "", ...attrs });
  const title = field("title", "text", { placeholder: "要做什么？", maxlength: "160", required: true, autofocus: true });
  const note = h("textarea", { id: "todo-note", class: "field area", placeholder: "补充细节或下一步", rows: "3", maxlength: "3000" }, initial.note || "");
  const due = field("due", "date", { max: "9999-12-31" });
  const time = field("time", "time");
  const values = () => ({ title: title.value, note: note.value, due: due.value, time: time.value });
  const day = localParts(ctx.now).date;
  const shortcuts = [["due-none", "不设期限", ""], ["due-today", "今天", day], ["due-tomorrow", "明天", addDays(day, 1)]].map(([act, text, d]) =>
    h("button", { type: "button", class: "chip", data: { act }, on: { click: () => { due.value = d; persist(); } } }, text));
  function drawDue() {
    time.disabled = !due.value;
    ["", day, addDays(day, 1)].forEach((d, i) => shortcuts[i].setAttribute("aria-pressed", String(due.value === d)));
  }
  function persist() {
    error.textContent = "";
    if (!due.value) time.value = "";
    drawDue();
    store.saveDraft(key, values());
  }
  drawDue();
  const label = (text, control) => h("label", {}, text, control);
  const close = () => { store.dropDraft(key); dialog.close(); };
  function save(patch) {
    if (actions.saveTodo(item, patch)) close();
    else error.textContent = "未保存。请检查本机存储或重新打开最新的待办。";
  }
  const submit = (e) => {
    e.preventDefault();
    if (!title.value.trim()) { error.textContent = "请填写待办名称。"; title.focus(); return; }
    save({ ...values(), title: title.value.trim(), note: note.value.trim() });
  };
  const footer = h("div", { class: "sheet-end" },
    h("button", { type: "submit", class: "btn primary big", data: { act: "save-todo" } }, item ? "保存修改" : "加入待办"),
    item ? button("delete-todo", "删除待办", confirmDelete, "btn quiet bad") : null);
  function confirmDelete() {
    fill(footer, h("div", { class: "duo" }, button("cancel-delete", "取消", close, "btn"),
      button("confirm-delete", "确认删除", () => save({ deleted: true }), "btn danger")));
    error.textContent = "删除后，清单和手记都将移除这项待办。";
    footer.querySelector("button").focus();
  }
  const form = h("form", { class: "pad", on: { submit, input: persist } },
    sheetHead("todo-heading", item ? "编辑待办" : "新待办", "cancel-todo", "取消", close),
    label("事项", title),
    h("div", { class: "chips" }, shortcuts),
    h("div", { class: "todo-when" }, label("截止日期", due), label("截止时间", time)),
    label("备注", note), error, footer);
  fill(dialog, form);
  dialog.oncancel = () => store.dropDraft(key);
  dialog.onclose = () => fill(dialog);
  dialog.showModal();
}

/** When an item is due, in words. `brief` keeps to what fits beside the title on the home page. */
function dueText(ctx, item, group, brief) {
  const today = localParts(ctx.now).date;
  if (item.done) return brief ? "" : cnDate(item.done) + " 完成";
  if (!item.due) return "";
  const day = item.due === today ? (brief && item.time ? "" : "今天") : item.due === addDays(today, 1) ? "明天"
    : item.due.slice(0, 4) === today.slice(0, 4) ? cnDate(item.due).split(" ")[0] : item.due;
  return [group === "overdue" ? "逾期" : "", day, brief && item.due < today ? "" : item.time].filter(Boolean).join(" ");
}

function itemRow(ctx, item, brief = false) {
  const group = todoGroup(item, ctx.today, ctx.now);
  const toggle = h("input", { type: "checkbox", checked: Boolean(item.done), data: { act: "toggle-todo" },
    "aria-label": (item.done ? "重新打开 " : "完成 ") + item.title, on: { change: (e) => {
      if (!ctx.actions.saveTodo(item, { done: item.done ? "" : ctx.today })) {
        e.target.checked = Boolean(item.done);
        e.target.closest("li").append(h("span", { role: "alert" }, "未保存，请重试。"));
      }
    } } });
  const due = dueText(ctx, item, group, brief);
  return h("li", { class: "todo-item is-" + group },
    h("label", {}, toggle),
    button("edit-todo", [
      h("span", { class: "todo-t" }, h("span", { class: "todo-title" }, item.title), item.note ? h("span", { class: "todo-preview" }, item.note) : null),
      due ? pill(due, group === "overdue" ? "bad" : "") : null,
    ], () => editTodo(ctx, item), "todo-edit"));
}

const rows = (ctx, items, brief) => h("ul", { class: "todo-rows" }, items.map((item) => itemRow(ctx, item, brief)));

/** 首页: what is open, how much of it is overdue, and the one item to look at first. */
export function todoTile(ctx) {
  const open = ctx.todos.filter((x) => !x.done);
  const groupOf = (x) => todoGroup(x, ctx.today, ctx.now);
  const late = open.filter((x) => groupOf(x) === "overdue").length;
  const next = open.find((x) => groupOf(x) !== "later");
  return h("section", { class: "card tile w2", data: { mid: "todo" } },
    h("div", { class: "tile-h" }, h("h2", {}, h("button", { type: "button", class: "tile-open", data: { act: "all-todos" }, on: { click: () => ctx.actions.go("todos") } },
      open.length ? `待办 · ${open.length} 项未完` : "待办")), late ? pill(`${late} 项逾期`, "bad") : null),
    next ? rows(ctx, [next], true) : h("p", { class: "muted" }, open.length ? `下一项 ${cnDate(open[0].due)} 到期` : ctx.todos.length ? "都完成了。" : "还没有待办。"));
}

const addButton = (ctx) => button("new-todo", "＋ 新建", () => editTodo(ctx), "btn small soft");
const listButton = (ctx, label) => button("all-todos", label, () => ctx.actions.go("todos"), "btn small quiet");

export function todoCard(ctx, def) {
  const open = ctx.todos.filter((x) => !x.done);
  const active = open.filter((x) => todoGroup(x, ctx.today, ctx.now) !== "later");
  const completed = ctx.todos.filter((x) => x.done === ctx.today);
  return h("section", { class: "card pad task todo-home", data: { mid: def.mid } },
    modHead(def, listButton(ctx, "全部 " + ctx.todos.length + " ›"), addButton(ctx)),
    active.length ? rows(ctx, active.slice(0, 3)) : h("p", { class: "muted" },
      open.length ? "下一项到期于 " + cnDate(open[0].due) : "没有未完成的待办。"),
    active.length > 3 ? listButton(ctx, "还有 " + (active.length - 3) + " 项待处理") : null,
    completed.length ? h("details", { class: "todo-fold", data: { keep: "todo-today-done" } },
      h("summary", {}, "今天已完成 " + completed.length + " 项", tpl("i-chev")), rows(ctx, completed)) : null);
}

export function renderTodos(root, ctx) {
  const def = defAt(ctx.ix, "todo", ctx.today);
  const buckets = {};
  for (const item of ctx.todos) (buckets[todoGroup(item, ctx.today, ctx.now)] ??= []).push(item);
  const count = ctx.todos.length - (buckets.done?.length || 0);
  fill(root, h("div", { class: "col" },
    pageHead(ctx, { title: def.name, note: count ? `${count} 项未完成` : "没有未完成的待办", action: roundButton("new-todo", "新建待办", () => editTodo(ctx)) }),
    !ctx.todos.length ? h("p", { class: "empty" }, "清单是空的。新建一项待办，随时勾选完成。") : null,
    Object.entries(groups).map(([key, text]) => {
      const items = buckets[key];
      if (!items) return null;
      const title = text + " · " + items.length;
      if (key === "done") {
        items.sort((a, b) => b.done.localeCompare(a.done));
        return h("details", { class: "todo-fold", data: { group: key, keep: "todos-done" } },
          h("summary", {}, title, tpl("i-chev")), rows(ctx, items));
      }
      return h("section", { class: "group-list", data: { group: key } }, h("h2", { class: "group-h" }, title), rows(ctx, items));
    })));
}

export function todoJournal(ctx, date) {
  const items = ctx.todos.filter((x) => (x.done || x.due) === date);
  if (!items.length) return null;
  const def = defAt(ctx.ix, "todo", date);
  return h("section", { class: "card pad jmod", data: { mid: def.mid } },
    modHead(def, listButton(ctx, "查看全部 ›")),
    rows(ctx, items));
}

export function todoStats(ctx, def, from, to) {
  const inRange = (d) => d >= from && d <= to;
  const done = ctx.todos.filter((x) => inRange(x.done)).length;
  const pending = ctx.todos.filter((x) => !x.done && inRange(x.due));
  const late = pending.filter((x) => todoGroup(x, ctx.today, ctx.now) === "overdue").length;
  const metric = (n, label) => h("span", { class: "stat sm" }, h("b", { class: "stat-n num" }, String(n)), h("span", { class: "stat-l" }, label));
  return h("section", { class: "card pad smod", data: { mid: def.mid } },
    modHead(def, listButton(ctx, "查看全部 ›")),
    h("p", { class: "stats" }, metric(done, "期间完成"), metric(pending.length, "期间到期未完成"), metric(late, "其中逾期")));
}
