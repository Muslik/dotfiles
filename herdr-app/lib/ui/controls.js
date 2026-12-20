// @ts-check
// Controls on the one scale (tokens.js): buttons, badges, segments, tabs, fields, sections and rows, empty states.
// Every function reads theme() itself and returns an element to place with .child(...).
import { div, image } from "gpui-kit";
import { h_flex, v_flex, Textarea, TextareaState } from "gpui-base";
import { HEIGHT, ICON, RADIUS, TEXT, colors, mono, tint, tone } from "./tokens.js";
import { icon } from "./icons.js";
import { anchor, popoverOpen } from "./popover.js";
import { openMenu } from "./menu.js";

/** @typedef {import("./icons.js").IconName} IconName */
/** @typedef {(event: any, cx: any) => void} Handler */

const stop = (/** @type {any} */ _e, /** @type {any} */ cx) => cx.stop_propagation();

/** A turning ring in place of an icon while something runs. @param {number} size */
const spinner = (size) => icon("loader-circle", { size }).spin(900);

/**
 * @typedef {{ bg: import("./tokens.js").Color | null, fg: import("./tokens.js").Color, border: import("./tokens.js").Color | null, hover: import("./tokens.js").Color }} Look
 * @param {"primary" | "secondary" | "ghost" | "danger"} kind
 * @returns {Look}
 */
function buttonLook(kind) {
  const t = colors();
  return {
    primary: { bg: t.accent, fg: t.accent_foreground ?? t.background, border: t.accent, hover: tint(t.accent, 0.85) },
    secondary: { bg: t.raised, fg: t.foreground, border: t.input, hover: t.hover },
    ghost: { bg: null, fg: t.muted, border: null, hover: t.hover },
    danger: { bg: tint(t.blocked, 0.14), fg: t.blocked, border: tint(t.blocked, 0.35), hover: tint(t.blocked, 0.22) },
  }[kind];
}

/**
 * A text button.
 * @param {string} id unique in the view
 * @param {string} label
 * @param {Handler} onClick
 * @param {{ kind?: "primary" | "secondary" | "ghost" | "danger", size?: "sm" | "md", icon?: IconName, disabled?: boolean, busy?: boolean, tip?: string, popover?: string }} [options]
 *   popover: the key of the popover this button toggles (it hangs from the button, and the button looks pressed while open) ·
 *   busy: its work runs: a turning ring in place of the icon (or over the label), and it can't be pressed; the width stays
 */
export function button(id, label, onClick, { kind = "secondary", size = "md", icon: iconName, disabled = false, busy = false, tip, popover } = {}) {
  const t = colors();
  const look = buttonLook(kind);
  const iconSize = size === "sm" ? ICON.sm : ICON.md;
  const on = popover ? popoverOpen(popover) : false;
  let el = h_flex()
    .id(id)
    .flex_none()
    .h(HEIGHT[size])
    .px(size === "sm" ? 8 : 11)
    .gap(size === "sm" ? 5 : 6)
    .items_center()
    .rounded(RADIUS.control)
    .text_size(size === "sm" ? TEXT.small : TEXT.body)
    .text_color(look.fg)
    .when(kind === "primary", (/** @type {any} */ b) => b.font_semibold())
    .when(Boolean(look.bg) || on, (/** @type {any} */ b) => b.bg(on ? t.selected : look.bg))
    .when(Boolean(look.border), (/** @type {any} */ b) => b.border_1().border_color(look.border))
    .when(Boolean(iconName), (/** @type {any} */ b) => b.child(busy ? spinner(iconSize) : icon(/** @type {IconName} */ (iconName), { size: iconSize })))
    .when(busy && !iconName, (/** @type {any} */ b) =>
      b
        .relative()
        .child(div().text_color("#00000000").child(label))
        .child(h_flex().absolute().inset_0().items_center().justify_center().child(spinner(iconSize))),
    )
    .when(!busy || Boolean(iconName), (/** @type {any} */ b) => b.child(label))
    .when(Boolean(tip), (/** @type {any} */ b) => b.tooltip(tip));
  if (busy) return el;
  if (disabled) return el.opacity(0.45);
  el = el.cursor_pointer().hover((/** @type {any} */ s) => s.bg(look.hover).text_color(kind === "ghost" ? t.foreground : look.fg));
  if (popover) el = anchor(el, popover);
  return el.on_click(onClick);
}

/**
 * A square icon button. `tip` is required: it is the only name the button has.
 * @param {string} id
 * @param {IconName} name
 * @param {string} tip
 * @param {Handler} onClick
 * @param {{ size?: "sm" | "md", on?: boolean, tone?: import("./tokens.js").Color, disabled?: boolean, busy?: boolean, popover?: string }} [options]
 *   busy: its work runs: the icon turns into a turning ring and it can't be pressed
 */
