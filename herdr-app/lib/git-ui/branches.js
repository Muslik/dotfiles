import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle, Scrollbar } from "gpui-base";
import { loadBranches } from "./git.js";
import { ago, glyph } from "./widgets.js";

function menuRow(t, id, it, onClick) {
  return v_flex().flex_shrink_0()
    .when(Boolean(it.separated), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
    .child(h_flex().id(id).h(30).px(9).gap(9).items_center().rounded(7).text_size(12.5)
      .text_color(it.disabled ? t.dim : it.danger ? t.ansi1 : t.foreground)
      .when(!it.disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .child(div().flex_1().min_w(0).truncate().child(it.label))
      .when(Boolean(it.hint), (el) => el.child(div().flex_none().max_w(150).truncate().text_size(11).text_color(t.dim).child(it.hint))));
}

const SHOWN = 150;
export const HEIGHT = 460;

// The branch list under the branch button (a kit popover: made in its setup, drawn by its content):
// filter, checkout, and a page of actions for one branch.
export class BranchPopup {
  constructor(cx, owner) {
    this.owner = owner;
    this.repo = owner?.repo;
    this.list = null;
    this.at = 0;
    this.scroll = ScrollHandle.new();
    this.filter = InputState.new({ placeholder: "Filter branches…" });
    this.filter.on("change", (_e, cx) => { this.at = 0; cx.notify(); });
    this.filter.on("submit", () => { const b = this.matches()[this.at]; if (b) this.go(b); });
    this.filter.focus();
    if (owner) cx.spawn(async (cx) => {
      try {
        this.list = await loadBranches(this.repo);
        // Checking out a remote branch means its local one, when there is one.
        const local = this.list.filter((b) => b.local), own = (b) => b.name.slice(b.name.indexOf("/") + 1);
        for (const b of this.list) if (!b.local) b.twin = local.find((l) => l.name === own(b) && (!l.upstream || l.upstream === b.name || own({ name: l.upstream }) !== l.name)) ?? null;
      } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  matches() {
    const q = this.filter.value().trim().toLowerCase(), all = this.list ?? [];
    return all.filter((b) => b.name.toLowerCase().includes(q)).sort((a, b) => Number(b.current) - Number(a.current) || Number(b.local) - Number(a.local)).slice(0, SHOWN);
  }

  pick(fn) {
    this.close?.();
    this.owner.act((cx) => this.owner.still(this.repo) && fn(cx));
  }

  go(b) { this.pick((cx) => this.owner.show(b, cx)); }

  actions(b) {
    const o = this.owner, own = b.twin ?? b, here = o.status?.branch ?? "HEAD", busy = Boolean(o.op);
    return [
      !own.current && (own.worktree ? { label: "Go to its tab", hint: own.worktree.split("/").at(-1), run: () => o.openWorktree(own.worktree) }
        : { label: b.twin ? `Checkout ${own.name}` : "Checkout here", disabled: busy, run: (cx) => o.checkout(own, cx) }),
      { label: "New branch from here…", disabled: busy, run: (cx) => o.askBranch(b.name, cx) },
      !b.current && { label: `Merge into ${here}`, separated: true, disabled: busy, run: (cx) => o.integrate("merge", b.name, cx) },
      !b.current && { label: `Rebase ${here} onto ${b.name}`, disabled: busy || !o.status?.branch, run: (cx) => o.integrate("rebase", b.name, cx) },
      !b.current && { label: "Compare with working tree", disabled: busy || o.conflictMode(), run: (cx) => o.compare(b.sha, b.name, cx) },
      { label: "Copy name", separated: true, run: (cx) => cx.write_to_clipboard(b.name) },
      b.local && { label: "Rename…", run: (cx) => o.askRename(b.name, cx) },
      b.local && !b.current && !b.worktree && { label: "Delete…", danger: true, run: (cx) => o.askDelete(b, cx) },
    ].filter(Boolean);
  }

  render(t, close) {
    this.close = close;
    const frame = v_flex().w_full().h(HEIGHT).p(6).bg(t.popover).text_color(t.foreground).text_size(12.5);
    if (!this.owner) return frame;
    if (this.page) {
      return frame.child(h_flex().id("gb-back").h(30).px(6).gap(6).items_center().rounded(7).cursor_pointer().hover((s) => s.bg(t.hover)).text_color(t.muted)
        .on_click((_e, cx) => { this.page = null; cx.notify(); }).child(svg(glyph("chevron-left")).size(13)).child(div().min_w(0).truncate().child(this.page.name)))
        .children(this.actions(this.page).map((it, i) => menuRow(t, `gb-a-${i}`, it, () => this.pick(it.run))));
    }
    const rows = this.matches(), children = [];
    let group = null;
    rows.forEach((b, i) => {
      const name = b.local ? "LOCAL" : "REMOTE";
      if (name !== group) children.push(div().px(8).pt(8).pb(3).text_size(10.5).text_color(t.dim).child(group = name));
      children.push(h_flex().id(`gb-${b.local ? "l" : "r"}-${b.name}`).h(28).px(8).gap(7).items_center().rounded(6).cursor_pointer()
        .when(i === this.at, (el) => el.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click(() => this.go(b)).on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.page = b; cx.notify(); })
        .child(b.current ? svg(glyph("check")).size(12).flex_none().text_color(t.accent) : div().w(12).flex_none())
        .child(div().flex_1().min_w(0).truncate().child(b.name))
        .child(div().flex_none().max_w(170).truncate().text_size(11).text_color(t.dim).child(
          b.worktree && !b.current ? "worktree" : b.track ? b.track.replace("ahead ", "↑").replace("behind ", "↓").replace(",", "") : ago(b.at)))
        .child(div().id(`gb-more-${b.local ? "l" : "r"}-${b.name}`).size(20).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim)
          .hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip("Checkout, merge, rebase…").on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.page = b; cx.notify(); }).child(svg(glyph("chevron-right")).size(11))));
    });
    return frame.on_key_down((e, cx) => {
      if (e.key !== "up" && e.key !== "down") return;
      cx.stop_propagation();
      this.at = Math.max(0, Math.min(rows.length - 1, this.at + (e.key === "down" ? 1 : -1)));
      this.scroll.scroll_to_item(this.at + (rows[this.at]?.local || !rows.some((b) => b.local) ? 1 : 2));
      cx.notify();
    })
      .child(div().h(32).px(9).flex().items_center().flex_none().rounded(7).border_1().border_color(t.input).child(Input.new(this.filter).w_full().text_color(t.foreground)))
      .child(div().pt(4).flex_none().child(menuRow(t, "gb-new", { label: "New branch from HEAD…", disabled: Boolean(this.owner.op) }, () => this.pick((cx) => this.owner.askBranch("HEAD", cx)))))
      .child(div().flex_none().child(menuRow(t, "gb-fetch", { label: "Fetch", hint: "git fetch --prune", disabled: this.owner.job?.state === "running" }, () => this.pick((cx) => this.owner.command("Fetching", ["fetch", "--prune"], cx)))))
      .child(div().flex_1().min_h(0).relative()
        .child(v_flex().id("gb-list").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).children(children.map((c) => c.flex_shrink_0()))
          .when(!rows.length, (el) => el.child(div().p(9).text_color(this.error ? t.ansi1 : t.dim).child(this.error ?? (this.list ? "No such branch" : "Loading…")))))
        .child(Scrollbar.vertical("gb-list").absolute().inset_0()))
      .child(div().flex_none().px(8).pt(6).text_size(11).text_color(t.dim).child(rows.length === SHOWN ? `First ${SHOWN} of ${this.list.length}: type to narrow · › for actions` : "Click to look at a branch · › for checkout, merge, rebase"));
  }
}
