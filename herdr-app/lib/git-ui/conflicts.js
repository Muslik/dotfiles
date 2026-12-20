// @ts-check
import { div } from "gpui-kit";
import { v_flex, h_flex, EditorState, Editor, ScrollHandle, Scrollbar } from "gpui-base";
import { theme } from "herdr";
import * as git from "../clients/git.js";
import { plural } from "./widgets.js";
import { button, loading } from "../ui/controls.js";
import { HEIGHT, RADIUS, TEXT, mono, tint, colors } from "../ui/tokens.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof import("../ui/tokens.js").colors>} Theme
 * @typedef {import("./panel.js").GitPanel} GitPanel
 * @typedef {import("./panel.js").GitFile} GitFile
 * @typedef {import("../clients/git.js").Side} Side
 * @typedef {import("../clients/git.js").ConflictBlock & { line: number, before: string[], after: string[] }} Card
 *   one conflict block, where it starts, and the lines around it
 */

/** @type {Record<string, string>} */
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const CONTEXT = 2;

// One conflicted file. The editor's text is the only truth: the cards above it are read from its markers,
// and accepting a side replaces that block of text, so it can be undone in the editor.
/** One conflicted file being resolved: its editor, its cards, saving it. */
export class Conflict {
  /** @param {GitPanel} panel @param {GitFile} f */
  constructor(panel, f) {
    this.p = panel;
    this.path = f.path;
    this.file = f;
    this.scroll = ScrollHandle.new();
    // Set as it loads and parses, declared here.
    /** @type {import("gpui-base").EditorState | null} the result being edited; null while it has no text to merge */
    this.state;
    /** @type {Card[]} */
    this.cards;
    /** @type {import("../clients/git.js").ConflictPart[]} the conflicts redone with their base */
    this.bases;
    /** @type {string | null} the file's id as read, to write it back only if nobody changed it */
    this.id;
    /** @type {boolean} no text to merge: one side's version is kept whole */
    this.whole;
    /** @type {string} the text on disk as read, with \n line ends */
    this.base;
    /** @type {string} */
    this.disk;
    /** @type {number} the conflict markers' length */
    this.size;
    /** @type {boolean} */
    this.crlf;
    /** @type {boolean} conflict markers left in the text */
    this.marked;
    /** @type {boolean} changed on disk while edited here */
    this.stale;
    /** @type {boolean} */
    this.loading;
    /** @type {boolean} */
    this.saving;
  }

