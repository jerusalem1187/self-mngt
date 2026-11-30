import { h } from "./dom.js";

// 将公历年月日转换为纯整数累计天数，避免 Date 与时区误差。
function toDayNumber(year, month, day) {
  const y = month <= 2 ? year - 1 : year;
  const era = Math.floor(y / 400);
  const yoe = y - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe;
}

const EPOCH_2026_01_01 = toDayNumber(2026, 1, 1);

// 从 YYYY-MM-DD 字符串纯算术计算距离 2026-01-01 的天数。
function daysSince2026(isoDate) {
  if (typeof isoDate !== "string") return 0;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!match) return 0;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return 0;
  return toDayNumber(year, month, day) - EPOCH_2026_01_01;
}

// 判断字段是否为非空字符串，不改动原文内容。
function hasText(value) {
  return typeof value === "string" && value.length > 0;
}

// 按日期稳定选出当天对应的一条格言，无可用数据时返回 null。
export function pickMotto(mottos, isoDate) {
  if (!mottos || !Array.isArray(mottos.items) || mottos.items.length === 0) {
    return null;
  }
  const len = mottos.items.length;
  const days = daysSince2026(isoDate);
  const index = ((days % len) + len) % len;
  return mottos.items[index] ?? null;
}

// 生成每日格言卡片节点，未连接或无数据时返回单行静默提示节点。
export function mottoBlock(mottos, isoDate) {
  const item = pickMotto(mottos, isoDate);
  if (!item || (!hasText(item.title) && !hasText(item.quote))) {
    return h("p", { class: "motto-empty" }, "连接后，这里每天显示一条格言。");
  }

  const children = [h("div", { class: "motto-label" }, "今日格言")];

  if (hasText(item.title)) {
    children.push(h("h2", { class: "motto-title" }, item.title));
  }
  if (hasText(item.quote)) {
    children.push(h("blockquote", { class: "motto-quote" }, item.quote));
  }
  if (hasText(item.source)) {
    children.push(h("p", { class: "motto-source" }, item.source));
  }

  const detailBlocks = [];
  if (hasText(item.note)) {
    detailBlocks.push(
      h(
        "div",
        { class: "motto-section" },
        h("div", { class: "motto-sublabel" }, "解读"),
        h("p", { class: "motto-note" }, item.note)
      )
    );
  }
  if (hasText(item.ask)) {
    detailBlocks.push(
      h(
        "div",
        { class: "motto-section motto-section-ask" },
        h("div", { class: "motto-sublabel" }, "今日一问"),
        h("p", { class: "motto-ask" }, item.ask)
      )
    );
  }

  if (detailBlocks.length > 0) {
    children.push(
      h(
        "details",
        { class: "motto-details" },
        h("summary", { class: "motto-summary" }, "看看解读和今日一问"),
        h("div", { class: "motto-more" }, ...detailBlocks)
      )
    );
  }

  return h("section", { class: "motto-card", "aria-label": "今日格言" }, ...children);
}
