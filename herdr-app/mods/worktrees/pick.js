import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle, Scrollbar } from "gpui-base";
import { props, settings, closeOverlay } from "herdr";
import { performAndClose } from "./actions.js";

const ICONS = "mods/workspace-chrome/";
const PICK = { row: 30, chrome: 122, max: 460 };

// A worktree list with a filter. Props: { title, items: [{ label, hint?, icon?, action }], footer: item }.
export class Pick {
  constructor() {
    this.at = 0;
    this.scroll = ScrollHandle.new();
    this.filter = InputState.new({ placeholder: "Find a worktree…" });
    this.filter.on("change", (_e, cx) => { this.at = 0; this.scroll.scroll_to_item(0); cx.notify(); });
    this.filter.on("submit", (_e, cx) => { const it = this.matches()[this.at]; if (it) this.choose(it, cx); });
  }

  focus() { this.filter.focus(); }

  matches() {
    const words = this.filter.value().toLowerCase().split(/\s+/).filter(Boolean);
    return (props()?.items ?? []).filter((it) => words.every((w) => it.label.toLowerCase().includes(w)));
  }

  choose(it, cx) {
    const id = props()?.overlay;
    performAndClose(it.action, cx, () => closeOverlay(id));
  }

  row(t, it, id, on) {
    return h_flex().id(id).h(PICK.row).px(8).gap(9).items_center().rounded(7).cursor_pointer().flex_shrink_0()
      .when(on, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.choose(it, cx))
      .child(svg(`${ICONS}${it.icon ?? "git-branch"}.svg`).size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().min_w(0).truncate().font_family(settings().font ?? "JetBrains Mono").text_size(12).child(it.label))
      .when(Boolean(it.hint), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(it.hint)));
  }

  render(t) {
    const p = props() ?? {}, all = p.items ?? [], rows = this.matches();
    return v_flex().w_full().h(Math.min(PICK.max, PICK.chrome + all.length * PICK.row)).p(6).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key !== "up" && e.key !== "down") return;
        cx.stop_propagation();
        this.at = Math.max(0, Math.min(rows.length - 1, this.at + (e.key === "down" ? 1 : -1)));
        this.scroll.scroll_to_item(this.at);
        cx.notify();
      })
      .child(h_flex().h(24).px(8).flex_none().items_center().text_size(11).text_color(t.dim).child(div().flex_1().min_w(0).truncate().child(p.title ?? ""))
        .child(rows.length === all.length ? String(all.length) : `${rows.length} of ${all.length}`))
      .child(h_flex().h(32).px(9).gap(7).flex_none().items_center().rounded(7).border_1().border_color(t.input)
        .child(svg(`${ICONS}search.svg`).size(12).flex_none().text_color(t.dim)).child(Input.new(this.filter).flex_1().min_w(0).text_color(t.foreground)))
      .child(div().flex_1().min_h(0).mt(5).relative()
        .child(v_flex().id("wp-list").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll)
          .children(rows.map((it, i) => this.row(t, it, `wp-${it.label}`, i === this.at)))
          .when(!rows.length, (el) => el.child(div().p(8).text_color(t.dim).child(all.length ? "Nothing matches" : "No worktrees yet"))))
        .child(Scrollbar.vertical("wp-list").absolute().inset_0()))
      .when(Boolean(p.footer), (el) => el.child(div().mx(7).my(4).h(1).flex_none().bg(t.border)).child(this.row(t, p.footer, "wp-footer", false)));
  }
}
