// Logic tests for core.js and the V2 parts of sync.js. They hold in every time zone; CI runs them in two:
//   TZ=Asia/Shanghai node --test tests/*.test.mjs
//   TZ=America/New_York node --test tests/*.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../core.js";
import { V2, Queue, appendJsonl, parseJsonl, flush, localOverlay, validateRecord, ledgerPath, commitMessage, SyncError, appendRows } from "../sync.js";
import { Store, KEYS } from "../store2.js";

let n = 0;
const id = () => `t-${String(++n).padStart(6, "0")}`;
const ts = (date, hm) => `${date}T${hm}:00+08:00`;
/** The same clock time as the two kinds of "now": a timestamp that carries its offset, and a Date on this device. */
const clocks = (date, hm) => [ts(date, hm), C.atMinute(date, C.parseHM(hm))];
const mod = (mid, from, def) => ({ v: 2, type: "module", id: id(), mid, date: from, from, rec: ts(from, "06:00"), def });
const entry = (mid, date, at, values, extra = {}) => ({ v: 2, type: "entry", id: id(), mid, date, at, rec: extra.rec || at, values, ...extra });
const exc = (mid, date, kind, extra = {}) => ({ v: 2, type: "exception", id: id(), mid, date, kind, rec: ts(date, "06:00"), ...extra });

class Mem { constructor() { this.m = new Map(); } getItem(k) { return this.m.has(k) ? this.m.get(k) : null; } setItem(k, v) { this.m.set(k, String(v)); } removeItem(k) { this.m.delete(k); } }

const READING = {
  template: "custom", name: "阅读", icon: "📖", status: "active",
  fields: [{ key: "minutes", label: "时长", type: "duration", required: true }],
  schedule: { kind: "weekly_n", n: 3 }, windows: [{ s: "07:00", e: "09:00" }, { s: "21:00", e: "23:00" }], windowMode: "any",
  strict: "flex", goal: { kind: "total", field: "minutes", target: 20 }, backfill: 3,
};

// ---------------------------------------------------------------- clocks: every record is read on its own

test("时区：时间按记录自带的偏移读，不看设备在哪个时区", () => {
  assert.deepEqual([ts("2026-12-14", "20:00"), "2026-12-14T20:00:00-05:00", "2026-12-14T20:00:00.123+05:30", "2026-12-14T12:00:00Z", "2026-12-14", null].map(C.offsetOf),
    [480, -300, 330, null, null, null]);
  for (const zone of ["+08:00", "-05:00", "+05:30", "-09:30", "+14:00"]) {
    assert.deepEqual(C.localParts(`2026-12-14T20:05:59${zone}`), { date: "2026-12-14", min: 1205 }, zone);
    assert.equal(C.logicalDate(`2026-12-14T03:59:00${zone}`, 4), "2026-12-13", zone);
    assert.equal(C.logicalDate(`2026-12-14T04:00:00${zone}`, 4), "2026-12-14", zone);
    assert.equal(C.minutesFrom("2026-12-14", `2026-12-15T01:30:00${zone}`), 1530, zone);
  }
  // No offset of its own (a Date, a number, a "Z" time): the device clock.
  const d = new Date(2026, 11, 14, 3, 30);
  for (const x of [d, d.getTime(), d.toISOString()]) assert.deepEqual(C.localParts(x), { date: "2026-12-14", min: 210 });
  assert.equal(C.logicalDate(d, 4), "2026-12-13");
  assert.deepEqual(C.localParts(C.isoLocal(d)), { date: "2026-12-14", min: 210 }, "what the phone writes reads back the same");
});

test("日期：跨月、跨年和闰日照历法走，手写时漏了补零也认得", () => {
  assert.deepEqual(["2026-12-31", "2027-02-28", "2028-02-28", "2026-1-9"].map((d) => C.addDays(d, 1)), ["2027-01-01", "2027-03-01", "2028-02-29", "2026-01-10"]);
  assert.deepEqual([C.diffDays("2026-12-31", "2027-1-2"), C.weekday("2026-12-23"), C.monthEnd("2028-02-10")], [2, 3, "2028-02-29"]);
  assert.deepEqual(["2026-12-23", "2026-2-3", "2026-02-30", "", null].map(C.isIsoDate), [true, false, false, false, false]);
});

test("时区：在上海按时记的，到了纽约还是按时；夏令时也不影响", () => {
  const def = { ...READING, schedule: { kind: "daily" }, strict: "strict", windows: [{ s: "22:00", e: "23:30" }], goal: { kind: "once" } };
  const status = (d, at, rec) => C.evalDay(C.buildIndex([mod("m", d, def), entry("m", d, at, { minutes: 5 }, { rec, graceMin: 0 })]), "m", d, C.addDays(d, 1)).status;
  const d = "2026-12-14";
  assert.equal(status(d, `${d}T22:50:00+08:00`, `${d}T22:52:00+08:00`), "ontime");
  assert.equal(status(d, `${d}T22:50:00-05:00`, `${d}T22:52:00-05:00`), "ontime");
  // 23:40 is past the window on the clock it was written on, wherever it is read.
  assert.equal(status(d, `${d}T23:40:00+08:00`, `${d}T23:41:00+08:00`), "missed");
  // Typed two minutes later, after the phone switched to New York time: still two minutes later.
  assert.equal(status(d, `${d}T22:50:00+08:00`, `${d}T09:52:00-05:00`), "ontime");
  assert.equal(status(d, `${d}T22:50:00+08:00`, `${d}T11:00:00-05:00`), "missed", "an hour after the window closed is a backfill");
  // The night New York sets its clocks forward (2027-03-14) and back (2027-11-07).
  for (const [day, zone] of [["2027-03-14", "-04:00"], ["2027-11-07", "-05:00"], ["2027-03-13", "-05:00"], ["2027-11-06", "-04:00"]]) {
    assert.equal(status(day, `${day}T22:50:00${zone}`, `${day}T22:52:00${zone}`), "ontime", day);
  }
});

test("时区：哪条更新看时刻，不看文字大小", () => {
  const d = "2026-12-14";
  const early = `${d}T21:30:00+08:00`;                              // 08:30 in New York
  const later = `${d}T09:00:00-05:00`;                              // half an hour after that, though it reads smaller
  assert.ok(later < early && C.instant(later) > C.instant(early));
  const layout = (rec, order) => ({ v: 2, type: "layout", id: id(), date: d, rec, order, hidden: [] });
  const summary = (rec, text) => ({ v: 2, type: "summary", id: id(), date: d, rec, text });
  const def = (rec, name) => ({ ...mod("m", d, { ...READING, name }), rec });
  const rows = [layout(later, ["market", "exercise"]), layout(early, ["exercise", "market"]), summary(later, "后写的"), summary(early, "先写的"),
    def(later, "新"), def(early, "旧"), entry("exercise", d, later, { minutes: 7 }), entry("exercise", d, early, { minutes: 5 })];
  for (const list of [rows, rows.slice().reverse()]) {
    const ix = C.buildIndex(list);
    assert.equal(C.homeOrder(ix).ids[0], "market");
    assert.equal(ix.summaries.get(d).text, "后写的");
    assert.equal(C.latestDef(ix, "m").name, "新");
    assert.deepEqual(C.entriesOn(ix, "exercise", d).map((e) => e.values.minutes), [5, 7]);
  }
  // Equal times keep the order they were written in: the last one wins.
  assert.equal(C.buildIndex([summary(early, "一"), summary(early, "二")]).summaries.get(d).text, "二");
});

test("时区：改一条旧记录，时间仍写在它原来的时区", () => {
  assert.equal(C.stampAt("2026-12-14T20:15", ts("2026-12-14", "20:00")), "2026-12-14T20:15:00+08:00");
  assert.equal(C.stampAt("2026-12-14T20:15", "2026-12-14T20:00:00-03:30"), "2026-12-14T20:15:00-03:30");
  assert.equal(C.stampAt("2026-12-14T20:15"), C.isoLocal(new Date(2026, 11, 14, 20, 15)), "a new entry is on the device clock");
});

