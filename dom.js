// Tiny DOM helpers. Every node is created with createElement and text goes in as text nodes,
// so data from state.json or the ledgers can never become markup.

export function h(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "on") for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
    else if (k === "data") for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = dv;
    else if (v === true) node.setAttribute(k, "");
    else node.setAttribute(k, String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid === undefined || kid === null || kid === false || kid === "") continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

/** Clone the single element inside <template id>. Used for icons and SVG parts. */
export function tpl(id) {
  return document.getElementById(id).content.firstElementChild.cloneNode(true);
}

export function fill(node, ...kids) {
  node.replaceChildren(...kids.flat(Infinity).filter((k) => k !== undefined && k !== null && k !== false && k !== "")
    .map((k) => (k instanceof Node ? k : document.createTextNode(String(k)))));
  return node;
}

/** A horizontal bar. Its width goes through the CSSOM (sizeBars): the CSP (style-src 'self') blocks style attributes. */
export function bar(value, target, label = "完成") {
  const pct = target > 0 ? Math.max(0, Math.min(100, Math.round((value / target) * 100))) : 0;
  return h("span", { class: "pbar", role: "img", "aria-label": `${label} ${pct}%` }, h("span", { class: "pbar-in", data: { pct: String(pct) } }));
}
export function sizeBars(root) {
  for (const el of root.querySelectorAll(".pbar-in")) el.style.width = `${el.dataset.pct}%`;
}

const WD = "日一二三四五六";

/** "2026-11-26" -> { y, m, d, wd } without going through a time zone. */
export function parseDay(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  return { y, m, d, wd: WD[new Date(y, m - 1, d).getDay()] };
}

export function cnDate(iso) {
  const p = parseDay(iso);
  return `${p.m}月${p.d}日 周${p.wd}`;
}
