// @ts-check
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { shared } from "../config/state.js";
import { longList } from "./widgets.js";
import { button, empty, loading, section } from "../ui/controls.js";
import { HEIGHT, TEXT, tint } from "../ui/tokens.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof import("../ui/tokens.js").colors>} Theme
 * @typedef {import("./panel.js").GitPanel} GitPanel
 * @typedef {import("./panel.js").GitFile} GitFile
 * @typedef {import("../ui/highlight.js").Token} Token
 * @typedef {import("../clients/git.js").DiffLine} DiffLine
 * @typedef {import("../clients/git.js").Hunk} Hunk
 * @typedef {{ line: DiffLine, lines: Token[][] }} Cell a diff line and the screen lines it wraps to
 * @typedef {{ key: string, h: number, label?: string, hunk?: Hunk, pair?: [Cell | null, Cell | null], one?: Cell }} DiffRow
 *   a section heading, a hunk's header, a side-by-side pair or one line
 * @typedef {{ split: boolean, cols: number }} Shape
 */

const LINE = 20,
  GUTTER = 104,
  SIDE = 52,
  CHAR = 7.55,
  LONGEST = 6000;
const WIDE = /[\u1100-\ua4cf\uac00-\ud7a3\uff01-\uff60\u{1f300}-\u{1faff}]/u;

// How the open diff is laid out: in one column or two, with how many characters to a line.
/**
 * How the open diff is laid out: in one column or two, with how many characters to a line.
 * @param {GitPanel} p
 * @returns {Shape}
 */
export function diffShape(p) {
  const split = shared("git-panel.split") === true && p.width >= 700,
    room = p.diffWidth() - 34;
  return { split, cols: Math.max(20, Math.floor((split ? room / 2 - SIDE : room - GUTTER) / CHAR)) };
}

// A line's tokens as the lines it takes on screen, broken after a space where one is near.
/** @param {Token[]} tokens @param {number} cols @returns {Token[][]} */
function wrap(tokens, cols) {
  const text = tokens.map((k) => k.text).join("");
  if (text.length <= cols && !text.includes("\t") && !WIDE.test(text)) return [tokens];
  /** @type {[string, string | null, number][]} a character, its color, its width */
  const chars = [];
  for (const k of tokens)
    for (const c of k.text) if (chars.length < LONGEST) chars.push(...(c === "\t" ? Array(4).fill([" ", k.kind, 1]) : [[c, k.kind, WIDE.test(c) ? 2 : 1]]));
  /** @type {Token[][]} */
  const out = [];
  for (let at = 0; at < chars.length;) {
    let end = at,
      used = 0,
      space = 0;
    while (end < chars.length && used + chars[end][2] <= cols) {
      used += chars[end][2];
      if (chars[end++][0] === " ") space = end;
    }
    if (end < chars.length && space > at + cols * 0.6) end = space;
    /** @type {Token[]} */
    const line = [];
    for (const [c, kind] of chars.slice(at, end)) {
      if (line.at(-1)?.kind === kind) line.at(-1).text += c;
      else line.push({ text: c, kind });
    }
    out.push(line);
    at = end;
  }
  if (text.length > LONGEST) out.push([{ text: `… ${text.length - LONGEST} more characters`, kind: null }]);
  return out.length ? out : [tokens];
}

// Removed lines beside the added ones that replace them.
/** @typedef {{ line: DiffLine, tokens: Token[] }} TokenCell */

/** @param {Hunk} h @param {Token[][]} tokens @returns {[TokenCell | null, TokenCell | null][]} */
function pairs(h, tokens) {
  /** @type {[TokenCell | null, TokenCell | null][]} */
  const out = [];
  /** @type {TokenCell[]} */
  let left = [];
  /** @type {TokenCell[]} */
  let right = [];
  const flush = () => {
    for (let i = 0; i < Math.max(left.length, right.length); i++) out.push([left[i] ?? null, right[i] ?? null]);
    left = [];
    right = [];
  };
  h.lines.forEach((line, i) => {
    const cell = { line, tokens: tokens[i] };
    if (line.type === "REMOVED") left.push(cell);
    else if (line.type === "ADDED") right.push(cell);
    else {
      flush();
      out.push([cell, cell]);
    }
  });
  flush();
  return out;
}

