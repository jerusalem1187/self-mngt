// life-sci app controller. Loads the state file and the V2 records, renders the screens, appends rows.
// Two modes:
//   demo  no token configured. Uses the bundled samples (state.json, demo-v2.json) and separate local
//         keys for the queue, drafts and cache. Nothing is ever sent.
//   live  owner, repo and token are set. Reads the private repo, appends rows to its ledgers through
//         sync.js. Schedules and progress are computed here, so an old state file does not stop logging.
import { FIRST_YEAR, GitHub, Queue, SyncError, SRC, V2, fetchState, flush, localOverlay, uuid } from "./sync.js";
import * as ui from "./uistate.js";
import * as C from "./core.js";
import { Store, readRemote } from "./store2.js";
import { latestVersion, todoList } from "./todos.js";
import { renderTodos } from "./todo-ui.js";
import { moneyList, signed } from "./money.js";
import { renderMoney } from "./money-ui.js";
import { RULES_PATH, parseRules, rulesModel, rulesOfState } from "./rules.js";
import { calendarText, reminderEvents } from "./ics.js";
import { confirmBox } from "./dialog.js";
import { drawSyncPill } from "./parts.js";
import { tell, toast } from "./toast.js";
import { renderRecall, renderRules, renderBoard, renderSettings } from "./views.js";
import { renderToday, renderMore, renderCalendar, renderStats, renderModules, renderForm, renderEditor } from "./pages.js";

export const APP_VERSION = "0.6.0";

const K = { settings: "lifesci.settings.v1", token: "lifesci.token.v1", state: "lifesci.state.v1", last: "lifesci.lastsync.v1", mottos: "lifesci.mottos.v1", rules: "lifesci.rules.v1" };
const VIEW_KEY = "lifesci.view.v1";                 // sessionStorage: which form or date is open (never the token)
const MOTTOS_PATH = "out/mottos.json";
const SCREENS = ["today", "todos", "money", "more", "calendar", "stats", "modules", "settings", "recall", "rules", "board", "form", "editor"];
const TABS = ["today", "todos", "more"];
// What 返回 says. The form and the editor are no places to come back to: they close to where they were opened.
const PLACE = { today: "今日", todos: "待办", more: "更多", money: "账本", calendar: "日历", stats: "统计", modules: "模块", settings: "设置",
  recall: "卡片复习", rules: "规则", board: "总览" };
const ERR = {
  auth: "Token 无效，或没有这个仓库的读写权限。",
  network: "暂时没网，记录已先存在本机。",
  notfound: "找不到仓库、分支或状态文件，请检查设置里的名称。",
  conflict: "仓库文件正在更新，稍后会自动重试。",
  http: "GitHub 暂时出错，稍后会自动重试。",
  invalid: "这条记录的格式不对，没有保存。",
  config: "请先填好仓库所有者、仓库名和 Token。",
};

const body = document.body;
const $ = (id) => document.getElementById(id);
const store = window.localStorage;
function applyTone(tone) {
  const root = document.documentElement;
  root.dataset.tone = tone === "light" ? "light" : "dark";
  document.querySelector('meta[name="theme-color"]').content = getComputedStyle(document.body).backgroundColor;
}
applyTone(store.getItem("lifesci.tone"));
const keeper = ui.attach(body, window.sessionStorage);

const app = {
  settings: readJson(K.settings, { owner: "", repo: "", branch: "main", statePath: "out/state.json" }),
  state: null,
  mottos: null,
  rules: null,                    // out/rules.json, parsed; null while the repository has none
  queue: null,
  v2: null,
  ix: null,
  mode: "demo",
  status: { online: navigator.onLine, pending: 0, lastSync: store.getItem(K.last) || "", lastResult: "", message: "" },
  cacheVersion: "",
  ui: readView(),
  timer: 0,
};

function readJson(key, fallback) {
  try {
    const v = JSON.parse(store.getItem(key) || "null");
    return v && typeof v === "object" ? { ...fallback, ...v } : fallback;
  } catch (e) {
    return fallback;
  }
}

function readView() {
  try { const v = JSON.parse(window.sessionStorage.getItem(VIEW_KEY) || "{}"); return v && typeof v === "object" ? v : {}; } catch (e) { return {}; }
}
function saveView() {
  try { window.sessionStorage.setItem(VIEW_KEY, JSON.stringify({ ...app.ui, formMsg: "", editorMsg: "" })); } catch (e) { /* memory only */ }
}

function token() { return store.getItem(K.token) || ""; }

function client(over = {}) {
  const s = { ...app.settings, ...over };
  return new GitHub({ owner: s.owner, repo: s.repo, branch: s.branch, token: over.token || token() });
}

function setMode() {
  app.mode = app.settings.owner && app.settings.repo && token() ? "live" : "demo";
  // Demo rows live under their own keys, so they can never be sent once a token is added.
  app.queue = app.mode === "live" ? new Queue(store) : new Queue(store, { key: "lifesci.demo.queue.v1", recentKey: "lifesci.demo.recent.v1" });
  app.v2 = new Store(store, app.mode, app.queue);
  toast("");                      // its 撤销 would write a demo row into the repository, or the other way round
  asked = false;
}

