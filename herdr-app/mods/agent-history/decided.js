import { div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import * as fs from "fs/promises";
import { history } from "./plannotator.js";
import { mono } from "./widgets.js";

// Decided: what you answered in Plannotator, from its archive (~/.plannotator/feedback), under the Inbox.
// A row opens the decision: the feedback the agent got and the document it was about.

const SHOWN = 12, FRESH = 60000;
const WORD = { approved: "Approved", "approved-with-notes": "Approved", lgtm: "Approved", denied: "Changes", feedback: "Feedback", annotated: "Feedback", dismissed: "Closed" };
const SURFACE = { plan: "plan", review: "diff", "annotate-last": "msg" };

const age = (at) => {
  const m = Math.floor((Date.now() - at) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
};

export class Decided {
  constructor() {
    this.list = null;
    this.loadedAt = 0;
    this.key = null;
    this.open = null;
    this.more = false;
  }

  // Read again when the waiting list changed (a decision was just made) or a minute went by.
  refresh(cx, key) {
    if (this.loading || (key === this.key && Date.now() - this.loadedAt < FRESH)) return;
    this.loading = true;
    this.key = key;
    cx.spawn(async (cx) => {
      try { this.list = await history(40); } catch { this.list = this.list ?? []; }
      this.loadedAt = Date.now();
      this.loading = false;
      cx.notify();
    });
  }

  show(entry, cx) {
    const o = this.open = { entry, part: "feedback", text: null, doc: null };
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
    return div().h(17).px(6).flex().flex_none().items_center().rounded(4).text_size(10.5).font_medium()
      .bg(good ? `${t.done}2e` : closed ? t.raised : `${t.blocked}2e`).text_color(good ? t.done : closed ? t.dim : t.blocked).child(word);
  }

  row(t, d) {
    return h_flex().id(`dc-${d.id}`).flex_shrink_0().mx(6).px(10).py(6).gap(10).items_center().rounded(7).cursor_pointer()
      .hover((s) => s.bg(t.hover)).on_click((_e, cx) => { this.show(d, cx); cx.notify(); })
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().text_size(12.5).text_color(t.muted).child(d.title))
        .child(div().truncate().font_family(mono()).text_size(11).text_color(t.dim)
          .child([d.project, SURFACE[d.surface] ?? "md", d.notes ? `${d.notes} note${d.notes > 1 ? "s" : ""}` : null].filter(Boolean).join(" · "))))
      .child(v_flex().flex_none().items_end().gap(3).child(this.pill(t, d)).child(div().font_family(mono()).text_size(11).text_color(t.dim).child(age(d.at))));
  }

  // The section under the waiting items.
  section(t) {
    if (!this.list?.length) return [];
    const shown = this.more ? this.list : this.list.slice(0, SHOWN);
    return [
      h_flex().id("dc-head").flex_shrink_0().mx(6).mt(10).px(10).py(4).items_center()
        .child(div().flex_1().text_size(11).text_color(t.dim).child("Decided")),
      ...shown.map((d) => this.row(t, d)),
      ...(this.list.length > SHOWN ? [div().id("dc-more").flex_shrink_0().mx(6).px(10).py(4).cursor_pointer().text_size(11.5).text_color(t.dim)
        .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { this.more = !this.more; cx.notify(); }).child(this.more ? "Fewer" : `${this.list.length - SHOWN} more`)] : []),
    ];
  }

  // One decision, in place of the list.
  view(t) {
    const o = this.open, d = o.entry, tab = (part, text) => div().id(`dc-tab-${part}`).px(8).py(2).rounded(5).cursor_pointer().text_size(11.5)
      .when(o.part === part, (el) => el.bg(t.selected).text_color(t.foreground)).when(o.part !== part, (el) => el.text_color(t.dim).hover((s) => s.text_color(t.foreground)))
      .on_click((_e, cx) => { o.part = part; cx.notify(); }).child(text);
    const text = o.part === "document" ? o.doc : o.text;
    return v_flex().id("decided").size_full().min_h(0)
      .child(h_flex().flex_none().px(10).py(8).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().id("dc-back").px(6).py(2).rounded(5).cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.open = null; cx.notify(); }).child("←"))
        .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(d.title))
        .child(this.pill(t, d)))
      .child(h_flex().flex_none().px(10).py(6).gap(4).items_center().border_b(1).border_color(t.border)
        .child(tab("feedback", "Feedback")).when(o.doc != null, (el) => el.child(tab("document", "Document")))
        .child(div().flex_1()).child(div().font_family(mono()).text_size(11).text_color(t.dim).child(`${d.project} · ${age(d.at)}`)))
      .child(div().flex_1().min_h(0).relative().child(div().id("dc-scroll").absolute().inset_0().overflow_y_scroll().px(14).py(12).text_size(13)
        .child(text == null ? div().text_color(t.dim).child("Loading…") : TextView.markdown(`dc-md-${d.id}-${o.part}`, text).selectable(true))));
  }
}
