// The ledger (账本): income and expenses. Each revision is a complete snapshot, merged like the to-dos.
// An amount is text with two decimals ("35.50") and every sum is done in whole cents, so 0.1 + 0.2 is 0.30.
// No DOM, no storage.
import { AMOUNT, FIRST_YEAR } from "./sync.js";
import { BUILTIN, addDays, instant, latestDef, monthStart } from "./core.js";
import { latestSnapshots } from "./todos.js";

export const KINDS = { out: "支出", in: "收入" };
export const FIRST_DAY = `${FIRST_YEAR}-01-01`;

/**
 * What the user typed, as "35.50", or null. Accepts full-width digits, a currency sign, and commas between
 * thousands. A comma or a space anywhere else is a slip of the finger: "12,5" must not become 125.
 */
export function parseAmount(input) {
  let s = String(input ?? "").normalize("NFKC").trim().replace(/^¥\s*/, "").replace(/\s*元$/, "").replace(/。/g, ".");
  if (/^\d{1,3}(,\d{3})+(\.\d*)?$/.test(s)) s = s.replace(/,/g, "");
  s = s.replace(/^\./, "0.").replace(/\.$/, "").replace(/^0+(?=\d)/, "");
  if (!AMOUNT.test(s) || !(Number(s) > 0)) return null;
  const [whole, part = ""] = s.split(".");
  return `${whole}.${part.padEnd(2, "0")}`;
}

/** Whole cents of a stored amount. */
export function cents(amount) {
  const [whole, part = ""] = String(amount).split(".");
  return Number(whole) * 100 + Number(part.padEnd(2, "0"));
}

/** 123450 -> "1,234.50"; negative values keep their sign. */
export function yuan(c) {
  const a = Math.abs(c);
  return `${c < 0 ? "−" : ""}${String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+$)/g, ",")}.${String(a % 100).padStart(2, "0")}`;
}

/** An entry's amount with its sign: "−35.50". */
export const signed = (r) => `${r.kind === "in" ? "＋" : "−"}${yuan(cents(r.amount))}`;

/** Every entry as it stands now: latest day first, and within a day the one typed in last. */
export function moneyList(ix) {
  const typed = (r) => instant(r.rec0 || r.rec);
  // Times have a resolution of one second. Within the same second the one written later comes first (the sort is stable).
  return latestSnapshots(ix, "money").reverse().sort((a, b) => (a.date > b.date ? -1 : a.date < b.date ? 1 : typed(b) - typed(a)));
}

const fold = (s) => String(s).normalize("NFKC").toLowerCase();

/** Entries that fit every filter given; an empty filter lets everything through. */
export function filterMoney(list, { month = "", from = "", to = "", kind = "", category = "", text = "" } = {}) {
  const words = fold(text).split(/\s+/).filter(Boolean);
  return list.filter((r) => (!month || r.date.slice(0, 7) === month) && (!from || r.date >= from) && (!to || r.date <= to)
    && (!kind || r.kind === kind) && (!category || r.category === category)
    && words.every((w) => fold(`${r.category} ${r.note}`).includes(w)));
}

/**
 * Totals in cents: { out, in, net, count, categories }. `categories` lists each kind's categories, largest first:
 * { kind, category, cents, count, share }, where share is the part of that kind's total.
 */
export function summarize(list) {
  const res = { out: 0, in: 0, net: 0, count: list.length, categories: [] };
  const groups = new Map();
  for (const r of list) {
    const c = cents(r.amount);
    res[r.kind] += c;
    const key = `${r.kind}|${r.category}`;
    if (!groups.has(key)) groups.set(key, { kind: r.kind, category: r.category, cents: 0, count: 0 });
    const g = groups.get(key);
    g.cents += c;
    g.count += 1;
  }
  res.net = res.in - res.out;
  res.categories = [...groups.values()].map((g) => ({ ...g, share: g.cents / res[g.kind] }))
    .sort((a, b) => (a.kind === b.kind ? b.cents - a.cents || (a.category < b.category ? -1 : 1) : a.kind === "out" ? -1 : 1));
  return res;
}

/** A share in words. Rounding must not turn a small part into 0% or a nearly full one into 100%. */
export function percent(share) {
  const n = Math.round(share * 100);
  return n === 0 && share > 0 ? "<1%" : n === 100 && share < 1 ? ">99%" : `${n}%`;
}

/** The last `n` months up to `month` ("2026-11"), oldest first, each with its totals. */
export function monthTotals(list, month, n = 6) {
  const out = [];
  for (let m = month; out.length < n; m = addDays(monthStart(`${m}-01`), -1).slice(0, 7)) out.unshift({ month: m, ...summarize(filterMoney(list, { month: m })) });
  return out;
}

/** The categories to offer for a kind: the module's own list, then any that older entries still use. */
export function categoriesOf(ix, kind, list = []) {
  const { categories = BUILTIN.find((b) => b.mid === "money").categories } = latestDef(ix, "money");
  const own = (categories[kind] || []).map(String);
  return [...new Set([...own, ...list.filter((r) => r.kind === kind).map((r) => r.category)])];
}

/** What is wrong with an entry about to be saved, in words, or "". `latest` is the last day allowed. */
export function moneyProblem({ kind, amount, category, date }, latest) {
  if (!KINDS[kind]) return "请选支出或收入。";
  if (!parseAmount(amount)) return "请填金额，最多两位小数，例如 35.50。";
  if (!String(category || "").trim()) return "请选一个分类。";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return "请选日期。";
  if (date > latest) return "日期不能晚于今天。";
  if (date < FIRST_DAY) return `日期不能早于 ${FIRST_DAY}，更早的账不会被读取。`;
  return "";
}