function cutoff() { return app.state ? app.state.cutoff_hour ?? 4 : 4; }

/**
 * The clock. Live: the device clock. Demo: the sample's own date at the current time of day, so the
 * sample stays coherent; ?now=2026-11-27T16:00 sets another demo moment (demo only).
 */
function now() {
  if (app.mode !== "demo" || !app.state) return new Date();
  const pick = new URLSearchParams(window.location.search).get("now") || "";
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(pick)) return new Date(`${pick}:00`);
  const t = new Date();
  const min = t.getHours() * 60 + t.getMinutes();
  const day = min < cutoff() * 60 ? C.addDays(app.state.today, 1) : app.state.today;
  return C.atMinute(day, min);
}

/** The logical day rows are written for. */
function today() { return C.logicalDate(now(), cutoff()); }

function nowText() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------------------------------------------------------------- rendering

function context() {
  const day = today();
  const at = now();
  return {
    state: app.state, mode: app.mode, today: day, now: at, stale: app.state.today !== day,
    overlay: localOverlay(app.queue, day), settings: { ...app.settings, hasToken: Boolean(token()) },
    status: app.status, actions, back: backFrom, version: APP_VERSION, cacheVersion: app.cacheVersion,
    mottos: app.mode === "live" ? app.mottos : null,
    ix: app.ix, store: app.v2, todos: todoList(app.ix), money: moneyList(app.ix), tone: document.documentElement.dataset.tone,
    rules: rulesModel(app.rules || rulesOfState(app.state), app.v2.checks(), { ix: app.ix, today: day }),
    reminders: reminderEvents(app.ix, at),
    ui: { ...app.ui, demoNow: new URLSearchParams(window.location.search).has("now") },
  };
}

function holdsFocus(id) {
  const el = $(id);
  return el && el.contains(document.activeElement) && document.activeElement !== el;
}

/** Rebuild the screens. A form being typed in is not rebuilt by background updates (`force` overrides). */
function render(force = []) {
  if (!app.state) return;
  app.ix = app.v2.index(cutoff(), today());
  app.status.pending = app.queue.all().length;
  const ctx = context();
  keeper.keep(() => {
    renderToday($("today"), ctx);
    renderTodos($("todos"), ctx);
    // A background update must not close the keyboard of someone typing in the search box.
    if (force.includes("money") || document.activeElement !== $("money-text")) renderMoney($("money"), ctx);
    renderMore($("more"), ctx);
    renderCalendar($("calendar"), ctx);
    renderStats($("stats"), ctx);
    renderModules($("modules"), ctx);
    renderRecall($("recall"), ctx);
    renderRules($("rules"), ctx);
    renderBoard($("board"), ctx);
    renderSettings($("settings"), ctx);
    if (force.includes("form") || !holdsFocus("form")) renderForm($("form"), ctx);
    if (force.includes("editor") || !holdsFocus("editor")) renderEditor($("editor"), ctx);
  });
  for (const el of document.querySelectorAll(".sync-pill")) drawSyncPill(el, ctx);
  $("mode-chip").textContent = app.mode === "demo" ? "演示 · 不上传" : (app.status.online ? "已连接" : "离线");
  const sync = $("sync-chip");
  sync.hidden = app.status.pending === 0;
  sync.textContent = app.mode === "demo" ? `演示记录 ${app.status.pending} 条` : `等待同步 ${app.status.pending} 条`;
  for (const b of document.querySelectorAll(".tabs button")) {
    if (b.dataset.go === app.ui.trail[0]) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  }
  viewportNote();
  schedule();
}

/** Re-render by itself when a window opens or closes, the day turns, and once a minute for "time left". */
function schedule() {
  window.clearTimeout(app.timer);
  if (!app.ix) return;
  const t = now().getTime();
  const next = Math.min(C.nextBoundary(app.ix, now()), t + 60000 - t % 60000);
  app.timer = window.setTimeout(() => { if (document.visibilityState !== "hidden") render(); remindIfDue(); }, Math.max(1000, next - t + 500));
}

const reminded = new Set();
function remindIfDue() {
  if (!("Notification" in window) || Notification.permission !== "granted" || !app.ix) return;
  for (const t of C.todayTasks(app.ix, now())) {
    if (!t.remindDue) continue;
    const key = `${t.mid}|${t.date}`;
    if (reminded.has(key)) continue;
    reminded.add(key);
    navigator.serviceWorker?.ready.then((reg) => reg.showNotification(`${t.def.name}：到时间了`, { body: "打开应用记一下。", tag: key, icon: "icons/icon-192.png" })).catch(() => {});
  }
}

/** Settings shows the live window size and layout class, so the real folded and unfolded sizes can be read off the device. */
function viewportNote() {
  const el = $("vp-note");
  if (!el) return;
  const w = window.innerWidth;
  const layout = w < 600 ? "单列，底部标签栏" : (w < 720 ? "两栏，底部标签栏" : (w < 900 ? "两栏，左侧竖条" : "宽两栏，左侧竖条"));
  el.textContent = `当前窗口 ${w} × ${window.innerHeight} CSS 像素 · 布局：${layout}`;
}