// A loaded diff as rows of known height, laid out once rather than in render.
/**
 * A loaded diff as rows of known height, and the shape they were laid out for.
 * @param {GitPanel} p
 * @param {{ diff?: import("../clients/git.js").Diff, tokens?: Token[][][] }} entry
 * @returns {{ rows: DiffRow[], shape: string }}
 */
export function diffRows(p, { diff, tokens }) {
  /** @type {DiffRow[]} */
  const rows = [],
    shape = diffShape(p),
    both = new Set(diff.hunks.map((h) => h.section)).size > 1;
  /** @type {string | null} */
  let part = null;
  diff.hunks.forEach((h, i) => {
    if (both && h.section !== part) rows.push({ key: `s${i}`, h: HEIGHT.sm, label: h.section === "staged" ? "Staged" : "Not staged" });
    part = h.section;
    rows.push({ key: `h${i}`, h: h.section ? 30 : 24, hunk: h });
    /** @param {TokenCell | null} c @returns {Cell | null} */
    const cell = (c) => c && { line: c.line, lines: wrap(c.tokens, shape.cols) };
    if (shape.split)
      pairs(h, tokens[i]).forEach(([old, now], n) => {
        /** @type {[Cell | null, Cell | null]} */
        const pair = [cell(old), cell(now)];
        rows.push({ key: `h${i}p${n}`, h: LINE * Math.max(...pair.map((c) => c?.lines.length ?? 1)), pair });
      });
    else
      h.lines.forEach((line, n) => {
        const one = cell({ line, tokens: tokens[i][n] });
        rows.push({ key: `h${i}l${n}`, h: LINE * one.lines.length, one });
      });
  });
  return { rows, shape: JSON.stringify(shape) };
}

/** @param {Theme} t @param {DiffLine} l */
const toneOf = (t, l) => (l.type === "ADDED" ? t.ansi2 : l.type === "REMOVED" ? t.ansi1 : t.dim);
/** @param {GitPanel} p @param {Theme} t @param {Token[][]} lines @returns {El} */
const code = (p, t, lines) =>
  v_flex()
    .flex_1()
    .min_w(0)
    .overflow_hidden()
    .children(
      lines.map((line) =>
        h_flex()
          .h(LINE)
          .items_center()
          .children(p.runs(t, line).map(([text, c]) => div().flex_none().text_color(c).child(text))),
      ),
    );

// One line of a diff, or one half of a side-by-side one; the rest of a wrapped line has no number.
/** @param {GitPanel} p @param {Theme} t @param {Cell | null} cell @param {number} h @param {"old" | "now" | null} side @returns {El} */
function lineOf(p, t, cell, h, side) {
  const row = h_flex().flex_1().min_w(0).h(h).items_start().font_family(p.mono).text_size(TEXT.code);
  if (!cell) return row.bg(t.surface);
  const l = cell.line,
    tone = toneOf(t, l),
    num = (/** @type {number | null} */ n, /** @type {number} */ width) => String(n ?? "").padStart(width);
  const gutter = side
    ? num(l.type === "ADDED" ? l.destination : side === "now" ? (l.destination ?? l.source) : l.source, 5)
    : `${num(l.source, 5)}${num(l.destination, 6)}  ${l.type === "ADDED" ? "+" : l.type === "REMOVED" ? "−" : " "}`;
  return row
    .when(l.type !== "CONTEXT", (el) => el.bg(tint(tone, 0.1)))
    .child(
      div()
        .w(side ? SIDE : GUTTER)
        .h(LINE)
        .flex_none()
        .flex()
        .items_center()
        .text_size(TEXT.small)
        .text_color(tone)
        .child(gutter),
    )
    .child(code(p, t, cell.lines));
}

/**
 * The open file's diff with its header (stage, revert, side by side, open).
 * @param {GitPanel} p
 * @param {Theme} t
 * @returns {El}
 */
