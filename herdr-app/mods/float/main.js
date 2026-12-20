import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, shared, theme, closeOverlay, checking } from "herdr";
import { FLOATS, dockFloat, forgetFloat } from "./lib/panels/panels.js";

// The bar of a floated pane's window: drag the window by it, put the pane back into its tab, or close it.
export default class FloatBar extends View {
  // A window whose pane was put back, closed or forgotten closes itself (a kept window comes back at start otherwise).
  init(_props, cx) {
    if (checking()) return;
    cx.timer.every(500, () => { const p = props() ?? {}; if (!(shared(FLOATS) ?? {})[p.key]) closeOverlay(p.overlay); });
  }

  button(t, id, icon, label, onClick) {
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(); })
      .child(svg(`assets/icons/${icon}.svg`).size(14));
  }

  render() {
    const t = theme(), p = props() ?? {}, info = (shared(FLOATS) ?? {})[p.key];
    const close = () => { forgetFloat(p.key); closeOverlay(p.overlay); };
    return h_flex().id("float-bar").size_full().px(10).gap(8).items_center().bg(t.chrome).border_b_1().border_color(t.border).text_size(12.5)
      .child(svg("assets/icons/grip-vertical.svg").size(14).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(info?.title ?? "Pane"))
      .when(Boolean(info), (el) => el.child(this.button(t, "float-dock", "dock", "Put it back into its tab", () => { dockFloat(p.key); closeOverlay(p.overlay); })))
      .child(this.button(t, "float-close", "x", "Close", close));
  }
}
