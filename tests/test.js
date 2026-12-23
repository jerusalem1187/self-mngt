// Logic tests for sync.js and uistate.js. They run in a real browser against a MOCK fetch:
// no request leaves the page. Open tests/test.html, or run tools/run_js_tests.py.
import * as S from "../sync.js";
import * as U from "../uistate.js";
import { modulesOf } from "../views.js";

const results = [];
function ok(v, msg) { if (!v) throw new Error(msg || "expected a true value"); }
function eq(a, b, msg) {
  const x = JSON.stringify(a);
  const y = JSON.stringify(b);
  if (x !== y) throw new Error(`${msg ? msg + ": " : ""}expected ${y}, got ${x}`);
}
async function rejects(fn, kind) {
  try { await fn(); } catch (e) { eq(e.kind, kind, "error kind"); return e; }
  throw new Error(`expected a ${kind} error, but nothing was thrown`);
}
async function test(name, fn) {
  try { await fn(); results.push({ name, ok: true }); } catch (e) { results.push({ name, ok: false, error: String((e && e.message) || e) }); }
}

// ---------------------------------------------------------------- fakes

class MemoryStorage {
  constructor() { this.m = new Map(); }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
}

const TOKEN = "github_pat_TEST_ONLY_not_a_real_token";

/** A pretend GitHub: files with shas, and a script of things that go wrong on purpose. */
class FakeHub {
  constructor() { this.files = new Map(); this.calls = []; this.n = 0; this.onPut = []; this.onAny = []; }
  seed(path, text) { this.n += 1; this.files.set(path, { text, sha: `sha${this.n}` }); }
  text(path) { return this.files.get(path).text; }
  puts() { return this.calls.filter((c) => c.method === "PUT"); }
  res(status, body) { return { status, ok: status >= 200 && status < 300, json: async () => body }; }
  fetch = async (url, init) => {
    this.calls.push({ url, method: init.method, headers: { ...init.headers }, body: init.body || "", init });
    if (this.onAny.length) { const r = this.onAny.shift()(url, init); if (r) return r; }
    const m = /\/repos\/([^/]+)\/([^/]+)(?:\/contents\/([^?]+))?/.exec(url);
    if (!m[3]) return this.res(200, { private: true, permissions: { push: true } });
    const path = decodeURIComponent(m[3]);
    if (init.method === "GET") {
      const f = this.files.get(path);
      if (!f) return this.res(404, { message: "Not Found" });
      const b64 = S.b64encodeUtf8(f.text).replace(/(.{60})/g, "$1\n");   // GitHub wraps the base64
      return this.res(200, { encoding: "base64", content: b64, sha: f.sha });
    }
    const body = JSON.parse(init.body);
    if (this.onPut.length) { const r = this.onPut.shift()(path, body); if (r) return r; }
    const cur = this.files.get(path);
    if (cur && body.sha !== cur.sha) return this.res(409, { message: "does not match" });
    if (!cur && body.sha) return this.res(422, { message: "sha given for a new file" });
    this.n += 1;
    this.files.set(path, { text: S.b64decodeUtf8(body.content), sha: `sha${this.n}` });
    return this.res(cur ? 200 : 201, { content: { sha: `sha${this.n}` } });
  };
}

function hub() {
  const fake = new FakeHub();
  const gh = new S.GitHub({ owner: "owner", repo: "life-sci", branch: "main", token: TOKEN, fetchFn: fake.fetch });
  return { fake, gh };
}
const sleeps = [];
const noWait = { sleep: async (ms) => { sleeps.push(ms); } };
const row = (id, extra = {}) => ({ date: "2026-11-26", kind: "move", minutes: 25, src: "app", id, ...extra });
const FLOOR = "data/floor/2026.csv";
const HEAD = "date,kind,minutes,src,id\n";

// ---------------------------------------------------------------- sync.js

await test("base64 survives Chinese, emoji and long text; decodes wrapped input", () => {
  for (const s of ["", "plain", "底线：动 10 分钟就算数", "😀 混合 mixed ✓", "长".repeat(40000)]) {
    eq(S.b64decodeUtf8(S.b64encodeUtf8(s)), s);
  }
  eq(S.b64decodeUtf8("5bqV\n57q/\n"), "底线");
});

