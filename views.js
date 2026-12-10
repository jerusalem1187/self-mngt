// Screens. Each function rebuilds one <section> from the state file and the local overlay.
// Nothing here decides the light, the queue or the shield: those come from state.json.
// Not shown anywhere: run-length counters, combined figures, late counts, period-over-period
// deltas, outcomes. Misses are neutral outlines.
import { h, tpl, fill, parseDay, cnDate } from "./dom.js";
import { mottoBlock } from "./motto.js";

const LIGHT = { green: "绿灯", yellow: "黄灯 · 今天接上", red: "红灯 · 重新开始" };
const KIND = { done: "达标", rest: "计划休息", miss: "没做", away: "请假（生病或出行）" };
const FLOOR_LABEL = { move: "日常活动", hard: "中高强度", bed: "昨晚按时睡觉", sick: "生病", travel: "出行" };
const KEPT = { y: "做到了", n: "没做到", na: "不适用" };
const WEEK = ["一", "二", "三", "四", "五", "六", "日"];
// A pledge (约定) is checked once per period. NOW names the period that is running.
const NOW = { day: "今天", week: "本周", once: "这次" };
const PERIOD_UNIT = { day: "天", week: "周" };
const PLEDGE_KIND = { done: "做到", miss: "没做", off: "不计" };
const PLEDGE_CELL = { done: "done", miss: "miss", off: "away" };
const PLEDGE_EVENT = { skip: "请假", pause: "暂停", resume: "恢复" };
// The sections of the board when the state file has no module list (a file from before the list existed).
const BUILTIN = [
  { id: "floor", kind: "floor", title: "日常锻炼" }, { id: "recall", kind: "recall", title: "卡片复习" },
  { id: "rules", kind: "rules", title: "规则" }, { id: "est", kind: "est", title: "时间预估" },
];

/** The sections to show, in order. The list comes from state.json; the app never decides what is in it. */
export function modulesOf(state) {
  if (Array.isArray(state.modules) && state.modules.length) return state.modules;
  return BUILTIN.map((m) => ({ ...m, sub: (state.subs || {})[m.id] || "" }));
}

function mark(status, mode) {
  if (status === "pending") return h("span", { class: "mark wait" }, mode === "demo" ? "演示，不上传" : "等待同步");
  if (status === "sent") return h("span", { class: "mark sent" }, "已同步，待更新");
  return h("span", { class: "mark in" }, "已生效");
}

function lightChip(state) {
  if (!state.floor.has_data && state.light === "green") return h("span", { class: "chip plain" }, "还没开始记录");
  return h("span", { class: `chip ${state.light}` }, tpl(`i-light-${state.light}`), LIGHT[state.light]);
}

function floorText(e) {
  return e.minutes !== "" && e.minutes !== null && e.minutes !== undefined ? `${FLOOR_LABEL[e.kind]} ${e.minutes} 分钟` : FLOOR_LABEL[e.kind];
}

function fold(key, icon, title, sub, shielded, ...body) {
  return h("section", { class: "card", id: `b-${key}` },
    // The remembered open/closed flag is kept per shield state, so the day the shield turns on
    // every section starts folded again, whatever was open before.
    h("details", { class: "fold", open: !shielded, data: { keep: `board-${key}-${shielded ? "shield" : "open"}` } },
      h("summary", {}, h("span", { class: "fold-ico" }, tpl(`i-${icon}`)),
        h("span", { class: "fold-txt" }, h("h2", {}, title), h("span", {}, sub)), tpl("i-chev")),
      h("div", { class: "fold-body" }, body)));
}

// ---------------------------------------------------------------- Pledges

/**
 * What was tapped on this device for one pledge and is not in the state file yet. Nothing is
 * recalculated: the progress number stays the one from state.json, and the rows tapped here are
 * listed under it. The one thing read from them is the last pause or resume, so that the card
 * can offer the opposite button straight away.
 */
function pledgeLocal(mod, overlay) {
  const all = (overlay.pledges && overlay.pledges[mod.id]) || [];
  const from = mod.window ? mod.window.from : "";
  const switches = all.filter((e) => e.event === "pause" || e.event === "resume");
  const last = switches.length ? switches[switches.length - 1].event : "";
  const rows = all.filter((e) => e.event === "pause" || e.event === "resume" || e.date >= from);
  return { rows, paused: last ? last === "pause" : mod.status === "paused",
    skipped: Boolean(mod.excused) || rows.some((e) => e.event === "skip") };
}

function pledgeEntryText(mod, e) {
  const what = e.event === "done" ? `${e.amount || 1} ${mod.unit}` : `${e.event === "skip" ? NOW[mod.period] : ""}${PLEDGE_EVENT[e.event]}`;
  return mod.period === "day" ? what : `${cnDate(e.date)} · ${what}`;
}

