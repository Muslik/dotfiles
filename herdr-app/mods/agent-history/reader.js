import { div, image } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea, ScrollHandle, EditorState, Editor } from "gpui-base";
import { exec, notify, openOverlay, settings, appHome, writeTextFile } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { document, decide, dismiss, exportFeedback, questions, previousVersion } from "./lib/clients/plannotator.js";
import { blocks, blockLabel } from "./blocks.js";
import { fetchImage } from "./images.js";
import { openNote, addNote, DRAFTS, CMD, SIDE, ATTACHED } from "./note.js";
import { thread, addQuestion, ask, provider, clearThread } from "./ai.js";
import { HEIGHT, ICON, RADIUS, TEXT, mono, tint } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { anchor } from "./lib/ui/popover.js";
import { button, count, empty, failure, iconButton, loading, pill, segments, tag } from "./lib/ui/controls.js";

// A Plannotator review read and decided in Herdr, drawn like Plannotator: the document in blocks (blocks.js) with its
// pictures, the annotation toolbar, notes on what you select (popups in note.js), and the decision button that changes
// with them (Approve ▾ / Send Feedback ▾). Beside the document, the Annotations and AI tabs (ai.js); in the narrow
// panel they open over it. ⤢ opens the same review in a window with the outline. Notes are drafts in shared
// "inbox.drafts" (both places see them) until sent; the toolbar's modes are shared "reader.modes". A plan's earlier
// version shows as changes. The browser does the rest.

const MODES = "reader.modes",
  ANSWERS = "inbox.answers",
  EDITS = "inbox.edits",
  VIEW = "reader.view",
  PROSE = "Geist";
