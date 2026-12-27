// One question before anything is removed. A <dialog> instead of window.confirm: it follows the
// app's palette, and the page behind it keeps running (a sync may finish meanwhile).
import { h, fill } from "./dom.js";

/**
 * Resolves to true only when the confirming button was pressed; Esc and the back gesture mean no.
 * With `cancel` empty it asks nothing: it says why something cannot be done, on whatever screen that happened.
 */
export function confirmBox({ title, body = "", ok = "删除", cancel = "取消" }) {
  const dialog = document.getElementById("confirm-dialog");
  return new Promise((resolve) => {
    let yes = false;
    const button = (act, label, cls, answer) => h("button", { type: "button", class: `btn ${cls}`, data: { act },
      on: { click: () => { yes = answer; dialog.close(); } } }, label);
    fill(dialog, h("div", { class: "pad" },
      h("h2", { id: "confirm-heading" }, title),
      body ? h("p", { class: "muted", id: "confirm-body" }, body) : null,
      cancel ? h("div", { class: "duo" }, button("confirm-no", cancel, "", false), button("confirm-yes", ok, "danger", true))
        : button("confirm-yes", ok, "wide", true)));
    dialog.onclose = () => { fill(dialog); resolve(yes); };
    dialog.showModal();
    dialog.querySelector("button").focus();                  // the harmless answer
  });
}
