import { div } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { exec, notify, shared, setShared, openOverlay } from "herdr";
import { document, decide, exportFeedback } from "./plannotator.js";
import { mono } from "./widgets.js";

// A Plannotator review read and decided in Herdr: the document, notes on what you select (a comment or "remove
// this"), a general comment, then Approve or Request changes. In the Agents panel it is one column; ⤢ opens the same
// review in a window with the outline and the notes beside it. Notes are drafts in shared "inbox.drafts" (both
// places see them) until sent. A plan's earlier version shows as changes. The browser does the rest.

const VERB = { plan: ["Approve", "Request changes"] };
export const DRAFTS = "inbox.drafts";
const tint = (c, a) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? `${c}${a}` : c;
const short = (s, n = 90) => { const one = String(s ?? "").replace(/\s+/g, " ").trim(); return one.length > n ? `${one.slice(0, n - 1)}…` : one; };
const stop = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());

// The document cut at its headings (outside code fences): { start, text, heading, level } with start in the source.
export function sections(md) {
  const out = [];
  let fence = false, at = 0, cur = { start: 0, heading: null, level: 0 };
  for (const line of md.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = !fence && line.match(/^(#{1,4})\s+(.*)$/);
    if (h && at > cur.start) { out.push(cur); cur = { start: at }; }
    if (h) Object.assign(cur, { heading: h[2].replace(/[*_`]/g, "").trim(), level: h[1].length });
    at += line.length + 1;
  }
  out.push(cur);
  return out.map((s, i) => ({ ...s, heading: s.heading ?? null, level: s.level ?? 0, text: md.slice(s.start, i + 1 < out.length ? out[i + 1].start : md.length) }));
}

// Lines of b against a: [{ kind: "same" | "add" | "del", text }].
export function lineDiff(a, b) {
  const x = a.split("\n"), y = b.split("\n"), n = x.length, m = y.length;
  if (n * m > 4e6) return [...x.map((text) => ({ kind: "del", text })), ...y.map((text) => ({ kind: "add", text }))];
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ kind: "same", text: x[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) out.push({ kind: "del", text: x[i++] });
    else out.push({ kind: "add", text: y[j++] });
  }
  while (i < n) out.push({ kind: "del", text: x[i++] });
  while (j < m) out.push({ kind: "add", text: y[j++] });
  return out;
}

export class Reader {
  // opts: { wide, onBack, onDone }: onBack leaves the reader, onDone after a decision is sent.
  constructor(item, cx, opts) {
    this.item = item;
    this.wide = Boolean(opts.wide);
    this.onBack = opts.onBack;
    this.onDone = opts.onDone ?? opts.onBack;
    this.doc = null;
    this.parts = [];
    this.error = null;
    this.busy = null;
    this.comment = null;
    this.spent = [];
    this.sel = null;
    this.noting = null;
    this.changes = false;
    this.scroll = ScrollHandle.new();
    this.load(cx);
  }

  get notes() { return (shared(DRAFTS) ?? {})[this.item.id] ?? []; }
  set notes(list) {
    const all = { ...(shared(DRAFTS) ?? {}) };
    if (list.length) all[this.item.id] = list; else delete all[this.item.id];
    setShared(DRAFTS, all);
  }

  // Gone from the Inbox: decided elsewhere, or the agent stopped waiting.
  get closed() { return !this.busy && !(shared("inbox.items") ?? []).some((x) => x.id === this.item.id); }

  release() {
    this.comment?.release();
    this.noting?.state.release();
    for (const s of this.spent) s.release();
    this.comment = this.noting = null;
    this.spent = [];
  }

  // A new version came: notes move to where their text is now; those whose text is gone are dropped.
  reanchor() {
    const text = this.doc?.text ?? "", kept = [];
    for (const n of this.notes) {
      const at = text.indexOf(n.originalText);
      if (n.originalText && at >= 0) kept.push({ ...n, start: at, end: at + n.originalText.length });
    }
    const lost = this.notes.length - kept.length;
    this.notes = kept;
    return lost;
  }

  load(cx) {
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        this.doc = await document(this.item);
        this.parts = sections(this.doc.text);
        this.diff = this.doc.previous != null ? lineDiff(this.doc.previous, this.doc.text) : null;
        if (this.revised) {
          const lost = this.reanchor();
          this.error = `A new version came: read it, then decide.${lost ? ` ${lost} note${lost > 1 ? "s" : ""} no longer matched and ${lost > 1 ? "were" : "was"} dropped.` : ""}`;
          this.revised = false;
        }
      } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  browser() {
    if (this.item.url) exec("open", [this.item.url]).catch((e) => notify({ title: "Couldn't open the review", body: String(e?.message ?? e), level: "error" }));
  }

  expand() {
    openOverlay({ kind: "window", key: `plan-reader-${this.item.id}`, mod: "agent-history", props: { view: "reader", id: this.item.id }, width: 0.8, height: 0.85 });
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
      this.notes = [...this.notes, { type, originalText: sel.text, start: sel.range.start, end: sel.range.end }];
      this.sel = null;
      return;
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
    this.notes = [...this.notes, { type: "COMMENT", text, originalText: n.sel.text, start: n.sel.range.start, end: n.sel.range.end }];
    this.cancelNote();
  }

  // Released later, not now: this may run inside the text state's own submit.
  cancelNote() {
    if (this.noting) this.spent.push(this.noting.state);
    this.noting = null;
  }

  send(decision, cx) {
    if (this.busy || !this.doc || this.closed) return;
    const text = this.comment?.value() ?? "", notes = this.notes;
    if (decision === "changes" && !text.trim() && !notes.length) { this.error = "Add a note or a comment first."; cx.notify(); return; }
    this.busy = decision;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const out = await exportFeedback(this.item, this.doc, text, notes);
        const result = await decide(this.item, this.doc, decision, out);
        this.busy = null;
        if (result === "stale") { this.revised = true; this.doc = null; this.load(cx); return; }
        this.notes = [];
        notify({ title: result === "decided" ? "Already decided" : decision === "approve" ? "Approved" : "Changes requested",
          body: this.item.title, level: result === "decided" ? "warning" : "success", timeout: 3000 });
        this.onDone(cx);
      } catch (e) {
        this.busy = null;
        this.error = `Couldn't send: ${e?.message ?? e}`;
        cx.notify();
      }
    });
  }

  // ---- drawing

  button(t, id, text, strong, onClick, disabled = false) {
    return stop(div().id(id).h(26).px(10).flex().flex_none().items_center().rounded(7).text_size(12).font_medium()
      .when(strong, (el) => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!strong, (el) => el.border_1().border_color(t.input).text_color(t.foreground))
      .when(disabled, (el) => el.opacity(0.5))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click(onClick))
      .child(text));
  }

  icon(t, id, text, onClick, active = false) {
    return stop(div().id(id).px(6).py(2).rounded(5).cursor_pointer().text_size(12).text_color(active ? t.foreground : t.dim)
      .when(active, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(onClick).child(text));
  }

  quote(t, text) {
    return div().flex_1().min_w(0).truncate().pl(6).border_l_2().border_color(t.border).text_size(11.5).text_color(t.muted).child(`“${short(text)}”`);
  }

  section(t, s, k) {
    const end = s.start + s.text.length;
    let view = TextView.markdown(`rd-md-${this.item.id}-${k}`, s.text).selectable(true)
      .on_selection_change((sel, cx) => {
        if (!sel?.range || !sel.text.trim()) return;
        this.sel = { text: sel.text, range: { start: s.start + sel.range.start, end: s.start + sel.range.end } };
        cx.notify();
      });
    const mark = (a, b, color) => { if (b > s.start && a < end) view = view.highlight_range(Math.max(a, s.start) - s.start, Math.min(b, end) - s.start, color); };
    for (const n of this.notes) mark(n.start, n.end, n.type === "DELETION" ? tint(t.blocked, "40") : tint(t.accent, "40"));
    if (this.noting) mark(this.noting.sel.range.start, this.noting.sel.range.end, tint(t.accent, "66"));
    return div().flex_shrink_0().px(this.wide ? 28 : 14).pt(k ? 10 : 12).pb(4).text_size(13).when(this.wide, (el) => el.max_w(860)).child(view);
  }

  diffView(t) {
    const color = { add: tint(t.done, "26"), del: tint(t.blocked, "26") }, sign = { add: "+", del: "−", same: " " };
    return v_flex().px(14).py(12).font_family(mono()).text_size(12).children(this.diff.map((d, i) =>
      h_flex().id(`rd-diff-${i}`).flex_shrink_0().when(d.kind !== "same", (el) => el.bg(color[d.kind]))
        .child(div().w(16).flex_none().text_color(d.kind === "add" ? t.done : d.kind === "del" ? t.blocked : t.dim).child(sign[d.kind]))
        .child(div().flex_1().min_w(0).whitespace_normal().text_color(d.kind === "same" ? t.muted : t.foreground).child(d.text || " "))));
  }

  // The scrolled area's children: the sections themselves, so the outline can scroll to one.
  document(t) {
    if (this.closed) return [v_flex().pt(40).px(16).gap(4).items_center().text_size(12.5).text_color(t.dim)
      .child(div().text_color(t.muted).child("This review is closed.")).child("It was decided elsewhere, or the agent stopped waiting.")];
    if (!this.doc) return [v_flex().pt(40).px(16).gap(8).items_center().text_size(12.5).text_color(t.dim)
      .child(this.error ? div().whitespace_normal().text_center().child(this.error) : div().child("Loading…"))
      .when(Boolean(this.error), (el) => el.child(this.button(t, "rd-open", "Open in browser", false, () => this.browser())))];
    if (this.changes && this.diff) return [this.diffView(t)];
    return this.parts.map((s, k) => this.section(t, s, k));
  }

  outline(t) {
    return v_flex().id("rd-outline").w(210).flex_none().h_full().overflow_y_scroll().py(10).px(8).gap(1).border_r(1).border_color(t.border)
      .child(div().px(6).pb(6).text_size(11).text_color(t.dim).child("Outline"))
      .children(this.parts.map((s, k) => [s, k]).filter(([s]) => s.heading).map(([s, k]) =>
        stop(div().id(`rd-ol-${k}`).pl(6 + (s.level - 1) * 10).pr(6).py(3).rounded(5).truncate().cursor_pointer().text_size(12)
          .text_color(s.level === 1 ? t.foreground : t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.changes = false; this.scroll.scroll_to_item(k); cx.notify(); }).child(s.heading))));
  }

  notesList(t, max) {
    const notes = this.notes;
    return v_flex().id("rd-notes").when(max != null, (el) => el.max_h(max)).overflow_y_scroll().gap(6).children(notes.map((n, i) =>
      h_flex().id(`rd-note-${i}`).flex_shrink_0().gap(6).items_start().text_size(12)
        .child(div().flex_none().w(14).pt(1).font_family(mono()).text_size(10.5).text_color(n.type === "DELETION" ? t.blocked : t.accent).child(n.type === "DELETION" ? "−" : "✎"))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().truncate().text_color(t.muted).child(`“${short(n.originalText, 60)}”`))
          .when(Boolean(n.text), (el) => el.child(div().whitespace_normal().child(n.text))))
        .child(this.icon(t, `rd-note-x-${i}`, "×", (_e, cx) => { this.notes = notes.filter((_, j) => j !== i); cx.notify(); }))));
  }

  selection(t) {
    if (this.noting) return v_flex().gap(6)
      .child(h_flex().child(this.quote(t, this.noting.sel.text)))
      .child(stop(div().id("rd-note-input").p(8).rounded(7).border_1().border_color(t.accent).bg(t.background).cursor_text()
        .child(Textarea.new(this.noting.state).w_full().text_size(12.5).text_color(t.foreground))))
      .child(h_flex().gap(6).justify_end()
        .child(this.button(t, "rd-note-cancel", "Cancel", false, (_e, cx) => { this.cancelNote(); cx.notify(); }))
        .child(this.button(t, "rd-note-add", "Add note", true, (_e, cx) => { this.addNote(); cx.notify(); })));
    if (!this.sel) return null;
    return h_flex().gap(6).items_center()
      .child(this.quote(t, this.sel.text))
      .child(this.button(t, "rd-sel-comment", "Comment", false, (_e, cx) => { this.note("COMMENT"); cx.notify(); }))
      .child(this.button(t, "rd-sel-delete", "Delete", false, (_e, cx) => { this.note("DELETION"); cx.notify(); }))
      .child(this.icon(t, "rd-sel-x", "×", (_e, cx) => { this.sel = null; cx.notify(); }));
  }

  // Notes, the selection's actions, the general comment and the two decisions.
  composer(t, fill) {
    const it = this.item, notes = this.notes, sel = this.selection(t);
    const [approve, changes] = VERB[it.mode] ?? ["Looks good", "Send feedback"], approvable = this.doc?.gate !== false;
    return v_flex().p(10).gap(8).bg(t.surface).when(fill, (el) => el.flex_1().min_h(0)).when(!fill, (el) => el.flex_none().border_t(1).border_color(t.border))
      .when(notes.length > 0, (x) => x.child(fill ? div().flex_1().min_h(0).child(this.notesList(t, null)) : this.notesList(t, 150)))
      .when(!notes.length && fill, (x) => x.child(div().flex_1()))
      .when(Boolean(sel), (x) => x.child(sel))
      .when(!notes.length && !sel, (x) => x.child(div().text_size(11.5).text_color(t.dim).child("Select text to comment on it or mark it for removal.")))
      .child(stop(div().id("rd-comment").p(8).rounded(7).border_1().border_color(t.input).bg(t.background).cursor_text()
        .when(Boolean(this.comment), (el) => el.child(Textarea.new(this.comment).w_full().text_size(12.5).text_color(t.foreground)))
        .when(!this.comment, (el) => el.h(36).text_size(12.5).text_color(t.dim).on_click((_e, cx) => { this.write(); cx.notify(); }).child("General comment…"))))
      .when(Boolean(this.error), (x) => x.child(div().whitespace_normal().text_size(11.5).text_color(t.blocked).child(this.error)))
      .child(h_flex().gap(8).justify_end().items_center()
        .when(notes.length > 0, (x) => x.child(div().flex_1().text_size(11.5).text_color(t.dim).child(`${notes.length} note${notes.length > 1 ? "s" : ""}`)))
        .child(this.button(t, "rd-changes", this.busy === "changes" ? "Sending…" : changes, false, (_e, cx) => this.send("changes", cx), Boolean(this.busy)))
        .when(approvable, (x) => x.child(this.button(t, "rd-approve", this.busy === "approve" ? "Sending…" : approve, true, (_e, cx) => this.send("approve", cx), Boolean(this.busy)))));
  }

  render(t, _cx) {
    const it = this.item;
    const ready = Boolean(this.doc) && !this.closed;
    const head = h_flex().flex_none().px(10).py(8).gap(6).items_center().border_b(1).border_color(t.border)
      .when(Boolean(this.onBack), (el) => el.child(this.icon(t, "rd-back", this.wide ? "✕" : "←", (_e, cx) => this.onBack(cx))))
      .child(div().flex_1().min_w(0).truncate().text_size(13).font_semibold().child(it.title))
      .when(ready && Boolean(this.diff), (el) => el.child(this.icon(t, "rd-changes-toggle", "Changes", (_e, cx) => { this.changes = !this.changes; cx.notify(); }, this.changes)))
      .child(div().h(17).px(5).flex().flex_none().items_center().rounded(4).border_1().border_color(t.border).font_family(mono()).text_size(10.5).text_color(t.muted).child(it.tag))
      .when(!this.wide && ready, (el) => el.child(this.icon(t, "rd-expand", "⤢", () => this.expand())))
      .child(this.icon(t, "rd-browser", "↗", () => this.browser()));
    const page = stop(div().id("rd-page").flex_1().min_w(0).min_h(0).when(this.wide, (el) => el.h_full()).relative()
      .child(v_flex().id("rd-scroll").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).pb(12).children(this.document(t))));
    if (!this.wide) return v_flex().id("reader").size_full().min_h(0).child(head).child(page).when(ready, (el) => el.child(this.composer(t, false)));
    return v_flex().id("reader").size_full().min_h(0).bg(t.background).text_color(t.foreground).child(head)
      .child(h_flex().flex_1().min_h(0)
        .when(ready && this.parts.some((s) => s.heading), (el) => el.child(this.outline(t)))
        .child(page)
        .when(ready, (el) => el.child(v_flex().w(320).flex_none().h_full().border_l(1).border_color(t.border).child(this.composer(t, true)))));
  }
}
