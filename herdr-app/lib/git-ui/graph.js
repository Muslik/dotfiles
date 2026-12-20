// @ts-check
import { div, PathBuilder } from "gpui-kit";

// Commit graph lanes for history in topological order. Each row: { col, lines: [from, to, color][], count }:
// a line runs from lane `from` at the row's top to lane `to` at its bottom; the commit's own lines meet at its dot.
/**
 * @typedef {[number, number]} Line a lane and its color
 * @typedef {{ col: number, color: number, into: Line[], out: Line[], through: Line[], count: number }} LaneRow
 */

/** A lane's width, px. */
export const LANE = 12;
const MAX = 10;

/**
 * The graph's lanes, one row per commit (commits in topological order).
 * @param {{ sha: string, parents: string[] }[]} commits
 * @returns {LaneRow[]}
 */
export function layLanes(commits) {
  /** @type {({ sha: string, color: number } | null)[]} */
  let lanes = []; // what each lane waits for: { sha, color } or null
  let paint = 0;
  return commits.map((c) => {
    let col = lanes.findIndex((l) => l?.sha === c.sha);
    const isTip = col < 0;
    if (isTip) {
      col = lanes.indexOf(null);
      if (col < 0) col = lanes.length;
      lanes[col] = { sha: c.sha, color: paint++ };
    }
    const color = lanes[col].color,
      above = lanes.slice(),
      next = lanes.map((l) => (l?.sha === c.sha ? null : l));
    const into = above.flatMap((l, i) => (l?.sha === c.sha && !(isTip && i === col) ? [/** @type {Line} */ ([i, l.color])] : []));
    const out = c.parents.map((sha, n) => {
      let at = next.findIndex((l) => l?.sha === sha);
      if (at < 0) {
        at = n === 0 ? col : next.indexOf(null);
        if (at < 0 || (n === 0 && next[at])) at = next.length;
        next[at] = { sha, color: n === 0 ? color : paint++ };
      }
      return /** @type {Line} */ ([at, next[at].color]);
    });
    const through = above.flatMap((l, i) => (l && l.sha !== c.sha ? [/** @type {Line} */ ([i, l.color])] : []));
    while (next.length && !next.at(-1)) next.pop();
    lanes = next;
    return { col, color, into, out, through, count: Math.min(MAX, Math.max(above.length, next.length)) };
  });
}

/**
 * One row of the graph: its lines and the commit's dot.
 * @param {ReturnType<typeof import("../ui/tokens.js").colors>} t
 * @param {LaneRow} row
 * @param {number} height
 * @returns {any} the element
 */
export function graphCell(t, row, height) {
  const palette = [t.ansi5, t.ansi3, t.ansi6, t.ansi1, t.ansi4, t.ansi2],
    color = (/** @type {number} */ n) => palette[n % palette.length];
  const x = (/** @type {number} */ lane) => Math.min(lane, MAX - 1) * LANE + LANE / 2,
    mid = height / 2,
    width = row.count * LANE + 2;
  /** @param {number} x1 @param {number} y1 @param {number} x2 @param {number} y2 @param {number} c */
  const stroke = (x1, y1, x2, y2, c) => {
    const b = PathBuilder.stroke(1.5).move_to(x1, y1);
    const path = (x1 === x2 ? b.line_to(x2, y2) : b.cubic_bezier_to(x2, y2, x1, (y1 + y2) / 2, x2, (y1 + y2) / 2)).build();
    return window.paint_path(path, color(c)).absolute().inset_0();
  };
  return div()
    .relative()
    .w(width)
    .h(height)
    .flex_none()
    .children(row.through.map(([i, c]) => stroke(x(i), 0, x(i), height, c)))
    .children(row.into.map(([i, c]) => stroke(x(i), 0, x(row.col), mid, c)))
    .children(row.out.map(([i, c]) => stroke(x(row.col), mid, x(i), height, c)))
    .child(
      div()
        .absolute()
        .left(x(row.col) - 4)
        .top(mid - 4)
        .size(8)
        .rounded_full()
        .bg(color(row.color)),
    );
}