// ---------------------------------------------------------------- scenario 1: reading

test("阅读: weekly 3 days, morning or evening, 20 min — 10 + 10 on one day is one day met", () => {
  const d = "2026-12-14";                                       // a Monday
  const ix = C.buildIndex([
    mod("reading", "2026-12-14", READING),
    entry("reading", d, ts(d, "07:30"), { minutes: 10 }),
    entry("reading", d, ts(d, "21:30"), { minutes: 10 }),
  ]);
  const ev = C.evalDay(ix, "reading", d, d);
  assert.equal(ev.plan, "eligible");
  assert.equal(ev.progress.value, 20);
  assert.equal(ev.label, "ontime");
  const wk = C.weekProgress(ix, "reading", d, d);
  assert.deepEqual([wk.value, wk.target, wk.met], [1, 3, false]);
  // Only 10 minutes in the morning: not met.
  const ix2 = C.buildIndex([mod("reading", d, READING), entry("reading", d, ts(d, "07:30"), { minutes: 10 })]);
  assert.equal(C.evalDay(ix2, "reading", d, d).label, null);
  // Three different days meet the week; a fourth is still one week.
  const days = ["2026-12-14", "2026-12-15", "2026-12-17", "2026-12-18"];
  const ix3 = C.buildIndex([mod("reading", d, READING), ...days.map((x) => entry("reading", x, ts(x, "21:10"), { minutes: 20 }))]);
  const w3 = C.weekProgress(ix3, "reading", "2026-12-18", "2026-12-18");
  assert.deepEqual([w3.value, w3.raw, w3.met], [3, 4, true]);
  const st = C.moduleStats(ix3, "reading", "2026-12-14", "2026-12-20", "2026-12-21");
  assert.equal(st.expected, 3);
  assert.equal(st.missed, 0);
});

test("each-window mode needs both windows", () => {
  const d = "2026-12-14";
  const def = { ...READING, schedule: { kind: "daily" }, windowMode: "each", goal: { kind: "total", field: "minutes", target: 10 } };
  const ix = C.buildIndex([mod("r2", d, def), entry("r2", d, ts(d, "07:30"), { minutes: 10 })]);
  assert.equal(C.evalDay(ix, "r2", d, d).label, null);
  const ix2 = C.buildIndex([mod("r2", d, def), entry("r2", d, ts(d, "07:30"), { minutes: 10 }), entry("r2", d, ts(d, "21:30"), { minutes: 10 })]);
  assert.equal(C.evalDay(ix2, "r2", d, d).label, "ontime");
});

test("weekly_n: a short week is a shortfall in the stats, not a miss on every day", () => {
  const ix = C.buildIndex([mod("reading", "2026-12-14", READING), entry("reading", "2026-12-15", ts("2026-12-15", "07:10"), { minutes: 30 })]);
  const st = C.moduleStats(ix, "reading", "2026-12-14", "2026-12-20", "2026-12-25");
  assert.deepEqual([st.expected, st.ontime, st.missed], [3, 1, 2]);
});

// ---------------------------------------------------------------- scenario 2: exercise floor

test("锻炼: entries add up; a void takes one back", () => {
  const d = "2026-12-14";
  const a = entry("exercise", d, ts(d, "07:00"), { minutes: 10, item: "跑步", intensity: "中" });
  const b = entry("exercise", d, ts(d, "12:00"), { minutes: 5 });
  const c = entry("exercise", d, ts(d, "18:00"), { minutes: 10 });
  const ix = C.buildIndex([a, b, c]);
  assert.equal(C.evalExercise(ix, d, d).progress.value, 25);
  const ix2 = C.buildIndex([a, b, c, { v: 2, type: "void", id: id(), target: c.id, date: d, rec: ts(d, "18:01") }]);
  const ev = C.evalExercise(ix2, d, d);
  assert.equal(ev.progress.value, 15);
  assert.equal(ev.entries.length, 2);
});

test("锻炼: 20 / 10 / 5 and the reason; planned rest freezes the count", () => {
  const D = (i) => C.addDays("2026-12-01", i);
  const done = (i, m = 20) => entry("exercise", D(i), ts(D(i), "07:00"), { minutes: m });
  // Day 0 done, day 1 missed -> day 2 needs 10.
  let s = C.exerciseSeries(C.buildIndex([done(0)]), D(2));
  assert.equal(s.get(D(2)).need, 10);
  assert.match(s.get(D(2)).reason, /昨天漏了一天/);
  // Day 1 and day 2 missed -> day 3 needs 5.
  s = C.exerciseSeries(C.buildIndex([done(0)]), D(3));
  assert.equal(s.get(D(3)).need, 5);
  assert.match(s.get(D(3)).reason, /连续漏了 2 天/);
  // 5 minutes on day 3 is a return: day 4 needs 20 again.
  s = C.exerciseSeries(C.buildIndex([done(0), done(3, 5)]), D(4));
  assert.equal(s.get(D(3)).kind, "done");
  assert.equal(s.get(D(4)).need, 20);
  // Planned rest on day 1: not a miss, day 2 still needs 20.
  s = C.exerciseSeries(C.buildIndex([done(0), exc("exercise", D(1), "rest")]), D(2));
  assert.equal(s.get(D(1)).kind, "exempt");
  assert.equal(s.get(D(2)).need, 20);
  // Missed day 1, rest day 2: day 3 still needs 10 (rest neither counts as a miss nor as a return).
  s = C.exerciseSeries(C.buildIndex([done(0), exc("exercise", D(2), "rest")]), D(3));
  assert.equal(s.get(D(3)).need, 10);
  assert.match(s.get(D(3)).reason, /计划休息/);
  // Sick and travel behave the same.
  s = C.exerciseSeries(C.buildIndex([done(0), exc("exercise", D(1), "sick"), exc("exercise", D(2), "travel")]), D(3));
  assert.equal(s.get(D(3)).need, 20);
  // A temporary target only changes that day.
  const ix = C.buildIndex([done(0), exc("exercise", D(1), "target", { value: 45 })]);
  assert.equal(C.evalExercise(ix, D(1), D(1)).floor.need, 45);
});

test("锻炼: legacy data/floor rows still count and still show", () => {
  const legacy = [{ date: "2026-10-12", kind: "move", minutes: "25", src: "app", id: "fake-legacy-1" }, { date: "2026-10-13", kind: "travel", minutes: "", src: "cli", id: "fake-legacy-2" }];
  const ix = C.buildIndex([], legacy);
  const s = C.exerciseSeries(ix, "2026-10-14");
  assert.equal(s.get("2026-10-12").kind, "done");
  assert.equal(s.get("2026-10-13").kind, "exempt");
  assert.equal(s.get("2026-10-14").need, 20);
  const j = C.journal(ix, "2026-10-12", "2026-10-14");
  assert.equal(j.modules.find((m) => m.mid === "exercise").legacy.length, 1);
  assert.equal(C.evalExercise(ix, "2026-10-12", "2026-10-14").status, "ontime");
});

test("锻炼: new floor settings only affect their effective dates and old ledger totals remain consistent", () => {
  const d = (i) => C.addDays("2026-12-14", i);
  const ex = C.BUILTIN.find((b) => b.mid === "exercise");
  const records = [
    entry("exercise", d(0), ts(d(0), "09:00"), { minutes: 20 }),
    mod("exercise", d(1), { ...ex, floor: { min: 30, ret: 15, restart: 8, weeklyHard: 3 } }),
  ];
  const legacy = [{ date: d(1), kind: "move", minutes: "", id: id() }];
  const before = C.buildIndex(records, legacy);
  const ix = C.buildIndex([...records, mod("exercise", d(7), { ...ex, floor: { min: 40, ret: 25, restart: 12, weeklyHard: 1 } })], legacy);
  assert.deepEqual(C.moduleStats(ix, "exercise", d(0), d(6), d(7)), C.moduleStats(before, "exercise", d(0), d(6), d(7)));
  const s = C.exerciseSeries(ix, d(7));
  assert.deepEqual([0, 1, 2, 3, 4, 7].map((i) => s.get(d(i)).need), [20, 30, 30, 15, 8, 12]);
  const old = C.journal(ix, d(1), d(7)).modules.find((item) => item.mid === "exercise").ev;
  assert.deepEqual([old.progress.value, old.floor.minutes, old.floor.need, old.status], [30, 30, 30, "ontime"]);
  const stats = C.moduleStats(ix, "exercise", d(0), d(6), d(7));
  assert.deepEqual([stats.expected, stats.ontime, stats.missed, stats.total], [7, 2, 5, 50]);
});