export function iconButton(id, name, tip, onClick, { size = "md", on = false, tone: color, disabled = false, busy = false, popover } = {}) {
  const t = colors();
  const pressed = on || (popover ? popoverOpen(popover) : false);
  let el = div()
    .id(id)
    .flex_none()
    .size(HEIGHT[size])
    .flex()
    .items_center()
    .justify_center()
    .rounded(RADIUS.control)
    .text_color(pressed ? t.foreground : (color ?? t.muted))
    .when(pressed, (/** @type {any} */ b) => b.bg(t.selected))
    .tooltip(tip)
    .child(busy ? spinner(size === "sm" ? ICON.sm : ICON.md) : icon(name, { size: size === "sm" ? ICON.sm : ICON.md }));
  if (busy) return el;
  if (disabled) return el.opacity(0.45);
  el = el
    .cursor_pointer()
    .hover((/** @type {any} */ s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", stop);
  if (popover) el = anchor(el, popover);
  return el.on_click((/** @type {any} */ e, /** @type {any} */ cx) => {
    cx.stop_propagation();
    onClick(e, cx);
  });
}

/**
 * A count in a round pill: unread, changed files. `hot` for what needs the person.
 * @param {number | string} n
 * @param {{ hot?: boolean }} [options]
 */
export function count(n, { hot = false } = {}) {
  const t = colors();
  return div()
    .flex_none()
    .h(HEIGHT.badge)
    .min_w(HEIGHT.badge)
    .px(5)
    .rounded(HEIGHT.badge / 2)
    .flex()
    .items_center()
    .justify_center()
    .text_size(TEXT.badge)
    .bg(hot ? tint(t.blocked, 0.19) : t.raised)
    .text_color(hot ? t.blocked : t.muted)
    .child(String(n));
}

/**
 * An outlined label: a branch, "primary", a kind.
 * @param {string} text
 * @param {{ icon?: IconName, mono?: boolean, maxWidth?: number }} [options]
 *   maxWidth: px; a longer text is cut with an ellipsis (the whole text in its tooltip), and the tag may shrink in a row
 */
export function tag(text, { icon: iconName, mono: monospace = false, maxWidth } = {}) {
  const t = colors();
  return h_flex()
    .flex_none()
    .h(HEIGHT.badge)
    .px(6)
    .gap(4)
    .items_center()
    .rounded(RADIUS.badge)
    .border_1()
    .border_color(t.input)
    .text_size(TEXT.badge)
    .text_color(t.muted)
    .when(monospace, (/** @type {any} */ b) => b.font_family(mono()))
    .when(Boolean(iconName), (/** @type {any} */ b) => b.child(icon(/** @type {IconName} */ (iconName), { size: 11 })))
    .when(maxWidth == null, (/** @type {any} */ b) => b.child(text))
    .when(maxWidth != null, (/** @type {any} */ b) => b.flex_shrink(1).min_w(0).max_w(maxWidth).tooltip(text).child(div().min_w(0).truncate().child(text)));
}

/**
 * A status in color: an agent's state, a review waiting.
 * @param {string} text
 * @param {import("./tokens.js").Tone} name warn: orange, needs the person but nothing broke (a page to review)
 */
export function pill(text, name) {
  const color = tone(name);
  return div()
    .flex_none()
    .h(HEIGHT.badge)
    .px(7)
    .flex()
    .items_center()
    .rounded(RADIUS.badge)
    .text_size(TEXT.badge)
    .font_semibold()
    .bg(tint(color, 0.15))
    .text_color(color)
    .child(text);
}

/**
 * @template {string} V
 * @typedef {{ value: V, label: string, icon?: IconName, count?: number }} Choice
 */

/**
 * @template {string} V
 * @typedef {Choice<V> & { dot?: import("./tokens.js").Tone }} Tab dot: a status after the label (the PR's build)
 */

/**
 * A segmented switch: one of a few modes (Local · Review, Split · Stack).
 * @template {string} V
 * @param {string} id
 * @param {Choice<V>[]} items
 * @param {V} value
 * @param {(value: V, cx: any) => void} onPick
 */
export function segments(id, items, value, onPick) {
  const t = colors();
  return h_flex()
    .flex_none()
    .p(2)
    .gap(2)
    .rounded(RADIUS.group)
    .border_1()
    .border_color(t.input)
    .children(
      items.map((it) =>
        h_flex()
          .id(`${id}-${it.value}`)
          .px(9)
          .py(3)
          .gap(5)
          .items_center()
          .rounded(RADIUS.badge)
          .text_size(TEXT.small)
          .cursor_pointer()
          .text_color(it.value === value ? t.foreground : t.muted)
          .when(it.value === value, (/** @type {any} */ b) => b.bg(t.selected))
          .when(it.value !== value, (/** @type {any} */ b) => b.hover((/** @type {any} */ s) => s.text_color(t.foreground)))
          .on_click((/** @type {any} */ _e, /** @type {any} */ cx) => onPick(it.value, cx))
          .when(Boolean(it.icon), (/** @type {any} */ b) => b.child(icon(/** @type {IconName} */ (it.icon), { size: ICON.sm })))
          .child(it.label)
          .when(it.count != null, (/** @type {any} */ b) => b.child(count(/** @type {number} */ (it.count)))),
      ),
    );
}

/**
 * Tabs over a screen's sections (Task · PR · Loop), underlined in accent.
 * @template {string} V
 * @param {string} id
 * @param {Tab<V>[]} items
 * @param {V} value
 * @param {(value: V, cx: any) => void} onPick
 */
export function tabs(id, items, value, onPick) {
  const t = colors();
  return h_flex()
    .gap(16)
    .border_b_1()
    .border_color(t.border)
    .children(
      items.map((it) =>
        h_flex()
          .id(`${id}-${it.value}`)
          .pb(7)
          .gap(6)
          .items_center()
          .text_size(TEXT.body)
          .cursor_pointer()
          .border_b_2()
          .border_color(it.value === value ? t.accent : "#00000000")
          .text_color(it.value === value ? t.foreground : t.muted)
          .when(it.value !== value, (/** @type {any} */ b) => b.hover((/** @type {any} */ s) => s.text_color(t.foreground)))
          .on_click((/** @type {any} */ _e, /** @type {any} */ cx) => onPick(it.value, cx))
          .when(Boolean(it.icon), (/** @type {any} */ b) => b.child(icon(/** @type {IconName} */ (it.icon), { size: ICON.sm })))
          .child(it.label)
          .when(Boolean(it.dot), (/** @type {any} */ b) => b.child(dot(/** @type {import("./tokens.js").Tone} */ (it.dot))))
          .when(it.count != null, (/** @type {any} */ b) => b.child(count(/** @type {number} */ (it.count)))),
      ),
    );
}

/**
 * A frame for a text input (gpui-base Input): focus and invalid looks, a leading icon, a note on the right.
 * @param {string} id
 * @param {any} input the Input element
 * @param {{ icon?: IconName, focused?: boolean, invalid?: string | null, monospace?: boolean }} [options] invalid: the reason, shown on the right
 */
export function field(id, input, { icon: iconName, focused = false, invalid = null, monospace = false } = {}) {
  const t = colors();
  return h_flex()
    .id(id)
    .h(HEIGHT.field)
    .px(10)
    .gap(7)
    .items_center()
    .rounded(RADIUS.control)
    .border_1()
    .border_color(invalid ? t.blocked : focused ? t.accent : t.input)
    .bg(t.surface)
    .text_size(TEXT.title)
    .when(monospace, (/** @type {any} */ b) => b.font_family(mono()))
    .when(Boolean(iconName), (/** @type {any} */ b) => b.child(icon(/** @type {IconName} */ (iconName), { color: t.dim })))
    .child(div().flex_1().min_w(0).child(input))
    .when(Boolean(invalid), (/** @type {any} */ b) =>
      b.child(
        div()
          .flex_none()
          .text_size(TEXT.meta)
          .text_color(t.blocked)
          .child(/** @type {string} */ (invalid)),
      ),
    );
}

/**
 * A select: shows the chosen label; a press opens its choices as a menu (the caller opens it with openMenu and this popover key).
 * @param {string} id
 * @param {string} label the chosen option's label
 * @param {Handler} onClick
 * @param {{ popover?: string, placeholder?: boolean, lead?: any }} [options] lead: an element before the label (a program's icon)
 */
export function select(id, label, onClick, { popover, placeholder = false, lead } = {}) {
  const t = colors();
  let el = h_flex()
    .id(id)
    .h(HEIGHT.field)
    .px(10)
    .gap(7)
    .items_center()
    .rounded(RADIUS.control)
    .border_1()
    .border_color(popover && popoverOpen(popover) ? t.accent : t.input)
    .bg(t.surface)
    .text_size(TEXT.title)
    .cursor_pointer()
    .when(Boolean(lead), (/** @type {any} */ el) => el.child(lead))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_color(placeholder ? t.dim : t.foreground)
        .child(label),
    )
    .child(icon("chevron-down", { color: t.muted }));
  if (popover) el = anchor(el, popover);
  return el.on_click(onClick);
}

/**
 * A section heading in a list: fold chevron, title, count, an action on the right.
 * @param {string} id
 * @param {string} title
 * @param {{ count?: number, hot?: boolean, folded?: boolean, onFold?: Handler, action?: any }} [options]
 */
export function section(id, title, { count: n, hot = false, folded, onFold, action } = {}) {
  const t = colors();
  return h_flex()
    .id(id)
    .h(HEIGHT.sm)
    .gap(6)
    .items_center()
    .text_size(TEXT.badge)
    .text_color(t.dim)
    .when(Boolean(onFold), (/** @type {any} */ b) => b.cursor_pointer().on_click(onFold))
    .when(folded != null, (/** @type {any} */ b) => b.child(icon(folded ? "chevron-right" : "chevron-down", { size: ICON.sm })))
    .child(div().flex_none().child(title.toUpperCase()))
    .when(n != null && n > 0, (/** @type {any} */ b) => b.child(count(/** @type {number} */ (n), { hot })))
    .child(div().flex_1())
    .when(Boolean(action), (/** @type {any} */ b) => b.child(action));
}

/**
 * A list row: icon, title, meta on the right; selected and hover looks.
 * @param {string} id
 * @param {{ icon?: IconName | any, title: string | any, meta?: string | any, selected?: boolean, dim?: boolean, onClick?: Handler, trailing?: any }} options
 *   icon: a name, or any element (a program icon, a status dot)
 */
export function row(id, { icon: lead, title, meta, selected = false, dim = false, onClick, trailing }) {
  const t = colors();
  return h_flex()
    .id(id)
    .h(HEIGHT.md)
    .px(8)
    .gap(8)
    .items_center()
    .rounded(RADIUS.control)
    .text_size(TEXT.body)
    .text_color(dim ? t.muted : t.foreground)
    .when(selected, (/** @type {any} */ b) => b.bg(t.selected))
    .when(Boolean(onClick), (/** @type {any} */ b) =>
      b
        .cursor_pointer()
        .on_click(onClick)
        .when(!selected, (/** @type {any} */ c) => c.hover((/** @type {any} */ s) => s.bg(t.hover))),
    )
    .when(lead != null, (/** @type {any} */ b) => b.child(typeof lead === "string" ? icon(/** @type {IconName} */ (lead), { color: t.muted }) : lead))
    .child(div().flex_1().min_w(0).truncate().child(title))
    .when(meta != null, (/** @type {any} */ b) => b.child(div().flex_none().text_size(TEXT.meta).text_color(t.dim).child(meta)))
    .when(Boolean(trailing), (/** @type {any} */ b) => b.child(trailing));
}

/**
 * What a list or panel shows when it has nothing: an icon, what's missing, why or what to do.
 * @param {{ icon: IconName, title: string, text?: string, action?: any, tone?: import("./tokens.js").Color }} options tone: the icon's color (default dim)
 */
export function empty({ icon: name, title, text, action, tone }) {
  const t = colors();
  return v_flex()
    .w_full()
    .py(22)
    .px(12)
    .gap(6)
    .items_center()
    .text_color(t.muted)
    .child(icon(name, { size: ICON.xl, color: tone ?? t.dim }))
    .child(div().text_size(TEXT.title).font_semibold().text_color(t.foreground).child(title))
    .when(Boolean(text), (/** @type {any} */ b) => b.child(div().text_size(TEXT.meta).text_color(t.dim).whitespace_normal().child(text)))
    .when(Boolean(action), (/** @type {any} */ b) => b.child(div().pt(4).child(action)));
}

/** Waiting for data: a turning ring, natively animated (no timer). @param {string} text */
export function loading(text) {
  const t = colors();
  return v_flex()
    .w_full()
    .py(22)
    .gap(6)
    .items_center()
    .text_color(t.muted)
    .child(icon("loader-circle", { size: ICON.xl }).spin(900))
    .child(div().text_size(TEXT.body).child(text));
}

/**
 * A failure in place of content, with a way to try again.
 * @param {string} title
 * @param {{ text?: string, retry?: Handler, retryLabel?: string }} [options]
 */
export function failure(title, { text, retry, retryLabel = "Try again" } = {}) {
  const t = colors();
  return empty({ icon: "circle-alert", tone: t.blocked, title, text, action: retry ? button("failure-retry", retryLabel, retry, { size: "sm" }) : null });
}

/**
 * A checkbox: on, off, or partly on (2: some of a group).
 * @param {string} id
 * @param {boolean | 0 | 1 | 2} state
 * @param {Handler} onClick
 * @param {{ tip?: string, disabled?: boolean, label?: string }} [options]
 *   disabled: faded, and a press does nothing · label: text after the box; pressing it toggles too (muted while off)
 */
export function checkbox(id, state, onClick, { tip, disabled = false, label } = {}) {
  const t = colors();
  const box = div()
    .size(14)
    .rounded(4)
    .flex()
    .items_center()
    .justify_center()
    .border_1()
    .border_color(state ? t.accent : t.input)
    .when(Boolean(state), (/** @type {any} */ el) =>
      el.bg(t.accent).child(icon(state === 2 ? "minus" : "check", { size: 10, color: t.accent_foreground ?? t.background })),
    );
  const el = h_flex()
    .id(id)
    .flex_none()
    .min_w(HEIGHT.badge)
    .h(HEIGHT.badge)
    .gap(5)
    .items_center()
    .when(label == null, (/** @type {any} */ b) => b.justify_center())
    .when(Boolean(tip), (/** @type {any} */ b) => b.tooltip(tip))
    .child(box)
    .when(label != null, (/** @type {any} */ b) =>
      b
        .text_size(TEXT.body)
        .text_color(state ? t.foreground : t.muted)
        .child(/** @type {string} */ (label)),
    );
  if (disabled) return el.opacity(0.45);
  return el
    .cursor_pointer()
    .on_mouse_down("left", stop)
    .on_click((/** @type {any} */ e, /** @type {any} */ cx) => {
      cx.stop_propagation();
      onClick(e, cx);
    });
}

/**
 * A labelled fact in a details block ("Status  In review"); with onClick it is a row that leads somewhere.
 * @param {string} id
 * @param {string} label
 * @param {any} value text or an element
 * @param {{ onClick?: Handler, go?: string, labelWidth?: number }} [options] go: what the row opens ("Review"), shown with a chevron ·
 *   labelWidth: px of the label column (default 88; wider for long labels, so they don't wrap)
 */
export function fact(id, label, value, { onClick, go, labelWidth = 88 } = {}) {
  const t = colors();
  return h_flex()
    .id(id)
    .h(HEIGHT.md)
    .px(8)
    .mx(-8)
    .gap(10)
    .items_center()
    .rounded(RADIUS.control)
    .text_size(TEXT.body)
    .when(Boolean(onClick), (/** @type {any} */ el) =>
      el
        .cursor_pointer()
        .hover((/** @type {any} */ s) => s.bg(t.hover))
        .on_click(onClick),
    )
    .child(div().w(labelWidth).flex_none().text_color(t.dim).child(label))
    .child(h_flex().flex_1().min_w(0).gap(6).items_center().child(value))
    .when(Boolean(go), (/** @type {any} */ el) =>
      el.child(
        h_flex()
          .flex_none()
          .gap(2)
          .items_center()
          .text_size(TEXT.meta)
          .text_color(t.dim)
          .child(/** @type {string} */ (go))
          .child(icon("chevron-right", { size: ICON.sm })),
      ),
    );
}

/**
 * A two-line row: a link, a document, a thread, a search result, a port. Lead, title over subtitle, trailing on the right.
 * @param {string} id
 * @param {{ lead?: IconName | any, title: string | any, subtitle?: string | any, trailing?: any, selected?: boolean, onClick?: Handler }} options
 *   lead: an icon name, or any element (an avatar, a brand mark) · trailing: actions or a pill on the right
 */
export function row2(id, { lead, title, subtitle, trailing, selected = false, onClick }) {
  const t = colors();
  return h_flex()
    .id(id)
    .py(6)
    .px(8)
    .gap(10)
    .items_center()
    .rounded(RADIUS.control)
    .when(selected, (/** @type {any} */ b) => b.bg(t.selected))
    .when(Boolean(onClick), (/** @type {any} */ b) =>
      b
        .cursor_pointer()
        .on_click(onClick)
        .when(!selected, (/** @type {any} */ c) => c.hover((/** @type {any} */ s) => s.bg(t.hover))),
    )
    .when(lead != null, (/** @type {any} */ b) => b.child(typeof lead === "string" ? icon(/** @type {IconName} */ (lead), { color: t.muted }) : lead))
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(1)
        .child(div().truncate().text_size(TEXT.body).text_color(t.foreground).child(title))
        .when(subtitle != null, (/** @type {any} */ b) => b.child(div().truncate().text_size(TEXT.meta).text_color(t.dim).child(subtitle))),
    )
    .when(Boolean(trailing), (/** @type {any} */ b) => b.child(h_flex().flex_none().gap(4).items_center().child(trailing)));
}