export function diffView(p, t) {
  const f = p.byPath?.get(p.selected),
    e = p.entry,
    d = e?.diff,
    narrow = p.width < 700,
    wip = p.sel.kind === "wip";
  if (!f)
    return div()
      .size_full()
      .child(p.files?.length ? empty({ icon: "file", title: "Pick a file" }) : "");
  const parts = f.path.split("/"),
    name = parts.pop(),
    split = shared("git-panel.split") === true;
  const header = h_flex()
    .h(HEIGHT.header)
    .flex_none()
    .px(10)
    .gap(6)
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .when(narrow, (el) =>
      el.child(
        button(
          "gd-back",
          "Files",
          (_e, cx) => {
            p.diffOpen = false;
            p.redraw(cx);
          },
          { kind: "ghost", size: "sm", icon: "chevron-left" },
        ),
      ),
    )
    .child(
      h_flex()
        .flex_1()
        .min_w(0)
        .gap(7)
        .child(div().flex_none().max_w(320).truncate().child(name))
        .child(div().min_w(0).truncate().text_color(t.dim).child(parts.join("/"))),
    )
    .when(wip && !p.conflictMode(), (el) => el.child(button("gd-revert", "Revert file…", (_e, cx) => p.askRevert([f], cx), { kind: "ghost", size: "sm" })))
    .when(!narrow, (el) =>
      el.child(
        button("gd-split", "Side by side", (_e, cx) => p.toggleSplit(cx), {
          kind: split ? "secondary" : "ghost",
          size: "sm",
          tip: split ? "Back to one column" : "Old and new in two columns",
        }),
      ),
    )
    .when(f.type !== "DELETE", (el) =>
      el.child(button("gd-open", "Open", () => p.openFile(f.path), { kind: "ghost", size: "sm", tip: "Open in git's editor" })),
    );
  /** @param {string} text */
  const note = (text) => v_flex().size_full().child(header).child(div().p(16).text_color(t.dim).whitespace_normal().child(text));
  if (!e) return v_flex().size_full().child(header).child(loading("Loading…"));
  if (e.error) return note(e.error);
  if (d.binary && !d.hunks.length) return note("Binary file: no text to compare");
  if (!d.hunks.length)
    return note(f.from ? `Moved from ${f.from}, same content` : f.type === "ADD" ? "Empty file" : "No text changes (its mode or line endings changed)");
  /** @param {DiffRow} r @returns {El} */
  const draw = (r) => {
    if (r.label) return section(`gd-s-${r.key}`, r.label).px(12);
    if (r.hunk) return hunkRow(p, t, r, f);
    if (r.pair)
      return h_flex()
        .w_full()
        .h(r.h)
        .gap(1)
        .child(lineOf(p, t, r.pair[0], r.h, "old"))
        .child(lineOf(p, t, r.pair[1], r.h, "now"));
    return h_flex()
      .w_full()
      .h(r.h)
      .child(lineOf(p, t, r.one, r.h, null));
  };
  return v_flex()
    .size_full()
    .min_h(0)
    .child(header)
    .when(d.truncated, (el) => el.child(div().px(12).py(5).text_size(TEXT.small).text_color(t.ansi3).child("Long diff: only its first 20,000 lines are shown")))
    .child(
      longList(
        p,
        "gd-list",
        p.scroll,
        "diff",
        e.rows.map((r) => ({ key: r.key, h: r.h, el: () => draw(r) })),
        { pad: 0 },
      ),
    );
}

/** @param {GitPanel} p @param {Theme} t @param {DiffRow} r @param {GitFile} f @returns {El} */
function hunkRow(p, t, r, f) {
  const h = r.hunk,
    staged = h.section === "staged";
  return h_flex()
    .id(`hk-${r.key}`)
    .w_full()
    .h(r.h)
    .px(12)
    .gap(4)
    .items_center()
    .bg(tint(t.accent, 0.06))
    .text_size(TEXT.small)
    .text_color(t.dim)
    .when(Boolean(h.section) && Boolean(h.patch) && !p.conflictMode(), (el) =>
      el
        .child(button(`hs-${r.key}`, staged ? "Unstage" : "Stage", (_e, cx) => p.hunk(h, staged ? "unstage" : "stage", cx), { size: "sm", disabled: p.busy }))
        .when(!staged, (x) => x.child(button(`hr-${r.key}`, "Revert", (_e, cx) => p.hunk(h, "revert", cx), { kind: "ghost", size: "sm", disabled: p.busy }))),
    )
    .child(div().font_family(p.mono).min_w(0).truncate().child(`@@ −${h.sourceLine},${h.sourceSpan} +${h.destinationLine},${h.destinationSpan} @@ ${h.at}`));
}
