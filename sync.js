// Ledger sync for the life-sci app. No derived state is computed here: the app only appends
// rows to the same append-only CSV ledgers the Python CLI writes, and reads state.json.
//
// Rules this file keeps:
// - API below is the only network host in the whole app.
// - The token is sent only in the Authorization header to that host. It is never put in a URL,
//   a commit message, an error message, the pending queue or its export.
// - Every row has a uuid id; a row whose id is already in the file is skipped, so a retry never
//   writes twice. Two taps are two rows with two ids: both count (see Queue.add).
import { isIsoDate } from "./core.js";

export { logicalDate } from "./core.js";
export const API = "https://api.github.com";
export const SRC = "app";

// Column order and allowed values mirror lifesci/ledger.py (a Python test compares them).
export const SCHEMAS = {"floor": ["date", "kind", "minutes", "src", "id"], "checks": ["date", "rule_id", "kept", "tag", "src", "id"], "recall": ["date", "card_id", "result", "src", "id"], "estimates": ["date", "task_id", "event", "class", "hours", "src", "id"], "pledges": ["date", "module_id", "event", "amount", "src", "id"]};
export const ENUMS = {"floor.kind": ["move", "hard", "bed", "sick", "travel"], "checks.kept": ["y", "n", "na"], "recall.result": ["y", "n"], "estimates.event": ["est", "done"], "pledges.event": ["done", "skip", "pause", "resume"]};

// V2 records are JSON objects, one per line. Definitions and one-off tasks span years,
// so modules.jsonl and todos.jsonl are read independently of the yearly journals. Income and
// expense entries have their own yearly file, so they can be kept or removed without the journal.
// JSON escapes commas, quotes and newlines, so review text keeps its punctuation and line breaks
// without the CSV restrictions above. The id rule is the same: a known id is never written twice.
export const V2 = "v2";
/** The first year that has files. Nothing older is ever read back, so nothing older may be written. */
export const FIRST_YEAR = 2026;
export const V2_TYPES = ["module", "layout", "entry", "void", "exception", "summary", "todo", "money"];
/** An amount is text with at most two decimals ("35.50"), so no sum ever goes through binary fractions. */
export const AMOUNT = /^(?:0|[1-9]\d{0,8})(?:\.\d{1,2})?$/;
const V2_MAX = 20000;                          // characters per record

const QUEUE_KEY = "lifesci.queue.v1";
const RECENT_KEY = "lifesci.recent.v1";

// ---------------------------------------------------------------- small helpers

export function uuid() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  const b = new Uint8Array(16);
  globalThis.crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** UTF-8 safe base64: btoa alone breaks on any non-Latin-1 character. */
