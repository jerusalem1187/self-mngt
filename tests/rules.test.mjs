// Rule check-ins on the device: reading out/rules.json, the answers of a day, the 28-day board.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildIndex, addDays, BUILTIN } from "../core.js";
import { Queue, SyncError, flush, validateRow } from "../sync.js";
import { Store, readRemote } from "../store2.js";
import { parseRules, rulesModel, rulesOfState } from "../rules.js";

const today = "2026-12-14";
const back = (i) => addDays(today, -i);
const FILE = { updated: today, count: 3, items: [
  { id: "walk", title: "每天动", rule: "做到当天目标。", ask: "动够了吗？", conditional: false, action: "明早先走十分钟。", reflection: "reflections/a.md", mottos: [3], tracked_by: "exercise" },
  { id: "water", title: "喝水", rule: "中午前两杯。", ask: "喝了吗？", conditional: false, action: "今晚装满杯子。", reflection: "", mottos: [], tracked_by: "" },
  { id: "wait", title: "等一晚", rule: "大件隔天再买。", ask: "等了吗？", conditional: true, action: "关掉免密支付。", reflection: "", mottos: [], tracked_by: "" },
], tags: [{ id: "rushed", label: "赶时间", action: "提前十五分钟。", reflection: "", mottos: [] }] };
let n = 0;
const row = (rule_id, date, kept, tag = "") => { n += 1; return { date, rule_id, kept, tag, src: "app", id: `chk-${n}` }; };
const workout = (date, minutes) => { n += 1; return { v: 2, type: "entry", id: `ex-${String(n).padStart(4, "0")}`, mid: "exercise", date, at: `${date}T09:00:00+08:00`, rec: `${date}T09:01:00+08:00`, values: { minutes } }; };
const model = (rows, records = [], rules = parseRules(FILE)) => rulesModel(rules, rows, { ix: buildIndex(records, [], { today }), today });

class Memory extends Map {
  getItem(key) { return this.get(key) ?? null; }
  setItem(key, value) { this.set(key, value); }
  removeItem(key) { this.delete(key); }
}

test("out/rules.json：坏文件返回空，坏的一条只丢那一条", () => {
  for (const bad of [null, undefined, 3, [], {}, { items: {} }]) assert.equal(parseRules(bad), null);
  const r = parseRules({ items: [...FILE.items, { id: "Bad Id", ask: "?" }, { id: "no_question", ask: " " }, { ask: "没有编号？" }, { id: null, ask: "?" }, null], tags: [...FILE.tags, { id: "bad,tag", label: "x" }, { label: "没有编号" }, { id: "plain" }] });
  assert.deepEqual(r.items.map((x) => x.id), ["walk", "water", "wait"]);
  assert.deepEqual(r.tags.map((t) => [t.id, t.label]), [["rushed", "赶时间"], ["plain", "plain"]]);
  assert.deepEqual(parseRules({ items: [] }), { updated: "", items: [], tags: [] }, "a repository may have no rules yet");
  // What the parser lets through, the ledger can store.
  for (const rule of r.items) for (const tag of r.tags) assert.equal(validateRow("checks", { ...row(rule.id, today, "n", tag.id) }), null);
});

test("没有 out/rules.json 时，沿用状态文件里的规则", () => {
  const state = { rules: { due: [{ id: "old", ask: "旧规则？", conditional: true, action: "做法", reflection: "r.md", answered: null }], tags: { fuzzy: { action: "a", reflection: "" } } } };
  const r = rulesOfState(state);
  assert.deepEqual([r.items[0].id, r.items[0].conditional, r.tags[0].id, r.tags[0].label], ["old", true, "fuzzy", "fuzzy"]);
  assert.deepEqual(rulesOfState(null).items, []);
  assert.deepEqual(rulesOfState({ rules: { due: [], tags: {} } }).items, []);
});

test("今天：做到、没做到、不适用，后答的算数；还剩几条没记", () => {
  assert.equal(model([]).left, 2, "the rule judged from 锻炼 is not asked");
  const m = model([row("water", today, "y"), row("water", today, "n", "rushed"), row("wait", today, "na")]);
  assert.deepEqual(m.due.map((r) => [r.id, r.auto, r.answered, r.tag]), [["walk", true, null, ""], ["water", false, "n", "rushed"], ["wait", false, "na", ""]]);
  assert.equal(m.left, 0);
  assert.equal(model([row("water", back(1), "y")]).left, 2, "yesterday's answer is not today's");
  assert.equal(model([row("gone", today, "n")]).last_break, null, "a rule that was taken off the list leaves no trace");
});

