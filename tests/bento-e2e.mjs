// The three tabs, the bento on 今日, 快速记录, 撤销 and the layout at the widths the app is used at, in headless Chrome.
// The live part answers api.github.com from memory. Run: TZ=Asia/Shanghai node --test tests/bento-e2e.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { start } from "./cdp.mjs";

const DAY = "2026-11-26";
const NOW = `${DAY}T19:59`;
const YES = '#confirm-dialog [data-act="confirm-yes"]';

// Rows as this device would have written them.
let count = 0;
const row = (type, date, time, rest) => ({ v: 2, type, id: `seed-${type}-${count += 1}`, date, rec: `${date}T${time}:00+08:00`, src: "app", ...rest });
const mod = (mid, name, def, from = "2026-11-09") => row("module", from, "07:00", { mid, from, def: { template: "custom", name, icon: "⭐", status: "active", schedule: { kind: "daily" }, windows: [], windowMode: "any",
  remind: [], strict: "flex", goal: { kind: "once" }, backfill: 3, recover: false, ...def } });
const entry = (mid, date, time, values, win) => row("entry", date, time, { mid, at: `${date}T${time}:00+08:00`, graceMin: 0, values, ...(win === undefined ? {} : { win }) });
const layout = (...order) => row("layout", DAY, "06:00", { order, hidden: [] });
const MINUTES = { key: "m", label: "时长", type: "duration", required: true };
const TICK = { key: "ok", label: "吃了", type: "check", required: true };

/** A browser of its own for one test, on ports of its own, with the steps these tests share. */
async function open(t, n) {
  const b = await start({ port: 8801 + n, debug: 9361 + n });
  t.after(() => b.close());
  const p = {
    size: (width, height = 780) => b.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: true }),
    /** Open the demo at `now`. The screens are drawn once more when the service worker is there: a press before that could miss its button. */
    at: async (now) => { await b.open(`index.html?now=${now}`); await b.wait("document.documentElement.dataset.sw"); },
    tab: (name) => b.click(".tabs button", name),
    more: async (name) => { await p.tab("更多"); await b.click("#more button", name); },
    lit: () => b.text('.tabs [aria-current="page"]'),
    /** The tiles as they stand on the page, from left to right and top to bottom. */
    tiles: () => b.eval(`[...document.querySelectorAll("#today .bento > *")].map((e) => e.dataset.mid || e.dataset.act || "comeback")`),
    tile: (mid) => b.text(`#today .tile[data-mid="${mid}"]`),
    box: (sel) => b.eval(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); })()`),
    quick: async (act) => { await p.tab("今日"); await b.click('#today [data-act="quick"]'); await b.click(`#quick-dialog [data-act="${act}"]`); },
    toast: () => b.text("#toast span"),
    undo: () => b.click('#toast [data-act="toast-undo"]'),
    /** The rows this device holds and has not sent. */
    waiting: (key = "lifesci.demo.queue.v1") => b.eval(`JSON.parse(localStorage.getItem("${key}") || "[]").map((it) => it.row)`),
    /** Put rows into the queue of the demo and draw the page anew at `now`. */
    seed: async (now, ...rows) => {
      await b.eval(`import("./sync.js").then(({ Queue, V2 }) => { const q = new Queue(localStorage, { key: "lifesci.demo.queue.v1", recentKey: "lifesci.demo.recent.v1" }); for (const r of ${JSON.stringify(rows)}) q.add(V2, r); })`);
      await p.at(now);
    },
    /** Fill in the shortest review and send it. */
    review: async () => {
      await b.choose("#form", "记录深度", "极简");
      await b.eval(`document.querySelectorAll("#form fieldset.tags").forEach((f) => { if (!f.querySelector("input:checked")) f.querySelector("input")?.click(); })`);
      await b.eval(`document.querySelectorAll("#form textarea, #form input.field:not([type]), #form input[type=number]").forEach((e) => { e.value = e.type === "number" ? "3" : "（示例）只写一句"; e.dispatchEvent(new Event("input", { bubbles: true })); })`);
      await b.click('#form [data-act="submit"]');
    },
    focused: () => b.eval(`(() => { const e = document.activeElement; return e.dataset.act || e.dataset.go || e.id || e.tagName; })()`),
    errors: () => b.errors.filter((e) => !/net::ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(e)),
  };
  await p.size(360);
  return { b, p };
}

// How each screen and each sheet is reached: one click after the other.
const tab = (go) => `.tabs [data-go="${go}"]`;
const more = (go) => [tab("more"), `#more [data-go="${go}"]`];
const routes = { today: [tab("today")], toast: [tab("today"), '#today [data-act="quick-exercise"]'], all: [tab("today"), '#today [data-act="show-all"]'], exercise: [tab("today"), '#today [data-act="open-exercise"]'],
  todos: [tab("todos")], more: [tab("more")], ...Object.fromEntries(["money", "rules", "calendar", "stats", "modules", "settings"].map((s) => [s, more(s)])),
  month: [...more("stats"), "#stats .seg button:last-child"], board: [...more("stats"), "#stats .col > .btn.wide"], sort: [...more("modules"), '#modules [data-act="sort-modules"]'],
  editor: [...more("modules"), '#modules [data-act="edit-demo-reading"]'], form: [tab("today"), '#today [data-act="form-market"]'],
  quick: [tab("today"), '#today [data-act="quick"]'], "new-todo": [tab("todos"), '#todos [data-act="new-todo"]'], "new-money": [...more("money"), '#money [data-act="new-money"]'] };
