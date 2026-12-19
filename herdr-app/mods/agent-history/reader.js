import { div } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea } from "gpui-base";
import { exec, notify, shared } from "herdr";
import { document, decide } from "./plannotator.js";
import { mono } from "./widgets.js";

// A Plannotator review read and decided in the Agents panel: the document, a general comment, Approve or
// Request changes. Anything it can't do (a server that answers otherwise, a page, a diff) goes to the browser.

const VERB = { plan: ["Approve", "Request changes"] };

export class Reader {
  constructor(item, cx, onBack) {
    this.item = item;
    this.onBack = onBack;
    this.doc = null;
    this.error = null;
    this.busy = null;
    this.closed = false;
    this.comment = null;
    this.load(cx);
  }

  // Made on the first click: a text state can't be made while drawing, and the reader may open from a toast.
  write() {
    if (this.comment) return this.comment.focus();
    this.comment = TextareaState.new({ placeholder: "Comment for the agent…  ⌘↵ sends it" });
    this.comment.set_auto_grow(2, 8);
    this.comment.on("submit", (_e, cx) => this.send("changes", cx));
    this.comment.focus();
  }

  release() { this.comment?.release(); this.comment = null; }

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

  send(decision, cx) {
    if (this.busy || !this.doc || this.closed) return;
    const text = this.comment?.value() ?? "";
    if (decision === "changes" && !text.trim()) { this.error = "Write what to change first."; cx.notify(); return; }
    this.busy = decision;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await decide(this.item, this.doc, decision, text);
        if (result === "stale") { this.busy = null; this.error = "A new version came: read it, then decide."; this.doc = null; this.load(cx); return; }
        notify({ title: result === "decided" ? "Already decided" : decision === "approve" ? "Approved" : "Changes requested",
          body: this.item.title, level: result === "decided" ? "warning" : "success", timeout: 3000 });
        this.busy = null;
        this.onBack(cx);
      } catch (e) {
        this.busy = null;
        this.error = `Couldn't reach Plannotator: ${e?.message ?? e}`;
        cx.notify();
      }
    });
  }

  button(t, id, text, strong, onClick, disabled) {
    return div().id(id).h(28).px(12).flex().items_center().rounded(7).text_size(12.5).font_medium()
      .when(strong, (el) => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!strong, (el) => el.border_1().border_color(t.input).text_color(t.foreground))
      .when(disabled, (el) => el.opacity(0.5))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.85)).on_click(onClick))
      .child(text);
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
          .when(Boolean(this.error), (el) => el.child(this.button(t, "rd-open", "Open in browser", false, () => this.browser(), false)))
        : div().px(14).py(12).text_size(13).child(TextView.markdown(`rd-md-${it.id}`, this.doc.text).selectable(true));
    const ready = Boolean(this.doc) && !this.closed;
    return v_flex().id("reader").size_full().min_h(0)
      .child(head)
      .child(div().flex_1().min_h(0).relative().child(div().id("rd-scroll").absolute().inset_0().overflow_y_scroll().child(body)))
      .when(ready, (el) => el.child(v_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border).bg(t.surface)
        .child(div().id("rd-comment").p(8).rounded(7).border_1().border_color(t.input).bg(t.background).cursor_text()
          .when(Boolean(this.comment), (el) => el.child(Textarea.new(this.comment).w_full().text_size(12.5).text_color(t.foreground)))
          .when(!this.comment, (el) => el.h(52).text_size(12.5).text_color(t.dim).on_click((_e, cx) => { this.write(); cx.notify(); }).child("Comment for the agent…")))
        .when(Boolean(this.error), (x) => x.child(div().whitespace_normal().text_size(11.5).text_color(t.blocked).child(this.error)))
        .child(h_flex().gap(8).justify_end()
          .child(this.button(t, "rd-changes", this.busy === "changes" ? "Sending…" : changes, false, (_e, cx) => this.send("changes", cx), Boolean(this.busy)))
          .child(this.button(t, "rd-approve", this.busy === "approve" ? "Sending…" : approve, true, (_e, cx) => this.send("approve", cx), Boolean(this.busy))))));
  }
}
