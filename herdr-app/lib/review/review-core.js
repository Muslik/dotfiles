// @ts-check
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { settings } from "herdr";
import { highlightLines, tokenColor } from "../ui/highlight.js";
import { iconButton } from "../ui/controls.js";
import { icon as lucide } from "../ui/icons.js";
import { ICON, RADIUS, TEXT, mono, tint, colors } from "../ui/tokens.js";

// The review window without its data source: file tree, diff rows with bat highlighting, the "+" gutter,
// scroll areas and buttons. A source subclasses DiffReview and supplies:
//   this.files      [{ path, from?, type }]            the changed files (null while loading)
//   this.tree       fileTree(this.files)
//   fetchDiff(path) -> { hunks, threads, binary }       one file's diff (lines: ADDED | REMOVED | CONTEXT)
//   openComposer(key, line, cx)                         the "+" on a diff line
//   describe(e)                                         an error as text
//   onDiff(path, diff, cx)                              optional: after a diff arrives
// Bitbucket PRs (review.js) and local git worktrees (mods/wt-review) are the two sources.
// Copied into the mods that import it by tools/sync.py.

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {import("gpui-base").ScrollHandle} Scroll
 * @typedef {ReturnType<typeof colors>} Theme
 * @typedef {import("../ui/tokens.js").Color} Color
 * @typedef {import("../ui/highlight.js").Token} Token
 * @typedef {{ type: "ADDED" | "REMOVED" | "CONTEXT", source: number | null, destination: number | null, text: string }} DiffLine
 * @typedef {{ sourceLine: number, sourceSpan: number, destinationLine: number, destinationSpan: number, lines: DiffLine[],
 *   section?: string | null, patch?: string | null }} Hunk section and patch: a local diff's (staged or not, and its own patch)
 * @typedef {{ id: string | number, line?: number | null, fileType?: string, orphaned?: boolean }} Thread a comment thread on a file
 * @typedef {{ hunks: Hunk[], threads?: Thread[], binary?: boolean, [more: string]: any }} Diff a source adds its own facts (Bitbucket: fromHash, toHash)
 * @typedef {{ path: string, from?: string | null, type?: string }} ReviewFile
 * @typedef {{ kind: "dir", h: number, path: string, label: string, depth: number, i?: number }} DirRow
 */
/**
 * @template {{ path: string }} [F=ReviewFile]
 * @typedef {DirRow | { kind: "file", h: number, file: F, depth: number, i?: number }} TreeRow
 */
/**
 * @template {{ path: string }} [F=ReviewFile]
 * @typedef {(collapsed: Set<string>) => TreeRow<F>[]} FileTree the tree's rows with the folders in `collapsed` folded
 */
/**
 * @template {Thread} [T=Thread]
 * @typedef {{ kind: "hunk", h: number, key: string, text: string, line?: undefined }
 *   | { kind: "line", h: number, key: string, line: DiffLine, tokens: Token[] }
 *   | { kind: "thread", h?: undefined, key: string, thread: T, line?: undefined }} Row a row of a laid out diff
 */
/** @typedef {{ diff?: Diff, tokens?: Token[][][], rows?: { key: string, list: Row[] }, loading?: boolean, error?: string }} DiffEntry */
/** @typedef {{ h?: number, key?: string, line?: DiffLine, el?: () => El }} NearRow */

/** Image files, shown as pictures rather than diffed. */
export const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;
/**
 * Up to two initials of a name.
 * @param {string} name
 * @returns {string}
 */
export const initials = (name) =>
  name
    .split(/[\s.@_-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
/**
 * A small stable number for a text (to pick a color).
 * @param {string} text
 * @returns {number}
 */
export const hash = (text) => [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

// Runs async jobs with at most `limit` in flight.
/**
 * Runs async jobs with at most `limit` in flight; their results in order.
 * @template T
 * @param {(() => Promise<T>)[]} jobs
 * @param {number} limit
 * @returns {Promise<T[]>}
 */
export async function pool(jobs, limit) {
  const out = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        out[i] = await jobs[i]();
      }
    }),
  );
  return out;
}

