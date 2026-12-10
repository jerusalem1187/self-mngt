// life-sci app controller: loads state.json, renders the screens, appends ledger rows.
// Two modes:
//   demo  no token configured. Uses the bundled sample state.json and a separate local queue.
//         Nothing is ever sent.
//   live  owner, repo and token are set. Reads state.json from the private repo and appends rows
//         to its ledgers through sync.js.
import { GitHub, Queue, SyncError, SRC, fetchState, flush, localOverlay, logicalDate, uuid } from "./sync.js";
import * as ui from "./uistate.js";
import { renderToday, renderRecall, renderRules, renderBoard, renderSettings, modulesOf } from "./views.js";

export const APP_VERSION = "0.2.0";

const K = { settings: "lifesci.settings.v1", token: "lifesci.token.v1", state: "lifesci.state.v1", last: "lifesci.lastsync.v1", mottos: "lifesci.mottos.v1" };
const MOTTOS_PATH = "out/mottos.json";
const SCREENS = ["today", "recall", "rules", "board", "settings"];
const OWN_SCREEN = ["recall", "rules"];        // sections with a tab of their own; the tab goes when the section is switched off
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
const keeper = ui.attach(body, window.sessionStorage);

const app = {
  settings: readJson(K.settings, { owner: "", repo: "", branch: "main", statePath: "out/state.json" }),
  state: null,
  mottos: null,
  queue: null,
  mode: "demo",
  status: { online: navigator.onLine, pending: 0, lastSync: store.getItem(K.last) || "", lastResult: "", message: "" },
  cacheVersion: "",
};

function readJson(key, fallback) {
  try {
    const v = JSON.parse(store.getItem(key) || "null");
    return v && typeof v === "object" ? { ...fallback, ...v } : fallback;
  } catch (e) {
    return fallback;
  }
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
}

/** The day rows are written for. The demo follows the sample's own date so it stays coherent. */
function today() {
  if (app.mode === "demo" && app.state) return app.state.today;
  return logicalDate(new Date(), app.state ? app.state.cutoff_hour : 4);
}

function nowText() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---------------------------------------------------------------- rendering

function context() {
  const day = today();
  return {
    state: app.state, mode: app.mode, today: day, stale: app.state.today !== day,
    overlay: localOverlay(app.queue, day), settings: { ...app.settings, hasToken: Boolean(token()) },
    status: app.status, actions, version: APP_VERSION, cacheVersion: app.cacheVersion,
    mottos: app.mode === "live" ? app.mottos : null,
  };
}

/** Screens that can be opened now: a section that is switched off in the private repo has no tab. */
function openScreens() {
  if (!app.state) return SCREENS;
  const on = new Set(modulesOf(app.state).map((m) => m.id));
  return SCREENS.filter((s) => !OWN_SCREEN.includes(s) || on.has(s));
}

function render() {
  if (!app.state) return;
  app.status.pending = app.queue.all().length;
  const open = openScreens();
  if (!open.includes(body.dataset.screen)) keeper.go("today");
  const ctx = context();
  keeper.keep(() => {
    renderToday($("today"), ctx);
    renderRecall($("recall"), ctx);
    renderRules($("rules"), ctx);
    renderBoard($("board"), ctx);
    renderSettings($("settings"), ctx);
  });
  const chip = $("mode-chip");
  chip.textContent = app.mode === "demo" ? "演示 · 不上传" : (app.status.online ? "已连接" : "离线");
  chip.className = `chip ${app.mode === "demo" ? "yellow" : "plain"}`;
  $("demo-banner").hidden = app.mode !== "demo";
  const sync = $("sync-chip");
  sync.hidden = app.status.pending === 0;
  sync.textContent = app.mode === "demo" ? `演示记录 ${app.status.pending} 条` : `等待同步 ${app.status.pending} 条`;
  for (const b of document.querySelectorAll(".tabs button")) {
    b.hidden = !open.includes(b.dataset.go);
    if (b.dataset.go === body.dataset.screen) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  }
  viewportNote();
}

/** Settings shows the live window size and layout class, so the real folded and unfolded sizes can be read off the device. */
function viewportNote() {
  const el = $("vp-note");
  if (!el) return;
  const w = window.innerWidth;
  const layout = w < 600 ? "单列，底部标签栏" : (w < 720 ? "两栏，底部标签栏" : (w < 900 ? "两栏，左侧竖条" : "宽两栏，左侧竖条"));
  el.textContent = `当前窗口 ${w} × ${window.innerHeight} CSS 像素 · 布局：${layout}`;
}

function go(screen) {
  if (!openScreens().includes(screen)) return;
  keeper.go(screen);
  render();
}