await test("logical date: before the cutoff hour it is still yesterday", () => {
  eq(S.logicalDate(new Date(2026, 10, 27, 3, 59), 4), "2026-11-26");
  eq(S.logicalDate(new Date(2026, 10, 27, 4, 0), 4), "2026-11-27");
  eq(S.logicalDate(new Date(2026, 0, 1, 1, 0), 4), "2025-12-31");
});

await test("strict writer rejects bad rows", () => {
  eq(S.validateRow("floor", row("a")), null);
  eq(S.validateRow("floor", row("a", { minutes: "" , kind: "sick" })), null);
  ok(S.validateRow("floor", row("a", { kind: "jog" })), "bad kind");
  ok(S.validateRow("floor", row("a", { minutes: "abc" })), "bad minutes");
  ok(S.validateRow("floor", row("a", { date: "2026-02-30" })), "impossible date");
  ok(S.validateRow("floor", row("")), "missing id");
  ok(S.validateRow("checks", { date: "2026-11-26", rule_id: "g,1", kept: "y", tag: "", src: "app", id: "x" }), "comma");
  ok(S.validateRow("checks", { date: "2026-11-26", rule_id: "g", kept: "y", tag: "Bad Tag", src: "app", id: "x" }), "tag");
  ok(S.validateRow("recall", { date: "2026-11-26", card_id: "c-1", result: "fuzzy", src: "app", id: "x" }), "result");
  ok(S.validateRow("nope", row("a")), "ledger");
});

await test("appendRows: header on empty file, newline repair, id dedup, LF only", () => {
  const a = S.appendRows("", "floor", [row("id1")]);
  eq(a.text, `${HEAD}2026-11-26,move,25,app,id1\n`);
  const b = S.appendRows(`${HEAD}2026-11-25,hard,40,cli,old`, "floor", [row("id1"), row("old"), row("id2", { kind: "sick", minutes: "" })]);
  eq(b.text, `${HEAD}2026-11-25,hard,40,cli,old\n2026-11-26,move,25,app,id1\n2026-11-26,sick,,app,id2\n`);
  eq(b.added, ["id1", "id2"]);
  eq(b.skipped, ["old"]);
  ok(!b.text.includes("\r"), "no CR");
  eq([...S.existingIds(b.text)], ["old", "id1", "id2"]);
  eq(S.appendRows(b.text, "floor", [row("id1")]).text, b.text, "appending a known id changes nothing");
});

await test("commit message names the ledger and the row", () => {
  eq(S.commitMessage("floor", [row("a")]), "app: floor move 25");
  eq(S.commitMessage("floor", [row("a", { kind: "sick", minutes: "" })]), "app: floor sick");
  eq(S.commitMessage("recall", [{ card_id: "c-0003", result: "y" }, { card_id: "c-0004", result: "n" }]), "app: recall c-0003 y (+1)");
  eq(S.ledgerPath("checks", "2027-01-02"), "data/checks/2027.csv");
});

await test("first append creates the file without a sha; the same row again writes nothing", async () => {
  const { fake, gh } = hub();
  const r1 = await S.appendToLedger(gh, "floor", [row("id1")], noWait);
  eq([r1.written, r1.attempts], [1, 1]);
  eq(fake.text(FLOOR), `${HEAD}2026-11-26,move,25,app,id1\n`);
  const put = JSON.parse(fake.puts()[0].body);
  eq([put.sha, put.branch, put.message], [undefined, "main", "app: floor move 25"]);
  const r2 = await S.appendToLedger(gh, "floor", [row("id1")], noWait);
  eq([r2.written, r2.skipped], [0, 1]);
  eq(fake.puts().length, 1, "no second PUT");
});

await test("sha conflict: re-GET, keep the other writer's row, retry with backoff", async () => {
  const { fake, gh } = hub();
  fake.seed(FLOOR, `${HEAD}2026-11-25,move,20,cli,old\n`);
  fake.onPut.push((path) => { fake.seed(path, `${fake.text(path)}2026-11-26,hard,40,issue,bot\n`); return null; });
  sleeps.length = 0;
  const r = await S.appendToLedger(gh, "floor", [row("id1")], noWait);
  eq([r.written, r.attempts], [1, 2]);
  eq(sleeps, [400]);
  eq(fake.text(FLOOR), `${HEAD}2026-11-25,move,20,cli,old\n2026-11-26,hard,40,issue,bot\n2026-11-26,move,25,app,id1\n`);
});