/** @param {string} a @param {string} b */
const byName = (a, b) => {
  const x = a.toLowerCase(),
    y = b.toLowerCase();
  return x < y ? -1 : x > y ? 1 : 0;
};

// Folders as a tree; a chain of single-child folders collapses into one row ("src/components/pages").
/**
 * @template {{ path: string }} F
 * @typedef {{ dirs: Map<string, Node<F>>, files: F[] }} Node
 */
/**
 * @template {{ path: string }} F
 * @typedef {{ dirs: (Settled<F> & { path: string, label: string })[], files: F[] }} Settled
 */

/**
 * Files as a folder tree; chains of single-child folders collapse into one row.
 * @template {{ path: string }} F
 * @param {F[]} files
 * @returns {FileTree<F>}
 */
export function fileTree(files) {
  /** @type {Node<F>} */
  const root = { dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    parts.pop();
    let node = root;
    for (const part of parts) {
      if (!node.dirs.has(part)) node.dirs.set(part, { dirs: new Map(), files: [] });
      node = node.dirs.get(part);
    }
    node.files.push(f);
  }
  // Sorted and joined once: folding only walks the result.
  /** @type {(node: Node<F>, prefix: string) => Settled<F>} */
  const settle = (node, prefix) => ({
    dirs: [...node.dirs.entries()]
      .sort(([a], [b]) => byName(a, b))
      .map(([name, child]) => {
        let label = name,
          dir = child,
          path = prefix + name;
        while (!dir.files.length && dir.dirs.size === 1) {
          const [[n, c]] = dir.dirs.entries();
          label += `/${n}`;
          path += `/${n}`;
          dir = c;
        }
        return { path, label, ...settle(dir, `${path}/`) };
      }),
    files: node.files.sort((a, b) => byName(a.path, b.path)),
  });
  const tree = settle(root, "");
  return (collapsed) => {
    /** @type {TreeRow<F>[]} */
    const rows = [];
    /** @param {Settled<F>} node @param {number} depth */
    const walk = (node, depth) => {
      for (const d of node.dirs) {
        rows.push({ kind: "dir", h: 24, path: d.path, label: d.label, depth });
        if (!collapsed.has(d.path)) walk(d, depth + 1);
      }
      for (const file of node.files) rows.push({ kind: "file", h: 26, file, depth });
    };
    walk(tree, 0);
    return rows;
  };
}

/**
 * A diff's lines as uncolored tokens, one list per line per hunk.
 * @param {{ hunks: Hunk[] }} diff
 * @returns {Token[][][]}
 */
export const plain = (diff) => diff.hunks.map((h) => h.lines.map((l) => [{ text: l.text, kind: /** @type {string | null} */ (null) }]));

// Token lists for every hunk line, computed once per loaded diff; each side of a hunk is highlighted
// as one text. Null when highlighting is unavailable: the diff then stays plain.
/**
 * A diff's lines as colored tokens (bat), each hunk side highlighted as one text; null without bat.
 * @param {{ hunks: Hunk[] }} diff
 * @param {string} path
 * @returns {Promise<Token[][][] | null>}
 */
export async function highlightDiff(diff, path) {
  const jobs = diff.hunks.map(
    (h) => () =>
      Promise.all([
        highlightLines(
          path,
          h.lines.filter((l) => l.type !== "ADDED").map((l) => l.text),
        ),
        highlightLines(
          path,
          h.lines.filter((l) => l.type !== "REMOVED").map((l) => l.text),
        ),
      ]),
  );
  const sides = await pool(jobs, 4);
  if (sides.some(([o, n]) => !o || !n)) return null;
  return diff.hunks.map((h, hi) => {
    const [oldTokens, newTokens] = sides[hi];
    let oi = 0,
      ni = 0;
    return h.lines.map((l) => (l.type === "ADDED" ? newTokens[ni++] : l.type === "REMOVED" ? oldTokens[oi++] : (oi++, newTokens[ni++])));
  });
}

