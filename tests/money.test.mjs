// The ledger (账本): amounts, revisions, filters, totals, and the way to the repository and back.
import test from "node:test";
import assert from "node:assert/strict";
import { buildIndex, latestDef } from "../core.js";
import { Queue, V2, SyncError, commitMessage, flush, ledgerPath, validateRecord } from "../sync.js";
import { Store, readRemote } from "../store2.js";
import * as M from "../money.js";

let n = 0;
const bill = (date, kind, amount, category, note = "", over = {}) => {
  n += 1;
  return { v: 2, type: "money", mid: "money", id: `money-${n}`, tid: `bill-${n}`, rev: 1, date, rec: `${date}T21:00:00+08:00`, src: "app", kind, amount, category, note, deleted: false, ...over };
};
const next = (r, over) => { n += 1; return { ...r, id: `money-${n}`, rev: r.rev + 1, rec0: r.rec0 || r.rec, ...over }; };

class Memory extends Map {
  getItem(key) { return this.get(key) ?? null; }
  setItem(key, value) { this.set(key, value); }
  removeItem(key) { this.delete(key); }
}

test("金额：两位小数的文字，全角、逗号和货币符号都认", () => {
  for (const [typed, stored] of [["35.5", "35.50"], ["35", "35.00"], ["0.01", "0.01"], [".5", "0.50"], ["12.", "12.00"], ["1,234.5", "1234.50"], ["1，234，567", "1234567.00"], ["¥ 20", "20.00"], ["２０．５", "20.50"],
    ["20元", "20.00"], [" ￥1,234.50 元 ", "1234.50"], ["12。5", "12.50"], ["007", "7.00"], ["999999999.99", "999999999.99"]]) assert.equal(M.parseAmount(typed), stored, typed);
  for (const bad of ["", " ", "0", "0.00", "-5", "+5", "12,5", "35,50", "0,99", "1,23", "1,2345", ",5", "12 5", "1.234", "1.2.3", "abc", "1e3", "12a", "Infinity", "1000000000", null, undefined]) assert.equal(M.parseAmount(bad), null, String(bad));
});

test("合计用分来加：0.1 + 0.2 就是 0.30，一万笔也不差一分", () => {
  const list = [bill("2026-11-01", "out", "0.10", "餐饮"), bill("2026-11-01", "out", "0.20", "餐饮")];
  assert.equal(M.yuan(M.summarize(list).out), "0.30");
  assert.equal(M.summarize(Array.from({ length: 10000 }, () => list[0])).out, 100000);
  assert.deepEqual([123450, 5, 0, -100, 123456789012].map(M.yuan), ["1,234.50", "0.05", "0.00", "−1.00", "1,234,567,890.12"]);
  assert.deepEqual([bill("2026-11-01", "out", "1234.50", "餐饮"), bill("2026-11-01", "in", "9", "报销")].map(M.signed), ["−1,234.50", "＋9.00"]);
  assert.deepEqual([0, 0.004, 0.005, 0.5, 0.994, 0.9953, 1].map(M.percent), ["0%", "<1%", "1%", "50%", "99%", ">99%", "100%"]);
});

test("每次修改都是完整的一版：读的顺序不影响结果，删除连旧版一起收掉", () => {
  const first = bill("2026-11-03", "out", "35.00", "餐饮", "午饭");
  const fixed = next(first, { amount: "36.00" });
  const moved = next(fixed, { date: "2026-11-02", kind: "in", category: "报销" });
  for (const order of [[first, fixed, moved], [moved, first, fixed], [fixed, moved, first, fixed]]) assert.deepEqual(M.moneyList(buildIndex(order)), [moved]);
  assert.deepEqual(M.moneyList(buildIndex([next(moved, { deleted: true }), moved, fixed, first])), []);
  // Two phones changed it offline: the later instant wins on both, though its text reads smaller.
  const here = next(first, { amount: "1.00", rec: "2026-11-03T21:30:00+08:00" });
  const there = next(first, { amount: "2.00", rec: "2026-11-03T09:00:00-05:00" });
  for (const order of [[here, there], [there, here]]) assert.equal(M.moneyList(buildIndex([first, ...order]))[0].amount, "2.00");
});

