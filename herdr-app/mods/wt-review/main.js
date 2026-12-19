import { View, div } from "gpui-kit";
import { nextCommand, checking, theme, window } from "herdr";
import { LocalReview } from "./local-review.js";
import { checkoutOf } from "./worktrees-git.js";
import { activeSpace, gitSource, sideShown, takeFocus } from "./panels.js";

const KEPT = 6; // worktrees whose review stays as it was left, drafts being written included

// Review of the local changes of the worktree the terminal in use stands in, for the agent working there. A tab of the sidebar.
export default class WtReview extends View {
  init(_props, cx) {
    this.reviews = new Map(); // root -> { review, view }, the last used at the end
    this.now = null;
    this.note = "";
    if (checking()) return;
    cx.spawn(async () => { for (;;) if ((await nextCommand()) === "focus") this.now?.review.handle.focus(); });
    cx.timer.every(200, (cx) => {
      if (window()?.visible === false || sideShown() !== "changes") return;
      this.follow(cx);
      if (this.now && takeFocus("changes", this)) this.now.review.handle.focus();
    });
    this.follow(cx);
  }

  follow(cx) {
    const cwd = gitSource()?.cwd ?? null, remote = Boolean(activeSpace()?.machine), place = `${remote}|${cwd}`;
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

  async close() { await Promise.all([...this.reviews.values()].map(({ review }) => review.close())); }

  render() {
    const t = theme();
    return div().size_full().bg(t.background).when(Boolean(this.now), (el) => el.child(this.now.view))
      .when(!this.now, (el) => el.p(16).text_size(12.5).text_color(t.dim).child(this.note));
  }
}
