// V2 scheduling and progress, computed on the device. Pure functions only: no DOM, no storage,
// no network, so the same code runs in the browser and under `node --test`.
//
// Records (one JSON object per line in data/v2/*.jsonl, see sync.js):
//   module    a revision of one module's definition, effective from `from` (a date)
//   layout    home order and hidden list (latest wins)
//   entry     something recorded for a module on its own date (`date`), with
//             `at`  when the activity happened, `rec` when it was typed in (`rec0`: first typed in)
//   void      takes back an entry (`target`)
//   exception a day (or range) that is excused: rest | sick | travel | leave | holiday | target
//   summary   the optional end-of-day note for a date (latest wins)
//
// Every timestamp is written with the UTC offset of the phone at that moment (…+08:00), and is read
// back on that same clock. A review typed at 20:00 in Shanghai stays an on-time 20:00 review when the
// phone is in New York. Which record is newer is decided by the instant (Date.parse), never by
// comparing the text: 09:00-05:00 is later than 21:30+08:00.
//
// Legacy rows from data/floor/*.csv are read as exercise history and never written again.

export const GRACE_MIN = 15; // Original V2 records did not store their grace period.
export const LABEL = { ontime: "按时", late: "超时", backfill: "补记", missed: "漏记", exempt: "豁免", pending: "进行中", none: "未排期", paused: "暂停", rest: "未安排" };
export const EXC = { rest: "计划休息", sick: "生病", travel: "出差", leave: "请假", holiday: "休市", target: "临时调整目标" };

// ---------------------------------------------------------------- dates and clocks

const pad = (n) => String(n).padStart(2, "0");
// Called for every module and day of the history, so the usual shape skips the split.
function ymd(iso) {
  const s = String(iso);
  return s.length === 10 ? [Number(s.slice(0, 4)), Number(s.slice(5, 7)), Number(s.slice(8, 10))] : s.split("-").slice(0, 3).map(Number);
}
function utc(iso) { const [y, m, d] = ymd(iso); return Date.UTC(y, m - 1, d); }
export function addDays(iso, n) { return new Date(utc(iso) + n * 86400000).toISOString().slice(0, 10); }
export function diffDays(a, b) { return Math.round((utc(b) - utc(a)) / 86400000); }   // b - a
export function weekday(iso) { return new Date(utc(iso)).getUTCDay(); }               // 0 = Sunday
export function weekStart(iso) { return addDays(iso, -((weekday(iso) + 6) % 7)); }    // Monday
export function monthStart(iso) { return `${iso.slice(0, 7)}-01`; }
export function monthEnd(iso) { const [y, m] = ymd(iso); return addDays(m === 12 ? `${y + 1}-01-01` : `${y}-${pad(m + 1)}-01`, -1); }
export function isIsoDate(s) { return /^\d{4}-\d{2}-\d{2}$/.test(String(s)) && addDays(s, 0) === s; }
export function* eachDay(a, b) { for (let d = a; d <= b; d = addDays(d, 1)) yield d; }

/** Minutes east of UTC written in a timestamp (…+08:00 is 480), or null when it carries none. */
export function offsetOf(ts) {
  const m = typeof ts === "string" ? /T\d{2}:\d{2}.*([+-])(\d{2}):(\d{2})$/.exec(ts) : null;
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : null;
}

/**
 * Calendar date and minute of day of a timestamp (ISO string, number or Date), on its own clock: the
 * offset written in the text. A Date, a number or a "Z" time carries no local offset and is read on
 * the device clock. Pass `offset` to read a moment on another record's clock.
 */
