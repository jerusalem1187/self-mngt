// Rule check-ins, worked out on the device. out/rules.json says what the rules are; data/checks/<year>.csv,
// plus the rows still waiting on this phone, says how they went. The result has the shape the Python
// engine writes into state.json (`rules`), so the same view draws both. No DOM, no network.
import { addDays, evaluate, defAt, owedDaily } from "./core.js";

export const RULES_PATH = "out/rules.json";
const BOARD_DAYS = 28;                          // closed days on the board; today is not one of them
const FLAG_DAYS = 7;

const text = (v) => (typeof v === "string" ? v : "");
const link = (r) => ({ action: text(r.action), reflection: text(r.reflection), mottos: Array.isArray(r.mottos) ? r.mottos.map(String) : [] });

/** Read out/rules.json: { updated, items, tags }. Null when it is not a rules file; a broken rule or tag is left out. */
export function parseRules(data) {
  if (!data || !Array.isArray(data.items)) return null;
  return {
    updated: text(data.updated),
    items: data.items.filter((r) => r && /^[a-z][a-z0-9_]{0,31}$/.test(text(r.id)) && text(r.ask).trim())
      .map((r) => ({ id: r.id, title: text(r.title), rule: text(r.rule), ask: r.ask, conditional: r.conditional === true, tracked_by: text(r.tracked_by), ...link(r) })),
    // The ledger accepts lower-case letters and underscores in the tag column (sync.js, validateRow).
    tags: (Array.isArray(data.tags) ? data.tags : []).filter((t) => t && /^[a-z_]{1,32}$/.test(text(t.id)))
      .map((t) => ({ id: t.id, label: text(t.label) || t.id, ...link(t) })),
  };
}

/** The rules a state file lists, for a repository that has no out/rules.json yet. */
export function rulesOfState(state) {
  const { due, tags } = (state && state.rules) || {};
  return parseRules({ items: Array.isArray(due) ? due : [], tags: Object.entries(tags || {}).map(([id, t]) => ({ ...t, id })) });
}

/** How a day went for a rule that another module already records: y | n | na, or null while it is open. */
export function trackedVerdict(ix, mid, date, today) {
  const day = evaluate(ix, mid, date, today).recovery;
  if (!day || day.kind === "open") return null;
  return { done: "y", miss: "n" }[day.kind] || "na";
}

/**
 * { due, tags, board, last_break, left } for `today`. `rows` are the check rows, oldest first: a later row
 * for the same rule and day replaces the earlier one. `left` is how many rules still wait for an answer.
 */
export function rulesModel(rules, rows, { ix, today }) {
  const answers = new Map();
  for (const r of rows) {
    if (!answers.has(r.rule_id)) answers.set(r.rule_id, new Map());
    answers.get(r.rule_id).set(r.date, r);
  }
  // An archived module, or one counted per week, gives no daily verdict: then the question is asked after all.
  const judge = (mid) => { const def = mid ? defAt(ix, mid, today) : null; return owedDaily(def) && def.status !== "archived"; };
  const auto = (rule) => judge(rule.tracked_by);
  const row = (rule, date) => (answers.get(rule.id) || new Map()).get(date);
  const kept = (rule, date) => (auto(rule) ? trackedVerdict(ix, rule.tracked_by, date, today) : (row(rule, date) || {}).kept || null);

  const tags = Object.fromEntries(rules.tags.map(({ id, ...t }) => [id, t]));
  const due = rules.items.map((rule) => ({ ...rule, auto: auto(rule), answered: kept(rule, today), tag: auto(rule) ? "" : (row(rule, today) || {}).tag || "" }));
  let last = null;
  const board = rules.items.map((rule) => {
    const res = { rule: rule.id, title: rule.title, kept: 0, broke: 0, neutral: 0, flag: false };
    let lately = 0;
    for (let i = BOARD_DAYS; i >= 0; i -= 1) {
      const date = addDays(today, -i);
      const k = kept(rule, date);
      if (k === "n" && (!last || date >= last.date)) last = { rule, date, tag: auto(rule) ? "" : row(rule, date).tag };
      if (i === 0) continue;
      res[k === "y" ? "kept" : k === "n" ? "broke" : "neutral"] += 1;
      if (k === "n" && i <= FLAG_DAYS) lately += 1;
    }
    res.flag = lately >= 2;
    return res;
  });
  return {
    due, tags, board, left: due.filter((r) => !r.auto && !r.answered).length,
    // The reason picked at the time says more about the next step than the rule itself.
    last_break: last && { ...link(tags[last.tag] || last.rule), rule: last.rule.title || last.rule.id, date: last.date, tag: last.tag },
  };
}
