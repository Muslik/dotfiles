import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { exec, shared, setShared, props, closeOverlay, openOverlay, home } from "herdr";
import * as fs from "fs/promises";
import { addQuestion } from "./ai.js";

// The popups of the review reader, as in Plannotator. The reader puts what they are about in shared "reader.ask" and
// opens one there. Comment: a field, Ask AI (sends the field as a question to the AI tab) and Save. Markup: a small
// menu first (Comment, Delete, Label, Copy). Label: Plannotator's quick labels. Global: the same field for the whole
// document, then Add (or the decision it was opened for). Decide: the decision button's menu. Notes are saved straight
// into the review's drafts (shared "inbox.drafts"); what the reader must do is shared "reader.cmd".

export const ASK = "reader.ask", DRAFTS = "inbox.drafts", CMD = "reader.cmd", SIDE = "reader.side";
const ICONS = "mods/agent-history/icons";
const SIZE = { comment: [440, 214], global: [460, 214], markup: [384, 52], label: [300, 404], decide: [340, 0] };

// Plannotator's quick labels: the person's own from ~/.plannotator/config.json, else its defaults.
const FALLBACK = [["❓", "Clarify this"], ["🔍", "Verify this"], ["🔬", "Give me an example"], ["🔄", "Consider alternatives"], ["🚫", "Out of scope"], ["🧪", "Needs tests"], ["👍", "Looks good"]]
  .map(([emoji, text]) => ({ emoji, text }));
let labelsCache = null;
export async function quickLabels() {
  if (labelsCache) return labelsCache;
  const config = await fs.readFile(`${home()}/.plannotator/config.json`, "utf8").then(JSON.parse).catch(() => ({}));
  if (Array.isArray(config.quickLabels) && config.quickLabels.length) return (labelsCache = config.quickLabels);
  const src = await fs.readFile(`${home()}/.claude/plugins/marketplaces/plannotator/packages/ui/utils/quickLabels.ts`, "utf8").catch(() => "");
  const list = src.slice(src.indexOf("DEFAULT_QUICK_LABELS")).split("\n").map((l) => l.match(/emoji:\s*'([^']+)',\s*text:\s*'([^']+)'.*?(?:tip:\s*'((?:[^'\\]|\\.)*)')?\s*}/)).filter(Boolean)
    .map(([, emoji, text, tip]) => ({ emoji, text, ...(tip ? { tip } : {}) }));
  return (labelsCache = list.length ? list : FALLBACK);
}

export function addNote(review, note) {
  const all = { ...(shared(DRAFTS) ?? {}) };
  all[review] = [...(all[review] ?? []), note];
  setShared(DRAFTS, all);
}

// Open a popup at a window point: mode picks what it shows; ask says what it is about ({ review, text?, range?, … }).
export function openNote(ask, at, mode) {
  setShared(ASK, { ...ask, mode, at, when: Date.now() });
  const [width, height] = SIZE[mode];
  openOverlay({ kind: "popup", mod: "agent-history", props: { view: "note" }, at, width, height: height || 60 + 52 * (ask.items?.length ?? 1) });
}

// Tell the reader of a review to do something: "send" | "approve" | "approve-discard", or show a side tab.
export const command = (review, action) => setShared(CMD, { review, action, at: Date.now() });

export class NotePopup {
  constructor(cx) {
    this.ask = shared(ASK);
    this.labels = null;
    const m = this.ask?.mode;
    if (m === "comment" || m === "global") {
      this.state = TextareaState.new({ placeholder: m === "global" ? "Add a global comment…" : "Add a comment…" });
      this.state.set_auto_grow(3, 8);
      this.state.on("submit", (_e, cx) => this.save(cx));
      this.state.on("change", (_e, cx) => cx.notify());
      this.state.focus();
    }
    if (m === "label") cx.spawn(async (cx) => { this.labels = await quickLabels(); cx.notify(); });
  }

  close() { this.state?.release(); this.state = null; }
  done() { closeOverlay(props()?.overlay); }
  note(extra) { const a = this.ask; return { originalText: a.text, source: a.src, start: a.range.start, end: a.range.end, ...extra }; }
  get text() { return this.state?.value().trim() ?? ""; }

  save() {
    const a = this.ask, text = this.text;
    if (a.mode === "global") {
      if (text) addNote(a.review, { type: "GLOBAL_COMMENT", text });
      if (a.then) command(a.review, a.then);
      else if (!text) return;
      return this.done();
    }
    if (!text) return;
    addNote(a.review, this.note({ type: "COMMENT", text }));
    this.done();
  }

  // The field's text goes to the AI tab as a question about what was selected.
  askAI() {
    const a = this.ask, text = this.text;
    if (!text) return;
    addQuestion(a.review, text, a.mode === "comment" ? { text: a.text, source: a.source } : null);
    setShared(SIDE, { review: a.review, tab: "ai", at: Date.now() });
    this.done();
  }