/** One card on the Today screen: the question, the quick buttons, and time off behind a fold. */
function pledgeCard(mod, ctx) {
  const { overlay, mode, actions } = ctx;
  const local = pledgeLocal(mod, overlay);
  const now = NOW[mod.period];
  const act = (name) => `pledge-${mod.id}-${name}`;
  const log = (event, amount = "") => (ev) => {
    // Close the time-off fold before the screen is rebuilt, or it would be remembered as open.
    const fold = ev.currentTarget.closest("details.more");
    if (fold && fold.dataset.keep === `pledge-more-${mod.id}`) fold.open = false;
    actions.log("pledges", { module_id: mod.id, event, amount });
  };
  const entries = [...(mod.logged || []).map((e) => ({ ...e, status: "in" })), ...local.rows];
  const list = entries.length ? h("ul", { class: "entries" }, entries.map((e) => h("li", {},
    h("span", { class: "entry-t" }, pledgeEntryText(mod, e)), mark(e.status, mode),
    e.status === "pending" ? h("button", { type: "button", class: "btn small", on: { click: () => actions.undo(e.id) } }, "撤销") : null))) : null;
  // The line in the header comes from state.json. A pause or resume tapped here is newer than that file.
  const sub = local.paused === (mod.status === "paused") ? mod.sub : (local.paused ? "已暂停" : "已恢复");
  let body;
  if (local.paused) {
    body = [h("p", { class: "note" }, "已暂停。恢复之前的日子都不算没做。"),
      h("button", { type: "button", class: "btn wide", data: { act: act("resume") }, on: { click: log("resume") } }, "恢复")];
  } else {
    const quick = Array.isArray(mod.quick) && mod.quick.length ? mod.quick : [1];
    const plain = mod.unit === "次" && quick.length === 1 && quick[0] === 1;
    const buttons = plain
      ? h("button", { type: "button", class: "btn wide", data: { act: act("done-1") }, on: { click: log("done", 1) } }, "做了")
      : h("div", { class: "chips" }, quick.map((n) => h("button", { type: "button", class: "btn", data: { act: act(`done-${n}`) },
        on: { click: log("done", n) } }, h("b", { class: "num" }, String(n)), " ", h("small", {}, mod.unit))));
    body = [h("p", { class: "ask" }, mod.ask), buttons,
      local.skipped ? h("p", { class: "muted" }, `${now}已请假，想做仍然可以记。`) : null,
      h("details", { class: "more", data: { keep: `pledge-more-${mod.id}` } }, h("summary", {}, "请假或暂停", tpl("i-chev")),
        h("div", { class: "duo" },
          h("button", { type: "button", class: "btn", data: { act: act("skip") }, on: { click: log("skip") } }, `${now}请假`),
          h("button", { type: "button", class: "btn", data: { act: act("pause") }, on: { click: log("pause") } }, "暂停")),
        h("p", { class: "muted" }, "请假只管这一期；暂停会一直停到你点「恢复」。两种都不算没做，状态灯不变。"))];
  }
  return h("section", { class: "card pad pledge", data: { pledge: mod.id }, "aria-labelledby": `pl-${mod.id}` },
    h("h2", { id: `pl-${mod.id}`, class: "card-h" }, h("span", {}, mod.title), h("span", { class: "card-sub" }, sub)), body, list);
}

// ---------------------------------------------------------------- Today