/**
 * Show a screen. The way there is kept in app.ui.trail: 返回 leads back along it, and the tab it began at stays lit.
 * `from` starts a new one, for links in the Today pane: on a wide window another screen stands beside that pane.
 */
function go(screen, from = "") {
  if (!SCREENS.includes(screen)) return;
  if (PLACE[screen]) {
    const trail = from ? [from] : TABS.includes(screen) ? [] : app.ui.trail;
    const at = trail.indexOf(screen);
    app.ui.trail = [...(at < 0 ? trail : trail.slice(0, at)), screen];
    if (screen !== "modules") app.ui.modSort = false;
    if (screen !== "settings") app.status.message = "";
  }
  keeper.go(screen);
  saveView();
  render();
}

/** Where 返回 leads from a screen, and what it says there. For 今日: from the page of a module, or from 全部安排. */
function backFrom(screen) {
  const { trail, home, before } = app.ui;
  if (screen === "today") {
    const up = before?.trail.at(-1);
    return up ? { label: PLACE[up], go: () => { Object.assign(app.ui, before, { before: null }); go(up); } } : { label: PLACE.today, go: () => actions.showToday() };
  }
  const up = trail[trail.indexOf(screen) - 1] || "more";
  const page = up === "today" && home ? (home === "all" ? "全部安排" : C.latestDef(app.ix, home)?.name) : "";
  return { label: page || PLACE[up], go: () => go(up) };
}

/** The line under the buttons of 设置 › 私有仓库. Every other message is a toast. */
function note(message) {
  app.status.message = message;
  render();
}

// ---------------------------------------------------------------- data

async function loadDemoState() {
  // Demo only: ?state=tests/state-shield.json picks another bundled sample (same origin, relative path).
  const pick = new URLSearchParams(window.location.search).get("state") || "";
  const path = /^[\w.-]+(\/[\w.-]+)*\.json$/.test(pick) && !pick.includes("..") ? pick : "state.json";
  const res = await fetch(path, { cache: "no-store" });
  if (!res.ok) throw new Error("demo state missing");
  return res.json();
}

async function loadDemoV2() {
  const res = await fetch("demo-v2.json", { cache: "no-store" });
  if (!res.ok) throw new Error("demo records missing");
  const data = await res.json();
  app.v2.setBase(data.records || [], data.legacy || [], data.checks || []);
  const rules = await fetch("demo-rules.json", { cache: "no-store" });
  app.rules = rules.ok ? parseRules(await rules.json()) : null;
}

/** Live mode with nothing readable yet: logging still works, every derived part is empty. */
function blankState(reason) {
  const day = C.logicalDate(new Date(), 4);
  return {
    schema: 1, built_at: new Date().toISOString(), today: day, data_through: "—", sample: false, cutoff_hour: 4,
    light: "green", shield: false, blank: true,
    next: { kind: "floor_first", text: "还没读到状态", say: `${reason} 照常记就行，会先存在本机。` },
    floor: { need: 20, today_done: false, logged_today: [], saves: 0, breaches: 0, min_minutes: 20, return_minutes: 10,
      restart_minutes: 5, start: day, has_data: false, cells: [], counts: { done: 0, rest: 0, miss: 0, away: 0 },
      link: { mottos: [], reflection: "" } },
    recall: { cap: 8, cards: 0, graduated: 0, last_days: 30, passed: 0, total: 0, show_rate: false, ready: [] },
    rules: { due: [], tags: {}, board: [], last_break: null },
    estimates: { lo: 1, hi: 2, classes: [] },
    subs: { floor: "还没读到", recall: "还没读到", rules: "还没读到", est: "还没读到" },
    scaffold: { text: "状态文件还没读到", alert: "" }, problems: 0,
  };
}

function useState(state) {
  if (!state || state.schema !== 1 || !state.floor || !state.next) throw new SyncError("http", "unexpected state file");
  app.state = state;
  app.queue.pruneRecent(state.built_at);
}

/**
 * A JSON file of the private repository, with a copy on this device for offline starts: its content now, null
 * when there is no such file, or the copy when it cannot be read. `undefined` when the token was cleared or
 * another repository chosen while waiting: that answer must be neither kept nor shown.
 */
async function readPrivate(path, key, valid) {
  const target = app.v2;
  try {
    const file = await client().getFile(path);
    if (app.v2 !== target) return undefined;
    const data = file.exists ? JSON.parse(file.text) : null;
    if (data && !valid(data)) throw new Error(`unexpected ${path}`);
    if (!data) store.removeItem(key);
    else try { store.setItem(key, file.text); } catch (e) { /* storage full: memory only */ }
    return data;
  } catch (e) {
    if (app.v2 !== target) return undefined;
    const copy = readJson(key, null);
    return copy && valid(copy) ? copy : null;
  }
}

