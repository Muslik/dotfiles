import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { PANELS, panelList } from "./lib/panels/panels.js";
import { actions } from "./lib/panels/keymap.js";
import { legacyIcon } from "./lib/ui/legacy-icons.js";

// Workbench > Panels: the buttons at the right of the tab row.

export class PanelsView {
  constructor(bench) {
    this.rows = panelList(bench.panels ?? []).map((p) => ({ ...p, input: InputState.new({ value: p.name, placeholder: PANELS.find((x) => x.id === p.id).name }) }));
  }

  // As kept in workbench.json: only what differs from the usual.
  value() {
    return this.rows.map((p) => {
      const usual = PANELS.find((x) => x.id === p.id).name, name = p.input.value().trim();
      return { id: p.id, ...(name && name !== usual ? { name } : {}), ...(p.hidden ? { hidden: true } : {}) };
    });
  }

  move(i, by) {
    const [row] = this.rows.splice(i, 1);
    this.rows.splice(i + by, 0, row);
  }

  render(t, k, keys, heading) {
    const seg = (id, list, current, onPick) => h_flex().p(2).gap(2).flex_none().rounded(7).border_1().border_color(t.input).children(list.map(([v, label]) =>
      div().id(`${id}-${label}`).px(9).py(3).rounded(5).cursor_pointer().text_size(11.5).when(current === v, (el) => el.bg(t.raised).text_color(t.foreground)).when(current !== v, (el) => el.text_color(t.muted))
        .on_click((_e, cx) => { onPick(v); cx.notify(); }).child(label)));
    const all = actions(keys.draft(this.value()));
    const rows = this.rows.map((p, i) => h_flex().id(`wp-${p.id}`).h(46).px(10).gap(9).items_center().when(i > 0, (el) => el.border_t(1).border_color(t.border)).when(p.hidden, (el) => el.text_color(t.dim))
      .child(v_flex().flex_none().child(this.arrow(t, `wp-up-${p.id}`, "up", i > 0, () => this.move(i, -1))).child(this.arrow(t, `wp-down-${p.id}`, "down", i < this.rows.length - 1, () => this.move(i, 1))))
      .child(svg(p.icon).size(14).flex_none().text_color(p.hidden ? t.dim : t.muted))
      .child(div().w(62).flex_none().text_color(t.dim).text_size(11.5).child(PANELS.find((x) => x.id === p.id).name))
      .child(div().id(`wp-name-${p.id}`).flex_1().min_w(80).h(28).px(8).flex().items_center().rounded(6).border_1().border_color(t.input).bg(t.raised).cursor_text()
        .child(Input.new(p.input).w_full().text_size(12).text_color(t.foreground)))
      .child(seg(`wp-show-${p.id}`, [[false, "Show"], [true, "Hide"]], p.hidden, (v) => { p.hidden = v; }))
      .child(keys.afterCap(t, `panel-${p.id}`, all.find((a) => a.id === `panel-${p.id}`)?.key ?? null, true)));
    return v_flex().gap(14)
      .child(heading("Panels", "The tabs of the sidebar at the right: order, name and key after the prefix. A hidden one still opens by its key."))
      .child(keys.conflictBar(t, k))
      .child(v_flex().rounded(10).border_1().border_color(t.border).bg(t.chrome ?? t.background).children(rows))
      .child(k.text("meta", "Changes shows only in a git repository; Tasks and PR only in Work spaces, PR when the repository is on Bitbucket.", 11.5));
  }

  arrow(t, id, dir, on, act) {
    return div().id(id).w(16).h(15).flex().items_center().justify_center().rounded(4).text_color(on ? t.muted : t.border)
      .when(on, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { act(); cx.notify(); })).child(svg(legacyIcon("bitbucket-pr/icons", dir)).size(10));
  }
}