export function renderToday(root, ctx) {
  const { state, overlay, mode, today, actions } = ctx;
  const f = state.floor;
  const kind = state.next.kind;
  const isFloor = kind.startsWith("floor");
  const moved = overlay.floor.filter((e) => e.kind === "move" || e.kind === "hard");

  const hero = h("section", { class: "hero solo", "aria-labelledby": "next-h" },
    h("div", { class: "hero-main" },
      h("p", { class: "eyebrow" }, h("span", {}, `今天 · ${cnDate(today)}`), lightChip(state)),
      h("h1", { id: "next-h" }, state.next.text),
      h("p", { class: "hero-say" }, state.next.say),
      isFloor && (f.link.mottos.length || f.link.reflection)
        ? h("p", { class: "hero-link" }, "今天可以看看：",
          [...f.link.mottos.map((n) => `提醒卡 ${n}`), f.link.reflection ? `回看 ${f.link.reflection}` : ""].filter(Boolean).join(" · "))
        : null,
      state.shield ? h("p", { class: "shield-note" }, tpl("i-shield"), h("span", {}, "减负模式：总览里的明细先收起来了，需要时再点开。")) : null));

  let primary = null;
  if (isFloor && !moved.length) {
    primary = h("button", { type: "button", class: "btn primary big", data: { act: "floor-primary" },
      on: { click: () => actions.log("floor", { kind: "move", minutes: f.need }) } }, `记 ${f.need} 分钟活动`);
  } else if (isFloor) {
    primary = h("p", { class: "note" }, `已记下：${moved.map(floorText).join("、")}。状态灯和日历等后台更新后会变。`);
  } else if (kind === "recall") {
    primary = h("button", { type: "button", class: "btn primary big", on: { click: () => actions.go("recall") } }, "复习今天的卡");
  } else if (kind === "rule_gate") {
    primary = h("button", { type: "button", class: "btn primary big", on: { click: () => actions.go("rules") } }, "看规则");
  }

  const minutes = [...new Set([f.need, 20, 30, 45, 60])].sort((a, b) => a - b);
  const chip = (k, m) => h("button", { type: "button", class: "btn", data: { act: `floor-${k}-${m}` },
    on: { click: () => actions.log("floor", { kind: k, minutes: m }) } }, h("b", { class: "num" }, String(m)), " ", h("small", {}, "分钟"));
  const custom = h("input", { type: "number", inputmode: "numeric", min: "1", max: "600", class: "field", placeholder: "自定义分钟数",
    "aria-label": "自定义分钟数", data: { draft: "minutes" } });
  const logCustom = () => {
    const n = Number.parseInt(custom.value, 10);
    if (!(n > 0 && n <= 600)) { custom.focus(); return; }
    actions.log("floor", { kind: "move", minutes: n }, "minutes");
  };

  const log = h("section", { class: "card pad", "aria-labelledby": "log-h" },
    h("h2", { id: "log-h", class: "card-h" }, "记录锻炼"),
    h("div", { class: "group" }, h("h3", {}, "日常活动"), h("div", { class: "chips" }, minutes.map((m) => chip("move", m))),
      h("div", { class: "row" }, custom, h("button", { type: "button", class: "btn soft", on: { click: logCustom } }, "记下"))),
    h("div", { class: "group" }, h("h3", {}, "中高强度"), h("div", { class: "chips" }, [30, 45, 60].map((m) => chip("hard", m)))),
    h("div", { class: "group" }, h("h3", {}, "睡眠"),
      h("button", { type: "button", class: "btn wide", data: { act: "floor-bed" }, on: { click: () => actions.log("floor", { kind: "bed", minutes: "" }) } }, "昨晚按时睡觉")),
    h("details", { class: "more", data: { keep: "away" } }, h("summary", {}, "今天请假：生病或出行", tpl("i-chev")),
      h("div", { class: "duo" },
        h("button", { type: "button", class: "btn", data: { act: "floor-sick" }, on: { click: () => actions.log("floor", { kind: "sick", minutes: "" }) } }, "生病"),
        h("button", { type: "button", class: "btn", data: { act: "floor-travel" }, on: { click: () => actions.log("floor", { kind: "travel", minutes: "" }) } }, "出行")),
      h("p", { class: "muted" }, "记上后，今天不算没做，也不算隔天接上，状态灯不变。")));

  const entries = [
    ...f.logged_today.map((e) => ({ ...e, minutes: e.minutes === null ? "" : e.minutes, status: "in" })),
    ...overlay.floor,
  ];
  const logged = entries.length ? h("section", { class: "card pad", "aria-labelledby": "done-h" },
    h("h2", { id: "done-h", class: "card-h" }, "今天已记"),
    h("ul", { class: "entries" }, entries.map((e) => h("li", {},
      h("span", { class: "entry-t" }, floorText(e)), mark(e.status, mode),
      e.status === "pending" ? h("button", { type: "button", class: "btn small", on: { click: () => actions.undo(e.id) } }, "撤销") : null)))) : null;

  const stale = ctx.stale ? h("p", { class: "notice" }, tpl("i-shield"),
    h("span", {}, `下面还是 ${state.today} 的状态，今天的数据等后台更新。照常记就行，不会丢。`)) : null;

  // Pledges that are running. Under the shield they wait behind one fold, like the board details.
  const cards = modulesOf(state).filter((m) => m.kind === "pledge" && m.open).map((m) => pledgeCard(m, ctx));
  const pledges = !cards.length ? null : state.shield
    ? h("details", { class: "more pledges-fold", data: { keep: "pledges-shield" } },
      h("summary", {}, `约定 ${cards.length} 个 · 想记再点开`, tpl("i-chev")), cards)
    : cards;

  fill(root, h("div", { class: "col" }, mottoBlock(ctx.mottos, today), stale, hero, primary, log, logged, pledges));
}

// ---------------------------------------------------------------- Recall