/** 格言正文只在私有仓库。演示模式不读、不缓存，避免示例页带上真实内容。 */
async function refreshMottos() {
  const data = await readPrivate(MOTTOS_PATH, K.mottos, (d) => Array.isArray(d.items));
  if (data !== undefined) app.mottos = data;
}

/** The rules are private too: demo mode uses the invented ones in demo-rules.json (loadDemoV2). */
async function refreshRules() {
  const data = await readPrivate(RULES_PATH, K.rules, parseRules);
  if (data !== undefined) app.rules = parseRules(data);
}

/** V2 records, the old exercise ledger and the rule checks, straight from the repository. A failure keeps the cache. */
async function refreshV2() {
  if (app.mode !== "live") return;
  const target = app.v2;
  const read = ++readSequence;
  try {
    const res = await readRemote(client(), FIRST_YEAR, Math.max(FIRST_YEAR, new Date().getFullYear()));
    if (app.v2 === target && read === readSequence) target.setBase(res.records, res.legacy, res.checks);
  } catch (e) {
    if (app.v2 !== target || read !== readSequence) return;
    app.status.lastResult = `${ERR[e instanceof SyncError ? e.kind : "http"] || ERR.http}（记录用的是本机缓存）`;
  }
}
let readSequence = 0;

async function refreshState() {
  if (app.mode === "demo") { useState(await loadDemoState()); await loadDemoV2(); app.mottos = null; return; }
  // None of these needs the state file, so a repository without one still gets its rules and mottos.
  const target = app.v2;
  const rest = Promise.all([refreshV2(), refreshRules(), refreshMottos()]);
  try {
    const state = await fetchState(client(), app.settings.statePath);
    if (app.v2 !== target) return;
    useState(state);
    store.setItem(K.state, JSON.stringify(state));
  } finally {
    await rest;
  }
}

let asked = false;                 // someone pressed 同步 and has not heard yet how it went

/** Send what is waiting, then read everything again. After a `manual` one, the first sync to end says how it went. */
async function syncNow(manual = false) {
  asked ||= manual;
  const answer = (text) => { if (asked) tell(text); asked = false; };
  if (app.mode === "demo") {
    app.status.lastResult = "演示模式，不会上传数据。";
    if (manual) render();
    answer(app.status.lastResult);
    return;
  }
  if (!navigator.onLine) {
    app.status.lastResult = ERR.network;
    render();
    answer(ERR.network);
    return;
  }
  let result = "";
  try {
    const queue = app.queue;
    const res = await flush(client(), queue);
    if (!res.ran) { if (manual) tell("正在同步，请稍等。"); return; }
    // A tap during a PUT queues another revision while flush is busy. Drain it
    // before refreshing the cache. Failed writes wait for the next sync.
    while (app.queue === queue && !res.failed && queue.all().length) {
      const more = await flush(client(), queue);
      if (!more.ran) return;
      res.sent += more.sent;
      res.skipped += more.skipped;
      res.failed += more.failed;
      res.error = more.error;
    }
    if (app.queue !== queue) return;
    result = res.failed ? ERR[res.error] || ERR.http : `已同步 ${res.sent} 条` + (res.skipped ? `，${res.skipped} 条原本就在记录里` : "");
    if (!res.failed) {
      try { await refreshState(); } catch (e) { result += "；状态文件没读到"; }
    }
  } catch (e) {
    result = ERR[e instanceof SyncError ? e.kind : "http"] || ERR.http;
  }
  app.status.lastSync = nowText();
  app.status.lastResult = result;
  store.setItem(K.last, app.status.lastSync);
  render();
  answer(result);
}

// ---------------------------------------------------------------- V2 records

function newRecord(type, fields) {
  const record = { v: 2, type, id: uuid(), rec: C.isoLocal(now()), src: SRC, ...fields };
  if (type === "entry") record.graceMin = 0;
  return record;
}

/**
 * Queue one V2 record, or several that belong together (they survive anything from here on), then try to send them.
 * `message` says what happened, and `undo` takes it back: it gets the first of the records.
 */
function put(records, message = "", undo = null) {
  const rows = [].concat(records);
  try {
    for (const r of rows) app.queue.add(V2, r);
  } catch (e) {
    render();
    toast(ERR.invalid);
    return false;
  }
  render();
  if (message) toast(message, undo && (() => undo(rows[0])));
  syncNow();
  return true;
}

/** 撤销 for an entry or a day off. The demo drops its own row; any other gets one more row that voids it. */
function takeBack(row, message = "已撤销。") {
  if (app.mode === "live" || !app.queue.all().some((it) => it.row.id === row.id)) { put(newRecord("void", { target: row.id, date: row.date }), message); return; }
  app.queue.remove([row.id]);
  render();
  toast(message);
}

// To-dos and ledger entries are kept as versions. What one says, without its identity and its times:
const SAYS = {
  todo: ({ title = "", note = "", due = "", time = "", done = "" }) => ({ title, note, due, time, done, deleted: false }),
  money: ({ kind, amount, category, date, note = "" }) => ({ kind, amount, category, date, note, deleted: false }),
};

