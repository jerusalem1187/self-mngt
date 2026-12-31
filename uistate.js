// Keeps the user's place when the window changes: folding, unfolding, split screen, rotation,
// a re-render after new data, or a reload. Nothing here knows about any device; it only records
// what is on screen and puts it back.
//
// What is kept: the current screen, which <details data-keep> are open, the scroll position of
// every [data-scroll] pane, the value of every [data-draft] field, and over a re-render the control
// that has the focus.
// What is never kept: password fields and anything marked data-secret.

export const KEY = "lifesci.ui.v1";

function visible(el) {
  return el.getClientRects().length > 0;
}

function sensitive(el) {
  return el.type === "password" || el.hasAttribute("data-secret");
}

/**
 * Read the current UI state from `root` (the element that carries data-screen).
 * `prev` supplies remembered values for panes that are hidden right now: a hidden pane reports
 * scrollTop 0, and that must not overwrite where the user actually was.
 */
export function capture(root, prev = {}) {
  const state = {
    screen: root.dataset.screen || prev.screen || "",
    open: { ...(prev.open || {}) },
    scroll: { ...(prev.scroll || {}) },
    drafts: { ...(prev.drafts || {}) },
  };
  for (const d of root.querySelectorAll("details[data-keep]")) state.open[d.dataset.keep] = d.open;
  for (const el of root.querySelectorAll("[data-scroll]")) {
    if (visible(el)) state.scroll[el.dataset.scroll] = Math.round(el.scrollTop);
  }
  for (const el of root.querySelectorAll("[data-draft]")) {
    if (sensitive(el)) continue;
    state.drafts[el.dataset.draft] = el.type === "checkbox" || el.type === "radio" ? el.checked : el.value;
  }
  return state;
}

/** Put a captured state back. Unknown keys are ignored; missing elements are skipped. */
export function restore(root, state = {}) {
  if (state.screen) root.dataset.screen = state.screen;
  for (const d of root.querySelectorAll("details[data-keep]")) {
    const want = (state.open || {})[d.dataset.keep];
    if (typeof want === "boolean" && d.open !== want) d.open = want;
  }
  for (const el of root.querySelectorAll("[data-draft]")) {
    if (sensitive(el)) continue;
    const v = (state.drafts || {})[el.dataset.draft];
    if (v === undefined) continue;
    if (el.type === "checkbox" || el.type === "radio") el.checked = Boolean(v);
    else if (el.value !== String(v)) el.value = String(v);
  }
  restoreScroll(root, state);
}

/** Scroll goes last and only on visible panes, after layout has settled. */
export function restoreScroll(root, state = {}) {
  for (const el of root.querySelectorAll("[data-scroll]")) {
    const top = (state.scroll || {})[el.dataset.scroll];
    if (typeof top === "number" && visible(el) && Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
  }
}

/**
 * Remember the control that has the focus; the function returned gives it back after a re-render. Controls that
 * say the same are told apart by their place. One that now says something else is found by its id or data-*, and
 * one that is gone leaves the focus to the first button of its [data-mid] card. Text fields are left out: what
 * was typed is not in the new one.
 */
function holdFocus() {
  const el = document.activeElement;
  const pane = el && el.matches("button, summary, select, [type=checkbox], [type=radio]") && el.closest("[data-scroll]");
  if (!pane) return () => {};
  const is = (x) => [x.tagName, x.id, x.name, x.value, JSON.stringify(x.dataset)].join("|");
  const says = (x) => `${is(x)}|${x.getAttribute("aria-label") || x.textContent}`;
  const like = (same) => [...pane.querySelectorAll(el.tagName)].filter((x) => same(x) === same(el));
  const place = like(says).indexOf(el);
  const card = el.closest("[data-mid]")?.dataset.mid;
  return () => {
    if (el.isConnected) return;
    const twins = like(says).filter((x) => !x.disabled);
    const named = like(is);
    const next = twins[place] || twins.at(-1) || (named.length === 1 && !named[0].disabled && named[0])
      || (card && pane.querySelector(`[data-mid="${CSS.escape(card)}"] button, button[data-mid="${CSS.escape(card)}"]`));
    if (next) next.focus({ preventScroll: true });
  };
}

export function save(storage, state) {
  try { storage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* storage full or blocked: the state stays in memory */ }
}

export function load(storage) {
  try {
    const v = JSON.parse(storage.getItem(KEY) || "{}");
    return v && typeof v === "object" ? v : {};
  } catch (e) {
    return {};
  }
}

/** Drop drafts and open flags whose key starts with `prefix` (after a card or rule is answered). */
export function forget(state, prefix) {
  for (const bag of [state.open || {}, state.drafts || {}]) {
    for (const k of Object.keys(bag)) if (k.startsWith(prefix)) delete bag[k];
  }
  return state;
}

/**
 * Wire it up: capture on scroll, input and toggle; restore on resize. Returns the controller
 * the app uses around its own re-renders (`keep(fn)` re-applies the state after `fn` rebuilt DOM).
 */
export function attach(root, storage, win = window) {
  let state = load(storage);
  let timer = 0;
  let gone = [];                                  // forgotten since the last re-render, while the old screen still shows it
  const snap = () => { state = capture(root, state); save(storage, state); };
  const later = () => { win.clearTimeout(timer); timer = win.setTimeout(snap, 120); };
  root.addEventListener("scroll", later, { capture: true, passive: true });
  root.addEventListener("input", later, true);
  root.addEventListener("toggle", later, true);
  let frame = 0;
  win.addEventListener("resize", () => {
    win.cancelAnimationFrame(frame);
    frame = win.requestAnimationFrame(() => { restoreScroll(root, state); });
  });
  win.addEventListener("pagehide", snap);
  return {
    get state() { return state; },
    snap,
    restore() { restore(root, state); },
    forget(prefix) { gone.push(prefix); forget(state, prefix); save(storage, state); },
    keep(fn) {
      snap();
      for (const prefix of gone) forget(state, prefix);
      gone = [];
      const refocus = holdFocus();
      fn();
      restore(root, state);
      refocus();
      save(storage, state);
    },
    go(screen) { snap(); state.screen = screen; root.dataset.screen = screen; save(storage, state); restoreScroll(root, state); },
  };
}
