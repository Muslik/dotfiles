import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, nextCommand } from "herdr";
import { RADIUS, TEXT, mono, colors } from "./lib/ui/tokens.js";
import { button } from "./lib/ui/controls.js";
import { DIGITS, actions, chord, keyAction, perform, prefix, pretty } from "./lib/actions/registry.js";

// tmux-style prefix, ported from ~/.config/herdr/config.toml ([keys], prefix = ctrl+a). The actions are in
// lib/actions/registry.js. The headless copy (props.launcher, always in the layout) runs any of them by id:
// "prefix-keys.<id>" in keys.json and the palette ("prefix-keys.open" opens the popup). In the popup the next key runs
// one action and closes it.

// Shared by the copies: while the popup is open it takes the commands, so none runs twice.
const popup = { open: false };

/** @typedef {any} El */
/** @typedef {any} Cx */
/** @typedef {import("./lib/actions/registry.js").Action} Action */

/** @type {Record<string, string>} */
const RESIZE = { h: "left", j: "down", k: "up", l: "right" };

/** The prefix popup (one key runs an action, or resizes panes in resize mode), or with props.launcher the headless runner of `prefix-keys.<id>`. */
export default class PrefixKeys extends View {
  /** @param {unknown} _props @param {Cx} cx */
  init(_props, cx) {
    this.launcher = props()?.launcher === true;
    if (this.launcher) {
      cx.spawn(async () => {
        for (;;) {
          const command = await nextCommand();
          if (!popup.open) perform(command);
        }
      });
      return;
    }
    this.mode = props()?.mode === "resize" ? "resize" : "prefix";
    this.handle = cx.focus_handle();
    this.handle.focus();
    popup.open = true;
    cx.spawn(async () => {
      for (;;) this.fire(await nextCommand());
    });
  }

  close() {
    if (!this.launcher) popup.open = false;
  }

  /** @param {string | Action} action */
  fire(action) {
    closeOverlay(props()?.overlay);
    perform(action);
  }

  /** @param {any} e @param {Cx} cx */
  key(e, cx) {
    const key = chord(e);
    if (!key) return;
    if (this.mode === "resize") {
      const base = key.replace(/^shift-/, "");
      if (RESIZE[base]) run("pane.resize", { direction: RESIZE[base], px: key.startsWith("shift-") ? 120 : 40 });
      else if (["escape", "enter", "q"].includes(key)) closeOverlay(props()?.overlay);
      return;
    }
    const action = keyAction(key);
    if (action?.id === "resize") {
      this.mode = "resize";
      cx.notify();
    } else if (action) {
      this.fire(action);
    } else {
      closeOverlay(props()?.overlay);
    }
  }

  render() {
    if (this.launcher) return div();
    const t = colors();
    const keycap = (/** @type {string} */ k) =>
      div()
        .px(5)
        .h(18)
        .min_w(18)
        .flex()
        .items_center()
        .justify_center()
        .rounded(RADIUS.control)
        .bg(t.raised)
        .font_family(mono())
        .text_size(TEXT.meta)
        .text_color(t.foreground)
        .child(pretty(k));
    const root = v_flex()
      .id("prefix-keys")
      .size_full()
      .p(12)
      .gap(10)
      .bg(t.popover)
      .text_size(TEXT.body)
      .track_focus(this.handle)
      .on_key_down((/** @type {any} */ e, /** @type {Cx} */ cx) => {
        cx.stop_propagation();
        this.key(e, cx);
      });
    if (this.mode === "resize") {
      return root.child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().font_semibold().text_color(t.accent).child("RESIZE"))
          .child(div().text_color(t.muted).child("h j k l by 40px, ⇧ for 120px · Esc to finish")),
      );
    }
    const all = actions()
        .filter((a) => a.key && !a.id.startsWith("find"))
        .map((a) => [a.key, a.label, a.group]),
      rows = [...all, ...DIGITS];
    const block = (/** @type {string} */ g) =>
      v_flex()
        .gap(3)
        .child(div().text_size(TEXT.meta).text_color(t.dim).mb(2).child(g.toUpperCase()))
        .children(
          rows
            .filter((x) => x[2] === g)
            .map(([k, label]) => h_flex().gap(7).items_center().child(keycap(k)).child(div().min_w(0).truncate().text_color(t.muted).child(label))),
        );
    const columns = [["Panes"], ["Tabs", "Agents"], ["Spaces"], ["Panels", "Other"], ["My commands"]]
      .map((c) => c.filter((g) => rows.some((x) => x[2] === g)))
      .filter((c) => c.length);
    return root
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().font_semibold().text_color(t.accent).child("PREFIX"))
          .child(
            div()
              .flex_1()
              .text_color(t.dim)
              .child(`${pretty(prefix())} · any other key cancels`),
          )
          .child(
            button(
              "pk-edit",
              "Change keys…",
              () => {
                closeOverlay(props()?.overlay);
                openOverlay({ mod: "workbench", kind: "dialog", width: 880, height: 620, props: { section: "keys" } });
              },
              { kind: "ghost", size: "sm" },
            ),
          ),
      )
      .child(
        h_flex()
          .gap(14)
          .items_start()
          .children(columns.map((c) => v_flex().gap(14).w(158).flex_none().children(c.map(block)))),
      );
  }
}
