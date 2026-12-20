import { div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import * as fs from "fs/promises";
import { history } from "./lib/clients/plannotator.js";
import { ICON, RADIUS, TEXT, mono, tint } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { button, iconButton, loading, pill, segments } from "./lib/ui/controls.js";

// Decided: what you answered in Plannotator, from its archive (~/.plannotator/feedback), under the Inbox. Plannotator
// never prunes it, so this shows the last week, one row per document with its rounds (ten rounds of one plan are one
// row), folded to a line until opened. "Older" reads the whole archive. A round opens the decision: the feedback the
// agent got and the document it was about.

/**
 * @typedef {Record<import("./lib/ui/tokens.js").ThemeColor, import("./lib/ui/tokens.js").Color>} Theme
 * @typedef {import("./lib/clients/plannotator.js").HistoryEntry} Entry one round: what was answered, once
 * @typedef {{ key: string, title: string, project: string, surface: string, rounds: Entry[] }} Group the rounds of one document, newest first
 * @typedef {{ entry: Entry, n: number, total: number, part: string, text: string | null, doc: string | null }} Open
 *   the decision shown: round n of total · part: "feedback" | "document" · text: the feedback, doc: the document (null: loading or none)
 * @typedef {any} El a gpui element
 */

const WEEK = 7 * 86400000,
  FRESH = 60000;
/** @type {Record<string, string>} */
const WORD = {
  approved: "Approved",
  "approved-with-notes": "Approved",
  lgtm: "Approved",
  denied: "Changes",
  feedback: "Feedback",
  annotated: "Feedback",
  dismissed: "Closed",
};
/** @type {Record<string, string>} */
const SURFACE = { plan: "plan", review: "diff", "annotate-last": "msg", "annotate-folder": "folder", "annotate-bundle": "files" };

/** @param {number} at */
const age = (at) => {
  const m = Math.floor((Date.now() - at) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
};
/** @param {number} n @param {string} word */
const plural = (n, word) => `${n} ${word}${n > 1 ? "s" : ""}`;

// Rounds of one document together, the newest document first; each group's rounds newest first.
/** @param {Entry[]} list newest first @returns {Group[]} */
export function groupDecisions(list) {
  /** @type {Map<string, Group>} */
  const by = new Map();
  for (const d of list) {
    const g = by.get(d.key) ?? { key: d.key, title: d.title, project: d.project, surface: d.surface, rounds: [] };
    g.rounds.push(d);
    by.set(d.key, g);
  }
  return [...by.values()].sort((a, b) => b.rounds[0].at - a.rounds[0].at);
}

/** The Decided section under the Inbox, and one decision opened in place of the list. */
export class Decided {
  constructor() {
    /** @type {Group[] | null} */
    this.groups = null;
    this.loadedAt = 0;
    /** @type {string | null} */
    this.key = null;
    /** @type {Open | null} */
    this.open = null;
    this.folded = localStorage.getItem("decided.folded") !== "false";
    this.older = false;
    /** @type {Set<string>} */
    this.expanded = new Set();
    this.loading = false;
    this.again = false;
  }

  // Read again when the waiting list changed (a decision was just made) or a minute went by.
  /** @param {any} cx @param {string} key the waiting reviews: a change reads again @param {boolean} [force] */
  refresh(cx, key, force = false) {
    if (this.loading) {
      if (force) this.again = true;
      return;
    }
    if (!force && key === this.key && Date.now() - this.loadedAt < FRESH) return;
    this.loading = true;
    this.key = key;
    cx.spawn(async (/** @type {any} */ cx) => {
      do {
        this.again = false;
        try {
          this.groups = groupDecisions(await history(this.older ? 0 : Date.now() - WEEK));
        } catch {
          this.groups = this.groups ?? [];
        }
      } while (this.again);
      this.loadedAt = Date.now();
      this.loading = false;
      cx.notify();
    });
  }

  /** @param {Entry} entry @param {number} n @param {number} total @param {any} cx */
  show(entry, n, total, cx) {
    /** @type {Open} */
    const o = (this.open = { entry, n, total, part: "feedback", text: null, doc: null });
    cx.spawn(async (/** @type {any} */ cx) => {
      const record = entry.record ? await fs.readFile(entry.record, "utf8").catch(() => /** @type {string | null} */ (null)) : null;
      const doc = entry.document ? await fs.readFile(entry.document, "utf8").catch(() => /** @type {string | null} */ (null)) : null;
      o.text = record ?? entry.feedback ?? (entry.decision === "dismissed" ? "Closed without an answer." : "Approved without notes.");
      o.doc = doc;
      if (this.open === o) cx.notify();
    });
  }

  /** @param {Entry} d @returns {El} */
  pill(d) {
    const word = WORD[d.decision] ?? d.decision;
    return pill(word, word === "Approved" ? "done" : word === "Closed" ? "idle" : "blocked");
  }

  /** @param {Theme} t @param {Group} g @returns {El} */
  row(t, g) {
    const last = g.rounds[0],
      n = g.rounds.length,
      open = this.expanded.has(g.key);
    const meta = [g.project, SURFACE[g.surface] ?? "md", n > 1 ? plural(n, "round") : last.notes ? plural(last.notes, "note") : null]
      .filter(Boolean)
      .join(" · ");
    return h_flex()
      .id(`dc-${g.key}`)
      .flex_shrink_0()
      .mx(6)
      .px(10)
      .py(6)
      .gap(8)
      .items_center()
      .rounded(RADIUS.group)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        if (n === 1) this.show(last, 1, 1, cx);
        else if (open) this.expanded.delete(g.key);
        else this.expanded.add(g.key);
        cx.notify();
      })
      .child(icon(open ? "chevron-down" : "chevron-right", { size: ICON.sm, color: n > 1 ? t.dim : tint(t.background, 0) }))
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(div().truncate().text_size(TEXT.title).text_color(t.foreground).child(g.title))
          .child(div().truncate().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(meta)),
      )
      .child(
        v_flex()
          .flex_none()
          .items_end()
          .gap(3)
          .child(this.pill(last))
          .child(div().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(age(last.at))),
      );
  }

  /** @param {Theme} t @param {Group} g @param {Entry} d @param {number} i its place, newest first @returns {El} */
  round(t, g, d, i) {
    const n = g.rounds.length - i;
    return h_flex()
      .id(`dc-r-${d.id}`)
      .flex_shrink_0()
      .ml(30)
      .mr(6)
      .px(10)
      .py(4)
      .gap(8)
      .items_center()
      .rounded(RADIUS.group)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.show(d, n, g.rounds.length, cx);
        cx.notify();
      })
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(TEXT.body)
          .text_color(t.muted)
          .child([`Round ${n}`, d.notes ? plural(d.notes, "note") : null].filter(Boolean).join(" · ")),
      )
      .child(this.pill(d))
      .child(div().w(44).flex_none().text_right().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(age(d.at)));
  }

  // The section under the waiting items: one line until unfolded.
  /** @param {Theme} t @returns {El[]} */
  section(t) {
    if (!this.groups) return [];
    const head = h_flex()
      .id("dc-head")
      .flex_shrink_0()
      .mx(6)
      .mt(12)
      .px(10)
      .py(5)
      .gap(8)
      .items_center()
      .rounded(RADIUS.group)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.folded = !this.folded;
        localStorage.setItem("decided.folded", String(this.folded));
        cx.notify();
      })
      .child(icon(this.folded ? "chevron-right" : "chevron-down", { size: ICON.sm, color: t.dim }))
      .child(
        div()
          .flex_1()
          .text_size(TEXT.body)
          .font_medium()
          .text_color(t.muted)
          .child(`Decided · ${plural(this.groups.length, "document")}${this.older ? "" : " this week"}`),
      );
    if (this.folded) return [head];
    const older = div()
      .flex_shrink_0()
      .mx(6)
      .px(4)
      .py(2)
      .child(
        button(
          "dc-older",
          this.older ? "Only this week" : "Older…",
          (_e, cx) => {
            this.older = !this.older;
            this.refresh(cx, this.key, true);
            cx.notify();
          },
          { kind: "ghost", size: "sm" },
        ),
      );
    return [head, ...this.groups.flatMap((g) => [this.row(t, g), ...(this.expanded.has(g.key) ? g.rounds.map((d, i) => this.round(t, g, d, i)) : [])]), older];
  }

  // One decision, in place of the list.
  /** @param {Theme} t @returns {El} */
  view(t) {
    const o = this.open,
      d = o.entry;
    const text = o.part === "document" ? o.doc : o.text;
    return v_flex()
      .id("decided")
      .size_full()
      .min_h(0)
      .child(
        h_flex()
          .flex_none()
          .px(8)
          .py(8)
          .gap(6)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(
            iconButton("dc-back", "arrow-left", "Back to the Inbox", (_e, cx) => {
              this.open = null;
              cx.notify();
            }),
          )
          .child(div().flex_1().min_w(0).truncate().text_size(TEXT.prose).font_semibold().child(d.title))
          .child(this.pill(d)),
      )
      .child(
        h_flex()
          .flex_none()
          .px(12)
          .py(6)
          .gap(4)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(
            segments(
              "dc-tab",
              [{ value: "feedback", label: "Feedback" }, ...(o.doc != null ? [{ value: "document", label: "Document" }] : [])],
              o.part,
              (v, cx) => {
                o.part = v;
                cx.notify();
              },
            ),
          )
          .child(div().flex_1())
          .child(
            div()
              .font_family(mono())
              .text_size(TEXT.meta)
              .text_color(t.dim)
              .child([d.project, o.total > 1 ? `round ${o.n} of ${o.total}` : null, age(d.at)].filter(Boolean).join(" · ")),
          ),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            div()
              .id("dc-scroll")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .px(20)
              .py(14)
              .font_family("Geist")
              .text_size(TEXT.prose)
              .child(text == null ? loading("Loading…") : TextView.markdown(`dc-md-${d.id}-${o.part}`, text).selectable(true)),
          ),
      );
  }
}
