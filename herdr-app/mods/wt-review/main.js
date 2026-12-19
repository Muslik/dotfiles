import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { nextCommand, checking, theme, window, props, panes, spaces, closeOverlay, home, run } from "herdr";
import { LocalReview } from "./local-review.js";
import { checkoutOf } from "./worktrees-git.js";
import { activeSpace, gitSource, sideShown, takeFocus, workView, setWorkView, openSide } from "./panels.js";
import { GitPanel } from "./git/panel.js";
import { BranchPopup } from "./git/branches.js";
import { panels } from "./git/registry.js";
import { initRepo } from "./git/git.js";
import { button, menuRow } from "./git/widgets.js";

const KEPT = 6; // worktrees whose review stays as it was left, drafts being written included

// Review of the local changes of a worktree for the agent working there, and Git for that checkout.
// Props: none — the sidebar's Changes, about the terminal in use. { pane: { tab } } — a pane of that tab with
// Changes and Git as two views, about that tab's terminal; floating: true when it is in a window.
// { view, id } — a popup of the Git view's panel `id`; { view: "init", cwd, on } — offers to make a repository.
export default class WtReview extends View {
  init(_props, cx) {
    const p = props() ?? {};
    if (p.view === "branches") this.branches = new BranchPopup(cx, panels.get(p.id));
    if (p.view) return;
    this.tab = p.pane?.tab ?? null;
    this.reviews = new Map(); // root -> { review, view }, the last used at the end
    this.now = null;
    this.note = "";
    // The Git view is made now: its state can't be made while drawing.
    if (this.tab) {
      this.git = new GitPanel(cx, { cwd: this.source()?.cwd, on: this.remote(), source: () => this.source(), shown: () => workView(this.tab) === "git" });
      this.gitRoot = this.git.mount(cx);
    }
    if (checking()) return;
    cx.spawn(async () => { for (;;) if ((await nextCommand()) === "focus") this.now?.review.handle.focus(); });
    cx.timer.every(200, (cx) => {
      if (window()?.visible === false || !this.showing("changes")) return;
      this.follow(cx);
      if (!this.tab && this.now && takeFocus("changes", this)) this.now.review.handle.focus();
    });
    this.follow(cx);
  }

  // The terminal this is about: the pane's tab's (its focused one, else its first), or the one in use.
  source() {
    if (!this.tab) return gitSource();
    const here = panes().filter((p) => p.tab === this.tab && p.terminal && p.cwd);
    return here.find((p) => p.focused) ?? here[0] ?? null;
  }

  remote() {
    if (!this.tab) return activeSpace()?.machine ?? null;
    return spaces().find((s) => s.tabs.some((tb) => tb.id === this.tab))?.machine ?? null;
  }

  showing(view) { return this.tab ? workView(this.tab) === view : sideShown() === view; }

  follow(cx) {
    const cwd = this.source()?.cwd ?? null, remote = Boolean(this.remote()), place = `${remote}|${cwd}`;
    // A folder without a repository is looked at again: one may have been made.
    if (this.looking || (place === this.place && (this.now || Date.now() - this.lookedAt < 5000))) return;
    this.place = place;
    this.lookedAt = Date.now();
    this.looking = true;
    cx.spawn(async (cx) => {
      let co = null, why = !cwd ? "No terminal in this tab" : remote ? "Changes are shown for folders of this computer only" : `${cwd} is not in a git repository`;
      try { if (cwd && !remote) co = await checkoutOf(cwd); } catch (e) { why = String(e?.message ?? e); }
      this.looking = false;
      this.note = co ? "" : why;
      this.show(co?.root ?? null, cx);
    });
  }

  show(root, cx) {
    let next = this.reviews.get(root) ?? null;
    if (root && !next) {
      const review = new LocalReview(cx, root);
      next = { review, view: review.mount(cx) };
    }
    if (this.now && this.now !== next) this.now.review.shown = false;
    this.now = next;
    if (next) {
      next.review.shown = true;
      this.reviews.delete(root);
      this.reviews.set(root, next);
      for (const [key, { review }] of [...this.reviews].slice(0, -KEPT)) if (!review.busy) { this.reviews.delete(key); review.close(); }
    }
    cx.notify();
  }

  async close() {
    this.git?.close();
    await Promise.all([...(this.reviews?.values() ?? [])].map(({ review }) => review.close()));
  }

  changesView(t) {
    return div().flex_1().min_h(0).size_full().bg(t.background).when(Boolean(this.now), (el) => el.child(this.now.view))
      .when(!this.now, (el) => el.p(16).text_size(12.5).text_color(t.dim).child(this.note));
  }

  // The pane: Changes · Git above the view chosen. In a window, presses stay here: only the bar above drags it.
  paneView(t, cx) {
    const view = workView(this.tab);
    const tab = (id, label, icon) => h_flex().id(`wr-tab-${id}`).h(28).px(10).gap(6).items_center().cursor_pointer()
      .border_b_2().border_color(view === id ? t.foreground : t.background).text_color(view === id ? t.foreground : t.muted)
      .hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { setWorkView(this.tab, id); cx.notify(); })
      .child(svg(icon).size(13)).child(label);
    return v_flex().id("wr-pane").size_full().min_h(0).bg(t.background).text_size(12.5)
      .when(Boolean(props()?.floating), (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation()))
      .child(h_flex().flex_none().px(8).gap(2).border_b_1().border_color(t.border)
        .child(tab("changes", "Changes", "mods/workspace-chrome/git-compare.svg"))
        .child(tab("git", "Git", "mods/workspace-chrome/git-branch.svg")))
      .child(view === "git" ? div().flex_1().min_h(0).child(this.gitRoot) : this.changesView(t));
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
    const t = theme(), p = props() ?? {};
    if (this.branches) return this.branches.render(t, cx);
    if (p.view === "init") return this.initView(t, p);
    if (p.view === "menu") {
      const owner = panels.get(p.id);
      return v_flex().w_full().p(5).bg(t.popover).children((owner?.menu ?? []).map((it, i) =>
        menuRow(t, `gm-${i}`, it, () => { closeOverlay(p.overlay); owner.act(it.run); })));
    }
    if (p.view) return div();
    if (this.tab) return this.paneView(t, cx);
    return this.changesView(t);
  }
}