/** The rows that make `changes` the next version, or the first one without `item`. The version that counts comes first. */
const VERSION = {
  todo(item, changes) {
    const { tid = uuid(), rev = 0 } = item || {};
    return [newRecord("todo", { mid: "todo", tid, rev: rev + 1, date: today(), ...SAYS.todo(item || {}), ...changes })];
  },
  money(item, changes) {
    const { tid = uuid(), rev = 0 } = item || {};
    const snapshot = (over) => newRecord("money", { mid: "money", tid, rev: rev + 1, ...SAYS.money(item || {}),
      ...(item ? { rec0: item.rec0 || item.rec } : {}), ...over });
    const next = snapshot(changes);
    // Each year has its own file. An entry moved to another year is marked as deleted in the old file and goes on
    // in the other one as the later version: each file alone is right, and so are both together, whatever a
    // second device did to the entry meanwhile.
    return item && next.date.slice(0, 4) !== item.date.slice(0, 4) ? [{ ...next, rev: rev + 2 }, snapshot({ deleted: true })] : [next];
  },
};

/** 撤销 for a to-do or a ledger entry: what it said before goes on as one more version, unless something newer is there. */
function putBack(row, before) {
  const last = latestVersion(app.ix, row.type, row.tid);
  if (last?.id === row.id) put(VERSION[row.type](last, before ? SAYS[row.type](before) : { deleted: true }), "已撤销。");
  else toast("之后又改过，没有撤销。");
}

