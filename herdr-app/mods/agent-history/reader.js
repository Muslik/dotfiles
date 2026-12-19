import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import { exec, notify, shared, setShared, openOverlay, settings, pickFiles, appHome } from "herdr";
import { document, decide, exportFeedback } from "./plannotator.js";
import { blocks, blockLabel } from "./blocks.js";
import { fetchImage } from "./images.js";
import { mono } from "./widgets.js";
import { openNote, addNote, DRAFTS } from "./note.js";

// A Plannotator review read and decided in Herdr, drawn like Plannotator: the document in blocks (blocks.js) with its
// pictures, the annotation toolbar, notes on what you select (a comment or "remove this"), a general comment, then
// Approve or Request changes. In the Agents panel it is one column; ⤢ opens the same review in a window with the
// outline and the notes beside it. Notes are drafts in shared "inbox.drafts" (both places see them) until sent; the
// toolbar's modes are shared "reader.modes". A plan's earlier version shows as changes. The browser does the rest.

const VERB = { plan: ["Approve", "Request changes"] };
const MODES = "reader.modes", ATTACHED = "inbox.attachments", ICONS = "mods/agent-history/icons", PROSE = "Geist";
const tint = (c, a) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c) ? `${c}${a}` : c;
const short = (s, n = 90) => { const one = String(s ?? "").replace(/\s+/g, " ").trim(); return one.length > n ? `${one.slice(0, n - 1)}…` : one; };
const stop = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());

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
    this.changes = false;
    this.images = {};
    this.width = 0;
    this.hovered = null;
    this.scroll = ScrollHandle.new();
    this.load(cx);
  }

  get notes() { return (shared(DRAFTS) ?? {})[this.item.id] ?? []; }
  set notes(list) {
    const all = { ...(shared(DRAFTS) ?? {}) };
    if (list.length) all[this.item.id] = list; else delete all[this.item.id];
    setShared(DRAFTS, all);
  }

  // Pictures attached to the whole review: [{ path, name }], kept like the notes until sent.
  get attached() { return (shared(ATTACHED) ?? {})[this.item.id] ?? []; }
  set attached(list) {
    const all = { ...(shared(ATTACHED) ?? {}) };
    if (list.length) all[this.item.id] = list; else delete all[this.item.id];
    setShared(ATTACHED, all);
  }

  attach(cx) {
    cx.spawn(async (cx) => {
      const files = await pickFiles({ prompt: "Pictures for the agent", multiple: true }).catch(() => null);
      if (files?.length) this.attached = [...this.attached, ...files.filter((f) => !this.attached.some((a) => a.path === f)).map((path) => ({ path, name: path.split("/").at(-1) }))];
      cx.notify();
    });
  }

  copy() {
    if (!this.doc) return;
    exec("sh", ["-c", "printf %s \"$1\" | pbcopy", "sh", this.doc.text]).then(() => notify({ title: "Copied", body: this.item.title, level: "success", timeout: 1500 }), () => null);
  }

  // Text you are typing that switching away would lose.
  get writing() { return Boolean(this.comment?.value().trim()); }

  // Gone from the Inbox: decided elsewhere, or the agent stopped waiting.
  get closed() { return !this.busy && !(shared("inbox.items") ?? []).some((x) => x.id === this.item.id); }

  release() {
    this.comment?.release();
    this.comment = null;
  }

  // A new version came: each note moves to the copy of its source text nearest where it was; notes whose text is
  // gone are dropped.
  reanchor() {
    const text = this.doc?.text ?? "", kept = [];
    for (const n of this.notes) {
      const src = n.source ?? n.originalText;
      let best = -1;
      for (let at = src ? text.indexOf(src) : -1; at >= 0; at = text.indexOf(src, at + 1)) if (best < 0 || Math.abs(at - n.start) < Math.abs(best - n.start)) best = at;
      if (best >= 0) kept.push({ ...n, start: best, end: best + src.length });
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
        this.parts = blocks(this.doc.text);
        this.pictures(cx);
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

  // Pictures load after the text: each shows "Loading picture…" until its file is copied in.
  pictures(cx) {
    const base = typeof this.item.target === "string" && this.item.target.includes("/") ? this.item.target.replace(/\/[^/]*$/, "") : null;
    for (const b of this.parts.filter((x) => x.kind === "image" && !(x.image.src in this.images))) {
      this.images[b.image.src] = null;
      cx.spawn(async (cx) => {
        try { this.images[b.image.src] = await fetchImage(b.image.src, base); } catch (e) { this.images[b.image.src] = { error: String(e?.message ?? e) }; }
        cx.notify();
      });
    }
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

  // Pinpoint: a click on a whole block. Its text as read, without Markdown's marks, like a selection's.
  pin(b, at, cx) {
    const mark = b.kind === "image" ? 0 : (b.text.match(/^\s*(#{1,6}|[-*+]|\d+[.)]|>)\s+/)?.[0].length ?? 0);
    const text = b.kind === "image" ? (b.image.alt || b.image.src) : b.text.split("\n")
      .filter((l) => !/^\s*(```|~~~)/.test(l) && !/^\s*\|?\s*:?-{3,}/.test(l))
      .map((l) => l.replace(/^\s*(#{1,6}|[-*+]|\d+[.)]|>+)\s+/, "").replace(/^\[[ xX]\]\s+/, "").replace(/(\*\*|__|`)/g, "")).join("\n").trim();
    this.select({ text, range: { start: mark, end: b.text.length }, position: at }, b, cx);
  }

  // A selection settled (drag, double or triple click): Redline marks it at once, the other modes open the popup there.
  select(sel, b, cx) {
    exec("sh", ["-c", 'printf "%s\\n" "$1" >> "$2"', "sh", JSON.stringify({ at: Date.now(), text: sel?.text?.slice(0, 40), range: sel?.range ?? null, position: sel?.position ?? null, pointer: this.pointer ?? null }), `${appHome()}/data/plans/selection.log`]).catch(() => null);
    if (!sel?.range || !sel.text.trim()) return;
    const range = { start: b.start + sel.range.start, end: b.start + sel.range.end }, line = (o) => this.doc.text.slice(0, o).split("\n").length;
    const [l0, l1] = [line(range.start), line(range.end)], where = [this.item.target, l0 === l1 ? `line ${l0}` : `lines ${l0}-${l1}`].filter(Boolean).join(", ");
    const ask = { review: this.item.id, text: sel.text, src: this.doc.text.slice(range.start, range.end), range, port: this.item.port, mode: this.item.mode, target: this.item.target ?? null, source: where };
    const { mode } = this.modes;
    if (mode === "redline") { addNote(ask.review, { type: "DELETION", originalText: ask.text, source: ask.src, start: ask.range.start, end: ask.range.end }); cx.notify(); return; }
    openNote(ask, sel.position ?? this.pointer ?? { x: 200, y: 200 }, mode);
  }

  send(decision, cx) {
    if (this.busy || !this.doc || this.closed) return;
    const text = this.comment?.value() ?? "", notes = this.notes, images = this.attached;
    if (decision === "changes" && !text.trim() && !notes.length && !images.length) { this.error = "Add a note or a comment first."; cx.notify(); return; }
    this.busy = decision;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const out = await exportFeedback(this.item, this.doc, text, notes, images);
        const result = await decide(this.item, this.doc, decision, out);
        this.busy = null;
        if (result === "stale") { this.revised = true; this.doc = null; this.load(cx); return; }
        this.notes = [];
        this.attached = [];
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

  get modes() { return { input: "select", mode: "markup", ...(shared(MODES) ?? {}) }; }
  setMode(key, value) { setShared(MODES, { ...this.modes, [key]: value }); }

  button(t, id, text, kind, onClick, disabled = false) {
    const strong = kind === "primary";
    return stop(div().id(id).h(30).px(12).flex().flex_none().items_center().rounded(7).text_size(13).font_medium()
      .when(strong, (el) => el.bg(t.accent).text_color(t.accent_foreground))
      .when(!strong, (el) => el.border_1().border_color(t.input).text_color(t.foreground))
      .when(disabled, (el) => el.opacity(0.5))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => strong ? s.opacity(0.88) : s.bg(t.hover)).on_click(onClick))
      .child(text));
  }

  // A 30 px square with a 16 px icon; active ones sit on the background like Plannotator's.
  iconButton(t, id, icon, tip, onClick, { active = false, text = null } = {}) {
    return stop(h_flex().id(id).h(30).when(!text, (el) => el.w(30).justify_center()).when(Boolean(text), (el) => el.px(9).gap(6))
      .flex_none().items_center().rounded(7).cursor_pointer().text_size(13)
      .text_color(active ? t.foreground : t.muted).when(active, (el) => el.bg(t.selected))
      .hover((s) => s.bg(active ? t.selected : t.hover).text_color(t.foreground))
      .tooltip(tip).on_click(onClick)
      .child(svg(`${ICONS}/${icon}.svg`).size(16).flex_none())
      .when(Boolean(text), (el) => el.child(text)));
  }

  chip(t, text, color) {
    return div().h(20).px(7).flex().flex_none().items_center().rounded(5).bg(t.raised).font_family(mono()).text_size(11).text_color(color ?? t.muted).child(text);
  }

  // Plannotator's toolbar: icons, the chosen one with its word too. One line at any width.
  toolbar(t) {
    const { input, mode } = this.modes, words = !this.width || this.width >= 380, group = () => h_flex().flex_none().gap(2).p(3).rounded(9).border_1().border_color(t.border).bg(t.surface);
    const pick = (id, icon, tip, key, value, word) => this.iconButton(t, id, icon, tip, () => this.setMode(key, value), { active: this.modes[key] === value, text: words && this.modes[key] === value ? word : null });
    return h_flex().flex_none().px(this.wide ? 20 : 12).py(8).gap(8).items_center().overflow_hidden()
      .child(group()
        .child(pick("rd-in-select", "select", "Select text", "input", "select", "Select"))
        .child(pick("rd-in-pin", "pinpoint", "Pinpoint: click a whole block", "input", "pinpoint", "Pinpoint")))
      .child(group()
        .child(pick("rd-m-markup", "markup", "Markup: pick what to do with the selection", "mode", "markup", "Markup"))
        .child(pick("rd-m-comment", "comment", "Comment right away", "mode", "comment", "Comment"))
        .child(pick("rd-m-redline", "redline", "Redline: mark for removal", "mode", "redline", "Redline"))
        .child(pick("rd-m-label", "label", "Quick label", "mode", "label", "Label")))
      .child(div().flex_1())
      .child(h_flex().flex_none().gap(2)
        .child(this.iconButton(t, "rd-images", "image", "Attach pictures", (_e, cx) => this.attach(cx), { active: this.attached.length > 0 }))
        .child(this.iconButton(t, "rd-global", "globe", "Global comment", (_e, cx) => { this.write(); cx.notify(); }, { active: Boolean(this.comment) }))
        .child(this.iconButton(t, "rd-copy", "copy", "Copy the document", () => this.copy())));
  }

  picture(t, b, k) {
    const got = this.images[b.image.src], max = Math.max(120, Math.min(this.wide ? 820 : 9999, (this.width || 480) - (this.wide ? 80 : 40)));
    if (!got || got.error) return div().id(`rd-img-${k}`).h(120).flex().items_center().justify_center().rounded(8).border_1().border_color(t.border).bg(t.surface)
      .px(12).text_size(12).text_color(t.dim).whitespace_normal().text_center().child(got?.error ? `${b.image.alt || "Picture"}: ${got.error}` : "Loading picture…");
    const w = Math.min(max, got.width), h = Math.round(w * got.height / got.width);
    return v_flex().id(`rd-img-${k}`).gap(4)
      .child(div().rounded(8).overflow_hidden().border_1().border_color(t.border).w(w).h(h).child(image(got.path).w(w).h(h)))
      .when(Boolean(b.image.alt), (el) => el.child(div().text_size(12).text_color(t.dim).child(b.image.alt)));
  }

  block(t, b, k) {
    const prev = this.parts[k - 1];
    const top = !k ? 4 : b.kind === "heading" ? (b.level <= 2 ? 22 : 16) : b.kind === "item" && prev?.kind === "item" ? 2 : prev?.kind === "heading" ? 6 : 12;
    const pinning = this.modes.input === "pinpoint", hot = pinning && this.hovered === k;
    const z = () => settings().zoom || 1;
    const wrap = (el) => div().id(`rd-b-${k}`).flex_shrink_0().px(this.wide ? 40 : 20).pt(pinning ? Math.max(top, 4) + 16 : top).when(this.wide, (x) => x.max_w(900))
      .on_mouse_up("left", (e) => { this.pointer = { x: e.position.x / z(), y: e.position.y / z() }; })
      .child(!pinning ? el : div().id(`rd-pin-${k}`).relative().mx(-6).px(5).py(2).rounded(6).border_1().cursor_pointer()
        .border_color(hot ? t.accent : "#00000000").when(hot, (x) => x.bg(tint(t.accent, "14")))
        .on_hover((on, cx) => { if (on) this.hovered = k; else if (this.hovered === k) this.hovered = null; cx.notify(); })
        .on_mouse_down("left", () => { this.pressed = k; })
        .on_mouse_up("left", (e, cx) => { if (this.pressed !== k) return; this.pressed = null; this.pin(b, { x: e.position.x / z(), y: e.position.y / z() }, cx); })
        .child(el)
        .when(hot, (x) => x.child(div().absolute().top(-20).left(5).h(17).px(6).flex().items_center().rounded(5).bg(t.accent)
          .font_family(mono()).text_size(10.5).text_color(t.accent_foreground).child(blockLabel(b, 28)))));
    if (b.kind === "image") return wrap(this.picture(t, b, k));
    const end = b.end;
    let view = TextView.markdown(`rd-md-${this.item.id}-${k}`, b.text).selectable(!pinning)
      .on_selection_change((sel, cx) => this.select(sel, b, cx));
    const mark = (a, z, color) => { if (z > b.start && a < end) view = view.highlight_range(Math.max(a, b.start) - b.start, Math.min(z, end) - b.start, color); };
    for (const n of this.notes) mark(n.start, n.end, n.type === "DELETION" ? tint(t.ansi1 ?? t.blocked, "40") : tint(t.accent, "40"));
    return wrap(div().font_family(PROSE).text_size(14.5).line_height(1.6).child(view));
  }

  diffView(t) {
    const color = { add: tint(t.done, "26"), del: tint(t.blocked, "26") }, sign = { add: "+", del: "−", same: " " };
    return v_flex().px(this.wide ? 40 : 20).py(12).font_family(mono()).text_size(12.5).children(this.diff.map((d, i) =>
      h_flex().id(`rd-diff-${i}`).flex_shrink_0().when(d.kind !== "same", (el) => el.bg(color[d.kind]))
        .child(div().w(16).flex_none().text_color(d.kind === "add" ? t.done : d.kind === "del" ? t.blocked : t.dim).child(sign[d.kind]))
        .child(div().flex_1().min_w(0).whitespace_normal().text_color(d.kind === "same" ? t.muted : t.foreground).child(d.text || " "))));
  }

  // The scrolled area's children: the blocks themselves, so the outline can scroll to one.
  document(t) {
    if (this.closed) return [v_flex().pt(40).px(16).gap(4).items_center().text_size(13).text_color(t.dim)
      .child(div().text_color(t.muted).child("This review is closed.")).child("It was decided elsewhere, or the agent stopped waiting.")];
    if (!this.doc) return [v_flex().pt(40).px(16).gap(8).items_center().text_size(13).text_color(t.dim)
      .child(this.error ? div().whitespace_normal().text_center().child(this.error) : div().child("Loading…"))
      .when(Boolean(this.error), (el) => el.child(this.button(t, "rd-open", "Open in browser", "plain", () => this.browser())))];
    if (this.changes && this.diff) return [this.diffView(t)];
    return this.parts.map((b, k) => this.block(t, b, k));
  }

  outline(t) {
    return v_flex().id("rd-outline").w(220).flex_none().h_full().overflow_y_scroll().py(12).px(8).gap(1).border_r(1).border_color(t.border)
      .child(div().px(8).pb(6).text_size(11).font_medium().text_color(t.dim).child("OUTLINE"))
      .children(this.parts.map((b, k) => [b, k]).filter(([b]) => b.kind === "heading").map(([b, k]) =>
        stop(div().id(`rd-ol-${k}`).pl(8 + (b.level - 1) * 10).pr(6).py(4).rounded(6).truncate().cursor_pointer().font_family(PROSE).text_size(13)
          .text_color(b.level === 1 ? t.foreground : t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.changes = false; this.scroll.scroll_to_item(k); cx.notify(); }).child(b.heading))));
  }

  notesList(t, max) {
    const notes = this.notes;
    return v_flex().id("rd-notes").when(max != null, (el) => el.max_h(max)).overflow_y_scroll().gap(6).children(notes.map((n, i) => {
      const del = n.type === "DELETION";
      return h_flex().id(`rd-note-${i}`).flex_shrink_0().gap(8).items_start().p(8).rounded(8).border_1().border_color(t.border).bg(t.surface).font_family(PROSE).text_size(13)
        .child(svg(`${ICONS}/${del ? "redline" : "comment"}.svg`).size(14).mt(2).flex_none().text_color(del ? t.ansi1 ?? t.blocked : t.accent))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().truncate().text_size(12).text_color(t.dim).child(`“${short(n.originalText, 70)}”`))
          .when(Boolean(n.text), (el) => el.child(div().whitespace_normal().child(n.text)))
          .when(del && !n.text, (el) => el.child(div().text_color(t.muted).child("Remove this"))))
        .child(this.iconButton(t, `rd-note-x-${i}`, "close", "Drop this note", (_e, cx) => { this.notes = notes.filter((_, j) => j !== i); cx.notify(); }));
    }));
  }

  // Notes, the selection's actions, the general comment and the two decisions.
  composer(t, fill) {
    const it = this.item, notes = this.notes;
    const [approve, changes] = VERB[it.mode] ?? ["Looks good", "Send feedback"], approvable = this.doc?.gate !== false;
    return v_flex().p(12).gap(8).bg(t.background).when(fill, (el) => el.flex_1().min_h(0)).when(!fill, (el) => el.flex_none().border_t(1).border_color(t.border))
      .when(notes.length > 0, (x) => x.child(fill ? div().flex_1().min_h(0).child(this.notesList(t, null)) : this.notesList(t, 170)))
      .when(!notes.length && fill, (x) => x.child(div().flex_1()))
      .when(this.attached.length > 0, (x) => x.child(h_flex().flex_wrap().gap(6).children(this.attached.map((a, i) =>
        h_flex().id(`rd-att-${i}`).h(26).pl(8).pr(2).gap(6).items_center().rounded(6).border_1().border_color(t.border).bg(t.surface).text_size(12)
          .child(svg(`${ICONS}/image.svg`).size(13).text_color(t.muted)).child(div().max_w(160).truncate().child(a.name))
          .child(this.iconButton(t, `rd-att-x-${i}`, "close", "Remove", (_e, cx) => { this.attached = this.attached.filter((_, j) => j !== i); cx.notify(); }))))))
      .when(Boolean(this.comment), (x) => x.child(stop(div().id("rd-comment").px(10).py(8).rounded(8).border_1().border_color(t.accent).bg(t.surface).cursor_text()
        .child(Textarea.new(this.comment).w_full().text_size(13).text_color(t.foreground)))))
      .when(Boolean(this.error), (x) => x.child(div().whitespace_normal().text_size(12).text_color(t.blocked).child(this.error)))
      .child(h_flex().gap(8).justify_end().items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(notes.length ? `${notes.length} note${notes.length > 1 ? "s" : ""}` : ""))
        .child(this.button(t, "rd-changes", this.busy === "changes" ? "Sending…" : changes, "plain", (_e, cx) => this.send("changes", cx), Boolean(this.busy)))
        .when(approvable, (x) => x.child(this.button(t, "rd-approve", this.busy === "approve" ? "Sending…" : approve, "primary", (_e, cx) => this.send("approve", cx), Boolean(this.busy)))));
  }

  head(t, ready) {
    const it = this.item;
    return v_flex().flex_none().border_b(1).border_color(t.border)
      .child(h_flex().px(8).pt(8).gap(4).items_center()
        .when(Boolean(this.onBack), (el) => el.child(this.iconButton(t, "rd-back", this.wide ? "close" : "back", this.wide ? "Close" : "Back to the Inbox", (_e, cx) => this.onBack(cx))))
        .child(div().flex_1().min_w(0).pl(4).truncate().text_size(14).font_semibold().child(it.title))
        .child(this.chip(t, it.tag))
        .when(ready && Boolean(this.diff), (el) => el.child(this.iconButton(t, "rd-changes-toggle", "changes", "Changes since the last version", (_e, cx) => { this.changes = !this.changes; cx.notify(); }, { active: this.changes })))
        .when(!this.wide && ready, (el) => el.child(this.iconButton(t, "rd-expand", "expand", "Open in a window", () => this.expand())))
        .child(this.iconButton(t, "rd-browser", "browser", "Open in the browser", () => this.browser())))
      .when(Boolean(it.sub), (el) => el.child(div().px(16).pt(2).truncate().font_family(mono()).text_size(11.5).text_color(t.dim).child(it.sub)))
      .when(ready && !this.changes, (el) => el.child(this.toolbar(t)))
      .when(!ready || this.changes, (el) => el.child(div().h(8)));
  }

  render(t, _cx) {
    const ready = Boolean(this.doc) && !this.closed;
    const page = stop(div().id("rd-page").flex_1().min_w(0).min_h(0).when(this.wide, (el) => el.h_full()).relative()
      .on_size_change((size, cx) => { const w = size.width / (settings().zoom || 1); if (Math.abs(w - this.width) > 4) { this.width = w; cx.notify(); } })
      .child(v_flex().id("rd-scroll").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).pb(24).children(this.document(t))));
    if (!this.wide) return v_flex().id("reader").size_full().min_h(0).child(this.head(t, ready)).child(page).when(ready, (el) => el.child(this.composer(t, false)));
    return v_flex().id("reader").size_full().min_h(0).bg(t.background).text_color(t.foreground).child(this.head(t, ready))
      .child(h_flex().flex_1().min_h(0)
        .when(ready && this.parts.some((b) => b.kind === "heading"), (el) => el.child(this.outline(t)))
        .child(page)
        .when(ready, (el) => el.child(v_flex().w(340).flex_none().h_full().border_l(1).border_color(t.border).child(this.composer(t, true)))));
  }
}
