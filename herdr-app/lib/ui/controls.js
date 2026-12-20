// @ts-check
// Controls on the one scale (tokens.js): buttons, badges, segments, tabs, fields, sections and rows, empty states.
// Every function reads theme() itself and returns an element to place with .child(...).
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { HEIGHT, ICON, RADIUS, TEXT, colors, mono, tint } from "./tokens.js";
import { icon } from "./icons.js";
import { anchor, popoverOpen } from "./popover.js";

/** @typedef {import("./icons.js").IconName} IconName */
/** @typedef {(event: any, cx: any) => void} Handler */

const stop = (/** @type {any} */ _e, /** @type {any} */ cx) => cx.stop_propagation();

/**
 * A text button.
 * @param {string} id unique in the view
 * @param {string} label
 * @param {Handler} onClick
 * @param {{ kind?: "primary" | "secondary" | "ghost" | "danger", size?: "sm" | "md", icon?: IconName, disabled?: boolean, tip?: string, popover?: string }} [options]
 *   popover: the key of the popover this button toggles (it hangs from the button, and the button looks pressed while open)
 */
export function button(id, label, onClick, { kind = "secondary", size = "md", icon: iconName, disabled = false, tip, popover } = {}) {
  const t = colors();
  /** @type {{ bg: import("./tokens.js").Color | null, fg: import("./tokens.js").Color, border: import("./tokens.js").Color | null, hover: import("./tokens.js").Color }} */
  const look = {
    primary: { bg: t.accent, fg: t.accent_foreground ?? t.background, border: t.accent, hover: tint(t.accent, 0.85) },
    secondary: { bg: t.raised, fg: t.foreground, border: t.input, hover: t.hover },
    ghost: { bg: null, fg: t.muted, border: null, hover: t.hover },
    danger: { bg: tint(t.blocked, 0.14), fg: t.blocked, border: tint(t.blocked, 0.35), hover: tint(t.blocked, 0.22) },
  }[kind];
  const on = popover ? popoverOpen(popover) : false;
  let el = h_flex()
    .id(id)
    .flex_none()
    .h(HEIGHT[size])
    .px(size === "sm" ? 8 : 11)
    .gap(size === "sm" ? 5 : 6)
    .items_center()
    .rounded(RADIUS.control)
    .text_size(size === "sm" ? TEXT.meta + 0.5 : TEXT.body)
    .text_color(look.fg)
    .when(kind === "primary", (/** @type {any} */ b) => b.font_semibold())
    .when(Boolean(look.bg) || on, (/** @type {any} */ b) => b.bg(on ? t.selected : look.bg))
    .when(Boolean(look.border), (/** @type {any} */ b) => b.border_1().border_color(look.border))
    .when(Boolean(iconName), (/** @type {any} */ b) => b.child(icon(/** @type {IconName} */ (iconName), { size: size === "sm" ? ICON.sm : ICON.md })))
    .child(label)
    .when(Boolean(tip), (/** @type {any} */ b) => b.tooltip(tip));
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
 * @param {{ size?: "sm" | "md", on?: boolean, tone?: import("./tokens.js").Color, disabled?: boolean, popover?: string }} [options]
 */
export function iconButton(id, name, tip, onClick, { size = "md", on = false, tone, disabled = false, popover } = {}) {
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
    .text_color(pressed ? t.foreground : (tone ?? t.muted))
    .when(pressed, (/** @type {any} */ b) => b.bg(t.selected))
    .tooltip(tip)
    .child(icon(name, { size: size === "sm" ? ICON.sm : ICON.md }));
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
    .h(18)
    .min_w(18)
    .px(5)
    .rounded(9)
    .flex()
    .items_center()
    .justify_center()
    .text_size(TEXT.meta - 0.5)
    .bg(hot ? tint(t.blocked, 0.19) : t.raised)
    .text_color(hot ? t.blocked : t.muted)
    .child(String(n));
}

/**
 * An outlined label: a branch, "primary", a kind.
 * @param {string} text
 * @param {{ icon?: IconName, mono?: boolean }} [options]
 */
export function tag(text, { icon: iconName, mono: monospace = false } = {}) {
  const t = colors();
  return h_flex()
    .flex_none()
    .h(18)
    .px(6)
    .gap(4)
    .items_center()
    .rounded(5)
    .border_1()
    .border_color(t.input)
    .text_size(TEXT.meta - 0.5)
    .text_color(t.muted)
    .when(monospace, (/** @type {any} */ b) => b.font_family(mono()))
    .when(Boolean(iconName), (/** @type {any} */ b) => b.child(icon(/** @type {IconName} */ (iconName), { size: 11 })))
    .child(text);
}

/**
 * A status in color: an agent's state, a review waiting.
 * @param {string} text
 * @param {"working" | "blocked" | "done" | "accent" | "idle"} tone
 */
export function pill(text, tone) {
  const t = colors();
  const color = { working: t.working, blocked: t.blocked, done: t.done, accent: t.accent, idle: t.dim }[tone];
  return div()
    .flex_none()
    .h(18)
    .px(7)
    .flex()
    .items_center()
    .rounded(5)
    .text_size(TEXT.meta - 0.5)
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
    .rounded(RADIUS.control + 1)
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
          .rounded(5)
          .text_size(TEXT.meta + 0.5)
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
 * @param {Choice<V>[]} items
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
    .text_size(TEXT.meta - 0.5)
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
 * @param {{ tip?: string }} [options]
 */
export function checkbox(id, state, onClick, { tip } = {}) {
  const t = colors();
  return div()
    .id(id)
    .size(18)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .cursor_pointer()
    .when(Boolean(tip), (/** @type {any} */ el) => el.tooltip(tip))
    .on_mouse_down("left", stop)
    .on_click((/** @type {any} */ e, /** @type {any} */ cx) => {
      cx.stop_propagation();
      onClick(e, cx);
    })
    .child(
      div()
        .size(14)
        .rounded(4)
        .flex()
        .items_center()
        .justify_center()
        .border_1()
        .border_color(state ? t.accent : t.input)
        .when(Boolean(state), (/** @type {any} */ el) =>
          el.bg(t.accent).child(icon(state === 2 ? "minus" : "check", { size: 10, color: t.accent_foreground ?? t.background })),
        ),
    );
}

/**
 * A labelled fact in a details block ("Status  In review"); with onClick it is a row that leads somewhere.
 * @param {string} id
 * @param {string} label
 * @param {any} value text or an element
 * @param {{ onClick?: Handler, go?: string }} [options] go: what the row opens ("Review"), shown with a chevron
 */
export function fact(id, label, value, { onClick, go } = {}) {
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
    .child(div().w(88).flex_none().text_color(t.dim).child(label))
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
