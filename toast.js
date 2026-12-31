// One short message above the tab bar, with 撤销 when the last step can be taken back. The region is part of
// index.html, so a screen reader hears what changes in it. The message waits while a finger, the pointer or the
// focus is on it.
import { h, fill } from "./dom.js";

const STAY = 6000;
let timer = 0;
let later = "";          // what `tell` has to say once the 撤销 on show is gone

/** Show `message`; an empty one takes everything away. `undo` runs at most once. */
export function toast(message, undo = null) {
  const region = document.getElementById("toast");
  const stop = () => window.clearTimeout(timer);
  const next = () => { const text = later; later = ""; toast(text); };
  const wait = () => { stop(); timer = window.setTimeout(next, STAY); };
  stop();
  if (!message) { later = ""; fill(region); return; }
  fill(region, h("div", { class: "toast", on: { pointerenter: stop, pointerleave: wait, focusin: stop, focusout: wait } },
    h("span", {}, message),
    undo ? h("button", { type: "button", data: { act: "toast-undo" }, on: { click: () => { stop(); fill(region); undo(); } } }, "撤销") : null));
  wait();
}

/** A message that can wait, such as how a sync went: while a 撤销 is on offer, it keeps its place. */
export function tell(message) {
  if (document.querySelector("#toast button")) later = message; else toast(message);
}