test("改到另一年：每个年份的文件单独看都对，合起来只有一笔，两台手机同时改也一样", () => {
  const old = bill("2026-12-31", "out", "88.00", "餐饮", "跨年饭");
  const gone = next(old, { deleted: true });                    // what saveMoney in app.js writes for a move:
  const moved = next(old, { rev: 3, date: "2027-01-01" });      // the end of it in one file, the next version in the other
  const ids = (...rows) => M.moneyList(buildIndex(rows)).map((r) => r.id);
  assert.deepEqual([old, gone, moved].map((r) => ledgerPath(V2, r.date, r)), ["data/v2/money-2026.jsonl", "data/v2/money-2026.jsonl", "data/v2/money-2027.jsonl"]);
  assert.deepEqual([ids(old, gone), ids(moved), ids(old, gone, moved), ids(moved, gone, old)], [[], [moved.id], [moved.id], [moved.id]]);
  const elsewhere = next(old, { amount: "90.00", rec: "2027-01-01T23:00:00+08:00" });
  assert.deepEqual([ids(old, gone, elsewhere, moved), ids(elsewhere, moved, old, gone)], [[moved.id], [moved.id]]);
});

test("清单：新的一天在前，同一天后记的在前；改金额不改位置", () => {
  const at = (hm) => ({ rec: `2026-11-03T${hm}:00+08:00` });
  const a = bill("2026-11-03", "out", "1.00", "餐饮", "早", at("08:00"));
  const b = bill("2026-11-03", "out", "2.00", "餐饮", "午", at("12:00"));
  const c = bill("2026-11-04", "out", "3.00", "餐饮");
  const edited = next(a, { amount: "9.00", ...at("22:00") });
  assert.deepEqual(M.moneyList(buildIndex([a, b, c])).map((r) => r.id), [c.id, b.id, a.id]);
  assert.deepEqual(M.moneyList(buildIndex([a, b, c, edited])).map((r) => r.id), [c.id, b.id, edited.id]);
  // Typed within the same second: the later one is on top, whatever its random id.
  const quick = ["zz-first", "aa-second", "mm-third"].map((tid) => bill("2026-11-05", "out", "5.00", "餐饮", "", { tid }));
  assert.deepEqual(M.moneyList(buildIndex(quick)).map((r) => r.tid), ["mm-third", "aa-second", "zz-first"]);
});

test("筛选与汇总：按月、类型、分类和文字；占比按各自的合计算", () => {
  const list = [bill("2026-11-30", "out", "80.00", "餐饮", "和同事 Lunch"), bill("2026-11-02", "out", "20.00", "交通", "地铁"), bill("2026-11-10", "in", "500.00", "工资"),
    bill("2026-10-31", "out", "40.00", "餐饮"), bill("2026-12-01", "out", "7.00", "其他"), bill("2026-11-15", "in", "100.00", "其他", "二手")];
  const nov = M.filterMoney(list, { month: "2026-11" });
  const sum = M.summarize(nov);
  assert.deepEqual([sum.count, M.yuan(sum.out), M.yuan(sum.in), M.yuan(sum.net)], [4, "100.00", "600.00", "500.00"]);
  assert.deepEqual(sum.categories.map((g) => [g.kind, g.category, g.cents, g.count, Math.round(g.share * 100)]),
    [["out", "餐饮", 8000, 1, 80], ["out", "交通", 2000, 1, 20], ["in", "工资", 50000, 1, 83], ["in", "其他", 10000, 1, 17]]);
  const ids = (f) => M.filterMoney(list, f).length;
  assert.deepEqual([ids({}), ids({ kind: "in" }), ids({ category: "其他" }), ids({ kind: "out", category: "其他" }), ids({ text: "lunch" }), ids({ text: "ＬＵＮＣＨ 餐饮" }), ids({ text: "lunch 地铁" }), ids({ from: "2026-11-30", to: "2026-11-30" })],
    [6, 2, 2, 1, 1, 1, 0, 1]);
  assert.deepEqual(M.monthTotals(list, "2027-01", 4).map((m) => [m.month, m.out, m.in, m.count]), [["2026-10", 4000, 0, 1], ["2026-11", 10000, 60000, 4], ["2026-12", 700, 0, 1], ["2027-01", 0, 0, 0]]);
  assert.deepEqual(M.summarize([]), { out: 0, in: 0, net: 0, count: 0, categories: [] });
});

test("分类：模块里改了清单，旧分类仍能筛到", () => {
  const list = [bill("2026-11-02", "out", "20.00", "宠物")];
  const plain = buildIndex(list);
  assert.deepEqual(M.categoriesOf(plain, "out", list), [...latestDef(plain, "money").categories.out, "宠物"]);
  assert.ok(!M.categoriesOf(plain, "in", list).includes("宠物"));
  const def = { ...latestDef(plain, "money"), categories: { out: ["吃饭"], in: ["工资"] } };
  const ix = buildIndex([...list, { v: 2, type: "module", id: "mod-000001", mid: "money", date: "2026-11-01", from: "2026-11-01", rec: "2026-11-01T08:00:00+08:00", def }]);
  assert.deepEqual([M.categoriesOf(ix, "out"), M.categoriesOf(ix, "out", list)], [["吃饭"], ["吃饭", "宠物"]]);
  // A definition that says nothing about categories still leaves something to choose from.
  const bare = buildIndex([{ v: 2, type: "module", id: "mod-000002", mid: "money", date: "2026-11-01", from: "2026-11-01", rec: "2026-11-01T08:00:00+08:00", def: { template: "custom", name: "Money", status: "active" } }]);
  assert.deepEqual(M.categoriesOf(bare, "in"), latestDef(plain, "money").categories.in);
});