test("锻炼: old minutes plus a later backfill retain the backfill label", () => {
  const d = "2026-12-14";
  const next = C.addDays(d, 1);
  const ix = C.buildIndex([entry("exercise", d, ts(d, "09:00"), { minutes: 10 }, { rec: ts(next, "12:00") })],
    [{ date: d, kind: "move", minutes: "10", id: id() }]);
  const stats = C.moduleStats(ix, "exercise", d, d, next);
  assert.deepEqual([stats.total, stats.ontime, stats.backfill, stats.missed], [20, 0, 1, 0]);
});

test("锻炼: missing a required window affects the next target", () => {
  const d = "2026-12-14";
  const next = C.addDays(d, 1);
  const ex = C.BUILTIN.find((b) => b.mid === "exercise");
  const ix = C.buildIndex([mod("exercise", d, { ...ex, windows: READING.windows, windowMode: "each" }),
    entry("exercise", d, ts(d, "07:30"), { minutes: 40 })]);
  assert.equal(C.evalExercise(ix, d, next).status, "missed");
  assert.equal(C.evalExercise(ix, next, next).floor.need, 10);
});

test("锻炼: weekdays, pauses and exceptions freeze the missed-day count", () => {
  const d = (i) => C.addDays("2026-12-10", i);   // Thursday
  const weekdays = { ...C.BUILTIN.find((b) => b.mid === "exercise"), schedule: { kind: "weekdays", days: [1, 2, 3, 4, 5] } };
  const ix = C.buildIndex([
    mod("exercise", d(0), weekdays),
    entry("exercise", d(0), ts(d(0), "09:00"), { minutes: 20 }),
    // Miss Friday, no schedule on the weekend, pause Monday, rest Tuesday.
    mod("exercise", d(4), { ...weekdays, status: "paused" }),
    mod("exercise", d(5), weekdays),
    exc("exercise", d(5), "rest"),
    entry("exercise", d(6), ts(d(6), "17:00"), { minutes: 10 }),
    exc("*", d(7), "leave"),
    mod("exercise", d(8), { ...weekdays, status: "archived" }),
  ]);
  const s = C.exerciseSeries(ix, d(9));
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map((i) => s.get(d(i)).kind),
    ["miss", "none", "none", "paused", "exempt", "done", "exempt", "none"]);
  assert.equal(s.get(d(6)).need, 10);
  assert.equal(s.get(d(8)).need, 20);
  const stats = C.moduleStats(ix, "exercise", d(0), d(8), d(9));
  assert.deepEqual([stats.expected, stats.ontime, stats.missed, stats.exempt, stats.total], [3, 2, 1, 2, 30]);
});

test("锻炼: a scheduled day before the first workout counts, optional days do not", () => {
  const d = (i) => C.addDays("2026-12-14", i);
  const ex = C.BUILTIN.find((b) => b.mid === "exercise");
  const due = C.buildIndex([mod("exercise", d(0), ex)]);
  assert.equal(C.evalExercise(due, d(1), d(1)).floor.need, 10);
  const flexible = C.buildIndex([mod("exercise", d(0), { ...ex, schedule: { kind: "weekly_n", n: 3 } })]);
  assert.equal(C.evalExercise(flexible, d(4), d(4)).floor.need, 20);
  const rest = C.buildIndex([
    mod("exercise", d(0), { ...ex, floor: { ...ex.floor, weeklyHard: 1 } }),
    entry("exercise", d(0), ts(d(0), "07:00"), { minutes: 20, intensity: "高" }),
    mod("exercise", d(2), ex),
  ]);
  assert.equal(C.evalExercise(rest, d(1), d(2)).autoRest, true);
  assert.equal(C.evalExercise(rest, d(2), d(2)).status, "pending");
  const stats = C.moduleStats(rest, "exercise", d(0), d(2), d(2));
  assert.deepEqual([stats.expected, stats.exempt, stats.pending], [2, 1, 1]);
});

// ---------------------------------------------------------------- scenario 3: market review across midnight

function marketIx(extra = []) {
  const def = { ...C.BUILTIN.find((b) => b.mid === "market"), windows: [{ s: "15:30", e: "23:00", days: [1, 2, 3, 4] }, { s: "15:30", e: "02:00", days: [5] }] };
  delete def.mid;
  return C.buildIndex([mod("market", "2026-12-01", def), ...extra]);
}

test("复盘: Friday window 15:30 to 02:00; Saturday 01:00 belongs to Friday and is on time", () => {
  const fri = "2026-12-18";
  const ix = marketIx();
  assert.equal(C.weekday(fri), 5);
  for (const now of clocks("2026-12-19", "01:00")) assert.equal(C.belongDate(ix, "market", now), fri);
  for (const now of clocks("2026-12-19", "03:00")) assert.equal(C.belongDate(ix, "market", now), fri, "the day cut-off (04:00) also says Friday");
  for (const now of clocks("2026-12-19", "10:00")) assert.equal(C.belongDate(ix, "market", now), "2026-12-19");
  // Thursday's window does not cross midnight: Friday 01:00 is still Thursday only through the 04:00 cut-off.
  const e = entry("market", fri, ts("2026-12-19", "01:00"), { state: "震荡", discipline: "守住了", obs: "a", facts: "b", gap: "c", questions: [{ text: "周一会放量吗？" }] }, { level: "std" });
  const ix2 = marketIx([e]);
  const ev = C.evalDay(ix2, "market", fri, fri);
  assert.equal(ev.label, "ontime");
  // The open task at Saturday 01:00 is Friday's.
  for (const now of clocks("2026-12-19", "01:00")) {
    const t = C.todayTasks(ix, now).find((x) => x.mid === "market");
    assert.equal(t.date, fri);
    assert.equal(t.section, "now");
  }
});

test("复盘: no task on a closure day; the next trading day sees Friday's questions", () => {
  const fri = "2026-12-18";
  const e = entry("market", fri, ts(fri, "20:00"), { state: "震荡", discipline: "今天无交易", obs: "无交易也能复盘", facts: "b", gap: "c", questions: [{ text: "周一会放量吗？" }] }, { level: "std" });
  // Without a closure, Monday sees it.
  let ix = marketIx([e]);
  assert.equal(C.questionsFor(ix, "2026-12-21").due.length, 1);
  // With Monday closed: Monday has no task and is not counted; Tuesday sees the question.
  ix = marketIx([e, exc("*", "2026-12-21", "holiday")]);
  assert.equal(C.planOn(ix, "market", "2026-12-21").plan, "none");
  for (const now of clocks("2026-12-21", "16:00")) assert.equal(C.todayTasks(ix, now).find((x) => x.mid === "market").section, "off");
  assert.equal(C.questionsFor(ix, "2026-12-22").due.length, 1);
  assert.equal(C.questionsFor(ix, "2026-12-22").due[0].from, fri);
  const st = C.moduleStats(ix, "market", "2026-12-21", "2026-12-21", "2026-12-23");
  assert.equal(st.expected, 0);
  // Weekends never have a task.
  assert.equal(C.planOn(ix, "market", "2026-12-19").plan, "none");
});

