// The calendar file: every repeating rule is unrolled here and compared with the schedule the app itself uses.
import test from "node:test";
import assert from "node:assert/strict";
import * as C from "../core.js";
import { calendarText, reminderEvents } from "../ics.js";

let n = 0;
const id = () => `ics-${String(++n).padStart(4, "0")}`;
const from = "2026-12-01";
const now = "2026-12-14T09:00:00+08:00";                 // a Monday
const today = "2026-12-14";
const mod = (def, start = from) => ({ v: 2, type: "module", id: id(), mid: "m", date: start, from: start, rec: `${start}T08:00:00+08:00`,
  def: { template: "custom", name: "提醒", icon: "", status: "active", fields: [], windows: [], strict: "flex", goal: { kind: "once" }, remind: ["20:30"], ...def } });
const off = (kind, date, to) => ({ v: 2, type: "exception", id: id(), mid: "m", kind, date, ...(to && { to }), rec: `${date}T08:00:00+08:00` });
const mine = (ix, at = now) => reminderEvents(ix, at).filter((e) => e.mid === "m");

const DAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
/** The dates of one event up to `last`, straight from the text of its rule (the parts of RFC 5545 the app writes). */
function unroll(e, last) {
  const rule = Object.fromEntries(e.rrule.split(";").map((x) => x.split("=")));
  const list = (k) => rule[k] && rule[k].split(",");
  const out = [];
  for (let d = e.date, k = 0; d <= last && (!e.until || d <= e.until); d = C.addDays(d, 1), k += 1) {
    const [, month, day] = d.split("-").map(Number);
    const fits = {
      DAILY: () => k % Number(rule.INTERVAL || 1) === 0,
      WEEKLY: () => list("BYDAY").includes(DAYS[C.weekday(d)]),
      MONTHLY: () => (!rule.BYMONTH || list("BYMONTH").includes(String(month))) && (list("BYMONTHDAY").includes(String(day)) || (rule.BYMONTHDAY === "-1" && d === C.monthEnd(d))),
      YEARLY: () => list("BYMONTH").includes(String(month)) && (rule.BYMONTHDAY === String(day) || (rule.BYMONTHDAY === "-1" && d === C.monthEnd(d))),
    }[rule.FREQ]();
    if (fits && !e.except.includes(d)) out.push(d);
  }
  return out;
}

test("每种周期：日历响的日子和应用排的日子一天不差", () => {
  const end = "2028-03-31";                               // across a leap February and a common one
  const cases = {
    daily: { schedule: { kind: "daily" } },
    weekdays: { schedule: { kind: "weekdays", days: [1, 3, 0] } },
    trading: { schedule: { kind: "trading" } },
    every3: { schedule: { kind: "every_n", n: 3 } },
    anchored: { schedule: { kind: "every_n", n: 10, anchor: "2026-11-27" } },
    months: { schedule: { kind: "monthdays", days: [1, 15] } },
    month29: { schedule: { kind: "monthdays", days: [29] } },
    month30: { schedule: { kind: "monthdays", days: [30] } },
    month31: { schedule: { kind: "monthdays", days: [5, 31] } },
    month30and31: { schedule: { kind: "monthdays", days: [30, 31] } },
    month28and31: { schedule: { kind: "monthdays", days: [28, 31] } },
    monthEnds: { schedule: { kind: "monthdays", days: [28, 29, 30, 31] } },
    limited: { schedule: { kind: "daily", start: "2026-12-20", end: "2027-01-05" } },
  };
  for (const [name, def] of Object.entries(cases)) {
    const ix = C.buildIndex([mod(def)], [], { today });
    const planned = [...C.eachDay(today, end)].filter((d) => C.planOn(ix, "m", d).plan === "due");
    const rings = mine(ix).flatMap((e) => unroll(e, end)).sort();
    assert.ok(planned.length, name);
    assert.deepEqual(rings, planned, name);
  }
  // Any choice of days from the 26th on, alone or together: each due day rings once.
  for (let bits = 1; bits < 64; bits += 1) {
    const days = [26, 27, 28, 29, 30, 31].filter((_, i) => bits & (1 << i));
    const ix = C.buildIndex([mod({ schedule: { kind: "monthdays", days } })], [], { today });
    assert.deepEqual(mine(ix).flatMap((e) => unroll(e, end)).sort(), [...C.eachDay(today, end)].filter((d) => C.planOn(ix, "m", d).plan === "due"), days.join());
  }
});

test("休息、出差和休市日跳过；临时改目标照常提醒", () => {
  const ix = C.buildIndex([mod({ schedule: { kind: "trading" } }), off("rest", "2026-12-15"), off("travel", "2026-12-18", "2026-12-22"), off("target", "2026-12-16"),
    { ...off("holiday", "2026-12-25"), mid: "*" }], [], { today });
  const [e] = mine(ix);
  assert.deepEqual(e.except, ["2026-12-15", "2026-12-18", "2026-12-21", "2026-12-22", "2026-12-25"], "only days that would have rung");
  assert.deepEqual(unroll(e, "2026-12-29"), ["2026-12-14", "2026-12-16", "2026-12-17", "2026-12-23", "2026-12-24", "2026-12-28", "2026-12-29"]);
});