export function renderRecall(root, ctx) {
  const { state, overlay, mode, actions } = ctx;
  const r = state.recall;
  const left = r.ready.filter((c) => !overlay.recall[c.id]);
  const answered = r.ready.filter((c) => overlay.recall[c.id]);
  const kids = [h("header", { class: "screen-h" }, h("h1", {}, "卡片复习"),
    h("p", { class: "muted" }, state.shield ? `准备好再复习，每天最多 ${r.cap} 张。` : "先在心里想一遍，再点开看答案。")) ];

  if (!r.cards) {
    kids.push(h("p", { class: "empty" }, "还没有卡片。把想长期记住的内容写成自测问题，放进 learn/cards/。"));
  } else if (!left.length) {
    kids.push(h("p", { class: "empty" }, r.ready.length ? "今天的卡复习完了。" : "今天没有要复习的卡。"));
  } else {
    const c = left[0];
    const answer = h("details", { class: "reveal", data: { keep: `answer-${c.id}` } },
      h("summary", { class: "btn soft big" }, "看答案"),
      h("div", { class: "answer" }, c.answer || "这张卡没有写答案。"));
    const say = (result) => () => actions.log("recall", { card_id: c.id, result }, `answer-${c.id}`);
    kids.push(h("section", { class: "card pad quiz", "aria-labelledby": "q-h" },
      h("p", { class: "quiz-meta" }, h("span", { class: "badge num" }, `${c.interval_days} 天`), h("code", { class: "cid" }, c.id),
        h("span", { class: "muted" }, `今天还有 ${left.length} 张`)),
      h("h2", { id: "q-h", class: "question" }, c.question),
      answer,
      h("div", { class: "duo result" },
        h("button", { type: "button", class: "btn primary big", data: { act: "recall-y" }, on: { click: say("y") } }, "想起来了"),
        h("button", { type: "button", class: "btn big", data: { act: "recall-n" }, on: { click: say("n") } }, "没想起来")),
      h("p", { class: "muted" }, "只分这两种；只想起一部分也选「没想起来」。")));
  }
  if (answered.length) {
    kids.push(h("section", { class: "card pad" }, h("h2", { class: "card-h" }, "今天复习过的"),
      h("ul", { class: "entries" }, answered.map((c) => h("li", {},
        h("span", { class: "entry-t" }, h("code", {}, c.id), " ", overlay.recall[c.id].result === "y" ? "想起来了" : "没想起来"),
        mark(overlay.recall[c.id].status, mode))))));
  }
  fill(root, h("div", { class: "col" }, kids));
}

// ---------------------------------------------------------------- Rules

export function renderRules(root, ctx) {
  const { state, overlay, mode, actions } = ctx;
  const tags = Object.keys(state.rules.tags);
  const kids = [h("header", { class: "screen-h" }, h("h1", {}, "规则"),
    h("p", { class: "muted" }, "只记有没有按定好的规则做，不看结果。"))];
  if (!state.rules.due.length) {
    kids.push(h("p", { class: "empty" }, "还没有规则。可以在 config/rules.toml 里写下第一条规则。"));
  }
  for (const rule of state.rules.due) {
    const local = overlay.rules[rule.id];
    const kept = local ? local.kept : rule.answered;
    const status = local ? local.status : (rule.answered ? "in" : "");
    const key = `tag-${rule.id}`;
    const picked = () => {
      const on = root.querySelector(`input[name="${CSS.escape(key)}"]:checked`);
      return on ? on.value : "";
    };
    const write = (value, tag = "") => () => actions.log("checks", { rule_id: rule.id, kept: value, tag }, rule.id, [`tag-${rule.id}`, `broke-${rule.id}`, `redo-${rule.id}`]);
    const tagPicker = tags.length ? h("fieldset", { class: "tags" }, h("legend", {}, "选个原因（可不选）"),
      ["", ...tags].map((t) => h("label", { class: "tagopt" },
        h("input", { type: "radio", name: key, value: t, checked: t === "", data: { draft: `${key}-${t || "none"}` } }),
        h("span", {}, t || "不选")))) : null;
    const buttons = h("div", { class: "answers" },
      h("div", { class: rule.conditional ? "trio" : "duo" },
        h("button", { type: "button", class: "btn big", data: { act: `rule-${rule.id}-y` }, on: { click: write("y") } }, "做到了"),
        rule.conditional ? h("button", { type: "button", class: "btn big", data: { act: `rule-${rule.id}-na` }, on: { click: write("na") } }, "不适用") : null),
      h("details", { class: "more", data: { keep: `broke-${rule.id}` } }, h("summary", {}, "没做到", tpl("i-chev")),
        tagPicker,
        h("button", { type: "button", class: "btn wide", data: { act: `rule-${rule.id}-n` }, on: { click: () => write("n", picked())() } }, "记为没做到")));

    let body;
    if (kept) {
      const link = kept === "n" ? (state.rules.tags[(local && local.tag) || ""] || rule) : null;
      body = [
        h("p", { class: "answered" }, h("span", {}, `今天已记：${KEPT[kept]}`), mark(status, mode)),
        link && (link.action || link.reflection) ? h("p", { class: "note stack" },
          link.action ? h("span", {}, `提前定好的做法：${link.action}`) : null,
          link.reflection ? h("span", {}, `回看 ${link.reflection}`) : null) : null,
        h("details", { class: "more", data: { keep: `redo-${rule.id}` } }, h("summary", {}, "改一下", tpl("i-chev")), buttons),
      ];
    } else {
      body = [rule.conditional ? h("p", { class: "muted" }, "今天没遇到这种情况，就选「不适用」。") : null, buttons];
    }
    kids.push(h("section", { class: "card pad rule", data: { rule: rule.id } },
      h("h2", { class: "ask" }, rule.ask), h("code", { class: "cid" }, rule.id), body));
  }
  fill(root, h("div", { class: "col" }, kids));
}