export function localParts(ts, offset = offsetOf(ts)) {
  const d = new Date(ts);
  if (offset === null) {
    return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, min: d.getHours() * 60 + d.getMinutes() };
  }
  d.setTime(d.getTime() + offset * 60000);         // now the UTC fields show that clock
  return { date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, min: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

/** The instant of a timestamp, for "which one is newer". A missing or broken one counts as oldest. */
export function instant(ts) { return Date.parse(ts) || 0; }

/** Local time with its offset, e.g. 2026-11-27T15:40:00+08:00. */
export function isoLocal(ts = new Date()) {
  const d = new Date(ts);
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    + `${sign}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

/**
 * A timestamp for the clock time "YYYY-MM-DDTHH:MM" typed in a form, on the clock of `like` when that
 * carries an offset (the entry being corrected), else on the device clock.
 */
export function stampAt(local, like = null) {
  const zone = offsetOf(like);
  if (zone === null) return isoLocal(new Date(`${local}:00`));
  return `${local}:00${zone < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(zone) / 60))}:${pad(Math.abs(zone) % 60)}`;
}

/** The local moment `min` minutes after midnight of `date` (min may pass 1440). */
export function atMinute(date, min) { const [y, m, d] = ymd(date); return new Date(y, m - 1, d, 0, min); }

/** Clock minutes from midnight of `date` to `ts` (negative before, over 1440 on the next day), on the clock of `ts`. */
export function minutesFrom(date, ts, offset = offsetOf(ts)) {
  const p = localParts(ts, offset);
  return diffDays(date, p.date) * 1440 + p.min;
}

export function logicalDate(ts, cutoffHour = 4) {
  const p = localParts(ts);
  return p.min < cutoffHour * 60 ? addDays(p.date, -1) : p.date;
}

export function parseHM(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || "").trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}
export function fmtHM(min) { const x = ((min % 1440) + 1440) % 1440; return `${pad(Math.floor(x / 60))}:${pad(x % 60)}`; }
export function fmtLeft(min) {
  if (min < 60) return `${Math.max(0, Math.round(min))} 分钟`;
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return m ? `${h} 小时 ${m} 分` : `${h} 小时`;
}

// ---------------------------------------------------------------- built-in modules

export const FLOOR_RULE = { min: 20, ret: 10, restart: 5, weeklyHard: 3 };

export const MARKET_LEVELS = { mini: "极简", std: "标准", deep: "深度" };
export const MARKET_FIELDS = [
  { key: "state", label: "市场状态", type: "single", options: ["强势", "震荡", "弱势", "极端"], level: "mini", required: true },
  { key: "discipline", label: "执行纪律", type: "single", options: ["守住了", "有偏离", "破坏了", "今天无交易"], level: "mini", required: true },
  { key: "obs", label: "一句话观察", type: "text", level: "mini", required: true },
  { key: "facts", label: "市场事实", type: "text", level: "std", required: true, multiline: true },
  { key: "gap", label: "预期差", type: "text", level: "std", required: true, multiline: true },
  { key: "turnover", label: "成交额", type: "number", unit: "亿", level: "deep", required: true },
  { key: "up", label: "上涨家数", type: "number", unit: "家", level: "deep", required: true },
  { key: "down", label: "下跌家数", type: "number", unit: "家", level: "deep", required: true },
  { key: "style", label: "板块风格", type: "text", level: "deep", multiline: true },
  { key: "research", label: "研究笔记", type: "text", level: "deep", multiline: true },
  { key: "pnl", label: "当日盈亏（单独记录，不影响纪律）", type: "number", unit: "元", level: "mini" },
];
const LEVEL_RANK = { mini: 0, std: 1, deep: 2 };

export const EXERCISE_FIELDS = [
  { key: "minutes", label: "时长", type: "duration", unit: "分钟", required: true },
  { key: "item", label: "项目", type: "single", options: ["散步", "跑步", "力量", "骑行", "球类", "拉伸", "其他"] },
  { key: "intensity", label: "强度", type: "single", options: ["低", "中", "高"] },
  { key: "note", label: "备注", type: "text" },
];

export const FIELD_TYPES = { check: "勾选", count: "次数", duration: "时长（分钟）", number: "数值", rating: "评分 1–5", single: "单选", multi: "多选", text: "文本" };
export const SCHEDULE_KINDS = { daily: "每天", weekdays: "指定星期", weekly_n: "每周任意 N 天", every_n: "每隔 N 天", monthdays: "每月指定日期", trading: "交易日" };
export const STRICT = { free: "自由（只提醒）", flex: "柔性（可超时，会标注）", strict: "严格（只在窗口内算完成）" };
export const GOALS = { once: "完成一次", total: "累计次数或时长", weekly: "每周目标", fields: "必填项填齐", subtasks: "子任务全部完成" };

export const BUILTIN = [
  { mid: "todo", template: "todo", name: "待办事项", icon: "☑", status: "active", order: 8 },
  { mid: "exercise", template: "exercise", name: "锻炼", icon: "🏃", status: "active", order: 10,
    fields: EXERCISE_FIELDS, schedule: { kind: "daily" }, windows: [], windowMode: "any", remind: [], strict: "flex",
    goal: { kind: "total", field: "minutes", target: 20 }, floor: { ...FLOOR_RULE }, backfill: 3 },
  { mid: "market", template: "market", name: "市场复盘", icon: "📈", status: "active", order: 20,
    fields: MARKET_FIELDS, schedule: { kind: "trading" }, windows: [{ s: "15:30", e: "23:00" }], windowMode: "any", remind: ["20:30"],
    strict: "flex", goal: { kind: "fields" }, level: "std", backfill: 3 },
  { mid: "recall", template: "recall", name: "卡片复习", icon: "🗂", status: "active", order: 30, fields: [], schedule: { kind: "daily" },
    windows: [], windowMode: "any", remind: [], strict: "free", goal: { kind: "once" }, backfill: 0 },
  { mid: "rules", template: "rules", name: "规则", icon: "✅", status: "active", order: 40, fields: [], schedule: { kind: "daily" },
    windows: [], windowMode: "any", remind: [], strict: "free", goal: { kind: "once" }, backfill: 0 },
  { mid: "money", template: "money", name: "账本", icon: "💰", status: "active", order: 50, fields: [], schedule: { kind: "daily" },
    windows: [], windowMode: "any", remind: [], strict: "free", goal: { kind: "once" }, backfill: 0,
    categories: { out: ["餐饮", "交通", "购物", "居住", "医疗", "学习", "娱乐", "人情", "其他"], in: ["工资", "奖金", "理财", "报销", "其他"] } },
  { mid: "motto", template: "motto", name: "今日格言", icon: "📜", status: "active", order: 5, fields: [], schedule: { kind: "daily" },
    windows: [], windowMode: "any", remind: [], strict: "free", goal: { kind: "once" }, backfill: 0 },
];
/** Templates that are records-based (shown in the journal and stats). The others only link to their screens. */
export const TRACKED = new Set(["exercise", "market", "custom"]);

// ---------------------------------------------------------------- the record index

/**
 * Merge every source (remote file, local cache, pending queue) into one index.
 * Same id twice is one record, so a retried sync can never count twice.
 */
export function buildIndex(records, legacy = [], { cutoff = 4, today = null } = {}) {
  const byId = new Map();
  for (const r of records) if (r && r.id && !byId.has(r.id)) byId.set(r.id, r);
  const all = [...byId.values()];
  const voided = new Set(all.filter((r) => r.type === "void").map((r) => r.target));
  const replaced = new Map();
  for (const r of all) if (r.type === "entry" && r.replaces && !voided.has(r.id)) replaced.set(r.replaces, r.id);

  const revs = new Map();
  let layout = null;
  const entries = new Map();      // mid -> date -> [entry]
  const exceptions = [];
  const summaries = new Map();
  const holidays = new Set();
  for (const r of all) {
    if (voided.has(r.id)) continue;
    if (r.type === "module" && r.def && r.mid) {
      if (!revs.has(r.mid)) revs.set(r.mid, []);
      revs.get(r.mid).push(r);
    } else if (r.type === "layout") {
      if (!layout || instant(r.rec) >= instant(layout.rec)) layout = r;
    } else if (r.type === "entry") {
      if (replaced.has(r.id)) continue;
      if (!entries.has(r.mid)) entries.set(r.mid, new Map());
      const m = entries.get(r.mid);
      if (!m.has(r.date)) m.set(r.date, []);
      m.get(r.date).push(r);
    } else if (r.type === "exception") {
      if (!isIsoDate(r.date) || (r.to && !isIsoDate(r.to))) continue;      // written by hand and not a date
      exceptions.push(r);
      if (r.kind === "holiday") for (const d of eachDay(r.date, r.to || r.date)) holidays.add(d);
    } else if (r.type === "summary") {
      const prev = summaries.get(r.date);
      if (!prev || instant(r.rec) >= instant(prev.rec)) summaries.set(r.date, r);
    }
  }
  // `rec` has a resolution of one second, so equal times are common: they keep the order they were written in.
  for (const list of revs.values()) list.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : instant(a.rec) - instant(b.rec)));
  for (const m of entries.values()) for (const list of m.values()) list.sort((a, b) => instant(a.at || a.rec) - instant(b.at || b.rec));

  // Legacy floor rows: exercise minutes and excused days, read only. A void record can still hide one.
  const legacyRows = legacy.filter((row) => row && !voided.has(row.id));
  // First date each module has anything recorded: a built-in module starts there.
  const first = new Map();
  const seen = (mid, d) => { if (mid && isIsoDate(d) && (!first.has(mid) || d < first.get(mid))) first.set(mid, d); };
  for (const [mid, list] of revs) seen(mid, list[0].from);
  for (const [mid, m] of entries) for (const d of m.keys()) seen(mid, d);
  for (const e of exceptions) if (e.mid !== "*") seen(e.mid, e.date);
  for (const row of legacyRows) seen("exercise", row.date);
  // `memo` holds walks over the whole history (recoverySeries): every screen of one render shares them.
  return { cutoff, today, revs, layout, entries, exceptions, summaries, holidays, legacy: legacyRows, byId, voided, first, memo: new Map() };
}

/** Every module id known: built-ins first, then anything defined in the records. */
export function moduleIds(ix) {
  const ids = BUILTIN.map((b) => b.mid);
  for (const mid of ix.revs.keys()) if (!ids.includes(mid)) ids.push(mid);
  return ids;
}

/** The definition in force on `date` (latest revision whose `from` is not after it). */
export function defAt(ix, mid, date) {
  const list = ix.revs.get(mid) || [];
  let hit = null;
  for (const r of list) if (r.from <= date) hit = r;
  if (hit) return { ...hit.def, mid, from: hit.from, rev: hit.id };
  const builtin = BUILTIN.find((b) => b.mid === mid);
  if (builtin) return { ...builtin, from: "2000-01-01", rev: "builtin" };
  return null;                                   // custom module that did not exist yet
}

/**
 * First date a module exists. A custom module: its first revision. A built-in module: its first
 * record, or today when it has none yet, so days before someone started are never counted as missed.
 */
export function createdOn(ix, mid) {
  const list = ix.revs.get(mid) || [];
  if (BUILTIN.some((b) => b.mid === mid)) return ix.first.get(mid) || ix.today || "2000-01-01";
  return list.length ? list[0].from : null;
}

/** Latest definition (what the module page edits). */
export function latestDef(ix, mid) {
  const list = ix.revs.get(mid) || [];
  if (list.length) { const r = list[list.length - 1]; return { ...r.def, mid, from: r.from, rev: r.id }; }
  const builtin = BUILTIN.find((b) => b.mid === mid);
  return builtin ? { ...builtin, from: "2000-01-01", rev: "builtin" } : null;
}

export function homeOrder(ix) {
  const ids = moduleIds(ix);
  const order = ix.layout && Array.isArray(ix.layout.order) ? ix.layout.order : [];
  const hidden = new Set(ix.layout && Array.isArray(ix.layout.hidden) ? ix.layout.hidden : []);
  const rank = (mid) => { const i = order.indexOf(mid); return i >= 0 ? i : 1000 + ((latestDef(ix, mid) || {}).order || 0); };
  return { ids: ids.slice().sort((a, b) => rank(a) - rank(b)), hidden };
}

export function entriesOn(ix, mid, date) { return ((ix.entries.get(mid) || new Map()).get(date)) || []; }

function exceptionsOn(ix, mid, date) {
  return ix.exceptions.filter((e) => (e.mid === mid || e.mid === "*") && e.date <= date && (e.to || e.date) >= date);
}

// ---------------------------------------------------------------- schedule and windows

/** Does the repeating pattern of a definition fall on `date`? Closures and days off come on top (planOn). */
export function onPattern(def, date, created = null) {
  const s = def.schedule || { kind: "daily" };
  const wd = weekday(date);
  switch (s.kind) {
    case "weekdays": return (s.days || []).map(Number).includes(wd);
    case "every_n": {
      const n = Math.max(1, Number(s.n) || 1);
      const k = diffDays(s.anchor || s.start || def.from || created || date, date);
      return k >= 0 && k % n === 0;
    }
    case "monthdays": {
      const days = (s.days || []).map(Number);
      const d = Number(date.slice(8, 10));
      const last = Number(monthEnd(date).slice(8, 10));
      return days.includes(d) || (d === last && days.some((x) => x > last));
    }
    case "trading": return wd >= 1 && wd <= 5;
    default: return true;                          // daily, and weekly_n: any day may count
  }
}

/**
 * What a date means for a module: none (not scheduled), paused, exempt, due, or eligible
 * (weekly_n: any day may count toward the week).
 */
export function planOn(ix, mid, date) {
  const def = defAt(ix, mid, date);
  if (!def) return { plan: "none", def };
  const created = createdOn(ix, mid);
  if (created && date < created) return { plan: "none", def };
  if (def.status === "archived") return { plan: "none", def, archived: true };
  const s = def.schedule || { kind: "daily" };
  if (s.start && date < s.start) return { plan: "none", def };
  if (s.end && date > s.end) return { plan: "none", def };
  const holiday = s.kind === "trading" && ix.holidays.has(date);
  if (holiday || !onPattern(def, date, created)) return { plan: "none", def, holiday };
  if (def.status === "paused") return { plan: "paused", def };
  const exc = exceptionsOn(ix, mid, date).filter((e) => e.kind !== "target" && e.kind !== "holiday");
  if (exc.length) return { plan: "exempt", def, exception: exc[exc.length - 1] };
  // weekly_n and weekly goals are owed per week, so no single day is due on its own.
  return { plan: s.kind === "weekly_n" || (def.goal || {}).kind === "weekly" ? "eligible" : "due", def };
}

/** Target override for one day (临时调整目标), or null. */
export function targetOverride(ix, mid, date) {
  const t = exceptionsOn(ix, mid, date).filter((e) => e.kind === "target" && Number(e.value) > 0);
  return t.length ? Number(t[t.length - 1].value) : null;
}

/**
 * The windows of `date` in minutes from its midnight. A window whose end is not after its start
 * runs past midnight (end + 1440) and belongs to the day it opened. No window: the whole logical day.
 */
export function windowsOn(def, date, cutoff = 4) {
  const wd = weekday(date);
  const out = [];
  (def.windows || []).forEach((w, idx) => {
    if (Array.isArray(w.days) && w.days.length && !w.days.map(Number).includes(wd)) return;
    const s = parseHM(w.s);
    let e = parseHM(w.e);
    if (s === null || e === null) return;
    if (e <= s) e += 1440;
    out.push({ idx, s, e, cross: e > 1440, label: `${fmtHM(s)}–${e > 1440 ? "次日 " : ""}${fmtHM(e)}` });
  });
  if (!out.length) out.push({ idx: -1, s: cutoff * 60, e: cutoff * 60 + 1439, allDay: true, label: "全天" });
  return out;
}

export function dayEnd(def, date, cutoff = 4, wins = windowsOn(def, date, cutoff)) {
  return Math.max(cutoff * 60 + 1439, ...wins.map((w) => w.e));
}

/**
 * The date a moment belongs to for one module: an explicitly configured cross-midnight window
 * belongs to the day it opened; anything else follows the usual day cut-off.
 */
export function belongDate(ix, mid, ts) {
  const cal = localParts(ts).date;
  const prev = addDays(cal, -1);
  const p = planOn(ix, mid, prev);
  if (p.def && p.plan !== "none") {
    for (const w of windowsOn(p.def, prev, ix.cutoff)) {
      if (w.cross && !w.allDay) {
        const m = minutesFrom(prev, ts);
        if (m >= w.s && m <= w.e) return prev;
      }
    }
  }
  // An explicit early morning window can start before the default day cutoff.
  const current = planOn(ix, mid, cal);
  if (current.def && current.plan !== "none" && windowsOn(current.def, cal, ix.cutoff)
    .some((w) => !w.allDay && minutesFrom(cal, ts) >= w.s)) return cal;
  return logicalDate(ts, ix.cutoff);
}

// ---------------------------------------------------------------- one entry, one day

/**
 * How an entry stands against its day: ontime, late (outside the windows, typed the same day)
 * or backfill (typed after its window or after the day closed). `counts` says whether it may
 * count toward the goal under the module's mode.
 */
export function classify(def, date, entry, cutoff = 4, wins = windowsOn(def, date, cutoff)) {
  const mode = def.strict || "flex";
  const end = dayEnd(def, date, cutoff, wins);
  // Both times are read on the clock of the activity, so typing it in after a flight changes nothing.
  const zone = offsetOf(entry.at || entry.rec);
  const at = minutesFrom(date, entry.at || entry.rec, zone);
  const rec = minutesFrom(date, entry.rec0 || entry.rec || entry.at, zone);
  const grace = entry.graceMin ?? GRACE_MIN;
  const chosen = Number.isInteger(entry.win) ? wins.find((w) => w.idx === entry.win) : null;
  const inside = wins.find((w) => at >= w.s && at <= w.e && (!chosen || w.idx === chosen.idx)) || null;
  const nearest = () => wins.reduce((best, w) => {
    const dist = at < w.s ? w.s - at : at > w.e ? at - w.e : 0;
    return !best || dist < best.dist ? { w, dist } : best;
  }, null).w;
  const win = inside || chosen || nearest();
  if (mode === "free") return { label: rec <= end + grace ? "ontime" : "backfill", win: win.idx, counts: true };
  if (inside) {
    if (rec >= inside.s && rec <= inside.e + grace) return { label: "ontime", win: inside.idx, counts: true };
    return { label: "backfill", win: inside.idx, counts: mode === "flex" };
  }
  return { label: rec <= end + grace ? "late" : "backfill", win: win.idx, counts: mode === "flex" };
}

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }

/** Is a field filled in? */
export function filled(field, v) {
  if (field.type === "check") return v === true;
  if (field.type === "multi") return Array.isArray(v) && v.length > 0;
  if (["count", "duration", "number", "rating"].includes(field.type)) return v !== "" && v !== null && v !== undefined && Number.isFinite(Number(v));
  return typeof v === "string" ? v.trim().length > 0 : v !== undefined && v !== null && v !== "";
}

/** Fields that apply to an entry (the market review hides the levels above the one chosen). */
export function fieldsFor(def, level) {
  if (def.template !== "market") return def.fields || [];
  const lv = LEVEL_RANK[level || def.level || "std"] ?? 1;
  return (def.fields || MARKET_FIELDS).filter((f) => (LEVEL_RANK[f.level || "mini"] ?? 0) <= lv);
}

/** Missing required fields, by label. An empty list means the entry is complete. */
export function missingFields(def, values, level) {
  const v = values || {};
  const out = fieldsFor(def, level).filter((f) => f.required && !filled(f, v[f.key])).map((f) => f.label);
  // No trade is still a complete review: the trade-only fields are optional then.
  return out;
}

function goalTarget(def, override) {
  if (override) return override;
  return num((def.goal || {}).target) || 1;
}

function entryAmount(def, e) {
  const g = def.goal || {};
  const f = (def.fields || []).find((x) => x.key === g.field);
  const v = (e.values || {})[g.field];
  if (!f) return 1;
  if (f.type === "check") return v === true ? 1 : 0;
  if (f.type === "count" && (v === "" || v === undefined)) return 1;
  return num(v);
}

/** What a total counts: 分钟, 次, or the unit the user gave the field. */
export function goalUnit(def) {
  const f = (def.fields || []).find((x) => x.key === (def.goal || {}).field);
  return f ? (f.type === "duration" ? "分钟" : f.unit || (f.type === "count" ? "次" : "")) : "次";
}

/** Progress of a set of entries toward the day goal: { value, target, met, unit }. */
export function progress(def, entries, { override = null, target = null } = {}) {
  const g = def.goal || { kind: "once" };
  const f = (def.fields || []).find((x) => x.key === g.field);
  const unit = goalUnit(def);
  const complete = entries.filter((e) => e.status !== "draft" && !missingFields(def, e.values, e.level).length);
  switch (g.kind) {
    case "total": {
      const t = target ?? goalTarget(def, override);
      const value = complete.reduce((s, e) => s + entryAmount(def, e), 0);
      return { value, target: t, met: value >= t, unit };
    }
    case "weekly": {
      const value = complete.reduce((s, e) => s + (f ? entryAmount(def, e) : 1), 0);
      return { value, target: goalTarget(def, override), met: complete.length > 0, unit, weekly: true };
    }
    case "subtasks": {
      const items = g.items || [];
      const got = new Set();
      for (const e of complete) for (const x of [].concat((e.values || {})[g.field] || [])) got.add(x);
      const value = items.filter((x) => got.has(x)).length;
      const t = Math.min(target ?? override ?? items.length, items.length);
      return { value, target: t, met: items.length > 0 && value >= t, unit: "项" };
    }
    case "fields":
    case "once":
    default:
      return { value: complete.length ? 1 : 0, target: 1, met: complete.length > 0, unit: "" };
  }
}

const TIER = ["ontime", "late", "backfill"];

/**
 * The entries of one day set against its windows: { wins, each, opts, marked, counting, meet }, where
 * `meet(list)` measures some of them by the day goal (`extra.target` replaces it).
 */
function sortDay(ix, mid, def, date, entries, extra = {}) {
  const wins = windowsOn(def, date, ix.cutoff);
  const each = def.windowMode === "each" && wins.length > 1;
  const opts = { override: extra.target ?? targetOverride(ix, mid, date), target: extra.target ?? null };
  const marked = entries.map((e) => ({ e, c: classify(def, date, e, ix.cutoff, wins) }));
  const meet = (list) => {
    if (!each) return progress(def, list.map((x) => x.e), opts);
    const per = wins.map((w) => progress(def, list.filter((x) => x.c.win === w.idx).map((x) => x.e), opts));
    return { met: per.every((x) => x.met), value: per.filter((x) => x.met).length, target: per.length, unit: "个时段", per };
  };
  return { wins, each, opts, marked, counting: marked.filter((x) => x.c.counts), meet };
}

/** Best tier that meets the goal: on time only, then with late ones, then with backfills. Null when none does. */
function tierOf({ counting, meet }) {
  return TIER.find((tier, i) => meet(counting.filter((x) => TIER.indexOf(x.c.label) <= i)).met) || null;
}

/**
 * Evaluate one module on one date. `today` is the open logical date; earlier dates are closed.
 * Returns { plan, status, label, progress, windows: [{ ...window, progress, met, label }], entries }.
 */
export function evalDay(ix, mid, date, today, extra = {}) {
  const p = planOn(ix, mid, date);
  const def = p.def;
  const entries = entriesOn(ix, mid, date).filter((e) => e.status !== "draft");
  const base = { plan: p.plan, def, entries, exception: p.exception || null, holiday: Boolean(p.holiday) };
  if (!def) return { ...base, status: "none" };
  const day = sortDay(ix, mid, def, date, entries, extra);
  const { wins, each, opts, marked, counting } = day;
  const label = tierOf(day);
  const windows = wins.map((w) => {
    const mine = counting.filter((x) => !each || x.c.win === w.idx);
    return { ...w, progress: progress(def, mine.map((x) => x.e), opts) };
  });
  let status;
  if (p.plan === "none") status = label ? label : "none";
  else if (p.plan === "paused") status = "paused";
  else if (p.plan === "exempt") status = label || "exempt";
  else if (label) status = label;
  else if (p.plan === "eligible") status = date < today ? "rest" : "pending";
  else status = date < today ? "missed" : "pending";
  return { ...base, status, label, progress: day.meet(counting), windows, marked, each };
}

// ---------------------------------------------------------------- never miss twice

/**
 * A missed day lowers the next goal, so that coming back is easy: half after one missed day, a
 * quarter after two or more. For exercise that is the 20 / 10 / 5 of the Python engine (lifesci/floor.py).
 *
 * `def.recover` holds a custom module's own steps ({ ret, restart }, blank for the default), or false
 * when a smaller dose makes no sense. Definitions saved before this rule existed have neither. They
 * follow it from this date on, so the days before it keep the verdict they had.
 */
export const RECOVERY_SINCE = "2026-12-24";

/** Is this module owed on single days? weekly_n and weekly goals are owed per week and miss no day. */
export function owedDaily(def) {
  return Boolean(def) && TRACKED.has(def.template || "custom")
    && (def.schedule || {}).kind !== "weekly_n" && (def.goal || {}).kind !== "weekly";
}

/** The three steps of one day: { full, ret, restart }. Goals without an amount have one step. */
export function recoverySteps(def, date = "9999-12-31") {
  if (def.template === "exercise") {
    const r = { ...FLOOR_RULE, ...def.floor };
    return { full: r.min, ret: r.ret, restart: r.restart };
  }
  const g = def.goal || {};
  const full = g.kind === "total" ? goalTarget(def, null) : g.kind === "subtasks" ? (g.items || []).length : 1;
  const set = def.recover ?? (date >= RECOVERY_SINCE ? {} : false);
  if (!set || !owedDaily(def)) return { full, ret: full, restart: full };
  const step = (n, share, cap) => Math.min(cap, num(n) > 0 ? num(n) : Math.ceil(full / share));
  const ret = step(set.ret, 2, full);
  return { full, ret, restart: step(set.restart, 4, ret) };
}

/** What closes a day, in words: "10 分钟", "2 项", "写一份极简复盘", "完成一次". */
export function doseText(def, need) {
  if (def.template === "market") return "写一份极简复盘";
  const g = def.goal || {};
  if (g.kind === "subtasks") return `${need} 项`;
  if (g.kind !== "total") return "完成一次";
  const each = def.windowMode === "each" && (def.windows || []).length > 1 && def.template !== "exercise";
  return `${each ? "每个时段 " : ""}${need} ${goalUnit(def)}`.trim();
}

function whyText(def, need, { over, misses, lastExcuse }) {
  const dose = doseText(def, need).replace(/^(?=\d)/, " ");      // a space before a number, none before a word
  if (over) return `今天临时把目标调成${dose}。`;
  if (!misses) return lastExcuse ? `前面是${lastExcuse}，不算漏，目标照常${dose}。` : `目标照常${dose}。`;
  if (misses > 1) return `已经连续漏了 ${misses} 天${lastExcuse ? `（${lastExcuse}不计入）` : ""}，今天${dose}重新开始。`;
  if (lastExcuse === LABEL.none) return `上次漏了一天，今天${dose}就算接上。`;
  return lastExcuse ? `之前漏了一天，之后的${lastExcuse}不计入，今天${dose}就算接上。` : `昨天漏了一天，今天${dose}就算接上。`;
}

/**
 * Walk a module's days from its first one up to `upTo` and carry the missed-day count along.
 * Sick, travel, leave, planned rest, pauses and unscheduled days freeze the count.
 * `judge(day)` decides how a day went; `steps(def, date)` gives its three goals.
 * Returns Map(date -> { need, full, misses, lastMiss, reason, kind, excuse, ok, … }), where kind is
 * done | miss | open | rest | exempt | eligible | none | paused.
 */
function walk(ix, mid, upTo, steps, judge) {
  const out = new Map();
  let misses = 0;
  let lastExcuse = null;
  let lastMiss = null;
  for (let d = ix.first.get(mid) || upTo; d <= upTo; d = addDays(d, 1)) {
    const { plan, def, exception } = planOn(ix, mid, d);
    if (!def) continue;
    const r = steps(def, d);
    const over = targetOverride(ix, mid, d);
    const need = over || (misses === 0 ? r.full : misses === 1 ? r.ret : r.restart);
    const day = { need, full: r.full, misses, lastMiss: misses ? lastMiss : null, reason: whyText(def, need, { over, misses, lastExcuse }) };
    const { kind, excuse = null, ...more } = judge({ d, plan, def, exception, need });
    out.set(d, { ...day, ...more, ok: kind === "done" || kind === "rest", kind, excuse });
    if (d === upTo) break;
    if (kind === "done") { misses = 0; lastExcuse = null; }
    else if (kind === "miss") { misses += 1; lastExcuse = null; lastMiss = d; }
    // A flexible weekly schedule has no individual missed days, even when the week falls short.
    else lastExcuse = EXC[excuse] || (kind === "rest" ? EXC.rest : kind === "paused" ? LABEL.paused : LABEL.none);
  }
  return out;
}

/**
 * Exercise: minutes from the old ledger count too, and seven days with enough hard sessions make an
 * unlogged day a planned rest. The days also carry { minutes, legacyMinutes }.
 */
export function exerciseSeries(ix, upTo, rule = null) {
  const floor = (def) => ({ ...FLOOR_RULE, ...def.floor, ...rule });
  const minutes = new Map();
  const legacy = new Map();
  const hard = new Set();
  const excused = new Map();
  const add = (d, m, isHard) => { minutes.set(d, (minutes.get(d) || 0) + m); if (isHard) hard.add(d); };
  for (const row of ix.legacy) {
    if (row.kind === "sick" || row.kind === "travel") excused.set(row.date, row.kind);
    else if (row.kind === "move" || row.kind === "hard") {
      const amount = Number(row.minutes) || floor(defAt(ix, "exercise", row.date)).min;
      legacy.set(row.date, (legacy.get(row.date) || 0) + amount);
      add(row.date, amount, row.kind === "hard");
    }
  }
  const m = ix.entries.get("exercise") || new Map();
  for (const [d, list] of m) {
    const def = defAt(ix, "exercise", d);
    for (const e of list) {
      if (e.status === "draft") continue;
      if (!classify(def, d, e, ix.cutoff).counts) continue;
      const v = e.values || {};
      add(d, num(v.minutes), v.intensity === "中" || v.intensity === "高");
    }
  }
  const restByHard = (d, threshold) => {
    if (hard.size < threshold) return false;
    let n = 0;
    for (let i = 0; i < 7; i += 1) if (hard.has(addDays(d, -i))) n += 1;
    return n >= threshold;
  };
  const steps = (def, d) => recoverySteps({ ...def, floor: floor(def) }, d);
  return walk(ix, "exercise", upTo, steps, ({ d, plan, def, exception, need }) => {
    const got = minutes.get(d) || 0;
    const excuse = exception?.kind || excused.get(d) || null;
    const each = def.windowMode === "each" && windowsOn(def, d, ix.cutoff).length > 1;
    let kind;
    if (plan === "none" || plan === "paused") kind = plan;
    else if (excuse) kind = "exempt";
    else if (got >= need && (!each || evalDay(ix, "exercise", d, upTo, { target: need }).progress.met)) kind = "done";
    else if (restByHard(d, floor(def).weeklyHard)) kind = "rest";
    else if (plan === "eligible") kind = "eligible";
    else kind = d < upTo ? "miss" : "open";
    return { kind, excuse, minutes: got, legacyMinutes: legacy.get(d) || 0 };
  });
}

/** The same walk for any tracked module, kept for the life of the index. */
export function recoverySeries(ix, mid, upTo) {
  const key = `${mid}|${upTo}`;
  if (!ix.memo.has(key)) {
    ix.memo.set(key, mid === "exercise" ? exerciseSeries(ix, upTo)
      : walk(ix, mid, upTo, recoverySteps, ({ d, plan, def, exception, need }) => {
        if (plan === "none" || plan === "paused") return { kind: plan };
        if (plan === "exempt") return { kind: "exempt", excuse: exception.kind };
        const entries = entriesOn(ix, mid, d).filter((e) => e.status !== "draft");
        if (entries.length && tierOf(sortDay(ix, mid, def, d, entries, { target: need }))) return { kind: "done" };
        return { kind: plan === "eligible" ? "eligible" : d < upTo ? "miss" : "open" };
      }));
  }
  return ix.memo.get(key);
}

/** Exercise for one date: the day evaluation with the floor target filled in. */
export function evalExercise(ix, date, today, series = null) {
  const min = defAt(ix, "exercise", date).floor?.min || FLOOR_RULE.min;
  const s = (series || recoverySeries(ix, "exercise", today > date ? today : date)).get(date)
    || { need: min, full: min, misses: 0, reason: `目标照常 ${min} 分钟。`, minutes: 0 };
  const ev = evalDay(ix, "exercise", date, today, { target: s.need });
  // Legacy rows (data/floor) have no times: their minutes count as on time for their own date.
  const legacyMin = s.legacyMinutes;
  if (legacyMin && !ev.each) {
    const value = (ev.progress ? ev.progress.value : 0) + legacyMin;
    ev.progress = { ...(ev.progress || {}), value, target: s.need, met: value >= s.need, unit: "分钟" };
    if (value >= s.need) {
      // If newer entries complete a partial old row, retain their late/backfill label.
      let amount = legacyMin;
      for (const tier of TIER) {
        for (const { e, c } of ev.marked) if (c.counts && c.label === tier) amount += num(e.values?.minutes);
        if (amount >= s.need) { ev.label = tier; ev.status = tier; break; }
      }
    }
  }
  if (s.kind === "rest" || s.kind === "exempt") {
    ev.plan = "exempt";
    ev.autoRest = s.kind === "rest";
    if (!ev.exception && s.excuse) ev.exception = { kind: s.excuse };
  }
  if (ev.plan === "none" || ev.plan === "paused" || ev.plan === "exempt") {
    ev.status = ev.plan;
    ev.label = null;
  }
  return { ...ev, floor: s, recovery: s };
}

/**
 * Evaluate any module on a date. A day owed after a missed one is judged by its lowered goal, and
 * carries the walk's entry for that day as `recovery`.
 */
export function evaluate(ix, mid, date, today) {
  if (mid === "exercise") return evalExercise(ix, date, today, recoverySeries(ix, mid, today));
  const def = defAt(ix, mid, date);
  const day = owedDaily(def) && date <= today ? recoverySeries(ix, mid, today).get(date) : null;
  if (!day) return evalDay(ix, mid, date, today);
  const lowered = day.misses > 0 && (day.kind === "done" || day.kind === "miss" || day.kind === "open");
  return { ...evalDay(ix, mid, date, today, lowered ? { target: day.need } : {}), recovery: day };
}

/**
 * The way back for one task of todayTasks, or null: { need, full, text, yesterday }.
 * Only for days that are owed, still open, and follow a missed one.
 */
export function comeback(task) {
  const { ev, def, date, section } = task;
  const day = ev && ev.recovery;
  if (!day || !day.misses || day.kind !== "open" || section === "done" || section === "off") return null;
  if (def.recover === false || (section === "past" && def.strict === "strict")) return null;
  return { need: day.need, full: day.full, misses: day.misses, text: doseText(def, day.need), yesterday: day.lastMiss === addDays(date, -1) };
}

/**
 * Never miss twice, counted over [from, to]. `saves`: single misses followed by a done day the next
 * time it was due. `breaches`: single misses that became two in a row. A miss whose next day is still
 * open is in neither. `weeks`: missed days in each calendar week that had a day due. Null when no day was due.
 */
export function recoveryStats(ix, mid, from, to, today) {
  const last = to < today ? to : today;
  const days = [...recoverySeries(ix, mid, today)].filter(([d, s]) => ["done", "miss", "open"].includes(s.kind) && owedDaily(defAt(ix, mid, d)));
  const res = { saves: 0, breaches: 0, open: 0, missed: 0, weeks: [] };
  days.forEach(([d, s], i) => {
    if (d < from || d > last) return;
    const ws = weekStart(d);
    if (res.weeks.at(-1)?.from !== ws) res.weeks.push({ from: ws, missed: 0 });
    if (s.kind !== "miss") return;
    res.missed += 1;
    res.weeks.at(-1).missed += 1;
    if (s.misses) return;                                    // not the first of a run
    const next = days[i + 1];
    if (!next || next[1].kind === "open") res.open += 1;
    else if (next[1].kind === "done") res.saves += 1;
    else res.breaches += 1;
  });
  return res.weeks.length ? res : null;
}

// ---------------------------------------------------------------- weeks (weekly_n and weekly goals)

export function weekProgress(ix, mid, date, today) {
  const ws = weekStart(date);
  const def = defAt(ix, mid, date);
  if (!def) return null;
  const s = def.schedule || {};
  const g = def.goal || {};
  let days = 0;
  let total = 0;
  let exempt = 0;
  let eligible = 0;
  for (let i = 0; i < 7; i += 1) {
    const d = addDays(ws, i);
    const ev = evaluate(ix, mid, d, today);
    if (ev.plan === "exempt" || ev.plan === "paused") exempt += 1;
    if (ev.plan === "eligible" || ev.plan === "due") eligible += 1;
    if (ev.label) days += 1;
    if (g.kind === "weekly") total += ev.progress ? ev.progress.value : 0;
  }
  if (s.kind === "weekly_n") {
    const need = Math.min(Math.max(1, Number(s.n) || 1), eligible);
    return { kind: "days", value: Math.min(days, need), raw: days, target: need, met: days >= need, exempt };
  }
  if (g.kind === "weekly") return { kind: "total", value: total, target: num(g.target) || 1, met: total >= (num(g.target) || 1) };
  return null;
}

// ---------------------------------------------------------------- the market review

/** Next trading date after `date` (weekdays without a configured closure). */
export function nextTradingDay(ix, date) {
  let d = addDays(date, 1);
  for (let i = 0; i < 30; i += 1) {
    const wd = weekday(d);
    if (wd >= 1 && wd <= 5 && !ix.holidays.has(d)) return d;
    d = addDays(d, 1);
  }
  return d;
}

export function prevTradingDay(ix, date) {
  let d = addDays(date, -1);
  for (let i = 0; i < 30; i += 1) {
    const wd = weekday(d);
    if (wd >= 1 && wd <= 5 && !ix.holidays.has(d)) return d;
    d = addDays(d, -1);
  }
  return d;
}

/**
 * Questions left for later, as seen on `date`: { due: [...], later: [...] }.
 * A question is closed by 符合预期 or 不符合预期; 尚无法判断 keeps it open for the next review.
 * Each item: { qid, text, from, due, history: [{ date, verdict, reason }] }.
 */
export function questionsFor(ix, date, mid = "market") {
  const m = ix.entries.get(mid) || new Map();
  const asked = [];
  const verdicts = new Map();
  for (const [d, list] of m) {
    for (const e of list) {
      if (e.status === "draft") continue;
      const v = e.values || {};
      (v.questions || []).forEach((q, i) => {
        if (!q || !String(q.text || "").trim()) return;
        asked.push({ qid: q.qid || `${e.id}:${i}`, text: q.text, from: d, due: q.due || nextTradingDay(ix, d) });
      });
      for (const c of v.checks || []) {
        if (!c || !c.qid) continue;
        if (!verdicts.has(c.qid)) verdicts.set(c.qid, []);
        verdicts.get(c.qid).push({ date: d, verdict: c.verdict, reason: c.reason || "" });
      }
    }
  }
  const due = [];
  const later = [];
  const closed = [];
  for (const q of asked) {
    if (q.from >= date) continue;
    const hist = (verdicts.get(q.qid) || []).filter((h) => h.date < date).sort((a, b) => (a.date < b.date ? -1 : 1));
    const item = { ...q, history: hist };
    const last = hist[hist.length - 1];
    if (last && (last.verdict === "yes" || last.verdict === "no")) closed.push(item);
    else if (q.due <= date) due.push(item);
    else later.push(item);
  }
  return { due, later, closed };
}

export const VERDICT = { yes: "符合预期", no: "不符合预期", unknown: "尚无法判断" };

// ---------------------------------------------------------------- today

/**
 * The open task for every module at `now`: which date it is for and where it sits now
 * (now | later | past | done). Sorted by the user's order within each section.
 */
export function todayTasks(ix, now, { includeHidden = false } = {}) {
  const { ids, hidden } = homeOrder(ix);
  const out = [];
  for (const mid of ids) {
    if (!includeHidden && hidden.has(mid)) continue;
    const date = belongDate(ix, mid, now);
    const today = logicalDate(now, ix.cutoff) > date ? logicalDate(now, ix.cutoff) : date;
    const ev = evaluate(ix, mid, date, date);
    const def = ev.def;
    if (!def || def.status === "archived") continue;
    const tracked = TRACKED.has(def.template || "custom");
    if (!tracked) { out.push({ mid, def, date, ev, section: "link", order: out.length }); continue; }
    let week = null;
    if ((def.schedule || {}).kind === "weekly_n" || (def.goal || {}).kind === "weekly") week = weekProgress(ix, mid, date, today);
    if (ev.plan === "none" || ev.plan === "paused") {
      out.push({ mid, def, date, ev, week, section: "off", order: out.length });
      continue;
    }
    const m = minutesFrom(date, now);
    const windows = ev.windows.map((w) => ({
      ...w, state: m < w.s ? "later" : m > w.e ? "past" : "now", left: w.e - m, startsIn: w.s - m,
    }));
    let section;
    const weekDone = Boolean(week && week.met && !ev.label);
    if (ev.plan === "exempt" && !ev.label) section = "done";
    else if (ev.label || weekDone || ev.status === "exempt") section = "done";
    else {
      const open = windows.filter((w) => !(ev.each && w.progress.met));
      if (open.some((w) => w.state === "now")) section = "now";
      else if (open.some((w) => w.state === "later")) section = "later";
      else section = "past";
    }
    const reminders = (def.remind || []).map(parseHM).filter((x) => x !== null);
    const remindDue = section !== "done" && reminders.some((r) => r <= m);
    out.push({ mid, def, date, ev, week, windows, section, remindDue, weekDone, order: out.length });
  }
  return out;
}

/** The next moment the Today list can change by itself: a window opening or closing, or the day turning. */
export function nextBoundary(ix, now) {
  const t = new Date(now).getTime();
  const zone = offsetOf(now);
  let best = Infinity;
  const consider = (date, min) => {
    const at = zone === null ? atMinute(date, min).getTime() : utc(date) + (min - zone) * 60000;
    if (at > t && at < best) best = at;
  };
  for (const task of todayTasks(ix, now, { includeHidden: true })) {
    for (const w of task.windows || []) { consider(task.date, w.s); consider(task.date, w.e + 1); }
    for (const r of (task.def.remind || []).map(parseHM).filter((x) => x !== null)) consider(task.date, r);
  }
  const ld = logicalDate(now, ix.cutoff);
  consider(addDays(ld, 1), ix.cutoff * 60);
  return Number.isFinite(best) ? best : t + 3600000;
}

// ---------------------------------------------------------------- stats

/**
 * Counts for one module over [from, to], never past `today`:
 * expected (due days, or weekly_n targets), ontime, late, backfill, missed, exempt, total amount.
 */
export function moduleStats(ix, mid, from, to, today) {
  const res = { expected: 0, ontime: 0, late: 0, backfill: 0, missed: 0, exempt: 0, pending: 0, total: 0, unit: "", days: [] };
  const last = to < today ? to : today;
  const weekSeen = new Set();
  for (const d of eachDay(from, last)) {
    const ev = evaluate(ix, mid, d, today);
    if (!ev.def) { res.days.push({ date: d, status: "none" }); continue; }
    const g = ev.def.goal || {};
    if (mid === "exercise") { res.total += ev.floor ? ev.floor.minutes : 0; res.unit = "分钟"; }
    else if ((g.kind === "total" || g.kind === "weekly") && ev.progress) { res.total += ev.progress.value; res.unit = ev.progress.unit || "次"; }
    else { res.total += ev.label ? 1 : 0; res.unit = "次"; }
    res.days.push({ date: d, status: ev.status });
    const weeklyN = (ev.def.schedule || {}).kind === "weekly_n";
    const weeklyGoal = !weeklyN && g.kind === "weekly";
    if (ev.status === "exempt" || ev.status === "paused") { if (ev.plan !== "none") res.exempt += ev.status === "exempt" ? 1 : 0; continue; }
    if (weeklyN || weeklyGoal) {
      const ws = weekStart(d);
      if (weeklyN && ev.label) res[ev.label] += 1;
      if (!weekSeen.has(ws)) {
        weekSeen.add(ws);
        const wk = weekProgress(ix, mid, d, today);
        // weekly_n owes N days a week; a weekly goal owes one week. Unmet weeks count as missed once over.
        if (wk) {
          const weekEnd = addDays(ws, 6);
          const owed = weeklyN ? wk.target : 1;
          const got = weeklyN ? wk.value : (wk.met ? 1 : 0);
          res.expected += owed;
          if (weeklyGoal && wk.met) res.ontime += 1;
          if (weekEnd < today && got < owed) res.missed += owed - got;
          else if (got < owed) res.pending += owed - got;
        }
      }
      continue;
    }
    if (ev.plan === "due") res.expected += 1;
    if (["ontime", "late", "backfill", "missed", "pending"].includes(ev.status)) res[ev.status] += 1;
  }
  return res;
}

// ---------------------------------------------------------------- the daily journal

/** Every tracked module that has something to say about `date`, in home order. */
export function journal(ix, date, today) {
  const { ids } = homeOrder(ix);
  const out = [];
  for (const mid of ids) {
    const ev = evaluate(ix, mid, date, today);
    const def = ev.def;
    if (!def || !TRACKED.has(def.template || "custom")) continue;
    const legacy = mid === "exercise" ? ix.legacy.filter((r) => r.date === date) : [];
    if (ev.plan === "none" && !ev.entries.length && !legacy.length) continue;
    out.push({ mid, def, ev, legacy, questions: def.template === "market" ? questionsFor(ix, date, mid) : null });
  }
  return { date, modules: out, summary: ix.summaries.get(date) || null, exceptions: ix.exceptions.filter((e) => e.date <= date && (e.to || e.date) >= date) };
}

/** A calendar cell summary for a date: share of due modules met. */
export function dayMark(ix, date, today) {
  const { ids } = homeOrder(ix);
  let due = 0;
  let met = 0;
  let any = false;
  for (const mid of ids) {
    const def = defAt(ix, mid, date);
    if (!def || !TRACKED.has(def.template || "custom")) continue;
    const ev = evaluate(ix, mid, date, today);
    if (ev.entries.length || (mid === "exercise" && ix.legacy.some((r) => r.date === date))) any = true;
    if (ev.plan === "due") { due += 1; if (ev.label || ev.status === "exempt") met += 1; }
  }
  if (date > today) return "future";
  if (!due) return any ? "some" : "free";
  if (met >= due) return "done";
  if (date === today) return met ? "part" : "open";
  return met ? "part" : "miss";
}