/** @typedef {"info" | "warn" | "bad" | "good"} CalloutTone */

/**
 * A note in a colored frame above or inside content: "Merge blocked", a failed build, a draft waiting.
 * @param {string} id
 * @param {{ tone: CalloutTone, title: string, body?: string | any, icon?: IconName, action?: { label: string, onClick: Handler } }} options
 *   icon: in place of the tone's own (info, triangle-alert, circle-alert, circle-check) · action: a small button on the right
 */
export function callout(id, { tone: kind, title, body, icon: iconName, action }) {
  const t = colors();
  const color = tone(/** @type {const} */ ({ info: "accent", warn: "working", bad: "blocked", good: "done" })[kind]);
  /** @type {Record<CalloutTone, IconName>} */
  const icons = { info: "info", warn: "triangle-alert", bad: "circle-alert", good: "circle-check" };
  return h_flex()
    .id(id)
    .px(10)
    .py(8)
    .gap(9)
    .items_start()
    .rounded(RADIUS.control)
    .border_1()
    .border_color(tint(color, 0.35))
    .bg(tint(color, 0.1))
    .child(
      div()
        .pt(1)
        .child(icon(iconName ?? icons[kind], { color })),
    )
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(2)
        .child(div().text_size(TEXT.body).font_semibold().text_color(t.foreground).child(title))
        .when(body != null, (/** @type {any} */ b) => b.child(div().text_size(TEXT.meta).text_color(t.muted).whitespace_normal().child(body))),
    )
    .when(Boolean(action), (/** @type {any} */ b) =>
      b.child(button(`${id}-action`, /** @type {{ label: string }} */ (action).label, /** @type {{ onClick: Handler }} */ (action).onClick, { size: "sm" })),
    );
}

