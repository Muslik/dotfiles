import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { props, theme, closeOverlay, home } from "herdr";
import { GitPanel } from "./panel.js";
import { BranchPopup } from "./branches.js";
import { panels } from "./registry.js";
import { initRepo } from "./git.js";
import { button, menuRow, popupClosed } from "./widgets.js";
import { activeSpace, gitSource, openSide } from "./panels.js";

// Git for the checkout of the terminal in use, a tab of the sidebar: history, commit diffs, staging, commits, branches, merge / rebase and conflicts.
// Props: none, the panel · { view, id } a popup of panel `id` · { view: "init", cwd, on } offers to make a repository.
export default class GitMod extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.view === "branches") this.branches = new BranchPopup(cx, panels.get(p.id));
    if (p.view) return;
    this.panel = new GitPanel(cx, { cwd: gitSource()?.cwd, on: activeSpace()?.machine });
    this.root = this.panel.mount(cx);
  }

  close() {
    popupClosed(props()?.key);
    this.panel?.close();
  }

  initView(t, p) {
    const make = (cx) => {
      if (this.making) return;
      this.making = true;
      cx.notify();
      cx.spawn(async (cx) => {
        try {
          await initRepo(p.cwd, p.on);
          openSide("git");
          closeOverlay(p.overlay);
        } catch (e) { this.making = false; this.failed = String(e?.message ?? e); cx.notify(); }
      });
    };
    const short = !p.on && p.cwd.startsWith(home()) ? `~${p.cwd.slice(home().length)}` : p.cwd;
    return v_flex().w_full().p(12).gap(8).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .child(div().font_semibold().child("Not a git repository yet"))
      .child(div().truncate().text_size(11.5).text_color(t.dim).tooltip(p.cwd).child(short))
      .when(short === "~", (el) => el.child(div().whitespace_normal().text_size(11.5).text_color(t.ansi3).child("Your home folder: everything in it would count as part of the repository.")))
      .when(Boolean(this.failed), (el) => el.child(div().whitespace_normal().text_size(11.5).text_color(t.ansi1).child(this.failed)))
      .child(button(t, "gi-make", this.making ? "Creating…" : "Initialize repository", (_e, cx) => make(cx), { kind: "solid", h: 30, disabled: Boolean(this.making) }).justify_center());
  }

  render(cx) {
    const p = props() ?? {}, t = theme();
    if (this.root) return div().size_full().child(this.root);
    if (this.branches) return this.branches.render(t, cx);
    if (p.view === "init") return this.initView(t, p);
    if (p.view !== "menu") return div();
    const owner = panels.get(p.id);
    return v_flex().w_full().p(5).bg(t.popover).children((owner?.menu ?? []).map((it, i) =>
      menuRow(t, `gm-${i}`, it, () => { closeOverlay(p.overlay); owner.act(it.run); })));
  }
}
