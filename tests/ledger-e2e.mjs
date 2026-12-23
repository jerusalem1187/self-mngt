// Coming back after a miss, rule check-ins, the ledger, the calendar file and the confirmations, in headless Chrome at
// phone width. The live part answers api.github.com from memory. Run: TZ=Asia/Shanghai node --test tests/ledger-e2e.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { start } from "./cdp.mjs";

const NOW = "2026-11-26T09:00";
const YES = '#confirm-dialog [data-act="confirm-yes"]';
const NO = '#confirm-dialog [data-act="confirm-no"]';

function helpers(b) {
  const tab = (name) => b.click(".tabs button", name);
  const api = {
    tab,
    more: async (name) => { await tab("更多"); await b.click("#more button", name); },
    async phone(width = 360) { await b.send("Emulation.setDeviceMetricsOverride", { width, height: 780, deviceScaleFactor: 1, mobile: true }); },
    async fits(sel) {
      const [content, width] = await b.eval(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); return [e.scrollWidth, e.clientWidth]; })()`);
      assert.ok(width > 0 && content <= width + 1, `${sel} scrolls sideways: ${content} > ${width}`);
    },
    /** The rows of the ledger as shown: [date heading, category, note, amount]. */
    ledger: () => b.eval(`[...document.querySelectorAll("#money .money-row")].map((r) => [r.closest(".money-day").dataset.date, r.querySelector("b").textContent,
      r.querySelector(".money-t .muted")?.textContent || "", r.querySelector(".money-n").textContent])`),
    sum: () => b.eval(`[...document.querySelectorAll('#money [data-sum] .stat')].map((e) => e.textContent)`),
    async bill({ kind, amount, category, date, note, again = false }) {
      if (kind) await b.choose("#money-dialog", "类型", kind);
      if (amount !== undefined) await b.type("#money-amount", amount);
      if (category) await b.choose("#money-dialog", "分类", category);
      if (date) await b.type("#money-date", date);
      if (note !== undefined) await b.type("#money-note", note);
      await b.click(`#money-dialog [data-act="${again ? "money-again" : "money-save"}"]`);
    },
    dialogOpen: (id) => b.eval(`document.getElementById("${id}").open`),
    rule: (id) => b.text(`#rules [data-rule="${id}"]`),
    async key(key) { for (const type of ["keyDown", "keyUp"]) await b.send("Input.dispatchKeyEvent", { type, key, code: key, windowsVirtualKeyCode: key === "Escape" ? 27 : 0 }); await new Promise((r) => setTimeout(r, 120)); },
  };
  return api;
}

