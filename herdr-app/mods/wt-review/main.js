import { View, div } from "gpui-kit";
import { v_flex } from "gpui-base";
import { nextCommand, checking, window, props, panes, spaces, closeOverlay, home } from "herdr";
import { LocalReview } from "./local-review.js";
import { checkoutOf } from "./lib/worktrees/worktrees-git.js";
import { activeSpace, gitSource, sideShown, takeFocus, workView, setWorkView, openSide } from "./lib/panels/panels.js";
import { GitPanel } from "./lib/git-ui/panel.js";
import { initRepo, quietFetch } from "./lib/clients/git.js";
import { button } from "./lib/ui/controls.js";
import { TEXT, colors } from "./lib/ui/tokens.js";
import { withKit } from "./lib/ui/popover.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof colors>} Theme
 * @typedef {{ review: LocalReview, view: El }} Shown a worktree's review and its mounted view
 * @typedef {{ view?: string, cwd?: string, on?: string | null, overlay?: string, pane?: { tab?: string }, floating?: boolean }} Props
 */

const KEPT = 6; // worktrees whose review stays as it was left, drafts being written included

// Review of the local changes of a worktree for the agent working there, and Git for that checkout.
// Props: none — the sidebar's Changes, about the terminal in use. { pane: { tab } } — a pane of that tab, about that
// tab's terminal: the review on top, its git (a GitPanel drawn by the review, git-block.js) at the bottom left;
// floating: true when it is in a window.
// { view: "init", cwd, on } — offers to make a repository. Popovers and menus are the kit's (withKit).
/** The Changes pane (or sidebar panel): the local review of the checkout in use, with its git. */
class WtReview extends View {
  /**
   * @param {unknown} _props
   * @param {Cx} cx
   */
  init(_props, cx) {
    /** @type {Props} */
    const p = props() ?? {};
    if (p.view) return;
    /** @type {string | null} */
    this.tab = p.pane?.tab ?? null;
    /** @type {Map<string | null, Shown>} */
    this.reviews = new Map(); // root -> { review, view }, the last used at the end
    /** @type {Shown | null} */
    this.now = null;
    /** @type {GitPanel | undefined} */
    this.git = undefined;
    /** @type {boolean} */
    this.fetching = false;
    /** @type {number | undefined} */
    this.fetchedAt = undefined;
    /** @type {boolean} */
    this.looking = false;
    /** @type {string | undefined} */
    this.place = undefined;
    /** @type {number | undefined} */
    this.lookedAt = undefined;
    /** @type {boolean} */
    this.making = false;
    /** @type {string | undefined} */
    this.failed = undefined;
    this.note = "";
    // The pane's git is made now: its state can't be made while drawing. The review shown draws it.
    if (this.tab) {
      this.git = new GitPanel(cx, {
        cwd: this.source()?.cwd,
        on: this.remote(),
        source: () => this.source(),
        shown: () => true,
        onRedraw: (/** @type {Cx} */ cx) => this.now?.review.redraw(cx),
        diffWidth: () => this.now?.review.gitDiffWidth ?? 600,
      });
      this.git.mount(cx);
      this.git.message.set_auto_grow(3, 10);
    }
    if (checking()) return;
    cx.spawn(async () => {
      for (;;) if ((await nextCommand()) === "focus") this.now?.review.handle.focus();
    });
    cx.timer.every(200, (/** @type {Cx} */ cx) => {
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
    if (this.tab) cx.timer.every(30000, (/** @type {Cx} */ cx) => this.fetchNow(cx));
  }

  // ↑↓ stay true without a Fetch button: a quiet fetch every five minutes while this pane's tab is shown.
  /** @param {Cx} cx */
  fetchNow(cx) {
    const g = this.git,
      tab = spaces()
        .find((s) => s.active)
        ?.tabs.find((tb) => tb.active)?.id;
    if (!g?.repo || window()?.visible === false || tab !== this.tab || this.fetching || Date.now() - (this.fetchedAt ?? 0) < 300000 || !g.free()) return;
    this.fetching = true;
    cx.spawn(async (/** @type {Cx} */ cx) => {
      try {
        await quietFetch(g.repo);
        g.refresh(cx);
      } catch {} // no network, no remote, a key that asks: the next try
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

  showing() {
    return this.tab ? true : sideShown() === "changes";
  }

  /** @param {Cx} cx */
  follow(cx) {
    const cwd = this.source()?.cwd ?? null,
      remote = Boolean(this.remote()),
      place = `${remote}|${cwd}`;
    // A folder without a repository is looked at again: one may have been made.
    if (this.looking || (place === this.place && (this.now || Date.now() - this.lookedAt < 5000))) return;
    this.place = place;
    this.lookedAt = Date.now();
    this.looking = true;
    cx.spawn(async (/** @type {Cx} */ cx) => {
      let co = null,
        why = !cwd ? "No terminal in this tab" : remote ? "Changes are shown for folders of this computer only" : `${cwd} is not in a git repository`;
      try {
        if (cwd && !remote) co = await checkoutOf(cwd);
      } catch (e) {
        why = String(/** @type {any} */ (e)?.message ?? e);
      }
      this.looking = false;
      this.note = co ? "" : why;
      this.show(co?.root ?? null, cx);
    });
  }

  /**
   * Shows the review of `root` (null: none), making it the first time, and drops the least recently used beyond KEPT.
   * @param {string | null} root
   * @param {Cx} cx
   */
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
      for (const [key, { review }] of [...this.reviews].slice(0, -KEPT))
        if (!review.busy) {
          this.reviews.delete(key);
          review.close();
        }
    }
    cx.notify();
  }

  async close() {
    this.git?.close();
    await Promise.all([...(this.reviews?.values() ?? [])].map(({ review }) => review.close()));
  }

  /**
   * @param {Theme} t
   * @returns {El}
   */
  changesView(t) {
    return div()
      .flex_1()
      .min_h(0)
      .size_full()
      .bg(t.background)
      .when(Boolean(this.now), (el) => el.child(this.now.view))
      .when(!this.now, (el) => el.p(16).text_size(TEXT.body).text_color(t.dim).child(this.note));
  }

  // In a window, presses stay here: only the bar above drags it.
  /**
   * @param {Theme} t
   * @returns {El}
   */
  paneView(t) {
    return div()
      .id("wr-pane")
      .size_full()
      .min_h(0)
      .flex()
      .bg(t.background)
      .when(Boolean(props()?.floating), (el) => el.on_mouse_down("left", (_e, cx) => cx.stop_propagation()))
      .child(this.changesView(t));
  }

  /**
   * @param {Theme} t
   * @param {Props} p
   * @returns {El}
   */
  initView(t, p) {
    const make = (/** @type {Cx} */ cx) => {
      if (this.making) return;
      this.making = true;
      cx.notify();
      cx.spawn(async (/** @type {Cx} */ cx) => {
        try {
          await initRepo(p.cwd, p.on);
          openSide("git");
          closeOverlay(p.overlay);
        } catch (e) {
          this.making = false;
          this.failed = String(/** @type {any} */ (e)?.message ?? e);
          cx.notify();
        }
      });
    };
    const short = !p.on && p.cwd.startsWith(home()) ? `~${p.cwd.slice(home().length)}` : p.cwd;
    return v_flex()
      .w_full()
      .p(12)
      .gap(8)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .child(div().font_semibold().child("Not a git repository yet"))
      .child(div().truncate().text_size(TEXT.meta).text_color(t.dim).tooltip(p.cwd).child(short))
      .when(short === "~", (el) =>
        el.child(
          div().whitespace_normal().text_size(TEXT.meta).text_color(t.ansi3).child("Your home folder: everything in it would count as part of the repository."),
        ),
      )
      .when(Boolean(this.failed), (el) => el.child(div().whitespace_normal().text_size(TEXT.meta).text_color(t.ansi1).child(this.failed)))
      .child(
        button("gi-make", this.making ? "Creating…" : "Initialize repository", (_e, cx) => make(cx), {
          kind: "primary",
          disabled: Boolean(this.making),
        }).justify_center(),
      );
  }

  render() {
    const t = colors(),
      /** @type {Props} */
      p = props() ?? {};
    if (p.view === "init") return this.initView(t, p);
    if (p.view) return div();
    if (this.tab) return this.paneView(t);
    return this.changesView(t);
  }
}

/** The Changes view wrapped so it can open the kit's popovers and dialogs. */
export default withKit("wt-review", WtReview);
