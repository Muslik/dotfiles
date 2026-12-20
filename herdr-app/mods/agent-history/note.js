import { div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, Input } from "gpui-base";
import { exec, props, closeOverlay, home, pickFiles } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { togglePopover } from "./lib/ui/popover.js";
import * as fs from "fs/promises";
import { addQuestion } from "./ai.js";
import { attachment } from "./images.js";
import { HEIGHT, ICON, RADIUS, TEXT, tint, colors } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { button, field, iconButton, tag } from "./lib/ui/controls.js";

// The popups of the review reader, as in Plannotator: kit popovers, at a point (a selection's end, a press) or hanging
// from the reader's control that opened them. Comment: a field, Ask AI (sends the field as a question to the AI tab) and Save. Markup: Plannotator's
// icon bar first (Copy | Delete, Comment, Label, 👍 Looks good | Close). Label: Plannotator's quick labels. Global: the same field for the whole
// document, then Add (or the decision it was opened for). Decide: the decision button's menu. Attach: pictures, for
// the whole review (shared "inbox.attachments") or for the comment being written (it reopens with them). Notes are saved straight
// into the review's drafts (shared "inbox.drafts"); what the reader must do is shared "reader.cmd".

/**
 * @typedef {Record<import("./lib/ui/tokens.js").ThemeColor, import("./lib/ui/tokens.js").Color>} Theme
 * @typedef {import("./lib/ui/icons.js").IconName} IconName
 * @typedef {import("./images.js").Attachment} Attachment
 * @typedef {{ x: number, y: number }} Point
 * @typedef {{ emoji: string, text: string, tip?: string }} Label a quick label
 * @typedef {{ type: "COMMENT" | "DELETION" | "GLOBAL_COMMENT", text?: string, originalText?: string, source?: string,
 *   start?: number, end?: number, images?: Attachment[], isQuickLabel?: boolean, quickLabelTip?: string }} Note
 *   a draft note, in Plannotator's shape: start, end are offsets into the whole document; source: the Markdown there
 * @typedef {{ icon: IconName, text: string, sub?: string, action: string, color?: import("./lib/ui/tokens.js").ThemeColor, note?: boolean }} Choice
 *   a row of the decide popup: note asks for a global comment first, then does action
 * @typedef {{ review: string, mode?: string, text?: string, src?: string, range?: { start: number, end: number }, port?: number,
 *   target?: string | null, source?: string, items?: Choice[], then?: string, images?: Attachment[], back?: string, draft?: string,
 *   at?: Point, point?: Point }} Ask
 *   what a popup is about: the selection (text as read, src as written, range in the document, source: where) ·
 *   items: decide's · then: what a global comment is for · back: the mode an attach popup returns to, with draft and images
 * @typedef {any} El a gpui element
 */

/** The shared keys: the notes by review, what a reader must do, which side tab to show. */
export const DRAFTS = "inbox.drafts",
  CMD = "reader.cmd",
  SIDE = "reader.side";
const SIZE = { comment: [440, 240], global: [460, 240], markup: [264, 44], label: [300, 404], decide: [340, 0], attach: [360, 290] };
/** The shared key of the pictures sent with the whole review, by review. */
export const ATTACHED = "inbox.attachments";

// Plannotator's quick labels: the person's own from ~/.plannotator/config.json, else its defaults.
const FALLBACK = [
  ["❓", "Clarify this"],
  ["🔍", "Verify this"],
  ["🔬", "Give me an example"],
  ["🔄", "Consider alternatives"],
  ["🚫", "Out of scope"],
  ["🧪", "Needs tests"],
  ["👍", "Looks good"],
].map(([emoji, text]) => ({ emoji, text }));
/** @type {Label[] | null} */
let labelsCache = null;
/** Plannotator's quick labels: the person's own, else its defaults. @returns {Promise<Label[]>} */
export async function quickLabels() {
  if (labelsCache) return labelsCache;
  /** @type {{ quickLabels?: Label[] }} */
  const config = await fs
    .readFile(`${home()}/.plannotator/config.json`, "utf8")
    .then(JSON.parse)
    .catch(() => ({}));
  if (Array.isArray(config.quickLabels) && config.quickLabels.length) return (labelsCache = config.quickLabels);
  const src = await fs.readFile(`${home()}/.claude/plugins/marketplaces/plannotator/packages/ui/utils/quickLabels.ts`, "utf8").catch(() => "");
  const list = src
    .slice(src.indexOf("DEFAULT_QUICK_LABELS"))
    .split("\n")
    .map((l) => l.match(/emoji:\s*'([^']+)',\s*text:\s*'([^']+)'.*?(?:tip:\s*'((?:[^'\\]|\\.)*)')?\s*}/))
    .filter(Boolean)
    .map(([, emoji, text, tip]) => ({ emoji, text, ...(tip ? { tip } : {}) }));
  return (labelsCache = list.length ? list : FALLBACK);
}