await test("conflict that never clears gives up after 3 retries", async () => {
  const { fake, gh } = hub();
  fake.seed(FLOOR, HEAD);
  for (let i = 0; i < 9; i += 1) fake.onPut.push(() => fake.res(409, {}));
  sleeps.length = 0;
  await rejects(() => S.appendToLedger(gh, "floor", [row("id1")], noWait), "conflict");
  eq(fake.puts().length, 4, "1 try + 3 retries");
  eq(sleeps, [400, 800, 1600]);
  eq(fake.text(FLOOR), HEAD, "nothing written");
});

await test("422 is treated as a conflict too", async () => {
  const { fake, gh } = hub();
  fake.seed(FLOOR, HEAD);
  fake.onPut.push(() => fake.res(422, {}));
  const r = await S.appendToLedger(gh, "floor", [row("id1")], noWait);
  eq([r.written, r.attempts], [1, 2]);
});

await test("lost response: the write landed, the retry sees the id and does not write twice", async () => {
  const { fake, gh } = hub();
  const q = new S.Queue(new MemoryStorage());
  q.add("floor", row("id1"));
  fake.onPut.push((path, body) => { fake.seed(path, S.b64decodeUtf8(body.content)); throw new TypeError("connection dropped"); });
  const first = await S.flush(gh, q, noWait);
  eq([first.sent, first.failed, first.error], [0, 1, "network"]);
  eq(q.all().length, 1, "still queued");
  const second = await S.flush(gh, q, noWait);
  eq([second.sent, second.skipped, second.failed], [0, 1, 0]);
  eq(q.all().length, 0);
  eq(fake.text(FLOOR), `${HEAD}2026-11-26,move,25,app,id1\n`, "exactly one row");
});

await test("offline: rows stay queued and go out on the next flush", async () => {
  const { fake, gh } = hub();
  const q = new S.Queue(new MemoryStorage());
  q.add("floor", row("id1"));
  q.add("checks", { date: "2026-11-26", rule_id: "gate1", kept: "n", tag: "fomo", src: "app", id: "id2" });
  fake.onAny.push(() => { throw new TypeError("offline"); });
  const off = await S.flush(gh, q, noWait);
  eq([off.sent, off.failed, off.error], [0, 1, "network"]);
  eq(q.all().map((it) => [it.row.id, it.tries, it.error]), [["id1", 1, "network"], ["id2", 0, ""]], "stops at the first network error");
  const on = await S.flush(gh, q, noWait);
  eq([on.sent, on.failed], [2, 0]);
  eq(fake.puts().map((c) => JSON.parse(c.body).message), ["app: floor move 25", "app: checks gate1 n"]);
  eq(fake.text("data/checks/2026.csv"), "date,rule_id,kept,tag,src,id\n2026-11-26,gate1,n,fomo,app,id2\n");
  eq(q.recent().map((it) => it.row.id), ["id1", "id2"]);
});

await test("a rejected token stops the flush and keeps every row", async () => {
  const { fake, gh } = hub();
  const q = new S.Queue(new MemoryStorage());
  q.add("floor", row("id1"));
  fake.onAny.push(() => fake.res(401, {}));
  const r = await S.flush(gh, q, noWait);
  eq([r.sent, r.failed, r.error], [0, 1, "auth"]);
  eq(q.all().length, 1);
  eq(fake.puts().length, 0);
});

await test("only one flush runs at a time", async () => {
  const { gh } = hub();
  const q = new S.Queue(new MemoryStorage());
  q.add("floor", row("id1"));
  const [a, b] = await Promise.all([S.flush(gh, q, noWait), S.flush(gh, q, noWait)]);
  eq([a.ran, b.ran], [true, false]);
  eq(a.sent, 1);
});

await test("the token travels only in the Authorization header, to the one allowed host", async () => {
  const { fake, gh } = hub();
  const q = new S.Queue(new MemoryStorage());
  q.add("floor", row("id1"));
  await S.flush(gh, q, noWait);
  await gh.testConnection();
  ok(fake.calls.length >= 3, "calls were made");
  for (const c of fake.calls) {
    ok(c.url.startsWith(`${S.API}/repos/owner/life-sci`), `unexpected url ${c.url}`);
    eq(c.headers.Authorization, `Bearer ${TOKEN}`);
    ok(!c.url.includes(TOKEN) && !c.body.includes(TOKEN), "token leaked into url or body");
    eq([c.init.credentials, c.init.cache, c.init.referrerPolicy], ["omit", "no-store", "no-referrer"]);
  }
  ok(!q.exportJson().includes(TOKEN), "token in queue export");
  ok(!JSON.stringify(gh).includes(TOKEN), "token serialised with the client");
  ok(!JSON.stringify(q.recent()).includes(TOKEN) && !JSON.stringify(q.all()).includes(TOKEN));
  eq(S.API, "https://api.github.com");
});