/**
 * A button with a choice of variants: the main action, and ▾ beside it opening a menu (Commit ▾ Commit & push, Approve ▾).
 * @param {string} id also the key of its menu
 * @param {string} label
 * @param {Handler} onClick the main action
 * @param {import("./menu.js").MenuItem[]} items the menu under ▾
 * @param {{ kind?: "primary" | "secondary", size?: "sm" | "md", icon?: IconName, disabled?: boolean, busy?: boolean, tip?: string, menuWidth?: number }} [options]
 *   menuWidth: px of the menu (wider for items with a `sub` line)
 */
export function splitButton(
  id,
  label,
  onClick,
  items,
  { kind = "secondary", size = "md", icon: iconName, disabled = false, busy = false, tip, menuWidth } = {},
) {
  const t = colors();
  const look = buttonLook(kind);
  const key = `${id}-menu`;
  const open = popoverOpen(key);
  const idle = !disabled && !busy;
  const part = (/** @type {string} */ partId) =>
    h_flex()
      .id(partId)
      .h_full()
      .items_center()
      .when(idle, (/** @type {any} */ b) => b.cursor_pointer().hover((/** @type {any} */ s) => s.bg(look.hover)));
  const main = part(`${id}-main`)
    .px(size === "sm" ? 8 : 11)
    .gap(size === "sm" ? 5 : 6)
    .rounded_l(RADIUS.control)
    .when(Boolean(iconName) || busy, (/** @type {any} */ b) =>
      b.child(busy ? spinner(size === "sm" ? ICON.sm : ICON.md) : icon(/** @type {IconName} */ (iconName), { size: size === "sm" ? ICON.sm : ICON.md })),
    )
    .child(label)
    .when(Boolean(tip), (/** @type {any} */ b) => b.tooltip(tip))
    .when(idle, (/** @type {any} */ b) => b.on_click(onClick));
  let more = part(`${id}-more`)
    .px(size === "sm" ? 5 : 7)
    .rounded_r(RADIUS.control)
    .border_l_1()
    .border_color(kind === "primary" ? tint(look.fg, 0.3) : t.input)
    .when(open, (/** @type {any} */ b) => b.bg(t.selected))
    .tooltip("More")
    .child(icon("chevron-down", { size: ICON.sm }));
  if (idle) more = anchor(more, key).on_click(() => openMenu(key, items, menuWidth ? { width: menuWidth } : {}));
  return h_flex()
    .id(id)
    .flex_none()
    .h(HEIGHT[size])
    .items_center()
    .rounded(RADIUS.control)
    .text_size(size === "sm" ? TEXT.small : TEXT.body)
    .text_color(look.fg)
    .when(kind === "primary", (/** @type {any} */ b) => b.font_semibold())
    .when(Boolean(look.bg), (/** @type {any} */ b) => b.bg(look.bg))
    .when(Boolean(look.border), (/** @type {any} */ b) => b.border_1().border_color(look.border))
    .when(disabled && !busy, (/** @type {any} */ b) => b.opacity(0.45))
    .child(main)
    .child(more);
}