/** Adds a note to the review's drafts. @param {string} review @param {Note} note */
export function addNote(review, note) {
  const all = { ...(shared(DRAFTS) ?? {}) };
  all[review] = [...(all[review] ?? []), note];
  setShared(DRAFTS, all);
}

// Open a popup: mode picks what it shows; ask says what it is about ({ review, text?, range?, … }).
// at: a point in window pixels (as events report it) · key + placement: from the control with that popover key.
/**
 * @param {Ask} ask
 * @param {string} mode comment, global, markup, label, decide, attach
 * @param {{ at?: { x: number, y: number }, point?: any, key?: string, placement?: import("./lib/ui/popover.js").Placement }} [where]
 */
export function openNote(ask, mode, { at, point, key, placement } = {}) {
  const [width, height] = SIZE[/** @type {keyof typeof SIZE} */ (mode)],
    /** @type {{ note?: NotePopup }} */
    held = {};
  togglePopover(key ?? `note-${mode}-${Date.now()}`, ({ state }) => /** @type {NotePopup} */ (state).render(colors()), {
    width,
    height: height || 60 + 52 * (ask.items?.length ?? 1),
    at,
    point,
    placement,
    setup: (/** @type {any} */ cx) => (held.note = new NotePopup(cx, { ...ask, mode, at, point })),
    onClose: () => held.note?.close(),
  });
}

// Tell the reader of a review to do something: "send" | "approve" | "approve-discard", or show a side tab.
/** @param {string} review @param {string} action */
export const command = (review, action) => setShared(CMD, { review, action, at: Date.now() });

/** One popup of the reader: what it shows follows ask.mode. */
export class NotePopup {
  /** @param {any} cx @param {Ask} ask */
  constructor(cx, ask) {
    this.ask = ask;
    /** @type {Label[] | null} */
    this.labels = null;
    /** @type {string | null} */
    this.error = null;
    const m = this.ask?.mode;
    if (m === "comment" || m === "global") {
      this.state = TextareaState.new({ placeholder: m === "global" ? "Add a global comment…" : "Add a comment…", value: this.ask.draft ?? "" });
      this.state.set_auto_grow(3, 8);
      this.state.on("submit", (_e, cx) => this.save(cx));
      this.state.on("change", (_e, cx) => cx.notify());
      this.state.focus();
    }
    if (m === "attach") {
      this.path = InputState.new({ placeholder: "Paste path or URL…" });
      this.path.on("submit", (_e, cx) => this.add(this.path.value().trim(), cx));
      this.path.on("paste_other", (_e, cx) => this.add("clipboard", cx));
    }
    if (m === "label")
      cx.spawn(async (/** @type {any} */ cx) => {
        this.labels = await quickLabels();
        cx.notify();
      });
  }

  close() {
    this.state?.release();
    this.path?.release();
    this.state = this.path = null;
  }
  /** @returns {Attachment[]} */
  get images() {
    return this.ask.images ?? [];
  }

  // Back to the comment this was opened from, with the pictures; or onto the whole review.
  /** @param {Attachment[]} list */
  attach(list) {
    const a = this.ask;
    if (a.back) {
      this.done();
      return openNote({ ...a, images: [...(a.images ?? []), ...list] }, a.back, { at: a.at, point: a.point });
    }
    const all = { ...(shared(ATTACHED) ?? {}) };
    all[a.review] = [...(all[a.review] ?? []), ...list.filter((x) => !(all[a.review] ?? []).some((y) => y.path === x.path))];
    setShared(ATTACHED, all);
    this.done();
  }

  /** @param {string} from a path, a URL or "clipboard" @param {any} cx */
  add(from, cx) {
    if (!from) return;
    this.error = null;
    cx.spawn(async (/** @type {any} */ cx) => {
      try {
        this.attach([await attachment(from)]);
      } catch (e) {
        this.error = String(e instanceof Error ? e.message : e);
        cx.notify();
      }
    });
  }

  /** @param {any} cx */
  browse(cx) {
    cx.spawn(async (/** @type {any} */ cx) => {
      const files = await pickFiles({ prompt: "Pictures for the agent", multiple: true }).catch(() => /** @type {string[] | null} */ (null));
      if (files?.length) this.attach(files.map((path) => ({ path, name: path.split("/").at(-1) })));
      cx.notify();
    });
  }
  done() {
    closeOverlay(props()?.overlay);
  }
  /** A note on the selection. @param {Note} extra @returns {Note} */
  note(extra) {
    const a = this.ask;
    return { originalText: a.text, source: a.src, start: a.range.start, end: a.range.end, ...extra };
  }
  /** @returns {string} */
  get text() {
    return this.state?.value().trim() ?? "";
  }

