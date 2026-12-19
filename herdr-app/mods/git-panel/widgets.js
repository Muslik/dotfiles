import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { openOverlay, closeOverlay } from "herdr";

export const glyph = (name) => `mods/workspace-chrome/${name}.svg`;

export function ago(at) {
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return "now";
  for (const [size, unit] of [[31536000, "y"], [2592000, "mo"], [604800, "w"], [86400, "d"], [3600, "h"], [60, "m"]]) if (s >= size) return `${Math.floor(s / size)}${unit}`;
}

export const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

// A long list that draws only the rows near its viewport. Rows: { key, h, el() }, heights known.
// panel.watchScroll() redraws the part once the list moved past what was drawn.
export function longList(p, id, scroll, part, rows, { pad = 6 } = {}) {
  const [from, to] = p.stretch(scroll);
  p.drawn.set(scroll, { was: `${from}|${to}`, part });
  const out = [], at = new Map();
  let top = 0, gap = 0;
  const flush = () => { if (gap) out.push(div().h(gap).flex_shrink_0()); gap = 0; };
  for (const r of rows) {
    if (top + r.h > from && top < to) {
      flush();
      at.set(r.key, out.length);
      out.push(r.el().flex_shrink_0());
    } else gap += r.h;
    top += r.h;
  }
  flush();
  p.placed.set(scroll, at);
  return div().flex_1().min_w(0).min_h(0).relative()
    .child(v_flex().id(id).absolute().inset_0().overflow_y_scroll().track_scroll(scroll).p(pad).pb(pad ? 12 : 40).children(out))
    .child(Scrollbar.vertical(id).absolute().inset_0());
}

export function button(t, id, label, onClick, { kind = "ghost", disabled = false, tip = null, h = 26 } = {}) {
  return h_flex().id(id).h(h).px(9).gap(5).flex_none().items_center().rounded(6).text_size(12)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .when(kind === "solid" && !disabled, (el) => el.bg(t.solid).text_color(t.solid_foreground).font_medium())
    .when(kind === "strong" || (kind === "solid" && disabled), (el) => el.bg(t.raised).border_1().border_color(t.input).text_color(disabled ? t.dim : t.foreground))
    .when(kind === "danger", (el) => el.text_color(disabled ? t.dim : t.ansi1))
    .when(kind === "ghost", (el) => el.text_color(disabled ? t.dim : t.muted))
    .when(Boolean(tip), (el) => el.tooltip(tip))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => kind === "solid" ? s.opacity(0.9) : s.bg(t.hover)).on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); }))
    .child(label);
}

export function checkbox(t, id, state, onClick, tip) {
  return div().id(id).size(18).flex_none().flex().items_center().justify_center().cursor_pointer().tooltip(tip)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(div().size(13).rounded(3).flex().items_center().justify_center().border_1().border_color(state ? t.accent : t.dim)
      .when(Boolean(state), (el) => el.bg(t.accent).text_color(t.accent_foreground ?? t.background).child(svg(glyph(state === 2 ? "minus" : "check")).size(10))));
}

export const section = (t, label, aside) => h_flex().h(26).px(8).items_center().text_size(11).text_color(t.dim).child(div().flex_1().child(label)).when(Boolean(aside), (el) => el.child(aside));

// items: { label, hint?, danger?, separated?, disabled?, run(cx) }, run as the panel's task.
export function openMenu(p, items, at = "pointer") {
  const repo = p.repo;
  p.menu = items.map((it) => ({ ...it, run: (cx) => p.still(repo) && it.run(cx) }));
  openOverlay({ mod: "git-panel", kind: "popup", width: 280, height: 10 + items.reduce((h, it) => h + 30 + (it.separated ? 9 : 0), 0), at, props: { view: "menu", id: p.id } });
}

// A popup toggled by its button: a press on it while open closes it. The popup closes itself on that same press (outside
// it), so one opening within 400 ms of a close is that press and is ignored. Its copy reports the close (popupClosed)
// from close(), whatever closed it. On globalThis: the popup's copy may run a newer load of this module.
const popups = (globalThis.gitPopups ??= { open: new Map(), closedAt: new Map() });

export function togglePopup(key, spec) {
  if (popups.open.has(key)) {
    closeOverlay(popups.open.get(key));
    popups.open.delete(key);
    popups.closedAt.set(key, Date.now());
    return;
  }
  if (Date.now() - (popups.closedAt.get(key) ?? 0) < 400) return;
  popups.open.set(key, openOverlay({ ...spec, props: { ...spec.props, key } }));
}

export function popupClosed(key) {
  if (!key || !popups.open.has(key)) return;
  popups.open.delete(key);
  popups.closedAt.set(key, Date.now());
}

export function menuRow(t, id, it, onClick) {
  return v_flex().flex_shrink_0()
    .when(Boolean(it.separated), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
    .child(h_flex().id(id).h(30).px(9).gap(9).items_center().rounded(7).text_size(12.5)
      .text_color(it.disabled ? t.dim : it.danger ? t.ansi1 : t.foreground)
      .when(!it.disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .child(div().flex_1().min_w(0).truncate().child(it.label))
      .when(Boolean(it.hint), (el) => el.child(div().flex_none().max_w(150).truncate().text_size(11).text_color(t.dim).child(it.hint))));
}
