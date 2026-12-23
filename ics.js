// Calendar reminders. The app has no push server and cannot wake itself once the phone has closed it, so
// the reminder times of the modules can be saved as an iCalendar file (RFC 5545) and left to the phone's
// own calendar, which rings offline. The file holds module names and times, never a record.
//
// Times are "floating" (no zone): 20:30 rings at 20:30 wherever the phone is, the way the app counts days.
import { TRACKED, addDays, defAt, fmtHM, localParts, moduleIds, monthEnd, onPattern, parseHM, planOn } from "./core.js";

const DAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
const HORIZON = 1500;                           // days searched for a first occurrence: 29 February can be four years away
const MINUTES = 15;                             // length of an event: calendars hide events of zero length

const MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const SHORT = [4, 6, 9, 11];

/**
 * Days of the month. In the app "31" means the last day of a shorter month, while iCalendar skips months
 * without that day, so the days after the 28th need rules of their own. No two rules share a date: a
 * day that fits twice would ring twice.
 */
function monthRules(days) {
  const early = days.filter((d) => d <= 28);
  const late = days.filter((d) => d > 28);
  const last = (date) => date === monthEnd(date);
  const month = (date) => Number(date.slice(5, 7));
  const day = (date) => Number(date.slice(8, 10));
  const rule = (months, list) => ({ rrule: `FREQ=MONTHLY;${months.length < 12 ? `BYMONTH=${months.join(",")};` : ""}BYMONTHDAY=${list.join(",")}`,
    on: (date) => months.includes(month(date)) && list.includes(day(date)) });
  const out = early.length ? [rule(MONTHS, early)] : [];
  if (!late.length) return out;
  if (late.length === 1 && late[0] === 31 && !early.includes(28)) return [...out, { rrule: "FREQ=MONTHLY;BYMONTHDAY=-1", on: last }];
  const inShort = [...new Set(late.map((d) => Math.min(d, 30)))];
  if (late.includes(31)) out.push(rule(MONTHS.filter((m) => m !== 2 && !SHORT.includes(m)), late), rule(SHORT, inShort));
  else out.push(rule(MONTHS.filter((m) => m !== 2), late));
  // February has its last day left, unless that is the 28th and the 28th rings already.
  const feb = early.includes(28) ? "29" : "-1";
  return [...out, { rrule: `FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=${feb}`, on: (date) => month(date) === 2 && (feb === "29" ? day(date) === 29 : last(date)) }];
}

