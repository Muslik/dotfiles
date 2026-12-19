import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { exec, shared, setShared, props, closeOverlay, openOverlay, home } from "herdr";
import * as fs from "fs/promises";

// The note popup under the pointer, as in Plannotator: the reader puts what was selected in shared "reader.ask" and
// opens this as a popup there. Comment: a field and Save. Markup: a small menu first (Comment, Delete, Label, Copy).
// Label: Plannotator's quick labels. A note is saved straight into the review's drafts (shared "inbox.drafts").

export const ASK = "reader.ask", DRAFTS = "inbox.drafts";
const ICONS = "mods/agent-history/icons";
const SIZE = { comment: [420, 214], markup: [372, 52], label: [300, 404] };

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

// Open the popup for a selection { review, text, range } at a window point; mode picks what it shows.
export function openNote(ask, at, mode) {
  setShared(ASK, { ...ask, mode, at, when: Date.now() });
  const [width, height] = SIZE[mode];
  openOverlay({ kind: "popup", mod: "agent-history", props: { view: "note" }, at, width, height });
}

export class NotePopup {
  constructor(cx) {
    this.ask = shared(ASK);
    this.labels = null;
    if (this.ask?.mode === "comment") {
      this.state = TextareaState.new({ placeholder: "Add a comment…" });
      this.state.set_auto_grow(3, 8);
      this.state.on("submit", (_e, cx) => this.save(cx));
      this.state.focus();
    }
    if (this.ask?.mode === "label") cx.spawn(async (cx) => { this.labels = await quickLabels(); cx.notify(); });
  }

  close() { this.state?.release(); this.state = null; }
  done() { closeOverlay(props()?.overlay); }
  note(extra) { const a = this.ask; return { originalText: a.text, start: a.range.start, end: a.range.end, ...extra }; }

  save() {
    const text = this.state?.value().trim();
    if (!text) return;
    addNote(this.ask.review, this.note({ type: "COMMENT", text }));
    this.done();
  }

  // Markup's menu leads to another popup at the same spot.
  switchTo(mode) { this.done(); openNote(this.ask, this.ask.at, mode); }

  item(t, id, icon, text, onClick) {
    return h_flex().id(id).h(36).px(10).gap(7).flex_none().items_center().rounded(7).cursor_pointer().text_size(13).text_color(t.foreground)
      .hover((s) => s.bg(t.hover)).on_click(onClick)
      .when(Boolean(icon), (el) => el.child(svg(`${ICONS}/${icon}.svg`).size(15).flex_none().text_color(t.muted))).child(text);
  }

  render(t, _cx) {
    const a = this.ask;
    if (!a?.range) return div();
    const shell = v_flex().id("note").size_full().bg(t.popover ?? t.raised).text_color(t.foreground).font_family("Geist");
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
    return shell
      .child(h_flex().flex_none().h(40).pl(12).pr(4).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(`“${a.text.replace(/\s+/g, " ").trim()}”`))
        .child(h_flex().id("nt-x").w(30).h(30).justify_center().items_center().rounded(7).cursor_pointer().text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.done()).child(svg(`${ICONS}/close.svg`).size(15))))
      .child(div().id("nt-field").flex_1().m(10).px(10).py(8).rounded(8).border_1().border_color(t.accent).bg(t.background).cursor_text()
        .child(Textarea.new(this.state).w_full().text_size(13.5).text_color(t.foreground)))
      .child(h_flex().flex_none().px(10).pb(10).gap(8).items_center().justify_end()
        .child(div().flex_1().text_size(11.5).text_color(t.dim).child("⌘↵ saves"))
        .child(h_flex().id("nt-save").h(30).px(14).items_center().rounded(7).cursor_pointer().bg(t.accent).text_color(t.accent_foreground).text_size(13).font_medium()
          .hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.save(cx)).child("Save")));
  }
}
