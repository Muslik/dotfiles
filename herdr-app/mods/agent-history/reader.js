import { div } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea } from "gpui-base";
import { exec, notify, shared } from "herdr";
import { document, decide, exportFeedback } from "./plannotator.js";
import { mono } from "./widgets.js";

// A Plannotator review read and decided in the Agents panel: the document, notes on what you select (a comment or
// "remove this"), a general comment, then Approve or Request changes. Notes are kept per review until sent.
// Anything it can't do (a server that answers otherwise, a page, a diff) goes to the browser.

const VERB = { plan: ["Approve", "Request changes"] };
const DRAFT = (id) => `inbox.draft:${id}`;
const tint = (c, a) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? `${c}${a}` : c;
const short = (s, n = 90) => { const one = String(s ?? "").replace(/\s+/g, " ").trim(); return one.length > n ? `${one.slice(0, n - 1)}…` : one; };

export class Reader {
  constructor(item, cx, onBack) {
    this.item = item;
    this.onBack = onBack;
    this.doc = null;
    this.error = null;
    this.busy = null;
    this.closed = false;
    this.comment = null;
    this.sel = null;
    this.noting = null;
    this.notes = JSON.parse(localStorage.getItem(DRAFT(item.id)) ?? "[]");
    this.load(cx);
  }

  release() {
    this.comment?.release();
    this.noting?.state.release();
    this.comment = this.noting = null;
  }

  save() {
    if (this.notes.length) localStorage.setItem(DRAFT(this.item.id), JSON.stringify(this.notes));
    else localStorage.removeItem(DRAFT(this.item.id));
  }

  load(cx) {
    this.error = null;
    cx.spawn(async (cx) => {
      try { this.doc = await document(this.item); } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  browser() {
    if (this.item.url) exec("open", [this.item.url]).catch((e) => notify({ title: "Couldn't open the review", body: String(e?.message ?? e), level: "error" }));
  }

  // Text states are made on a click: never while drawing (the reader may open from a toast).
  write() {
    if (this.comment) return this.comment.focus();
    this.comment = TextareaState.new({ placeholder: "General comment…  ⌘↵ sends" });
    this.comment.set_auto_grow(2, 8);
    this.comment.on("submit", (_e, cx) => this.send("changes", cx));
    this.comment.focus();
  }

  note(type) {
    const sel = this.sel;
    if (!sel?.range) return;
    if (type === "DELETION") {
      this.notes.push({ type, originalText: sel.text, start: sel.range.start, end: sel.range.end });
      this.sel = null;
      return this.save();
    }
    const state = TextareaState.new({ placeholder: "Your comment…  ⌘↵ adds it" });
    state.set_auto_grow(2, 6);
    state.on("submit", (_e, cx) => { this.addNote(); cx.notify(); });
    this.noting?.state.release();
    this.noting = { sel, state };
    this.sel = null;
    state.focus();
  }

  addNote() {
    const n = this.noting, text = n?.state.value().trim();
    if (!text) return;
    this.notes.push({ type: "COMMENT", text, originalText: n.sel.text, start: n.sel.range.start, end: n.sel.range.end });
    this.save();
    this.cancelNote();
  }

  cancelNote() {
    this.noting?.state.release();
    this.noting = null;
  }

  send(decision, cx) {
    if (this.busy || !this.doc || this.closed) return;
    const text = this.comment?.value() ?? "";
    if (decision === "changes" && !text.trim() && !this.notes.length) { this.error = "Add a note or a comment first."; cx.notify(); return; }
    this.busy = decision;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const out = await exportFeedback(this.item, this.doc, text, this.notes);
        const result = await decide(this.item, this.doc, decision, out);
        this.busy = null;
        if (result === "stale") { this.error = "A new version came: read it, then decide."; this.doc = null; this.load(cx); return; }
        if (result === "sent") { this.notes = []; this.save(); }
        notify({ title: result === "decided" ? "Already decided" : decision === "approve" ? "Approved" : "Changes requested",
          body: this.item.title, level: result === "decided" ? "warning" : "success", timeout: 3000 });
        this.onBack(cx);
      } catch (e) {
        this.busy = null;
        this.error = `Couldn't send: ${e?.message ?? e}`;
        cx.notify();
      }
    });
  }