/**
 * Makes a multi-line text state that grows with its text: from `minRows` up to `maxRows`, then it scrolls.
 * Make it in init (or a popover's setup), never in render; draw it with textarea().
 * @param {{ placeholder?: string, value?: string, minRows?: number, maxRows?: number }} [options]
 */
export function textareaState({ placeholder, value, minRows = 2, maxRows = 8 } = {}) {
  const state = TextareaState.new({ placeholder, value, rows: minRows });
  state.set_auto_grow(minRows, maxRows);
  return state;
}

/**
 * A multi-line text field (a commit message, a comment, a description) in the field look: at least HEIGHT.field high.
 * @param {string} id
 * @param {any} state a TextareaState, from textareaState()
 * @param {{ focused?: boolean, invalid?: string | null, monospace?: boolean }} [options] invalid: the reason, shown under it
 */
export function textarea(id, state, { focused = false, invalid = null, monospace = false } = {}) {
  const t = colors();
  return v_flex()
    .id(id)
    .gap(4)
    .child(
      div()
        .min_h(HEIGHT.field)
        .px(10)
        .py(7)
        .rounded(RADIUS.control)
        .border_1()
        .border_color(invalid ? t.blocked : focused ? t.accent : t.input)
        .bg(t.surface)
        .text_size(TEXT.title)
        .text_color(t.foreground)
        .when(monospace, (/** @type {any} */ b) => b.font_family(mono()))
        .child(Textarea.new(state).w_full()),
    )
    .when(Boolean(invalid), (/** @type {any} */ b) =>
      b.child(
        div()
          .text_size(TEXT.meta)
          .text_color(t.blocked)
          .child(/** @type {string} */ (invalid)),
      ),
    );
}