function say(message) {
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

/** Live mode with nothing readable yet: logging still works, every derived part is empty. */
function blankState(reason) {
  const day = logicalDate(new Date(), 4);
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

async function refreshMottos() {
  // 格言正文只在私有仓库。演示模式不读、不缓存，避免示例页带上真实内容。
  if (app.mode !== "live") { app.mottos = null; return; }
  try {
    const file = await client().getFile(MOTTOS_PATH);
    if (!file.exists) { app.mottos = null; return; }
    const data = JSON.parse(file.text);
    if (!data || !Array.isArray(data.items)) throw new Error("bad mottos");
    app.mottos = data;
    store.setItem(K.mottos, JSON.stringify(data));
  } catch (e) {
    const cached = readJson(K.mottos, null);
    app.mottos = cached && Array.isArray(cached.items) ? cached : null;
  }
}

async function refreshState() {
  if (app.mode === "demo") { useState(await loadDemoState()); app.mottos = null; return; }
  const state = await fetchState(client(), app.settings.statePath);
  useState(state);
  store.setItem(K.state, JSON.stringify(state));
  await refreshMottos();
}

async function syncNow(manual = false) {
  if (app.mode === "demo") {
    app.status.lastResult = "演示模式，不会上传数据。";
    if (manual) render();
    return;
  }
  if (!navigator.onLine) {
    app.status.lastResult = ERR.network;
    render();
    return;
  }
  let result = "";
  try {
    const res = await flush(client(), app.queue);
    if (!res.ran) return;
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
}

// ---------------------------------------------------------------- actions

const actions = {
  go,
  syncNow,

  /** Append one row: queue it first (so it survives anything), then try to send. */
  log(ledger, fields, ...forget) {
    const row = { date: today(), ...fields, src: SRC, id: uuid() };
    try {
      app.queue.add(ledger, row);
    } catch (e) {
      say(ERR.invalid);
      return;
    }
    for (const prefix of forget.flat()) keeper.forget(prefix);
    render();
    syncNow();
  },

  /** Only rows that have not been sent can be taken back; the ledgers are append-only. */
  undo(id) {
    app.queue.remove([id]);
    render();
  },

  saveSettings(form) {
    app.settings = { owner: form.owner, repo: form.repo, branch: form.branch, statePath: form.statePath };
    store.setItem(K.settings, JSON.stringify(app.settings));
    if (form.token) store.setItem(K.token, form.token);
    for (const k of ["set-owner", "set-repo", "set-branch", "set-state"]) keeper.forget(k);
    setMode();
    app.status.message = app.mode === "live" ? "已保存。正在读取状态…" : "已保存。还没填齐所有者、仓库名和 Token，当前仍是演示模式。";
    render();
    if (app.mode === "live") {
      refreshState().then(() => say("已保存，状态已读取。"), (e) => say(ERR[e instanceof SyncError ? e.kind : "http"] || ERR.http)).then(() => syncNow());
    }
  },

  async testConnection(form) {
    const tok = form.token || token();
    if (!form.owner || !form.repo || !tok) { say(ERR.config); return; }
    say("正在测试…");
    try {
      const res = await client({ ...form, token: tok }).testConnection();
      if (!res.ok) say({ auth: ERR.auth, forbidden: ERR.auth, notfound: ERR.notfound }[res.reason] || ERR.http);
      else if (!res.canPush) say("能读到仓库，但这个 Token 没有写权限，需要开启 Contents 读写。");
      else say(res.private ? "连接正常：私有仓库，可读可写。" : "连接正常，可读可写。注意：这个仓库是公开的，个人记录不建议放在公开仓库。");
    } catch (e) {
      say(ERR[e instanceof SyncError ? e.kind : "http"] || ERR.http);
    }
  },

  clearToken() {
    store.removeItem(K.token);
    store.removeItem(K.state);
    store.removeItem(K.mottos);
    app.mottos = null;
    setMode();
    app.status.message = "本机的 Token 和状态缓存已清除，待同步记录仍保留。记得去 GitHub 的 Token 设置里撤销它。";
    refreshState().then(render, render);
  },

  clearQueue() {
    app.queue.clear();
    say(app.mode === "demo" ? "演示记录已清空。" : "待同步记录已清空。");
  },

  exportQueue(box) {
    box.value = app.queue.exportJson();
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.select();
    say(`已导出 ${app.queue.all().length} 条到上面的文本框，可以复制保存。`);
  },

  importQueue(box) {
    try {
      const res = app.queue.importJson(box.value);
      keeper.forget("queue-box");
      say(`导入 ${res.added} 条，跳过 ${res.skipped} 条。`);
      syncNow();
    } catch (e) {
      say("格式不对，没有导入。");
    }
  },
};

// ---------------------------------------------------------------- boot

function wire() {
  for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => go(b.dataset.go));
  $("sync-chip").addEventListener("click", () => (app.mode === "demo" ? go("settings") : syncNow(true)));
  window.addEventListener("resize", viewportNote);
  window.addEventListener("online", () => { app.status.online = true; render(); syncNow(); });
  window.addEventListener("offline", () => { app.status.online = false; render(); });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") syncNow(); });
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
  setMode();
  wire();
  if (app.mode === "live") {
    const cached = readJson(K.state, null);
    if (cached) { try { useState(cached); } catch (e) { /* ignore a stale cache */ } }
    const mottos = readJson(K.mottos, null);
    if (mottos && Array.isArray(mottos.items)) app.mottos = mottos;
  }
  try {
    if (!app.state || app.mode === "demo") await refreshState();
  } catch (e) {
    if (app.mode === "live" && !app.state) {
      // No cached state and the repo cannot be read. Never show sample cards or rules in live
      // mode (a tap would write rows about things that do not exist): show a blank state instead.
      app.status.lastResult = ERR[e instanceof SyncError ? e.kind : "http"] || ERR.http;
      app.state = blankState(app.status.lastResult);
    }
  }
  if (keeper.state.screen && SCREENS.includes(keeper.state.screen)) body.dataset.screen = keeper.state.screen;
  render();
  keeper.restore();
  document.documentElement.dataset.ready = "1";
  registerWorker();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (app.mode === "live") syncNow();
}

boot();