// Places each thread after the line it is anchored to; the rest (file comments, lines outside the
// hunks, orphaned anchors) goes above the diff.
/**
 * A diff's rows with each thread after the line it is on; the rest of the threads go first.
 * @template {Thread} T
 * @param {{ hunks: Hunk[], threads: T[] }} diff
 * @param {Token[][][]} tokens
 * @param {(thread: T) => boolean} showThread
 * @returns {Row<T>[]}
 */
export function layoutRows(diff, tokens, showThread) {
  /** @type {Row<T>[]} */
  const rows = [];
  const pending = diff.threads.filter(showThread);
  const placed = new Set();
  /** @type {Map<number, T[]>} */
  const old = new Map(),
    now = new Map(); // line number -> the threads on it, by side
  for (const th of pending) {
    if (th.line == null || th.orphaned) continue;
    const side = th.fileType === "FROM" ? old : now;
    side.set(th.line, [...(side.get(th.line) ?? []), th]);
  }
  /** @param {DiffLine} l @returns {T[]} */
  const anchoredHere = (l) =>
    !pending.length
      ? pending
      : [...((l.type !== "ADDED" && old.get(l.source)) || []), ...((l.type !== "REMOVED" && now.get(l.destination)) || [])].filter((th) => !placed.has(th.id));
  /** @type {Row<T>[]} */
  const body = [];
  for (const [hi, h] of diff.hunks.entries()) {
    body.push({ kind: "hunk", h: 24, key: `h${hi}`, text: `@@ −${h.sourceLine},${h.sourceSpan} +${h.destinationLine},${h.destinationSpan} @@` });
    for (const [li, l] of h.lines.entries()) {
      body.push({ kind: "line", h: 20, key: `h${hi}l${li}`, line: l, tokens: tokens[hi][li] });
      for (const th of anchoredHere(l)) {
        placed.add(th.id);
        body.push({ kind: "thread", key: `t${th.id}`, thread: th });
      }
    }
  }
  // Copies anchor threads to the source file's side; when no line matches exactly, fall back to the
  // first line that really has that number: an old-side number on a line that is not added, or a
  // new-side number on a line that is not removed.
  /** @param {DiffLine} l @param {number} n */
  const has = (l, n) => (l.type !== "ADDED" && l.source === n) || (l.type !== "REMOVED" && l.destination === n);
  for (const th of pending.filter((x) => !placed.has(x.id) && x.line != null && !x.orphaned)) {
    const at = body.findIndex((r) => r.kind === "line" && has(r.line, th.line));
    if (at < 0) continue;
    placed.add(th.id);
    body.splice(at + 1, 0, { kind: "thread", key: `t${th.id}`, thread: th });
  }
  for (const th of pending) if (!placed.has(th.id)) rows.push({ kind: "thread", key: `t${th.id}`, thread: th });
  return [...rows, ...body];
}

class Part extends View {
  /** @param {{ draw: (cx: Cx) => El }} props */
  init(props) {
    this.draw = props.draw;
  }
  /** @param {Cx} cx */
  render(cx) {
    return this.draw(cx);
  }
}

/**
 * The review window without its data source; a source subclasses it (see the top of this file).
 * @template {ReviewFile} [F=ReviewFile]
 */
