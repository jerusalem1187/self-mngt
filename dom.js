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