  /** @param {any} _cx */
  save(_cx) {
    const a = this.ask,
      text = this.text;
    if (a.mode === "global") {
      if (text || this.images.length) addNote(a.review, { type: "GLOBAL_COMMENT", text, ...(this.images.length ? { images: this.images } : {}) });
      if (a.then) command(a.review, a.then);
      else if (!text) return;
      return this.done();
    }
    if (!text && !this.images.length) return;
    addNote(a.review, this.note({ type: "COMMENT", text, ...(this.images.length ? { images: this.images } : {}) }));
    this.done();
  }

  // The field's text goes to the AI tab as a question about what was selected.
  askAI() {
    const a = this.ask,
      text = this.text;
    if (!text) return;
    addQuestion(a.review, text, a.mode === "comment" ? { text: a.text, source: a.source } : null);
    setShared(SIDE, { review: a.review, tab: "ai", at: Date.now() });
    this.done();
  }

  /** @param {string} mode */
  switchTo(mode) {
    this.done();
    openNote(this.ask, mode, { at: this.ask.at, point: this.ask.point });
  }

  /**
   * @param {Theme} t @param {string} id @param {IconName | null} name @param {string} text @param {(e: any, cx: any) => void} onClick
   * @param {{ sub?: string | null, color?: import("./lib/ui/tokens.js").Color | null }} [options]
   * @returns {El}
   */
  item(t, id, name, text, onClick, { sub = null, color = null } = {}) {
    return h_flex()
      .id(id)
      .flex_none()
      .px(10)
      .py(sub ? 8 : 0)
      .when(!sub, (el) => el.h(HEIGHT.field))
      .gap(8)
      .items_start()
      .rounded(RADIUS.control)
      .cursor_pointer()
      .text_size(TEXT.title)
      .hover((s) => s.bg(t.hover))
      .on_click(onClick)
      .when(Boolean(name), (el) =>
        el.child(
          div()
            .mt(sub ? 2 : 10)
            .child(icon(name, { color: color ?? t.muted })),
        ),
      )
      .child(
        v_flex()
          .when(!sub, (el) => el.h(HEIGHT.field).justify_center())
          .child(
            div()
              .text_color(color ?? t.foreground)
              .child(text),
          )
          .when(Boolean(sub), (el) => el.child(div().text_size(TEXT.meta).text_color(t.dim).child(sub))),
      );
  }