export class DiffReview {
  constructor() {
    this.gen = 0;
    /** @type {Set<string>} */
    this.collapsed = new Set();
    /** @type {Map<string, DiffEntry>} */
    this.diffs = new Map();
    /** @type {string | null} */
    this.hoverLine = null; // key of the diff line under the pointer
    /** @type {Map<string, { top: number, line: DiffLine }>} */
    this.tops = new Map(); // drawn diff line -> { top, line }
    /** @type {Record<string, import("gpui-kit").Entity>} */
    this.parts = null;
    this.scroll = ScrollHandle.new();
    this.treeScroll = ScrollHandle.new();
    /** @type {Map<Scroll, any>} */
    this.drawn = new Map(); // scroll handle -> the stretch its rows were last drawn for
    /** @type {Map<string, { before?: string, after?: string, error?: string }>} */
    this.images = new Map(); // image path -> { before, after, error }: files under the app home
    /** @type {Map<string, number>} */
    this.heights = new Map(); // key of a row of unknown height (a card) -> its measured height
    /** @type {F[] | null} */
    this.files = null;
    /** @type {FileTree<F> | null} */
    this.tree = null;
    /** @type {string | null} */
    this.selected = null;
    /** @type {string | null} */
    this.error;
    /** @type {Theme} */
    this.t;
    /** @type {string} */
    this.mono;
    /** @type {string} */
    this.live;
    /** @type {{ key: string, tree: FileTree<F>, rows: TreeRow<F>[] }} */
    this.treeCache;
  }

  // What a source supplies (see the top of this file). The sources define each one they use.

  /** The whole window. @param {...any} _args @returns {El} */
  render(..._args) {
    throw new Error("render: the source draws it");
  }
  /** The file tree. @param {Theme} _t @returns {El} */
  fileList(_t) {
    throw new Error("fileList: the source draws it");
  }
  /** The open file's diff. @param {Theme} _t @param {Cx} [_cx] @returns {El} */
  diffView(_t, _cx) {
    throw new Error("diffView: the source draws it");
  }
  /** One file's diff. @param {string} _path @returns {Promise<Diff>} */
  fetchDiff(_path) {
    throw new Error("fetchDiff: the source loads it");
  }
  /** An error as text. @param {unknown} e @returns {string} */
  describe(e) {
    return String(e);
  }
  /** After a diff arrived. @param {string} _path @param {Diff} _diff @param {Cx} _cx */
  onDiff(_path, _diff, _cx) {}
  /** The "+" on a diff line was clicked. @param {string} _key @param {DiffLine} _line @param {Cx} _cx */
  openComposer(_key, _line, _cx) {}
  /** What else, when it changes, redraws the window. @returns {unknown} */
  liveKey() {
    return null;
  }

  // The window in parts that redraw on their own (each has 50 ms, then Herdr interrupts it): the shell (bar and
  // comments), the file tree, the diff and the "+". Every state change goes through redraw().
  /**
   * Makes the parts (shell, tree, diff, "+") and returns the shell to render.
   * @param {any} cx a Context; gpui-kit.d.ts declares its `new` as a construct signature, so cx.new can't be typed
   * @returns {import("gpui-kit").Entity}
   */
  mount(cx) {
    /** @param {(t: Theme, cx: Cx) => El} draw */
    const part = (draw) =>
      cx.new(Part, {
        draw: (/** @type {Cx} */ cx) => {
          this.t = colors();
          this.mono = mono();
          return draw(this.t, cx);
        },
      });
    this.parts = {
      shell: part((_t, cx) => this.render(cx)),
      tree: part((t) => h_flex().size_full().child(this.fileList(t))),
      diff: part((t, cx) =>
        h_flex()
          .id("diff-part")
          .size_full()
          .on_hover((h, cx) => {
            if (!h) this.hoverAt(null, cx);
          })
          .child(this.diffView(t, cx)),
      ),
      plus: part((t) => this.plus(t)),
    };
    return this.parts.shell;
  }

  /** Redraws every part. @param {Cx} cx @returns {void} */
  redraw(cx) {
    if (!this.parts) return cx.notify();
    for (const part of Object.values(this.parts)) cx.notify(part);
  }

  /** The diff line under the pointer (null: none). @param {string | null} key @param {Cx} cx */
  hoverAt(key, cx) {
    if (this.hoverLine === key) return;
    this.hoverLine = key;
    if (this.parts) cx.notify(this.parts.plus);
  }

