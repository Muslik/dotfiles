import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { legacyIcon } from "./legacy-icons.js";

// The visual language every screen of this mod uses (PR panel, PR window, task board), in Herdr's own
// terms. Rules:
//  1. One accent per screen: a solid button only in a dialog or the selected object's pane, never in lists.
//  2. Hierarchy by text color: primary = the thing itself, secondary = supporting, meta = keys, branches, counts.
//  3. Color only as dots and icons from the theme; no colored text or tinted plates (errors aside).
//  4. Actions in place: row/card icons on hover, the rest in a "⋯" popover (Herdr's menu look) or the selected pane.
//  5. Spacing 4/8/12/16; text 11 (meta) / 12.5 (body) / 15 (object title).

export const icon = (name) => legacyIcon("bitbucket-pr/icons", name);

// The control last pressed, so a menu it opens hangs from it rather than from wherever the pointer is.
let anchor = null;
const press = (e, cx) => {
  if (e.bounds) anchor = { ...e.bounds, at: Date.now() };
  cx.stop_propagation();
};
export const SIZE = { meta: 11, body: 12.5, title: 15 };

export function ui(t, mono) {
  const color = { primary: t.foreground, secondary: t.muted, meta: t.dim, accent: t.accent, danger: t.ansi1 };
  const stop = (_e, cx) => cx.stop_propagation();
  const k = {
    color,
    text: (role, content, size) =>
      div()
        .text_color(color[role] ?? role)
        .when(Boolean(size), (el) => el.text_size(size))
        .child(content),
    mono: (content, role = "meta") => div().font_family(mono).text_size(SIZE.meta).text_color(color[role]).child(content),

    // solid: the one accent of the screen; secondary: a bordered neutral button; ghost: text only.
    button: (id, label, onClick, { kind = "secondary", name, disabled = false } = {}) =>
      h_flex()
        .id(id)
        .h(28)
        .px(11)
        .gap(6)
        .items_center()
        .rounded(7)
        .text_size(12)
        .flex_none()
        .on_mouse_down("left", press)
        .when(kind === "solid", (el) => el.bg(t.solid).text_color(t.solid_foreground).font_medium())
        .when(kind === "secondary", (el) =>
          el
            .bg(t.raised)
            .border_1()
            .border_color(t.input)
            .text_color(disabled ? t.dim : t.foreground),
        )
        .when(kind === "ghost", (el) => el.text_color(disabled ? t.dim : t.muted))
        .when(!disabled, (el) =>
          el
            .cursor_pointer()
            .hover((s) => (kind === "solid" ? s.opacity(0.9) : s.bg(t.hover).text_color(t.foreground)))
            .on_click(onClick),
        )
        .when(Boolean(name), (el) => el.child(svg(icon(name)).size(13)))
        .child(label),

    iconButton: (id, name, label, onClick, { tone } = {}) =>
      div()
        .id(id)
        .size(26)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(6)
        .cursor_pointer()
        .text_color(tone ?? t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", press)
        .tooltip(label)
        .on_click(onClick)
        .child(svg(icon(name)).size(14)),

    dot: (c, size = 7) =>
      div()
        .size(size)
        .flex_none()
        .rounded(size / 2)
        .bg(c),
    square: (c, size = 8) => div().size(size).flex_none().rounded(2).bg(c),

    // A dim metadata item: icon + text.
    meta: (name, content) =>
      h_flex()
        .gap(4)
        .items_center()
        .min_w(0)
        .text_size(SIZE.meta)
        .text_color(t.dim)
        .when(Boolean(name), (el) => el.child(svg(icon(name)).size(11).flex_none()))
        .child(div().min_w(0).truncate().child(content)),

    // An outlined label for a role ("review", "test").
    tag: (content) =>
      div().h(17).px(5).flex_none().flex().items_center().rounded(5).border_1().border_color(t.input).text_size(10.5).text_color(t.muted).child(content),

    // A labelled fact; with onClick it is a row that leads somewhere ("Review →").
    fact: (id, label, value, { onClick, go } = {}) =>
      h_flex()
        .id(id)
        .h(30)
        .px(8)
        .mx(-8)
        .gap(10)
        .items_center()
        .rounded(7)
        .text_size(12)
        .when(Boolean(onClick), (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click(onClick),
        )
        .child(div().w(88).flex_none().text_color(t.dim).child(label))
        .child(h_flex().flex_1().min_w(0).gap(6).items_center().child(value))
        .when(Boolean(go), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${go} →`))),

    tabs: (id, items, current, onPick) =>
      h_flex()
        .gap(2)
        .children(
          items.map(([value, label]) =>
            div()
              .id(`${id}-${value}`)
              .px(10)
              .py(8)
              .cursor_pointer()
              .border_b_2()
              .border_color(current === value ? t.foreground : t.background)
              .text_color(current === value ? t.foreground : t.muted)
              .on_click((_e, cx) => onPick(value, cx))
              .child(label),
          ),
        ),

    sectionHeader: (content, aside) =>
      h_flex()
        .px(6)
        .pb(6)
        .gap(7)
        .items_center()
        .text_size(11.5)
        .text_color(t.muted)
        .child(content)
        .when(aside != null, (el) => el.child(div().text_color(t.dim).child(String(aside)))),
  };
  return k;
}