/**
 * One choice of a few, all shown (a checkbox stays for several at once).
 * @template {string} V
 * @param {string} id
 * @param {{ value: V, label: string, hint?: string, disabled?: boolean }[]} options hint: a line under the label
 * @param {V | null} value
 * @param {(value: V, cx: any) => void} onChange
 * @param {{ row?: boolean }} [layout] row: side by side instead of stacked
 */
export function radio(id, options, value, onChange, { row: across = false } = {}) {
  const t = colors();
  return (across ? h_flex().gap(14) : v_flex().gap(4)).id(id).children(
    options.map((o) => {
      const on = o.value === value;
      return h_flex()
        .id(`${id}-${o.value}`)
        .gap(8)
        .items_start()
        .text_size(TEXT.body)
        .text_color(o.disabled ? t.dim : t.foreground)
        .when(Boolean(o.disabled), (/** @type {any} */ b) => b.opacity(0.6))
        .when(!o.disabled && !on, (/** @type {any} */ b) =>
          b.cursor_pointer().on_click((/** @type {any} */ _e, /** @type {any} */ cx) => onChange(o.value, cx)),
        )
        .child(
          div()
            .flex_none()
            .size(HEIGHT.badge)
            .flex()
            .items_center()
            .justify_center()
            .child(
              div()
                .size(14)
                .rounded_full()
                .flex()
                .items_center()
                .justify_center()
                .border_1()
                .border_color(on ? t.accent : t.input)
                .when(on, (/** @type {any} */ b) => b.child(div().size(6).rounded_full().bg(t.accent))),
            ),
        )
        .child(
          v_flex()
            .min_w(0)
            .gap(1)
            .child(div().min_h(HEIGHT.badge).flex().items_center().child(o.label))
            .when(Boolean(o.hint), (/** @type {any} */ b) => b.child(div().text_size(TEXT.meta).text_color(t.dim).whitespace_normal().child(o.hint))),
        );
    }),
  );
}