  // The diff and the "+" placed by it.
  /** @param {Cx} cx @returns {void} */
  redrawDiff(cx) {
    if (!this.parts) return cx.notify();
    cx.notify(this.parts.diff);
    cx.notify(this.parts.plus);
  }

  /** The file tree, as its own part when mounted. @param {Theme} t @param {number} width @returns {El} */
  treePart(t, width) {
    return this.parts ? div().w(width).h_full().flex_none().child(this.parts.tree) : this.fileList(t);
  }

  /** The diff, as its own part when mounted. @param {Theme} t @param {Cx} cx @returns {El} */
  diffPart(t, cx) {
    return this.parts ? div().flex_1().min_w(0).h_full().child(this.parts.diff) : this.diffView(t, cx);
  }

  // Goes last among the diff's rows, so it scrolls with them.
  /** @param {Theme} t @returns {El} */
  plusPart(t) {
    return div()
      .absolute()
      .left(0)
      .top(0)
      .w(110)
      .h(0)
      .child(this.parts ? this.parts.plus : this.plus(t));
  }

  // Long lists draw only the rows near the viewport; a spacer of the same height stands for each
  // skipped run. Rows are { h, el } or, when the height isn't known beforehand, { key, el }: those are
  // always drawn (and measured), so a comment being typed never goes away.
  /**
   * The vertical range of a scroll area worth drawing: the viewport and some margin.
   * @param {import("gpui-base").ScrollPosition} scroll
   * @returns {[number, number]}
   */
  stretch(scroll) {
    const y = scroll.offset().y,
      seen = scroll.viewport_size().height || 1000;
    return [Math.floor((y - 500) / 250) * 250, Math.ceil((y + seen + 500) / 250) * 250];
  }

  /**
   * The rows near the viewport, spacers for the rest; rows without a height are always drawn and measured.
   * @template {NearRow} R
   * @param {Scroll} scroll
   * @param {R[]} rows
   * @param {(r: R) => El} [draw]
   * @returns {El[]}
   */
  near(scroll, rows, draw = (r) => r.el()) {
    const [from, to] = this.stretch(scroll);
    this.drawn.set(scroll, `${from}|${to}`);
    /** @type {El[]} */
    const out = [];
    /** @type {Map<string, number>} */
    this.children = new Map(); // a measured row's key -> its place among the drawn children
    /** @type {Map<string, { top: number, line: DiffLine }>} */
    const tops = new Map();
    let top = 0,
      gap = 0;
    const flush = () => {
      if (gap) out.push(div().h(gap));
      gap = 0;
    };
    for (const r of rows) {
      const h = r.h ?? this.heights.get(r.key) ?? 100;
      if (r.h == null) {
        flush();
        this.children.set(r.key, out.length);
        out.push(
          v_flex()
            .id(`m-${r.key}`)
            .on_hover((over, cx) => {
              if (over) this.hoverAt(null, cx);
            })
            .on_size_change((size, cx) => {
              const height = size.height / /** @type {number} */ (settings().zoom ?? 1);
              if (Math.abs(height - (this.heights.get(r.key) ?? 100)) < 0.5) return;
              this.heights.set(r.key, height);
              this.redrawDiff(cx);
            })
            .child(draw(r)),
        );
      } else if (top + h > from && top < to) {
        flush();
        if (r.line) tops.set(r.key, { top, line: r.line });
        out.push(draw(r));
      } else gap += h;
      top += h;
    }
    flush();
    if (scroll === this.scroll) this.tops = tops;
    return out;
  }

