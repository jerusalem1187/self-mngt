import test from "node:test";
import assert from "node:assert/strict";
import { buildIndex } from "../core.js";
import { Queue, V2, flush, SyncError, validateRecord } from "../sync.js";
import { Store, readRemote } from "../store2.js";
import { latestVersion, todoGroup, todoList } from "../todos.js";

const task = {
  v: 2, type: "todo", mid: "todo", id: "event-1", tid: "task-1", rev: 1,
  date: "2026-12-31", rec: "2026-12-31T21:30:00+08:00", deleted: false,
  title: "确认预约", note: '第一行, "备注"\n第二行', due: "2027-01-01", time: "09:00", done: "",
};

test("edits, completion, reopening and removal merge by task id even with shuffled retries", () => {
  const edit = { ...task, id: "event-2", rev: 2, title: "改期" };
  const done = { ...edit, id: "event-3", rev: 3, done: "2026-12-31" };
  const reopened = { ...edit, id: "event-4", rev: 4 };
  const removed = { ...reopened, id: "event-5", rev: 5, deleted: true };
  assert.deepEqual(todoList(buildIndex([done, edit, task, edit])), [done]);
  assert.deepEqual(todoList(buildIndex([edit, reopened, done])), [reopened]);
  assert.deepEqual(todoList(buildIndex([removed, done, edit, reopened, task])), []);
  assert.deepEqual(latestVersion(buildIndex([removed, done, edit, reopened, task]), "todo", "task-1"), removed, "a deletion is a version too");
  assert.equal(latestVersion(buildIndex([task]), "todo", "task-2"), null);
  const conflict = { ...edit, id: "event-6", title: "新时间" };
  const later = { ...edit, id: "event-7", rec: "2026-12-31T14:00:00Z" };
  assert.deepEqual(todoList(buildIndex([conflict, edit])), [conflict]);
  assert.deepEqual(todoList(buildIndex([edit, conflict])), [conflict]);
  assert.deepEqual(todoList(buildIndex([later, conflict])), [later]);
});

test("invalid snapshots cannot replace the previous task or enter the sync queue", () => {
  for (const change of [
    { due: "2027-02-29" }, { time: "24:00" }, { due: "" }, { done: true }, { title: "  " },
    { note: {} }, { tid: "" }, { rev: 1.5 }, { rec: "bad" }, { deleted: "false" },
  ]) {
    const invalid = { ...task, id: "event-2", rev: 2, ...change };
    assert.ok(validateRecord(invalid));
    assert.deepEqual(todoList(buildIndex([task, invalid])), [task]);
  }
});

test("deadlines use the actual calendar date before the 04:00 journal cutoff", () => {
  const group = (fields, clock) => todoGroup({ ...task, ...fields }, "2026-12-31", new Date("2027-01-01T" + clock));
  assert.equal(group({ due: "2026-12-31", time: "" }, "00:00"), "overdue");
  assert.equal(group({ time: "01:00" }, "01:00:59"), "today");
  assert.equal(group({ time: "01:00" }, "01:01"), "overdue");
  assert.equal(group({ time: "" }, "23:59:59"), "today");
  assert.equal(group({ due: "2027-01-02" }, "01:02"), "later");
  assert.equal(group({ due: "", time: "" }, "01:02"), "inbox");
  assert.equal(group({ done: "2026-12-31" }, "01:02"), "done");
});

test("pending deadlines first, all-day after timed tasks, undated before done", () => {
  const allDay = { ...task, id: "event-2", tid: "task-2", time: "" };
  const inbox = { ...task, id: "event-3", tid: "task-3", due: "", time: "" };
  const later = { ...task, id: "event-4", tid: "task-4", due: "2027-01-02" };
  const done = { ...task, id: "event-5", tid: "task-5", done: task.date };
  const ix = buildIndex([done, later, inbox, allDay, task]);
  assert.deepEqual(todoList(ix), [task, allDay, later, inbox, done]);
});

class Memory extends Map {
  getItem(key) { return this.get(key) ?? null; }
  setItem(key, value) { this.set(key, value); }
}

test("cross-year sync, import, lost response, read-back and offline reload preserve one task", async () => {
  const storage = new Memory();
  const queue = new Queue(storage);
  const store = new Store(storage, "live", queue);
  const path = "data/v2/todos.jsonl";
  let data = "";
  const gh = {
    async getFile(name) { return name === path && data ? { exists: true, text: data } : { exists: false }; },
    async putFile(name, text, sha, message) {
      assert.equal(name, path);
      assert.equal(message, "app: v2 todo (+1)");
      data = text;
      throw new SyncError("network", "response lost");
    },
  };
  assert.deepEqual((await readRemote(gh, 2027, 2027)).records, []);
  const changed = { ...task, id: "event-2", rev: 2, rec: "2027-01-01T09:00:00+08:00", date: task.due, done: task.due };
  queue.add(V2, task);
  queue.add(V2, changed);
  const backup = queue.exportJson();
  queue.remove([task.id, changed.id]);
  assert.deepEqual(queue.importJson(backup), { added: 2, skipped: 0 });
  assert.deepEqual(queue.importJson(backup), { added: 0, skipped: 2 });
  assert.equal((await flush(gh, queue)).failed, 2);
  assert.equal((await flush(gh, queue)).skipped, 2);
  assert.deepEqual(todoList(store.index(4)), [changed]);
  const remote = await readRemote(gh, 2027, 2027);
  assert.deepEqual(remote.records, [task, changed]);
  store.setBase(remote.records, remote.legacy);
  assert.equal(queue.recent().length, 0);
  assert.deepEqual(todoList(new Store(storage, "live", queue).index(4)), [changed]);
});