  /** Reads the file (again), unless it is being read or saved. @param {Cx} cx */
  load(cx) {
    if (this.loading || this.saving) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const read = await git.readConflict(this.p.repo, this.path);
        if (this.p.conflicts.get(this.path) !== this) return; // resolved, or another checkout meanwhile
        if (read?.id === this.id && (this.state || this.whole)) return;
        // Edited here and changed on disk (an agent, an editor): the person chooses, nothing is overwritten.
        if (this.state && this.touched()) {
          this.stale = true;
          return;
        }
        this.open(read);
        if (this.state)
          this.bases = await git.conflictBases(this.p.repo, this.path).catch(/** @returns {import("../clients/git.js").ConflictPart[]} */ () => []);
      } catch (e) {
        this.p.error = this.p.describe(e);
      } finally {
        this.loading = false;
        this.p.redraw(cx);
      }
    });
  }

  /** @param {import("../clients/git.js").ConflictFile | null} read */
  open(read) {
    this.stale = false;
    this.id = read?.id ?? "gone";
    this.whole = !read || read.whole || (this.file.conflict !== "UU" && this.file.conflict !== "AA");
    if (this.whole) return;
    this.disk = read.text;
    this.size = read.size;
    // Windows line endings are put back on save; a file mixing both kinds would come back changed, so not as text.
    this.crlf = read.text.includes("\r\n");
    if (this.crlf && /(^|[^\r])\n/.test(read.text)) {
      this.whole = true;
      return;
    }
    const kept = this.p.saved?.op === (this.p.op?.key ?? null) ? this.p.saved?.drafts?.find((d) => d.path === this.path && d.id === read.id) : null;
    const text = (kept?.text ?? read.text).replace(/\r\n/g, "\n"),
      t = colors(),
      ext = this.path.split(".").at(-1);
    this.base = read.text.replace(/\r\n/g, "\n");
    if (this.state) {
      this.state.set_value(text);
      return this.parse();
    }
    this.state = EditorState.new({
      language: LANG[ext] ?? ext,
      value: text,
      font_family: mono(),
      syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
    });
    this.p.watchTyping(this.state);
    this.state.on("change", (_e, cx) => {
      this.parse();
      cx.notify(this.p.parts.diff);
    });
    this.parse();
    this.goTo(this.cards[0]);
  }

  /** Puts the editor's cursor at a card. @param {Card | undefined} card */
  goTo(card) {
    if (card) this.state.set_selected_range({ start: card.start, end: card.start });
  }

  /** Whether the text was edited here. @returns {boolean} */
  touched() {
    return this.state.value() !== this.base;
  }
  /** The edited text to keep, or null. @returns {import("./panel.js").Draft | null} */
  draft() {
    return this.state && this.touched() ? { path: this.path, id: this.id, text: this.state.value() } : null;
  }

  /** Reads the cards from the editor's markers. */
  parse() {
    const text = this.state.value();
    this.marked = git.hasMarkers(text, this.size);
    this.cards = [];
    const parts = git.splitConflicts(text, this.size);
    let line = 1;
    parts.forEach((part, i) => {
      if (part.conflict) {
        const tail = (/** @type {string | undefined} */ s) => (s ?? "").split("\n").slice(0, -1).slice(-CONTEXT),
          head = (/** @type {string | undefined} */ s) => (s ?? "").split("\n").slice(0, CONTEXT);
        this.cards.push({ ...part, line, before: tail(parts[i - 1]?.text), after: head(parts[i + 1]?.text) });
      }
      line += (part.conflict ? text.slice(part.start, part.end) : part.text).split("\n").length - 1;
    });
  }

  /** Replaces a card's block with `text`. @param {Card} card @param {string} text */
  accept(card, text) {
    this.state.set_selected_range({ start: card.start, end: card.end });
    this.state.replace(text);
    this.parse();
    this.goTo(this.cards.find((c) => c.start >= card.start) ?? this.cards[0]);
  }

  /** @param {Card} card */
  edit(card) {
    this.goTo(card);
    this.state.focus();
  }

  /** What both sides of a card started from, or null when not known. @param {Card} card @returns {string | null} */
  baseOf(card) {
    return card.base ?? git.baseFor(this.bases ?? [], card);
  }

  /** Writes the text and stages the file. @param {Cx} cx */
  save(cx) {
    const value = this.state.value(),
      text = this.crlf ? value.replace(/\n/g, "\r\n") : value;
    this.p.edit(async () => {
      this.saving = true;
      try {
        if (!(await git.resolveText(this.p.repo, this.path, text, this.id))) {
          this.stale = true;
          return;
        }
        this.p.dropConflict(this.path);
        this.next();
      } finally {
        this.saving = false;
      }
    }, cx);
  }

  /** Resolves with one side's version whole. @param {2 | 3} side @param {Cx} cx */
  keepSide(side, cx) {
    this.p.edit(async () => {
      await git.resolveSide(this.p.repo, this.file, side);
      this.p.dropConflict(this.path);
      this.next();
    }, cx);
  }

  /** Frees the editor and the scroll handle. */
  release() {
    this.state?.release();
    this.state = null;
    this.scroll.release();
  }

  /** Selects the next conflicted file. */
  next() {
    this.p.selected = this.p.status.files.find((f) => f.conflict && f.path !== this.path)?.path ?? this.path;
  }
}

// Both sides by name. Without an operation (a stash that didn't apply) only git's own order is known.
/** @param {GitPanel} p @returns {[Side, Side]} */
const sides = (p) => [
  p.op?.ours ?? { name: p.status.branch ?? "HEAD", note: "what you have" },
  p.op?.theirs ?? { name: "incoming", note: "what was being applied" },
];

/**
 * The open conflicted file: a card per conflict with its sides, and the result in an editor.
 * @param {GitPanel} p
 * @param {Theme} t
 * @returns {El}
 */