  // layoutRows, kept with the loaded diff until its set of cards changes: a lock file has thousands
  // of rows, and a render has 50 ms. Thread rows may hold an older copy of the thread: draw them by id.
  /**
   * The entry's rows with these threads (Row), laid out again only when the threads moved. Typed loosely: the
   * sources mix their own rows (a header, the composer) into the list.
   * @template {Thread} T
   * @param {DiffEntry} entry
   * @param {T[]} threads
   * @returns {any[]}
   */
  rowsOf(entry, threads) {
    const key = threads.map((th) => `${th.id}:${th.line}:${th.fileType}:${th.orphaned}`).join("|");
    if (entry.rows?.key !== key) entry.rows = { key, list: layoutRows({ ...entry.diff, threads }, entry.tokens, () => true) };
    return entry.rows.list;
  }

  // A loaded diff, laid out here rather than in the first render.
  /** @param {string} path @param {Diff} diff @param {Token[][][]} tokens */
  setDiff(path, diff, tokens) {
    const entry = { diff, tokens };
    this.rowsOf(entry, []);
    this.diffs.set(path, entry);
  }

  // Scrolling doesn't redraw a mod: ask for it when a list has moved past what's drawn.
  // The same timer picks up what changes without redraw(): live data (it redraws only the mod's root),
  // a failed save, the ages of comments.
  /** Starts the timer that redraws scrolled lists and live data. @param {Cx} cx */
  watchScroll(cx) {
    let beat = 0;
    this.drawClock = cx.timer.every(80, (cx) => {
      for (const [scroll, was] of this.drawn) {
        if (this.stretch(scroll).join("|") === was) continue;
        if (scroll === this.scroll) this.redrawDiff(cx);
        else cx.notify(this.parts?.tree);
      }
      if (beat++ % 5 || !this.parts) return;
      const s = settings();
      const live = JSON.stringify([colors(), s.font, s.ui_font, s.zoom, this.error, Math.floor(Date.now() / 60000), this.liveKey()]);
      if (live !== this.live) {
        this.live = live;
        this.redraw(cx);
      }
    });
  }

  /** Loads a file's diff unless it is loaded or loading. @param {string | null} path @param {Cx} cx */
  ensureDiff(path, cx) {
    if (!path || this.diffs.has(path) || !(this.files ?? []).some((f) => f.path === path)) return;
    this.diffs.set(path, { loading: true });
    const gen = this.gen;
    cx.spawn(async (cx) => {
      try {
        const diff = await this.fetchDiff(path);
        if (gen !== this.gen) return;
        this.setDiff(path, diff, plain(diff));
        this.onDiff?.(path, diff, cx);
        this.redraw(cx);
        const tokens = await highlightDiff(diff, path);
        if (tokens && this.diffs.get(path)?.diff === diff) this.setDiff(path, diff, tokens);
      } catch (e) {
        if (gen !== this.gen) return;
        this.diffs.set(path, { error: this.describe(e) });
      }
      this.redraw(cx);
    });
  }

  /** A round badge with a person's initials. @param {Theme} t @param {string} name @returns {El} */
  avatar(t, name) {
    const palette = [t.ansi6, t.ansi3, t.ansi5, t.ansi4, t.ansi2];
    return div()
      .size(20)
      .flex_none()
      .rounded_full()
      .flex()
      .items_center()
      .justify_center()
      .bg(palette[hash(name) % palette.length])
      .text_color(t.background)
      .text_size(9)
      .font_semibold()
      .child(initials(name));
  }

