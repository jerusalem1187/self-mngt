// Where V2 records come from and where drafts live. Three sources are merged by id:
//   base     the repository files (live) or demo-v2.json (demo), as last read
//   queue    rows typed on this device: pending, or sent and not read back yet
//   legacy   data/floor rows (old exercise ledger), read only
//   checks   data/checks rows (rule check-ins), still written as CSV; a later row for the same rule and day wins
// Demo and live use different storage keys for everything, so demo rows can never reach the ledger.
import { V2, parseJsonl, parseCsv } from "./sync.js";
import { buildIndex } from "./core.js";

export const KEYS = {
  live: { cache: "lifesci.v2.cache.v1", drafts: "lifesci.v2.drafts.v1" },
  demo: { cache: "lifesci.demo.v2cache.v1", drafts: "lifesci.demo.v2drafts.v1" },
};

export class Store {
  constructor(storage, mode, queue) {
    this.storage = storage;
    this.mode = mode;
    this.queue = queue;
    this.keys = KEYS[mode === "live" ? "live" : "demo"];
    this.base = { records: [], legacy: [], checks: [], at: "" };
    if (mode === "live") {
      try {
        const c = JSON.parse(storage.getItem(this.keys.cache) || "null");
        if (c && Array.isArray(c.records)) this.base = { records: c.records, legacy: c.legacy || [], checks: c.checks || [], at: c.at || "" };
      } catch (e) { /* a broken cache is ignored; the next read replaces it */ }
    }
  }

  /** Replace the base with what was just read. Live mode keeps a copy for offline starts. */
  setBase(records, legacy, checks = [], at = new Date().toISOString()) {
    this.base = { records, legacy, checks, at };
    if (this.mode === "live") {
      try { this.storage.setItem(this.keys.cache, JSON.stringify(this.base)); } catch (e) { /* storage full: memory only */ }
      this.queue.dropRecent(new Set(records.concat(checks).map((r) => r.id)));
    }
  }

  clearCache() { this.storage.removeItem(this.keys.cache); this.base = { records: [], legacy: [], checks: [], at: "" }; }

  /** Sync status of a record id: pending | sent | in. */
  status(id) {
    if (this.queue.all().some((it) => it.row.id === id)) return "pending";
    if (this.queue.recent().some((it) => it.row.id === id)) return "sent";
    return "in";
  }

  /** Rows of this device, oldest first: what was sent, then what is still waiting. */
  local() {
    return this.queue.recent().concat(this.queue.all());
  }

  /** Every rule check-in, oldest first, each id once. */
  checks() {
    const seen = new Set();
    return this.base.checks.concat(this.local().filter((it) => it.ledger === "checks").map((it) => it.row))
      .filter((r) => !seen.has(r.id) && seen.add(r.id));
  }

  index(cutoff, today = null) {
    const local = this.local();
    const records = this.base.records.concat(local.filter((it) => it.ledger === V2).map((it) => it.row));
    const legacy = this.base.legacy.concat(local.filter((it) => it.ledger === "floor").map((it) => it.row));
    return buildIndex(records, legacy, { cutoff, today });
  }

  // ------------------------------------------------------------ drafts (this device only)

  drafts() {
    try { const v = JSON.parse(this.storage.getItem(this.keys.drafts) || "{}"); return v && typeof v === "object" ? v : {}; } catch (e) { return {}; }
  }
  draft(key) { return this.drafts()[key] || null; }
  saveDraft(key, value) {
    const all = this.drafts();
    all[key] = { ...value, saved: new Date().toISOString() };
    this.storage.setItem(this.keys.drafts, JSON.stringify(all));
  }
  dropDraft(key) {
    const all = this.drafts();
    delete all[key];
    this.storage.setItem(this.keys.drafts, JSON.stringify(all));
  }
}

/** Read every V2 file, the legacy exercise ledger and the rule checks from the repository (live mode). */
export async function readRemote(gh, fromYear, toYear) {
  const years = Array.from({ length: Math.max(0, toYear - fromYear + 1) }, (_, i) => fromYear + i);
  const jsonl = ["data/v2/modules.jsonl", "data/v2/todos.jsonl", ...years.flatMap((y) => [`data/v2/${y}.jsonl`, `data/v2/money-${y}.jsonl`])];
  const text = async (path) => { const f = await gh.getFile(path); return f.exists ? f.text : ""; };
  const csv = (ledger) => Promise.all(years.map((y) => text(`data/${ledger}/${y}.csv`)));
  // Independent files: read them side by side, then merge in a fixed order.
  const [files, floor, checks] = await Promise.all([Promise.all(jsonl.map(text)), csv("floor"), csv("checks")]);
  const parsed = files.map(parseJsonl);
  return {
    records: parsed.flatMap((p) => p.records),
    legacy: floor.flatMap((t) => parseCsv("floor", t)),
    checks: checks.flatMap((t) => parseCsv("checks", t)),
    bad: parsed.reduce((n, p) => n + p.bad, 0),
  };
}