/**
 * The current branch as a control: branch icon, its name cut at `maxWidth`, how far ahead (↑) and behind (↓), ▾.
 * A press runs onClick, which opens the popover `popover` (openMenu or togglePopover with the same key): it hangs from here.
 * @param {string} id
 * @param {string} name
 * @param {Handler} onClick
 * @param {{ popover: string, ahead?: number, behind?: number, maxWidth?: number, size?: "sm" | "md", tip?: string }} options
 *   tip: its tooltip (default: the branch's name)
 */
export function branchButton(id, name, onClick, { popover, ahead = 0, behind = 0, maxWidth = 200, size = "sm", tip = name }) {
  const t = colors();
  const open = popoverOpen(popover);
  const el = h_flex()
    .id(id)
    .flex_none()
    .h(HEIGHT[size])
    .px(8)
    .gap(6)
    .items_center()
    .rounded(RADIUS.control)
    .border_1()
    .border_color(open ? t.accent : t.input)
    .when(open, (/** @type {any} */ b) => b.bg(t.selected))
    .text_size(TEXT.small)
    .text_color(t.foreground)
    .cursor_pointer()
    .hover((/** @type {any} */ s) => s.bg(t.hover))
    .tooltip(tip)
    .child(icon("git-branch", { size: ICON.sm, color: t.muted }))
    .child(div().max_w(maxWidth).truncate().font_family(mono()).child(name))
    .when(ahead > 0, (/** @type {any} */ b) => b.child(div().flex_none().text_color(t.muted).child(`↑${ahead}`)))
    .when(behind > 0, (/** @type {any} */ b) => b.child(div().flex_none().text_color(t.muted).child(`↓${behind}`)))
    .child(icon("chevron-down", { size: ICON.sm, color: t.dim }));
  return anchor(el, popover).on_click(onClick);
}

/** @typedef {{ value: number, tone: import("./tokens.js").Tone }} MeterSegment */

/** A share as a width: 0..1 clamped, NaN as 0. @param {number} v @returns {`${number}%`} */
const share = (v) => `${Math.round(Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0)) * 1000) / 10}%`;

/**
 * How full something is (usage, disk): a thin bar. The tone follows the thresholds unless given.
 * Stacked: segments side by side, each its share of the bar in its tone (modified · added · deleted files);
 * shares summing past 1 are scaled to fit, segments of 0 are left out.
 * @param {number | MeterSegment[]} value 0..1, anything outside is clamped; or the segments, each 0..1
 * @param {{ tone?: import("./tokens.js").Tone, warn?: number, bad?: number, width?: number, height?: number }} [options]
 *   warn, bad: from these values on the bar is orange, then red (default 0.7, 0.9; one value only) · width: px (default: all there is)
 */