// ---------------------------------------------------------------- Board (read-only)

function cell(kind, label, text) {
  const attrs = label ? { class: `cell ${kind}`, role: "img", "aria-label": label, title: label } : { class: `cell ${kind}`, "aria-hidden": "true" };
  return h("span", attrs, text ? h("b", { class: "num", "aria-hidden": "true" }, text) : null);
}

function floorBody(state, ctx) {
  const f = state.floor;
  const resolved = f.saves + f.breaches;
  let stat;
  if (resolved) {
    stat = h("p", { class: "stat" }, h("b", { class: "stat-n num" }, `${f.saves} / ${resolved}`),
      h("span", { class: "stat-l" }, "次隔天接上"), h("span", { class: "muted" }, "空了一天，第二天就接上的次数"));
  } else {
    stat = h("p", { class: "stat" }, h("span", { class: "stat-l" }, f.has_data ? "这段时间没有哪天没做" : "还没有记录"));
  }
  const cal = h("div", { class: "cal", role: "group", "aria-label": "最近 4 周，周一开始，最后一格是昨天" },
    h("p", { class: "cal-cap muted" }, `${cnDate(f.start)} 起的 4 周 · 最后一格是昨天`),
    h("div", { class: "cal-head", "aria-hidden": "true" }, WEEK.map((w) => h("span", {}, w))),
    h("div", { class: "cal-cells" }, f.cells.map((c) => (c.kind === "none" ? cell("none")
      : cell(c.kind, `${cnDate(c.date)}：${KIND[c.kind]}`, parseDay(c.date).d)))));
  const legend = h("ul", { class: "legend", "aria-label": "图例" }, ["done", "miss", "rest", "away"].map((k) => h("li", {}, cell(k), KIND[k])));
  const n = f.counts;
  const counts = f.has_data ? h("p", { class: "muted" }, `最近 4 周：达标 ${n.done} 天 · 休息 ${n.rest} 天 · 没做 ${n.miss} 天 · 请假 ${n.away} 天`) : null;
  const todayLine = ctx.stale ? "今天的数据等后台更新" : `今天 周${parseDay(state.today).wd} · ${f.today_done ? "已达标" : "还没记录"}`;
  const today = h("div", { class: "today-tile" }, cell("today", "", "今"),
    h("p", {}, h("b", {}, todayLine), h("span", { class: "muted" }, "上面的格子只算到昨天，今天过完再计入。")));
  return h("div", { class: "floor" }, stat, cal, legend, counts, today);
}

function recallBody(state) {
  const r = state.recall;
  if (!r.cards) return [h("p", { class: "empty" }, "还没有卡片。")];
  const out = [];
  if (r.ready.length) {
    out.push(h("ul", { class: "qlist", "aria-label": "今天待复习的卡" }, r.ready.map((c) => h("li", {},
      h("span", { class: "badge num" }, `${c.interval_days} 天`),
      h("span", { class: "q" }, c.question, h("code", { class: "cid" }, c.id))))));
    out.push(h("p", { class: "muted" }, `天数标签是距上次复习的间隔。每天最多 ${r.cap} 张，多出的自动顺延。`));
  } else {
    out.push(h("p", { class: "empty" }, "今天没有要复习的卡。"));
  }
  out.push(h("div", { class: "stats" },
    r.show_rate ? h("p", { class: "stat sm" }, h("b", { class: "stat-n num" }, `${r.passed} / ${r.total}`), h("span", { class: "stat-l" }, `近 ${r.last_days} 天复习想起`)) : null,
    h("p", { class: "stat sm" }, h("b", { class: "stat-n num" }, String(r.graduated)), h("span", { class: "stat-l" }, "张已掌握"))));
  if (!r.show_rate) out.push(h("p", { class: "muted" }, `近 ${r.last_days} 天复习满 5 次后，这里会显示想起来几次。`));
  return out;
}

