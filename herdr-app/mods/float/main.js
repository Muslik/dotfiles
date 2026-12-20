import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, closeOverlay, checking } from "herdr";
import { shared } from "./lib/config/state.js";
import { TEXT, colors } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { iconButton } from "./lib/ui/controls.js";
import { FLOATS, dockFloat, forgetFloat } from "./lib/panels/panels.js";

// The bar of a floated pane's window: drag the window by it, put the pane back into its tab, or close it.
export default class FloatBar extends View {
  // A window whose pane was put back, closed or forgotten closes itself (a kept window comes back at start otherwise).
  init(_props, cx) {
    if (checking()) return;
    cx.timer.every(500, () => {
      const p = props() ?? {};
      if (!(shared(FLOATS) ?? {})[p.key]) closeOverlay(p.overlay);
    });
  }

  render() {
    const t = colors(),
      p = props() ?? {},
      info = (shared(FLOATS) ?? {})[p.key];
    const close = () => {
      forgetFloat(p.key);
      closeOverlay(p.overlay);
    };
    return h_flex()
      .id("float-bar")
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.chrome)
      .border_b_1()
      .border_color(t.border)
      .text_size(TEXT.body)
      .child(icon("grip-vertical", { color: t.dim }))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .font_medium()
          .text_color(t.foreground)
          .child(info?.title ?? "Pane"),
      )
      .when(Boolean(info), (el) =>
        el.child(
          iconButton(
            "float-dock",
            "panel-right-close",
            "Put it back into its tab",
            () => {
              dockFloat(p.key);
              closeOverlay(p.overlay);
            },
            { size: "sm" },
          ),
        ),
      )
      .child(iconButton("float-close", "x", "Close", close, { size: "sm" }));
  }
}