export function conflictView(p, t) {
  const c = p.conflicts.get(p.selected),
    [ours, theirs] = sides(p),
    name = p.selected.split("/").at(-1),
    narrow = p.width < 700;
  const n = c?.cards?.length ?? 0;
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
          "cx-back",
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
        .gap(8)
        .child(div().min_w(0).truncate().child(name))
        .child(
          div()
            .flex_none()
            .text_color(n ? t.ansi3 : t.dim)
            .child(!c?.state || c.whole ? "" : n ? `${plural(n, "conflict")} left` : c.marked ? "a broken marker is left" : "nothing left to choose"),
        ),
    );
  const shell = v_flex().size_full().min_h(0);
  if (!c || (!c.state && !c.whole)) return shell.child(header).child(loading("Loading…"));
  if (c.whole) return shell.child(header).child(wholeFile(p, t, c, ours, theirs));
  const showBase = Boolean(p.showBase),
    beside = p.width >= 1400;
  return shell
    .child(
      header
        .child(
          button(
            "cx-base",
            showBase ? "Hide base" : "Show base",
            (_e, cx) => {
              p.showBase = !showBase;
              p.redraw(cx);
            },
            { kind: "ghost", size: "sm", tip: "What both sides started from" },
          ),
        )
        .child(button("cx-open", "Open", () => p.openFile(c.path), { kind: "ghost", size: "sm", tip: "Open in git's editor" }))
        .child(
          button("cx-done", "Mark resolved", (_e, cx) => c.save(cx), {
            kind: "primary",
            size: "sm",
            disabled: c.marked || c.stale || p.busy,
            tip: c.marked ? "Conflict markers are still in the text" : "Saves the file and stages it",
          }),
        ),
    )
    .when(Boolean(c.stale), (el) =>
      el.child(
        h_flex()
          .px(12)
          .py(6)
          .gap(8)
          .items_center()
          .flex_none()
          .bg(tint(t.ansi3, 0.09))
          .child(div().flex_1().min_w(0).whitespace_normal().child("The file changed on disk while you edited it here."))
          .child(
            button(
              "cx-reload",
              "Take the file from disk",
              (_e, cx) => {
                c.state.set_value(c.base);
                c.id = null;
                c.stale = false;
                c.load(cx);
              },
              { size: "sm" },
            ),
          ),
      ),
    )
    .child(
      (beside ? h_flex().items_start() : v_flex())
        .w_full()
        .flex_1()
        .min_h(0)
        .when(n > 0, (el) =>
          el.child(
            div()
              .relative()
              .flex_1()
              .min_w(0)
              .min_h(0)
              .map((x) => (beside ? x.h_full() : x.w_full()))
              .child(
                v_flex()
                  .id("cx-cards")
                  .absolute()
                  .inset_0()
                  .overflow_y_scroll()
                  .track_scroll(c.scroll)
                  .p(10)
                  .gap(10)
                  .children(
                    c.cards
                      .slice(0, 40)
                      .map((/** @type {Card} */ card, /** @type {number} */ i) => cardView(p, t, c, card, i, ours, theirs, showBase).flex_shrink_0()),
                  )
                  .when(n > 40, (x) =>
                    x.child(
                      div()
                        .text_color(t.dim)
                        .child(`${n - 40} more appear as you resolve these`),
                    ),
                  ),
              )
              .child(Scrollbar.vertical("cx-cards").absolute().inset_0()),
          ),
        )
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .min_h(0)
            .map((x) => (beside ? x.h_full().border_l(1) : x.w_full().border_t(1)))
            .border_color(t.border)
            .child(
              h_flex()
                .h(HEIGHT.row)
                .flex_none()
                .px(12)
                .items_center()
                .border_b(1)
                .border_color(t.border)
                .text_size(TEXT.meta)
                .text_color(t.dim)
                .child("RESULT · edit freely"),
            )
            .child(div().w_full().flex_1().min_h(0).child(Editor.new(c.state).size_full())),
        ),
    );
}

/** @param {GitPanel} p @param {Theme} t @param {string} text @param {import("../ui/tokens.js").Color | null} wash @returns {El} */
function code(p, t, text, wash) {
  const all = text.split("\n"),
    lines = text.endsWith("\n") ? all.slice(0, -1) : text === "" ? [] : all,
    shown = lines.slice(0, 60);
  return v_flex()
    .w_full()
    .font_family(p.mono)
    .text_size(TEXT.code)
    .when(Boolean(wash), (el) => el.bg(wash))
    .children(
      shown.map((/** @type {string} */ l) =>
        div()
          .h(20)
          .px(12)
          .truncate()
          .when(!wash, (el) => el.text_color(t.muted))
          .child(l.slice(0, 400).replace(/\t/g, "    ") || " "),
      ),
    )
    .when(!lines.length && Boolean(wash), (el) => el.child(div().h(20).px(12).text_color(t.dim).child("(these lines are removed)")))
    .when(lines.length > shown.length, (el) =>
      el.child(
        div()
          .h(20)
          .px(12)
          .text_color(t.dim)
          .child(`… ${lines.length - shown.length} more lines, see the result below`),
      ),
    );
}