function rulesBody(state) {
  const out = [];
  const b = state.rules.last_break;
  if (state.shield && b) {
    out.push(h("p", { class: "note stack" }, h("b", {}, `最近一次没做到：${b.rule}（${b.date}）`),
      b.reflection ? h("span", {}, `回看 ${b.reflection}`) : null,
      b.action ? h("span", {}, `提前定好的做法：${b.action}`) : null));
  }
  const rows = state.rules.board;
  if (!rows.length) return [...out, h("p", { class: "empty" }, "还没有规则。")];
  const answered = rows.filter((x) => x.kept + x.broke);
  const idle = rows.filter((x) => !(x.kept + x.broke));
  if (answered.length) {
    const td = (label, v) => h("td", { "data-label": label }, h("b", { class: "num" }, String(v)));
    out.push(h("div", { class: "tw" }, h("table", { class: "rules" },
      h("caption", { class: "muted" }, "过去 28 天（不含今天），按天统计"),
      h("thead", {}, h("tr", {}, ["规则", "做到了", "没做到", "不适用或未记"].map((t) => h("th", { scope: "col" }, t)))),
      h("tbody", {}, answered.map((x) => h("tr", {},
        h("th", { scope: "row" }, h("code", {}, x.rule), x.flag ? h("span", { class: "flag" }, "近 7 天有两次没做到 · 周复盘时换个预防办法") : null),
        td("做到了", x.kept), td("没做到", x.broke), td("不适用或未记", x.neutral)))))));
  }
  if (idle.length) out.push(h("p", { class: "idle" }, `过去 28 天还没记过：${idle.map((x) => x.rule).join("、")}`));
  out.push(h("p", { class: "muted" }, "只看有没有按规则做，不看结果。没记的日子不算没做到。"));
  return out;
}

function rangeBar(x, lo, hi) {
  const pos = (v) => 12 + ((v - lo) / (hi - lo)) * 296;
  const svg = tpl("t-range");
  const [one, seg, p80, p50] = ["path", ".rb-seg", ".rb-p80", ".rb-p50"].map((s) => svg.querySelector(s));
  if (lo <= 1 && hi >= 1) one.setAttribute("d", `M${pos(1).toFixed(1)} 7v18`); else one.remove();
  if (x.p50) {
    const a = pos(x.p50);
    const b = pos(x.p80);
    seg.setAttribute("x", a.toFixed(1));
    seg.setAttribute("width", Math.max(b - a, 0).toFixed(1));
    p80.setAttribute("cx", b.toFixed(1));
    p50.setAttribute("cx", a.toFixed(1));
    svg.setAttribute("aria-label", `${x.class}：通常 ${x.p50.toFixed(1)} 倍，留时间按 ${x.p80.toFixed(1)} 倍`);
  } else {
    seg.remove(); p80.remove(); p50.remove();
    svg.setAttribute("aria-label", `${x.class}：记录还不够`);
  }
  return h("div", { class: "range" }, svg);
}

function estBody(state) {
  const e = state.estimates;
  if (!e.classes.length) return [h("p", { class: "empty" }, "还没有时间预估记录。")];
  return [
    h("ul", { class: "ests" }, e.classes.map((x) => h("li", { class: "est" },
      h("p", { class: "est-h" }, h("code", {}, x.class), h("span", { class: "muted num" }, `${x.n} 组记录`)),
      rangeBar(x, e.lo, e.hi),
      h("p", { class: "est-l" }, x.p50
        ? [h("span", {}, h("i", { class: "k k50", "aria-hidden": "true" }), "通常 ", h("b", { class: "num" }, `${x.p50.toFixed(1)} 倍`)),
          h("span", {}, h("i", { class: "k k80", "aria-hidden": "true" }), "留时间按 ", h("b", { class: "num" }, `${x.p80.toFixed(1)} 倍`))]
        : h("span", {}, `记录还不够：已有 ${x.n} 组，满 5 组后显示。`))))),
    h("p", { class: "scale muted num" }, h("span", {}, `${e.lo} 倍${e.lo === 1 ? "（估得刚好）" : ""}`), h("span", {}, `${e.hi} 倍`)),
    h("p", { class: "muted" }, "倍数是实际耗时除以预估耗时。「通常」是一半情况的水平，「留时间按」够覆盖八成情况。"),
  ];
}