describe("浏览器", { concurrency: true }, () => {
it("演示：接上、规则、账本、日历文件和确认框", async (t) => {
  const b = await start({ port: 8781, debug: 9351 });
  const downloads = mkdtempSync(join(tmpdir(), "lifesci-ics-"));
  t.after(async () => { await b.close(); rmSync(downloads, { recursive: true, force: true }); });
  const p = helpers(b);
  await p.phone();
  await b.open(`index.html?now=${NOW}`);

  // ---------------- never miss twice, on the home page and in the stats
  const notice = () => b.text("#today .comeback");
  assert.deepEqual((await notice()).split("\n").filter(Boolean), ["昨天空了，今天做最低档就算接上", "锻炼", "10 分钟", "练琴（示例）", "15 分钟"]);
  await p.fits("#today");
  await p.more("统计");
  await b.click("#stats button", "月");
  const stats = () => b.text('#stats [data-mid="demo-piano"]');
  assert.match(await stats(), /50%\s*隔天接上（1 \/ 2 次）/);
  assert.match(await stats(), /每周漏记：11\/9 起 2 次 · 11\/16 起 1 次 · 11\/23 起 1 次/);
  await p.tab("今日");
  await b.click('#today [data-act="back-demo-piano"]');
  assert.match(await b.text("#today"), /昨天漏了一天，今天 15 分钟就算接上。平时是 30 分钟。/);
  await b.eval(`for (const n of [10, 5]) document.querySelector('#today [data-act="q-demo-piano-' + n + '"]').click()`);
  assert.match(await b.text("#today"), /15 \/ 15 分钟/);
  await p.tab("今日");
  assert.deepEqual((await notice()).split("\n").filter(Boolean), ["昨天空了，今天做最低档就算接上", "锻炼", "10 分钟"]);
  await p.more("统计");
  assert.match(await stats(), /67%\s*隔天接上（2 \/ 3 次）/);

  // ---------------- rules: 做到 / 没做到 + reason / 不适用, and the one that 锻炼 answers
  await p.tab("今日");
  assert.match(await b.text('#today [data-act="home-rules"]'), /4 条没记/);
  await b.click('#today [data-act="home-rules"]');
  await p.fits("#rules");
  assert.match(await p.rule("demo_move"), /还没达标。由「锻炼」自动判断/);
  await b.click('#rules [data-act="rule-demo_water-y"]');
  assert.match(await p.rule("demo_water"), /今天已记：做到了/);
  await b.click('#rules [data-rule="demo_desk"] summary', "没做到");
  await b.choose('#rules [data-rule="demo_desk"]', "选个原因", "赶时间");
  await b.click('#rules [data-act="rule-demo_desk-n"]');
  assert.match(await p.rule("demo_desk"), /今天已记：没做到（赶时间）[\s\S]*提前定好的做法：明天把这件事提前 15 分钟。/);
  await b.click('#rules [data-act="rule-demo_meeting-na"]');
  assert.match(await p.rule("demo_meeting"), /今天已记：不适用/);
  await b.click('#rules [data-rule="demo_water"] summary', "改一下");
  await b.click('#rules [data-rule="demo_water"] summary', "没做到");
  await b.click('#rules [data-act="rule-demo_water-n"]');
  assert.match(await p.rule("demo_water"), /今天已记：没做到[\s\S]*提前定好的做法：今晚把杯子装满/, "without a reason the rule's own step is shown");
  await b.click('#rules [data-act="rule-demo_move-open"]');
  await b.click('#today [data-act="ex-10"]');
  await b.open(`index.html?now=${NOW}`);
  await p.tab("今日");
  assert.match(await b.text('#today [data-act="home-rules"]'), /1 条没记/);
  await b.click('#today [data-act="home-rules"]');
  assert.match(await p.rule("demo_move"), /今天做到了，由「锻炼」自动判断/);
  assert.match(await p.rule("demo_desk"), /没做到（赶时间）/, "the reason is still there after a reload");
  await b.click('#rules summary', "过去 28 天");
  assert.match(await b.text("#rules table"), /收工先收桌面（示例）[\s\S]*近 7 天有两次没做到/);
  assert.equal(await notice(), "");
  // The next day every question starts clean: yesterday's reason is neither open nor picked.
  await b.open("index.html?now=2026-11-27T09:00");
  await p.tab("今日");
  await b.click('#today [data-act="home-rules"]');
  const desk = () => b.eval(`(() => { const e = document.querySelector('#rules [data-rule="demo_desk"]'); return [e.querySelector("details").open, [...e.querySelectorAll("input:checked")].map((x) => x.value)]; })()`);
  assert.deepEqual(await desk(), [false, [""]]);
  await b.open(`index.html?now=${NOW}`);

  // ---------------- the ledger
  await p.more("账本");
  const before = await p.ledger();
  assert.deepEqual(await p.sum(), ["3,708.50支出", "9,042.60收入", "5,334.10结余", "17笔"]);
  assert.equal(await b.eval(`new Set([...document.querySelectorAll('#money [data-kind="out"] .pbar')].map((e) => Math.round(e.getBoundingClientRect().width))).size`), 1, "all bars share one scale");
  await p.fits("#money");
  await b.click('#money [data-act="new-money"]');
  await p.fits("#money-dialog");
  await b.click('#money-dialog [data-act="money-save"]');
  assert.ok(await p.dialogOpen("money-dialog"), "an empty entry is not saved");
  await p.bill({ amount: "12,5" });
  assert.match(await b.text("#money-dialog"), /请填金额/, "a comma is not a decimal point, and must not turn 12.5 into 125");
  assert.equal(await b.eval(`document.getElementById("money-date").min`), "2026-01-01");
  await p.bill({ amount: "１２．５" });
  assert.match(await b.text("#money-dialog"), /请选一个分类/);
  await p.bill({ category: "餐饮", note: "豆浆, <b>油条</b>", again: true });
  assert.match(await b.text("#money-said"), /已记下：餐饮 −12\.50/);
  await p.bill({ amount: "12.5", note: "再来一份" });
  assert.equal(await p.dialogOpen("money-dialog"), false);
  await b.click('#money [data-act="new-money"]');
  await p.bill({ kind: "收入", amount: "100", category: "报销", date: "2026-11-20" });
  assert.deepEqual((await p.ledger()).slice(0, 3), [["2026-11-26", "餐饮", "再来一份", "−12.50"], ["2026-11-26", "餐饮", "豆浆, <b>油条</b>", "−12.50"], ["2026-11-26", "餐饮", "（示例）早饭", "−12.00"]]);
  assert.deepEqual(await p.sum(), ["3,733.50支出", "9,142.60收入", "5,409.10结余", "20笔"]);
  // Filters narrow the totals and the list together; typing keeps the focus.
  await b.click('#money [data-act="money-kind-in"]');
  assert.deepEqual(await p.sum(), ["9,142.60收入", "3笔"]);
  await b.click('#money [data-act="money-kind-all"]');
  await b.type("#money-cat", "餐饮");
  assert.equal((await p.ledger()).every((r) => r[1] === "餐饮"), true);
  await b.eval(`(() => { const e = document.getElementById("money-text"); e.focus(); e.value = "油条"; e.dispatchEvent(new Event("input", { bubbles: true })); })()`);
  assert.deepEqual(await p.sum(), ["12.50支出", "0.00收入", "−12.50结余", "1笔"]);
  assert.equal(await b.eval(`document.activeElement.id`), "money-text");
  // Change it, then delete it: 取消 and Esc both leave it alone.
  await b.click('#money [data-act="edit-money"]');
  await p.bill({ amount: "13", category: "其他" });
  assert.match(await b.text("#money"), /没有符合筛选的记录/);
  await b.click('#money [data-act="money-clear"]');
  assert.deepEqual((await p.ledger())[1], ["2026-11-26", "其他", "豆浆, <b>油条</b>", "−13.00"], "an edit keeps its place in the day");
  await b.tap('#money [data-act="edit-money"]', "油条");
  await b.tap('#money-dialog [data-act="money-delete"]');
  assert.match(await b.text("#confirm-dialog"), /删除这一笔？[\s\S]*11月26日 周四 · 其他 −13\.00/);
  await b.tap(NO);
  await b.tap('#money-dialog [data-act="money-delete"]');
  await p.key("Escape");
  assert.deepEqual([await p.dialogOpen("confirm-dialog"), await p.dialogOpen("money-dialog"), (await p.ledger()).length], [false, true, 20]);
  await b.click('#money-dialog [data-act="money-delete"]');
  await b.click(YES);
  assert.deepEqual([await p.dialogOpen("money-dialog"), (await p.ledger()).length], [false, 19]);
  // The months, the journal of the day and the stats agree.
  await b.click("#money summary", "近 6 个月");
  assert.match(await b.text("#money table"), /2026年11月[\s\S]*3,721\.00[\s\S]*9,142\.60/);
  await b.click("#money button", "‹");
  assert.equal((await p.ledger()).every((r) => r[0].startsWith("2026-10")), true);
  await b.click("#money button", "本月");
  await p.more("日历");
  assert.match(await b.text('#calendar .jmod[data-mid="money"]'), /支出 24\.50/);
  await p.more("统计");
  assert.match(await b.text('#stats [data-mid="money"]'), /3,721\.00[\s\S]*19 笔/);
  // Offline, after a reload, the rows are still there.
  await b.wait(`document.documentElement.dataset.sw === "ready"`, 10000);
  await b.open(`index.html?now=${NOW}`);
  await b.offline(true);
  await b.open(`index.html?now=${NOW}`);
  await p.more("账本");
  assert.equal((await p.ledger()).length, 19);
  await b.offline(false);

  // ---------------- the calendar file
  await p.more("设置");
  await b.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads });
  await b.click('#settings [data-act="export-ics"]');
  for (let i = 0; i < 30 && !readdirSync(downloads).includes("reminders.ics"); i += 1) await new Promise((r) => setTimeout(r, 100));
  const ics = readFileSync(join(downloads, "reminders.ics"), "utf8").replace(/\r\n /g, "");
  assert.deepEqual([...ics.matchAll(/DTSTART:(\S+)/g)].map((m) => m[1]).sort(), ["20261126T193000", "20261126T203000", "20261126T213000", "20261126T221500"]);
  assert.doesNotMatch(ics, /油条|豆浆|分钟/);
  assert.match(await b.text("#set-msg"), /已生成 reminders\.ics，里面有 4 条重复提醒/);

  // ---------------- clearing asks, and says how much would go
  const waiting = () => b.eval(`JSON.parse(localStorage.getItem("lifesci.demo.queue.v1") || "[]").length`);
  const count = await waiting();
  await b.click('#settings [data-act="clear-queue"]');
  assert.match(await b.text("#confirm-dialog"), new RegExp(`清空 ${count} 条演示记录？`));
  await b.click(NO);
  assert.equal(await waiting(), count);
  await b.click('#settings [data-act="clear-queue"]');
  await b.click(YES);
  assert.equal(await waiting(), 0);
  await b.click('#settings [data-act="clear-queue"]');
  assert.equal(await p.dialogOpen("confirm-dialog"), false, "nothing to lose, nothing to ask");
  await p.more("账本");
  assert.deepEqual(await p.ledger(), before);

  assert.ok(!b.requests.some((url) => url.includes("api.github.com")), "the demo stays on the device");
  assert.deepEqual(b.errors.filter((e) => !e.includes("net::ERR_INTERNET_DISCONNECTED")), []);
});