test("今天的时间还没过就从今天起；过了从下一次起；改动从生效日换新的时间", () => {
  const ix = C.buildIndex([mod({ remind: ["08:00", "20:30", "20:30", "25:00", ""] }), mod({ remind: ["21:15"] }, "2026-12-20")], [], { today });
  assert.deepEqual(mine(ix).map((e) => [e.uid, e.date, C.fmtHM(e.min), e.until]),
    [["m.0800", "2026-12-15", "08:00", "2026-12-19"], ["m.2030", "2026-12-14", "20:30", "2026-12-19"], ["m.2115.2026-12-20", "2026-12-20", "21:15", null]]);
  assert.deepEqual(mine(ix, C.atMinute(today, 9 * 60)).map((e) => e.date), ["2026-12-15", "2026-12-14", "2026-12-20"], "the same on the device clock, in any zone");
});

test("暂停、归档、没设时间、已经结束的模块都不进日历；待办和账本也不进", () => {
  for (const def of [{ status: "paused" }, { status: "archived" }, { remind: [] }, { schedule: { kind: "daily", end: "2026-12-13" } }, { schedule: { kind: "weekdays", days: [] } }]) {
    assert.deepEqual(mine(C.buildIndex([mod(def)], [], { today })), [], JSON.stringify(def));
  }
  // Paused now, back on 2026-12-20.
  const back = mine(C.buildIndex([mod({ status: "paused" }), mod({}, "2026-12-20")], [], { today }));
  assert.deepEqual(back.map((e) => e.date), ["2026-12-20"]);
  assert.deepEqual(reminderEvents(C.buildIndex([], [], { today }), now).map((e) => e.mid), ["market"], "only modules that are tracked and have a time");
  const weekly = mine(C.buildIndex([mod({ schedule: { kind: "weekly_n", n: 3 } })], [], { today }));
  assert.deepEqual([weekly[0].rrule, weekly[0].note], ["FREQ=DAILY", "每周任意 3 天，做够了可以不管。"]);
});

test("文件格式：CRLF、每行不超过 75 字节、当地时间、逗号分号转义、断开的行拼回去不变", () => {
  const name = "很长的名字，逗号, 分号; 反斜杠\\ 换行\n" + "一二三四五六七八九十".repeat(6) + "🎹";
  const ix = C.buildIndex([mod({ name, icon: "🎹", schedule: { kind: "daily", end: "2027-01-05" } }), off("rest", "2026-12-16")], [], { today });
  const text = calendarText(mine(ix), { now: new Date("2026-12-14T01:00:00Z"), url: "https://example.test/app/" });
  assert.ok(text.endsWith("END:VCALENDAR\r\n"));
  assert.ok(!/[^\r]\n/.test(text), "no bare line feed");
  const raw = text.split("\r\n");
  for (const line of raw) assert.ok(Buffer.byteLength(line) <= 75 && !line.includes("�"), line);
  const lines = text.replace(/\r\n /g, "").split("\r\n");
  const get = (k) => lines.filter((l) => l.startsWith(k));
  assert.deepEqual(get("SUMMARY:"), [`SUMMARY:🎹 ${name.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n")}`]);
  assert.deepEqual([...get("DTSTART"), ...get("DTEND"), ...get("RRULE"), ...get("EXDATE"), ...get("DTSTAMP")],
    ["DTSTART:20261214T203000", "DTEND:20261214T204500", "RRULE:FREQ=DAILY;UNTIL=20270105T235959", "EXDATE:20261216T203000", "DTSTAMP:20261214T010000Z"]);
  assert.deepEqual([get("BEGIN:").length, get("END:").length, get("TRIGGER"), get("UID")], [3, 3, ["TRIGGER:PT0S"], ["UID:m.2030@self-mngt"]]);
  // A later export of the same reminder keeps its id and has a higher sequence.
  const seq = (t) => Number(/SEQUENCE:(\d+)/.exec(calendarText(mine(ix), { now: new Date(t) }))[1]);
  assert.ok(seq("2026-12-14T01:01:00Z") > seq("2026-12-14T01:00:00Z") && seq("2036-12-14T01:00:00Z") < 2 ** 31);
  // 23:50 + 15 minutes ends on the next day.
  const late = calendarText(mine(C.buildIndex([mod({ remind: ["23:50"] })], [], { today })), { now: new Date(0) });
  assert.match(late, /DTSTART:20261214T235000\r\nDTEND:20261215T000500/);
});

test("文件里只有名字和时间，没有任何记录", () => {
  const entry = { v: 2, type: "entry", id: id(), mid: "m", date: today, at: now, rec: now, values: { note: "不能外传的内容" } };
  const summary = { v: 2, type: "summary", id: id(), date: today, rec: now, text: "日末总结也不能" };
  const note = { ...off("sick", "2026-12-20"), note: "病因" };
  const text = calendarText(reminderEvents(C.buildIndex([mod({}), entry, summary, note], [], { today }), now), { now: new Date(now) });
  assert.doesNotMatch(text.replace(/\r\n /g, ""), /不能|病因|生病|sick/);
});