function pledgeBody(mod, ctx) {
  const now = NOW[mod.period];
  const cells = mod.cells || [];
  const n = mod.counts || { done: 0, miss: 0, off: 0 };
  const unit = PERIOD_UNIT[mod.period];
  let stat;
  if (!mod.open || mod.status === "paused") {
    stat = h("p", { class: "stat" }, h("span", { class: "stat-l" }, mod.sub));
  } else if (ctx.stale) {
    stat = h("p", { class: "stat" }, h("span", { class: "stat-l" }, "今天的数据等后台更新"));
  } else {
    stat = h("p", { class: "stat" }, h("b", { class: "stat-n num" }, `${mod.progress} / ${mod.target}`),
      h("span", { class: "stat-l" }, `${mod.unit} · ${now}`),
      h("span", { class: "muted" }, mod.excused ? `${now}已请假` : (mod.period === "day" ? "今天过完再计入下面的格子" : `这一期到 ${cnDate(mod.window.to)}`)));
  }
  const label = (c) => `${cnDate(c.from)}${mod.period === "week" ? " 起的一周" : ""}：${PLEDGE_KIND[c.kind]}`;
  let cal = null;
  if (mod.period === "day" && cells.length) {
    cal = h("div", { class: "cal", role: "group", "aria-label": "最近 4 周，周一开始，最后一格是昨天" },
      h("p", { class: "cal-cap muted" }, `${cnDate(cells[0].from)} 起的 4 周 · 最后一格是昨天`),
      h("div", { class: "cal-head", "aria-hidden": "true" }, WEEK.map((w) => h("span", {}, w))),
      h("div", { class: "cal-cells" }, cells.map((c) => (c.kind === "none" ? cell("none") : cell(PLEDGE_CELL[c.kind], label(c), parseDay(c.from).d)))));
  } else if (mod.period === "week" && cells.length) {
    cal = h("div", { class: "cal", role: "group", "aria-label": `最近 ${cells.length} 周，每格一周` },
      h("p", { class: "cal-cap muted" }, `最近 ${cells.length} 周 · 每格一周，数字是那周周一的日期`),
      h("div", { class: "cal-cells weeks" }, cells.map((c) => cell(PLEDGE_CELL[c.kind], label(c), parseDay(c.from).d))));
  }
  const legend = cal ? h("ul", { class: "legend", "aria-label": "图例" }, ["done", "miss", "off"].map((k) => h("li", {}, cell(PLEDGE_CELL[k]),
    k === "off" ? "不计（请假、暂停或不满一期）" : PLEDGE_KIND[k]))) : null;
  const counts = cal ? h("p", { class: "muted" }, `${mod.period === "day" ? "最近 4 周" : `最近 ${cells.length} 周`}：做到 ${n.done} ${unit} · 没做 ${n.miss} ${unit} · 不计 ${n.off} ${unit}`) : null;
  const link = mod.link && (mod.link.mottos.length || mod.link.reflection)
    ? [...mod.link.mottos.map((m) => `提醒卡 ${m}`), mod.link.reflection ? `回看 ${mod.link.reflection}` : ""].filter(Boolean).join(" · ") : "";
  const foot = h("p", { class: "muted pl-foot" }, `${cnDate(mod.start)} 开始${mod.until ? `，到 ${cnDate(mod.until)} 结束` : ""}。只算已经结束的${unit || "这一期"}；没做到只是空着，状态灯不变。`,
    link ? ` ${link}` : "");
  return h("div", { class: cal ? "floor" : "plain-b" }, stat, cal, legend, counts, foot);
}

// One view per kind. A kind this version does not know is left out, so a newer state file cannot break an older app.
const BODY = {
  floor: (mod, state, ctx) => floorBody(state, ctx),
  recall: (mod, state) => recallBody(state),
  rules: (mod, state) => rulesBody(state),
  est: (mod, state) => estBody(state),
  pledge: (mod, state, ctx) => pledgeBody(mod, ctx),
};

export function renderBoard(root, ctx) {
  const { state } = ctx;
  const s = state.shield;
  fill(root, h("div", { class: "col boardgrid" },
    h("header", { class: "screen-h wide" }, h("h1", {}, "总览"),
      h("p", { class: "muted" }, `数据截至 ${state.data_through}${s ? " · 减负模式，明细已收起" : ""}`)),
    state.sample ? h("p", { class: "sample wide" }, "SAMPLE DATA · 示例数据，不是真实记录") : null,
    state.scaffold.alert ? h("p", { class: "notice wide" }, tpl("i-shield"), h("span", {}, `后台状态提醒：${state.scaffold.alert}。`)) : null,
    modulesOf(state).filter((m) => BODY[m.kind]).map((m) =>
      fold(m.id, m.kind, m.title, m.sub, s, BODY[m.kind](m, state, ctx))),
    h("footer", { class: "foot wide" }, h("p", {}, `生成于 ${state.built_at.replace("T", " ").slice(0, 16)} · 数据截至 ${state.data_through}`),
      h("p", {}, `后台状态：${state.scaffold.text}`))));
}

// ---------------------------------------------------------------- Settings