await test("getFile, fetchState and testConnection report what happened", async () => {
  const { fake, gh } = hub();
  eq(await gh.getFile("out/state.json"), { exists: false, text: "", sha: null });
  await rejects(() => S.fetchState(gh, "out/state.json"), "notfound");
  fake.seed("out/state.json", JSON.stringify({ schema: 1, next: { text: "今天动 10 分钟就算数" } }));
  eq((await S.fetchState(gh, "out/state.json")).next.text, "今天动 10 分钟就算数");
  fake.seed("out/bad.json", "{not json");
  await rejects(() => S.fetchState(gh, "out/bad.json"), "http");
  eq(await gh.testConnection(), { ok: true, status: 200, private: true, canPush: true });
  fake.onAny.push(() => fake.res(404, {}));
  eq((await gh.testConnection()).reason, "notfound");
  fake.onAny.push(() => fake.res(401, {}));
  eq((await gh.testConnection()).reason, "auth");
  let threw = "";
  try { new S.GitHub({ owner: "o", repo: "r", token: "" }); } catch (e) { threw = e.kind; }
  eq(threw, "config");
});

await test("queue: id dedup, double-tap guard, remove, corrupt storage", () => {
  const st = new MemoryStorage();
  const q = new S.Queue(st);
  const t0 = new Date("2026-11-26T12:00:00Z");
  eq(q.add("floor", row("id1"), { now: t0 }).added, true);
  eq(q.add("floor", row("id1"), { now: t0 }).added, false, "same id");
  eq(q.add("floor", row("id2"), { now: new Date(t0.getTime() + 800) }).added, false, "double tap inside 3 s");
  eq(q.add("floor", row("id3", { minutes: 30 }), { now: new Date(t0.getTime() + 900) }).added, true, "different minutes");
  eq(q.add("floor", row("id4"), { now: new Date(t0.getTime() + 5000) }).added, true, "same row later is a real second entry");
  eq(q.all().map((it) => it.row.id), ["id1", "id3", "id4"]);
  q.remove(["id3"]);
  eq(q.all().map((it) => it.row.id), ["id1", "id4"]);
  let kind = "";
  try { q.add("floor", row("x", { kind: "jog" })); } catch (e) { kind = e.kind; }
  eq(kind, "invalid");
  st.setItem("lifesci.queue.v1", "{broken");
  eq(q.all(), []);
});

await test("queue export and import round trip; bad input is refused", () => {
  const q = new S.Queue(new MemoryStorage());
  q.add("floor", row("id1"));
  q.add("recall", { date: "2026-11-26", card_id: "c-0003", result: "y", src: "app", id: "id2" });
  const text = q.exportJson();
  const other = new S.Queue(new MemoryStorage());
  other.add("floor", row("id1"));
  eq(other.importJson(text), { added: 1, skipped: 1 });
  eq(other.all().map((it) => it.row.id), ["id1", "id2"]);
  const bad = JSON.stringify({ kind: "lifesci-queue", version: 1, items: [{ ledger: "floor", row: row("z", { kind: "jog" }) }, { ledger: "nope", row: {} }, null] });
  eq(other.importJson(bad), { added: 0, skipped: 3 });
  for (const junk of ["not json", "{}", '{"kind":"other","items":[]}']) {
    let kind = "";
    try { other.importJson(junk); } catch (e) { kind = e.kind; }
    eq(kind, "invalid");
  }
});

await test("sent rows wait for the next rebuild; the overlay covers today only", () => {
  const q = new S.Queue(new MemoryStorage());
  q.add("floor", row("id1"));
  q.add("floor", row("id2", { date: "2026-11-25", minutes: 30 }));
  q.add("recall", { date: "2026-11-26", card_id: "c-0003", result: "n", src: "app", id: "id3" });
  q.add("checks", { date: "2026-11-26", rule_id: "gate1", kept: "na", tag: "", src: "app", id: "id4" });
  q.markSynced(["id1"], new Date("2026-11-26T12:00:00Z"));
  const o = S.localOverlay(q, "2026-11-26");
  eq(o.floor, [{ kind: "move", minutes: 25, id: "id1", status: "sent" }]);
  eq(o.recall, { "c-0003": { result: "n", status: "pending" } });
  eq(o.rules, { gate1: { kept: "na", tag: "", status: "pending" } });
  eq(o.pending, 3);
  q.pruneRecent("2026-11-26T11:00:00Z");
  eq(q.recent().length, 1, "state built before the write: keep");
  q.pruneRecent("2026-11-27T06:40:00+08:00");
  eq(q.recent().length, 0, "state built after the write: drop");
});