it("换时区：同一份记录在上海和纽约看，统计和手记一样", async (t) => {
  const b = await start({ port: 8782, debug: 9352 });
  t.after(() => b.close());
  const p = helpers(b);
  const read = async (zone) => {
    await b.send("Emulation.setTimezoneOverride", { timezoneId: zone });
    await b.open(`index.html?now=${NOW}`);
    assert.deepEqual(b.errors, [], `opening the page in ${zone}`);
    await p.more("统计");
    await b.click("#stats button", "月");
    const stats = await b.text("#stats");
    await p.more("日历");
    await b.click('#calendar [data-date="2026-11-24"]');
    const journal = await b.text("#calendar");
    await b.eval("sessionStorage.clear()");
    return { stats, journal, offset: await b.eval("new Date(2026, 10, 26).getTimezoneOffset()") };
  };
  const shanghai = await read("Asia/Shanghai");
  const newYork = await read("America/New_York");
  assert.deepEqual([shanghai.offset, newYork.offset], [-480, 300]);
  assert.match(shanghai.journal, /发生 20:40 · 录入 21:05[\s\S]*按时/);
  assert.equal(newYork.stats, shanghai.stats);
  assert.equal(newYork.journal, shanghai.journal);
  assert.deepEqual(b.errors, []);
});