  /** @param {Theme} t @param {any} [_cx] @returns {El} */
  render(t, _cx) {
    const a = this.ask;
    if (!a?.review) return div();
    const shell = v_flex()
      .id("note")
      .size_full()
      .bg(t.popover ?? t.raised)
      .text_color(t.foreground)
      .font_family("Geist");
    if (a.mode === "decide")
      return shell
        .p(4)
        .gap(2)
        .children(
          a.items.map((it, i) =>
            this.item(
              t,
              `nt-d-${i}`,
              it.icon,
              it.text,
              () => {
                this.done();
                if (it.note) openNote({ review: a.review, then: it.action }, "global", { at: a.at, point: a.point });
                else command(a.review, it.action);
              },
              { sub: it.sub, color: it.color ? /** @type {import("./lib/ui/tokens.js").Color} */ (t[it.color] ?? it.color) : null },
            ),
          ),
        );
    if (a.mode === "markup") {
      /** @type {(id: string, name: IconName, tip: string, color: import("./lib/ui/tokens.js").Color, onClick: () => void) => El} */
      const tool = (id, name, tip, color, onClick) => iconButton(id, name, tip, onClick, { tone: color });
      const bar = () => div().w(1).h(20).mx(3).bg(t.border);
      return shell.child(
        h_flex()
          .p(4)
          .gap(2)
          .items_center()
          .child(
            tool("nt-copy", "copy", "Copy", t.muted, () => {
              exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", a.text]).catch(() => /** @type {null} */ (null));
              this.done();
            }),
          )
          .child(bar())
          .child(
            tool("nt-delete", "trash-2", "Delete", t.ansi1 ?? t.blocked, () => {
              addNote(a.review, this.note({ type: "DELETION" }));
              this.done();
            }),
          )
          .child(tool("nt-comment", "message-square", "Comment", t.ansi3 ?? t.blocked, () => this.switchTo("comment")))
          .child(tool("nt-label", "tag", "Label", t.ansi3 ?? t.blocked, () => this.switchTo("label")))
          .child(
            h_flex()
              .id("nt-good")
              .size(HEIGHT.md)
              .flex_none()
              .justify_center()
              .items_center()
              .rounded(RADIUS.control)
              .cursor_pointer()
              .text_size(TEXT.title)
              .bg(tint(t.done, 0.13))
              .hover((s) => s.bg(tint(t.done, 0.25)))
              .tooltip("Looks good")
              .on_click(() => {
                addNote(a.review, this.note({ type: "COMMENT", text: "👍 Looks good", isQuickLabel: true }));
                this.done();
              })
              .child("👍"),
          )
          .child(bar())
          .child(tool("nt-x", "x", "Close", t.muted, () => this.done())),
      );
    }
    if (a.mode === "label")
      return shell
        .p(4)
        .gap(1)
        .id("nt-labels")
        .overflow_y_scroll()
        .children(
          (this.labels ?? []).map((l, i) =>
            this.item(t, `nt-l-${i}`, null, `${l.emoji}  ${l.text}`, () => {
              addNote(a.review, this.note({ type: "COMMENT", text: `${l.emoji} ${l.text}`, isQuickLabel: true, ...(l.tip ? { quickLabelTip: l.tip } : {}) }));
              this.done();
            }),
          ),
        );
    if (a.mode === "attach")
      return shell
        .p(14)
        .gap(10)
        .child(
          v_flex()
            .gap(2)
            .child(
              div()
                .text_size(TEXT.title + 1)
                .font_semibold()
                .child("Attachments"),
            )
            .child(
              div()
                .text_size(TEXT.body)
                .text_color(t.dim)
                .child(a.back ? "Add images to this comment" : "Add images to include with your feedback"),
            ),
        )
        .child(
          v_flex()
            .id("nt-drop")
            .flex_1()
            .gap(4)
            .items_center()
            .justify_center()
            .rounded(RADIUS.dialog)
            .border_1()
            .border_dashed()
            .border_color(t.input)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.browse(cx))
            .on_drop((e, cx) => {
              this.attach(e.paths.map((path) => ({ path, name: path.split("/").at(-1) })));
              cx.notify();
            })
            .child(icon("image", { size: ICON.xl, color: t.muted }))
            .child(div().text_size(TEXT.title).text_color(t.muted).child("Drop image or click to browse"))
            .child(
              h_flex()
                .id("nt-clip")
                .gap(4)
                .text_size(TEXT.meta)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.add("clipboard", cx);
                })
                .child("⌘V or click here to paste from clipboard"),
            ),
        )
        .when(Boolean(this.error), (el) => el.child(div().text_size(TEXT.body).text_color(t.blocked).child(this.error)))
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(
              div()
                .flex_1()
                .min_w(0)
                .child(field("nt-path", Input.new(this.path).w_full().text_color(t.foreground))),
            )
            .child(button("nt-add", "Add", (_e, cx) => this.add(this.path.value().trim(), cx), { kind: "primary" })),
        );
    const global = a.mode === "global",
      typed = Boolean(this.text) || this.images.length > 0;
    const verb = global ? (/** @type {Record<string, string>} */ ({ approve: "Approve", changes: "Request changes", send: "Send" })[a.then] ?? "Add") : "Save";
    return shell
      .child(
        h_flex()
          .flex_none()
          .h(40)
          .pl(12)
          .pr(4)
          .gap(6)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(TEXT.body)
              .text_color(t.muted)
              .child(global ? "Global Comment" : `“${a.text.replace(/\s+/g, " ").trim()}”`),
          )
          .child(iconButton("nt-x", "x", "Close", () => this.done())),
      )
      .child(
        div()
          .id("nt-field")
          .flex_1()
          .m(10)
          .mb(6)
          .px(10)
          .py(8)
          .rounded(RADIUS.control)
          .border_1()
          .border_color(t.accent)
          .bg(t.surface)
          .cursor_text()
          .child(Textarea.new(this.state).w_full().text_size(TEXT.title).text_color(t.foreground)),
      )
      .when(this.images.length > 0, (el) =>
        el.child(
          h_flex()
            .px(10)
            .pb(6)
            .gap(6)
            .overflow_hidden()
            .children(
              this.images.map((x, i) =>
                div()
                  .id(`nt-img-${i}`)
                  .max_w(160)
                  .overflow_hidden()
                  .child(tag(x.name, { icon: "image" })),
              ),
            ),
        ),
      )
      .child(
        h_flex()
          .flex_none()
          .px(10)
          .pb(10)
          .gap(6)
          .items_center()
          .justify_end()
          .child(
            iconButton("nt-pic", "image", "Attach pictures", () => {
              this.done();
              openNote({ ...a, draft: this.state?.value() ?? "", back: a.mode }, "attach", { at: a.at, point: a.point });
            }),
          )
          .child(div().flex_1().text_size(TEXT.meta).text_color(t.dim).child("⌘↵"))
          .child(button("nt-to-ai", "Ask AI", () => this.askAI(), { kind: "ghost", icon: "sparkles", disabled: !typed }))
          .child(button("nt-save", verb, (_e, cx) => this.save(cx), { kind: "primary", disabled: !(typed || (global && Boolean(a.then))) })),
      );
  }
}
