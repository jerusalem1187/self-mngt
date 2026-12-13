// Where V2 records come from and where drafts live. Three sources are merged by id:
//   base     the repository files (live) or demo-v2.json (demo), as last read
//   queue    rows typed on this device: pending, or sent and not read back yet
//   legacy   data/floor rows (old exercise ledger), read only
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
    this.base = { records: [], legacy: [], at: "" };
    if (mode === "live") {
      try {
        const c = JSON.parse(storage.getItem(this.keys.cache) || "null");
        if (c && Array.isArray(c.records)) this.base = { records: c.records, legacy: c.legacy || [], at: c.at || "" };
      } catch (e) { /* a broken cache is ignored; the next read replaces it */ }
    }
  }

  /** Replace the base with what was just read. Live mode keeps a copy for offline starts. */
  setBase(records, legacy, at = new Date().toISOString()) {
    this.base = { records, legacy, at };
    if (this.mode === "live") {
      try { this.storage.setItem(this.keys.cache, JSON.stringify(this.base)); } catch (e) { /* storage full: memory only */ }
      this.queue.dropRecent(new Set(records.map((r) => r.id)));
    }
  }

  clearCache() { this.storage.removeItem(this.keys.cache); this.base = { records: [], legacy: [], at: "" }; }

  /** Sync status of a record id: pending | sent | in. */
  status(id) {
    if (this.queue.all().some((it) => it.row.id === id)) return "pending";
    if (this.queue.recent().some((it) => it.row.id === id)) return "sent";
    return "in";
  }

  local() {
    return this.queue.all().concat(this.queue.recent());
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

/** Read every V2 file and the legacy exercise ledger from the repository (live mode). */
export async function readRemote(gh, fromYear, toYear) {
  const records = [];
  const legacy = [];
  let bad = 0;
  const mods = await gh.getFile("data/v2/modules.jsonl");
  if (mods.exists) { const p = parseJsonl(mods.text); records.push(...p.records); bad += p.bad; }
  for (let y = fromYear; y <= toYear; y += 1) {
    const f = await gh.getFile(`data/v2/${y}.jsonl`);
    if (f.exists) { const p = parseJsonl(f.text); records.push(...p.records); bad += p.bad; }
    const old = await gh.getFile(`data/floor/${y}.csv`);
    if (old.exists) legacy.push(...parseCsv("floor", old.text));
  }
  return { records, legacy, bad };
}