/**
 * @param {GitPanel} p @param {Theme} t @param {Conflict} c @param {Card} card @param {number} i
 * @param {Side} ours @param {Side} theirs @param {boolean} showBase
 * @returns {El}
 */
function cardView(p, t, c, card, i, ours, theirs, showBase) {
  /** @param {Side} side @param {import("../ui/tokens.js").Color} color @param {string} id @param {string} text */
  const bar = (side, color, id, text) =>
    h_flex()
      .h(HEIGHT.md)
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.raised)
      .text_size(TEXT.small)
      .child(div().min_w(0).max_w(240).truncate().text_color(color).child(side.name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(side.note))
      .child(
        button(
          `${id}-${i}`,
          "Accept",
          (_e, cx) => {
            c.accept(card, text);
            p.redraw(cx);
          },
          { size: "sm" },
        ),
      );
  const base = showBase ? c.baseOf(card) : null;
  return v_flex()
    .w_full()
    .rounded(RADIUS.menu)
    .border_1()
    .border_color(t.input)
    .overflow_hidden()
    .child(h_flex().h(HEIGHT.sm).px(12).items_center().text_size(TEXT.meta).text_color(t.dim).child(`line ${card.line}`))
    .child(code(p, t, card.before.map((/** @type {string} */ l) => `${l}\n`).join(""), null))
    .child(bar(ours, t.ansi3, "cx-ours", card.ours))
    .child(code(p, t, card.ours, tint(t.ansi3, 0.08)))
    .when(showBase, (el) =>
      el
        .child(
          h_flex()
            .h(HEIGHT.row)
            .px(12)
            .items_center()
            .bg(t.surface)
            .text_size(TEXT.small)
            .text_color(t.dim)
            .child(base === null ? "Base: not known for this block" : "Base: what both sides started from"),
        )
        .when(base !== null, (x) => x.child(code(p, t, base, t.surface))),
    )
    .child(bar(theirs, t.ansi5, "cx-theirs", card.theirs))
    .child(code(p, t, card.theirs, tint(t.ansi5, 0.11)))
    .child(
      h_flex()
        .h(HEIGHT.md)
        .px(8)
        .gap(4)
        .justify_end()
        .items_center()
        .bg(t.raised)
        .child(
          button(
            `cx-both-${i}`,
            "Accept both",
            (_e, cx) => {
              c.accept(card, card.ours + card.theirs);
              p.redraw(cx);
            },
            { kind: "ghost", size: "sm" },
          ),
        )
        .child(button(`cx-hand-${i}`, "Edit by hand", () => c.edit(card), { kind: "ghost", size: "sm" })),
    )
    .child(code(p, t, card.after.map((/** @type {string} */ l) => `${l}\n`).join(""), null));
}

// A binary file, or one a side deleted: one side's version as a whole.
/** @param {GitPanel} p @param {Theme} t @param {Conflict} c @param {Side} ours @param {Side} theirs @returns {El} */
function wholeFile(p, t, c, ours, theirs) {
  const code = c.file.conflict;
  /** @type {Record<number, boolean>} */
  const gone = { 2: code === "DU" || code === "UA" || code === "DD", 3: code === "UD" || code === "AU" || code === "DD" };
  /** @param {Side} side @param {2 | 3} n @param {import("../ui/tokens.js").Color} color */
  const choice = (side, n, color) =>
    h_flex()
      .p(12)
      .gap(10)
      .items_center()
      .rounded(RADIUS.menu)
      .border_1()
      .border_color(t.input)
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(div().truncate().text_color(color).child(side.name))
          .child(
            div()
              .truncate()
              .text_size(TEXT.small)
              .text_color(t.dim)
              .child(gone[n] ? "doesn't have this file" : side.note),
          ),
      )
      .child(
        button(`cx-side-${n}`, gone[n] ? "Delete the file" : "Keep this version", (_e, cx) => c.keepSide(n, cx), {
          kind: gone[n] ? "danger" : "secondary",
          disabled: Boolean(p.busy),
        }),
      );
  return v_flex()
    .p(16)
    .gap(10)
    .child(
      div()
        .text_color(t.muted)
        .whitespace_normal()
        .child(code === "UU" || code === "AA" ? "This file can't be merged as text. Choose one version." : `This file was ${c.file.why}. Choose what to keep.`),
    )
    .child(choice(ours, 2, t.ansi3))
    .child(choice(theirs, 3, t.ansi5));
}
