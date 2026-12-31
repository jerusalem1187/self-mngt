// Pieces every screen shares: the page header with the sync pill, the header of a sheet, module icons, state dots,
// the progress ring and the small columns. SVG is cloned from the templates in index.html. Sizes that depend on
// data go through the CSSOM: the CSP (style-src 'self') blocks style attributes.
import { h, fill, tpl } from "./dom.js";
import { BUILTIN } from "./core.js";

/** Whether this device sends anything, and what still waits. Drawn on its own, because a form in use is not rebuilt. */
export function drawSyncPill(el, { mode, status }) {
  const demo = mode === "demo";
  const waits = !demo && status.pending > 0;
  el.classList.toggle("pri", waits);
  el.title = demo ? "打开设置" : "立即同步";
  return fill(el, tpl(demo || status.online ? "i-cloud" : "i-cloud-off"),
    demo ? "演示 · 不上传" : waits ? `等待同步 ${status.pending} 条` : status.online ? "已连接" : "离线");
}
/** A tap syncs; in the demo it opens 设置. */
const syncPill = (ctx) => drawSyncPill(h("button", { type: "button", class: "pill sync-pill", data: { act: "sync" },
  on: { click: () => (ctx.mode === "demo" ? ctx.actions.go("settings") : ctx.actions.syncNow(true)) } }), ctx);

/**
 * The top of a screen: what it is, where it leads back to (or a line of facts on the three main screens), the
 * state of the sync and at most one round button. `lead` is one sentence about the screen.
 */
export function pageHead(ctx, { title, note = null, back = null, action = null, lead = "" }) {
  return [h("header", { class: "head" },
    h("div", { class: "head-t" },
      back ? h("button", { type: "button", class: "back", data: { act: "back" }, on: { click: back.go } }, tpl("i-back"), back.label)
        : note ? h("p", { class: "head-n" }, note) : null,
      h("h1", {}, title)),
    syncPill(ctx), action),
  lead ? h("p", { class: "lead muted" }, lead) : null];
}

export function roundButton(act, label, click) {
  return h("button", { type: "button", class: "iconbtn", "aria-label": label, data: { act }, on: { click } }, tpl("i-plus"));
}

export function sheetHead(id, title, act, label, close) {
  return h("div", { class: "sheet-h" }, h("h2", { id }, title), h("button", { type: "button", class: "back", data: { act }, on: { click: close } }, label));
}

export const pill = (text, tone = "") => h("span", { class: `pill${tone ? ` ${tone}` : ""}` }, text);

/**
 * State dots. Every state has a shape of its own, so none depends on colour: done is filled, part half filled,
 * late a square, backfill a dashed ring, miss a thick ring, open a ring with a halo, free a dotted ring, some a
 * small dot, and next (still to come) a thin ring.
 */
export const dot = (kind) => h("i", { class: `st st-${kind}`, "aria-hidden": "true" });

const LINE_ICON = { todo: "i-todo", exercise: "i-exercise", market: "i-market", recall: "i-cards", rules: "i-checks", money: "i-wallet", motto: "i-motto" };
/** The icon of a module: a line drawing for a built-in one, the sign the user picked for any other. */
export function modSign(def) {
  const own = BUILTIN.find((b) => b.mid === def.mid);
  return own && own.icon === def.icon ? tpl(LINE_ICON[own.template]) : def.icon || [...String(def.name || "")][0];
}
export const box = (sign) => h("span", { class: "box", "aria-hidden": "true" }, sign);
/** The head of a module's card: icon, name, and whatever says how it stands. */
export function modHead(def, ...more) {
  return h("div", { class: "task-h" }, box(modSign(def)), h("h3", {}, def.name), more);
}

/** A segmented control. `options` is [[value, text, data-act]]. */
export function seg(label, options, current, pick) {
  return h("div", { class: "seg", role: "group", "aria-label": label }, options.map(([value, text, act]) => h("button", { type: "button",
    "aria-pressed": String(value === current), data: act ? { act } : {}, on: { click: () => pick(value) } }, text)));
}

/** How far a goal is. Short of it, however little, a gap stays open. */
export function ring(value, target, label, ...centre) {
  const svg = tpl("t-ring");
  const share = target > 0 ? value / target : 0;
  const arc = svg.querySelector(".ring-v");
  // Round line ends cover about 3% of the circle; at zero they would leave a dot.
  if (share > 0) arc.setAttribute("stroke-dasharray", `${share >= 1 ? 100 : Math.max(1, Math.min(94, share * 100)).toFixed(1)} 100`);
  else arc.remove();
  svg.setAttribute("aria-label", label);
  return h("div", { class: "ringbox" }, svg, h("div", { class: "ring-c", "aria-hidden": "true" }, centre));
}

/** A headline figure. Its size follows its length (--n), so a large amount still fits half a phone. */
export function kpi(figure, small = "", cls = "") {
  const el = h("span", { class: `kpi${cls ? ` ${cls}` : ""}` }, figure, small ? h("small", {}, small) : null);
  el.style.setProperty("--n", String(String(figure).length));
  return el;
}

/** The height of a column against the largest one. What is not zero stays visible. */
export function sizeColumn(el, value, top) {
  el.style.height = `${value > 0 ? Math.max(6, Math.round((value / top) * 100)) : 0}%`;
  return el;
}
/** Columns without an axis, the last one marked. `label` carries the figures. */
export function columns(values, label) {
  const top = Math.max(1, ...values);
  return h("span", { class: "cols", role: "img", "aria-label": label },
    values.map((v, i) => sizeColumn(h("i", { class: i === values.length - 1 ? "on" : "" }), v, top)));
}