// Runs in the page: what sticks out of its pane, text that runs out of its button or card, what is too small for
// a finger, and text too faint for its background. The CI runner has no Chinese font and draws a narrow box for each
// character, so the size of a button must not depend on its text.
const problems = (steps) => {
  for (const d of document.querySelectorAll("dialog[open]")) d.close();
  for (const sel of steps) document.querySelector(sel).click();
  const seen = (e) => e.getClientRects().length > 0;
  const label = (e) => `${e.className} ${(e.getAttribute("aria-label") || e.textContent || e.id).trim().slice(0, 20)}`;
  const rgb = (e, prop) => (getComputedStyle(e)[prop].match(/[\d.]+/g) || []).map(Number);
  const light = (c) => c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const cut = (e, end) => e !== end && (getComputedStyle(e).overflowX !== "visible" || cut(e.parentElement, end));
  const behind = (e) => { const c = rgb(e, "backgroundColor"); return c.length === 3 || c[3] === 1 || !e.parentElement ? c : behind(e.parentElement); };
  const out = new Set();
  for (const e of [...document.body.querySelectorAll("*")].filter(seen)) {
    const r = e.getBoundingClientRect();
    const pane = e.closest(".screen, dialog");
    if (e === pane && e.scrollWidth > e.clientWidth + 1) out.add(`scrolls sideways: ${e.id}`);
    if (r.right > (pane ? pane.getBoundingClientRect().right : window.innerWidth) + 1 && !e.closest(".tw")) out.add(`sticks out: ${label(e)}`);
    if (e.matches("button, select, summary, input:not([type=checkbox], [type=radio])") && !e.matches(".pill, .sw, .tile-open, .day") && Math.min(r.width, r.height) < 40) out.add(`small: ${label(e)} ${Math.round(r.width)}x${Math.round(r.height)}`);
    if (![...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim())) continue;
    const holder = e.closest("button, .card, .screen, dialog, #toast") || document.body;
    const text = document.createRange();
    text.selectNodeContents(e);
    if (text.getBoundingClientRect().right > holder.getBoundingClientRect().right + 1 && !cut(e, holder)) out.add(`runs out: ${label(e)}`);
    if (!e.closest(":disabled")) {
      const [a, c] = [light(rgb(e, "color")), light(behind(e))].sort((x, y) => y - x);
      if ((a + 0.05) / (c + 0.05) < 4.5) out.add(`faint: ${label(e)} ${((a + 0.05) / (c + 0.05)).toFixed(2)}`);
    }
  }
  return [...out];
};