test("复盘: verdicts close or keep questions; not-yet-due questions are kept", () => {
  const fri = "2026-12-18";
  const q1 = entry("market", fri, ts(fri, "20:00"), { questions: [{ text: "Q1" }, { text: "Q2", due: "2026-12-24" }] }, { level: "mini" });
  const mon = "2026-12-21";
  const check = entry("market", mon, ts(mon, "20:00"), { checks: [{ qid: `${q1.id}:0`, verdict: "unknown", reason: "还看不出" }] }, { level: "mini" });
  let ix = marketIx([q1, check]);
  let q = C.questionsFor(ix, "2026-12-22");
  assert.deepEqual(q.due.map((x) => x.text), ["Q1"], "尚无法判断 keeps it open");
  assert.deepEqual(q.later.map((x) => x.text), ["Q2"]);
  const tue = entry("market", "2026-12-22", ts("2026-12-22", "20:00"), { checks: [{ qid: `${q1.id}:0`, verdict: "yes", reason: "放量了" }] }, { level: "mini" });
  ix = marketIx([q1, check, tue]);
  q = C.questionsFor(ix, "2026-12-23");
  assert.equal(q.due.length, 0);
  assert.equal(q.closed.length, 1);
  assert.equal(C.questionsFor(ix, "2026-12-24").due.map((x) => x.text).join(), "Q2");
});

test("复盘: complete only when the chosen template's required fields are filled; drafts never count", () => {
  const def = C.BUILTIN.find((b) => b.mid === "market");
  assert.deepEqual(C.missingFields(def, { state: "震荡", discipline: "守住了", obs: "x" }, "mini"), []);
  assert.deepEqual(C.missingFields(def, { state: "震荡", discipline: "守住了", obs: "x" }, "std"), ["市场事实", "预期差"]);
  assert.ok(C.missingFields(def, { state: "震荡", discipline: "守住了", obs: "x", facts: "f", gap: "g" }, "deep").includes("成交额"));
  // pnl is never required and is a separate field from discipline.
  assert.ok(!C.missingFields(def, {}, "deep").includes("当日盈亏（单独记录，不影响纪律）"));
  const d = "2026-12-14";
  const ix = C.buildIndex([entry("market", d, ts(d, "20:00"), { state: "震荡" }, { level: "mini" })]);
  assert.equal(C.evalDay(ix, "market", d, d).label, null);
});

// ---------------------------------------------------------------- scenario 4: free / flex / strict, backfills

function modeIx(strict, at, rec) {
  const d = "2026-12-14";
  const def = { template: "custom", name: "早读", status: "active", fields: [{ key: "done", label: "完成", type: "check", required: true }],
    schedule: { kind: "daily" }, windows: [{ s: "07:00", e: "09:00" }], strict, goal: { kind: "once" }, backfill: 3 };
  return C.buildIndex([mod("m", d, def), entry("m", d, at, { done: true }, { rec })]);
}

test("超时: free counts, flex counts and marks it late, strict does not count", () => {
  const d = "2026-12-14";
  const late = [ts(d, "10:00"), ts(d, "10:00")];
  assert.equal(C.evalDay(modeIx("free", ...late), "m", d, d).status, "ontime");
  assert.equal(C.evalDay(modeIx("flex", ...late), "m", d, d).status, "late");
  assert.equal(C.evalDay(modeIx("strict", ...late), "m", d, d).status, "pending");
  assert.equal(C.evalDay(modeIx("strict", ...late), "m", d, "2026-12-15").status, "missed");
  // In the window: on time in every mode.
  for (const m of ["free", "flex", "strict"]) assert.equal(C.evalDay(modeIx(m, ts(d, "07:30"), ts(d, "07:31")), "m", d, d).status, "ontime");
});

test("分钟边界：凌晨时段按实际开窗日计，最后一分钟仍有效，超时补录按原有规则版本判定", () => {
  const d = "2026-12-14";
  const def = { ...READING, strict: "strict", windows: [{ s: "01:00", e: "02:00" }] };
  const ix = C.buildIndex([mod("early", d, def)], [], { today: "2026-12-13" });
  const at = d + "T02:00:59+08:00";
  const rec = ts(d, "02:01");
  assert.equal(C.belongDate(ix, "early", at), d);
  assert.equal(C.todayTasks(ix, at).find(t => t.mid === "early").section, "now");
  assert.equal(C.todayTasks(ix, rec).find(t => t.mid === "early").section, "past");
  assert.equal(C.classify(def, d, { at, rec: at, graceMin: 0 }).label, "ontime");
  assert.equal(C.classify(def, d, { at, rec, graceMin: 0 }).counts, false);
  assert.equal(C.classify({ ...def, strict: "flex" }, d, { at, rec, graceMin: 0 }).label, "backfill");
  assert.equal(C.classify(def, d, { at, rec }).label, "ontime", "older V2 entries keep their grace period");
  assert.equal(C.classify({ ...def, windows: [] }, d, {
    at: ts(d, "22:00"), rec: ts("2026-12-15", "04:00"), graceMin: 0,
  }).label, "backfill");
});

test("补记: typed after the window or the day is never on time", () => {
  const d = "2026-12-14";
  // Done at 07:30 (in the window) but typed the next day.
  const back = [ts(d, "07:30"), ts("2026-12-15", "10:00")];
  assert.equal(C.evalDay(modeIx("flex", ...back), "m", d, "2026-12-15").status, "backfill");
  assert.equal(C.evalDay(modeIx("free", ...back), "m", d, "2026-12-15").status, "backfill");
  assert.equal(C.evalDay(modeIx("strict", ...back), "m", d, "2026-12-15").status, "missed");
  // Typed the same day but long after the window closed: also a backfill under flex.
  assert.equal(C.evalDay(modeIx("flex", ts(d, "07:30"), ts(d, "15:00")), "m", d, d).status, "backfill");
  // Editing keeps the first typed-in time: an edit of an on-time entry stays on time.
  const ix = modeIx("flex", ts(d, "07:30"), ts(d, "07:31"));
  const first = [...ix.entries.get("m").get(d)][0];
  const edit = { ...entry("m", d, ts(d, "07:30"), { done: true }, { rec: ts("2026-12-16", "09:00") }), replaces: first.id, rec0: first.rec };
  const ix2 = C.buildIndex([...ix.revs.get("m"), first, edit]);
  assert.equal(C.evalDay(ix2, "m", d, "2026-12-16").status, "ontime");
  assert.equal(C.entriesOn(ix2, "m", d).length, 1);
});

// ---------------------------------------------------------------- scenario 5: text with commas and newlines, retries

test("JSONL keeps commas, quotes and newlines; known ids are skipped", () => {
  const text = "第一行，有逗号, comma\n第二行 \"引号\"\r\n第三行";
  const r = entry("market", "2026-12-14", ts("2026-12-14", "20:00"), { obs: text, facts: "a,b,c" }, { level: "std" });
  assert.equal(validateRecord(r), null);
  const once = appendJsonl("", [r]);
  const twice = appendJsonl(once.text, [r]);
  assert.equal(twice.added.length, 0);
  assert.equal(twice.skipped.length, 1);
  const back = parseJsonl(twice.text).records;
  assert.equal(back.length, 1);
  assert.equal(back[0].values.obs, text);
  assert.equal(twice.text.split("\n").filter(Boolean).length, 1, "one physical line per record");
  assert.equal(ledgerPath(V2, "2026-12-14", r), "data/v2/2026.jsonl");
  assert.equal(ledgerPath(V2, "2026-12-14", { type: "module" }), "data/v2/modules.jsonl");
  assert.doesNotMatch(commitMessage(V2, [r]), /逗号|comma/, "the commit message never carries typed text");
  // The CSV ledgers keep refusing commas: V2 text never goes there.
  assert.throws(() => appendRows("", "floor", [{ date: "2026-12-14", kind: "move", minutes: "1,0", src: "app", id: "x" }]), SyncError);
});

