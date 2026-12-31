// Run with TZ=Asia/Shanghai node --test tests/todos-e2e.mjs. Only uses the bundled demo.
import test from "node:test";
import assert from "node:assert/strict";
import { start } from "./cdp.mjs";

test("待办从今日到清单、手记和统计，离线重载仍保留最新版本", async (t) => {
  const b = await start({ port: 8771, debug: 9341 });
  t.after(() => b.close());
  const day = "2026-12-16";
  const title = "核对清单 <样例>";
  const note = '第一行, "原始记录"\n第二行';
  const home = '#today .tile[data-mid="todo"]';
  const journal = '#calendar .jmod[data-mid="todo"]';
  const stats = '#stats .smod[data-mid="todo"]';
  const tab = async (name) => {
    if (["今日", "待办"].includes(name)) return b.click(".tabs button", name);
    await b.click(".tabs button", "更多");
    await b.click("#more button", name);
  };
  const openList = async () => {
    await tab("待办");
    await b.eval('document.querySelectorAll("#todos details").forEach(d => d.open = true)');
  };
  const group = async (expected) => {
    const groups = await b.eval(`[...document.querySelectorAll("#todos .todo-item")]
      .filter(row => row.textContent.includes(${JSON.stringify(title)}))
      .map(row => row.closest("[data-group]").dataset.group)`);
    assert.deepEqual(groups, expected ? [expected] : [], "每项只在一个组出现一次");
  };
  const toggle = async () => {
    await b.eval(`[...document.querySelectorAll('#todos .todo-item')]
      .find(row => row.textContent.includes(${JSON.stringify(title)}))
      .querySelector('[data-act="toggle-todo"]').click()`);
  };
  const edit = () => b.click('#todos [data-act="edit-todo"]', title);
  const save = () => b.click('#todo-dialog [data-act="save-todo"]');

  await b.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 780, deviceScaleFactor: 1, mobile: true });
  await b.open(`index.html?now=${day}T19:59`);
  await b.wait("navigator.serviceWorker.controller != null", 10000);
  const preview = await b.text(home);
  assert.match(preview, /整理本周复盘笔记/);
  assert.doesNotMatch(preview, /取洗好的外套|预约周末的羽毛球场/);
  await b.click('#today [data-act="quick"]');
  await b.click('#quick-dialog [data-act="new-todo"]');
  await b.type("#todo-title", title);
  await b.type("#todo-due", "2026-12-17");
  await b.type("#todo-note", note);
  assert.ok(await b.eval('document.querySelector("#todo-dialog").scrollWidth <= document.querySelector("#todo-dialog").clientWidth'));
  await save();
  await openList();
  await group("later");
  await edit();
  await b.type("#todo-due", day);
  await b.type("#todo-time", "20:00");
  await save();
  await group("today");
  assert.ok(await b.eval('document.querySelector("#todos").scrollWidth <= document.querySelector("#todos").clientWidth'));
  await tab("日历");
  assert.ok((await b.text(journal)).includes(title));

  await b.offline(true);
  await b.open(`index.html?now=${day}T20:01`);
  await tab("统计");
  const before = await b.text(stats);
  await openList();
  await group("overdue");
  await edit();
  assert.equal(await b.eval('document.querySelector("#todo-note").value'), note);
  await b.type("#todo-title", title + "（修改）");
  await save();
  await toggle();
  await group("done");
  await tab("日历");
  assert.ok((await b.text(journal)).includes(title + "（修改）"));
  await tab("统计");
  assert.notEqual(await b.text(stats), before);
  await openList();
  await toggle();
  await group("overdue");
  await tab("统计");
  assert.equal(await b.text(stats), before);

  await tab("模块");
  await b.click('#modules [data-act="hide-todo"]');
  await tab("今日");
  assert.equal(await b.text(home), "");
  await openList();
  await group("overdue");
  await tab("模块");
  await b.click('#modules [data-act="hide-todo"]');
  await tab("今日");
  assert.match(await b.text(home), /整理本周复盘笔记/);
  await openList();
  await group("overdue");
  await edit();
  await b.click('#todo-dialog [data-act="delete-todo"]');
  await b.click('#todo-dialog [data-act="confirm-delete"]');
  await b.open(`index.html?now=${day}T20:02`);
  await openList();
  await group(null);
  assert.ok(!b.requests.some(url => url.includes("api.github.com")));
  assert.deepEqual(b.errors.filter(e => !e.includes("net::ERR_INTERNET_DISCONNECTED")), []);
});