  /** The error under the bar, with a close button. @param {Theme} t @returns {El} */
  errorBar(t) {
    return h_flex()
      .px(12)
      .py(6)
      .gap(8)
      .items_center()
      .bg(tint(t.ansi1, 0.09))
      .border_b(1)
      .border_color(t.border)
      .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.ansi1).child(this.error))
      .child(
        iconButton(
          "rv-error-close",
          "x",
          "Dismiss",
          (_e, cx) => {
            this.error = null;
            this.redraw(cx);
          },
          { size: "sm" },
        ),
      );
  }

  // A scrolling column; its children keep their height (flex_shrink_0).
  /**
   * @param {string} id
   * @param {El[]} children
   * @param {{ scroll?: Scroll | null, pb?: number, p?: number }} [options]
   * @returns {El}
   */
  scrollArea(id, children, { scroll = null, pb = 0, p = 0 } = {}) {
    return v_flex()
      .id(id)
      .absolute()
      .inset_0()
      .overflow_y_scroll()
      .when(Boolean(scroll), (el) => el.track_scroll(scroll))
      .p(p)
      .pb(pb || p)
      .children(children.map((c) => c.flex_shrink_0()));
  }

  /**
   * A scrolling column with its scrollbar.
   * @param {string} id
   * @param {El[]} children
   * @param {{ scroll?: Scroll | null, pb?: number, p?: number }} [opts]
   * @returns {El}
   */
  scrollBox(id, children, opts) {
    return div()
      .flex_1()
      .min_w(0)
      .h_full()
      .relative()
      .child(this.scrollArea(id, children, opts))
      .child(Scrollbar.vertical(id).absolute().inset_0());
  }

  // The file tree's rows: folders and the visible files, kept until the tree, the folds or the filter change.
  /**
   * The tree's rows (TreeRow) for the visible paths, folds applied. Typed loosely: the sources mix their own rows
   * (headings, general comments) into the list.
   * @param {Set<string>} visible
   * @returns {any[]}
   */
  treeRows(visible) {
    const all = visible.size === (this.files ?? []).length;
    const key = [...this.collapsed, all ? "all" : "some:", ...(all ? [] : visible)].join("|"),
      c = this.treeCache;
    if (c?.tree === this.tree && c.key === key) return c.rows;
    let rows = this.tree ? this.tree(this.collapsed) : [];
    if (!all) {
      /** @type {Set<string>} */
      const dirs = new Set();
      for (const path of visible) for (let at = path.indexOf("/"); at > 0; at = path.indexOf("/", at + 1)) dirs.add(path.slice(0, at));
      rows = rows.filter((r) => (r.kind === "dir" ? dirs.has(r.path) : visible.has(r.file.path)));
    }
    rows.forEach((r, i) => {
      r.i = i;
    });
    this.treeCache = { key, tree: this.tree, rows };
    return rows;
  }

  // A folder row, with a badge while folded.
  /** @param {Theme} t @param {DirRow} r @param {El} [b] a badge shown while folded @returns {El} */
  dirRow(t, r, b) {
    const open = !this.collapsed.has(r.path);
    return h_flex()
      .id(`rv-dir-${r.i}`)
      .h(24)
      .pl(4 + r.depth * 12)
      .pr(8)
      .gap(4)
      .items_center()
      .rounded(RADIUS.control)
      .cursor_pointer()
      .text_size(TEXT.body)
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        open ? this.collapsed.add(r.path) : this.collapsed.delete(r.path);
        this.redraw(cx);
      })
      .child(lucide(open ? "chevron-down" : "chevron-right", { size: ICON.sm, color: t.dim }))
      .child(div().flex_1().min_w(0).truncate().child(r.label))
      .when(Boolean(b) && !open, (el) => el.child(b));
  }

  // Before and after of an image, from this.images.
  /** @param {Theme} t @param {string} path @returns {El} */
  imagePreview(t, path) {
    /** @type {{ before?: string, after?: string, error?: string }} */
    const entry = this.images.get(path) ?? {};
    const type = (this.files ?? []).find((f) => f.path === path)?.type;
    /** @param {string} label @param {string | undefined} rel @param {boolean} expected */
    const side = (label, rel, expected) =>
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(6)
        .child(div().text_size(TEXT.meta).text_color(t.dim).child(label.toUpperCase()))
        .child(
          div()
            .h(560)
            .w_full()
            .rounded(RADIUS.menu)
            .border_1()
            .border_color(t.border)
            .bg(t.surface)
            .flex()
            .items_center()
            .justify_center()
            .overflow_hidden()
            .child(
              rel
                ? image(rel).size_full()
                : div()
                    .text_color(t.dim)
                    .child(expected ? (entry.error ? "Unavailable" : "Loading…") : label === "Before" ? "Added here" : "Deleted here"),
            ),
        );
    return v_flex()
      .p(12)
      .gap(8)
      .child(
        h_flex()
          .gap(12)
          .child(side("Before", entry.before, type !== "ADD"))
          .child(side("After", entry.after, type !== "DELETE")),
      )
      .when(Boolean(entry.error), (el) => el.child(div().text_color(t.ansi1).child(entry.error)));
  }

  /** @param {Theme} t @param {{ key: string, text: string }} r @returns {El} */
  hunkRow(t, r) {
    return h_flex()
      .id(`hk-${r.key}`)
      .on_hover((h, cx) => {
        if (h) this.hoverAt(null, cx);
      })
      .h(24)
      .items_center()
      .px(12)
      .bg(tint(t.accent, 0.06))
      .font_family(this.mono)
      .text_size(TEXT.meta)
      .text_color(t.dim)
      .child(r.text);
  }

  /** @param {Theme} t @param {{ key: string, line: DiffLine, tokens: Token[] }} r @returns {El} */
  lineRow(t, r) {
    const l = r.line,
      added = l.type === "ADDED",
      removed = l.type === "REMOVED";
    const tone = added ? t.ansi2 : removed ? t.ansi1 : t.dim;
    /** @param {number | null} n @param {number} width */
    const num = (n, width) => (n == null ? "" : String(n)).padStart(width);
    const row = h_flex()
      .id(`ln-${r.key}`)
      .h(20)
      .items_center()
      .font_family(this.mono)
      .overflow_hidden()
      .on_hover((h, cx) => {
        if (h) this.hoverAt(r.key, cx);
      })
      .child(
        div()
          .w(104)
          .flex_none()
          .text_size(11.5)
          .text_color(tone)
          .child(`${num(added ? null : l.source, 5)}${num(removed ? null : l.destination, 6)}  ${added ? "+" : removed ? "−" : " "}`),
      )
      .children(this.runs(t, r.tokens).map(([text, c]) => div().flex_none().text_size(12.5).text_color(c).child(text)));
    return added || removed ? row.bg(tint(tone, 0.1)) : row.hover((s) => s.bg(tint(t.accent, 0.07)));
  }

  // A line's text in as few pieces as its colors allow; very long lines are cut.
  /**
   * A line's tokens merged into runs of one color: [text, color].
   * @param {Theme} t
   * @param {Token[]} tokens
   * @returns {[string, Color][]}
   */
  runs(t, tokens) {
    /** @type {[string, Color][]} */
    const out = [];
    let room = 1000;
    for (const tok of tokens) {
      if (room <= 0) break;
      const text = tok.text.slice(0, room).replace(/\t/g, "    "),
        c = /** @type {Color} */ (tokenColor(t, tok.kind) ?? t.foreground),
        last = out.at(-1);
      room -= text.length;
      if (last && (last[1] === c || !text.trim())) last[0] += text;
      else out.push([text, c]);
    }
    return out;
  }

  // The "+" of the line under the pointer, over its sign. A part of its own: moving the pointer
  // redraws only this.
  /** @param {Theme} t @returns {El} */
  plus(t) {
    const key = this.hoverLine,
      at = key && this.tops.get(key);
    if (!at) return div();
    return div()
      .absolute()
      .left(84)
      .top(at.top + 1)
      .id("ln-add")
      .size(18)
      .rounded(RADIUS.control)
      .bg(t.accent)
      .text_color(t.accent_foreground ?? t.background)
      .flex()
      .items_center()
      .justify_center()
      .cursor_pointer()
      .font_semibold()
      .tooltip("Comment on this line")
      .on_click((_e, cx) => {
        const now = this.tops.get(key);
        if (now) this.openComposer(key, now.line, cx);
      })
      .child(lucide("plus", { size: ICON.sm }));
  }
}