function fakeGitHub({ failFirstPutAfterWrite = false } = {}) {
  const files = new Map();
  let puts = 0;
  return {
    files,
    async getFile(path) { return files.has(path) ? { exists: true, text: files.get(path), sha: String(files.get(path).length) } : { exists: false, text: "", sha: null }; },
    async putFile(path, text) {
      puts += 1;
      files.set(path, text);
      if (failFirstPutAfterWrite && puts === 1) throw new SyncError("network", "response lost");   // written, but the phone never heard back
      return { ok: true };
    },
  };
}

test("sync retry after a lost response writes the record once", async () => {
  const storage = new Mem();
  const q = new Queue(storage);
  const r = entry("market", "2026-12-14", ts("2026-12-14", "20:00"), { obs: "多行\n复盘，含逗号" }, { level: "mini" });
  q.add(V2, r);
  const gh = fakeGitHub({ failFirstPutAfterWrite: true });
  const first = await flush(gh, q, { sleep: async () => {} });
  assert.equal(first.failed, 1);
  assert.equal(q.all().length, 1, "still queued after the error");
  const second = await flush(gh, q, { sleep: async () => {} });
  assert.equal(second.failed, 0);
  assert.equal(second.skipped, 1, "the id was already in the file");
  assert.equal(q.all().length, 0);
  const lines = gh.files.get("data/v2/2026.jsonl").split("\n").filter(Boolean);
  assert.equal(lines.length, 1);
  // Local view after sync: queue recent + file contents still count once.
  const store = new Store(storage, "live", q);
  store.setBase(parseJsonl(gh.files.get("data/v2/2026.jsonl")).records, []);
  assert.equal(C.entriesOn(store.index(4), "market", "2026-12-14").length, 1);
});

test("连点：每点一次就是一条；同一条重试不会重复", async () => {
  const storage = new Mem();
  const q = new Queue(storage);
  const now = new Date("2026-12-14T07:00:00Z");
  const after = (ms) => ({ now: new Date(now.getTime() + ms) });
  const tap = (extra = {}) => entry("exercise", "2026-12-14", ts("2026-12-14", "07:00"), { minutes: 5 }, extra);
  const first = tap();
  // Three taps within the same second, equal in every field but the id.
  assert.deepEqual([first, tap(), tap()].map((r, i) => q.add(V2, r, after(i * 150)).added), [true, true, true]);
  assert.equal(q.add(V2, first, after(500)).added, false, "the same id again is a retry");
  assert.equal(q.all().length, 3);
  assert.equal(C.evalExercise(new Store(storage, "live", q).index(4), "2026-12-14", "2026-12-14").floor.minutes, 15);
  // The ledger, the to-dos and the pledges count every tap as well.
  const coffee = (n) => ({ v: 2, type: "money", mid: "money", id: id(), tid: `coffee-${n}`, rev: 1, rec: ts("2026-12-14", "09:00"), date: "2026-12-14", kind: "out", amount: "12.00", category: "餐饮", note: "", deleted: false });
  assert.deepEqual([coffee(1), coffee(2)].map((r) => q.add(V2, r, after(600)).added), [true, true]);
  const pledge = (event) => ({ date: "2026-12-14", module_id: "desk", event, amount: event === "done" ? 1 : "", src: "app", id: id() });
  assert.deepEqual(["done", "done"].map((e) => q.add("pledges", pledge(e), after(700)).added), [true, true]);
  assert.deepEqual(["pause", "pause"].map((e) => q.add("pledges", pledge(e), after(800)).added), [true, false], "pausing twice says nothing new");
});

test("连点：同一个设置接连存两次只留一次；隐藏、显示、再隐藏三步都留", async () => {
  const q = new Queue(new Mem());
  const now = new Date("2026-12-14T07:00:00Z");
  const after = (ms) => ({ now: new Date(now.getTime() + ms) });
  const layout = (hidden) => ({ v: 2, type: "layout", id: id(), date: "2026-12-14", rec: ts("2026-12-14", "07:00"), order: ["market"], hidden });
  assert.deepEqual([["market"], ["market"], [], ["market"]].map((h, i) => q.add(V2, layout(h), after(i * 200)).added), [true, false, true, true]);
  assert.deepEqual(q.all().map((it) => it.row.hidden.length), [1, 0, 1]);
  assert.equal(q.add(V2, layout(["market"]), after(9000)).added, true, "later it is a new decision");
  // Rule answers: 做到了 → 没做到 → 做到了 inside three seconds keeps the last answer.
  const answer = (kept) => ({ date: "2026-12-14", rule_id: "r1", kept, tag: "", src: "app", id: id() });
  assert.deepEqual(["y", "y", "n", "y"].map((k, i) => q.add("checks", answer(k), after(i * 200)).added), [true, false, true, true]);
  assert.equal(localOverlay(q, "2026-12-14").rules.r1.kept, "y");
  // A module revision goes to modules.jsonl, an entry to the journal of its year.
  q.add(V2, mod("reading", "2026-12-14", READING));
  q.add(V2, entry("reading", "2026-12-14", ts("2026-12-14", "07:30"), { minutes: 10 }));
  const gh = fakeGitHub();
  await flush(gh, q, { sleep: async () => {} });
  assert.deepEqual([...gh.files.keys()].sort(), ["data/checks/2026.csv", "data/v2/2026.jsonl", "data/v2/modules.jsonl"]);
});

test("正在上传的那条：清空时留着，传完算已同步", async () => {
  const q = new Queue(new Mem());
  const [first, second] = [5, 10].map((minutes) => entry("exercise", "2026-12-14", ts("2026-12-14", "07:00"), { minutes }));
  let release;
  const answer = new Promise((done) => { release = done; });
  let asked;
  const started = new Promise((done) => { asked = done; });
  const gh = { async getFile() { return { exists: false, text: "", sha: null }; }, async putFile() { asked(); await answer; } };
  q.add(V2, first);
  const run = flush(gh, q);
  await started;
  q.add(V2, second);                                 // typed while the first one is on its way
  assert.deepEqual([first, second].map((r) => q.sending.has(r.id)), [true, false]);
  q.clear();
  assert.deepEqual(q.all().map((it) => it.row.id), [first.id], "it may be in the repository already, so the phone keeps it");
  release();
  assert.equal((await run).sent, 1);
  assert.deepEqual([q.all().length, q.recent().map((it) => it.row.id), q.sending.size], [0, [first.id], 0]);
  q.clear();
  assert.deepEqual([q.all(), q.recent()], [[], []]);
});

test("离线改过的答案：先发出去的那条不会盖掉后来改的", () => {
  const q = new Queue(new Mem());
  const answer = (kept, rid) => ({ date: "2026-12-14", rule_id: "r1", kept, tag: "", src: "app", id: rid });
  q.add("checks", answer("y", "chk-0001"));
  q.markSynced(["chk-0001"]);
  q.add("checks", answer("n", "chk-0002"));
  assert.deepEqual(localOverlay(q, "2026-12-14").rules.r1, { kept: "n", tag: "", status: "pending" });
  // A new state file does not drop check rows: they leave once they were read back from their own file.
  q.pruneRecent(new Date(Date.now() + 60000).toISOString());
  assert.equal(q.recent().length, 1);
  q.dropRecent(["chk-0001"]);
  assert.equal(q.recent().length, 0);
});

// ---------------------------------------------------------------- scenario 6: edits, archive, legacy, demo isolation

