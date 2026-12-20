// @ts-check
import { div } from "gpui-kit";
import { v_flex, Scrollbar } from "gpui-base";

/**
 * How long ago a time was: "now", "5m", "3d", "2y".
 * @param {number} at milliseconds
 * @returns {string}
 */
export function ago(at) {
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return "now";
  for (const [size, unit] of /** @type {[number, string][]} */ ([
    [31536000, "y"],
    [2592000, "mo"],
    [604800, "w"],
    [86400, "d"],
    [3600, "h"],
    [60, "m"],
  ]))
    if (s >= size) return `${Math.floor(s / size)}${unit}`;
}

/**
 * A count and a word, plural unless it is one.
 * @param {number} n
 * @param {string} word
 * @returns {string}
 */
export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// A long list that draws only the rows near its viewport. Rows: { key, h, el() }, heights known.
// panel.watchScroll() redraws the part once the list moved past what was drawn.
/**
 * A long list that draws only the rows near its viewport; the panel redraws `part` once it scrolled past.
 * @param {import("./panel.js").GitPanel} p
 * @param {string} id
 * @param {import("gpui-base").ScrollHandle} scroll
 * @param {string} part the panel's part that draws this list
 * @param {{ key: string, h: number, el: () => any }[]} rows
 * @param {{ pad?: number }} [options]
 * @returns {any} the element
 */
export function longList(p, id, scroll, part, rows, { pad = 6 } = {}) {
  const [from, to] = p.stretch(scroll);
  p.drawn.set(scroll, { was: `${from}|${to}`, part });
  /** @type {any[]} */
  const out = [];
  /** @type {Map<string, number>} */
  const at = new Map();
  let top = 0,
    gap = 0;
  const flush = () => {
    if (gap) out.push(div().h(gap).flex_shrink_0());
    gap = 0;
  };
  for (const r of rows) {
    if (top + r.h > from && top < to) {
      flush();
      at.set(r.key, out.length);
      out.push(r.el().flex_shrink_0());
    } else gap += r.h;
    top += r.h;
  }
  flush();
  p.placed.set(scroll, at);
  return div()
    .flex_1()
    .min_w(0)
    .min_h(0)
    .relative()
    .child(
      v_flex()
        .id(id)
        .absolute()
        .inset_0()
        .overflow_y_scroll()
        .track_scroll(scroll)
        .p(pad)
        .pb(pad ? 12 : 40)
        .children(out),
    )
    .child(Scrollbar.vertical(id).absolute().inset_0());
}