export function meter(value, { tone: name, warn = 0.7, bad = 0.9, width, height = 4 } = {}) {
  const t = colors();
  const track = h_flex()
    .flex_none()
    .when(width != null, (/** @type {any} */ b) => b.w(width))
    .when(width == null, (/** @type {any} */ b) => b.w_full())
    .h(height)
    .rounded(height / 2)
    .bg(t.raised);
  if (Array.isArray(value)) {
    const parts = value.filter((s) => Number.isFinite(s.value) && s.value > 0);
    const scale = Math.max(
      1,
      parts.reduce((sum, s) => sum + s.value, 0),
    );
    return track.gap(2).children(
      parts.map((s) =>
        div()
          .h_full()
          .w(share(s.value / scale))
          .rounded(height / 2)
          .bg(tone(s.tone)),
      ),
    );
  }
  const v = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
  const color = tone(name ?? (v >= bad ? "blocked" : v >= warn ? "warn" : "accent"));
  return track.child(
    div()
      .h_full()
      .w(share(v))
      .rounded(height / 2)
      .bg(color),
  );
}

/**
 * A status dot: an agent's state, a build, a port.
 * @param {import("./tokens.js").Tone} name working, blocked, done, idle, accent, warn
 * @param {{ size?: number, pulse?: boolean }} [options] pulse: breathes while something runs (native, no timer)
 */
export function dot(name, { size = 8, pulse = false } = {}) {
  return div()
    .flex_none()
    .size(size)
    .rounded_full()
    .bg(tone(name))
    .when(pulse, (/** @type {any} */ b) => b.loop("opacity", { from: 0.35, to: 1, period: 1400 }));
}

const AVATAR = { sm: HEIGHT.badge, md: HEIGHT.sm };

/**
 * A person: their picture, or their initials on a color of their own.
 * @param {string} name full name ("Dzhabrail Bakhaev" → DB)
 * @param {{ image?: string | null, size?: "sm" | "md" }} [options] image: a file path Herdr can draw
 */
export function avatar(name, { image: picture, size = "sm" } = {}) {
  const t = colors();
  const px = AVATAR[size];
  if (picture) return image(picture).size(px).flex_none().rounded_full();
  const initials =
    String(name ?? "")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] ?? "")
      .join("")
      .toUpperCase() || "?";
  /** @type {import("./tokens.js").Color[]} */
  const palette = [t.ansi1, t.ansi2, t.ansi3, t.ansi4, t.ansi5, t.ansi6];
  const color = palette[[...String(name ?? "")].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) % palette.length];
  return div()
    .flex_none()
    .size(px)
    .rounded_full()
    .flex()
    .items_center()
    .justify_center()
    .bg(tint(color, 0.22))
    .text_color(color)
    .text_size(size === "sm" ? TEXT.badge - 1 : TEXT.badge)
    .font_semibold()
    .tooltip(name)
    .child(initials);
}

/**
 * A placeholder bar where text will be, while it loads; breathes natively.
 * @param {{ width?: number | `${number}%`, height?: number }} [options] width: px or a share ("60%"), default all there is
 */
export function skeleton({ width = "100%", height = 10 } = {}) {
  return div().flex_none().w(width).h(height).rounded(RADIUS.badge).bg(colors().raised).loop("opacity", { from: 0.45, to: 1, period: 1400 });
}

/**
 * A panel's header, HEIGHT.header high in every panel: icon, title, actions on the right.
 * @param {string} id
 * @param {{ title: string | any, icon?: IconName | any, actions?: any[] }} options icon: a name, or any element (a brand mark)
 */
export function panelHeader(id, { title, icon: lead, actions = [] }) {
  const t = colors();
  return h_flex()
    .id(id)
    .flex_none()
    .h(HEIGHT.header)
    .px(10)
    .gap(8)
    .items_center()
    .border_b_1()
    .border_color(t.border)
    .when(lead != null, (/** @type {any} */ b) => b.child(typeof lead === "string" ? icon(/** @type {IconName} */ (lead), { color: t.muted }) : lead))
    .child(div().flex_1().min_w(0).truncate().text_size(TEXT.title).font_semibold().text_color(t.foreground).child(title))
    .when(actions.length > 0, (/** @type {any} */ b) => b.child(h_flex().flex_none().gap(2).items_center().children(actions)));
}

/** How long a copy button shows its check. */
const COPIED_MS = 1500;
/** When each copy button was last pressed, by id. @type {Map<string, number>} */
const copiedAt = new Map();

/**
 * An icon button that copies `text`, then shows a check for a moment.
 * @param {string} id unique in the view: the check belongs to it
 * @param {string} text
 * @param {{ tip?: string, size?: "sm" | "md" }} [options]
 */
export function copyButton(id, text, { tip = "Copy", size = "sm" } = {}) {
  const copied = Date.now() - (copiedAt.get(id) ?? 0) < COPIED_MS;
  return iconButton(
    id,
    copied ? "check" : "copy",
    copied ? "Copied" : tip,
    (/** @type {any} */ _e, /** @type {any} */ cx) => {
      cx.write_to_clipboard(text);
      copiedAt.set(id, Date.now());
      cx.notify();
      cx.timer.after(COPIED_MS, (/** @type {any} */ c) => c.notify());
    },
    { size, tone: copied ? colors().done : undefined },
  );
}
