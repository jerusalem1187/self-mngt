// To-dos, and the snapshots they share with the ledger (money.js): each revision is a complete
// snapshot. tid identifies the task or entry and id identifies one write.
import { localParts, parseHM } from "./core.js";
import { validateRecord } from "./sync.js";

function compare(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

// Two offline devices may write the same revision number. All readers must pick the
// same winner regardless of whether they read the queue or the remote file first.
function revisionOrder(a, b) {
  return a.rev - b.rev || Date.parse(a.rec) - Date.parse(b.rec) || compare(a.id, b.id);
}

function newest(ix, type) {
  const latest = new Map();
  for (const r of ix.byId.values()) {
    if (r.type !== type || ix.voided.has(r.id) || validateRecord(r)) continue;
    const prior = latest.get(r.tid);
    if (!prior || revisionOrder(r, prior) > 0) latest.set(r.tid, r);
  }
  return latest;
}

export function latestSnapshots(ix, type) {
  // Filter after merging so a deletion also hides every previous version.
  return [...newest(ix, type).values()].filter((r) => !r.deleted);
}

/** The version of one task or entry that counts now, a deletion included; null when there is none. */
export function latestVersion(ix, type, tid) { return newest(ix, type).get(tid) || null; }

export function todoList(ix) {
  return latestSnapshots(ix, "todo").sort((a, b) =>
    Number(Boolean(a.done)) - Number(Boolean(b.done)) ||
    compare(a.due || "~", b.due || "~") || compare(a.time || "24:00", b.time || "24:00") ||
    compare(a.tid, b.tid));
}

/** Explicit deadlines use local calendar time, independently of the journal's day cutoff. */
export function todoGroup(item, today, now) {
  if (item.done) return "done";
  if (!item.due) return "inbox";
  const { date, min } = now ? localParts(now) : { date: today, min: 0 };
  if (item.due > date) return "later";
  if (item.due < date || (item.time && parseHM(item.time) < min)) return "overdue";
  return "today";
}
