// A task has a single current state, independent of recurring check-in targets.
import { h, fill, tpl, cnDate } from "./dom.js";
import { localParts, addDays, defAt } from "./core.js";
import { todoGroup } from "./todos.js";

const groups = { overdue: "已逾期", today: "今天到期", inbox: "未设日期", later: "以后到期", done: "已完成" };
const button = (act, label, click, cls = "btn small") =>
  h("button", { type: "button", class: cls, data: { act }, on: { click } }, label);

function editTodo(ctx, item = null) {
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
  function persist() {
    error.textContent = "";
    if (!due.value) time.value = "";
    time.disabled = !due.value;
    store.saveDraft(key, values());
  }
  time.disabled = !due.value;
  const setDue = (d) => { due.value = d; persist(); };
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
  const day = localParts(ctx.now).date;
  const submitButton = h("button", { type: "submit", class: "btn primary", data: { act: "save-todo" } }, item ? "保存修改" : "添加待办");
  const footer = h("div", { class: "duo" }, button("cancel-todo", "取消", close), submitButton);
  function confirmDelete() {
    fill(footer, button("cancel-delete", "取消", close),
      button("confirm-delete", "确认删除", () => save({ deleted: true }), "btn todo-danger"));
    error.textContent = "删除后，清单和手记都将移除这项待办。";
    footer.querySelector("button").focus();
  }
  const form = h("form", { class: "pad", on: { submit, input: persist } },
    h("h2", { id: "todo-heading" }, item ? "编辑待办" : "新建待办"),
    label("事项", title),
    h("div", { class: "todo-when" }, label("截止日期", due), label("截止时间", time)),
    h("div", { class: "todo-shortcuts" },
      button("due-today", "今天", () => setDue(day)),
      button("due-tomorrow", "明天", () => setDue(addDays(day, 1))),
      button("due-none", "不设期限", () => setDue(""))),
    label("备注", note), error, footer,
    item ? button("delete-todo", "删除待办", confirmDelete, "btn todo-delete") : null);
  fill(dialog, form);
  dialog.oncancel = () => store.dropDraft(key);
  dialog.onclose = () => fill(dialog);
  dialog.showModal();
}

function itemRow(ctx, item, brief = false) {
  const group = todoGroup(item, ctx.today, ctx.now);
  const date = group === "today" ? "今天" : group === "later" && item.due === addDays(localParts(ctx.now).date, 1)
    ? "明天" : item.due && (item.due.slice(0, 4) === ctx.today.slice(0, 4) ? cnDate(item.due).split(" ")[0] : item.due);
  const when = item.done ? cnDate(item.done) + " 完成" : !item.due ? "未设日期"
    : [group === "overdue" ? "逾期" : "", date, item.time].filter(Boolean).join(" ");
  const toggle = h("input", { type: "checkbox", checked: Boolean(item.done), data: { act: "toggle-todo" },
    "aria-label": (item.done ? "重新打开 " : "完成 ") + item.title, on: { change: (e) => {
      if (!ctx.actions.saveTodo(item, { done: item.done ? "" : ctx.today })) {
        e.target.checked = Boolean(item.done);
        e.target.closest("li").append(h("span", { role: "alert" }, "未保存，请重试。"));
      }
    } } });
  const short = group === "today" ? item.time || "今天" : group === "overdue" ? "已逾期" : "未设日期";
  return h("li", { class: "todo-item is-" + group + (brief ? " brief-row" : ""), data: brief ? { mid: "todo" } : {} },
    h("label", {}, toggle),
    button("edit-todo", [
      h("span", { class: "todo-title" }, item.title),
      h("span", { class: "todo-deadline", "aria-label": when }, brief ? short : when),
      !brief && item.note ? h("span", { class: "todo-preview muted" }, item.note) : null,
    ], () => editTodo(ctx, item), "todo-edit"));
}

export function newTodoButton(ctx) {
  return h("button", { type: "button", class: "brief-add", "aria-label": "新建待办",
    data: { act: "new-todo" }, on: { click: () => editTodo(ctx) } }, tpl("i-plus"));
}

export function briefTodo(ctx) {
  const open = ctx.todos.filter((item) => !item.done);
  const next = open.find((item) => todoGroup(item, ctx.today, ctx.now) !== "later");
  const row = next ? itemRow(ctx, next, true) : h("li", { class: "brief-row", data: { mid: "todo" } },
    button("open-todo", [tpl("i-rules"), "待办", h("span", { class: "todo-deadline" }, open.length ? "以后到期" : "已清空")],
      () => ctx.actions.go("todos"), "brief-name"));
  return { row, count: open.length };
}

const addButton = (ctx) => button("new-todo", "＋ 新建", () => editTodo(ctx), "btn small primary");
const listButton = (ctx, label) => button("all-todos", label, () => ctx.actions.go("todos"), "btn small todo-link");
const rows = (ctx, items) => h("ul", { class: "todo-rows" }, items.map((item) => itemRow(ctx, item)));

export function todoCard(ctx, def) {
  const open = ctx.todos.filter((x) => !x.done);
  const active = open.filter((x) => todoGroup(x, ctx.today, ctx.now) !== "later");
  const completed = ctx.todos.filter((x) => x.done === ctx.today);
  return h("section", { class: "card pad task todo-home", data: { mid: def.mid } },
    h("div", { class: "task-h" }, h("h3", {}, def.icon + " " + def.name),
      listButton(ctx, "全部 " + ctx.todos.length + " ›"), addButton(ctx)),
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
    h("header", { class: "brief-head" }, h("span", {}, count + " 项未完成"), newTodoButton(ctx)),
    h("h1", {}, def.name),
    !ctx.todos.length ? h("p", { class: "empty" }, "清单是空的。新建一项待办，随时勾选完成。") : null,
    Object.entries(groups).map(([key, text]) => {
      const items = buckets[key];
      if (!items) return null;
      const title = text + " · " + items.length;
      if (key === "done") {
        items.sort((a, b) => b.done.localeCompare(a.done));
        return h("details", { class: "card pad todo-fold", data: { group: key, keep: "todos-done" } },
          h("summary", {}, title, tpl("i-chev")), rows(ctx, items));
      }
      return h("section", { class: "card pad", data: { group: key } }, h("h3", {}, title), rows(ctx, items));
    })));
}

export function todoJournal(ctx, date) {
  const items = ctx.todos.filter((x) => (x.done || x.due) === date);
  if (!items.length) return null;
  const def = defAt(ctx.ix, "todo", date);
  return h("section", { class: "card pad jmod", data: { mid: def.mid } },
    h("div", { class: "task-h" }, h("h3", {}, def.icon + " " + def.name), listButton(ctx, "查看全部 ›")),
    rows(ctx, items));
}

export function todoStats(ctx, def, from, to) {
  const inRange = (d) => d >= from && d <= to;
  const done = ctx.todos.filter((x) => inRange(x.done)).length;
  const pending = ctx.todos.filter((x) => !x.done && inRange(x.due));
  const late = pending.filter((x) => todoGroup(x, ctx.today, ctx.now) === "overdue").length;
  const metric = (n, label) => h("span", { class: "stat sm" }, h("b", { class: "stat-n num" }, String(n)), h("span", { class: "stat-l" }, label));
  return h("section", { class: "card pad smod", data: { mid: def.mid } },
    h("div", { class: "task-h" }, h("h3", {}, def.icon + " " + def.name), listButton(ctx, "查看全部 ›")),
    h("p", { class: "stats" }, metric(done, "期间完成"), metric(pending.length, "期间到期未完成"), metric(late, "其中逾期")));
}