describe("三分页与方块首页", { concurrency: true }, () => {
it("今日：方块照设定的顺序排，记完不换位置，点哪里都打得开", async (t) => {
  const { b, p } = await open(t, 0);
  await p.at(NOW);
  const order = ["comeback", "market", "exercise", "todo", "home-rules", "home-money", "demo-reading", "demo-bed", "demo-piano", "show-all"];
  assert.deepEqual(await p.tiles(), order);
  assert.match(await p.tile("market"), /^市场复盘\s+3\s*待验证\s+15:30–23:00\s*还剩 3 小时 1 分\s+写复盘$/);
  assert.match(await p.tile("exercise"), /^锻炼\s+0\/10\s+分钟\s+\+10 分钟$/);
  assert.match(await p.tile("todo"), /^待办 · 3 项未完\s+整理本周复盘笔记/);
  assert.match(await b.text('#today [data-act="home-money"]'), /本月支出\s+3,708\s*\.50/);
  assert.match(await b.eval(`document.querySelector('#today [data-act="home-money"] [role="img"]').getAttribute("aria-label")`), /^近 3 个月支出：9月 [\d,.]+，10月 [\d,.]+，11月 3,708\.50$/);
  assert.match(await p.tile("demo-reading"), /本周已够/);
  assert.match(await p.tile("demo-bed"), /22:00 开始/);

  // Two columns; what needs the room takes both.
  const [grid, market, exercise, todo] = await Promise.all(["#today .bento", '#today [data-mid="market"]', '#today [data-mid="exercise"]', '#today [data-mid="todo"]'].map(p.box));
  assert.deepEqual([market[1], market[2], market[3]], [exercise[1], exercise[2], exercise[3]], "the first two tiles are a pair");
  assert.ok(market[0] < exercise[0] && todo[2] === grid[2]);

  // The button records at once; anywhere else on the tile opens it.
  await b.tap('#today .tile [data-act="quick-exercise"]');
  assert.equal(await p.toast(), "已记下：锻炼 10 分钟");
  assert.deepEqual(await p.tiles(), order, "a tile that is done keeps its place");
  assert.match(await p.tile("exercise"), /10\/10\s+分钟\s+已达标$/);
  assert.deepEqual((await b.text("#today .comeback")).split("\n").filter(Boolean).slice(1), ["练琴（示例）", "15 分钟"]);
  await p.undo();
  assert.equal(await p.toast(), "已撤销。");
  assert.match(await p.tile("exercise"), /0\/10/);
  assert.deepEqual(await p.waiting(), []);
  // From the keyboard: the button is gone once the goal is met, so the focus goes to the title of its tile.
  await b.eval(`document.querySelector('#today .tile [data-act="quick-exercise"]').focus()`);
  for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" && { text: "\r" }) });
  assert.equal(await p.focused(), "open-exercise");
  await b.tap('#today .tile[data-mid="exercise"] .tile-end .pill');
  assert.equal(await b.text("#today h1"), "锻炼");
  await p.tab("今日");
  await b.tap('#today .tile[data-mid="exercise"] .ringbox');
  assert.equal(await b.text("#today h1"), "锻炼");
  await b.click('#today [data-act="back"]', "今日");
  await b.tap('#today .tile[data-mid="market"] .kpi');
  assert.equal(await b.text("#today h1"), "市场复盘");

  // After the windows: nothing to press, and what is left to say takes the place of the button.
  await p.at(`${DAY}T23:40`);
  await p.tab("今日");
  assert.deepEqual(await p.tiles(), order);
  assert.match(await p.tile("market"), /已过时段$/);
  assert.match(await p.tile("demo-bed"), /已过时段$/);

  // 模块: the switch takes a tile off the page, the arrows move it. The first two are the large ones.
  await p.more("模块");
  const shown = () => b.eval(`document.querySelector('#modules [data-act="hide-market"]').getAttribute("aria-checked")`);
  assert.equal(await shown(), "true");
  await b.click('#modules [data-act="hide-market"]');
  assert.equal(await shown(), "false");
  await b.click('#modules [data-act="sort-modules"]');
  for (let i = 0; i < 4; i += 1) await b.click('#modules [data-mid="demo-piano"] [aria-label$="上移"]');
  await p.tab("今日");
  assert.deepEqual(await p.tiles(), ["comeback", "demo-piano", "exercise", "todo", "home-rules", "home-money", "demo-reading", "demo-bed", "show-all"]);
  const all = await p.box('#today [data-act="show-all"]');
  assert.deepEqual([all[2], (await p.box('#today [data-mid="demo-bed"]'))[2]].map((w) => w === grid[2]), [true, false], "alone in the last row, the last tile fills it");
  assert.equal(await b.eval(`document.querySelector("#modules [data-act='sort-modules']").getAttribute("aria-pressed")`), "false", "sorting ends with leaving the page");
  assert.deepEqual(p.errors(), []);
});

it("快速记录：四种记录和分钟数，分时段的模块记在当下那一段", async (t) => {
  const { b, p } = await open(t, 1);
  await p.at(NOW);
  // A pill twice a day, each time on its own, and a form that is one box to tick.
  await p.seed(`${DAY}T08:30`, mod("pill", "吃药", { icon: "💊", fields: [TICK], windows: [{ s: "08:00", e: "09:00" }, { s: "20:00", e: "21:00" }], windowMode: "each" }, DAY), layout("pill"));
  assert.match(await p.tile("pill"), /^吃药\s+💊\s+08:00–09:00\s+还剩 30 分钟\s+完成$/);
  await b.click('#today .tile [data-act="quick-pill"]');
  assert.match(await p.tile("pill"), /20:00 开始$/, "the morning is done, the evening is still to come");
  await p.at(`${DAY}T20:30`);
  await p.tab("今日");
  assert.match(await p.tile("pill"), /20:00–21:00[\s\S]*完成$/);
  await b.click('#today .tile [data-act="quick-pill"]');
  assert.match(await p.tile("pill"), /已完成$/);
  assert.deepEqual((await p.waiting()).filter((r) => r.type === "entry").map((r) => [r.mid, r.win, r.values]), [["pill", 0, { ok: true }], ["pill", 1, { ok: true }]]);

  // The sheet: open, closed by Esc and by a tap beside it, not by a tap on it.
  const isOpen = () => b.eval(`document.getElementById("quick-dialog").open`);
  await b.eval("localStorage.clear(); sessionStorage.clear()");
  await p.at(NOW);
  await b.tap('#today [data-act="quick"]');
  assert.deepEqual(await b.eval(`[...document.querySelectorAll("#quick-dialog .quick button, #quick-dialog h3")].map((e) => e.textContent)`), ["新待办", "记一笔", "答规则", "写复盘", "锻炼", "练琴（示例）"]);
  await b.tap("#quick-dialog h2");
  assert.equal(await isOpen(), true);
  for (const type of ["mousePressed", "mouseReleased"]) await b.send("Input.dispatchMouseEvent", { type, x: 180, y: 40, button: "left", clickCount: 1 });
  await b.wait(`!document.getElementById("quick-dialog").open`);
  await b.tap('#today [data-act="quick"]');
  for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", { type, key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await b.wait(`!document.getElementById("quick-dialog").open`);

  await p.quick("add-demo-piano-5");
  assert.equal(await isOpen(), false);
  assert.equal(await p.toast(), "已记下：练琴（示例） 5 分钟");
  assert.match(await p.tile("demo-piano"), /5 \/ 15 分钟/);
  await p.quick("new-money");
  await b.type("#money-amount", "35.5");
  await b.choose("#money-dialog", "分类", "餐饮");
  // The keyboard takes the lower half of the window; the button is still there to be pressed.
  assert.match(await b.eval(`document.querySelector("meta[name=viewport]").content`), /interactive-widget=resizes-content/);
  await p.size(360, 400);
  await b.tap('#money-dialog [data-act="money-save"]');
  await p.size(360);
  assert.equal(await p.toast(), "已记下：餐饮 −35.50");
  assert.match(await b.text('#today [data-act="home-money"]'), /3,744\s*\.00/, "still on 今日, with the new total");
  await p.quick("quick-review");
  assert.equal(await b.text("#form h1"), "市场复盘");
  await b.click('#form [data-act="back"]');
  await p.quick("quick-rules");
  assert.match(await b.text("#rules .progress"), /今天 0 \/ 4 已记/);
  await b.click('#rules [data-act="rule-demo_water-y"]');
  assert.match(await b.text("#rules .progress"), /今天 1 \/ 4 已记/);
  await b.click('#rules [data-act="back"]', "今日");
  assert.match(await b.text('#today [data-act="home-rules"]'), /1\s*\/ 4 已记[\s\S]*3 条没记/);
  assert.equal(await b.eval(`document.querySelectorAll('#today [data-act="home-rules"] .st-done').length`), 1);
  assert.deepEqual(p.errors(), []);
});

it("撤销：打卡、休息、待办、账目和复盘都收得回来", async (t) => {
  const { b, p } = await open(t, 2);
  await p.at(NOW);
  // Two taps on the same day off are one row, and one 撤销 takes it back.
  await b.click('#today [data-act="open-exercise"]');
  await b.click("#today summary", "休息与调整");
  for (const say of ["已记下：生病", "已记下：生病"]) { await b.click('#today [data-act="exc-sick"]'); assert.equal(await p.toast(), say); }
  assert.match(await b.text("#today"), /今天生病，不算漏/);
  await p.undo();
  assert.deepEqual(await p.waiting(), []);
  assert.doesNotMatch(await b.text("#today"), /今天生病/);

  // A to-do: done and back, deleted and back, with every word of it.
  await p.tab("待办");
  const list = () => b.eval(`[...document.querySelectorAll("#todos .todo-item")].map((e) => [e.closest("[data-group]").dataset.group, e.querySelector(".todo-title").textContent, e.querySelector(".todo-preview")?.textContent || ""])`);
  const before = await list();
  await b.click('#todos [data-act="toggle-todo"]');
  assert.equal(await p.toast(), "已完成：整理本周复盘笔记");
  assert.notDeepEqual(await list(), before);
  await p.undo();
  assert.deepEqual(await list(), before);
  await b.click('#todos [data-act="edit-todo"]', "整理本周复盘笔记");
  await b.click('#todo-dialog [data-act="delete-todo"]');
  await b.click('#todo-dialog [data-act="confirm-delete"]');
  assert.equal(await p.toast(), "已删除：整理本周复盘笔记");
  assert.equal((await list()).length, before.length - 1);
  await p.undo();
  assert.deepEqual(await list(), before);
  await b.click('#todos [data-act="new-todo"]');
  await b.type("#todo-title", "买牛奶");
  await b.click('#todo-dialog [data-act="save-todo"]');
  assert.equal(await p.toast(), "已加入待办：买牛奶");
  await p.undo();
  assert.deepEqual(await list(), before);

  // The ledger: a new entry, an amount, a deletion.
  await p.more("账本");
  const ledger = () => b.eval(`[...document.querySelectorAll("#money .money-row")].map((r) => [r.closest(".money-day").dataset.date, r.querySelector("b").textContent, r.querySelector(".money-n").textContent])`);
  const rows = await ledger();
  await b.click('#money [data-act="new-money"]');
  await b.type("#money-amount", "8");
  await b.choose("#money-dialog", "分类", "交通");
  await b.click('#money-dialog [data-act="money-save"]');
  assert.equal((await ledger()).length, rows.length + 1);
  await p.undo();
  assert.deepEqual(await ledger(), rows);
  await b.click('#money [data-act="edit-money"]');
  await b.type("#money-amount", "120");
  await b.click('#money-dialog [data-act="money-save"]');
  assert.equal(await p.toast(), "已修改：餐饮 −120.00");
  await p.undo();
  assert.deepEqual(await ledger(), rows);
  await b.click('#money [data-act="edit-money"]');
  await b.click('#money-dialog [data-act="money-delete"]');
  await b.click(YES);
  await b.wait(`document.getElementById("toast").textContent.startsWith("已删除")`);
  assert.equal((await ledger()).length, rows.length - 1);
  await p.undo();
  assert.deepEqual(await ledger(), rows);

  // A page of text is not lost with the record: it is a draft again.
  await p.tab("今日");
  await b.click('#today .tile [data-act="form-market"]');
  await p.review();
  assert.equal(await p.toast(), "已提交。", await b.text("#form-msg"));
  assert.match(await p.tile("market"), /已完成$/);
  await p.undo();
  assert.equal(await p.toast(), "已撤销，内容放回草稿。");
  await b.click('#today .tile [data-act="form-market"]', "继续写");
  const texts = () => b.eval(`[...document.querySelectorAll("#form textarea")].map((e) => e.value)`);
  assert.ok((await texts()).includes("（示例）只写一句"));

  // Something newer is being written by then: 撤销 leaves both alone.
  await b.click('#form [data-act="submit"]');
  await p.more("日历");
  await b.click('#calendar [data-act="j-add-exercise"]');
  await b.type("#f-minutes", "20");
  await b.click('#form [data-act="submit"]');
  await b.click('#calendar [data-act="j-add-exercise"]');
  await b.type("#f-minutes", "45");
  await p.undo();
  assert.equal(await p.toast(), "这里又有了新草稿，没有撤销。");
  assert.equal(await b.eval(`document.getElementById("f-minutes").value`), "45");
  assert.deepEqual((await p.waiting()).filter((r) => r.mid === "exercise").map((r) => r.values.minutes), [20]);
  assert.deepEqual(p.errors(), []);
});

it("方块上的话：记了多少说多少，要估的分量不替人估", async (t) => {
  const { b, p } = await open(t, 7);
  const tiles = async (now, mids, ...rows) => {
    await p.at(now);
    await b.eval("localStorage.clear(); sessionStorage.clear()");
    await p.seed(now, ...rows, layout(...mids));
    return (await Promise.all(mids.map(p.tile))).map((s) => s.replace(/\s+/g, " "));
  };
  const weekly = { fields: [MINUTES], goal: { kind: "weekly", field: "m", target: 150 } };
  const each = { fields: [TICK], windowMode: "each", windows: [{ s: "20:00", e: "21:00" }, { s: "08:00", e: "09:00" }, { s: "14:00", e: "15:00" }] };

  // 完成一次, with a length to fill in: one tap cannot know how long it was. A week is not done with one record.
  assert.deepEqual(await tiles(`${DAY}T10:00`, ["sun", "run", "page", "dose"], mod("sun", "晒太阳", { fields: [MINUTES], goal: { kind: "once", field: "m", target: 20 } }), mod("run", "跑步", weekly), entry("run", DAY, "09:00", { m: 30 }),
    mod("page", "看书", { fields: [{ key: "n", label: "页数", type: "number", required: true }], goal: { kind: "total", field: "n", target: 20 } }), entry("page", DAY, "09:00", { n: 5 }),
    mod("dose", "滴眼药", { fields: [TICK], goal: { kind: "total", field: "ok", target: 3 } }), entry("dose", DAY, "08:00", { ok: true }), entry("dose", DAY, "09:00", { ok: true })),
  ["晒太阳 ⭐ 去记录", "跑步 30/150 本周 · 分钟 今天已记", "看书 5 / 20", "滴眼药 2 / 3"]);
  await b.click('#today [data-act="pick-sun"]');
  assert.deepEqual(await b.eval(`[...document.querySelectorAll('#today [data-act^="q-sun-"]')].map((e) => e.textContent)`), ["5 分钟", "10 分钟", "20 分钟", "30 分钟"]);
  assert.deepEqual((await p.waiting()).filter((r) => r.mid === "sun" && r.type === "entry"), []);

  // The same without a unit on a large tile. The week is full: that is what counts then.
  assert.deepEqual(await tiles(`${DAY}T10:00`, ["dose", "page", "run", "days"], mod("run", "跑步", weekly), entry("run", "2026-11-24", "09:00", { m: 130 }), entry("run", DAY, "09:00", { m: 30 }),
    mod("page", "看书", { fields: [{ key: "n", label: "页数", type: "number", required: true }], goal: { kind: "total", field: "n", target: 20 } }), entry("page", DAY, "09:00", { n: 5 }),
    mod("dose", "滴眼药", { fields: [TICK], goal: { kind: "total", field: "ok", target: 3 } }), entry("dose", DAY, "08:00", { ok: true }),
    mod("days", "游泳", { ...weekly, schedule: { kind: "weekly_n", n: 3 } }), entry("days", "2026-11-24", "09:00", { m: 25 })),
  ["滴眼药 1/3 +1 次", "看书 5/20 填写", "跑步 本周已够", "游泳 本周 1 / 3 天"]);

  // Windows: the one that is still to come or was missed, in the order of the day, and never one that is done.
  const night = mod("both", "拉伸", { fields: [TICK], windows: [{ s: "20:00", e: "21:00" }, { s: "08:00", e: "09:00" }] });
  assert.deepEqual(await tiles(`${DAY}T07:00`, ["both", "drops"], night, mod("drops", "吃药", each)), ["拉伸 ⭐ 08:00–09:00 08:00 开始", "吃药 0/3 个时段 08:00–09:00 08:00 开始"]);
  assert.deepEqual(await tiles(`${DAY}T12:00`, ["drops", "both"], night, mod("drops", "吃药", each), entry("drops", DAY, "08:30", { ok: true }, 1), entry("drops", DAY, "11:00", { ok: true }, 2)), ["吃药 2/3 个时段 20:00–21:00 20:00 开始", "拉伸 ⭐ 20:00–21:00 20:00 开始"]);
  assert.deepEqual(await tiles(`${DAY}T22:00`, ["drops", "both"], night, mod("drops", "吃药", each), entry("drops", DAY, "14:30", { ok: true }, 2), entry("drops", DAY, "20:30", { ok: true }, 0)), ["吃药 2/3 个时段 08:00–09:00 已过时段", "拉伸 ⭐ 20:00–21:00 已过时段"]);

  // The questions answered today are off the list. A month with nothing but an income has no spending to count.
  await b.eval("localStorage.clear(); sessionStorage.clear()");
  await p.at(NOW);
  await b.click('#today .tile [data-act="form-market"]');
  await b.eval(`document.querySelectorAll('#form .verify input[value="yes"]').forEach((e) => e.click())`);
  await p.review();
  assert.match(await p.tile("market"), /^市场复盘\s+0\s*待验证\s+已完成$/);
  await b.click('#today [data-act="open-market"]');
  assert.doesNotMatch(await b.text("#today"), /待验证问题/);
  await b.eval("localStorage.clear(); sessionStorage.clear()");
  await p.seed("2026-08-03T10:00", row("money", "2026-08-02", "09:00", { mid: "money", tid: "income-0001", rev: 1, kind: "in", amount: "5000.00", category: "工资", note: "", deleted: false }));
  assert.match(await b.text('#today [data-act="home-money"]'), /0\s*\.00\s+只记了收入/);
  assert.deepEqual(p.errors(), []);
});

it("返回和标签：从哪里来就回哪里去，重载也一样；统计的圆点和数字对得上", async (t) => {
  const { b, p } = await open(t, 3);
  await p.at(NOW);
  const where = async () => [await b.eval("document.body.dataset.screen"), await p.lit(), await b.text(`body[data-screen="${await b.eval("document.body.dataset.screen")}"] .screen .head .back`)];
  await b.click('#today [data-act="home-rules"]');
  assert.deepEqual(await where(), ["rules", "今日", "今日"]);
  await p.tab("今日");
  await b.click('#today [data-act="show-all"]');
  await b.click("#today button", "去记规则");
  assert.deepEqual(await where(), ["rules", "今日", "全部安排"]);
  // A link from there to a module, and on to 设置: every step leads back to the one before it.
  await b.click('#rules [data-act$="-open"]', "去记锻炼");
  assert.deepEqual([await b.text("#today h1"), await where()], ["锻炼", ["today", "今日", "规则"]]);
  await b.click("#today .sync-pill");
  assert.deepEqual(await where(), ["settings", "今日", "锻炼"]);
  await p.at(NOW);
  await b.click('#settings [data-act="back"]');
  assert.deepEqual([await b.text("#today h1"), await where()], ["锻炼", ["today", "今日", "规则"]]);
  await b.click('#today [data-act="back"]');
  assert.deepEqual(await where(), ["rules", "今日", "全部安排"]);
  await b.click('#rules [data-act="back"]');
  assert.equal(await b.text("#today h1"), "全部安排");

  await p.tab("更多");
  assert.deepEqual(await b.eval(`[...document.querySelectorAll("#more .nav-row")].map((e) => [...e.querySelectorAll(".nav-t *")].map((x) => x.textContent))`), [
    ["账本", "本月支出 3,708.50"], ["规则", "今天还有 4 条没记"], ["日历与每日手记", "昨天有漏记，可以补记"],
    ["统计", "每周、每月的完成和漏记"], ["模块", "10 个进行中"], ["设置", "外观、私有仓库、提醒"]]);
  // A redraw in the background leaves the keyboard where it was.
  await b.eval(`document.querySelector('#more [data-go="modules"]').focus()`);
  await b.eval(`window.dispatchEvent(new Event("pageshow"))`);
  assert.equal(await p.focused(), "modules");
  await b.click("#more button", "统计");
  await b.click("#stats button", "旧版总览");
  assert.deepEqual(await where(), ["board", "更多", "统计"]);
  await p.at(NOW);
  assert.deepEqual(await where(), ["board", "更多", "统计"], "the way back survives a reload");
  await b.click('#board [data-act="back"]');
  assert.deepEqual(await where(), ["stats", "更多", "更多"]);

  // Every mark of a strip is explained under it, with how often it occurs. A figure without a mark has none in the strip.
  await p.seed(NOW, mod("run", "跑步", { fields: [MINUTES], goal: { kind: "weekly", field: "m", target: 150 } }), ...["2026-11-16", "2026-11-18", "2026-11-23", "2026-11-24"].map((d) => entry("run", d, "09:00", { m: 80 })),
    mod("off", "停了的", {}, "2026-11-16"), mod("off", "停了的", { status: "paused" }, "2026-11-23"), row("exception", "2026-11-25", "08:00", { mid: "demo-piano", kind: "travel" }));
  for (const span of ["周", "月"]) {
    await b.click("#stats .seg button", span);
    const wrong = await b.eval(`[...document.querySelectorAll("#stats .smod")].filter((c) => c.querySelector(".strip")).flatMap((c) => ["done", "late", "backfill", "miss", "free", "some"].map((d) => {
      const li = c.querySelector(".counts .st-" + d)?.closest("li");
      return [c.dataset.mid, d, li ? Number(li.querySelector("b").textContent) : 0, c.querySelectorAll(".strip .st-" + d).length]; })).filter(([, , n, dots]) => n !== dots)`);
    assert.deepEqual(wrong, [], `the dots of a ${span} match the figures`);
    const said = async (mid) => (await b.text(`#stats [data-mid="${mid}"] .counts`)).replace(/\s+/g, " ");
    assert.equal(await said("run"), span === "周" ? "有记录 2 达标 1 周 漏记 0 周 豁免 0" : "有记录 4 达标 2 周 漏记 1 周 豁免 0");
    assert.match(await said("demo-piano"), / 豁免 1$/);
    assert.equal(await b.eval(`document.querySelectorAll('#stats [data-mid="off"] .strip .st').length`), span === "周" ? 0 : 7, "paused days have no mark");
  }

  // The calendar explains the marks it shows and no others.
  await p.more("日历");
  const [marks, legend] = await b.eval(`[".days .st", ".legend .st"].map((s) => [...new Set([...document.querySelectorAll("#calendar " + s)].map((e) => e.className))].filter((c) => c !== "st st-next").sort())`);
  assert.deepEqual(marks, legend);
  await b.click('#calendar [data-date="2026-11-24"]');
  assert.equal(await b.eval(`document.querySelector('#calendar [data-date="2026-11-24"]').getAttribute("aria-pressed")`), "true");
  assert.match(await b.text("#journal-h"), /11月24日/);
  assert.deepEqual(p.errors(), []);
});

for (const [n, kind, sizes] of [[4, "手机", [[320, 640, "light"], [360, 780, "dark"], [412, 915, "light"]]], [5, "折叠屏和电脑", [[640, 720, "dark"], [760, 900, "light"], [1180, 800, "dark"]]]]) {
  it(`版面，${kind}：每一页都不横向滚动，按钮够大，文字看得清`, async (t) => {
    const { b, p } = await open(t, n);
    const found = {};
    for (const [width, height, tone] of sizes) {
      await p.size(width, height);
      await p.at(NOW);
      await b.eval(`localStorage.clear(); sessionStorage.clear(); localStorage.setItem("lifesci.tone", "${tone}")`);
      await p.at(NOW);
      assert.equal(await b.eval(`document.querySelector("meta[name=theme-color]").content`), tone === "light" ? "rgb(244, 239, 227)" : "rgb(0, 0, 0)");
      for (const [name, steps] of Object.entries(routes)) {
        const list = await b.eval(`(${problems})(${JSON.stringify(steps)})`);
        if (list.length) found[`${width} ${tone} ${name}`] = list;
      }
    }
    assert.deepEqual(found, {});
    assert.deepEqual(p.errors(), []);
  });
}

it("连着仓库：离线先存着，连上再送；撤销追加一条，别处改过的不覆盖", async (t) => {
  const { b, p } = await open(t, 6);
  const files = new Map([["data/v2/money-2026.jsonl", `${JSON.stringify({ v: 2, type: "money", mid: "money", id: "money-old-1", tid: "bill-old-1", rev: 1, date: "2026-12-31", rec: "2026-12-31T22:00:00+08:00", src: "app",
    kind: "out", amount: "88.00", category: "餐饮", note: "（示例）跨年饭", deleted: false })}\n`]]);
  const sha = (text) => `s${text.length}-${[...text].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`;
  const lines = (path) => (files.get(path) || "").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  await b.fakeGitHub(async (req) => {
    const path = decodeURIComponent(new URL(req.url).pathname.match(/\/contents\/(.+)$/)?.[1] || "");
    const text = files.get(path);
    if (req.method === "GET") return text === undefined ? { status: 404, json: {} } : { json: { encoding: "base64", content: Buffer.from(text).toString("base64"), sha: sha(text) } };
    const body = JSON.parse(req.postData);
    if ((text === undefined ? undefined : sha(text)) !== body.sha) return { status: 409, json: {} };
    files.set(path, Buffer.from(body.content, "base64").toString("utf8"));
    return { json: { content: {} } };
  });
  await b.send("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const offset = new Date(2027, 0, 2, 20, 0).getTime() - Date.now();
    window.Date = class extends Date { static now() { return super.now() + offset; } constructor(...args) { super(...(args.length ? args : [Date.now()])); } };
  }` });
  await b.open("index.html");
  await b.eval(`localStorage.setItem("lifesci.settings.v1", JSON.stringify({ owner: "someone", repo: "ledger", branch: "main", statePath: "out/state.json" })); localStorage.setItem("lifesci.token.v1", "fake-token-for-tests")`);
  await b.open("index.html");
  const pill = () => b.text(".sync-pill");
  const settled = () => b.wait(`document.getElementById("sync-chip").hidden && document.querySelector("#sync-h").parentElement.textContent.includes("已同步")`);
  await settled();
  await p.tab("今日");
  assert.equal(await pill(), "已连接");

  // Offline the label says what waits. Whoever taps it gets an answer, but not in place of the 撤销 on offer.
  await b.offline(true);
  await b.eval(`window.dispatchEvent(new Event("offline"))`);
  assert.equal(await pill(), "离线");
  await b.click('#today .tile [data-act="quick-exercise"]');
  assert.equal(await pill(), "等待同步 1 条");
  assert.equal((await p.waiting("lifesci.queue.v1")).length, 1);
  await b.eval(`document.querySelector("#today .sync-pill").focus()`);
  await b.click(".sync-pill");
  assert.equal(await p.focused(), "sync", "it keeps the focus, whatever it says now");
  assert.equal(await p.toast(), "已记下：锻炼 10 分钟");
  // A form that is being filled in is left alone when it goes out. Its label is not.
  await p.more("日历");
  await b.click('#calendar [data-act="j-add-exercise"]');
  await b.eval(`document.getElementById("f-minutes").focus()`);
  assert.equal(await pill(), "等待同步 1 条");
  await b.offline(false);
  await b.eval(`window.dispatchEvent(new Event("online"))`);
  await b.wait(`document.querySelector("#form .sync-pill").textContent === "已连接"`);
  assert.equal(await p.focused(), "f-minutes");
  await b.eval("document.activeElement.blur()");
  await b.click('#form [data-act="back"]');
  await b.wait(`document.getElementById("toast").textContent.startsWith("暂时没网")`, 8000);
  await b.click(".sync-pill");
  await b.wait(`document.getElementById("toast").textContent.startsWith("已同步 0 条")`);
  await p.tab("今日");

  // The files only grow: 撤销 adds a row that voids the entry.
  await b.click('#today .tile [data-act="quick-exercise"]');
  const day = "data/v2/2027.jsonl";
  const wait = async (ok) => { for (let i = 0; i < 50 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 100)); assert.ok(ok()); await settled(); };
  await wait(() => lines(day).length === 2);
  await p.undo();
  await wait(() => lines(day).length === 3);
  const [first, second, third] = lines(day);
  assert.deepEqual([first.type, second.type, third.type, third.target], ["entry", "entry", "void", second.id]);
  assert.match(await p.tile("exercise"), /10\/20/);
  // A day off tapped again when the first tap is in the file already: still one row, and one 撤销 takes it back.
  await b.click('#today [data-act="open-exercise"]');
  await b.click("#today summary", "休息与调整");
  await b.click('#today [data-act="exc-sick"]');
  await wait(() => lines(day).length === 4);
  await b.click('#today [data-act="exc-sick"]');
  assert.equal(await p.toast(), "已记下：生病");
  await p.undo();
  await wait(() => lines(day).length === 5);
  assert.deepEqual(lines(day).slice(3).map((r) => [r.type, r.target || r.id]), [["exception", lines(day)[3].id], ["void", lines(day)[3].id]]);
  assert.doesNotMatch(await b.text("#today"), /今天生病/);

  // An entry moved to another year and back: one entry throughout, in the file of the year it stands in.
  await p.more("账本");
  await b.click("#money button", "‹");
  const ledger = () => b.eval(`[...document.querySelectorAll("#money .money-row")].map((r) => [r.closest(".money-day").dataset.date, r.querySelector(".money-n").textContent])`);
  assert.deepEqual(await ledger(), [["2026-12-31", "−88.00"]]);
  await b.click('#money [data-act="edit-money"]');
  await b.type("#money-date", "2027-01-01");
  await b.click('#money-dialog [data-act="money-save"]');
  await wait(() => lines("data/v2/money-2027.jsonl").length === 1);
  assert.deepEqual(await ledger(), []);
  await p.undo();
  await wait(() => lines("data/v2/money-2026.jsonl").length === 3 && lines("data/v2/money-2027.jsonl").length === 2);
  assert.deepEqual(await ledger(), [["2026-12-31", "−88.00"]]);
  assert.deepEqual([lines("data/v2/money-2026.jsonl").at(-1).deleted, lines("data/v2/money-2027.jsonl").at(-1).deleted], [false, true]);
  await b.click("#money button", "本月");
  assert.deepEqual(await ledger(), []);

  // Changed on another device in the meantime: 撤销 leaves that alone.
  await p.tab("待办");
  await b.click('#todos [data-act="new-todo"]');
  await b.type("#todo-title", "寄信");
  await b.click('#todo-dialog [data-act="save-todo"]');
  await wait(() => lines("data/v2/todos.jsonl").length === 1);
  await b.click('#todos [data-act="toggle-todo"]');
  await wait(() => lines("data/v2/todos.jsonl").length === 2);
  const done = lines("data/v2/todos.jsonl").at(-1);
  files.set("data/v2/todos.jsonl", `${files.get("data/v2/todos.jsonl")}${JSON.stringify({ ...done, id: "other-device-1", rev: done.rev + 1, title: "寄信和包裹" })}\n`);
  await b.eval(`window.dispatchEvent(new Event("online"))`);
  await b.wait(`document.getElementById("todos").textContent.includes("寄信和包裹")`);
  await p.undo();
  assert.equal(await p.toast(), "之后又改过，没有撤销。");
  assert.equal(lines("data/v2/todos.jsonl").length, 3);
  assert.deepEqual(p.errors(), []);
});
});