const short = (s, n = 90) => {
  const one = String(s ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
};
const stop = (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation());

// Lines of b against a: [{ kind: "same" | "add" | "del", text }].
export function lineDiff(a, b) {
  const x = a.split("\n"),
    y = b.split("\n"),
    n = x.length,
    m = y.length;
  if (n * m > 4e6) return [...x.map((text) => ({ kind: "del", text })), ...y.map((text) => ({ kind: "add", text }))];
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0,
    j = 0;
  while (i < n && j < m) {
    if (x[i] === y[j]) {
      out.push({ kind: "same", text: x[i] });
      i++;
      j++;
    } else if (L[i + 1][j] >= L[i][j + 1]) out.push({ kind: "del", text: x[i++] });
    else out.push({ kind: "add", text: y[j++] });
  }
  while (i < n) out.push({ kind: "del", text: x[i++] });
  while (j < m) out.push({ kind: "add", text: y[j++] });
  return out;
}

// The last line diff asked for, kept: drawing asks for it on every frame.
let lastDiff = null;
const memoDiff = (a, b) => (lastDiff?.a === a && lastDiff?.b === b ? lastDiff : (lastDiff = { a, b, d: lineDiff(a, b) })).d;

export class Reader {
  // opts: { wide, onBack, onDone }: onBack leaves the reader, onDone after a decision is sent.
  constructor(item, cx, opts) {
    this.item = item;
    this.wide = Boolean(opts.wide);
    this.pane = Boolean(opts.pane);
    this.onBack = opts.onBack;
    this.onDone = opts.onDone ?? opts.onBack;
    this.doc = null;
    this.parts = [];
    this.error = null;
    this.busy = null;
    /** What the document shows changes against: off, the previous version, or the person's own edit. @type {false | "version" | "edit"} */
    this.changes = false;
    this.side = opts.wide ? "notes" : undefined;
    this.born = Date.now();
    this.label = null;
    if (item.port)
      cx.spawn(async (cx) => {
        this.label = await provider(item);
        cx.notify();
      });
    this.images = {};
    this.hovered = null;
    this.scroll = ScrollHandle.new();
    this.load(cx);
  }

  get notes() {
    return (shared(DRAFTS) ?? {})[this.item.id] ?? [];
  }
  set notes(list) {
    const all = { ...(shared(DRAFTS) ?? {}) };
    if (list.length) all[this.item.id] = list;
    else delete all[this.item.id];
    setShared(DRAFTS, all);
  }

  // The person's edit of the document: { base, text, path? } (path when it was saved to that file), kept like the notes.
  get edit() {
    return (shared(EDITS) ?? {})[this.item.id] ?? null;
  }
  set edit(value) {
    const all = { ...(shared(EDITS) ?? {}) };
    if (value) all[this.item.id] = value;
    else delete all[this.item.id];
    setShared(EDITS, all);
  }
  get filePath() {
    return this.item.mode === "annotate" && typeof this.item.target === "string" && /\.(md|markdown|mdx|txt)$/i.test(this.item.target)
      ? this.item.target
      : null;
  }

  // Edit (as Plannotator's): the source in an editor; Done keeps it (a file is saved to disk), Cancel drops it.
  startEdit() {
    if (this.editing || !this.doc) return;
    this.editing = EditorState.new({ language: "markdown", value: this.doc.text, font_family: mono() });
    this.editing.set_soft_wrap(true);
  }

  finishEdit(keep, cx) {
    const state = this.editing;
    if (!state || this.saving) return;
    const text = state.value(),
      was = this.doc.text,
      base = this.doc.original;
    const close = () => {
      this.editing = null;
      this.spentEditors = [...(this.spentEditors ?? []), state];
    };
    if (!keep || text === was) {
      close();
      return cx.notify();
    }
    this.saving = true;
    cx.spawn(async (cx) => {
      const path = this.filePath;
      try {
        if (path) await writeTextFile(path, text, was);
        close();
        this.edit = text === base ? null : { base, text, ...(path ? { path } : {}) };
        this.apply(text, cx);
        if (path) notify({ title: "Saved", body: path, level: "success", timeout: 1500 });
      } catch (e) {
        this.error = `Couldn't save, your text is still in the editor: ${e?.message ?? e}`;
      }
      this.saving = false;
      cx.notify();
    });
  }

  // The document now reads text: its blocks, questions and pictures again, the notes moved to where their text is.
  apply(text, cx) {
    this.doc.text = text;
    this.parts = blocks(text);
    this.pictures(cx);
    const lost = this.reanchor();
    if (lost) this.error = `${lost} note${lost > 1 ? "s" : ""} no longer matched the edited text and ${lost > 1 ? "were" : "was"} dropped.`;
    cx.spawn(async (cx) => {
      const qs = await questions(text).catch(() => []);
      if (this.doc?.text === text) {
        this.questions = qs;
        cx.notify();
      }
    });
    cx.notify();
  }

  get view() {
    return { wide: false, focus: false, ...(shared(VIEW) ?? {}) };
  }
  setView(key) {
    setShared(VIEW, { ...this.view, [key]: !this.view[key] });
  }

  // Answers to the document's `:::question` blocks: { [key]: { selected: [], text?, note? } }, kept like the notes.
  get answers() {
    return (shared(ANSWERS) ?? {})[this.item.id] ?? {};
  }
  setAnswer(key, change) {
    const all = { ...(shared(ANSWERS) ?? {}) },
      mine = { ...(all[this.item.id] ?? {}) };
    mine[key] = { selected: [], ...(mine[key] ?? {}), ...change };
    all[this.item.id] = mine;
    setShared(ANSWERS, all);
  }
  clearAnswers() {
    const all = { ...(shared(ANSWERS) ?? {}) };
    delete all[this.item.id];
    setShared(ANSWERS, all);
  }
  answered(q) {
    const a = this.answers[q.key];
    return Boolean(a && (a.selected?.length || a.text?.trim()));
  }

  // The answers in Plannotator's shape, for the feedback.
  answerList() {
    return (this.questions ?? [])
      .filter((q) => this.answered(q) || this.answers[q.key]?.note?.trim())
      .map((q) => {
        const a = this.answers[q.key] ?? {};
        return {
          line: q.line,
          answer: {
            v: 1,
            key: q.key,
            kind: q.kind,
            prompt: q.prompt,
            selected: a.selected ?? [],
            ...(a.text?.trim() ? { text: a.text.trim() } : {}),
            ...(a.note?.trim() ? { note: a.note.trim() } : {}),
            sourceLine: q.line,
          },
        };
      });
  }

  // Pictures attached to the whole review: [{ path, name }], kept like the notes until sent.
  get attached() {
    return (shared(ATTACHED) ?? {})[this.item.id] ?? [];
  }
  set attached(list) {
    const all = { ...(shared(ATTACHED) ?? {}) };
    if (list.length) all[this.item.id] = list;
    else delete all[this.item.id];
    setShared(ATTACHED, all);
  }

  copy() {
    if (!this.doc) return;
    exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", this.doc.text]).then(
      () => notify({ title: "Copied", body: this.item.title, level: "success", timeout: 1500 }),
      () => null,
    );
  }

  // Text you are typing that switching away would lose.
  // Something unsent here that switching away would hide: notes, answers, pictures, an edit, the editor.
  get writing() {
    return Boolean(this.editing || this.notes.length || this.attached.length || this.edit || Object.keys(this.answers).length);
  }

  // Gone from the Inbox: decided elsewhere, or the agent stopped waiting.
  get closed() {
    return !this.busy && !(shared("inbox.items") ?? []).some((x) => x.id === this.item.id);
  }

  release() {
    this.aiInput?.release();
    this.editing?.release();
    for (const f of [...Object.values(this.fields ?? {}), ...(this.spentEditors ?? [])]) f.release();
    this.editing = null;
    this.spentEditors = [];
    this.aiInput = null;
    this.fields = {};
  }

  // A new version came: each note moves to the copy of its source text nearest where it was; notes whose text is
  // gone are dropped.
  reanchor() {
    const text = this.doc?.text ?? "",
      kept = [];
    for (const n of this.notes) {
      if (n.type === "GLOBAL_COMMENT") {
        kept.push(n);
        continue;
      }
      const src = n.source ?? n.originalText;
      let best = -1;
      for (let at = src ? text.indexOf(src) : -1; at >= 0; at = text.indexOf(src, at + 1))
        if (best < 0 || Math.abs(at - n.start) < Math.abs(best - n.start)) best = at;
      if (best >= 0) kept.push({ ...n, start: best, end: best + src.length });
    }
    const lost = this.notes.length - kept.length;
    if (JSON.stringify(kept) !== JSON.stringify(this.notes)) this.notes = kept;
    return lost;
  }

  load(cx) {
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        this.doc = await document(this.item);
        this.doc.original = this.doc.text;
        if (this.edit?.base === this.doc.text) this.doc.text = this.edit.text;
        else if (this.edit) this.edit = null;
        this.parts = blocks(this.doc.text);
        this.questions = await questions(this.doc.text).catch(() => []);
        this.pictures(cx);
        this.previous = this.doc.previous ?? (this.item.mode === "annotate" ? await previousVersion(this.item, this.doc.original).catch(() => null) : null);
        if (this.revised) {
          const lost = this.reanchor();
          this.error = `A new version came: read it, then decide.${lost ? ` ${lost} note${lost > 1 ? "s" : ""} no longer matched and ${lost > 1 ? "were" : "was"} dropped.` : ""}`;
          this.revised = false;
        }
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  // Pictures load after the text: each shows "Loading picture…" until its file is copied in.
  pictures(cx) {
    const base = typeof this.item.target === "string" && this.item.target.includes("/") ? this.item.target.replace(/\/[^/]*$/, "") : null;
    for (const b of this.parts.filter((x) => x.kind === "image" && !(x.image.src in this.images))) {
      this.images[b.image.src] = null;
      cx.spawn(async (cx) => {
        try {
          this.images[b.image.src] = await fetchImage(b.image.src, base);
        } catch (e) {
          this.images[b.image.src] = { error: String(e?.message ?? e) };
        }
        cx.notify();
      });
    }
  }

  browser() {
    if (this.item.url) exec("open", [this.item.url]).catch((e) => notify({ title: "Couldn't open the review", body: String(e?.message ?? e), level: "error" }));
  }

  expand() {
    openOverlay({
      kind: "window",
      key: `plan-reader-${this.item.id}`,
      mod: "agent-history",
      props: { view: "reader", id: this.item.id },
      width: 0.8,
      height: 0.85,
    });
  }

  // Pinpoint: a click on a whole block. Its text as read, without Markdown's marks, like a selection's.
  pin(b, at, cx) {
    const mark = b.kind === "image" ? 0 : (b.text.match(/^\s*(#{1,6}|[-*+]|\d+[.)]|>)\s+/)?.[0].length ?? 0);
    const text =
      b.kind === "image"
        ? b.image.alt || b.image.src
        : b.text
            .split("\n")
            .filter((l) => !/^\s*(```|~~~)/.test(l) && !/^\s*\|?\s*:?-{3,}/.test(l))
            .map((l) =>
              l
                .replace(/^\s*(#{1,6}|[-*+]|\d+[.)]|>+)\s+/, "")
                .replace(/^\[[ xX]\]\s+/, "")
                .replace(/(\*\*|__|`)/g, ""),
            )
            .join("\n")
            .trim();
    this.select({ text, range: { start: mark, end: b.text.length }, position: at }, b, cx);
  }

  // A selection settled (drag, double or triple click): Redline marks it at once, the other modes open the popup there.
  select(sel, b, cx) {
    if (!sel?.range || !sel.text.trim()) return;
    const range = { start: b.start + sel.range.start, end: b.start + sel.range.end },
      line = (o) => this.doc.text.slice(0, o).split("\n").length;
    const [l0, l1] = [line(range.start), line(range.end)],
      where = [this.item.target, l0 === l1 ? `line ${l0}` : `lines ${l0}-${l1}`].filter(Boolean).join(", ");
    const ask = {
      review: this.item.id,
      text: sel.text,
      src: this.doc.text.slice(range.start, range.end),
      range,
      port: this.item.port,
      mode: this.item.mode,
      target: this.item.target ?? null,
      source: where,
    };
    const { mode } = this.modes;
    if (mode === "redline") {
      addNote(ask.review, { type: "DELETION", originalText: ask.text, source: ask.src, start: ask.range.start, end: ask.range.end });
      cx.notify();
      return;
    }
    openNote(ask, mode, sel.position ? { point: sel.position } : { at: this.pointer });
  }

  send(decision, cx) {
    if (this.busy || !this.doc || this.closed) return;
    const discard = decision === "approve-discard",
      notes = discard ? [] : this.notes,
      images = discard ? [] : this.attached,
      answers = discard ? [] : this.answerList(),
      edit = discard && !this.edit?.path ? null : this.edit;
    if (discard) decision = "approve";
    if (decision === "changes" && !notes.length && !images.length && !answers.length && !edit) {
      this.error = "Add a note or a comment first.";
      cx.notify();
      return;
    }
    this.busy = decision;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const out = await exportFeedback(this.item, this.doc, "", notes, images, answers, edit);
        const result = await decide(this.item, this.doc, decision, out);
        this.busy = null;
        if (result === "stale") {
          this.revised = true;
          this.doc = null;
          this.load(cx);
          return;
        }
        this.notes = [];
        this.attached = [];
        this.clearAnswers();
        this.edit = null;
        clearThread(this.item.id);
        notify({
          title: result === "decided" ? "Already decided" : decision === "approve" ? "Approved" : "Changes requested",
          body: this.item.title,
          level: result === "decided" ? "warning" : "success",
          timeout: 3000,
        });
        this.onDone(cx);
      } catch (e) {
        this.busy = null;
        this.error = `Couldn't send: ${e?.message ?? e}`;
        cx.notify();
      }
    });
  }

  // The copy's timer (never while drawing): commands from popups, questions to run, the edit another copy made,
  // answer fields left.
  tick(cx) {
    if (!this.doc || this.closed) return;
    this.follow(cx);
    ask(this.item, cx);
    const want = this.edit?.base === this.doc.original ? this.edit.text : this.doc.original;
    if (!this.editing && this.doc.text !== want) this.apply(want, cx);
    for (const f of this.spentFields ?? []) f.release();
    this.spentFields = [];
  }

  // Close: a document review is closed without an answer (asked first when notes would be lost); a plan has no such
  // way, so its pane just goes and the plan keeps waiting.
  close(cx) {
    if (this.item.mode === "plan" || !this.doc || this.closed) return this.onBack?.(cx);
    const n = this.notes.length + this.attached.length + this.answerList().length + (this.edit && !this.edit.path ? 1 : 0);
    if (n)
      return openNote(
        {
          review: this.item.id,
          items: [{ icon: "x", text: `Close, discard ${n} unsent`, sub: "The agent is told the review was closed", action: "dismiss", color: "ansi1" }],
        },
        "decide",
        { at: this.pointer },
      );
    this.dismiss(cx);
  }

  dismiss(cx) {
    if (this.busy) return;
    this.busy = "close";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await dismiss(this.item, this.doc);
        this.notes = [];
        this.attached = [];
        this.clearAnswers();
        this.edit = null;
        clearThread(this.item.id);
        this.busy = null;
        this.onDone(cx);
      } catch (e) {
        this.busy = null;
        this.error = `Couldn't close: ${e?.message ?? e}`;
        cx.notify();
      }
    });
  }

  // What another place asked of this review (a popup's menu, the comment's Ask AI): done once, by one reader.
  follow(cx) {
    const c = shared(CMD),
      side = shared(SIDE),
      id = this.item.id,
      done = (globalThis.readerCommands ??= new Set());
    if (side?.review === id && side.at > this.born && side.at !== this.sideAt) {
      this.sideAt = side.at;
      this.side = side.tab;
    }
    if (c?.review !== id || c.at <= this.born || done.has(c.at)) return;
    done.add(c.at);
    const n = this.notes.length + this.attached.length + this.answerList().length + (this.edit && !this.edit.path ? 1 : 0);
    if (c.action === "approve-discard")
      return openNote(
        {
          review: id,
          items: [{ icon: "check", text: `Discard ${n} and approve`, sub: "The annotations are not sent", action: "approve-discard-yes", color: "ansi1" }],
        },
        "decide",
        { at: this.pointer },
      );
    if (c.action === "dismiss") return this.dismiss(cx);
    this.send({ send: "changes", "approve-discard-yes": "approve-discard" }[c.action] ?? c.action, cx);
  }

  // The document column's width, from the reader's own (on its root): less the outline and the tabs beside it.
  get docWidth() {
    const full = this.full || 480,
      focus = this.view.focus,
      side = this.split && this.side && !focus ? (this.wide ? 340 : 320) : 0;
    return full - side - (this.wide && !focus && this.parts.some((b) => b.kind === "heading") ? 220 : 0);
  }

  // Room for the tabs beside the document: the window, or a panel at least 760 px wide.
  get split() {
    return this.wide || (this.full ?? 0) >= 760;
  }

  // The decision button: Approve ▾ with nothing to say, Send Feedback ▾ once there are notes; its menu as Plannotator's.
  decision(t) {
    const n = this.notes.length + this.attached.length + this.answerList().length + (this.edit ? 1 : 0),
      approvable = this.doc?.gate !== false,
      plan = this.item.mode === "plan";
    const good = !n && approvable,
      label = good ? "Approve" : "Send Feedback",
      action = good ? "approve" : "changes",
      many = `${n} annotation${n > 1 ? "s" : ""}`;
    const items = n
      ? [
          { icon: "send", text: "Send with a note…", sub: `Add an overall note on top of your ${many}`, note: true, action: "changes" },
          ...(approvable
            ? [
                {
                  icon: "check",
                  text: "Approve with notes",
                  sub: `Approve; your ${many} ride along as non-blocking guidance`,
                  action: "approve",
                  color: "done",
                },
                {
                  icon: "check",
                  text: `Approve, discard ${many}…`,
                  sub: "Asks to confirm: the annotations are not sent",
                  action: "approve-discard",
                  color: "ansi1",
                },
              ]
            : []),
        ]
      : [
          ...(approvable
            ? [{ icon: "check", text: "Approve with a note…", sub: "Approve and send a short note with it", note: true, action: "approve", color: "done" }]
            : []),
          {
            icon: "send",
            text: plan ? "Request changes…" : "Send feedback…",
            sub: "Write overall feedback, sent as a change request",
            note: true,
            action: "changes",
          },
        ];
    const busy = Boolean(this.busy);
    return stop(
      h_flex()
        .id("rd-decide")
        .flex_none()
        .h(HEIGHT.md)
        .rounded(RADIUS.control)
        .overflow_hidden()
        .bg(good ? t.done : t.accent)
        .text_color(t.accent_foreground)
        .text_size(TEXT.body)
        .font_semibold()
        .when(busy, (el) => el.opacity(0.6))
        .child(
          h_flex()
            .id("rd-decide-main")
            .h_full()
            .px(11)
            .gap(6)
            .items_center()
            .when(!busy, (el) =>
              el
                .cursor_pointer()
                .hover((s) => s.opacity(0.88))
                .on_click((_e, cx) => this.send(action, cx)),
            )
            .child(icon(good ? "check" : "send"))
            .child(busy ? "Sending…" : label),
        )
        .child(
          h_flex()
            .id("rd-decide-more")
            .h_full()
            .px(7)
            .items_center()
            .border_l(1)
            .border_color(tint(t.background, 0.25))
            .when(!busy, (el) =>
              anchor(stop(el.cursor_pointer().hover((s) => s.opacity(0.88))), "rd-decide").on_click((_e, cx) => {
                cx.stop_propagation();
                openNote({ review: this.item.id, items }, "decide", { key: "rd-decide" });
              }),
            )
            .child(icon("chevron-down")),
        ),
    );
  }

  // ---- drawing

  get modes() {
    return { input: "select", mode: "markup", ...(shared(MODES) ?? {}) };
  }
  setMode(key, value) {
    setShared(MODES, { ...this.modes, [key]: value });
  }

  // Plannotator's toolbar: icons, the chosen one with its word too. One line at any width.
  toolbar(t) {
    const words = this.docWidth >= 380,
      group = () => h_flex().flex_none().gap(2).p(2).rounded(RADIUS.menu).border_1().border_color(t.border).bg(t.surface);
    // The chosen tool shows its word too (when there is room): a kit button in the pressed look, else an icon button.
    const pick = (id, name, tip, key, value, word) => {
      const on = this.modes[key] === value,
        act = () => this.setMode(key, value);
      return on && words
        ? button(id, word, act, { kind: "ghost", icon: name, tip }).bg(t.selected).text_color(t.foreground)
        : iconButton(id, name, tip, act, { on });
    };
    return h_flex()
      .id("rd-tools")
      .flex_none()
      .px(this.wide ? 20 : 12)
      .py(8)
      .gap(8)
      .items_center()
      .overflow_hidden()
      .on_mouse_down("left", (e) => {
        this.pointer = e.position;
      })
      .child(
        group()
          .child(pick("rd-in-select", "text-cursor-input", "Select text", "input", "select", "Select"))
          .child(pick("rd-in-pin", "crosshair", "Pinpoint: click a whole block", "input", "pinpoint", "Pinpoint")),
      )
      .child(
        group()
          .child(pick("rd-m-markup", "pencil", "Markup: pick what to do with the selection", "mode", "markup", "Markup"))
          .child(pick("rd-m-comment", "message-square", "Comment right away", "mode", "comment", "Comment"))
          .child(pick("rd-m-redline", "strikethrough", "Redline: mark for removal", "mode", "redline", "Redline"))
          .child(pick("rd-m-label", "tag", "Quick label", "mode", "label", "Label")),
      )
      .when(this.previous != null && this.docWidth >= 560, (el) => el.child(this.sinceLast(t)))
      .child(div().flex_1())
      .when(Boolean(this.questions?.length) && this.docWidth >= 480, (el) => el.child(this.progress(t)))
      .child(
        h_flex()
          .flex_none()
          .gap(2)
          .child(
            iconButton("rd-images", "image", "Attach pictures", () => openNote({ review: this.item.id }, "attach", { key: "rd-images" }), {
              on: this.attached.length > 0,
              popover: "rd-images",
            }),
          )
          .child(
            iconButton("rd-global", "globe", "Global comment", () => openNote({ review: this.item.id }, "global", { key: "rd-global" }), {
              popover: "rd-global",
            }),
          )
          .child(iconButton("rd-copy", "copy", "Copy the document", () => this.copy())),
      );
  }

  picture(t, b, k) {
    const got = this.images[b.image.src],
      max = Math.max(120, Math.min(this.wide ? 820 : 9999, this.docWidth - (this.wide ? 80 : 40)));
    if (!got || got.error)
      return div()
        .id(`rd-img-${k}`)
        .h(120)
        .flex()
        .items_center()
        .justify_center()
        .rounded(8)
        .border_1()
        .border_color(t.border)
        .bg(t.surface)
        .px(12)
        .text_size(TEXT.body)
        .text_color(t.dim)
        .whitespace_normal()
        .text_center()
        .child(got?.error ? `${b.image.alt || "Picture"}: ${got.error}` : "Loading picture…");
    const w = Math.min(max, got.width),
      h = Math.round((w * got.height) / got.width);
    return v_flex()
      .id(`rd-img-${k}`)
      .gap(4)
      .child(
        div()
          .id(`rd-img-open-${k}`)
          .rounded(8)
          .overflow_hidden()
          .border_1()
          .border_color(t.border)
          .w(w)
          .h(h)
          .cursor_pointer()
          .on_click(() =>
            openOverlay({
              kind: "window",
              key: "plan-picture",
              mod: "agent-history",
              props: { view: "picture", path: got.path, width: got.width, height: got.height, alt: b.image.alt },
              width: 0.9,
              height: 0.9,
            }),
          )
          .child(image(got.path).w(w).h(h)),
      )
      .when(Boolean(b.image.alt), (el) => el.child(div().text_size(TEXT.body).text_color(t.dim).child(b.image.alt)));
  }

  block(t, b, k) {
    const prev = this.parts[k - 1];
    const top = !k ? 4 : b.kind === "heading" ? (b.level <= 2 ? 22 : 16) : b.kind === "item" && prev?.kind === "item" ? 2 : prev?.kind === "heading" ? 6 : 12;
    const pinning = this.modes.input === "pinpoint",
      hot = pinning && this.hovered === k;
    const z = () => settings().zoom || 1;
    const wrap = (el) =>
      div()
        .id(`rd-b-${k}`)
        .flex_shrink_0()
        .px(this.wide ? 40 : 20)
        .pt(pinning ? Math.max(top, 4) + 16 : top)
        .when(this.wide && !this.view.wide, (x) => x.max_w(872))
        .on_mouse_up("left", (e) => {
          this.pointer = { x: e.position.x / z(), y: e.position.y / z() };
        })
        .child(
          !pinning
            ? el
            : div()
                .id(`rd-pin-${k}`)
                .relative()
                .mx(-6)
                .px(5)
                .py(2)
                .rounded(6)
                .border_1()
                .cursor_pointer()
                .border_color(hot ? t.accent : tint(t.background, 0))
                .when(hot, (x) => x.bg(tint(t.accent, 0.08)))
                .on_hover((on, cx) => {
                  if (on) this.hovered = k;
                  else if (this.hovered === k) this.hovered = null;
                  cx.notify();
                })
                .on_mouse_down("left", () => {
                  this.pressed = k;
                })
                .on_mouse_up("left", (e, cx) => {
                  if (this.pressed !== k) return;
                  this.pressed = null;
                  this.pin(b, { x: e.position.x / z(), y: e.position.y / z() }, cx);
                })
                .child(el)
                .when(hot, (x) =>
                  x.child(
                    div()
                      .absolute()
                      .top(-20)
                      .left(5)
                      .child(pill(blockLabel(b, 28), "accent")),
                  ),
                ),
        );
    if (b.kind === "image") return wrap(this.picture(t, b, k));
    const q = b.kind === "question" && (this.questions ?? []).find((x) => x.line > b.line && x.line <= b.endLine);
    if (q) return wrap(this.form(t, q));
    const end = b.end;
    let view = TextView.markdown(`rd-md-${this.item.id}-${k}`, b.text)
      .selectable(!pinning)
      .on_selection_change((sel, cx) => this.select(sel, b, cx));
    const mark = (a, z, color) => {
      if (z > b.start && a < end) view = view.highlight_range(Math.max(a, b.start) - b.start, Math.min(z, end) - b.start, color);
    };
    for (const n of this.notes) mark(n.start, n.end, n.type === "DELETION" ? tint(t.ansi1 ?? t.blocked, 0.25) : tint(t.accent, 0.25));
    return wrap(div().font_family(PROSE).text_size(14.5).line_height(1.6).child(view));
  }

  // A `:::question` block as a form, as Plannotator draws it: the choices to pick, or a field; a note under it.
  form(t, q) {
    const a = this.answers[q.key] ?? {},
      multi = q.kind === "multi",
      picked = new Set(a.selected ?? []);
    const field = (id, value, placeholder, onMake) =>
      stop(
        div()
          .id(id)
          .px(10)
          .py(7)
          .rounded(RADIUS.control)
          .border_1()
          .border_color(this.fields?.[id] ? t.accent : t.input)
          .bg(t.surface)
          .cursor_text()
          .text_size(TEXT.title)
          .when(Boolean(this.fields?.[id]), (el) => el.child(Textarea.new(this.fields[id]).w_full().text_color(t.foreground)))
          .when(!this.fields?.[id], (el) =>
            el
              .text_color(value ? t.foreground : t.dim)
              .on_click((_e, cx) => {
                onMake();
                cx.notify();
              })
              .child(value || placeholder),
          ),
      );
    const make = (id, value, placeholder, save) => () => {
      this.fields ??= {};
      if (this.fields[id]) return this.fields[id].focus();
      const st = (this.fields[id] = TextareaState.new({ placeholder, value: value ?? "" }));
      st.set_auto_grow(1, 6);
      st.on("change", () => save(st.value()));
      st.on("blur", (_e, cx) => {
        if (this.fields[id] === st) {
          delete this.fields[id];
          (this.spentFields ??= []).push(st);
          cx.notify();
        }
      });
      st.focus();
    };
    return v_flex()
      .id(`rd-q-${q.key}`)
      .p(14)
      .gap(8)
      .rounded(10)
      .border_1()
      .border_color(this.answered(q) ? tint(t.accent, 0.53) : t.input)
      .bg(t.surface)
      .font_family(PROSE)
      .child(div().text_size(15).font_semibold().whitespace_normal().child(q.prompt))
      .when(Boolean(q.context?.trim()), (el) =>
        el.child(
          div()
            .text_size(13)
            .text_color(t.muted)
            .child(TextView.markdown(`rd-qc-${q.key}`, q.context)),
        ),
      )
      .when(q.kind !== "text", (el) =>
        el.child(
          v_flex()
            .gap(4)
            .children(
              q.choices.map((c, i) => {
                const on = picked.has(c.label) || c.settled;
                return h_flex()
                  .id(`rd-qo-${q.key}-${i}`)
                  .px(10)
                  .py(8)
                  .gap(10)
                  .items_start()
                  .rounded(8)
                  .border_1()
                  .border_color(on ? t.accent : tint(t.background, 0))
                  .when(on, (x) => x.bg(tint(t.accent, 0.1)))
                  .when(!c.settled, (x) =>
                    x
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => {
                        const next = multi
                          ? picked.has(c.label)
                            ? [...picked].filter((l) => l !== c.label)
                            : [...picked, c.label]
                          : picked.has(c.label)
                            ? []
                            : [c.label];
                        this.setAnswer(q.key, { selected: next });
                        cx.notify();
                      }),
                  )
                  .child(
                    div()
                      .mt(3)
                      .size(15)
                      .flex_none()
                      .rounded(multi ? 4 : 8)
                      .border_1()
                      .border_color(on ? t.accent : t.input)
                      .when(on, (x) => x.bg(t.accent))
                      .when(on, (x) =>
                        x
                          .flex()
                          .items_center()
                          .justify_center()
                          .child(icon("check", { size: ICON.sm, color: t.accent_foreground })),
                      ),
                  )
                  .child(
                    v_flex()
                      .flex_1()
                      .min_w(0)
                      .gap(1)
                      .child(
                        h_flex()
                          .gap(8)
                          .items_center()
                          .child(div().text_size(14).whitespace_normal().child(c.label))
                          .when(c.recommended, (x) => x.child(pill("recommended", "done")))
                          .when(c.settled, (x) => x.child(div().text_size(TEXT.meta).text_color(t.dim).child("decided"))),
                      )
                      .when(Boolean(c.description), (x) => x.child(div().text_size(12.5).text_color(t.dim).whitespace_normal().child(c.description))),
                  );
              }),
            ),
        ),
      )
      .when(q.kind === "text", (el) =>
        el.child(
          field(
            `a-${q.key}`,
            a.text,
            "Your answer…",
            make(`a-${q.key}`, a.text, "Your answer…", (v) => this.setAnswer(q.key, { text: v })),
          ),
        ),
      )
      .child(
        field(
          `n-${q.key}`,
          a.note,
          "Comment on the answer (optional)…",
          make(`n-${q.key}`, a.note, "Comment on the answer (optional)…", (v) => this.setAnswer(q.key, { note: v })),
        ),
      );
  }

  // "+18 / −4 since last review", in the toolbar when there is an earlier version; a click shows the changes.
  sinceLast(t) {
    const d = memoDiff(this.previous, this.doc.original),
      add = d.filter((x) => x.kind === "add").length,
      del = d.filter((x) => x.kind === "del").length;
    return h_flex()
      .id("rd-since")
      .flex_none()
      .h(HEIGHT.sm)
      .px(8)
      .gap(4)
      .items_center()
      .rounded(RADIUS.control)
      .cursor_pointer()
      .bg(t.surface)
      .text_size(TEXT.meta)
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.changes = this.changes === "version" ? false : "version";
        cx.notify();
      })
      .child(div().text_color(t.done).child(`+${add}`))
      .child(div().text_color(t.dim).child("/"))
      .child(
        div()
          .text_color(t.ansi1 ?? t.blocked)
          .child(`−${del}`),
      )
      .child(div().text_color(t.dim).child("since last review"));
  }

  // "2/3 answered", in the toolbar of a document with questions.
  progress(t) {
    const qs = this.questions ?? [],
      done = qs.filter((q) => this.answered(q)).length,
      all = done === qs.length;
    return h_flex()
      .id("rd-progress")
      .flex_none()
      .child(
        h_flex()
          .h(HEIGHT.sm)
          .px(10)
          .gap(6)
          .items_center()
          .rounded(HEIGHT.sm / 2)
          .border_1()
          .border_color(t.border)
          .text_size(TEXT.body)
          .child(
            div()
              .size(12)
              .rounded(6)
              .border_2()
              .border_color(all ? t.done : t.dim)
              .when(all, (x) => x.bg(t.done)),
          )
          .child(div().text_color(t.foreground).child(`${done}/${qs.length}`))
          .child(div().text_color(t.dim).child("answered")),
      );
  }

  // Changes shown in place of the document: since the last version (±), or the person's edit (its card's Diff).
  get diff() {
    const pair =
      this.changes === "edit" && this.edit
        ? [this.edit.base, this.edit.text]
        : this.changes && this.previous != null
          ? [this.previous, this.doc.original]
          : null;
    return pair && memoDiff(pair[0], pair[1]);
  }

  diffView(t) {
    const color = { add: tint(t.done, 0.15), del: tint(t.blocked, 0.15) },
      sign = { add: "+", del: "−", same: " " };
    return v_flex()
      .px(this.wide ? 40 : 20)
      .py(12)
      .font_family(mono())
      .text_size(12.5)
      .child(
        div()
          .pb(8)
          .text_size(TEXT.body)
          .text_color(t.dim)
          .font_family(PROSE)
          .child(this.changes === "edit" ? "Your edit" : "Changes since the last version"),
      )
      .children(
        this.diff.map((d, i) =>
          h_flex()
            .id(`rd-diff-${i}`)
            .flex_shrink_0()
            .when(d.kind !== "same", (el) => el.bg(color[d.kind]))
            .child(
              div()
                .w(16)
                .flex_none()
                .text_color(d.kind === "add" ? t.done : d.kind === "del" ? t.blocked : t.dim)
                .child(sign[d.kind]),
            )
            .child(
              div()
                .flex_1()
                .min_w(0)
                .whitespace_normal()
                .text_color(d.kind === "same" ? t.muted : t.foreground)
                .child(d.text || " "),
            ),
        ),
      );
  }

  // The scrolled area's children: the blocks themselves, so the outline can scroll to one.
  document(t) {
    if (this.closed)
      return [
        div()
          .pt(18)
          .child(empty({ icon: "circle-check", title: "This review is closed.", text: "It was decided elsewhere, or the agent stopped waiting." })),
      ];
    if (!this.doc)
      return [
        div()
          .pt(18)
          .child(this.error ? failure(this.error, { retry: () => this.browser(), retryLabel: "Open in browser" }) : loading("Loading…")),
      ];
    if (this.diff) return [this.diffView(t)];
    return this.parts.map((b, k) => this.block(t, b, k));
  }

  // ---- the Annotations and AI tabs

  card(t, n, i) {
    const kind =
      n.type === "GLOBAL_COMMENT"
        ? ["Global", t.ansi5 ?? t.accent]
        : n.type === "DELETION"
          ? ["Delete", t.ansi1 ?? t.blocked]
          : n.isQuickLabel
            ? ["Label", t.ansi3 ?? t.blocked]
            : ["Comment", t.ansi3 ?? t.blocked];
    const at = n.type === "GLOBAL_COMMENT" ? -1 : this.parts.findIndex((b) => n.start >= b.start && n.start <= b.end);
    return v_flex()
      .id(`rd-card-${i}`)
      .flex_shrink_0()
      .mx(10)
      .p(10)
      .gap(4)
      .rounded(9)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .font_family(PROSE)
      .text_size(13)
      .when(at >= 0, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.border_color(t.input))
          .on_click((_e, cx) => {
            this.changes = false;
            if (!this.split) this.side = null;
            this.scroll.scroll_to_item(at);
            cx.notify();
          }),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(div().text_size(TEXT.body).font_semibold().text_color(kind[1]).child(kind[0]))
          .child(div().flex_1())
          .child(
            iconButton(
              `rd-card-x-${i}`,
              "x",
              "Drop this note",
              (_e, cx) => {
                this.notes = this.notes.filter((_, j) => j !== i);
                cx.notify();
              },
              { size: "sm" },
            ),
          ),
      )
      .when(n.type !== "GLOBAL_COMMENT", (el) =>
        el.child(
          div()
            .text_size(TEXT.body)
            .text_color(t.dim)
            .child(`“${short(n.originalText, 120)}”`),
        ),
      )
      .when(Boolean(n.text), (el) => el.child(div().whitespace_normal().child(n.text)))
      .when(Boolean(n.images?.length), (el) =>
        el.child(
          h_flex()
            .gap(5)
            .items_center()
            .text_size(TEXT.body)
            .text_color(t.dim)
            .child(icon("image", { size: ICON.sm }))
            .child(n.images.map((x) => x.name).join(", ")),
        ),
      );
  }

  // The person's edit as Plannotator shows it: where, +added / −removed, Diff, and what happens with it.
  editCard(t) {
    const e = this.edit,
      d = memoDiff(e.base, e.text),
      add = d.filter((x) => x.kind === "add").length,
      del = d.filter((x) => x.kind === "del").length;
    return v_flex()
      .id("rd-edits")
      .flex_shrink_0()
      .mx(10)
      .p(10)
      .gap(4)
      .rounded(9)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .font_family(PROSE)
      .text_size(13)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().text_size(TEXT.body).font_semibold().text_color(t.accent).child("Edits"))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(TEXT.body)
              .text_color(t.dim)
              .child(e.path ?? "this document"),
          )
          .child(div().text_size(TEXT.body).text_color(t.done).child(`+${add}`))
          .child(
            div()
              .text_size(TEXT.body)
              .text_color(t.ansi1 ?? t.blocked)
              .child(`−${del}`),
          )
          .child(
            button(
              "rd-edits-diff",
              "Diff",
              (_e, cx) => {
                this.changes = this.changes === "edit" ? false : "edit";
                if (!this.split) this.side = null;
                cx.notify();
              },
              { kind: "ghost", size: "sm" },
            ).when(this.changes === "edit", (x) => x.bg(t.selected).text_color(t.foreground)),
          )
          .child(
            iconButton(
              "rd-edits-x",
              "x",
              e.path ? "Forget the edit (the file stays as saved)" : "Drop the edit",
              (_e, cx) => {
                this.edit = null;
                if (!e.path) this.apply(e.base, cx);
                cx.notify();
              },
              { size: "sm" },
            ),
          ),
      )
      .child(
        div()
          .text_size(TEXT.body)
          .text_color(t.dim)
          .child(e.path ? "Saved to disk; sent with feedback as context." : "Sent to the agent as the exact changes to make."),
      );
  }

  notesTab(t) {
    const notes = this.notes;
    if (!notes.length && !this.edit && !this.attached.length && !(this.questions ?? []).some((q) => this.answered(q)))
      return v_flex()
        .flex_1()
        .pt(26)
        .child(empty({ icon: "message-square", title: "No annotations yet", text: "Select text to annotate" }));
    return v_flex()
      .id("rd-cards")
      .flex_1()
      .min_h(0)
      .overflow_y_scroll()
      .py(10)
      .gap(8)
      .when(Boolean(this.edit), (el) => el.child(this.editCard(t)))
      .children(notes.map((n, i) => this.card(t, n, i)))
      .children(
        (this.questions ?? [])
          .filter((q) => this.answered(q))
          .map((q) => {
            const a = this.answers[q.key],
              at = this.parts.findIndex((b) => b.kind === "question" && q.line > b.line && q.line <= b.endLine);
            return v_flex()
              .id(`rd-ans-card-${q.key}`)
              .flex_shrink_0()
              .mx(10)
              .p(10)
              .gap(4)
              .rounded(9)
              .border_1()
              .border_color(t.border)
              .bg(t.surface)
              .font_family(PROSE)
              .text_size(13)
              .cursor_pointer()
              .hover((s) => s.border_color(t.input))
              .on_click((_e, cx) => {
                if (!this.split) this.side = null;
                if (at >= 0) this.scroll.scroll_to_item(at);
                cx.notify();
              })
              .child(div().text_size(TEXT.body).font_semibold().text_color(t.accent).child("Answer"))
              .child(div().text_size(TEXT.body).text_color(t.dim).child(q.prompt))
              .child(
                div()
                  .whitespace_normal()
                  .child([...(a.selected ?? []), a.text?.trim()].filter(Boolean).join(", ")),
              )
              .when(Boolean(a.note?.trim()), (el) => el.child(div().text_size(TEXT.body).text_color(t.muted).child(`Note: ${a.note.trim()}`)));
          }),
      )
      .when(this.attached.length > 0, (el) =>
        el.child(
          v_flex()
            .mx(10)
            .p(10)
            .gap(6)
            .rounded(9)
            .border_1()
            .border_color(t.border)
            .bg(t.surface)
            .text_size(TEXT.body)
            .child(div().text_size(TEXT.body).font_semibold().text_color(t.muted).child("Images"))
            .children(
              this.attached.map((a, i) =>
                h_flex()
                  .id(`rd-att-${i}`)
                  .gap(6)
                  .items_center()
                  .child(icon("image", { color: t.muted }))
                  .child(div().flex_1().min_w(0).truncate().child(a.name))
                  .child(
                    iconButton(
                      `rd-att-x-${i}`,
                      "x",
                      "Remove",
                      (_e, cx) => {
                        this.attached = this.attached.filter((_, j) => j !== i);
                        cx.notify();
                      },
                      { size: "sm" },
                    ),
                  ),
              ),
            ),
        ),
      );
  }

  // Questions and answers; the field at the bottom asks about the whole document.
  aiTab(t, cx) {
    const list = thread(this.item.id);
    const field = stop(
      div()
        .id("rd-ai-field")
        .mx(10)
        .mb(10)
        .px(10)
        .py(8)
        .rounded(RADIUS.control)
        .border_1()
        .border_color(this.aiInput ? t.accent : t.input)
        .bg(t.surface)
        .cursor_text()
        .when(Boolean(this.aiInput), (el) => el.child(Textarea.new(this.aiInput).w_full().text_size(TEXT.title).text_color(t.foreground)))
        .when(!this.aiInput, (el) =>
          el
            .text_size(TEXT.title)
            .text_color(t.dim)
            .on_click((_e, cx) => {
              this.askField();
              cx.notify();
            })
            .child("Ask about this document…"),
        ),
    );
    return v_flex()
      .flex_1()
      .min_h(0)
      .child(
        list.length
          ? v_flex()
              .id("rd-thread")
              .flex_1()
              .min_h(0)
              .overflow_y_scroll()
              .py(10)
              .gap(12)
              .children(
                list.map((q, i) =>
                  v_flex()
                    .id(`rd-q-${i}`)
                    .flex_shrink_0()
                    .mx(12)
                    .gap(6)
                    .font_family(PROSE)
                    .text_size(13)
                    .when(Boolean(q.scope), (el) =>
                      el.child(
                        v_flex()
                          .gap(3)
                          .child(div().text_size(TEXT.meta).font_semibold().text_color(t.accent).child("SELECTION"))
                          .child(div().pl(8).border_l_2().border_color(t.border).text_size(TEXT.body).text_color(t.dim).child(short(q.scope.text, 160))),
                      ),
                    )
                    .child(div().whitespace_normal().font_medium().child(q.question))
                    .child(
                      q.state === "asking"
                        ? div().text_color(t.dim).child("Thinking…")
                        : q.error
                          ? div()
                              .p(8)
                              .rounded(8)
                              .border_1()
                              .border_color(t.border)
                              .whitespace_normal()
                              .text_color(t.ansi1 ?? t.blocked)
                              .child(q.error)
                          : TextView.markdown(`rd-ans-${q.id}`, q.answer ?? "").selectable(true),
                    ),
                ),
              )
          : v_flex()
              .flex_1()
              .pt(26)
              .child(
                empty({ icon: "sparkles", title: "No questions yet", text: "Select text and click Ask AI in its comment, or ask a general question below." }),
              ),
      )
      .child(
        v_flex()
          .flex_none()
          .pt(6)
          .gap(6)
          .border_t(1)
          .border_color(t.border)
          .child(
            h_flex()
              .px(12)
              .gap(6)
              .items_center()
              .text_size(TEXT.body)
              .text_color(t.dim)
              .child(icon("message-square", { size: ICON.sm }))
              .child(this.label ?? "AI"),
          )
          .child(field),
      );
  }

  askField() {
    if (this.aiInput) return this.aiInput.focus();
    this.aiInput = TextareaState.new({ placeholder: "Ask about this document…  ⌘↵ asks" });
    this.aiInput.set_auto_grow(1, 5);
    this.aiInput.on("submit", (_e, cx) => {
      const text = this.aiInput.value().trim();
      if (!text) return;
      addQuestion(this.item.id, text);
      this.aiInput.set_value("");
      cx.notify();
    });
    this.aiInput.focus();
  }

  sidePanel(t, cx) {
    const notes = this.notes.length + (this.questions ?? []).filter((q) => this.answered(q)).length,
      asked = thread(this.item.id).length;
    return v_flex()
      .id("rd-side")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .child(
        h_flex()
          .flex_none()
          .px(10)
          .py(8)
          .gap(4)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(
            segments(
              "rd-tab",
              [
                { value: "notes", label: "Annotations", count: notes || undefined },
                { value: "ai", label: "AI", icon: "sparkles", count: asked || undefined },
              ],
              this.side,
              (v, cx) => {
                this.side = v;
                cx.notify();
              },
            ),
          )
          .child(div().flex_1())
          .child(
            iconButton("rd-side-x", "x", this.split ? "Hide" : "Back to the document", (_e, cx) => {
              this.side = null;
              cx.notify();
            }),
          ),
      )
      .child(this.side === "ai" ? this.aiTab(t, cx) : this.notesTab(t));
  }

  // ---- frame

  outline(t) {
    return v_flex()
      .id("rd-outline")
      .w(220)
      .flex_none()
      .h_full()
      .overflow_y_scroll()
      .py(12)
      .px(8)
      .gap(1)
      .border_r(1)
      .border_color(t.border)
      .child(div().px(8).pb(6).text_size(TEXT.meta).font_medium().text_color(t.dim).child("OUTLINE"))
      .children(
        this.parts
          .map((b, k) => [b, k])
          .filter(([b]) => b.kind === "heading")
          .map(([b, k]) =>
            stop(
              div()
                .id(`rd-ol-${k}`)
                .pl(8 + (b.level - 1) * 10)
                .pr(6)
                .py(4)
                .rounded(RADIUS.control)
                .truncate()
                .cursor_pointer()
                .font_family(PROSE)
                .text_size(TEXT.title)
                .text_color(b.level === 1 ? t.foreground : t.muted)
                .hover((x) => x.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => {
                  this.changes = false;
                  this.scroll.scroll_to_item(k);
                  cx.notify();
                })
                .child(b.heading),
            ),
          ),
      );
  }

  // Wide, Focus, Edit and the changes since the last version, as icons; while editing, Cancel and Done.
  viewButtons(t) {
    const v = this.view;
    if (this.editing)
      return h_flex()
        .flex_none()
        .gap(6)
        .child(button("rd-edit-cancel", "Cancel", (_e, cx) => this.finishEdit(false, cx), { kind: "ghost" }))
        .child(button("rd-edit-done", this.filePath ? "Save" : "Done", (_e, cx) => this.finishEdit(true, cx), { kind: "primary" }));
    return h_flex()
      .flex_none()
      .gap(2)
      .pr(6)
      .mr(2)
      .border_r(1)
      .border_color(t.border)
      .when(this.wide, (el) =>
        el.child(
          iconButton("rd-v-wide", "move-horizontal", v.wide ? "Narrow the text" : "Wide: the text fills the window", () => this.setView("wide"), {
            on: v.wide,
          }),
        ),
      )
      .child(iconButton("rd-v-focus", "focus", v.focus ? "Leave Focus" : "Focus: only the text", () => this.setView("focus"), { on: v.focus }))
      .child(
        iconButton(
          "rd-v-edit",
          "pencil",
          this.filePath ? "Edit the file (saved to disk)" : "Edit the document (sent as an edit)",
          (_e, cx) => {
            this.changes = false;
            this.startEdit();
            cx.notify();
          },
          { on: Boolean(this.edit) },
        ),
      )
      .when(this.previous != null, (el) =>
        el.child(
          iconButton(
            "rd-changes-toggle",
            "git-compare",
            "Changes since the last version",
            (_e, cx) => {
              this.changes = this.changes === "version" ? false : "version";
              cx.notify();
            },
            { on: this.changes === "version" },
          ),
        ),
      );
  }

  sideButtons(t) {
    const n = this.notes.length,
      toggle = (id) => (_e, cx) => {
        this.side = this.side === id ? null : id;
        cx.notify();
      };
    return h_flex()
      .flex_none()
      .gap(2)
      .child(
        h_flex()
          .relative()
          .child(iconButton("rd-show-notes", "message-square", "Annotations", toggle("notes"), { on: this.side === "notes" }))
          .when(n > 0, (el) => el.child(div().absolute().top(-5).right(-5).child(count(n)))),
      )
      .child(iconButton("rd-show-ai", "sparkles", "AI", toggle("ai"), { on: this.side === "ai" }));
  }

  head(t, ready) {
    const it = this.item;
    return v_flex()
      .id("rd-head")
      .flex_none()
      .border_b(1)
      .border_color(t.border)
      .on_mouse_down("left", (e) => {
        this.pointer = e.position;
      })
      .child(
        h_flex()
          .px(8)
          .py(8)
          .gap(6)
          .items_center()
          .when(Boolean(this.onBack) && !this.wide && !this.pane, (el) =>
            el.child(iconButton("rd-back", "arrow-left", "Back to the Inbox", (_e, cx) => this.onBack(cx))),
          )
          .child(div().min_w(0).pl(4).truncate().text_size(14).font_semibold().child(it.title))
          .child(tag(it.tag, { mono: true }))
          .child(div().flex_1())
          .when(ready, (el) => el.child(this.viewButtons(t)))
          .when(this.wide && ready, (el) =>
            el
              // Only the window goes: the review keeps waiting (in its pane, or in Needs you).
              .when(Boolean(this.onBack), (x) =>
                x.child(iconButton("rd-hide", "minimize-2", "Hide the window: the review keeps waiting", (_e, cx) => this.onBack(cx))),
              )
              .child(
                button("rd-close", "Close", (_e, cx) => this.close(cx), {
                  kind: "ghost",
                  icon: "x",
                  tip: this.item.mode === "plan" ? "Hide: the plan keeps waiting" : "Close the review without an answer",
                }),
              )
              .child(this.decision(t)),
          )
          .when(ready && !this.view.focus, (el) => el.child(this.sideButtons(t)))
          .when(!this.wide && ready, (el) => el.child(iconButton("rd-expand", "maximize-2", "Open in a window", () => this.expand())))
          .child(iconButton("rd-browser", "external-link", "Open in the browser", () => this.browser())),
      )
      .when(Boolean(it.sub) && !this.wide, (el) =>
        el.child(div().px(16).pb(6).mt(-4).truncate().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(it.sub)),
      )
      .when(ready && !this.changes && !this.editing && !this.view.focus && !(this.side && !this.split), (el) => el.child(this.toolbar(t)));
  }

  // The narrow panel's bottom row: how many notes, Close and the decision.
  footer(t) {
    const n = this.notes.length;
    return v_flex()
      .flex_none()
      .px(12)
      .py(10)
      .gap(6)
      .border_t(1)
      .border_color(t.border)
      .when(Boolean(this.error), (el) => el.child(div().whitespace_normal().text_size(TEXT.body).text_color(t.blocked).child(this.error)))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(TEXT.body)
              .text_color(t.dim)
              .child(n ? `${n} note${n > 1 ? "s" : ""}` : ""),
          )
          .child(
            button("rd-close", this.busy === "close" ? "Closing…" : "Close", (_e, cx) => this.close(cx), {
              kind: "ghost",
              tip: this.item.mode === "plan" ? "Hide: the plan keeps waiting" : "Close the review without an answer",
            }),
          )
          .child(this.decision(t)),
      );
  }

  render(t, cx) {
    if (this.split && this.side === undefined) this.side = "notes";
    const ready = Boolean(this.doc) && !this.closed;
    const page = stop(
      div()
        .id("rd-page")
        .flex_1()
        .min_w(0)
        .min_h(0)
        .when(this.split, (el) => el.h_full())
        .relative()
        .child(
          this.editing
            ? div().id("rd-editor").absolute().inset_0().p(8).child(Editor.new(this.editing).size_full())
            : v_flex().id("rd-scroll").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).pb(24).children(this.document(t)),
        ),
    );
    const measure = (el) =>
      el.on_size_change((size, cx) => {
        const w = size.width / (settings().zoom || 1);
        if (Math.abs(w - this.full) > 4 || !this.full) {
          this.full = w;
          cx.notify();
        }
      });
    if (!this.split)
      return measure(v_flex().id("reader").size_full().min_h(0))
        .child(this.head(t, ready))
        .child(ready && this.side && !this.view.focus ? div().flex_1().min_h(0).child(this.sidePanel(t, cx)) : page)
        .when(ready, (el) => el.child(this.footer(t)));
    if (!this.wide)
      return measure(v_flex().id("reader").size_full().min_h(0))
        .child(this.head(t, ready))
        .child(
          h_flex()
            .flex_1()
            .min_h(0)
            .child(page)
            .when(ready && Boolean(this.side) && !this.view.focus, (el) =>
              el.child(div().w(320).flex_none().h_full().border_l(1).border_color(t.border).child(this.sidePanel(t, cx))),
            ),
        )
        .when(ready, (el) => el.child(this.footer(t)));
    return measure(v_flex().id("reader").size_full().min_h(0).bg(t.background).text_color(t.foreground))
      .child(this.head(t, ready))
      .when(Boolean(this.error) && ready, (el) =>
        el.child(div().px(16).py(6).whitespace_normal().text_size(TEXT.body).text_color(t.blocked).border_b(1).border_color(t.border).child(this.error)),
      )
      .child(
        h_flex()
          .flex_1()
          .min_h(0)
          .when(ready && !this.view.focus && this.parts.some((b) => b.kind === "heading"), (el) => el.child(this.outline(t)))
          .child(page)
          .when(ready && Boolean(this.side) && !this.view.focus, (el) =>
            el.child(div().w(340).flex_none().h_full().border_l(1).border_color(t.border).child(this.sidePanel(t, cx))),
          ),
      );
  }
}