test("存之前说清楚哪里不对；坏的一版进不了队列，也盖不掉好的", () => {
  const good = { kind: "out", amount: "35.5", category: "餐饮", date: "2026-11-03" };
  assert.equal(M.moneyProblem(good, "2026-11-03"), "");
  for (const [bad, says] of [[{ kind: "" }, /支出或收入/], [{ amount: "1.234" }, /金额/], [{ category: "" }, /分类/], [{ date: "" }, /日期/], [{ date: "2026-11-04" }, /不能晚于今天/], [{ date: "2025-12-31" }, /不能早于 2026-01-01/]]) assert.match(M.moneyProblem({ ...good, ...bad }, "2026-11-03"), says);
  const row = bill("2026-11-03", "out", "35.50", "餐饮");
  assert.equal(validateRecord(row), null);
  const queue = new Queue(new Memory());
  for (const bad of [{ amount: 35.5 }, { amount: "35.505" }, { amount: "0.00" }, { amount: "-1.00" }, { kind: "transfer" }, { category: " " }, { category: "x".repeat(21) }, { note: null }, { mid: "todo" }, { tid: "" },
    { rev: 0 }, { rev: 1.5 }, { deleted: 0 }, { rec: "yesterday" }, { date: "2026-02-30" }, { date: "2025-12-31" }]) {
    const broken = next(row, bad);
    assert.ok(validateRecord(broken), JSON.stringify(bad));
    assert.throws(() => queue.add(V2, broken), SyncError);
    assert.deepEqual(M.moneyList(buildIndex([row, broken])), [row]);
  }
  assert.equal(queue.all().length, 0);
});

test("同步：按年分文件，提交信息不带金额和文字，丢了回应再试也只有一条", async () => {
  const files = new Map();
  const messages = [];
  let lose = true;
  const gh = {
    async getFile(path) { return files.has(path) ? { exists: true, text: files.get(path), sha: "s" } : { exists: false, text: "", sha: null }; },
    async putFile(path, text, sha, message) {
      files.set(path, text);
      messages.push(message);
      if (lose) { lose = false; throw new SyncError("network", "response lost"); }
    },
  };
  const storage = new Memory();
  const queue = new Queue(storage);
  const old = bill("2026-12-31", "out", "88.00", "餐饮", "跨年饭，含逗号, \"引号\"\n和换行");
  const fresh = bill("2027-01-01", "in", "6.66", "其他", "红包");
  assert.deepEqual([ledgerPath(V2, old.date, old), ledgerPath(V2, fresh.date, fresh)], ["data/v2/money-2026.jsonl", "data/v2/money-2027.jsonl"]);
  queue.add(V2, old);
  queue.add(V2, fresh);
  assert.equal((await flush(gh, queue, { sleep: async () => {} })).error, "network");
  assert.equal(queue.all().length, 2, "nothing leaves the queue before the answer arrives");
  const again = await flush(gh, queue, { sleep: async () => {} });
  assert.deepEqual([again.sent, again.skipped, again.failed], [1, 1, 0]);
  assert.deepEqual([...files.keys()].sort(), ["data/v2/money-2026.jsonl", "data/v2/money-2027.jsonl"]);
  assert.equal(files.get("data/v2/money-2026.jsonl").trim().split("\n").length, 1);
  for (const m of [...messages, commitMessage(V2, [old, fresh])]) assert.doesNotMatch(m, /88|6\.66|餐饮|红包|饭|其他/, "the commit history must not tell what was bought");
  // Read back: the same list from the files, from the cache after a restart, and nothing left waiting.
  const store = new Store(storage, "live", queue);
  const remote = await readRemote(gh, 2026, 2027);
  assert.deepEqual(M.moneyList(buildIndex(remote.records)), [fresh, old]);
  store.setBase(remote.records, remote.legacy, remote.checks);
  assert.equal(queue.recent().length, 0);
  assert.deepEqual(M.moneyList(new Store(storage, "live", queue).index(4)), [fresh, old]);
});