test("由模块判断的规则：做到最低档就是做到，休息日不适用，没记就是没做到", () => {
  const rest = { v: 2, type: "exception", id: "exc-0001", mid: "exercise", kind: "rest", date: back(2), rec: `${back(2)}T08:00:00+08:00` };
  const m = model([row("walk", back(1), "n")], [workout(back(4), 20), workout(back(1), 10), rest]);
  // 20 done | missed | rest | 10 is enough after a miss | today open
  assert.deepEqual([m.board[0].kept, m.board[0].broke, m.board[0].neutral], [2, 1, 25], "a hand-written answer cannot contradict the workouts");
  assert.equal(m.due[0].answered, null);
  assert.equal(model([], [workout(today, 20)]).due[0].answered, "y");
  // The module was archived, or is counted per week: there is no daily verdict, so the question comes back.
  const ex = BUILTIN.find((b) => b.mid === "exercise");
  const as = (def) => model([], [{ v: 2, type: "module", id: "mod-0001", mid: "exercise", date: back(9), from: back(9), rec: `${back(9)}T08:00:00+08:00`, def: { ...ex, ...def } }]).due[0].auto;
  assert.deepEqual([as({}), as({ status: "paused" }), as({ status: "archived" }), as({ schedule: { kind: "weekly_n", n: 3 } })], [true, true, false, false]);
  assert.equal(model([], [], parseRules({ items: [{ ...FILE.items[0], tracked_by: "no_such_module" }] })).due[0].auto, false);
});

test("28 天：不含今天，没记的不算没做到，七天内两次没做到要换办法", () => {
  const m = model([row("water", back(29), "n"), row("water", back(28), "y"), row("water", back(9), "n"), row("water", back(7), "n"), row("water", back(1), "n"), row("water", today, "n"), row("wait", back(3), "na")]);
  const [, water, wait] = m.board;
  assert.deepEqual([water.kept, water.broke, water.neutral, water.flag], [1, 3, 24, true]);
  assert.deepEqual([wait.kept, wait.broke, wait.neutral, wait.flag], [0, 0, 28, false]);
  assert.equal(model([row("water", back(8), "n"), row("water", back(1), "n")]).board[1].flag, false, "eight days ago is outside the week");
});

test("最近一次没做到：先给当时选的原因的做法，没选原因就给规则自己的", () => {
  const m = model([row("water", back(3), "n"), row("wait", back(2), "n", "rushed"), row("water", back(2), "y")]);
  assert.deepEqual([m.last_break.rule, m.last_break.date, m.last_break.tag, m.last_break.action], ["等一晚", back(2), "rushed", "提前十五分钟。"]);
  assert.equal(model([row("water", back(3), "n")]).last_break.action, "今晚装满杯子。");
  assert.equal(model([row("water", back(3), "n", "deleted_tag")]).last_break.action, "今晚装满杯子。");
  assert.equal(model([row("water", back(3), "n"), row("water", back(3), "y")]).last_break, null, "the answer was changed");
});

test("答案写进 data/checks，读回来一致；离线改口以后来的为准", async () => {
  const files = new Map([["data/checks/2026.csv", `date,rule_id,kept,tag,src,id\n${back(1)},water,y,,cli,\nbroken line\n${back(1)},wait,maybe,,app,bad-row\n`]]);
  let lose = true;
  const gh = {
    async getFile(path) { return files.has(path) ? { exists: true, text: files.get(path), sha: "s" } : { exists: false, text: "", sha: null }; },
    async putFile(path, text) { files.set(path, text); if (lose) { lose = false; throw new SyncError("network", "response lost"); } },
  };
  const storage = new Memory();
  const queue = new Queue(storage);
  const store = new Store(storage, "live", queue);
  const answered = () => rulesModel(parseRules(FILE), store.checks(), { ix: store.index(4, today), today }).due.find((r) => r.id === "water").answered;
  const load = async () => { const r = await readRemote(gh, 2026, 2026); store.setBase(r.records, r.legacy, r.checks); return r; };
  assert.deepEqual((await load()).checks.map((r) => [r.rule_id, r.kept]), [["water", "y"]], "broken rows are skipped, a row without an id is kept");
  queue.add("checks", row("water", today, "y"));
  assert.equal((await flush(gh, queue, { sleep: async () => {} })).error, "network");
  assert.equal((await flush(gh, queue, { sleep: async () => {} })).skipped, 1);
  queue.add("checks", row("water", today, "n", "rushed"));       // changed while the first answer is not read back yet
  assert.equal(answered(), "n");
  await load();                                                   // the file still ends with the first answer
  assert.equal(answered(), "n");
  await flush(gh, queue, { sleep: async () => {} });
  await load();
  assert.equal(answered(), "n");
  assert.equal(queue.recent().length, 0, "everything was read back");
  assert.equal(files.get("data/checks/2026.csv").split("\n").filter((l) => l.startsWith(today)).length, 2);
  assert.equal(new Store(storage, "live", queue).checks().length, 3, "the cache serves the next offline start");
});

test("示例规则：和真实文件同一格式，最多五条，写明是示例", () => {
  const raw = JSON.parse(readFileSync(new URL("../demo-rules.json", import.meta.url), "utf8"));
  const r = parseRules(raw);
  assert.equal(raw.sample, true);
  assert.equal(r.items.length, raw.items.length);
  assert.ok(r.items.length <= 5 && r.items.every((x) => x.title.includes("示例")));
  assert.equal(r.tags.length, raw.tags.length);
  const demo = JSON.parse(readFileSync(new URL("../demo-v2.json", import.meta.url), "utf8"));
  for (const c of demo.checks) assert.ok(validateRow("checks", c) === null && r.items.some((x) => x.id === c.rule_id) && (!c.tag || r.tags.some((t) => t.id === c.tag)), JSON.stringify(c));
});