test("修改和归档后，历史仍按当时的目标判定", () => {
  const v1 = mod("reading", "2026-12-01", { ...READING, schedule: { kind: "daily" }, goal: { kind: "total", field: "minutes", target: 20 } });
  const v2 = mod("reading", "2026-12-10", { ...READING, name: "阅读（新）", schedule: { kind: "daily" }, goal: { kind: "total", field: "minutes", target: 40 },
    fields: [{ key: "minutes", label: "时长", type: "duration", required: true }, { key: "book", label: "书名", type: "text" }] });
  const v3 = mod("reading", "2026-12-15", { ...v2.def, status: "archived" });
  const e1 = entry("reading", "2026-12-05", ts("2026-12-05", "07:30"), { minutes: 25 });
  const e2 = entry("reading", "2026-12-12", ts("2026-12-12", "07:30"), { minutes: 25, book: "x" });
  const ix = C.buildIndex([v1, v2, v3, e1, e2]);
  assert.equal(C.evalDay(ix, "reading", "2026-12-05", "2026-12-20").label, "ontime", "20 was the target then");
  assert.equal(C.evalDay(ix, "reading", "2026-12-12", "2026-12-20").label, null, "40 is the target from 12-10");
  assert.equal(C.defAt(ix, "reading", "2026-12-05").goal.target, 20);
  assert.equal(C.planOn(ix, "reading", "2026-12-16").plan, "none", "archived: no schedule");
  const j = C.journal(ix, "2026-12-05", "2026-12-20");
  const m = j.modules.find((x) => x.mid === "reading");
  assert.equal(m.def.name, "阅读");
  assert.equal(m.ev.entries.length, 1);
  assert.equal(C.latestDef(ix, "reading").status, "archived");
  for (const now of clocks("2026-12-16", "08:00")) assert.ok(!C.todayTasks(ix, now).some((t) => t.mid === "reading"));
  // Paused days are not owed.
  const ix2 = C.buildIndex([v1, mod("reading", "2026-12-03", { ...v1.def, status: "paused" }), mod("reading", "2026-12-06", v1.def)]);
  const st = C.moduleStats(ix2, "reading", "2026-12-01", "2026-12-07", "2026-12-08");
  assert.equal(st.expected, 4);
});

test("手写坏的例外日期不算数，也不会让应用打不开", () => {
  const ix = C.buildIndex([exc("*", "元旦", "holiday"), exc("*", "2027-1-1", "holiday"), exc("*", "2026-12-30", "sick", { to: "明天" }), exc("*", "2026-12-31", "holiday")], [], { today: "2026-12-30" });
  assert.deepEqual([[...ix.holidays], ix.exceptions.length], [["2026-12-31"], 1]);
  assert.deepEqual(["2026-12-30", "2026-12-31", "2027-01-04"].map((d) => C.planOn(ix, "market", d).plan), ["due", "none", "due"]);
});

test("hidden affects only the home list; order follows the layout record", () => {
  const ix = C.buildIndex([mod("reading", "2026-12-01", { ...READING, schedule: { kind: "daily" } }),
    { v: 2, type: "layout", id: id(), date: "2026-12-01", rec: ts("2026-12-01", "08:00"), order: ["reading", "exercise", "market"], hidden: ["reading"] }]);
  for (const now of clocks("2026-12-14", "07:30")) {
    assert.ok(!C.todayTasks(ix, now).some((t) => t.mid === "reading"));
    assert.ok(C.todayTasks(ix, now, { includeHidden: true }).some((t) => t.mid === "reading"));
  }
  assert.equal(C.homeOrder(ix).ids[0], "reading");
  assert.ok(C.journal(ix, "2026-12-14", "2026-12-14").modules.some((m) => m.mid === "reading"));
});

test("demo and live keep separate keys", () => {
  assert.notEqual(KEYS.demo.cache, KEYS.live.cache);
  assert.notEqual(KEYS.demo.drafts, KEYS.live.drafts);
  const storage = new Mem();
  const demoQ = new Queue(storage, { key: "lifesci.demo.queue.v1", recentKey: "lifesci.demo.recent.v1" });
  const demo = new Store(storage, "demo", demoQ);
  demo.saveDraft("x", { a: 1 });
  demoQ.add(V2, entry("exercise", "2026-12-14", ts("2026-12-14", "07:00"), { minutes: 10 }));
  const live = new Store(storage, "live", new Queue(storage));
  assert.equal(live.draft("x"), null);
  assert.equal(live.index(4).entries.size, 0);
  assert.equal(storage.getItem("lifesci.queue.v1"), null);
});

// ---------------------------------------------------------------- schedules and the today list

test("schedules: weekdays, every N days, month days, start and end", () => {
  const base = { template: "custom", name: "x", status: "active", fields: [], goal: { kind: "once" } };
  const ix = C.buildIndex([
    mod("wd", "2026-12-01", { ...base, schedule: { kind: "weekdays", days: [1, 3] } }),
    mod("en", "2026-12-01", { ...base, schedule: { kind: "every_n", n: 3 } }),
    mod("md", "2026-12-01", { ...base, schedule: { kind: "monthdays", days: [15, 31] } }),
    mod("se", "2026-12-01", { ...base, schedule: { kind: "daily", start: "2026-12-05", end: "2026-12-06" } }),
  ]);
  assert.equal(C.planOn(ix, "wd", "2026-12-14").plan, "due");
  assert.equal(C.planOn(ix, "wd", "2026-12-15").plan, "none");
  assert.equal(C.planOn(ix, "en", "2026-12-04").plan, "due");
  assert.equal(C.planOn(ix, "en", "2026-12-05").plan, "none");
  assert.equal(C.planOn(ix, "md", "2026-12-15").plan, "due");
  assert.equal(C.planOn(ix, "md", "2026-12-31").plan, "due");
  assert.equal(C.planOn(ix, "md", "2027-02-28").plan, "due", "31 falls on the last day of a short month");
  assert.equal(C.planOn(ix, "se", "2026-12-04").plan, "none");
  assert.equal(C.planOn(ix, "se", "2026-12-06").plan, "due");
  assert.equal(C.planOn(ix, "se", "2026-12-07").plan, "none");
});

test("today: now / later / past / done sections, sorted by the user's order, and the next boundary", () => {
  const d = "2026-12-14";
  const base = { template: "custom", status: "active", fields: [{ key: "done", label: "完成", type: "check", required: true }], schedule: { kind: "daily" }, strict: "flex", goal: { kind: "once" } };
  const ix = C.buildIndex([
    mod("a", d, { ...base, name: "A", windows: [{ s: "07:00", e: "09:00" }] }),
    mod("b", d, { ...base, name: "B", windows: [{ s: "12:00", e: "13:00" }] }),
    mod("c", d, { ...base, name: "C", windows: [{ s: "06:00", e: "07:00" }] }),
    mod("e", d, { ...base, name: "E", windows: [{ s: "07:30", e: "10:00" }] }),
    entry("e", d, ts(d, "07:40"), { done: true }),
    { v: 2, type: "layout", id: id(), date: d, rec: ts(d, "06:00"), order: ["e", "c", "b", "a", "exercise"], hidden: [] },
  ]);
  for (const [now, next] of clocks(d, "08:00").map((x, i) => [x, clocks(d, "09:01")[i]])) {
    const tasks = C.todayTasks(ix, now).filter((t) => ["a", "b", "c", "e"].includes(t.mid));
    const sec = Object.fromEntries(tasks.map((t) => [t.mid, t.section]));
    assert.deepEqual(sec, { e: "done", c: "past", b: "later", a: "now" });
    assert.equal(tasks.find((t) => t.mid === "a").windows[0].left, 60);
    assert.equal(C.nextBoundary(ix, now), new Date(next).getTime());
  }
});

test("built-in modules start at their first record (or today), so earlier days are not missed", () => {
  const empty = C.buildIndex([], [], { today: "2026-12-14" });
  assert.equal(C.planOn(empty, "exercise", "2026-12-14").plan, "due");
  assert.equal(C.planOn(empty, "exercise", "2026-12-13").plan, "none");
  assert.equal(C.moduleStats(empty, "market", "2026-12-01", "2026-12-31", "2026-12-14").missed, 0);
  const ix = C.buildIndex([entry("market", "2026-12-07", ts("2026-12-07", "20:00"), { state: "震荡", discipline: "守住了", obs: "x" }, { level: "mini" })], [], { today: "2026-12-14" });
  const st = C.moduleStats(ix, "market", "2026-12-01", "2026-12-13", "2026-12-14");
  assert.equal(st.expected, 5, "12-07 to 12-11, not from 12-01");
  assert.equal(st.missed, 4);
});