export function b64encodeUtf8(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

export function b64decodeUtf8(b64) {
  const bin = atob(String(b64).replace(/\s+/g, ""));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

/** Strict writer for one V2 record. */
export function validateRecord(row) {
  if (!row || typeof row !== "object") return "not an object";
  if (!V2_TYPES.includes(row.type)) return "bad type";
  if (!row.id || !/^[\w-]{6,64}$/.test(String(row.id))) return "missing id";
  if (!isIsoDate(String(row.date || ""))) return "bad date";
  if ((row.type === "entry" || row.type === "module") && !/^[a-z0-9_-]{1,40}$/.test(String(row.mid || ""))) return "bad module id";
  if (row.type === "void" && !row.target) return "missing target";
  if (row.type === "money") {
    if (row.mid !== "money" || typeof row.tid !== "string" || !/^[\w-]{6,64}$/.test(row.tid)) return "bad money id";
    if (!Number.isSafeInteger(row.rev) || row.rev < 1 || typeof row.deleted !== "boolean") return "bad money revision";
    if (typeof row.rec !== "string" || !Number.isFinite(Date.parse(row.rec))) return "bad money timestamp";
    if (Number(row.date.slice(0, 4)) < FIRST_YEAR) return "bad date";
    if (row.kind !== "out" && row.kind !== "in") return "bad money kind";
    if (typeof row.amount !== "string" || !AMOUNT.test(row.amount) || !(Number(row.amount) > 0)) return "bad amount";
    if (typeof row.category !== "string" || !row.category.trim() || row.category.length > 20) return "bad category";
    if (typeof row.note !== "string") return "bad note";
  }
  if (row.type === "todo") {
    if (row.mid !== "todo" || typeof row.tid !== "string" || !/^[\w-]{6,64}$/.test(row.tid)) return "bad task id";
    if (!Number.isSafeInteger(row.rev) || row.rev < 1 || typeof row.deleted !== "boolean") return "bad task revision";
    if (typeof row.title !== "string" || !row.title.trim() || typeof row.note !== "string") return "bad task text";
    if (typeof row.rec !== "string" || !Number.isFinite(Date.parse(row.rec))) return "bad task timestamp";
    if ([row.due, row.done].some((d) => typeof d !== "string" || (d && !isIsoDate(d)))) return "bad task date";
    if (row.time !== "" && (!row.due || typeof row.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(row.time))) return "bad task time";
  }
  let text;
  try { text = JSON.stringify(row); } catch (e) { return "not serialisable"; }
  if (text.length > V2_MAX) return "too long";
  return null;
}

/** Strict writer: returns an error string, or null when the row may be written. */
export function validateRow(ledger, row) {
  if (ledger === V2) return validateRecord(row);
  const cols = SCHEMAS[ledger];
  if (!cols) return `unknown ledger ${ledger}`;
  for (const c of cols) {
    const v = row[c] === undefined || row[c] === null ? "" : String(row[c]);
    if (/[",\r\n]/.test(v)) return `bad character in ${c}`;
  }
  if (!isIsoDate(String(row.date || ""))) return "bad date";
  if (!row.id) return "missing id";
  for (const [key, allowed] of Object.entries(ENUMS)) {
    const [name, col] = key.split(".");
    if (name === ledger && !allowed.includes(String(row[col]))) return `bad ${col}`;
  }
  if (ledger === "floor" && row.minutes !== "" && row.minutes !== undefined && row.minutes !== null
      && !/^\d+$/.test(String(row.minutes))) return "bad minutes";
  if (ledger === "checks" && !/^[a-z_]*$/.test(String(row.tag || ""))) return "bad tag";
  if (ledger === "estimates" && !(Number(row.hours) > 0)) return "bad hours";
  if (ledger === "pledges") {
    if (!/^[a-z][a-z0-9_]{0,31}$/.test(String(row.module_id || ""))) return "bad module_id";
    const amount = row.amount === undefined || row.amount === null ? "" : String(row.amount);
    if (amount !== "" && !/^[1-9]\d*$/.test(amount)) return "bad amount";      // blank means 1; only `done` rows use it
  }
  return null;
}

export function rowToLine(ledger, row) {
  return SCHEMAS[ledger].map((c) => (row[c] === undefined || row[c] === null ? "" : String(row[c]))).join(",");
}

export function ledgerPath(ledger, date, row = null) {
  if (ledger === V2) {
    if (row?.type === "todo") return "data/v2/todos.jsonl";
    if (row?.type === "money") return `data/v2/money-${String(date).slice(0, 4)}.jsonl`;
    if (row?.type === "module" || row?.type === "layout") return "data/v2/modules.jsonl";
    return `data/v2/${String(date).slice(0, 4)}.jsonl`;
  }
  return `data/${ledger}/${String(date).slice(0, 4)}.csv`;
}

/** Lenient reader for a JSONL file: a line that is not a JSON object is reported and skipped. */
export function parseJsonl(text) {
  const records = [];
  let bad = 0;
  for (const line of String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const v = JSON.parse(line);
      if (v && typeof v === "object" && v.id) records.push(v); else bad += 1;
    } catch (e) { bad += 1; }
  }
  return { records, bad };
}

/** Append V2 records to JSONL text: skips known ids, repairs a missing final newline. */
export function appendJsonl(text, rows) {
  let out = String(text || "");
  if (out && !out.endsWith("\n")) out += "\n";
  const seen = new Set(parseJsonl(out).records.map((r) => String(r.id)));
  const added = [];
  const skipped = [];
  for (const row of rows) {
    const err = validateRecord(row);
    if (err) throw new SyncError("invalid", `v2: ${err}`);
    if (seen.has(String(row.id))) { skipped.push(row.id); continue; }
    out += `${JSON.stringify(row)}\n`;
    seen.add(String(row.id));
    added.push(row.id);
  }
  return { text: out, added, skipped };
}

/** Rows of a legacy CSV ledger as objects (header from the first line; bad lines skipped). */
export function parseCsv(ledger, text) {
  const cols = SCHEMAS[ledger];
  const rows = [];
  const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    if (!lines[i].trim()) continue;
    const cells = lines[i].split(",").map((c) => c.trim());
    if (cells.length > cols.length) continue;
    const row = {};
    cols.forEach((c, k) => { row[c] = cells[k] || ""; });
    if (validateRow(ledger, { ...row, id: row.id || `line-${i}` })) continue;
    if (!row.id) row.id = `${ledger}-${row.date}-${i}`;
    rows.push(row);
  }
  return rows;
}

/** Ids already present in a ledger file (the id is the last column). */
export function existingIds(text) {
  const ids = new Set();
  const lines = String(text || "").split(/\r?\n/);
  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    const id = line.slice(line.lastIndexOf(",") + 1).trim();
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * Append rows to ledger text. Adds the header to an empty file, repairs a missing final newline,
 * skips rows whose id is already there, writes LF line endings and ends with a newline.
 */
export function appendRows(text, ledger, rows) {
  if (ledger === V2) return appendJsonl(text, rows);
  let out = String(text || "");
  if (!out.replace(/^﻿/, "").trim()) out = `${SCHEMAS[ledger].join(",")}\n`;
  else if (!out.endsWith("\n")) out += "\n";
  const seen = existingIds(out);
  const added = [];
  const skipped = [];
  for (const row of rows) {
    const err = validateRow(ledger, row);
    if (err) throw new SyncError("invalid", `${ledger}: ${err}`);
    if (seen.has(row.id)) { skipped.push(row.id); continue; }
    out += `${rowToLine(ledger, row)}\n`;
    seen.add(row.id);
    added.push(row.id);
  }
  return { text: out, added, skipped };
}

export function commitMessage(ledger, rows) {
  const r = rows[0];
  if (ledger === V2) {
    // Kinds and module ids only: never any text the user typed, and never an amount.
    const head = ["app: v2", r.type, r.mid !== r.type && /^[a-z0-9_-]+$/.test(String(r.mid || "")) ? r.mid : "", r.type === "exception" ? r.kind : ""]
      .filter(Boolean).join(" ");
    return rows.length > 1 ? `${head} (+${rows.length - 1})` : head;
  }
  const what = { floor: [r.kind, r.minutes], checks: [r.rule_id, r.kept], recall: [r.card_id, r.result], estimates: [r.task_id, r.event], pledges: [r.module_id, r.event, r.amount] }[ledger] || [];
  const head = ["app:", ledger, ...what.filter((x) => x !== "" && x !== undefined && x !== null)].join(" ");
  return rows.length > 1 ? `${head} (+${rows.length - 1})` : head;
}

// ---------------------------------------------------------------- GitHub Contents API

export class SyncError extends Error {
  /** kind: auth | conflict | network | notfound | http | invalid | config */
  constructor(kind, message, status = 0) {
    super(message);
    this.name = "SyncError";
    this.kind = kind;
    this.status = status;
  }
}

function encodePath(path) {
  return String(path).split("/").map(encodeURIComponent).join("/");
}

export class GitHub {
  constructor({ owner, repo, branch = "main", token, fetchFn }) {
    if (!owner || !repo || !token) throw new SyncError("config", "missing owner, repo or token");
    this.owner = owner;
    this.repo = repo;
    this.branch = branch || "main";
    this.fetchFn = fetchFn || ((url, init) => fetch(url, init));
    Object.defineProperty(this, "token", { value: token, enumerable: false });   // not serialisable, not listed
  }

  async request(method, path, body) {
    const init = {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
      },
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    };
    if (body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    try {
      return await this.fetchFn(`${API}${path}`, init);
    } catch (e) {
      throw new SyncError("network", "network unreachable");
    }
  }

  contentsPath(path) {
    return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}/contents/${encodePath(path)}`;
  }

  /** { exists, text, sha }. A missing file is not an error: the first append creates it. */
  async getFile(path) {
    const res = await this.request("GET", `${this.contentsPath(path)}?ref=${encodeURIComponent(this.branch)}`);
    if (res.status === 404) return { exists: false, text: "", sha: null };
    if (res.status === 401 || res.status === 403) throw new SyncError("auth", "token rejected or lacks access", res.status);
    if (!res.ok) throw new SyncError("http", `read failed (${res.status})`, res.status);
    const data = await res.json();
    if (data.encoding !== "base64" || typeof data.content !== "string") {
      throw new SyncError("http", "file is too large or not a regular file", res.status);
    }
    return { exists: true, text: b64decodeUtf8(data.content), sha: data.sha };
  }

  async putFile(path, text, sha, message) {
    const body = { message, content: b64encodeUtf8(text), branch: this.branch };
    if (sha) body.sha = sha;
    const res = await this.request("PUT", this.contentsPath(path), body);
    if (res.status === 409 || res.status === 422) throw new SyncError("conflict", "file changed underneath", res.status);
    if (res.status === 401 || res.status === 403) throw new SyncError("auth", "token rejected or lacks write access", res.status);
    if (res.status === 404) throw new SyncError("notfound", "repository or branch not found", res.status);
    if (!res.ok) throw new SyncError("http", `write failed (${res.status})`, res.status);
    return { ok: true, status: res.status };
  }

  /** Reads the repository record once; reports whether the token can write contents. */
  async testConnection() {
    const res = await this.request("GET", `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`);
    if (res.status === 401) return { ok: false, status: 401, reason: "auth" };
    if (res.status === 403) return { ok: false, status: 403, reason: "forbidden" };
    if (res.status === 404) return { ok: false, status: 404, reason: "notfound" };
    if (!res.ok) return { ok: false, status: res.status, reason: "http" };
    const data = await res.json();
    const canPush = Boolean(data && data.permissions && data.permissions.push);
    return { ok: true, status: 200, private: Boolean(data && data.private), canPush };
  }
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * GET the ledger, append the rows whose id is not there yet, PUT with the sha.
 * On a sha conflict (409 or 422) re-GET and retry, at most `retries` more times, with backoff.
 */
export async function appendToLedger(gh, ledger, rows, { retries = 3, backoffMs = 400, sleep = defaultSleep } = {}) {
  if (!rows.length) return { written: 0, skipped: 0, attempts: 0 };
  const path = ledgerPath(ledger, rows[0].date, rows[0]);
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const file = await gh.getFile(path);
    const next = appendRows(file.text, ledger, rows);
    if (!next.added.length) return { written: 0, skipped: next.skipped.length, attempts: attempt };
    try {
      await gh.putFile(path, next.text, file.sha, commitMessage(ledger, rows.filter((r) => next.added.includes(r.id))));
      return { written: next.added.length, skipped: next.skipped.length, attempts: attempt };
    } catch (e) {
      if (!(e instanceof SyncError) || e.kind !== "conflict" || attempt > retries) throw e;
      await sleep(backoffMs * 2 ** (attempt - 1));
    }
  }
}

export async function fetchState(gh, path) {
  const file = await gh.getFile(path);
  if (!file.exists) throw new SyncError("notfound", "state file not found", 404);
  try {
    return JSON.parse(file.text);
  } catch (e) {
    throw new SyncError("http", "state file is not valid JSON");
  }
}

// ---------------------------------------------------------------- pending queue (localStorage)

/** Does this row add to a total or carry its own revision? Then a second one is never a repeat. */
function adds(ledger, row) {
  if (ledger === V2) return ["entry", "money", "todo"].includes(row.type);
  return ledger === "pledges" && row.event === "done";
}

/** Equal in everything but the id and the time it was typed. */
function sameContent(ledger, a, b) {
  if (ledger !== V2) return SCHEMAS[ledger].every((c) => c === "id" || String(a[c] ?? "") === String(b[c] ?? ""));
  const strip = (r) => JSON.stringify({ ...r, id: "", rec: "" });
  return strip(a) === strip(b);
}

/**
 * Rows waiting to be written, plus rows written recently that the next state rebuild has not
 * picked up yet. localStorage is used on purpose: writes are synchronous (two fast taps cannot
 * interleave), the data is a few hundred bytes, and export/import is a plain JSON string.
 * The token is never stored here.
 */
export class Queue {
  constructor(storage, { key = QUEUE_KEY, recentKey = RECENT_KEY } = {}) {
    this.storage = storage;
    this.key = key;
    this.recentKey = recentKey;
    /** Ids of the rows a running flush() has picked up: they may be in the repository already. */
    this.sending = new Set();
  }

  read(key) {
    try {
      const v = JSON.parse(this.storage.getItem(key) || "[]");
      return Array.isArray(v) ? v : [];
    } catch (e) {
      return [];
    }
  }

  all() { return this.read(this.key); }
  recent() { return this.read(this.recentKey); }

  /**
   * Add a row. Returns { added, item }. A row whose id is already queued is ignored: that is a retry.
   * Every tap makes a new id, so tapping "5 分钟" twice records ten minutes, however fast the taps were.
   *
   * Only a row that says nothing new is folded into the one before it: the same setting, answer, day off or
   * undo, straight after itself and within `dedupeMs`. It is compared with the last row alone, because
   * hide, show, hide is three steps and the third one matters.
   */
  add(ledger, row, { now = new Date(), dedupeMs = 3000 } = {}) {
    const err = validateRow(ledger, row);
    if (err) throw new SyncError("invalid", `${ledger}: ${err}`);
    const items = this.all();
    const known = items.find((it) => it.row.id === row.id);
    if (known) return { added: false, item: known };
    const last = items.filter((it) => it.ledger === ledger).at(-1);
    if (last && !adds(ledger, row) && sameContent(ledger, last.row, row) && now.getTime() - Date.parse(last.queued_at) < dedupeMs) {
      return { added: false, item: last };
    }
    const item = { ledger, row: { ...row }, queued_at: now.toISOString(), tries: 0, error: "" };
    items.push(item);
    this.storage.setItem(this.key, JSON.stringify(items));
    return { added: true, item };
  }

  remove(ids) {
    const drop = new Set(ids);
    this.storage.setItem(this.key, JSON.stringify(this.all().filter((it) => !drop.has(it.row.id))));
  }

  markError(ids, kind) {
    const hit = new Set(ids);
    const items = this.all().map((it) => (hit.has(it.row.id) ? { ...it, tries: it.tries + 1, error: kind } : it));
    this.storage.setItem(this.key, JSON.stringify(items));
  }

  /** Move written rows out of the queue; keep them as "sent, waiting for the rebuild". */
  markSynced(ids, now = new Date()) {
    const hit = new Set(ids);
    const done = this.all().filter((it) => hit.has(it.row.id))
      .map((it) => ({ ledger: it.ledger, row: it.row, synced_at: now.toISOString() }));
    this.remove(ids);
    this.storage.setItem(this.recentKey, JSON.stringify(this.recent().concat(done).slice(-200)));
  }

  /**
   * Drop "sent" rows that the state file (built at builtAt) must already contain. V2 rows and rule
   * checks are read from their own files, so they stay until they were seen there.
   */
  pruneRecent(builtAt) {
    const t = Date.parse(builtAt);
    if (Number.isNaN(t)) return;
    const own = new Set([V2, "checks"]);
    this.storage.setItem(this.recentKey, JSON.stringify(this.recent().filter((it) => own.has(it.ledger) || Date.parse(it.synced_at) >= t)));
  }

  /** Drop "sent" rows whose ids were read back from the repository. */
  dropRecent(ids) {
    const seen = ids instanceof Set ? ids : new Set(ids);
    const keep = this.recent().filter((it) => !seen.has(it.row.id));
    this.storage.setItem(this.recentKey, JSON.stringify(keep));
  }

  /** Forget everything, except the rows that are being written at this moment. */
  clear() {
    const left = this.all().filter((it) => this.sending.has(it.row.id));
    if (left.length) this.storage.setItem(this.key, JSON.stringify(left)); else this.storage.removeItem(this.key);
    this.storage.removeItem(this.recentKey);
  }

  /** Plain JSON of the pending rows. Contains ledger rows only: no token, no settings. */
  exportJson() {
    return JSON.stringify({ kind: "lifesci-queue", version: 1, items: this.all().map((it) => ({ ledger: it.ledger, row: it.row, queued_at: it.queued_at })) }, null, 1);
  }

  /** Merge an export back in. Invalid rows and known ids are skipped. Returns counts. */
  importJson(text) {
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new SyncError("invalid", "not JSON"); }
    if (!data || data.kind !== "lifesci-queue" || !Array.isArray(data.items)) throw new SyncError("invalid", "not a queue export");
    const items = this.all();
    const known = new Set(items.map((it) => it.row.id));
    let added = 0;
    let skipped = 0;
    for (const it of data.items) {
      if (!it || !(SCHEMAS[it.ledger] || it.ledger === V2) || !it.row || validateRow(it.ledger, it.row) || known.has(it.row.id)) { skipped += 1; continue; }
      let row = {};
      if (it.ledger === V2) row = { ...it.row };
      else for (const c of SCHEMAS[it.ledger]) row[c] = it.row[c] === undefined ? "" : it.row[c];
      items.push({ ledger: it.ledger, row, queued_at: String(it.queued_at || new Date().toISOString()), tries: 0, error: "" });
      known.add(row.id);
      added += 1;
    }
    this.storage.setItem(this.key, JSON.stringify(items));
    return { added, skipped };
  }
}

/**
 * What this device knows that the state file may not show yet.
 * Floor, recall and rules cover `today` only. Pledge rows are kept whatever their date, oldest
 * first (sent rows, then the ones still waiting): a pledge runs for a week or longer, and a pause
 * lasts until it is resumed, so the view decides which of them belong to the period on screen.
 */
export function localOverlay(queue, today) {
  const pending = queue.all().map((it) => ({ ...it, status: "pending" }));
  const sent = queue.recent().map((it) => ({ ...it, status: "sent" }));
  const out = { floor: [], recall: {}, rules: {}, pledges: {}, pending: pending.length };
  for (const it of sent.concat(pending)) {
    if (it.ledger !== "pledges") continue;
    const list = out.pledges[it.row.module_id] || (out.pledges[it.row.module_id] = []);
    list.push({ event: it.row.event, amount: it.row.amount, date: it.row.date, id: it.row.id, status: it.status });
  }
  // Oldest first here too: an answer changed after the first one was sent must win.
  for (const it of sent.concat(pending)) {
    if (it.row.date !== today) continue;
    if (it.ledger === "floor") out.floor.push({ kind: it.row.kind, minutes: it.row.minutes, id: it.row.id, status: it.status });
    if (it.ledger === "recall") out.recall[it.row.card_id] = { result: it.row.result, status: it.status };
    if (it.ledger === "checks") out.rules[it.row.rule_id] = { kept: it.row.kept, tag: it.row.tag, status: it.status };
  }
  return out;
}

const busy = new WeakSet();

/**
 * Write every queued row, grouped by ledger file. One flush at a time per queue.
 * Stops early on an auth or network error, since the remaining groups would fail the same way.
 */
export async function flush(gh, queue, opts = {}) {
  const summary = { sent: 0, skipped: 0, failed: 0, error: "", ran: true };
  if (busy.has(queue)) return { ...summary, ran: false };
  busy.add(queue);
  try {
    const groups = new Map();
    for (const it of queue.all()) {
      const path = ledgerPath(it.ledger, it.row.date, it.row);
      if (!groups.has(path)) groups.set(path, { ledger: it.ledger, rows: [] });
      groups.get(path).rows.push(it.row);
      queue.sending.add(it.row.id);
    }
    for (const { ledger, rows } of groups.values()) {
      const ids = rows.map((r) => r.id);
      try {
        const res = await appendToLedger(gh, ledger, rows, opts);
        queue.markSynced(ids, opts.now ? opts.now() : new Date());
        summary.sent += res.written;
        summary.skipped += res.skipped;
      } catch (e) {
        const kind = e instanceof SyncError ? e.kind : "http";
        queue.markError(ids, kind);
        summary.failed += rows.length;
        summary.error = kind;
        if (kind === "auth" || kind === "network" || kind === "notfound") break;
      }
    }
    return summary;
  } finally {
    queue.sending.clear();
    busy.delete(queue);
  }
}