/** Save a small text file through the browser's own download. Nothing leaves the device. */
function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  body.append(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function clean(values) {
  const out = {};
  for (const [k, v] of Object.entries(values || {})) {
    if (v === "" || v === undefined || v === null) continue;
    if (k === "questions") {
      const qs = (v || []).filter((q) => q && String(q.text || "").trim())
        .map(({ text, due, qid }) => ({ text, ...(due && { due }), ...(qid && { qid }) }));
      if (qs.length) out.questions = qs;
      continue;
    }
    if (k === "checks") {
      const cs = (v || []).filter((c) => c && c.qid && (c.verdict || c.reason));
      if (cs.length) out.checks = cs;
      continue;
    }
    out[k] = v;
  }
  return out;
}

// ---------------------------------------------------------------- actions

const actions = {
  go,
  syncNow,

  setTone(tone) {
    applyTone(tone);
    store.setItem("lifesci.tone", tone);
  },

  /** 今日: its home page, everything (`all`) or one module. With `back`, 返回 leads to the screen the link is on. */
  showToday(view = "", back = false) {
    app.ui.before = back ? { trail: app.ui.trail, home: app.ui.home } : null;
    app.ui.home = view;
    go("today");
    $("today").scrollTop = 0;
  },

  /** `item` is the version being changed, or null for a new one. False when it changed meanwhile or could not be stored. */
  saveTodo(item, changes) {
    if (item && !todoList(app.ix).some((t) => t.id === item.id)) return false;
    const rows = VERSION.todo(item, changes);
    const { title, done, deleted } = rows[0];
    const what = !item ? "已加入待办" : deleted ? "已删除" : done && !item.done ? "已完成" : item.done && !done ? "已重新打开" : "已修改";
    return put(rows, `${what}：${title}`, (row) => putBack(row, item));
  },

  /** Append one legacy ledger row (card recall, rules): queue it first, then try to send. */
  log(ledger, fields, ...forget) {
    const row = { date: today(), ...fields, src: SRC, id: uuid() };
    try {
      app.queue.add(ledger, row);
    } catch (e) {
      toast(ERR.invalid);
      return;
    }
    for (const prefix of forget.flat()) keeper.forget(prefix);
    render();
    syncNow();
  },

  /** Like saveTodo, for a ledger entry. `quiet`: the entry dialog stays open and says itself what it stored. */
  saveMoney(item, changes, quiet = false) {
    if (item && !moneyList(app.ix).some((r) => r.id === item.id)) return false;
    const rows = VERSION.money(item, changes);
    const [next] = rows;
    const what = !item ? "已记下" : next.deleted ? "已删除" : "已修改";
    return put(rows, quiet ? "" : `${what}：${next.category} ${signed(next)}`, (row) => putBack(row, item));
  },

  /** Only rows that have not been sent can be taken back; the ledgers are append-only. */
  async undo(id, what = "这条记录") {
    const late = () => app.queue.sending.has(id) || !app.queue.all().some((it) => it.row.id === id);
    const ask = () => confirmBox({ title: "撤销这条记录？", body: `${what}。还没同步，撤销后就没有了。`, ok: "撤销" });
    if (!late() && !await ask()) return;
    // The upload may have started, or finished, while the question was open.
    if (late()) await confirmBox({ title: "现在撤不了", body: `${what}。它正在上传，或者已经写进仓库。`, ok: "知道了", cancel: "" });
    else { app.queue.remove([id]); toast("已撤销。"); }
    render();
  },

  /** In live mode even a pending row may already be in flight, or its PUT response lost. */
  async undoRecord(id, what = "这条记录") {
    const target = app.ix.byId.get(id) || app.ix.legacy.find((r) => r.id === id);
    const before = target && app.ix.byId.get(target.replaces);
    // A correction that is still waiting can be taken back alone. Once it is in, deleting means every version.
    const step = Boolean(before) && app.v2.status(id) === "pending";
    const kept = app.mode === "demo" ? "这是演示记录，只在本机。" : "进度和统计会重新计算；原来那一行仍留在私有仓库里，只标成已撤销。";
    if (!await confirmBox(step ? { title: "撤销这次修改？", body: `${what}。会回到修改前的那一版。`, ok: "撤销" }
      : { title: "删除这条记录？", body: `${what}。${kept}`, ok: "删除" })) return;
    const said = step ? "已撤销。" : "已删除。";
    if (app.mode === "demo" && app.queue.all().some((it) => it.row.id === id)) { takeBack({ id }, said); return; }
    const ids = new Set([id]);
    for (let r = before; !step && r && !ids.has(r.id); r = app.ix.byId.get(r.replaces)) ids.add(r.id);
    put([...ids].map((one) => newRecord("void", { target: one, date: (target && target.date) || today() })), said);
  },

  addExercise(date, minutes, win) {
    const key = `ex-opts|${date}`;
    const draft = app.v2.draft(key);
    const opt = draft || {};
    const values = { minutes };
    if (opt.item) values.item = opt.item;
    if (opt.intensity) values.intensity = opt.intensity;
    if (opt.note && opt.note.trim()) values.note = opt.note.trim();
    const record = newRecord("entry", { mid: "exercise", date, at: C.isoLocal(now()), values });
    if (Number.isInteger(win)) record.win = win;
    const undo = (row) => { if (draft && !app.v2.draft(key)) app.v2.saveDraft(key, draft); takeBack(row); };
    if (put(record, `已记下：${C.latestDef(app.ix, "exercise").name} ${minutes} 分钟`, undo)) app.v2.dropDraft(key);
    render();
  },

  addEntry(mid, date, values, { win, text }) {
    const rec = newRecord("entry", { mid, date, at: C.isoLocal(now()), values });
    if (Number.isInteger(win)) rec.win = win;
    put(rec, `已记下：${text}`, takeBack);
  },

  addException(mid, date, kind, extra = {}) {
    const rec = newRecord("exception", { mid, date, kind });
    if (extra.value) rec.value = extra.value;
    if (extra.to) rec.to = extra.to;
    const said = `已记下：${C.EXC[kind] || kind}`;
    // Tapped again it is still one day off, whether or not the first row was sent: 撤销 has to take all of it back.
    const last = app.ix.exceptions.filter((e) => e.mid === mid && e.date === date && (e.kind === "target") === (kind === "target")).at(-1);
    if (last && ["kind", "value", "to"].every((k) => (last[k] || "") === (rec[k] || ""))) { toast(said, () => takeBack(last)); return; }
    put(rec, said, takeBack);
  },

  saveSummary(date, text) {
    app.v2.dropDraft(`summary|${date}`);
    put(newRecord("summary", { date, text: String(text || "") }), "总结已保存。");
  },

  saveDraft(key, value, rerender = true) {
    app.v2.saveDraft(key, value);
    if (rerender) render();
  },

  dropDraft(key) { app.v2.dropDraft(key); },

  rerender(screen) { render([screen]); },

  setUi(patch) { actions.keepUi(patch); render(["money"]); },

  /** Remember a choice without drawing the screens again (the caller already did its part). */
  keepUi(patch) { Object.assign(app.ui, patch); saveView(); },

  pickDate(date) { app.ui.calDate = date; app.ui.calMonth = date; saveView(); render(); },

  openForm(mid, date, { editId = null, win } = {}) {
    app.ui.form = { mid, date, editId, win };
    app.ui.formMsg = "";
    keeper.go("form");
    saveView();
    render(["form"]);
    $("form").scrollTop = 0;
  },

  closeForm(message = "") {
    app.ui.form = null;
    go(app.ui.trail.at(-1));
    if (message) toast(message);
  },

  submitForm(def, f, work) {
    const key = `form|${f.mid}|${f.date}|${f.editId || ""}`;
    const missing = C.missingFields(def, work.values, work.level);
    if (missing.length) {
      app.ui.formMsg = `还没填：${missing.join("、")}。草稿已存在本机。`;
      app.v2.saveDraft(key, work);
      render(["form"]);
      return;
    }
    const old = f.editId ? app.ix.byId.get(f.editId) : null;
    // A correction stays on the clock the entry was made on, wherever the phone is now.
    const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(work.at || "") ? C.stampAt(work.at.slice(0, 16), old && old.at) : C.isoLocal(now());
    if (C.instant(at) > now().getTime() + 60000) {
      app.ui.formMsg = "活动时间不能晚于现在。";
      render(["form"]);
      return;
    }
    const rec = newRecord("entry", { mid: f.mid, date: f.date, at, values: clean(work.values) });
    if (def.template === "market") rec.level = work.level || def.level || "std";
    if (Number.isInteger(work.win)) rec.win = work.win;
    if (old) {
      rec.replaces = old.id;
      rec.rec0 = old.rec0 || old.rec;
      rec.graceMin = old.graceMin ?? C.GRACE_MIN;
    }
    // What was typed goes back into the draft: 撤销 must not cost anyone a page of text, neither this one nor a newer one.
    const undo = (row) => {
      if (app.v2.draft(key)) { toast("这里又有了新草稿，没有撤销。"); return; }
      app.v2.saveDraft(key, work);
      takeBack(row, "已撤销，内容放回草稿。");
    };
    if (!put(rec, old ? "已修改，原始填写时间保留。" : "已提交。", undo)) return;
    app.v2.dropDraft(key);
    actions.closeForm();
  },

  openEditor(mid) {
    app.ui.editor = { mid };
    app.ui.editorMsg = "";
    keeper.go("editor");
    saveView();
    render(["editor"]);
    $("editor").scrollTop = 0;
  },

  closeEditor(message = "") {
    app.ui.editor = null;
    go("modules");
    if (message) toast(message);
  },

  saveModule(mid, work, draftKey) {
    const d = JSON.parse(JSON.stringify(work.def));
    const problems = [];
    if (!String(d.name || "").trim()) problems.push("名称");
    if ((d.template || "custom") === "custom") {
      d.fields = (d.fields || []).filter((f) => String(f.label || "").trim());
      if (!d.fields.length && (d.goal || {}).kind !== "once" && (d.goal || {}).kind !== "subtasks") problems.push("至少一个字段");
      const g = d.goal || {};
      if (g.kind === "total" && g.field && !d.fields.some((f) => f.key === g.field)) problems.push("累计的字段");
      if (g.kind === "subtasks" && !(g.items || []).length) problems.push("子任务");
    }
    if (d.template === "money" && !(d.categories?.out?.length && d.categories?.in?.length)) problems.push("支出和收入各至少一个分类");
    if (C.TRACKED.has(d.template || "custom")) {
      const s = d.schedule || {};
      if (s.start && s.end && s.start > s.end) problems.push("结束日期不能早于开始日期");
      if (["weekdays", "monthdays"].includes(s.kind) && !s.days?.length) problems.push("选择打卡日期");
      if (s.kind === "weekly_n" && s.n > 7) problems.push("每周最多 7 天");
      if ((d.windows || []).some((w) => C.parseHM(w.s) === null || C.parseHM(w.e) === null || w.s === w.e)) {
        problems.push("填写有效且不同的时段起止时间");
      }
    }
    for (const k of ["mid", "from", "rev"]) delete d[k];
    const from = C.isIsoDate(work.from) && work.from >= today() ? work.from : today();
    if (problems.length) { app.ui.editorMsg = `还需要：${problems.join("、")}。`; render(["editor"]); return; }
    if (!put(newRecord("module", { mid, date: from, from, def: d }))) return;
    app.v2.dropDraft(draftKey);
    actions.closeEditor(from > today() ? `已保存，${from} 起生效。` : "已保存，今天起生效。");
  },

  moveModule(mid, delta) {
    const { ids, hidden } = C.homeOrder(app.ix);
    const i = ids.indexOf(mid);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    put(newRecord("layout", { date: today(), order: ids, hidden: [...hidden] }));
  },

  toggleHidden(mid) {
    const { ids, hidden } = C.homeOrder(app.ix);
    if (hidden.has(mid)) hidden.delete(mid); else hidden.add(mid);
    put(newRecord("layout", { date: today(), order: ids, hidden: [...hidden] }));
  },

  exportReminders() {
    const events = reminderEvents(app.ix, now());
    if (!events.length) { toast("还没有哪个模块设了提醒时间。"); return; }
    download("reminders.ics", "text/calendar;charset=utf-8", calendarText(events, { now: new Date(), url: new URL("./", window.location.href).href }));
    toast(`已生成 reminders.ics，里面有 ${events.length} 条重复提醒。点开它，导入手机日历。`);
  },

  async askNotify() {
    if (!("Notification" in window)) { toast("这个浏览器不支持通知。"); return; }
    const res = await Notification.requestPermission();
    toast(res === "granted" ? "已允许：应用开着（或在后台）时，到提醒时间会弹通知。" : "没有允许通知，提醒只显示在「今日」页。");
  },

  saveSettings(form) {
    app.settings = { owner: form.owner, repo: form.repo, branch: form.branch, statePath: form.statePath };
    store.setItem(K.settings, JSON.stringify(app.settings));
    if (form.token) store.setItem(K.token, form.token);
    for (const k of ["set-owner", "set-repo", "set-branch", "set-state"]) keeper.forget(k);
    setMode();
    note(app.mode === "live" ? "已保存。正在读取状态…" : "已保存。还没填齐所有者、仓库名和 Token，当前仍是演示模式。");
    if (app.mode === "live") {
      refreshState().then(() => note("已保存，状态已读取。"), (e) => note(ERR[e instanceof SyncError ? e.kind : "http"] || ERR.http)).then(() => syncNow());
    } else {
      refreshState().then(render, render);
    }
  },

  async testConnection(form) {
    const tok = form.token || token();
    if (!form.owner || !form.repo || !tok) { note(ERR.config); return; }
    note("正在测试…");
    try {
      const res = await client({ ...form, token: tok }).testConnection();
      if (!res.ok) note({ auth: ERR.auth, forbidden: ERR.auth, notfound: ERR.notfound }[res.reason] || ERR.http);
      else if (!res.canPush) note("能读到仓库，但这个 Token 没有写权限，需要开启 Contents 读写。");
      else note(res.private ? "连接正常：私有仓库，可读可写。" : "连接正常，可读可写。注意：这个仓库是公开的，个人记录不建议放在公开仓库。");
    } catch (e) {
      note(ERR[e instanceof SyncError ? e.kind : "http"] || ERR.http);
    }
  },

  clearToken() {
    store.removeItem(K.token);
    store.removeItem(K.state);
    store.removeItem(K.mottos);
    store.removeItem(K.rules);
    app.v2.clearCache();
    app.mottos = null;
    app.rules = null;
    setMode();
    app.status.message = "本机的 Token 和状态缓存已清除，待同步记录仍保留。记得去 GitHub 的 Token 设置里撤销它。";
    refreshState().then(render, render);
  },

  async clearQueue() {
    const n = app.queue.all().filter((it) => !app.queue.sending.has(it.row.id)).length;
    const demo = app.mode === "demo";
    if (n && !await confirmBox(demo ? { title: `清空 ${n} 条演示记录？`, body: "只清掉你在演示里点出来的记录，示例数据会恢复原样。", ok: "清空" }
      : { title: `清空 ${n} 条待同步记录？`, body: "它们还没写进私有仓库，清空后找不回来。想留着，先用下面的「导出」备份。", ok: "清空" })) return;
    app.queue.clear();
    const busy = app.queue.all().length;
    render();
    toast(demo ? "演示记录已清空。" : busy ? `待同步记录已清空，正在上传的 ${busy} 条没有动。` : "待同步记录已清空。");
  },

  exportQueue(box) {
    box.value = app.queue.exportJson();
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.select();
    toast(`已导出 ${app.queue.all().length} 条到上面的文本框，可以复制保存。`);
  },

  importQueue(box) {
    try {
      const res = app.queue.importJson(box.value);
      keeper.forget("queue-box");
      render();
      toast(`导入 ${res.added} 条，跳过 ${res.skipped} 条。`);
      syncNow();
    } catch (e) {
      toast("格式不对，没有导入。");
    }
  },
};

// ---------------------------------------------------------------- boot

function wire() {
  for (const b of document.querySelectorAll(".tabs button")) {
    b.addEventListener("click", () => b.dataset.go === "today" ? actions.showToday() : go(b.dataset.go));
  }
  $("sync-chip").addEventListener("click", () => (app.mode === "demo" ? go("settings") : syncNow(true)));
  window.addEventListener("resize", viewportNote);
  window.addEventListener("online", () => { app.status.online = true; render(); syncNow(); });
  window.addEventListener("offline", () => { app.status.online = false; render(); });
  // Back in the foreground: recompute the day (windows may have opened or closed meanwhile), then sync.
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") { render(); syncNow(); } });
  window.addEventListener("pageshow", () => render());
}

async function registerWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.register("sw.js");
    await navigator.serviceWorker.ready;
    const names = await caches.keys();
    app.cacheVersion = names.find((n) => n.startsWith("lifesci-")) || "";
    document.documentElement.dataset.sw = "ready";
    render();
  } catch (e) {
    document.documentElement.dataset.sw = "failed";
  }
}

