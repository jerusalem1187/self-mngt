// A very small Chrome DevTools Protocol client for the browser checks (no npm packages).
// Starts headless Chrome and a static file server for the app, and drives one page.
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function start({ port = 8765, debug = 9333, chrome = process.env.CHROME || "google-chrome" } = {}) {
  // Another run on the same ports would answer in place of this one.
  for (const p of [port, debug]) {
    if (await fetch(`http://127.0.0.1:${p}/`).then(() => true, () => false)) throw new Error(`port ${p} is already in use`);
  }
  const server = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "--directory", ROOT], { stdio: "ignore" });
  const profile = mkdtempSync(join(tmpdir(), "lifesci-chrome-"));
  // An extension the system puts into every new profile cancels the requests in flight while it loads: do without.
  const browser = spawn(chrome, ["--headless=new", `--remote-debugging-port=${debug}`, `--user-data-dir=${profile}`, "--no-first-run", "--disable-extensions",
    "--no-default-browser-check", "--disable-gpu", "--no-sandbox", "--window-size=412,915", "about:blank"], { stdio: "ignore" });
  const stop = () => { browser.kill(); server.kill(); };
  process.once("exit", stop);                      // a run that fails half-way must not keep the ports
  // Chrome answers on the port a moment before its first page exists.
  let page = null;
  for (let i = 0; i < 100 && !page; i += 1) {
    await sleep(100);
    try { page = (await (await fetch(`http://127.0.0.1:${debug}/json`)).json()).find((t) => t.type === "page"); } catch (e) { /* not up yet */ }
  }
  if (!page) {
    stop();
    throw new Error(`no Chrome page on port ${debug}`);
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let seq = 0;
  const waiting = new Map();
  const errors = [];
  const requests = [];
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiting.has(msg.id)) { const { ok, fail } = waiting.get(msg.id); waiting.delete(msg.id); msg.error ? fail(new Error(msg.error.message)) : ok(msg.result); }
    if (msg.method === "Runtime.exceptionThrown") errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") errors.push(msg.params.args.map((a) => a.value || a.description).join(" "));
    if (msg.method === "Network.requestWillBeSent") requests.push(msg.params.request.url);
    if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") errors.push(`${msg.params.entry.text} ${msg.params.entry.url || ""}`);
  });
  const send = (method, params = {}) => new Promise((ok, fail) => { seq += 1; waiting.set(seq, { ok, fail }); ws.send(JSON.stringify({ id: seq, method, params })); });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");
  await send("Network.enable");
  const base = `http://127.0.0.1:${port}/`;

  const api = {
    base, errors, requests, send,
    async eval(expr) {
      const r = await send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true });
      if (r.exceptionDetails) throw new Error(`${r.exceptionDetails.exception?.description || r.exceptionDetails.text}\n in: ${expr.slice(0, 200)}`);
      return r.result.value;
    },
    async open(path) {
      await send("Page.navigate", { url: base + path });
      for (let i = 0; i < 100; i += 1) {
        await sleep(100);
        try { if (await api.eval("document.documentElement.dataset.ready === '1'")) return; } catch (e) { /* navigating */ }
      }
      throw new Error(`page did not become ready: ${path}\n${errors.join("\n")}`);
    },
    async wait(expr, ms = 5000) {
      for (let t = 0; t < ms; t += 100) { if (await api.eval(expr)) return true; await sleep(100); }
      throw new Error(`timed out waiting for: ${expr}`);
    },
    /** Click the first element matching a selector (optionally whose text includes `text`). */
    async click(sel, text = "") {
      const ok = await api.eval(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => e.getClientRects().length && e.textContent.includes(${JSON.stringify(text)}));
        if (!els.length) return false; els[0].click(); return true; })()`);
      if (!ok) throw new Error(`nothing to click: ${sel} ${text}`);
      await sleep(80);
    },
    /** Press the element where it is on screen. Unlike click() this is a user gesture, which Chrome wants for some things. */
    async tap(sel, text = "") {
      const at = await api.eval(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.getClientRects().length && e.textContent.includes(${JSON.stringify(text)}));
        if (!el) return null; el.scrollIntoView({ block: "center" }); const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
      if (!at) throw new Error(`nothing to tap: ${sel} ${text}`);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, x: at[0], y: at[1], button: "left", clickCount: 1 });
      await sleep(80);
    },
    /** Type into an input/textarea the way a user does (fires input and change). */
    async type(sel, value) {
      const ok = await api.eval(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(sel)})].find((e) => e.getClientRects().length); if (!el) return false;
        el.focus(); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); return true; })()`);
      if (!ok) throw new Error(`nothing to type into: ${sel}`);
      await sleep(50);
    },
    /** Set the control inside the .form-row (or fieldset) whose label starts with `label`, within `scope`. */
    async setLabel(scope, label, value) {
      const ok = await api.eval(`(() => { const rows = [...document.querySelectorAll(${JSON.stringify(scope)} + " label.form-row")];
        const row = rows.find((r) => r.querySelector("span") && r.querySelector("span").textContent.startsWith(${JSON.stringify(label)}));
        if (!row) return false; const el = row.querySelector("input, select, textarea"); el.focus(); el.value = ${JSON.stringify(String(value))};
        el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); el.blur(); return true; })()`);
      if (!ok) throw new Error(`no field labelled ${label} in ${scope}`);
      await sleep(60);
    },
    /** Tick a radio or checkbox whose visible label is `text`, inside the n-th element matching `scope`. */
    async tick(scope, text, nth = 0) {
      const ok = await api.eval(`(() => { const box = [...document.querySelectorAll(${JSON.stringify(scope)})].filter((e) => e.getClientRects().length)[${nth}]; if (!box) return false;
        const lab = [...box.querySelectorAll("label")].find((l) => l.textContent.trim() === ${JSON.stringify(text)}); if (!lab) return false;
        lab.querySelector("input").click(); return true; })()`);
      if (!ok) throw new Error(`nothing to tick: ${scope} ${text}`);
      await sleep(60);
    },
    /** Tick the option `text` in the visible fieldset whose legend starts with `legend`. */
    async choose(scope, legend, text) {
      const ok = await api.eval(`(() => { const fs = [...document.querySelectorAll(${JSON.stringify(scope)} + " fieldset")].filter((e) => e.getClientRects().length)
        .find((f) => f.querySelector("legend") && f.querySelector("legend").textContent.startsWith(${JSON.stringify(legend)})); if (!fs) return false;
        const lab = [...fs.querySelectorAll("label")].find((l) => l.textContent.trim() === ${JSON.stringify(text)}); if (!lab) return false;
        lab.querySelector("input").click(); return true; })()`);
      if (!ok) throw new Error(`nothing to choose: ${legend} ${text}`);
      await sleep(60);
    },
    text: (sel) => api.eval(`[...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => e.getClientRects().length).map((e) => e.innerText).join("\\n---\\n")`),
    /** Answer every request to api.github.com from `handler(req)` -> { status, json | text } or { fail: true }. */
    async fakeGitHub(handler) {
      // Leaving or reloading a page retires the requests it was still waiting for: nobody is there to take the answer.
      const answer = (method, params) => send(method, params).catch((err) => { if (err.message !== "Invalid InterceptionId.") throw err; });
      await send("Fetch.enable", { patterns: [{ urlPattern: "https://api.github.com/*" }] });
      ws.addEventListener("message", async (ev) => {
        const msg = JSON.parse(ev.data);
        if (msg.method !== "Fetch.requestPaused") return;
        const { requestId, request } = msg.params;
        const cors = [{ name: "Access-Control-Allow-Origin", value: "*" }, { name: "Access-Control-Allow-Headers", value: "*" },
          { name: "Access-Control-Allow-Methods", value: "GET, PUT, OPTIONS" }, { name: "Content-Type", value: "application/json" }];
        if (request.method === "OPTIONS") { await answer("Fetch.fulfillRequest", { requestId, responseCode: 204, responseHeaders: cors }); return; }
        const res = await handler(request);
        if (res.fail) { await answer("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" }); return; }
        const text = res.text ?? JSON.stringify(res.json ?? {});
        await answer("Fetch.fulfillRequest", { requestId, responseCode: res.status || 200, responseHeaders: cors, body: Buffer.from(text).toString("base64") });
      });
    },
    async offline(on) { await send("Network.emulateNetworkConditions", { offline: on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); },
    async shot(file) {
      const r = await send("Page.captureScreenshot", { format: "png" });
      (await import("node:fs")).writeFileSync(file, Buffer.from(r.data, "base64"));
    },
    async close() { try { ws.close(); } catch (e) { /* closed */ } stop(); process.off("exit", stop); await sleep(200); try { rmSync(profile, { recursive: true, force: true }); } catch (e) { /* busy */ } },
  };
  return api;
}