await test("pledges: the strict writer takes the four events and refuses bad ids and amounts", () => {
  const row = (over) => ({ date: "2026-11-26", module_id: "call_family", event: "done", amount: 1, src: "app", id: "p1", ...over });
  eq(S.validateRow("pledges", row({})), null);
  eq(S.validateRow("pledges", row({ amount: "" })), null, "blank amount means 1");
  eq(S.validateRow("pledges", row({ amount: 45 })), null);
  for (const event of ["skip", "pause", "resume"]) eq(S.validateRow("pledges", row({ event, amount: "" })), null, event);
  eq(S.validateRow("pledges", row({ event: "undo" })), "bad event");
  for (const module_id of ["", "Call", "1st", "call family", "call-family", "a".repeat(33)]) eq(S.validateRow("pledges", row({ module_id })), "bad module_id", module_id);
  for (const amount of [0, "0", "1.5", -3, "many", "01"]) eq(S.validateRow("pledges", row({ amount })), "bad amount", String(amount));
  eq(S.validateRow("pledges", row({ module_id: "a,b" })), "bad character in module_id");
  eq(S.SCHEMAS.pledges.slice(-2), ["src", "id"], "the id stays the last column: dedup reads it there");
});

await test("pledges: one ledger for every pledge, header on the first append, readable commit message", () => {
  const rows = [
    { date: "2026-11-26", module_id: "call_family", event: "done", amount: 1, src: "app", id: "p1" },
    { date: "2026-11-26", module_id: "exam_prep", event: "pause", amount: "", src: "app", id: "p2" },
  ];
  eq(S.ledgerPath("pledges", "2026-11-26"), "data/pledges/2026.csv");
  const out = S.appendRows("", "pledges", rows);
  eq(out.text, "date,module_id,event,amount,src,id\n2026-11-26,call_family,done,1,app,p1\n2026-11-26,exam_prep,pause,,app,p2\n");
  eq(S.appendRows(out.text, "pledges", rows).added, [], "the same ids again add nothing");
  eq(S.commitMessage("pledges", rows), "app: pledges call_family done 1 (+1)");
  eq(S.commitMessage("pledges", rows.slice(1)), "app: pledges exam_prep pause");
});

await test("overlay: pledge rows are kept whatever their date, oldest first; the rest still covers today only", () => {
  const q = new S.Queue(new MemoryStorage());
  const add = (id, date, event, amount = "") => q.add("pledges", { date, module_id: "desk", event, amount, src: "app", id }, { now: new Date("2026-11-26T02:00:00Z") });
  add("a", "2026-11-24", "done", 1);
  add("b", "2026-11-24", "pause");
  q.markSynced(["a", "b"], new Date("2026-11-26T03:00:00Z"));
  add("c", "2026-11-26", "resume");
  q.add("pledges", { date: "2026-11-26", module_id: "other", event: "skip", amount: "", src: "app", id: "d" });
  q.add("floor", { date: "2026-11-24", kind: "move", minutes: 20, src: "app", id: "f" });
  const o = S.localOverlay(q, "2026-11-26");
  eq(o.pledges.desk.map((e) => [e.id, e.event, e.date, e.status]),
    [["a", "done", "2026-11-24", "sent"], ["b", "pause", "2026-11-24", "sent"], ["c", "resume", "2026-11-26", "pending"]]);
  eq(o.pledges.other.map((e) => e.event), ["skip"]);
  eq(o.floor, [], "a floor row from another day is not in today's overlay");
  eq(o.pending, 3);
  q.pruneRecent("2026-11-26T04:00:00Z");                       // the rebuild has them now
  eq(S.localOverlay(q, "2026-11-26").pledges.desk.map((e) => e.id), ["c"]);
});

