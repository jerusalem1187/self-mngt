// Browser walk-through of the acceptance scenarios in issue #4, in headless Chrome at a phone size.
// Demo mode uses ?now=... to set the clock. The live run answers api.github.com from memory
// (nothing leaves the machine). Run: TZ=Asia/Shanghai node tests/e2e.mjs
import { start } from "./cdp.mjs";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
function check(scenario, name, ok, detail = "") {
  results.push({ scenario, name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"} [${scenario}] ${name}${ok || !detail ? "" : `\n      ${String(detail).slice(0, 400).replace(/\n/g, " | ")}`}`);
}
async function step(scenario, fn) {
  try { await fn(); } catch (e) { check(scenario, "ran without error", false, e.stack || e.message); }
}

/** 撤销、删除 and 清空 ask first. */
const yes = (b) => b.click('#confirm-dialog [data-act="confirm-yes"]');
async function clearDemo(b) {
  await more(b, "设置");
  await b.click("#settings button", "清空演示记录");
  await yes(b);
}
const card = (b, mid) => b.text(`#today [data-mid="${mid}"]`);
const section = (b, mid) => b.eval(`(document.querySelector('#today [data-mid="${mid}"]') || {}).dataset?.section || ""`);
async function more(b, label) {
  await b.click(".tabs button", "更多");
  await b.click("#more button", label);
}
async function allTasks(b) {
  await b.click(".tabs button", "今日");
  await b.click('#today [data-act="show-all"]', "全部安排");
}
async function at(b, now, screen = "all") {
  await b.open(`index.html?now=${now}`);
  if (screen === "all") return allTasks(b);
  const tab = { today: "今日", todos: "待办", more: "更多" }[screen];
  if (tab) return b.click(".tabs button", tab);
  await more(b, { calendar: "日历", stats: "统计", modules: "模块", settings: "设置", money: "账本", rules: "规则" }[screen]);
}
async function openAllFolds(b) {
  if (await b.text('#today [data-act="show-all"]')) await b.click('#today [data-act="show-all"]');
  await b.eval(`document.querySelectorAll("#today details.today-fold").forEach((d) => { d.open = true; })`);
}
async function gotoMonth(b, date) {
  // Calendar shows the month of ?now; click ‹ / › until `date` is visible.
  if (await b.eval(`document.body.dataset.screen !== "calendar"`)) await more(b, "日历");
  for (let i = 0; i < 3; i += 1) {
    if (await b.eval(`Boolean(document.querySelector('#calendar [data-date="${date}"]'))`)) break;
    const cur = await b.eval(`document.querySelector('#calendar [data-date]').dataset.date`);
    await b.click("#calendar button", date < cur ? "‹" : "›");
  }
  await b.eval(`document.querySelector('#calendar [data-date="${date}"]').click()`);
  await sleep(80);
}
const journal = (b, mid) => b.text(`#calendar .jmod[data-mid="${mid}"]`);

async function newModule(b, { name, weekly, windows = [], mode = "any", fieldType = null, fieldLabel = null, goal = null, strict = null }) {
  await more(b, "模块");
  await b.click("#modules button", "新建模块");
  await b.setLabel("#editor", "名称", name);
  if (fieldType) {
    await b.type('#editor select[aria-label="字段 1 类型"]', fieldType);
    await b.type('#editor input[aria-label="字段 1 名称"]', fieldLabel);
  }
  if (weekly) { await b.setLabel("#editor", "怎么排", "weekly_n"); await b.setLabel("#editor", "每周几天", String(weekly)); }
  for (const [i, [s, e]] of windows.entries()) {
    await b.click("#editor button", "加一个时段");
    await b.type(`#editor input[aria-label="时段 ${i + 1} 开始"]`, s);
    await b.type(`#editor input[aria-label="时段 ${i + 1} 结束"]`, e);
  }
  if (windows.length > 1) await b.setLabel("#editor", "多个时段", mode);
  if (strict) await b.setLabel("#editor", "超时怎么算", strict);
  if (goal) await b.setLabel("#editor", "怎样算完成", goal);
  await b.click("#editor button", "保存");
  await b.wait(`document.body.dataset.screen === "modules"`);
  return b.eval(`[...document.querySelectorAll("#modules .modrow")].find((r) => r.querySelector("b").textContent === ${JSON.stringify(name)})?.dataset.mid`);
}

// ====================================================================== demo mode
async function demo() {
  const b = await start({ port: 8765, debug: 9333 });
  try {
    await step("今日", async () => {
      await b.open("index.html?now=2026-11-26T16:30");
      const tabs = await b.eval(`[...document.querySelectorAll(".tabs button")].map(el => el.textContent.trim())`);
      check("今日", "only three navigation tabs", tabs.join() === "今日,待办,更多", tabs);
      const tiles = await b.eval(`[...document.querySelectorAll("#today .bento > [data-mid]")].filter(el => el.getClientRects().length).map(el => el.dataset.mid)`);
      check("今日", "tiles in the user's order with no expanded groups", tiles.join() === "market,exercise,todo,demo-reading,demo-bed,demo-piano" && !(await b.text("#today .today-fold")), tiles);
      await b.click('#today [data-act="open-exercise"]');
      check("今日", "exercise title opens only its recording controls", /今天目标 10 分钟/.test(await card(b, "exercise")) && !(await card(b, "market")));
      await b.click(".tabs button", "今日");
      await b.click('#today .tile [data-act="form-market"]');
      check("今日", "review shortcut opens the market form", /市场状态/.test(await b.text("#form")));
      await b.click("#form button", "返回");
      await b.click('#today .tile [data-act="quick-exercise"]');
      await allTasks(b);
      await openAllFolds(b);
      const exercise = await card(b, "exercise");
      check("今日", "quick exercise updates the full schedule", /[1-9]\d* \/ 10/.test(exercise), exercise);
      await b.click('#today [data-mid="exercise"] [data-act="undo"]');
      await yes(b);
    });

    await step("终端配色", async () => {
      const colors = () => b.eval(`["--bg", "--ink", "--accent", "--lnk"].map(k => getComputedStyle(document.body).getPropertyValue(k).trim()).join()`);
      const dark = "#000000,#ffffff,#ff9e2a,#53b3f6";
      check("终端配色", "black and amber by default", await colors() === dark);
      await more(b, "设置");
      await b.type("#set-tone", "light");
      await at(b, "2026-11-26T07:30", "today");
      check("终端配色", "paper palette survives reload", await colors() === "#f4efe3,#14120e,#8a4b00,#0b51a8");
      await more(b, "设置");
      await b.type("#set-tone", "dark");
      await b.click(".tabs button", "待办");
      check("终端配色", "to-do list uses the selected palette", await colors() === dark);
    });

    await step("分时锻炼", async () => {
      await more(b, "模块");
      await b.click('#modules [data-act="edit-exercise"]');
      await b.click('#editor [data-act="add-window"]');
      await b.click('#editor [data-act="add-window"]');
      await b.type('#editor input[aria-label="时段 2 开始"]', "17:00");
      await b.type('#editor input[aria-label="时段 2 结束"]', "19:00");
      await b.setLabel("#editor", "多个时段", "each");
      await b.click("#editor button", "保存");
      await b.click(".tabs button", "今日");
      check("分时锻炼", "shortcut uses minutes, not window count", /10 分钟/.test(await card(b, "exercise")));
      await b.click('#today [data-act="quick-exercise"]');
      check("分时锻炼", "first window is done, next opens at 17:00", /17:00 开始/.test(await card(b, "exercise")));
      await at(b, "2026-11-26T18:00", "today");
      await b.click('#today [data-act="quick-exercise"]');
      check("分时锻炼", "second window completes the day", /已达标/.test(await card(b, "exercise")));
      await clearDemo(b);
    });

    // ---------------- 2. 锻炼
    await step("2 锻炼", async () => {
      await at(b, "2026-11-26T09:00");
      let t = await card(b, "exercise");
      check("2 锻炼", "missed one day (11-25): target 10 with the reason", /今天目标 10 分钟/.test(t) && /昨天漏了一天/.test(t), t);
      await b.eval(`document.querySelector('#today [data-act="ex-5"]').click(); document.querySelector('#today [data-act="ex-5"]').click()`);
      await openAllFolds(b);
      t = await card(b, "exercise");
      check("2 锻炼", "two quick taps on 5 are both kept: 10 / 10, moved to 已完成", /10 \/ 10/.test(t) && (await section(b, "exercise")) === "done", t);
      await more(b, "日历");
      let j = await journal(b, "exercise");
      check("2 锻炼", "today's journal lists both entries and the total", (j.match(/5 分钟/g) || []).length >= 2 && /10\s*分钟合计/.test(j), j);
      await b.click('#calendar .jmod[data-mid="exercise"] [data-act="undo"]');
      await b.click('#confirm-dialog [data-act="confirm-no"]');
      check("2 锻炼", "undo asks first; 取消 keeps the entry", /10\s*分钟合计/.test(await journal(b, "exercise")), await journal(b, "exercise"));
      await b.click('#calendar .jmod[data-mid="exercise"] [data-act="undo"]');
      await yes(b);
      j = await journal(b, "exercise");
      await allTasks(b);
      t = await card(b, "exercise");
      check("2 锻炼", "undo: journal and home both back to 5", /5\s*分钟合计/.test(j) && /5 \/ 10/.test(t), `${j} || ${t}`);
      // Two missed days.
      await clearDemo(b);
      await at(b, "2026-11-27T09:00");
      t = await card(b, "exercise");
      check("2 锻炼", "missed 11-25 and 11-26: target 5, 连续漏了 2 天", /今天目标 5 分钟/.test(t) && /连续漏了 2 天/.test(t), t);
      // Planned rest on 11-26 after the miss on 11-25.
      await at(b, "2026-11-26T09:00");
      await b.eval(`document.querySelector('#today details[data-keep="ex-exc"]').open = true`);
      await b.click('#today [data-act="exc-rest"]');
      await openAllFolds(b);
      t = await card(b, "exercise");
      check("2 锻炼", "planned rest: the day is excused (豁免)", /豁免/.test(t), t);
      await at(b, "2026-11-27T09:00");
      t = await card(b, "exercise");
      check("2 锻炼", "after the rest day the target stays 10 (rest does not count as a miss)", /今天目标 10 分钟/.test(t) && /计划休息/.test(t), t);
      await clearDemo(b);
    });

    // ---------------- 1. 阅读
    let reading = "";
    await step("1 阅读", async () => {
      await at(b, "2026-11-30T07:30");
      reading = await newModule(b, { name: "阅读", weekly: 3, windows: [["07:00", "09:00"], ["21:00", "23:00"]], mode: "any" });
      check("1 阅读", "module created from the phone UI", Boolean(reading), reading);
      const def = await b.eval(`JSON.parse(localStorage.getItem("lifesci.demo.queue.v1")).map((x) => x.row).find((r) => r.type === "module" && r.mid === ${JSON.stringify(reading)}).def`);
      check("1 阅读", "definition: weekly 3, two windows, any, total 20 min",
        def.schedule.kind === "weekly_n" && def.schedule.n === 3 && def.windows.length === 2 && def.windows[1].s === "21:00" && def.windowMode === "any" && def.goal.kind === "total" && def.goal.target === 20, JSON.stringify(def));
      await allTasks(b);
      check("1 阅读", "07:30: shown under 现在 with time left", (await section(b, reading)) === "now" && /还剩/.test(await card(b, reading)), await card(b, reading));
      await b.click(`#today [data-act="q-${reading}-10"]`);
      check("1 阅读", "morning 10 min: 10 / 20, not done", /10 \/ 20 分钟/.test(await card(b, reading)) && (await section(b, reading)) !== "done", await card(b, reading));
      await at(b, "2026-11-30T21:30");
      await b.click(`#today [data-act="q-${reading}-10"]`);
      await openAllFolds(b);
      const t = await card(b, reading);
      check("1 阅读", "evening 10 min: day met (20 / 20), one day this week", (await section(b, reading)) === "done" && /20 \/ 20/.test(t) && /本周 1 \/ 3 天/.test(t), t);
      await more(b, "统计");
      const st = await b.text(`#stats .smod[data-mid="${reading}"]`);
      check("1 阅读", "stats week: 1 / 3 (one met day, not two)", /1 \/ 3/.test(st), st);
    });

    // ---------------- 3. 复盘：跨夜、休市、下个交易日
    await step("3 复盘", async () => {
      await at(b, "2026-11-27T16:00", "modules");
      await b.click('#modules [data-act="edit-market"]');
      for (const d of ["一", "二", "三", "四"]) await b.tick("#editor .fieldrow fieldset", d, 0);
      await b.click("#editor button", "加一个时段");
      await b.type('#editor input[aria-label="时段 2 开始"]', "15:30");
      await b.type('#editor input[aria-label="时段 2 结束"]', "02:00");
      await b.tick("#editor .fieldrow fieldset", "五", 1);
      await b.click("#editor button", "保存");
      await at(b, "2026-11-28T01:00");
      let t = await card(b, "market");
      check("3 复盘", "Saturday 01:00: Friday's review is open (15:30–次日 02:00, time left)", (await section(b, "market")) === "now" && /次日 02:00/.test(t) && /还剩/.test(t), t);
      await b.click('#today [data-act="form-market"]');
      const easy = await b.text("#form");
      check("3 复盘", "Thursday was missed: the form opens on 极简 and says why", /写「极简」就算接上/.test(easy) && !/市场事实/.test(easy), easy);
      await b.choose("#form", "记录深度", "标准");
      await b.choose("#form", "市场状态", "震荡");
      await b.choose("#form", "执行纪律", "今天无交易");
      await b.type("#f-obs", "无交易，也复盘：量能萎缩, 先等。");
      await b.type("#f-facts", "第一行，指数, 小跌\n第二行：成交额 \"缩量\"");
      await b.type("#f-gap", "以为会放量，结果没有。");
      await b.click("#form button", "加一个问题");
      await b.type('#form textarea[aria-label="问题 1"]', "周一成交额能否回到 1 万亿以上？");
      await b.click('#form [data-act="submit"]');
      await b.wait(`document.body.dataset.screen !== "form"`);
      await gotoMonth(b, "2026-11-27");
      const j = await journal(b, "market");
      check("3 复盘", "submitted at Saturday 01:00, filed under Friday 11-27 as 按时", /按时/.test(j) && /发生 11月28日 周六 01:00 · 录入 01:00/.test(j), j);
      check("3 复盘", "no trade still completes the review; text keeps commas, quotes and line breaks", /今天无交易/.test(j) && j.includes("第一行，指数, 小跌\n第二行：成交额 \"缩量\""), j);
      // Monday 11-30 closed.
      await at(b, "2026-11-28T10:00", "modules");
      await b.click('#modules [data-act="edit-market"]');
      await b.type("#ed-holiday", "2026-11-30");
      await b.click('#editor [data-act="add-holiday"]');
      await b.click("#editor button", "取消");
      await at(b, "2026-11-30T16:00");
      await openAllFolds(b);
      check("3 复盘", "closure day 11-30: no review task (今天不用做)", (await section(b, "market")) === "off", await section(b, "market"));
      await at(b, "2026-12-01T16:00");
      t = await card(b, "market");
      check("3 复盘", "next trading day 12-01 has questions to verify", /个待验证问题/.test(t), t);
      await b.click('#today [data-act="form-market"]');
      const f = await b.text("#form .verify");
      check("3 复盘", "the review form lists it first with 符合 / 不符合 / 尚无法判断", f.includes("周一成交额能否回到 1 万亿以上？") && /符合预期/.test(f) && /尚无法判断/.test(f), f);
      await b.click("#form button", "返回");
      await more(b, "统计");
      await b.click("#stats button", "‹");
      const st = await b.text('#stats .smod[data-mid="market"]');
      check("3 复盘", "stats for the week of 11-23: 4 reviews on time (11-23, 24, 25 and Friday 27)", /按时\s*4/.test(st), st);
      await gotoMonth(b, "2026-11-27");
      await b.click('#calendar [data-mid="market"] button', "修改");
      await b.type("#f-obs", "修改观察，保留原问题。");
      await b.click('#form [data-act="submit"]');
      const questions = await b.eval(`JSON.parse(localStorage.getItem("lifesci.demo.queue.v1")).map(x => x.row)
        .filter(r => r.mid === "market" && r.type === "entry" && r.date === "2026-11-27")`);
      check("3 复盘", "editing preserves the question ID referenced by later reviews",
        questions.length === 2 && questions[1].values.questions[0].qid === questions[0].id + ":0");
    });

    // ---------------- 4. 自由 / 柔性 / 严格，补记
    await step("4 超时", async () => {
      await at(b, "2026-11-30T06:30");                      // created before 12-01, so 12-01 can be backfilled
      const mids = {};
      for (const [mode, name] of [["free", "模式自由"], ["flex", "模式柔性"], ["strict", "模式严格"]]) {
        mids[mode] = await newModule(b, { name, fieldType: "check", fieldLabel: "完成", goal: "once", windows: [["07:00", "08:00"]], strict: mode });
      }
      await at(b, "2026-12-02T10:00");
      await openAllFolds(b);
      for (const mode of ["free", "flex", "strict"]) {
        await b.click(`#today [data-act="form-${mids[mode]}"]`);
        await b.eval(`document.querySelector('#form input[type="checkbox"]').click()`);
        await b.click('#form [data-act="submit"]');
        await b.wait(`document.body.dataset.screen === "today"`);
        await openAllFolds(b);
      }
      const free = await card(b, mids.free); const flex = await card(b, mids.flex); const strict = await card(b, mids.strict);
      check("4 超时", "free: recorded at 10:00 after a 07:00–08:00 window counts (only a reminder mode)", (await section(b, mids.free)) === "done" && /按时/.test(free), free);
      check("4 超时", "flex: counts and is marked 超时", (await section(b, mids.flex)) === "done" && /超时/.test(flex) && !/按时/.test(flex), flex);
      check("4 超时", "strict: recorded but not complete (不计完成)", (await section(b, mids.strict)) === "past" && /不计完成/.test(strict), strict);
      // Backfill yesterday (12-01) through the journal.
      for (const mode of ["flex", "strict"]) {
        await gotoMonth(b, "2026-12-01");
        await b.click(`#calendar [data-act="j-add-${mids[mode]}"]`);
        await b.eval(`document.querySelector('#form input[type="checkbox"]').click()`);
        await b.click('#form [data-act="submit"]');
        await b.wait(`document.body.dataset.screen !== "form"`);
      }
      await gotoMonth(b, "2026-12-01");
      const jf = await journal(b, mids.flex); const js = await journal(b, mids.strict);
      check("4 超时", "backfill for 12-01 (activity 07:00, typed 12-02): flex shows 补记, never 按时", /补记/.test(jf) && !/按时/.test(jf), jf);
      check("4 超时", "backfill under strict: 补记 · 不计完成, day stays 漏记", /不计完成/.test(js) && /漏记/.test(js), js);
      check("4 超时", "the original typed-in time is kept (录入 12月2日)", /录入 12月2日 周三 10:00/.test(jf), jf);
    });

    // ---------------- 6. 修改、归档、旧记录、演示隔离 (demo part)
    await step("6 历史", async () => {
      await at(b, "2026-12-02T08:00", "modules");
      await b.click(`#modules [data-act="edit-${reading}"]`);
      await b.setLabel("#editor", "每天目标", "40");
      await b.click("#editor button", "保存");
      await gotoMonth(b, "2026-11-30");
      let j = await journal(b, reading);
      check("6 历史", "after raising the target to 40, 11-30 still shows the old target (20) and 按时", /累计 20 分钟/.test(j) && /按时/.test(j), j);
      await at(b, "2026-12-03T08:00", "modules");
      await b.click(`#modules [data-act="edit-${reading}"]`);
      await b.setLabel("#editor", "状态", "archived");
      await b.click("#editor button", "保存");
      const m = await b.text("#modules");
      check("6 历史", "archived module moves to 已归档", /已归档（1）/.test(m), m.slice(-300));
      await allTasks(b);
      check("6 历史", "archived module is gone from Today", !(await b.eval(`Boolean(document.querySelector('#today [data-mid="${reading}"]'))`)));
      await gotoMonth(b, "2026-11-30");
      j = await journal(b, reading);
      check("6 历史", "archived module's 11-30 journal still readable with both entries", (j.match(/10 分钟/g) || []).length >= 2, j);
      await gotoMonth(b, "2026-11-10");
      j = await journal(b, "exercise");
      check("6 历史", "old-format (data/floor) record visible in the journal", /旧版记录/.test(j), j);
      const keys = await b.eval(`Object.keys(localStorage)`);
      check("6 历史", "demo wrote only demo keys (no live queue, drafts or cache)", !keys.some((k) => ["lifesci.queue.v1", "lifesci.recent.v1", "lifesci.v2.drafts.v1", "lifesci.v2.cache.v1"].includes(k)), keys.join(", "));
      check("6 历史", "demo never contacted api.github.com", !b.requests.some((u) => u.includes("api.github.com")), b.requests.filter((u) => u.includes("github")).join(" "));
    });

    // ---------------- layout
    await step("layout", async () => {
      for (const s of ["today", "all", "todos", "more", "calendar", "stats", "modules", "settings", "money", "rules"]) {
        await at(b, "2026-11-26T09:00", s);
        const screen = s === "all" ? "today" : s;
        const [width, content] = await b.eval(`(() => { const el = document.getElementById(${JSON.stringify(screen)}); return [el.clientWidth, el.scrollWidth]; })()`);
        check("layout", `${s}: no sideways scroll at 412 px`, width > 0 && content <= width + 1, [width, content]);
      }
    });
    await step("浏览器逻辑", async () => {
      await b.send("Page.navigate", { url: b.base + "tests/test.html" });
      await b.wait("window.__results?.done");
      const results = await b.eval("window.__results.results");
      if (!results.length) throw new Error("No browser logic tests ran");
      for (const { name, ok, error } of results) check("浏览器逻辑", name, ok, error);
    });
    check("console", "no script errors in the demo run", !b.errors.length, b.errors.join(" | "));
  } finally {
    await b.close();
  }
}

// ====================================================================== live mode against an in-memory GitHub
async function live() {
  const b = await start({ port: 8766, debug: 9334 });
  const files = new Map();
  const commits = [];
  const { readFileSync } = await import("node:fs");
  files.set("out/state.json", readFileSync(new URL("../state.json", import.meta.url), "utf8").replace('"sample": true', '"sample": false'));
  files.set("data/floor/2026.csv", "date,kind,minutes,src,id\n2026-10-12,move,25,app,fake-legacy-1\n");
  // One earlier review already in the repository (written by a previous session).
  files.set("data/v2/2026.jsonl", `${JSON.stringify({ v: 2, type: "entry", id: "seed-0001", mid: "market", date: "2026-12-01", at: "2026-12-01T20:00:00+08:00",
    rec: "2026-12-01T20:05:00+08:00", src: "app", level: "mini", values: { state: "震荡", discipline: "守住了", obs: "已有的一条" } })}\n`);
  let loseNextPut = false;
  let holdPut = null;
  const sha = (t) => `s${t.length}-${[...t].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`;
  await b.fakeGitHub(async (req) => {
    const u = new URL(req.url);
    if (/^\/repos\/[^/]+\/[^/]+$/.test(u.pathname)) return { json: { private: true, permissions: { push: true } } };
    const m = u.pathname.match(/^\/repos\/[^/]+\/[^/]+\/contents\/(.+)$/);
    if (!m) return { status: 404, json: {} };
    const path = decodeURIComponent(m[1]);
    if (req.method === "GET") {
      if (!files.has(path)) return { status: 404, json: { message: "Not Found" } };
      return { json: { encoding: "base64", content: Buffer.from(files.get(path)).toString("base64"), sha: sha(files.get(path)) } };
    }
    if (req.method === "PUT") {
      const body = JSON.parse(req.postData);
      const cur = files.get(path);
      if ((cur && body.sha !== sha(cur)) || (!cur && body.sha)) return { status: 409, json: {} };
      files.set(path, Buffer.from(body.content, "base64").toString("utf8"));
      commits.push(body.message);
      if (holdPut) await holdPut;
      if (loseNextPut) { loseNextPut = false; return { fail: true }; }      // written, but the answer never arrives
      return { status: 200, json: { content: {} } };
    }
    return { status: 405, json: {} };
  });
  const pill = () => b.text(".sync-pill");          // at the top of whichever screen is open
  try {
    await step("5 离线", async () => {
      // Keep the mocked repository's clock in the same month as its 2026 fixtures.
      const iso = "2026-12-17";
      await b.send("Page.addScriptToEvaluateOnNewDocument", { source: `{
        const offset = Date.parse("${iso}T16:30:00") - Date.now();
        window.Date = class extends Date {
          static now() { return super.now() + offset; }
          constructor(...args) { super(...(args.length ? args : [Date.now()])); }
        };
      }` });
      // Wait for the startup read before navigating or cutting the network.
      // Otherwise Chrome can cancel one of the mock's paused requests.
      const synced = () => b.wait('document.querySelector("#sync-h").parentElement.textContent.includes("已同步 0 条")');
      await b.open("index.html");
      await b.eval(`localStorage.setItem("lifesci.settings.v1", JSON.stringify({ owner: "someone", repo: "ledger", branch: "main", statePath: "out/state.json" })); localStorage.setItem("lifesci.token.v1", "fake-token-for-tests")`);
      await b.open("index.html");
      await b.wait(`document.documentElement.dataset.sw === "ready"`, 10000);
      await synced();
      check("5 离线", "live mode reads the fake repository", (await pill()) === "已连接", await pill());
      await b.open("index.html");                                 // second load: the service worker controls the page
      await synced();
      await b.offline(true);
      await b.eval(`window.dispatchEvent(new Event("offline"))`);
      await gotoMonth(b, iso);
      await b.click('#calendar [data-act="j-add-market"]');
      await b.choose("#form", "记录深度", "标准");
      await b.choose("#form", "市场状态", "弱势");
      await b.choose("#form", "执行纪律", "守住了");
      const obs = "离线写的，有逗号, 也有，中文逗号\n第二行\n第三行 \"引号\"";
      await b.type("#f-obs", "一句话：先等, 不动。");
      await b.type("#f-facts", obs);
      await b.open("index.html");                                 // reload while offline
      const restored = await b.eval(`document.body.dataset.screen === "form" && document.querySelector("#f-facts").value`);
      check("5 离线", "reload while offline: the app opens from cache and the draft is still there", restored === obs, JSON.stringify(restored));
      await b.type("#f-gap", "预期差：没想到");
      await b.click('#form [data-act="submit"]');
      await b.wait(`document.body.dataset.screen !== "form"`);
      check("5 离线", "submitted offline: one record waiting", /等待同步 1 条/.test(await pill()), await pill());
      loseNextPut = true;
      await b.offline(false);
      await b.eval(`window.dispatchEvent(new Event("online"))`);
      await sleep(1500);
      const after1 = (files.get("data/v2/2026.jsonl") || "").split("\n").filter(Boolean).length;
      check("5 离线", "first try wrote the file but the answer was lost: still queued", after1 === 2 && /等待同步 1 条/.test(await pill()), `${after1} ${await pill()}`);
      await b.click(".sync-pill");
      await b.wait(`document.getElementById("sync-chip").hidden`, 5000);
      const lines = files.get("data/v2/2026.jsonl").split("\n").filter(Boolean);
      check("5 离线", "retry: the file has the old record plus exactly one new one", lines.length === 2 && lines.filter((l) => l.includes("离线写的")).length === 1, lines.length);
      const rec = JSON.parse(lines[1]);
      check("5 离线", "commas and line breaks survive the round trip", rec.values.facts === obs && rec.values.obs === "一句话：先等, 不动。", JSON.stringify(rec.values));
      check("5 离线", "commit messages carry no typed text", commits.every((c) => !/逗号|事实|预期/.test(c)), commits.join(" | "));
      await gotoMonth(b, iso);
      const j = await journal(b, "market");
      check("5 离线", "the journal shows the review once", (j.match(/离线写的/g) || []).length === 1, j);
      await gotoMonth(b, "2026-10-12");
      check("5 离线", "old ledger row (data/floor) shows in live mode", /旧版记录：日常活动 25 分钟/.test(await journal(b, "exercise")), await journal(b, "exercise"));
    });
    await step("同步中修改", async () => {
      await allTasks(b);
      let release;
      holdPut = new Promise((resolve) => { release = resolve; });
      try {
        await b.click('#today [data-act="ex-5"]');
        await openAllFolds(b);
        await b.click('#today [data-mid="exercise"] [data-act="undo"]');
        await yes(b);
        await b.click(".tabs button", "待办");
        await b.click('#todos [data-act="new-todo"]');
        await b.type("#todo-title", "清单同步样例");
        await b.click('#todo-dialog [data-act="save-todo"]');
        await b.click('#todos [data-act="toggle-todo"]');
      } finally {
        holdPut = null;
        release();
      }
      await b.wait('document.getElementById("sync-chip").hidden');
      const records = [...files.entries()].filter(([path]) => path.endsWith(".jsonl"))
        .flatMap(([, text]) => text.trim().split("\n").map(JSON.parse));
      const added = records.find(r => r.mid === "exercise");
      check("同步中修改", "in-flight row followed by a permanent undo", added && records.some(r => r.type === "void" && r.target === added.id));
      check("同步中修改", "both todo revisions synced without another tap", records.filter(r => r.type === "todo").length === 2 &&
        records.some(r => r.type === "todo" && r.rev === 2 && r.done) && !commits.some(msg => msg.includes("清单同步样例")));
      await b.open("index.html");
      await b.click(".tabs button", "待办");
      await b.wait('document.querySelector(\'#todos [data-group="done"]\')?.textContent.includes("清单同步样例")');
      const todoCount = await b.eval('document.querySelectorAll("#todos .todo-item").length');
      await allTasks(b);
      await openAllFolds(b);
      check("同步中修改", "read back one completed item and no cancelled workout",
        todoCount === 1 && Boolean(await card(b, "exercise")) &&
        await b.eval('!document.querySelector(\'#today [data-mid="exercise"] [data-act="undo"]\')'));
    });
    await step("上传中撤销", async () => {
      const pledge = '#today [data-pledge="sample_reading"]';
      await allTasks(b);
      let release;
      holdPut = new Promise((resolve) => { release = resolve; });
      try {
        await b.click('#today [data-act="pledge-sample_reading-done-20"]');
        await b.click(`${pledge} [data-act="undo"]`);
        check("上传中撤销", "a row on its way cannot be taken back, and the screen says so", /现在撤不了/.test(await b.text("#confirm-dialog")), await b.text("#confirm-dialog"));
        await b.click('#confirm-dialog [data-act="confirm-yes"]');
      } finally {
        holdPut = null;
        release();
      }
      await b.wait('document.getElementById("sync-chip").hidden');
      const written = (files.get("data/pledges/2026.csv") || "").split("\n").filter((l) => l.includes(",sample_reading,done,20,")).length;
      const shown = ((await b.text(`${pledge} .entries`)).match(/20 分钟/g) || []).length;
      check("上传中撤销", "the file and the phone agree: one entry", written === 1 && shown === 1, `${written} written, ${shown} shown`);
    });
    check("console", "no script errors in the live run", !b.errors.filter((e) => !/net::ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(e)).length, b.errors.join(" | "));
  } finally {
    await b.close();
  }
}

// Two browsers with their own ports and profiles: neither waits for the other.
await Promise.all([demo(), live()]);
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`);
process.exit(failed.length ? 1 : 0);
