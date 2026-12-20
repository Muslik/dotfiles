import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { nextCommand, checking, theme, window, props, panes, spaces, closeOverlay, home, run } from "herdr";
import { LocalReview } from "./local-review.js";
import { checkoutOf } from "./lib/worktrees/worktrees-git.js";
import { activeSpace, gitSource, sideShown, takeFocus, workView, setWorkView, openSide } from "./lib/panels/panels.js";
import { GitPanel } from "./lib/git-ui/panel.js";
import { BranchPopup } from "./lib/git-ui/branches.js";
import { panels } from "./lib/git-ui/registry.js";
import { initRepo, quietFetch } from "./lib/git-ui/git.js";
import { button, menuRow, popupClosed } from "./lib/git-ui/widgets.js";

const KEPT = 6; // worktrees whose review stays as it was left, drafts being written included

// Review of the local changes of a worktree for the agent working there, and Git for that checkout.
// Props: none — the sidebar's Changes, about the terminal in use. { pane: { tab } } — a pane of that tab, about that
// tab's terminal: the review on top, its git (a GitPanel drawn by the review, git-block.js) at the bottom left;
// floating: true when it is in a window.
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
    // The pane's git is made now: its state can't be made while drawing. The review shown draws it.
    if (this.tab) {
      this.git = new GitPanel(cx, { cwd: this.source()?.cwd, on: this.remote(), source: () => this.source(), shown: () => true,
        onRedraw: (cx) => this.now?.review.redraw(cx), diffWidth: () => this.now?.review.gitDiffWidth ?? 600 });
      this.git.mount(cx);
      this.git.message.set_auto_grow(3, 10);
    }
    if (checking()) return;
    cx.spawn(async () => { for (;;) if ((await nextCommand()) === "focus") this.now?.review.handle.focus(); });
    cx.timer.every(200, (cx) => {
      if (window()?.visible === false || !this.showing()) return;
      // The Git key and a worktree's Git button: this pane with its History open.
      if (this.tab && workView(this.tab) === "git") {
        setWorkView(this.tab, "changes");
        if (this.git) this.git.historyOpen = true;
        this.now?.review.redraw(cx);
      }
      this.follow(cx);
      if (!this.tab && this.now && takeFocus("changes", this)) this.now.review.handle.focus();
    });
    this.follow(cx);
    if (this.tab) cx.timer.every(30000, (cx) => this.fetchNow(cx));
  }

  // ↑↓ stay true without a Fetch button: a quiet fetch every five minutes while this pane's tab is shown.
  fetchNow(cx) {
    const g = this.git, tab = spaces().find((s) => s.active)?.tabs.find((tb) => tb.active)?.id;
    if (!g?.repo || window()?.visible === false || tab !== this.tab || this.fetching || Date.now() - (this.fetchedAt ?? 0) < 300000 || !g.free()) return;
    this.fetching = true;
    cx.spawn(async (cx) => {
      try { await quietFetch(g.repo); g.refresh(cx); } catch {} // no network, no remote, a key that asks: the next try
      this.fetching = false;
      this.fetchedAt = Date.now();
    });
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

  showing() { return this.tab ? true : sideShown() === "changes"; }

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
      next.review.git = this.git ?? null;
      this.reviews.delete(root);
      this.reviews.set(root, next);
      for (const [key, { review }] of [...this.reviews].slice(0, -KEPT)) if (!review.busy) { this.reviews.delete(key); review.close(); }
    }
    cx.notify();
  }

  async close() {
    popupClosed(props()?.key);
    this.git?.close();
    await Promise.all([...(this.reviews?.values() ?? [])].map(({ review }) => review.close()));
  }

  changesView(t) {
    return div().flex_1().min_h(0).size_full().bg(t.background).when(Boolean(this.now), (el) => el.child(this.now.view))
      .when(!this.now, (el) => el.p(16).text_size(12.5).text_color(t.dim).child(this.note));
  }

  // In a window, presses stay here: only the bar above drags it.
  paneView(t) {
    return div().id("wr-pane").size_full().min_h(0).flex().bg(t.background)
      .when(Boolean(props()?.floating), (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation()))
      .child(this.changesView(t));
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
    if (this.tab) return this.paneView(t);
    return this.changesView(t);
  }
}