await test("module list: taken from the state file as it is; the four fixed sections when the file has none", () => {
  const old = { subs: { floor: "a", recall: "b", rules: "c", est: "d" } };
  eq(modulesOf(old).map((m) => [m.id, m.kind, m.sub]), [["floor", "floor", "a"], ["recall", "recall", "b"], ["rules", "rules", "c"], ["est", "est", "d"]]);
  eq(modulesOf({ ...old, modules: [] }).length, 4);
  const listed = [{ id: "floor", kind: "floor", title: "日常锻炼", sub: "x" }, { id: "desk", kind: "pledge", title: "整理书桌", sub: "y" }];
  eq(modulesOf({ ...old, modules: listed }), listed, "no section is added back: recall and rules are switched off here");
});

await test("uuid looks like a version 4 uuid and does not repeat", () => {
  const a = S.uuid();
  ok(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(a), a);
  ok(a !== S.uuid());
  eq(S.validateRow("floor", row(a)), null, "a uuid is a valid id");
});

// ---------------------------------------------------------------- uistate.js

const fixture = document.getElementById("fixture");
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  for (const k of kids) n.append(k);
  return n;
}
function buildFixture() {
  fixture.replaceChildren();
  const tall = () => el("div", { style: "height:2000px" }, "tall");
  const root = el("div", { "data-screen": "today" },
    el("section", { id: "f-today", "data-scroll": "today", style: "height:200px;overflow:auto" },
      el("input", { "data-draft": "minutes", value: "" }),
      el("input", { type: "password", "data-draft": "token", value: "" }),
      el("input", { "data-draft": "secret", "data-secret": "", value: "" }),
      el("input", { type: "checkbox", "data-draft": "flag" }),
      el("details", { "data-keep": "away" }, el("summary", {}, "s"), "body"),
      tall()),
    el("section", { id: "f-board", "data-scroll": "board", style: "height:200px;overflow:auto" },
      el("details", { "data-keep": "floor", open: "" }, el("summary", {}, "s"), "body"), tall()));
  fixture.append(root);
  return root;
}
const frames = (n = 2) => new Promise((resolve) => { const step = () => { n -= 1; if (n <= 0) resolve(); else requestAnimationFrame(step); }; requestAnimationFrame(step); });

await test("capture and restore: screen, open details, drafts", () => {
  const root = buildFixture();
  root.dataset.screen = "recall";
  root.querySelector('[data-draft="minutes"]').value = "35";
  root.querySelector('[data-draft="flag"]').checked = true;
  root.querySelector('[data-keep="away"]').open = true;
  root.querySelector('[data-keep="floor"]').open = false;
  const state = JSON.parse(JSON.stringify(U.capture(root)));
  const fresh = buildFixture();
  U.restore(fresh, state);
  eq(fresh.dataset.screen, "recall");
  eq(fresh.querySelector('[data-draft="minutes"]').value, "35");
  eq(fresh.querySelector('[data-draft="flag"]').checked, true);
  eq([fresh.querySelector('[data-keep="away"]').open, fresh.querySelector('[data-keep="floor"]').open], [true, false]);
});

await test("password fields and data-secret fields are never captured or restored", () => {
  const root = buildFixture();
  root.querySelector('[data-draft="token"]').value = TOKEN;
  root.querySelector('[data-draft="secret"]').value = "hidden";
  const state = U.capture(root);
  ok(!JSON.stringify(state).includes(TOKEN) && !JSON.stringify(state).includes("hidden"));
  const fresh = buildFixture();
  U.restore(fresh, { drafts: { token: "x", secret: "y" } });
  eq([fresh.querySelector('[data-draft="token"]').value, fresh.querySelector('[data-draft="secret"]').value], ["", ""]);
});

await test("scroll: a hidden pane keeps its remembered position", () => {
  const root = buildFixture();
  const today = root.querySelector("#f-today");
  const board = root.querySelector("#f-board");
  today.scrollTop = 300;
  board.scrollTop = 450;
  let state = U.capture(root);
  eq(state.scroll, { today: 300, board: 450 });
  board.style.display = "none";                       // folded: only one pane is shown
  today.scrollTop = 120;
  state = U.capture(root, state);
  eq(state.scroll, { today: 120, board: 450 }, "the hidden pane is not reset to 0");
  board.style.display = "";                           // unfolded again
  board.scrollTop = 0;
  U.restoreScroll(root, state);
  eq([today.scrollTop, board.scrollTop], [120, 450]);
});