  button(t, id, text, strong, onClick, disabled = false) {
    return div().id(id).h(26).px(10).flex().flex_none().items_center().rounded(7).text_size(12).font_medium()
      .when(strong, (el) => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!strong, (el) => el.border_1().border_color(t.input).text_color(t.foreground))
      .when(disabled, (el) => el.opacity(0.5))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click(onClick))
      .child(text);
  }

  quote(t, text) {
    return div().flex_1().min_w(0).truncate().pl(6).border_l_2().border_color(t.border).text_size(11.5).text_color(t.muted).child(`“${short(text)}”`);
  }

  markdown(t) {
    let view = TextView.markdown(`rd-md-${this.item.id}`, this.doc.text).selectable(true)
      .on_selection_change((s, cx) => { if (s?.range && s.text.trim()) { this.sel = s; cx.notify(); } });
    for (const n of this.notes) view = view.highlight_range(n.start, n.end, n.type === "DELETION" ? tint(t.blocked, "40") : tint(t.accent, "40"));
    if (this.noting) view = view.highlight_range(this.noting.sel.range.start, this.noting.sel.range.end, tint(t.accent, "66"));
    return view;
  }

  notesList(t) {
    return v_flex().id("rd-notes").max_h(150).overflow_y_scroll().gap(4).children(this.notes.map((n, i) =>
      h_flex().id(`rd-note-${i}`).gap(6).items_start().text_size(12)
        .child(div().flex_none().w(14).pt(1).font_family(mono()).text_size(10.5).text_color(n.type === "DELETION" ? t.blocked : t.accent).child(n.type === "DELETION" ? "−" : "✎"))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().truncate().text_color(t.muted).child(`“${short(n.originalText, 60)}”`))
          .when(Boolean(n.text), (el) => el.child(div().whitespace_normal().child(n.text))))
        .child(div().id(`rd-note-x-${i}`).flex_none().px(4).rounded(4).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.notes.splice(i, 1); this.save(); cx.notify(); }).child("×"))));
  }

  selection(t) {
    if (this.noting) return v_flex().gap(6)
      .child(h_flex().child(this.quote(t, this.noting.sel.text)))
      .child(div().id("rd-note-input").p(8).rounded(7).border_1().border_color(t.accent).bg(t.background).cursor_text()
        .child(Textarea.new(this.noting.state).w_full().text_size(12.5).text_color(t.foreground)))
      .child(h_flex().gap(6).justify_end()
        .child(this.button(t, "rd-note-cancel", "Cancel", false, (_e, cx) => { this.cancelNote(); cx.notify(); }))
        .child(this.button(t, "rd-note-add", "Add note", true, (_e, cx) => { this.addNote(); cx.notify(); })));
    if (!this.sel) return null;
    return h_flex().gap(6).items_center()
      .child(this.quote(t, this.sel.text))
      .child(this.button(t, "rd-sel-comment", "Comment", false, (_e, cx) => { this.note("COMMENT"); cx.notify(); }))
      .child(this.button(t, "rd-sel-delete", "Delete", false, (_e, cx) => { this.note("DELETION"); cx.notify(); }))
      .child(div().id("rd-sel-x").px(4).rounded(4).cursor_pointer().text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { this.sel = null; cx.notify(); }).child("×"));
  }

  render(t, cx) {
    const it = this.item, live = (shared("inbox.items") ?? []).some((x) => x.id === it.id);
    if (!live && !this.busy) this.closed = true;
    const [approve, changes] = VERB[it.mode] ?? ["Looks good", "Send feedback"];
    const head = h_flex().flex_none().px(10).py(8).gap(8).items_center().border_b(1).border_color(t.border)
      .child(div().id("rd-back").px(6).py(2).rounded(5).cursor_pointer().text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => this.onBack(cx)).child("←"))
      .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(it.title))
      .child(div().h(17).px(5).flex().items_center().rounded(4).border_1().border_color(t.border).font_family(mono()).text_size(10.5).text_color(t.muted).child(it.tag))
      .child(div().id("rd-browser").px(6).py(2).rounded(5).cursor_pointer().text_size(11.5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => this.browser()).child("↗"));
    const body = this.closed
      ? v_flex().pt(40).px(16).gap(4).items_center().text_size(12.5).text_color(t.dim).child(div().text_color(t.muted).child("This review is closed.")).child("It was decided elsewhere, or the agent stopped waiting.")
      : !this.doc
        ? v_flex().pt(40).px(16).gap(8).items_center().text_size(12.5).text_color(t.dim)
          .child(this.error ? div().whitespace_normal().text_center().child(this.error) : div().child("Loading…"))
          .when(Boolean(this.error), (el) => el.child(this.button(t, "rd-open", "Open in browser", false, () => this.browser())))
        : div().px(14).py(12).text_size(13).child(this.markdown(t));
    const ready = Boolean(this.doc) && !this.closed, sel = ready ? this.selection(t) : null;
    return v_flex().id("reader").size_full().min_h(0)
      .child(head)
      .child(div().flex_1().min_h(0).relative().child(div().id("rd-scroll").absolute().inset_0().overflow_y_scroll().child(body)))
      .when(ready, (el) => el.child(v_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border).bg(t.surface)
        .when(this.notes.length > 0, (x) => x.child(this.notesList(t)))
        .when(Boolean(sel), (x) => x.child(sel))
        .when(!this.notes.length && !sel, (x) => x.child(div().text_size(11.5).text_color(t.dim).child("Select text to comment on it or mark it for removal.")))
        .child(div().id("rd-comment").p(8).rounded(7).border_1().border_color(t.input).bg(t.background).cursor_text()
          .when(Boolean(this.comment), (el) => el.child(Textarea.new(this.comment).w_full().text_size(12.5).text_color(t.foreground)))
          .when(!this.comment, (el) => el.h(36).text_size(12.5).text_color(t.dim).on_click((_e, cx) => { this.write(); cx.notify(); }).child("General comment…")))
        .when(Boolean(this.error), (x) => x.child(div().whitespace_normal().text_size(11.5).text_color(t.blocked).child(this.error)))
        .child(h_flex().gap(8).justify_end().items_center()
          .when(this.notes.length > 0, (x) => x.child(div().flex_1().text_size(11.5).text_color(t.dim).child(`${this.notes.length} note${this.notes.length > 1 ? "s" : ""}`)))
          .child(this.button(t, "rd-changes", this.busy === "changes" ? "Sending…" : changes, false, (_e, cx) => this.send("changes", cx), Boolean(this.busy)))
          .child(this.button(t, "rd-approve", this.busy === "approve" ? "Sending…" : approve, true, (_e, cx) => this.send("approve", cx), Boolean(this.busy))))));
  }
}