async function boot() {
  if (SCREENS.includes(keeper.state.screen)) body.dataset.screen = keeper.state.screen;
  // Known before the first event: it may draw the screens while the rest is still being read.
  const { screen } = body.dataset;
  app.ui.trail ||= !PLACE[screen] ? ["today"] : TABS.includes(screen) ? [screen] : ["more", screen];      // a session of an older version has none
  setMode();
  wire();
  if (app.mode === "live") {
    const cached = readJson(K.state, null);
    if (cached) { try { useState(cached); } catch (e) { /* ignore a stale cache */ } }
    const mottos = readJson(K.mottos, null);
    if (mottos && Array.isArray(mottos.items)) app.mottos = mottos;
    app.rules = parseRules(readJson(K.rules, null));
  }
  try {
    if (!app.state || app.mode === "demo") await refreshState();
    else if (navigator.onLine) refreshV2().then(() => render());
  } catch (e) {
    if (app.mode === "live" && !app.state) {
      // No cached state and the repo cannot be read. Never show sample cards or rules in live
      // mode (a tap would write rows about things that do not exist): show a blank state instead.
      app.status.lastResult = ERR[e instanceof SyncError ? e.kind : "http"] || ERR.http;
      app.state = blankState(app.status.lastResult);
    }
    if (app.mode === "demo") console.error("示范数据没读到：", e);
  }
  render();
  keeper.restore();
  document.documentElement.dataset.ready = "1";
  registerWorker();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (app.mode === "live") syncNow();
}

boot();
