// Writes demo-v2.json: invented V2 records for the demo mode, dated around the sample state
// (state.json, today 2026-11-26), and check-ins for the invented rules in demo-rules.json.
// Nothing here is a real record. Run: node tools/make_demo.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const out = fileURLToPath(new URL("../demo-v2.json", import.meta.url));
let n = 0;
const id = (p) => `demo-${p}-${String(++n).padStart(4, "0")}`;
const ts = (date, hm) => `${date}T${hm}:00+08:00`;
const days = (a, b) => { const r = []; for (let d = new Date(`${a}T00:00:00Z`); d <= new Date(`${b}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) r.push(d.toISOString().slice(0, 10)); return r; };
const wd = (d) => new Date(`${d}T00:00:00Z`).getUTCDay();

const records = [];
const legacy = [];
const checks = [];

// Exercise: legacy rows up to 11-19 (as the old app wrote them), V2 entries after that.
// Matches the sample state's strip: away on 11-03 and 11-04, missed 11-08, 11-17 and 11-25.
const miss = new Set(["2026-11-08", "2026-11-17", "2026-11-25"]);
const away = new Set(["2026-11-03", "2026-11-04"]);
const items = ["散步", "跑步", "力量", "骑行", "拉伸"];
for (const [i, d] of days("2026-11-02", "2026-11-25").entries()) {
  if (miss.has(d)) continue;
  if (d <= "2026-11-19") {
    legacy.push({ date: d, kind: away.has(d) ? "travel" : i % 4 === 1 ? "hard" : "move", minutes: away.has(d) ? "" : String(i % 4 === 1 ? 30 : 20), src: "app", id: `demo-legacy-${d}` });
    continue;
  }
  const item = items[i % items.length];
  records.push({ v: 2, type: "entry", id: id("ex"), mid: "exercise", date: d, at: ts(d, "07:20"), rec: ts(d, "07:45"), src: "app",
    values: { minutes: 15, item, intensity: item === "跑步" ? "中" : "低", note: "（示例）早上" } });
  records.push({ v: 2, type: "entry", id: id("ex"), mid: "exercise", date: d, at: ts(d, "18:30"), rec: ts(d, "19:00"), src: "app",
    values: { minutes: 10, item: "散步", intensity: "低", note: "" } });
}

// Market review on trading days, with questions handed to the next trading day.
const trading = days("2026-11-16", "2026-11-25").filter((d) => wd(d) >= 1 && wd(d) <= 5);
for (const [i, d] of trading.entries()) {
  const level = i === trading.length - 2 ? "deep" : "std";
  const eid = id("mk");
  const prev = trading[i - 1];
  const values = {
    state: ["震荡", "弱势", "强势", "震荡"][i % 4], discipline: i === 3 ? "有偏离" : i % 3 === 0 ? "今天无交易" : "守住了",
    obs: `（示例）第 ${i + 1} 天：量能平平，先看不动。`,
    facts: "（示例）指数小幅波动，成交额与昨日接近。\n两市涨跌家数大致持平。",
    gap: "（示例）原以为会放量，实际缩量，说明分歧不大。",
    questions: [{ qid: `${eid}:0`, text: `（示例）明天成交额能否回到昨天以上，若不能，是否继续观望？`, due: "" }],
    checks: prev ? [{ qid: `${records.find((r) => r.mid === "market" && r.date === prev).id}:0`, verdict: ["yes", "no", "unknown"][i % 3], reason: "（示例）对照了收盘数据，逗号, 引号\"也能保存。" }] : [],
    pnl: i % 3 === 0 ? "" : String((i % 2 ? -1 : 1) * 320),
  };
  if (level === "deep") Object.assign(values, { turnover: 9800, up: 2100, down: 2900, style: "（示例）小盘偏弱，红利偏强", research: "（示例）\n1. 看量\n2. 看风格" });
  if (d === "2026-11-24") values.questions.push({ qid: `${eid}:1`, text: "（示例）下周一前看月度数据公布后的反应。", due: "2026-11-30" });
  for (const q of values.questions) if (!q.due) delete q.due;
  records.push({ v: 2, type: "entry", id: eid, mid: "market", date: d, at: ts(d, "20:40"), rec: ts(d, "21:05"), src: "app", level, values });
}

// A custom module: reading, any 3 days a week, morning or evening, 20 minutes in total.
const readFrom = "2026-11-09";
records.push({ v: 2, type: "module", id: id("mod"), mid: "demo-reading", date: readFrom, from: readFrom, rec: ts(readFrom, "08:00"), src: "app",
  def: { template: "custom", name: "阅读（示例）", icon: "📖", status: "active",
    fields: [{ key: "minutes", label: "时长", type: "duration", required: true }, { key: "book", label: "书名", type: "text" }, { key: "note", label: "摘记", type: "text", multiline: true }],
    schedule: { kind: "weekly_n", n: 3 }, windows: [{ s: "07:00", e: "09:00" }, { s: "21:00", e: "23:00" }], windowMode: "any",
    remind: ["21:30"], strict: "flex", goal: { kind: "total", field: "minutes", target: 20 }, backfill: 3 } });
for (const d of ["2026-11-10", "2026-11-12", "2026-11-13", "2026-11-17", "2026-11-19", "2026-11-23", "2026-11-25"]) {
  records.push({ v: 2, type: "entry", id: id("rd"), mid: "demo-reading", date: d, at: ts(d, "21:10"), rec: ts(d, "21:40"), src: "app",
    values: { minutes: 25, book: "（示例）一本书", note: "" } });
}
// One late entry (outside the windows, flexible: counts, marked late).
records.push({ v: 2, type: "entry", id: id("rd"), mid: "demo-reading", date: "2026-11-24", at: ts("2026-11-24", "13:00"), rec: ts("2026-11-24", "13:30"), src: "app",
  values: { minutes: 20, book: "（示例）午休翻了几页", note: "" } });

// A strict custom module: lights out, only counts inside 22:00 to 23:30.
const bedFrom = "2026-11-16";
records.push({ v: 2, type: "module", id: id("mod"), mid: "demo-bed", date: bedFrom, from: bedFrom, rec: ts(bedFrom, "08:00"), src: "app",
  def: { template: "custom", name: "按时熄灯（示例）", icon: "🌙", status: "active",
    fields: [{ key: "done", label: "已熄灯", type: "check", required: true }],
    schedule: { kind: "daily" }, windows: [{ s: "22:00", e: "23:30" }], windowMode: "any", remind: ["22:15"], strict: "strict",
    goal: { kind: "once" }, backfill: 1, recover: {} } });
for (const d of days("2026-11-16", "2026-11-25")) {
  if (d === "2026-11-21" || d === "2026-11-22") continue;
  const late = d === "2026-11-19";
  records.push({ v: 2, type: "entry", id: id("bd"), mid: "demo-bed", date: d, at: ts(d, late ? "23:50" : "22:50"), rec: ts(d, late ? "23:55" : "22:52"), src: "app",
    values: { done: true } });
}
records.push({ v: 2, type: "exception", id: id("exc"), mid: "demo-bed", kind: "travel", date: "2026-11-22", to: "2026-11-22", rec: ts("2026-11-22", "09:00"), src: "app", note: "（示例）出差" });
records.push({ v: 2, type: "summary", id: id("sum"), date: "2026-11-24", rec: ts("2026-11-24", "23:00"), src: "app", text: "（示例）今天按计划走完。\n明天早点睡。" });
records.push({ v: 2, type: "layout", id: id("lay"), date: "2026-11-16", rec: ts("2026-11-16", "08:00"), src: "app",
  order: ["motto", "market", "todo", "exercise", "demo-reading", "demo-bed", "demo-piano", "recall", "rules", "money"], hidden: [] });

// A daily module, for coming back after a missed day: 11-19 was made good the next day with half the usual
// time, 11-14 became two days in a row, and 11-25 is still open.
const pianoFrom = "2026-11-09";
records.push({ v: 2, type: "module", id: id("mod"), mid: "demo-piano", date: pianoFrom, from: pianoFrom, rec: ts(pianoFrom, "08:00"), src: "app",
  def: { template: "custom", name: "练琴（示例）", icon: "🎹", status: "active",
    fields: [{ key: "minutes", label: "时长", type: "duration", required: true }],
    schedule: { kind: "daily" }, windows: [], windowMode: "any", remind: ["19:30"], strict: "flex",
    goal: { kind: "total", field: "minutes", target: 30 }, backfill: 3, recover: {} } });
const silent = new Set(["2026-11-14", "2026-11-15", "2026-11-19", "2026-11-25"]);
for (const d of days(pianoFrom, "2026-11-25")) {
  if (silent.has(d)) continue;
  records.push({ v: 2, type: "entry", id: id("pn"), mid: "demo-piano", date: d, at: ts(d, "19:40"), rec: ts(d, "20:15"), src: "app",
    values: { minutes: { "2026-11-16": 10, "2026-11-20": 15 }[d] || 30 } });
}

// Rule check-ins: 28 closed days for the rules that no module records by itself.
const reasons = ["rushed", "slipped", "low_energy", "interrupted"];
const rules = JSON.parse(readFileSync(new URL("../demo-rules.json", import.meta.url), "utf8")).items.filter((r) => !r.tracked_by);
for (const [i, d] of days("2026-10-29", "2026-11-25").entries()) {
  for (const [k, rule] of rules.entries()) {
    if ((i + k * 3) % 11 === 5) continue;                      // a day nobody wrote down
    const broke = (i * 5 + k * 7) % 13 === 4 || (k === 1 && (d === "2026-11-23" || d === "2026-11-25"));
    const kept = broke ? "n" : rule.conditional && (i + k) % 3 ? "na" : "y";
    checks.push({ date: d, rule_id: rule.id, kept, tag: broke ? reasons[(i + k) % reasons.length] : "", src: "app", id: id("chk") });
  }
}

// The ledger: three months of round, invented amounts.
const money = (date, kind, category, amount, note, hm = "21:20") => records.push({ v: 2, type: "money", id: id("mn"), mid: "money", tid: id("bill"), rev: 1,
  date, rec: ts(date, hm), src: "app", kind, amount: amount.toFixed(2), category, note: note ? `（示例）${note}` : "", deleted: false });
for (const m of ["2026-09", "2026-10", "2026-11"]) {
  money(`${m}-01`, "out", "居住", 2600, "房租");
  money(`${m}-10`, "in", "工资", 9000, "工资到账");
  money(`${m}-12`, "out", "交通", 100, "公交卡充值");
}
for (const [d, category, amount, note] of [
  ["2026-09-06", "购物", 268, "换季外套"], ["2026-09-13", "餐饮", 320, "这两周买菜"], ["2026-09-20", "娱乐", 90, "看电影"], ["2026-09-27", "餐饮", 285.5, "这两周买菜"],
  ["2026-10-04", "娱乐", 640, "短途出游"], ["2026-10-11", "餐饮", 350, "这两周买菜"], ["2026-10-18", "医疗", 180, "洗牙"], ["2026-10-25", "餐饮", 298.8, "这两周买菜"], ["2026-10-30", "学习", 129, "买书"],
  ["2026-11-03", "餐饮", 96.4, "买菜"], ["2026-11-05", "交通", 38, "打车"], ["2026-11-07", "人情", 200, "朋友生日"], ["2026-11-08", "餐饮", 156, "请同学吃饭"],
  ["2026-11-14", "购物", 89.9, "日用品"], ["2026-11-15", "餐饮", 112.5, "买菜"], ["2026-11-18", "学习", 58, "琴谱"], ["2026-11-21", "餐饮", 134.2, "买菜"],
  ["2026-11-22", "娱乐", 45, "羽毛球场地"], ["2026-11-24", "餐饮", 28, "午饭"], ["2026-11-25", "餐饮", 32.5, "午饭"], ["2026-11-25", "交通", 6, ""],
]) money(d, "out", category, amount, note);
money("2026-11-26", "out", "餐饮", 12, "早饭", "07:40");
money("2026-10-15", "in", "报销", 236, "差旅报销");
money("2026-11-20", "in", "理财", 42.6, "利息");

for (const [title, due, time, note] of [
  ["整理本周复盘笔记", "2026-11-26", "20:00", "标出还有疑问的地方。"],
  ["取洗好的外套", "2026-11-27", "", ""],
  ["预约周末的羽毛球场", "", "", "看看室内场地。"],
]) {
  records.push({ v: 2, type: "todo", id: id("todo"), tid: id("task"), mid: "todo", rev: 1, src: "app",
    date: "2026-11-26", rec: ts("2026-11-26", "07:00"), title, due, time, note, done: "", deleted: false });
}

writeFileSync(out, JSON.stringify({ kind: "lifesci-demo-v2", sample: true, note: "示例数据，不是真实记录", records, legacy, checks }, null, 0) + "\n");
console.log(`wrote demo-v2.json: ${records.length} records, ${legacy.length} legacy rows, ${checks.length} rule check-ins`);