it("连着仓库：规则、答案和账目读得到、写得回，跨年改日期也只有一笔", async (t) => {
  const b = await start({ port: 8783, debug: 9353 });
  t.after(() => b.close());
  const p = helpers(b);
  const files = new Map([
    // No out/state.json on purpose: rules and the ledger must not depend on it.
    ["out/rules.json", JSON.stringify({ updated: "2027-01-02", count: 2, items: [
      { id: "tidy", title: "收桌面", rule: "收工前清空。", ask: "桌面清空了吗？", conditional: false, action: "明天早五分钟收。", reflection: "reflections/x.md", mottos: [], tracked_by: "" },
      { id: "ask_first", title: "先问再做", rule: "", ask: "动手前问清楚了吗？", conditional: true, action: "", reflection: "", mottos: [], tracked_by: "" },
    ], tags: [{ id: "rushed", label: "赶时间", action: "把截止时间写在最上面。", reflection: "", mottos: [] }] })],
    ["data/checks/2027.csv", "date,rule_id,kept,tag,src,id\n2027-01-01,tidy,n,rushed,app,chk-old-1\n"],
    // A workout corrected once: ten minutes, no, twenty.
    ["data/v2/2027.jsonl", [["workout-1", 10, "08:00"], ["workout-2", 20, "09:00"]].map(([id, minutes, hm]) => `${JSON.stringify({ v: 2, type: "entry", id, mid: "exercise", date: "2027-01-01",
      at: "2027-01-01T08:00:00+08:00", rec: `2027-01-01T${hm}:00+08:00`, src: "app", graceMin: 0, values: { minutes }, ...(id === "workout-2" ? { replaces: "workout-1", rec0: "2027-01-01T08:00:00+08:00" } : {}) })}\n`).join("")],
    ["data/v2/money-2026.jsonl", `${JSON.stringify({ v: 2, type: "money", mid: "money", id: "money-old-1", tid: "bill-old-1", rev: 1, date: "2026-12-31", rec: "2026-12-31T22:00:00+08:00", src: "app", kind: "out", amount: "88.00", category: "餐饮", note: "跨年饭", deleted: false })}\n`],
  ]);
  const commits = [];
  let hold = null;                                 // while set, reads wait for it
  const sha = (text) => `s${text.length}-${[...text].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)}`;
  await b.fakeGitHub(async (req) => {
    const m = new URL(req.url).pathname.match(/\/contents\/(.+)$/);
    const path = m && decodeURIComponent(m[1]);
    if (hold) await hold;
    if (req.method === "GET") return files.has(path) ? { json: { encoding: "base64", content: Buffer.from(files.get(path)).toString("base64"), sha: sha(files.get(path)) } } : { status: 404, json: {} };
    const body = JSON.parse(req.postData);
    if ((files.has(path) ? sha(files.get(path)) : undefined) !== body.sha) return { status: 409, json: {} };
    files.set(path, Buffer.from(body.content, "base64").toString("utf8"));
    commits.push(body.message);
    return { json: { content: {} } };
  });
  await b.send("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const offset = new Date(2027, 0, 2, 10, 0).getTime() - Date.now();
    window.Date = class extends Date {
      static now() { return super.now() + offset; }
      constructor(...args) { super(...(args.length ? args : [Date.now()])); }
    };
  }` });
  const settled = () => b.wait('document.getElementById("sync-chip").hidden && document.querySelector("#sync-h").parentElement.textContent.includes("已同步")');
  const lines = (path) => (files.get(path) || "").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l));
  await b.open("index.html");
  await b.eval(`localStorage.setItem("lifesci.settings.v1", JSON.stringify({ owner: "someone", repo: "ledger", branch: "main", statePath: "out/state.json" })); localStorage.setItem("lifesci.token.v1", "fake-token-for-tests")`);
  await b.open("index.html");
  await settled();

  await p.tab("今日");
  assert.match(await b.text('#today [data-act="home-rules"]'), /2 条没记/, "the rules came from the repository, not from the demo");
  await b.click('#today [data-act="home-rules"]');
  await b.click("#rules summary", "过去 28 天");
  assert.match(await b.text("#rules table"), /收桌面\s*做到了\s*0\s*没做到\s*1|收桌面\s+0\s+1\s+27/);
  await b.click('#rules [data-rule="tidy"] summary', "没做到");
  await b.choose('#rules [data-rule="tidy"]', "选个原因", "赶时间");
  await b.click('#rules [data-act="rule-tidy-n"]');
  await settled();
  await b.click('#rules [data-act="rule-ask_first-na"]');
  await settled();
  assert.match(files.get("data/checks/2027.csv"), /\n2027-01-02,tidy,n,rushed,app,[\w-]+\n2027-01-02,ask_first,na,,app,[\w-]+\n$/);
  assert.match(await p.rule("tidy"), /没做到（赶时间）[\s\S]*把截止时间写在最上面/);

  await p.more("账本");
  assert.deepEqual(await p.ledger(), []);
  await b.click("#money button", "‹");
  assert.deepEqual(await p.ledger(), [["2026-12-31", "餐饮", "跨年饭", "−88.00"]]);
  // The dinner was after midnight: the entry leaves the 2026 file and starts in the 2027 one.
  await b.click('#money [data-act="edit-money"]');
  await p.bill({ date: "2027-01-01", amount: "90" });
  await settled();
  assert.deepEqual(await p.ledger(), []);
  await b.click("#money button", "本月");
  assert.deepEqual(await p.ledger(), [["2027-01-01", "餐饮", "跨年饭", "−90.00"]]);
  assert.deepEqual(lines("data/v2/money-2026.jsonl").map((r) => [r.tid, r.rev, r.deleted]), [["bill-old-1", 1, false], ["bill-old-1", 2, true]]);
  assert.deepEqual(lines("data/v2/money-2027.jsonl").map((r) => [r.tid, r.rev, r.deleted, r.amount, r.rec0]), [["bill-old-1", 3, false, "90.00", "2026-12-31T22:00:00+08:00"]]);

  // Deleting an entry that was corrected takes every version with it. Taking back a correction still waiting does not.
  const workouts = () => b.text('#calendar .jmod[data-mid="exercise"]');
  await p.more("日历");
  await b.click('#calendar [data-date="2027-01-01"]');
  assert.match(await workouts(), /20 分钟/);
  await b.click('#calendar .jmod[data-mid="exercise"] [data-act="undo"]');
  assert.match(await b.text("#confirm-dialog"), /删除这条记录？/);
  await b.click(YES);
  await settled();
  assert.deepEqual(lines("data/v2/2027.jsonl").filter((r) => r.type === "void").map((r) => r.target).sort(), ["workout-1", "workout-2"]);
  assert.doesNotMatch(await workouts(), /10 分钟|20 分钟 ·/, "the version before the correction does not come back");

  // Offline: written on the phone, kept through a reload, sent once when the network is back.
  await b.wait(`document.documentElement.dataset.sw === "ready"`, 10000);
  await b.open("index.html");
  await settled();
  await b.offline(true);
  await b.eval(`window.dispatchEvent(new Event("offline"))`);
  await p.more("账本");
  await b.click('#money [data-act="new-money"]');
  await p.bill({ amount: "6", category: "交通", note: "秘密地点" });
  await b.open("index.html");
  await p.more("账本");
  assert.deepEqual((await p.ledger()).map((r) => r[3]), ["−6.00", "−90.00"]);
  await p.tab("今日");
  assert.match(await b.text('#today [data-act="home-rules"]'), /都记了/, "rules and answers come from the cache");
  await p.more("设置");
  await b.click('#settings [data-act="clear-queue"]');
  assert.match(await b.text("#confirm-dialog"), /清空 1 条待同步记录？[\s\S]*找不回来/);
  await b.click(NO);
  await b.offline(false);
  await b.eval(`window.dispatchEvent(new Event("online"))`);
  await settled();
  assert.deepEqual(lines("data/v2/money-2027.jsonl").map((r) => r.amount), ["90.00", "6.00"]);
  assert.ok(commits.length >= 5 && commits.every((c) => /^app: (checks (tidy n|ask_first na)|v2 money|v2 void \(\+1\))$/.test(c)), commits.join(" | "));
  const keys = await b.eval(`Object.keys(localStorage)`);
  assert.ok(keys.includes("lifesci.rules.v1"));
  // Clearing the token clears what was read with it, and an answer still on its way is dropped when it arrives.
  let release;
  hold = new Promise((done) => { release = done; });
  await b.click('#settings [data-act="sync-now"]');
  await b.click('#settings [data-act="clear-token"]');
  release();
  await b.eval("new Promise((done) => setTimeout(done, 600))");
  const left = await b.eval(`Object.keys(localStorage)`);
  assert.deepEqual(left.filter((k) => ["lifesci.token.v1", "lifesci.rules.v1", "lifesci.v2.cache.v1", "lifesci.mottos.v1", "lifesci.state.v1"].includes(k)), []);
  await p.more("规则");
  assert.match(await b.text("#rules"), /上午两杯水（示例）/, "back to the demo rules");
  assert.doesNotMatch(await b.text("#rules"), /先问再做/);
  assert.deepEqual(b.errors.filter((e) => !/net::ERR_INTERNET_DISCONNECTED|Failed to load resource/.test(e)), []);
});
});