  switchTo(mode) { this.done(); openNote(this.ask, this.ask.at, mode); }

  item(t, id, icon, text, onClick, { sub = null, color = null } = {}) {
    return h_flex().id(id).flex_none().px(10).py(sub ? 8 : 0).when(!sub, (el) => el.h(36)).gap(8).items_start().rounded(7).cursor_pointer().text_size(13)
      .hover((s) => s.bg(t.hover)).on_click(onClick)
      .when(Boolean(icon), (el) => el.child(svg(`${ICONS}/${icon}.svg`).size(15).mt(sub ? 2 : 10).flex_none().text_color(color ?? t.muted)))
      .child(v_flex().when(!sub, (el) => el.h(36).justify_center()).child(div().text_color(color ?? t.foreground).child(text))
        .when(Boolean(sub), (el) => el.child(div().text_size(11.5).text_color(t.dim).child(sub))));
  }

  button(t, id, text, primary, enabled, onClick) {
    return h_flex().id(id).h(30).px(12).gap(6).items_center().rounded(7).text_size(13).font_medium()
      .when(primary, (el) => el.bg(t.accent).text_color(t.accent_foreground)).when(!primary, (el) => el.text_color(t.muted))
      .when(!enabled, (el) => el.opacity(0.4)).when(enabled, (el) => el.cursor_pointer().hover((s) => primary ? s.opacity(0.88) : s.bg(t.hover).text_color(t.foreground)).on_click(onClick))
      .when(!primary, (el) => el.child(svg(`${ICONS}/sparkles.svg`).size(14))).child(text);
  }

  render(t, _cx) {
    const a = this.ask;
    if (!a?.review) return div();
    const shell = v_flex().id("note").size_full().bg(t.popover ?? t.raised).text_color(t.foreground).font_family("Geist");
    if (a.mode === "decide") return shell.p(4).gap(2).children(a.items.map((it, i) => this.item(t, `nt-d-${i}`, it.icon, it.text, () => {
      this.done();
      if (it.note) openNote({ review: a.review, then: it.action }, a.at, "global");
      else command(a.review, it.action);
    }, { sub: it.sub, color: it.color ? t[it.color] ?? it.color : null })));
    if (a.mode === "markup") return shell.child(h_flex().p(4).gap(2).items_center()
      .child(this.item(t, "nt-comment", "comment", "Comment", () => this.switchTo("comment")))
      .child(this.item(t, "nt-delete", "redline", "Delete", () => { addNote(a.review, this.note({ type: "DELETION" })); this.done(); }))
      .child(this.item(t, "nt-label", "label", "Label", () => this.switchTo("label")))
      .child(this.item(t, "nt-copy", "copy", "Copy", () => { exec("sh", ["-c", "printf %s \"$1\" | pbcopy", "sh", a.text]).catch(() => null); this.done(); })));
    if (a.mode === "label") return shell.p(4).gap(1).id("nt-labels").overflow_y_scroll()
      .children((this.labels ?? []).map((l, i) => this.item(t, `nt-l-${i}`, null, `${l.emoji}  ${l.text}`, () => {
        addNote(a.review, this.note({ type: "COMMENT", text: `${l.emoji} ${l.text}`, isQuickLabel: true, ...(l.tip ? { quickLabelTip: l.tip } : {}) }));
        this.done();
      })));
    const global = a.mode === "global", typed = Boolean(this.text);
    const verb = global ? ({ approve: "Approve", changes: "Request changes", send: "Send" }[a.then] ?? "Add") : "Save";
    return shell
      .child(h_flex().flex_none().h(40).pl(12).pr(4).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(global ? "Global Comment" : `“${a.text.replace(/\s+/g, " ").trim()}”`))
        .child(h_flex().id("nt-x").w(30).h(30).justify_center().items_center().rounded(7).cursor_pointer().text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.done()).child(svg(`${ICONS}/close.svg`).size(15))))
      .child(div().id("nt-field").flex_1().m(10).px(10).py(8).rounded(8).border_1().border_color(t.accent).bg(t.background).cursor_text()
        .child(Textarea.new(this.state).w_full().text_size(13.5).text_color(t.foreground)))
      .child(h_flex().flex_none().px(10).pb(10).gap(6).items_center().justify_end()
        .child(div().flex_1().text_size(11.5).text_color(t.dim).child("⌘↵"))
        .child(this.button(t, "nt-to-ai", "Ask AI", false, typed, () => this.askAI()))
        .child(this.button(t, "nt-save", verb, true, typed || (global && Boolean(a.then)), (_e, cx) => this.save(cx))));
  }
}
