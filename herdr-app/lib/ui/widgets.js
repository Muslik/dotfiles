import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { settings } from "herdr";

// Small form pieces for the worktrees dialogs, in the Workbench look (ui.js rules).

export const mono = () => settings().font ?? "JetBrains Mono";

export function programIcon(p, size, t) {
  if (!p?.icon) return div().size(size).flex_none();
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(t.foreground) : image(p.icon).size(size).flex_none();
}

export function label(t, text, aside) {
  return h_flex()
    .mb(6)
    .items_center()
    .child(div().flex_1().text_size(11).text_color(t.dim).child(text))
    .when(Boolean(aside), (el) => el.child(aside));
}

export function field(t, id, input, { monospace = false, invalid = false } = {}) {
  return div()
    .id(id)
    .h(32)
    .px(10)
    .flex()
    .items_center()
    .rounded(7)
    .border_1()
    .border_color(invalid ? t.ansi1 : t.input)
    .bg(t.raised)
    .cursor_text()
    .when(monospace, (x) => x.font_family(mono()).text_size(12))
    .child(Input.new(input).w_full().text_color(t.foreground));
}

export function segments(t, id, list, current, onPick) {
  return h_flex()
    .p(2)
    .gap(2)
    .rounded(7)
    .border_1()
    .border_color(t.input)
    .children(
      list.map(([value, text]) =>
        div()
          .id(`${id}-${value}`)
          .px(9)
          .py(3)
          .rounded(5)
          .cursor_pointer()
          .text_size(11.5)
          .when(current === value, (el) => el.bg(t.raised).text_color(t.foreground))
          .when(current !== value, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
          .on_click((_e, cx) => {
            onPick(value);
            cx.notify();
          })
          .child(text),
      ),
    );
}

export function tabs(t, id, list, current, onPick) {
  return h_flex()
    .gap(16)
    .border_b(1)
    .border_color(t.border)
    .children(
      list.map(([value, text]) =>
        div()
          .id(`${id}-${value}`)
          .pb(6)
          .cursor_pointer()
          .border_b_2()
          .border_color(current === value ? t.foreground : t.background)
          .text_color(current === value ? t.foreground : t.muted)
          .on_click((_e, cx) => {
            onPick(value);
            cx.notify();
          })
          .child(text),
      ),
    );
}

// A select: the current value as a field; open, its options drop below it (inside the dialog).
export function select(t, id, { open, onToggle, current, items, onPick, width }) {
  return v_flex()
    .relative()
    .when(Boolean(width), (el) => el.w(width))
    .child(
      h_flex()
        .id(id)
        .h(32)
        .px(10)
        .gap(8)
        .items_center()
        .rounded(7)
        .border_1()
        .border_color(open ? t.muted : t.input)
        .bg(t.raised)
        .cursor_pointer()
        .on_click((_e, cx) => {
          onToggle();
          cx.notify();
        })
        .child(h_flex().flex_1().min_w(0).gap(8).items_center().child(current))
        .child(svg("mods/bitbucket-pr/icons/down.svg").size(12).text_color(t.dim)),
    )
    .when(open, (el) =>
      el.child(
        list(t, `${id}-list`, items, (it, cx) => {
          onPick(it, cx);
          onToggle();
          cx.notify();
        }).mt(4),
      ),
    );
}

// Options under a field (select, autocomplete). Part of the flow: an absolute list would lie under what is
// drawn after it. Its wheel stays its own, or whatever is behind would scroll too. Items: { id, label, icon?, hint?, disabled?, mono? }.
export function list(t, id, items, onPick) {
  return v_flex()
    .id(`${id}-wheel`)
    .on_scroll_wheel((_e, cx) => cx.stop_propagation())
    .child(
      v_flex()
        .id(id)
        .max_h(260)
        .overflow_y_scroll()
        .p(4)
        .rounded(8)
        .border_1()
        .border_color(t.input)
        .bg(t.popover)
        .shadow_lg()
        .children(
          items.length
            ? items.map((it, n) =>
                h_flex()
                  .id(`${id}-${n}`)
                  .h(30)
                  .px(8)
                  .gap(8)
                  .items_center()
                  .rounded(6)
                  .flex_shrink_0()
                  .text_color(it.disabled ? t.dim : t.foreground)
                  .when(!it.disabled, (el) =>
                    el
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => onPick(it, cx)),
                  )
                  .when(Boolean(it.icon), (el) => el.child(it.icon))
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .when(Boolean(it.mono), (x) => x.font_family(mono()).text_size(12))
                      .child(it.label),
                  )
                  .when(Boolean(it.hint), (el) => el.child(div().flex_none().max_w(200).truncate().text_size(11).text_color(t.dim).child(it.hint))),
              )
            : [div().px(8).py(6).text_size(12).text_color(t.dim).child("Nothing matches")],
        ),
    );
}

// Cyrillic to Latin, for branch names made from task titles.
const MAP = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
};
export function slug(text, max = 40) {
  const latin = [...(text ?? "").toLowerCase()].map((c) => MAP[c] ?? c).join("");
  const s = latin
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return s.length <= max ? s : s.slice(0, max).replace(/-[^-]*$/, "");
}