test("weekly goal: owed per week, days without records are not missed; a day target can be adjusted", () => {
  const def = { ...READING, schedule: { kind: "daily" }, windows: [], goal: { kind: "weekly", field: "minutes", target: 60 } };
  const ix = C.buildIndex([mod("w", "2026-12-14", def), entry("w", "2026-12-15", ts("2026-12-15", "10:00"), { minutes: 30 }), entry("w", "2026-12-17", ts("2026-12-17", "10:00"), { minutes: 30 })]);
  assert.equal(C.planOn(ix, "w", "2026-12-16").plan, "eligible");
  const st = C.moduleStats(ix, "w", "2026-12-14", "2026-12-20", "2026-12-25");
  assert.deepEqual([st.expected, st.ontime, st.missed, st.total], [1, 1, 0, 60]);
  const short = C.buildIndex([mod("w", "2026-12-14", def), entry("w", "2026-12-15", ts("2026-12-15", "10:00"), { minutes: 30 })]);
  assert.equal(C.moduleStats(short, "w", "2026-12-14", "2026-12-20", "2026-12-25").missed, 1);
  const daily = { ...READING, schedule: { kind: "daily" }, windows: [] };
  const adj = C.buildIndex([mod("d", "2026-12-14", daily), entry("d", "2026-12-14", ts("2026-12-14", "10:00"), { minutes: 10 }), exc("d", "2026-12-14", "target", { value: 10 })]);
  assert.equal(C.evalDay(adj, "d", "2026-12-14", "2026-12-14").label, "ontime");
});

// ---------------------------------------------------------------- never miss twice, for every daily module

const daily = (goal, extra = {}) => ({ template: "custom", name: "每日", icon: "·", status: "active", strict: "flex", backfill: 3, windows: [], windowMode: "any",
  fields: [{ key: "minutes", label: "时长", type: "duration", required: true }], schedule: { kind: "daily" }, goal, recover: {}, ...extra });
const total = (target) => ({ kind: "total", field: "minutes", target });
const DAY = (i) => C.addDays("2026-12-01", i);
const did = (mid, i, minutes) => entry(mid, DAY(i), ts(DAY(i), "10:00"), { minutes });
const needs = (ix, mid, last) => Array.from({ length: last + 1 }, (_, i) => C.recoverySeries(ix, mid, DAY(last)).get(DAY(i)).need);
const taskOn = (ix, mid, i, hm = "10:00") => C.todayTasks(ix, ts(DAY(i), hm)).find((t) => t.mid === mid);

test("接上：漏一天减半，连漏两天以上四分之一，做到最低档就恢复原目标", () => {
  const ix = C.buildIndex([mod("m", DAY(0), daily(total(30))), did("m", 0, 30), did("m", 2, 15), did("m", 6, 8)]);
  //                       done  miss  15 is enough  miss miss miss  8 is enough   back to normal
  assert.deepEqual(needs(ix, "m", 7), [30, 30, 15, 30, 15, 8, 8, 30]);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((i) => C.evaluate(ix, "m", DAY(i), DAY(7)).status), ["ontime", "missed", "ontime", "missed", "missed", "missed", "ontime"]);
  assert.deepEqual([2, 6].map((i) => C.evaluate(ix, "m", DAY(i), DAY(7)).progress.target), [15, 8], "the day shows the goal it was judged by");
  const st = C.moduleStats(ix, "m", DAY(0), DAY(6), DAY(7));
  assert.deepEqual([st.expected, st.ontime, st.missed, st.total], [7, 3, 4, 53]);
  // One minute short of the lowered goal is still a miss, and the count goes on.
  const short = C.buildIndex([mod("m", DAY(0), daily(total(30))), did("m", 0, 30), did("m", 2, 14)]);
  assert.deepEqual(needs(short, "m", 3), [30, 30, 15, 8]);
});

test("接上：首页说的话和要做的量", () => {
  const ix = C.buildIndex([mod("m", DAY(0), daily(total(30))), did("m", 0, 30)]);
  let back = C.comeback(taskOn(ix, "m", 2));
  assert.deepEqual(back, { need: 15, full: 30, misses: 1, text: "15 分钟", yesterday: true });
  assert.equal(taskOn(ix, "m", 2).ev.recovery.reason, "昨天漏了一天，今天 15 分钟就算接上。");
  back = C.comeback(taskOn(ix, "m", 4));
  assert.deepEqual([back.need, back.misses, back.yesterday], [8, 3, true]);
  assert.match(taskOn(ix, "m", 4).ev.recovery.reason, /连续漏了 3 天，今天 8 分钟重新开始/);
  // Done, not started, or not due: nothing to come back to.
  const done = C.buildIndex([mod("m", DAY(0), daily(total(30))), did("m", 0, 30), did("m", 2, 15)]);
  assert.equal(C.comeback(taskOn(done, "m", 2)), null);
  assert.equal(C.comeback(taskOn(done, "m", 1)), null);
  // Skipped the weekend: the last miss was Friday, not yesterday.
  const weekdays = daily(total(30), { schedule: { kind: "weekdays", days: [1, 2, 3, 4, 5] } });
  const fri = C.buildIndex([mod("m", "2026-12-10", weekdays), entry("m", "2026-12-10", ts("2026-12-10", "10:00"), { minutes: 30 })]);
  const mon = C.todayTasks(fri, ts("2026-12-14", "10:00")).find((t) => t.mid === "m");
  assert.equal(C.comeback(mon).yesterday, false);
  assert.equal(mon.ev.recovery.reason, "上次漏了一天，今天 15 分钟就算接上。");
  // A strict module whose window has closed cannot be made good today any more.
  const strict = daily({ kind: "once" }, { strict: "strict", windows: [{ s: "07:00", e: "08:00" }] });
  const ix2 = C.buildIndex([mod("m", DAY(0), strict), entry("m", DAY(0), ts(DAY(0), "07:30"), { minutes: 1 })]);
  assert.equal(C.comeback(taskOn(ix2, "m", 2, "07:30")).text, "完成一次");
  assert.equal(C.comeback(taskOn(ix2, "m", 2, "09:00")), null);
});

test("接上：生病、休息、暂停和没排期的日子不算漏，也不算接上", () => {
  const def = daily(total(30));
  const ix = C.buildIndex([mod("m", DAY(0), def), did("m", 0, 30), exc("m", DAY(2), "sick"), exc("*", DAY(3), "travel"),
    mod("m", DAY(4), { ...def, status: "paused" }), mod("m", DAY(5), def)]);
  const s = C.recoverySeries(ix, "m", DAY(5));
  assert.deepEqual([1, 2, 3, 4, 5].map((i) => s.get(DAY(i)).kind), ["miss", "exempt", "exempt", "paused", "open"]);
  assert.equal(s.get(DAY(5)).need, 15);
  // A target changed for one day is that day's goal, lowered or not.
  const adj = C.buildIndex([mod("m", DAY(0), def), did("m", 0, 30), exc("m", DAY(2), "target", { value: 3 }), did("m", 2, 3)]);
  assert.deepEqual([C.recoverySeries(adj, "m", DAY(3)).get(DAY(2)).kind, needs(adj, "m", 3)[3]], ["done", 30]);
});

