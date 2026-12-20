import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { PANELS, panelList } from "./lib/panels/panels.js";
import { actions } from "./lib/actions/registry.js";
import { ICON, RADIUS, TEXT } from "./lib/ui/tokens.js";
import { field, iconButton, segments } from "./lib/ui/controls.js";

// Workbench > Panels: the buttons at the right of the tab row.

/** @typedef {any} El */
/** @typedef {any} Cx */
/** @typedef {Record<string, import("./lib/ui/tokens.js").Color>} Theme */
/** @typedef {import("./keys-view.js").KeysView} KeysView */

/** Workbench › Panels: the panels' order, names and visibility, edited as a draft until saved. */
export class PanelsView {
  /** @param {Partial<import("./lib/config/workbench.js").WorkbenchConfig>} bench workbench.json as saved */
  constructor(bench) {
    this.rows = panelList(bench.panels ?? []).map((p) => ({
      ...p,
      input: InputState.new({ value: p.name, placeholder: PANELS.find((x) => x.id === p.id).name }),
    }));
  }

  /**
   * As kept in workbench.json: only what differs from the usual.
   * @returns {{ id: string, name?: string, hidden?: boolean }[]}
   */
  value() {
    return this.rows.map((p) => {
      const usual = PANELS.find((x) => x.id === p.id).name,
        name = p.input.value().trim();
      return { id: p.id, ...(name && name !== usual ? { name } : {}), ...(p.hidden ? { hidden: true } : {}) };
    });
  }

  /** @param {number} i @param {number} by */
  move(i, by) {
    const [row] = this.rows.splice(i, 1);
    this.rows.splice(i + by, 0, row);
  }

  /**
   * @param {Theme} t
   * @param {KeysView} keys the Keys section: its draft, conflicts and key caps
   * @param {(title: string, text: string) => El} heading
   * @returns {El}
   */
  render(t, keys, heading) {
    const all = actions(keys.draft(this.value()));
    const rows = this.rows.map((p, i) =>
      h_flex()
        .id(`wp-${p.id}`)
        .h(46)
        .px(10)
        .gap(9)
        .items_center()
        .when(i > 0, (el) => el.border_t(1).border_color(t.border))
        .when(p.hidden, (el) => el.text_color(t.dim))
        .child(
          h_flex()
            .flex_none()
            .child(
              iconButton(
                `wp-up-${p.id}`,
                "chevron-up",
                "Move up",
                (_e, cx) => {
                  this.move(i, -1);
                  cx.notify();
                },
                { size: "sm", disabled: i === 0 },
              ),
            )
            .child(
              iconButton(
                `wp-down-${p.id}`,
                "chevron-down",
                "Move down",
                (_e, cx) => {
                  this.move(i, 1);
                  cx.notify();
                },
                { size: "sm", disabled: i === this.rows.length - 1 },
              ),
            ),
        )
        .child(
          svg(p.icon)
            .size(ICON.md)
            .flex_none()
            .text_color(p.hidden ? t.dim : t.muted),
        )
        .child(
          div()
            .w(62)
            .flex_none()
            .text_color(t.dim)
            .text_size(TEXT.meta)
            .child(PANELS.find((x) => x.id === p.id).name),
        )
        .child(
          div()
            .flex_1()
            .min_w(80)
            .child(field(`wp-name-${p.id}`, Input.new(p.input).w_full().text_color(t.foreground))),
        )
        .child(
          segments(
            `wp-show-${p.id}`,
            [
              { value: "show", label: "Show" },
              { value: "hide", label: "Hide" },
            ],
            p.hidden ? "hide" : "show",
            (v, cx) => {
              p.hidden = v === "hide";
              cx.notify();
            },
          ),
        )
        .child(keys.afterCap(t, `panel-${p.id}`, all.find((a) => a.id === `panel-${p.id}`)?.key ?? null, true)),
    );
    return v_flex()
      .gap(14)
      .child(heading("Panels", "The tabs of the sidebar at the right: order, name and key after the prefix. A hidden one still opens by its key."))
      .child(keys.conflictBar(t))
      .child(v_flex().rounded(RADIUS.dialog).border_1().border_color(t.border).bg(t.chrome).children(rows))
      .child(
        div()
          .text_size(TEXT.meta)
          .text_color(t.dim)
          .child("Changes shows only in a git repository; Tasks and PR only in Work spaces, PR when the repository is on Bitbucket."),
      );
  }
}