export function renderSettings(root, ctx) {
  const { settings, mode, status, actions, version } = ctx;
  const field = (id, label, value, extra = {}) => h("label", { class: "form-row", for: id }, h("span", {}, label),
    h("input", { id, class: "field", value: value || "", autocomplete: "off", autocapitalize: "none", spellcheck: "false", ...extra }));
  const out = h("output", { class: "note", id: "set-msg", "aria-live": "polite", hidden: !status.message }, status.message || "");
  const read = () => ({
    owner: root.querySelector("#set-owner").value.trim(),
    repo: root.querySelector("#set-repo").value.trim(),
    branch: root.querySelector("#set-branch").value.trim() || "main",
    statePath: root.querySelector("#set-state").value.trim() || "out/state.json",
    token: root.querySelector("#set-token").value.trim(),
  });
  const box = h("textarea", { class: "field area", rows: "5", id: "queue-box", "aria-label": "待同步记录的导入与导出内容", data: { draft: "queue-box" }, placeholder: "点「导出」会显示在这里；粘贴备份内容后点「导入」即可恢复。" });

  fill(root, h("div", { class: "col" },
    h("header", { class: "screen-h" }, h("h1", {}, "设置"),
      h("p", { class: "muted" }, mode === "demo" ? "当前是演示模式：还没填 Token，记录不会上传。" : "已填好 Token：记录会同步到你的私有仓库。")),

    h("section", { class: "card pad", "aria-labelledby": "repo-h" }, h("h2", { id: "repo-h", class: "card-h" }, "私有仓库"),
      field("set-owner", "仓库所有者", settings.owner, { data: { draft: "set-owner" }, placeholder: "你的 GitHub 用户名" }),
      field("set-repo", "仓库名", settings.repo, { data: { draft: "set-repo" }, placeholder: "life-sci" }),
      field("set-branch", "分支", settings.branch, { data: { draft: "set-branch" }, placeholder: "main" }),
      field("set-state", "状态文件路径", settings.statePath, { data: { draft: "set-state" }, placeholder: "out/state.json" }),
      field("set-token", "Token（只保存在本机）", "", { type: "password", "data-secret": true, placeholder: settings.hasToken ? "已保存，留空表示不改" : "fine-grained token" }),
      h("div", { class: "duo" },
        h("button", { type: "button", class: "btn primary", data: { act: "save" }, on: { click: () => actions.saveSettings(read()) } }, "保存"),
        h("button", { type: "button", class: "btn", data: { act: "test" }, on: { click: () => actions.testConnection(read()) } }, "测试连接")),
      h("button", { type: "button", class: "btn wide", data: { act: "clear-token" }, on: { click: () => actions.clearToken() } }, "清除Token和缓存"),
      out),

    h("section", { class: "card pad", "aria-labelledby": "sync-h" }, h("h2", { id: "sync-h", class: "card-h" }, "同步"),
      h("dl", { class: "kv" },
        h("dt", {}, "模式"), h("dd", {}, mode === "demo" ? "演示（不上传）" : "已连接私有仓库"),
        h("dt", {}, "网络"), h("dd", {}, status.online ? "在线" : "离线"),
        h("dt", {}, "待同步"), h("dd", { class: "num" }, `${status.pending} 条`),
        h("dt", {}, "上次同步"), h("dd", {}, status.lastSync || "还没有"),
        h("dt", {}, "上次结果"), h("dd", {}, status.lastResult || "—")),
      h("div", { class: "duo" },
        h("button", { type: "button", class: "btn", data: { act: "sync-now" }, on: { click: () => actions.syncNow(true) } }, "立即同步"),
        h("button", { type: "button", class: "btn", data: { act: "clear-queue" }, on: { click: () => actions.clearQueue() } }, mode === "demo" ? "清空演示记录" : "清空待同步记录"))),

    h("section", { class: "card pad", "aria-labelledby": "queue-h" }, h("h2", { id: "queue-h", class: "card-h" }, "导出与导入"),
      h("p", { class: "muted" }, "这里只导出还没同步的记录，不含 Token 和设置。"),
      box,
      h("div", { class: "duo" },
        h("button", { type: "button", class: "btn", data: { act: "export" }, on: { click: () => actions.exportQueue(box) } }, "导出"),
        h("button", { type: "button", class: "btn", data: { act: "import" }, on: { click: () => actions.importQueue(box) } }, "导入"))),

    h("section", { class: "card pad", "aria-labelledby": "priv-h" }, h("h2", { id: "priv-h", class: "card-h" }, "数据和隐私"),
      h("ul", { class: "plain" },
        h("li", {}, "应用只连接 api.github.com，没有统计、广告或其他服务器。"),
        h("li", {}, "Token 只保存在本机浏览器里，仅通过请求头发送给 GitHub，不会出现在网址、提交记录或导出内容中。"),
        h("li", {}, "每次记录只是在私有仓库的记录文件末尾追加一行，不会改动旧记录。"),
        h("li", {}, "本机还会保存待同步记录、最近读取的状态和当前所在页面。清除 Token 时，缓存的状态也会一并清除。"),
        h("li", {}, "建议用 fine-grained token：只选这一个仓库，权限只开 Contents 读写。万一丢了手机，去 GitHub 的 Token 设置里撤销即可。"),
        h("li", {}, "状态灯、待办和减负模式都由仓库后台定时计算，所以记完后要等下次后台更新才会变。"))),

    h("p", { class: "muted ver" }, `life-sci 应用 ${version} · 界面缓存 ${ctx.cacheVersion || "未安装"}`),
    h("p", { class: "muted ver", id: "vp-note" }, "")));
}