test("接上：自己设的两档、子任务、只完成一次的模块、复盘", () => {
  const steps = (def, date) => Object.values(C.recoverySteps(def, date));
  assert.deepEqual(steps(daily(total(30), { recover: { ret: 12, restart: 3 } })), [30, 12, 3]);
  assert.deepEqual(steps(daily(total(30), { recover: { ret: 99, restart: 50 } })), [30, 30, 30], "never above the usual goal");
  assert.deepEqual(steps(daily(total(30), { recover: { ret: 5 } })), [30, 5, 5], "the second step is never above the first");
  assert.deepEqual(steps(daily(total(1))), [1, 1, 1]);
  assert.deepEqual(steps(daily({ kind: "subtasks", field: "sub", items: ["a", "b", "c", "d", "e"] })), [5, 3, 2]);
  const sub = daily({ kind: "subtasks", field: "sub", items: ["a", "b", "c", "d"] }, { fields: [] });
  const ticks = (i, list) => entry("m", DAY(i), ts(DAY(i), "10:00"), { sub: list });
  const ix = C.buildIndex([mod("m", DAY(0), sub), ticks(0, ["a", "b", "c", "d"]), ticks(2, ["a", "c"])]);
  assert.equal(C.evaluate(ix, "m", DAY(2), DAY(3)).status, "ontime");
  assert.equal(C.comeback(taskOn(C.buildIndex([mod("m", DAY(0), sub), ticks(0, ["a", "b", "c", "d"])]), "m", 2)).text, "2 项");
  // Each window has the lowered goal when every window counts by itself.
  const both = daily(total(20), { windowMode: "each", windows: [{ s: "07:00", e: "09:00" }, { s: "21:00", e: "23:00" }] });
  const twice = (i, m) => ["07:30", "21:30"].map((hm) => entry("m", DAY(i), ts(DAY(i), hm), { minutes: m }));
  const ix2 = C.buildIndex([mod("m", DAY(0), both), ...twice(0, 20), ...twice(2, 10)]);
  assert.equal(C.evaluate(ix2, "m", DAY(2), DAY(3)).status, "ontime");
  assert.equal(C.comeback(taskOn(C.buildIndex([mod("m", DAY(0), both), ...twice(0, 20)]), "m", 2, "07:30")).text, "每个时段 10 分钟");
  // The market review: a brief one closes the day at any time, so it is the step to offer. Friday missed, Monday open.
  const review = entry("market", "2026-12-17", ts("2026-12-17", "20:00"), { state: "震荡", discipline: "守住了", obs: "x" }, { level: "mini" });
  const ix3 = C.buildIndex([review]);
  const mon = C.todayTasks(ix3, ts("2026-12-21", "16:00")).find((t) => t.mid === "market");
  assert.equal(mon.ev.recovery.reason, "上次漏了一天，今天写一份极简复盘就算接上。");
  assert.deepEqual([C.comeback(mon).text, C.comeback(mon).yesterday], ["写一份极简复盘", false]);
});

test("接上：子任务模块当天调低了目标，判定、接上和统计说的是同一回事", () => {
  const items = ["热身", "练习", "整理"];
  const def = { template: "custom", name: "三步", status: "active", fields: [{ key: "sub", label: "步骤", type: "multi", options: items }], schedule: { kind: "daily" }, windows: [], strict: "flex", goal: { kind: "subtasks", field: "sub", items }, recover: {} };
  const did = (d, n) => entry("steps", d, ts(d, "10:00"), { sub: items.slice(0, n) });
  const rows = [mod("steps", "2026-12-24", def), did("2026-12-24", 3), did("2026-12-25", 3), did("2026-12-26", 2)];
  const said = (ix) => {
    const ev = C.evaluate(ix, "steps", "2026-12-26", "2026-12-27");
    return [ev.status, ev.recovery.kind, C.moduleStats(ix, "steps", "2026-12-24", "2026-12-26", "2026-12-27").missed, C.recoveryStats(ix, "steps", "2026-12-24", "2026-12-26", "2026-12-27").missed];
  };
  assert.deepEqual(said(C.buildIndex(rows)), ["missed", "miss", 1, 1]);
  assert.deepEqual(said(C.buildIndex([...rows, exc("steps", "2026-12-26", "target", { value: 2 })])), ["ontime", "done", 0, 0]);
});

test("接上：可以关掉；按周算的模块没有哪天算漏", () => {
  const off = C.buildIndex([mod("m", DAY(0), daily(total(30), { recover: false })), did("m", 0, 30), did("m", 2, 15)]);
  assert.deepEqual(needs(off, "m", 3), [30, 30, 30, 30]);
  assert.equal(C.evaluate(off, "m", DAY(2), DAY(3)).status, "missed");
  assert.equal(C.comeback(taskOn(off, "m", 3)), null);
  assert.equal(C.recoveryStats(off, "m", DAY(0), DAY(6), DAY(3)).missed, 2, "the misses are still counted");
  for (const weekly of [READING, daily({ kind: "weekly", field: "minutes", target: 60 })]) {
    const ix = C.buildIndex([mod("w", DAY(0), { ...weekly, recover: {} }), did("w", 0, 20)]);
    assert.equal(C.owedDaily(weekly), false);
    assert.equal(C.comeback(taskOn(ix, "w", 3)), null);
    assert.equal(C.recoveryStats(ix, "w", DAY(0), DAY(6), DAY(6)), null);
  }
});

test("接上：旧模块从上线日起才降目标，之前的日子判定不变", () => {
  const old = daily(total(30));
  delete old.recover;
  const D = (i) => C.addDays(C.RECOVERY_SINCE, i);
  const on = (i, m) => entry("m", D(i), ts(D(i), "10:00"), { minutes: m });
  const ix = C.buildIndex([mod("m", D(-4), old), on(-4, 30), on(-2, 15), on(1, 30), on(3, 15)]);
  const s = C.recoverySeries(ix, "m", D(4));
  assert.deepEqual([-3, -2, -1].map((i) => [s.get(D(i)).need, s.get(D(i)).kind]), [[30, "miss"], [30, "miss"], [30, "miss"]], "15 of 30 was a miss and stays one");
  assert.deepEqual([0, 1, 2, 3, 4].map((i) => [s.get(D(i)).need, s.get(D(i)).kind]), [[8, "miss"], [8, "done"], [30, "miss"], [15, "done"], [30, "open"]]);
});

test("统计：隔天接上的次数，和每周漏几天", () => {
  // 2026-12-01 is a Tuesday. Weeks: 11-30, 12-07, 12-14.
  const def = daily(total(30));
  const ix = C.buildIndex([mod("m", DAY(0), def), did("m", 0, 30), did("m", 2, 15), did("m", 5, 8), did("m", 6, 30), exc("m", DAY(8), "sick"), did("m", 9, 15), did("m", 10, 30), did("m", 11, 30)]);
  // done miss(1) done | miss(3) miss(4) done done miss(7) sick done done done miss(12) open(13)
  const r = C.recoveryStats(ix, "m", DAY(0), DAY(30), DAY(13));
  assert.deepEqual([r.saves, r.breaches, r.open, r.missed], [2, 1, 1, 5]);
  assert.deepEqual(r.weeks, [{ from: "2026-11-30", missed: 3 }, { from: "2026-12-07", missed: 2 }, { from: "2026-12-14", missed: 0 }]);
  // A miss counts where it happened, even when the day that made it good is outside the range.
  assert.deepEqual(C.recoveryStats(ix, "m", DAY(1), DAY(1), DAY(13)), { saves: 1, breaches: 0, open: 0, missed: 1, weeks: [{ from: "2026-11-30", missed: 1 }] });
  assert.equal(C.recoveryStats(ix, "m", "2026-11-01", "2026-11-30", DAY(13)), null, "the module did not exist yet");
  assert.equal(C.recoveryStats(ix, "m", DAY(20), DAY(26), DAY(13)), null, "a week that has not come yet");
  // The totals agree with the counts on the same page.
  const st = C.moduleStats(ix, "m", DAY(0), DAY(30), DAY(13));
  assert.equal(st.missed, r.missed);
  // Exercise is counted the same way, old ledger rows included.
  const ex = C.buildIndex([entry("exercise", DAY(2), ts(DAY(2), "10:00"), { minutes: 10 })], [{ date: DAY(0), kind: "move", minutes: "20", id: "legacy-01" }]);
  assert.deepEqual([C.recoveryStats(ex, "exercise", DAY(0), DAY(6), DAY(4)).saves, C.recoveryStats(ex, "exercise", DAY(0), DAY(6), DAY(4)).open], [1, 1]);
});