await test("save and load survive a round trip and a corrupt value", () => {
  const st = new MemoryStorage();
  U.save(st, { screen: "rules", open: { a: true }, scroll: { today: 12 }, drafts: { minutes: "40" } });
  eq(U.load(st), { screen: "rules", open: { a: true }, scroll: { today: 12 }, drafts: { minutes: "40" } });
  st.setItem(U.KEY, "{broken");
  eq(U.load(st), {});
  eq(U.forget({ open: { "answer-c1": true, floor: true }, drafts: { "tag-g1": "fomo", minutes: "5" } }, "answer-"),
    { open: { floor: true }, drafts: { "tag-g1": "fomo", minutes: "5" } });
});

await test("attach: a resize restores the pane that comes back; a re-render keeps the place", async () => {
  const root = buildFixture();
  const st = new MemoryStorage();
  const ui = U.attach(root, st);
  const today = root.querySelector("#f-today");
  const board = root.querySelector("#f-board");
  root.querySelector('[data-draft="minutes"]').value = "35";
  root.querySelector('[data-keep="away"]').open = true;
  today.scrollTop = 240;
  board.scrollTop = 500;
  ui.snap();
  board.style.display = "none";                       // fold
  window.dispatchEvent(new Event("resize"));
  await frames();
  eq(today.scrollTop, 240);
  board.style.display = "";                           // unfold
  board.scrollTop = 0;
  window.dispatchEvent(new Event("resize"));
  await frames();
  eq(board.scrollTop, 500, "board scroll came back after the unfold");
  ui.keep(() => {                                     // the app rebuilt the today pane after new data
    const input = today.querySelector('[data-draft="minutes"]');
    const details = today.querySelector('[data-keep="away"]');
    input.replaceWith(el("input", { "data-draft": "minutes", value: "" }));
    details.replaceWith(el("details", { "data-keep": "away" }, el("summary", {}, "s"), "body"));
  });
  eq(today.querySelector('[data-draft="minutes"]').value, "35");
  eq(today.querySelector('[data-keep="away"]').open, true);
  ui.go("board");
  eq([root.dataset.screen, U.load(st).screen], ["board", "board"]);
});

await test("forget: an answered question starts clean the next time, though the old screen still showed it", () => {
  const root = buildFixture();
  const st = new MemoryStorage();
  const ui = U.attach(root, st);
  const today = root.querySelector("#f-today");
  const fresh = () => {
    today.querySelector('[data-draft="minutes"]').replaceWith(el("input", { "data-draft": "minutes", value: "" }));
    today.querySelector('[data-keep="away"]').replaceWith(el("details", { "data-keep": "away" }, el("summary", {}, "s"), "body"));
  };
  const shown = () => [today.querySelector('[data-draft="minutes"]').value, today.querySelector('[data-keep="away"]').open];
  today.querySelector('[data-draft="minutes"]').value = "35";
  today.querySelector('[data-keep="away"]').open = true;
  ui.snap();
  ui.forget("minutes");
  ui.forget("away");
  ui.keep(fresh);
  eq(shown(), ["", false]);
  today.querySelector('[data-draft="minutes"]').value = "20";
  ui.keep(fresh);
  eq(shown(), ["20", false], "only what was there before is forgotten");
});

await test("a reload restores from session storage", () => {
  const st = new MemoryStorage();
  const before = buildFixture();
  const ui = U.attach(before, st);
  before.dataset.screen = "rules";
  before.querySelector('[data-draft="minutes"]').value = "45";
  before.querySelector('[data-keep="floor"]').open = false;
  before.querySelector("#f-board").scrollTop = 333;
  ui.snap();
  const after = buildFixture();                       // a new document
  U.attach(after, st).restore();
  eq(after.dataset.screen, "rules");
  eq(after.querySelector('[data-draft="minutes"]').value, "45");
  eq(after.querySelector('[data-keep="floor"]').open, false);
  eq(after.querySelector("#f-board").scrollTop, 333);
});

// ---------------------------------------------------------------- report

fixture.replaceChildren();
const pass = results.filter((r) => r.ok).length;
const fail = results.length - pass;
const list = document.getElementById("list");
for (const r of results) {
  const li = document.createElement("li");
  li.className = r.ok ? "ok" : "bad";
  li.textContent = r.ok ? `PASS ${r.name}` : `FAIL ${r.name}: ${r.error}`;
  list.append(li);
}
document.getElementById("summary").textContent = `${pass} passed, ${fail} failed, ${results.length} tests`;
window.__results = { done: true, pass, fail, total: results.length, results };