/** The repeating rules of one schedule: [{ rrule, on(date) }]. Most need one; days of the month can need more. */
function patterns(def) {
  const s = def.schedule || {};
  const numbers = (lo, hi) => [...new Set((s.days || []).map(Number))].filter((n) => n >= lo && n <= hi).sort((a, b) => a - b);
  const on = (date) => onPattern(def, date);
  switch (s.kind) {
    case "weekdays": {
      const days = numbers(0, 6);
      return days.length ? [{ rrule: `FREQ=WEEKLY;BYDAY=${days.map((d) => DAY[d]).join(",")}`, on }] : [];
    }
    case "trading": return [{ rrule: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", on }];
    case "every_n": {
      const n = Math.max(1, Number(s.n) || 1);
      return [{ rrule: `FREQ=DAILY${n > 1 ? `;INTERVAL=${n}` : ""}`, on }];
    }
    case "monthdays": return monthRules(numbers(1, 31));
    default: return [{ rrule: "FREQ=DAILY", on }];     // weekly_n too: any day may count toward the week
  }
}

/** The definitions in force from `today` on: [{ def, from, to }], `to` null for the last one. */
function periods(ix, mid, today) {
  const starts = [today, ...new Set((ix.revs.get(mid) || []).map((r) => r.from).filter((d) => d > today))].sort();
  return starts.map((from, i) => ({ def: defAt(ix, mid, from), from, to: i + 1 < starts.length ? addDays(starts[i + 1], -1) : null }));
}

function daysOff(ix, mid, from, to) {
  const out = new Set();
  for (const e of ix.exceptions) {
    if ((e.mid !== mid && e.mid !== "*") || e.kind === "target") continue;
    const end = [e.to || e.date, to].sort()[0];
    for (let d = e.date > from ? e.date : from; d <= end; d = addDays(d, 1)) out.add(d);
  }
  return [...out].sort();
}

/**
 * One repeating event per reminder time, from `now` on:
 * [{ uid, mid, name, date, min, rrule, until, except, note }]. Paused and archived modules have none.
 */
export function reminderEvents(ix, now) {
  const { date: today, min: clock } = localParts(now);
  const out = [];
  for (const mid of moduleIds(ix)) {
    periods(ix, mid, today).forEach(({ def, from, to }, k) => {
      if (!def || def.status !== "active" || !TRACKED.has(def.template || "custom")) return;
      const s = def.schedule || {};
      const until = [to, s.end].filter(Boolean).sort()[0] || null;
      const times = [...new Set((def.remind || []).map(parseHM).filter((m) => m !== null))].sort((a, b) => a - b);
      for (const min of times) {
        const parts = patterns(def);
        parts.forEach(({ rrule, on }, n) => {
          const stop = until || addDays(from, HORIZON);
          let date = from === today && min <= clock ? addDays(from, 1) : from;
          while (date <= stop && !(on(date) && ["due", "eligible"].includes(planOn(ix, mid, date).plan))) date = addDays(date, 1);
          if (date > stop) return;
          const except = daysOff(ix, mid, date, until || addDays(date, HORIZON)).filter((d) => on(d) && !["due", "eligible"].includes(planOn(ix, mid, d).plan));
          const note = s.kind === "weekly_n" ? `每周任意 ${Math.max(1, Number(s.n) || 1)} 天，做够了可以不管。` : "";
          out.push({ uid: [mid, fmtHM(min).replace(":", ""), k ? from : "", parts.length > 1 ? n + 1 : ""].filter((x) => x !== "").join("."),
            mid, name: `${def.icon || ""} ${def.name}`.trim(), date, min, rrule, until, except, note });
        });
      }
    });
  }
  return out;
}

const escape = (s) => String(s).replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
const stamp = (date, min) => `${addDays(date, Math.floor(min / 1440)).replace(/-/g, "")}T${fmtHM(min).replace(":", "")}00`;

/** A line may hold 75 octets. Longer ones continue on the next line after a space; a character is never split. */
function foldLine(line) {
  const size = new TextEncoder();
  const out = [""];
  let used = 0;
  for (const ch of line) {
    const n = size.encode(ch).length;
    if (used + n > 75) { out.push(" "); used = 1; }
    out[out.length - 1] += ch;
    used += n;
  }
  return out.join("\r\n");
}

/** The iCalendar text for those events. `url` is where a reminder leads back to. */
export function calendarText(events, { now = new Date(), url = "" } = {}) {
  const t = new Date(now);
  const utc = `${t.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//self-mngt//reminders//ZH", "CALSCALE:GREGORIAN", "METHOD:PUBLISH", "X-WR-CALNAME:自我管理提醒"];
  for (const e of events) {
    lines.push("BEGIN:VEVENT", `UID:${e.uid}@self-mngt`, `DTSTAMP:${utc}`,
      // Grows with time, so a later file replaces the same reminder where the calendar supports it.
      `SEQUENCE:${Math.max(0, Math.floor((t.getTime() - Date.UTC(2026, 0, 1)) / 60000))}`,
      `DTSTART:${stamp(e.date, e.min)}`, `DTEND:${stamp(e.date, e.min + MINUTES)}`,
      `RRULE:${e.rrule}${e.until ? `;UNTIL=${e.until.replace(/-/g, "")}T235959` : ""}`,
      ...e.except.map((d) => `EXDATE:${stamp(d, e.min)}`),
      `SUMMARY:${escape(e.name)}`, `DESCRIPTION:${escape([e.note, url ? `打开应用记一下：${url}` : "打开应用记一下。"].filter(Boolean).join("\n"))}`,
      "CLASS:PRIVATE", "TRANSP:TRANSPARENT",
      "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${escape(e.name)}`, "TRIGGER:PT0S", "END:VALARM", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return `${lines.map(foldLine).join("\r\n")}\r\n`;
}
