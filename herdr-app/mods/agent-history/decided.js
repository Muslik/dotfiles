import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import * as fs from "fs/promises";
import { history } from "./plannotator.js";
import { mono } from "./lib/ui/widgets.js";
import { legacyIcon } from "./lib/ui/legacy-icons.js";

// Decided: what you answered in Plannotator, from its archive (~/.plannotator/feedback), under the Inbox. Plannotator
// never prunes it, so this shows the last week, one row per document with its rounds (ten rounds of one plan are one
// row), folded to a line until opened. "Older" reads the whole archive. A round opens the decision: the feedback the
// agent got and the document it was about.

const WEEK = 7 * 86400000, FRESH = 60000;
const WORD = { approved: "Approved", "approved-with-notes": "Approved", lgtm: "Approved", denied: "Changes", feedback: "Feedback", annotated: "Feedback", dismissed: "Closed" };
const SURFACE = { plan: "plan", review: "diff", "annotate-last": "msg", "annotate-folder": "folder", "annotate-bundle": "files" };

const age = (at) => {
  const m = Math.floor((Date.now() - at) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
};
const plural = (n, word) => `${n} ${word}${n > 1 ? "s" : ""}`;

// Rounds of one document together, the newest document first; each group's rounds newest first.
export function groupDecisions(list) {
  const by = new Map();
  for (const d of list) {
    const g = by.get(d.key) ?? { key: d.key, title: d.title, project: d.project, surface: d.surface, rounds: [] };
    g.rounds.push(d);
    by.set(d.key, g);
  }
  return [...by.values()].sort((a, b) => b.rounds[0].at - a.rounds[0].at);
}

export class Decided {
  constructor() {
    this.groups = null;
    this.loadedAt = 0;
    this.key = null;
    this.open = null;
    this.folded = localStorage.getItem("decided.folded") !== "false";
    this.older = false;
    this.expanded = new Set();
  }

  // Read again when the waiting list changed (a decision was just made) or a minute went by.
  refresh(cx, key, force = false) {
    if (this.loading) { if (force) this.again = true; return; }
    if (!force && key === this.key && Date.now() - this.loadedAt < FRESH) return;
    this.loading = true;
    this.key = key;
    cx.spawn(async (cx) => {
      do {
        this.again = false;
        try { this.groups = groupDecisions(await history(this.older ? 0 : Date.now() - WEEK)); } catch { this.groups = this.groups ?? []; }
      } while (this.again);
      this.loadedAt = Date.now();
      this.loading = false;
      cx.notify();
    });
  }

  show(entry, n, total, cx) {
    const o = this.open = { entry, n, total, part: "feedback", text: null, doc: null };
    cx.spawn(async (cx) => {
      const record = entry.record ? await fs.readFile(entry.record, "utf8").catch(() => null) : null;
      const doc = entry.document ? await fs.readFile(entry.document, "utf8").catch(() => null) : null;
      o.text = record ?? entry.feedback ?? (entry.decision === "dismissed" ? "Closed without an answer." : "Approved without notes.");
      o.doc = doc;
      if (this.open === o) cx.notify();
    });
  }

  pill(t, d) {
    const word = WORD[d.decision] ?? d.decision, good = word === "Approved", closed = word === "Closed";
    return div().h(18).px(7).flex().flex_none().items_center().rounded(5).text_size(11).font_medium()
      .bg(good ? `${t.done}2e` : closed ? t.raised : `${t.blocked}2e`).text_color(good ? t.done : closed ? t.dim : t.blocked).child(word);
  }

  row(t, g) {
    const last = g.rounds[0], n = g.rounds.length, open = this.expanded.has(g.key);
    const meta = [g.project, SURFACE[g.surface] ?? "md", n > 1 ? plural(n, "round") : last.notes ? plural(last.notes, "note") : null].filter(Boolean).join(" · ");
    return h_flex().id(`dc-${g.key}`).flex_shrink_0().mx(6).px(10).py(6).gap(8).items_center().rounded(7).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => {
        if (n === 1) this.show(last, 1, 1, cx);
        else if (open) this.expanded.delete(g.key); else this.expanded.add(g.key);
        cx.notify();
      })
      .child(svg(legacyIcon("agent-history/icons", open ? "chevron-down" : "chevron")).size(12).flex_none().text_color(n > 1 ? t.dim : "#00000000"))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_size(13).text_color(t.foreground).child(g.title))
        .child(div().truncate().font_family(mono()).text_size(11).text_color(t.dim).child(meta)))
      .child(v_flex().flex_none().items_end().gap(3).child(this.pill(t, last)).child(div().font_family(mono()).text_size(11).text_color(t.dim).child(age(last.at))));
  }

  round(t, g, d, i) {
    const n = g.rounds.length - i;
    return h_flex().id(`dc-r-${d.id}`).flex_shrink_0().ml(30).mr(6).px(10).py(4).gap(8).items_center().rounded(7).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.show(d, n, g.rounds.length, cx); cx.notify(); })
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child([`Round ${n}`, d.notes ? plural(d.notes, "note") : null].filter(Boolean).join(" · ")))
      .child(this.pill(t, d))
      .child(div().w(44).flex_none().text_right().font_family(mono()).text_size(11).text_color(t.dim).child(age(d.at)));
  }

  // The section under the waiting items: one line until unfolded.
  section(t) {
    if (!this.groups) return [];
    const head = h_flex().id("dc-head").flex_shrink_0().mx(6).mt(12).px(10).py(5).gap(8).items_center().rounded(7).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.folded = !this.folded; localStorage.setItem("decided.folded", String(this.folded)); cx.notify(); })
      .child(svg(legacyIcon("agent-history/icons", this.folded ? "chevron" : "chevron-down")).size(12).flex_none().text_color(t.dim))
      .child(div().flex_1().text_size(12).font_medium().text_color(t.muted).child(`Decided · ${plural(this.groups.length, "document")}${this.older ? "" : " this week"}`));
    if (this.folded) return [head];
    const older = div().id("dc-older").flex_shrink_0().mx(6).px(10).py(5).cursor_pointer().text_size(12).text_color(t.dim)
      .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.older = !this.older; this.refresh(cx, this.key, true); cx.notify(); })
      .child(this.older ? "Only this week" : "Older…");
    return [head, ...this.groups.flatMap((g) => [this.row(t, g), ...(this.expanded.has(g.key) ? g.rounds.map((d, i) => this.round(t, g, d, i)) : [])]), older];
  }

  // One decision, in place of the list.
  view(t) {
    const o = this.open, d = o.entry, tab = (part, text) => div().id(`dc-tab-${part}`).px(9).py(3).rounded(6).cursor_pointer().text_size(12.5)
      .when(o.part === part, (el) => el.bg(t.selected).text_color(t.foreground)).when(o.part !== part, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => { o.part = part; cx.notify(); }).child(text);
    const text = o.part === "document" ? o.doc : o.text;
    return v_flex().id("decided").size_full().min_h(0)
      .child(h_flex().flex_none().px(8).py(8).gap(6).items_center().border_b(1).border_color(t.border)
        .child(h_flex().id("dc-back").w(30).h(30).justify_center().items_center().rounded(7).cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.open = null; cx.notify(); }).child(svg(legacyIcon("agent-history/icons", "back")).size(16)))
        .child(div().flex_1().min_w(0).truncate().text_size(14).font_semibold().child(d.title))
        .child(this.pill(t, d)))
      .child(h_flex().flex_none().px(12).py(6).gap(4).items_center().border_b(1).border_color(t.border)
        .child(tab("feedback", "Feedback")).when(o.doc != null, (el) => el.child(tab("document", "Document")))
        .child(div().flex_1()).child(div().font_family(mono()).text_size(11).text_color(t.dim)
          .child([d.project, o.total > 1 ? `round ${o.n} of ${o.total}` : null, age(d.at)].filter(Boolean).join(" · "))))
      .child(div().flex_1().min_h(0).relative().child(div().id("dc-scroll").absolute().inset_0().overflow_y_scroll().px(20).py(14).font_family("Geist").text_size(14)
        .child(text == null ? div().text_color(t.dim).child("Loading…") : TextView.markdown(`dc-md-${d.id}-${o.part}`, text).selectable(true))));
  }
}
