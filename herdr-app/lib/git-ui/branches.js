// @ts-check
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle, Scrollbar } from "gpui-base";
import { loadBranches } from "../clients/git.js";
import { ago } from "./widgets.js";
import { goToWorktree } from "../worktrees/worktrees-entry.js";
import { activeSpace } from "../panels/panels.js";
import { empty, failure, field, iconButton, loading } from "../ui/controls.js";
import { icon } from "../ui/icons.js";
import { ICON, MENU, RADIUS, TEXT } from "../ui/tokens.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof import("../ui/tokens.js").colors>} Theme
 * @typedef {import("./panel.js").ListedBranch} ListedBranch
 * @typedef {{ label: string, hint?: string, disabled?: boolean, danger?: boolean, separated?: boolean, run?: (cx: Cx) => unknown }} Action
 */

/** @param {Theme} t @param {string} id @param {Action} it @param {(cx: Cx) => void} onClick @returns {El} */
function menuRow(t, id, it, onClick) {
  return v_flex()
    .flex_shrink_0()
    .when(Boolean(it.separated), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
    .child(
      h_flex()
        .id(id)
        .h(MENU.row)
        .px(9)
        .gap(9)
        .items_center()
        .rounded(RADIUS.control)
        .text_size(TEXT.body)
        .text_color(it.disabled ? t.dim : it.danger ? t.ansi1 : t.foreground)
        .when(!it.disabled, (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((/** @type {any} */ _e, /** @type {Cx} */ cx) => onClick(cx)),
        )
        .child(div().flex_1().min_w(0).truncate().child(it.label))
        .when(Boolean(it.hint), (el) => el.child(div().flex_none().max_w(150).truncate().text_size(TEXT.meta).text_color(t.dim).child(it.hint))),
    );
}

const SHOWN = 150;
/** The popup's height, px. */
export const HEIGHT = 460;

// The branch list under the branch button (a kit popover: made in its setup, drawn by its content):
// filter, checkout, and a page of actions for one branch.
/** The branch popup's state and drawing; made in the popover's setup, drawn by its content. */
export class BranchPopup {
  /** @param {Cx} cx @param {import("./panel.js").GitPanel | null} owner the panel; none in a check */
  constructor(cx, owner) {
    this.owner = owner;
    this.repo = owner?.repo;
    /** @type {ListedBranch[] | null} */
    this.list = null;
    /** @type {string | undefined} */
    this.error;
    /** @type {ListedBranch | null | undefined} the branch whose actions show */
    this.page;
    /** @type {(() => void) | undefined} closes the popup */
    this.close;
    this.at = 0;
    this.scroll = ScrollHandle.new();
    this.filter = InputState.new({ placeholder: "Filter branches…" });
    this.filter.on("change", (_e, cx) => {
      this.at = 0;
      cx.notify();
    });
    this.filter.on("submit", () => {
      const b = this.matches()[this.at];
      if (b) this.go(b);
    });
    this.filter.focus();
    if (owner)
      cx.spawn(async (cx) => {
        try {
          this.list = await loadBranches(this.repo);
          // Checking out a remote branch means its local one, when there is one.
          const local = this.list.filter((b) => b.local),
            own = (/** @type {{ name: string }} */ b) => b.name.slice(b.name.indexOf("/") + 1);
          for (const b of this.list)
            if (!b.local)
              b.twin = local.find((l) => l.name === own(b) && (!l.upstream || l.upstream === b.name || own({ name: l.upstream }) !== l.name)) ?? null;
        } catch (e) {
          this.error = String(/** @type {any} */ (e)?.message ?? e);
        }
        cx.notify();
      });
  }

  /** The branches the filter keeps, current and local first. @returns {ListedBranch[]} */
  matches() {
    const q = this.filter.value().trim().toLowerCase(),
      all = this.list ?? [];
    return all
      .filter((b) => b.name.toLowerCase().includes(q))
      .sort((a, b) => Number(b.current) - Number(a.current) || Number(b.local) - Number(a.local))
      .slice(0, SHOWN);
  }

  /** Closes the popup and runs `fn` as the panel's task. @param {(cx: Cx) => unknown} fn */
  pick(fn) {
    this.close?.();
    this.owner.act((cx) => this.owner.still(this.repo) && fn(cx));
  }

  /** @param {ListedBranch} b */
  go(b) {
    this.pick((cx) => this.owner.show(b, cx));
  }

  /** What can be done with a branch. @param {ListedBranch} b @returns {Action[]} */
  actions(b) {
    const o = this.owner,
      own = b.twin ?? b,
      here = o.status?.branch ?? "HEAD",
      busy = Boolean(o.op);
    return [
      !own.current &&
        (own.worktree
          ? {
              label: "Go to its tab",
              hint: own.worktree.split("/").at(-1),
              run: () => goToWorktree(activeSpace()?.id, { path: /** @type {string} */ (own.worktree) }),
            }
          : { label: b.twin ? `Checkout ${own.name}` : "Checkout here", disabled: busy, run: (/** @type {Cx} */ cx) => o.checkout(own, cx) }),
      { label: "New branch from here…", disabled: busy, run: (/** @type {Cx} */ cx) => o.askBranch(b.name, cx) },
      !b.current && { label: `Merge into ${here}`, separated: true, disabled: busy, run: (/** @type {Cx} */ cx) => o.integrate("merge", b.name, cx) },
      !b.current && {
        label: `Rebase ${here} onto ${b.name}`,
        disabled: busy || !o.status?.branch,
        run: (/** @type {Cx} */ cx) => o.integrate("rebase", b.name, cx),
      },
      !b.current && { label: "Compare with working tree", disabled: busy || o.conflictMode(), run: (/** @type {Cx} */ cx) => o.compare(b.sha, b.name, cx) },
      { label: "Copy name", separated: true, run: (/** @type {Cx} */ cx) => cx.write_to_clipboard(b.name) },
      b.local && { label: "Rename…", run: (/** @type {Cx} */ cx) => o.askRename(b.name, cx) },
      b.local && !b.current && !b.worktree && { label: "Delete…", danger: true, run: (/** @type {Cx} */ cx) => o.askDelete(b, cx) },
    ].filter(/** @returns {it is Action} */ (it) => Boolean(it));
  }

  /**
   * The popup: filter, the branches, or one branch's actions.
   * @param {Theme} t
   * @param {() => void} close
   * @returns {El}
   */
  render(t, close) {
    this.close = close;
    const frame = v_flex().w_full().h(HEIGHT).p(6).bg(t.popover).text_color(t.foreground).text_size(TEXT.body);
    if (!this.owner) return frame;
    if (this.page) {
      return frame
        .child(
          h_flex()
            .id("gb-back")
            .h(MENU.row)
            .px(6)
            .gap(6)
            .items_center()
            .rounded(RADIUS.control)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .text_color(t.muted)
            .on_click((_e, cx) => {
              this.page = null;
              cx.notify();
            })
            .child(icon("chevron-left"))
            .child(div().min_w(0).truncate().child(this.page.name)),
        )
        .children(this.actions(this.page).map((it, i) => menuRow(t, `gb-a-${i}`, it, () => this.pick(it.run))));
    }
    const rows = this.matches();
    /** @type {El[]} */
    const children = [];
    /** @type {string | null} */
    let group = null;
    rows.forEach((b, i) => {
      const name = b.local ? "LOCAL" : "REMOTE";
      if (name !== group)
        children.push(
          div()
            .px(8)
            .pt(8)
            .pb(3)
            .text_size(TEXT.meta - 0.5)
            .text_color(t.dim)
            .child((group = name)),
        );
      children.push(
        h_flex()
          .id(`gb-${b.local ? "l" : "r"}-${b.name}`)
          .h(MENU.row)
          .px(8)
          .gap(7)
          .items_center()
          .rounded(RADIUS.control)
          .cursor_pointer()
          .when(i === this.at, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => this.go(b))
          .on_mouse_down("right", (_e, cx) => {
            cx.stop_propagation();
            this.page = b;
            cx.notify();
          })
          .child(b.current ? icon("check", { size: ICON.sm, color: t.accent }) : div().w(ICON.sm).flex_none())
          .child(div().flex_1().min_w(0).truncate().child(b.name))
          .child(
            div()
              .flex_none()
              .max_w(170)
              .truncate()
              .text_size(TEXT.meta)
              .text_color(t.dim)
              .child(b.worktree && !b.current ? "worktree" : b.track ? b.track.replace("ahead ", "↑").replace("behind ", "↓").replace(",", "") : ago(b.at)),
          )
          .child(
            iconButton(
              `gb-more-${b.local ? "l" : "r"}-${b.name}`,
              "chevron-right",
              "Checkout, merge, rebase…",
              (_e, cx) => {
                this.page = b;
                cx.notify();
              },
              { size: "sm" },
            ),
          ),
      );
    });
    return frame
      .on_key_down((e, cx) => {
        if (e.key !== "up" && e.key !== "down") return;
        cx.stop_propagation();
        this.at = Math.max(0, Math.min(rows.length - 1, this.at + (e.key === "down" ? 1 : -1)));
        this.scroll.scroll_to_item(this.at + (rows[this.at]?.local || !rows.some((b) => b.local) ? 1 : 2));
        cx.notify();
      })
      .child(field("gb-filter", Input.new(this.filter).w_full().text_color(t.foreground), { icon: "search", focused: true }).flex_none())
      .child(
        div()
          .pt(4)
          .flex_none()
          .child(
            menuRow(t, "gb-new", { label: "New branch from HEAD…", disabled: Boolean(this.owner.op) }, () =>
              this.pick((cx) => this.owner.askBranch("HEAD", cx)),
            ),
          ),
      )
      .child(
        div()
          .flex_none()
          .child(
            menuRow(t, "gb-fetch", { label: "Fetch", hint: "git fetch --prune", disabled: this.owner.job?.state === "running" }, () =>
              this.pick((cx) => this.owner.command("Fetching", ["fetch", "--prune"], cx)),
            ),
          ),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("gb-list")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .track_scroll(this.scroll)
              .children(children.map((c) => c.flex_shrink_0()))
              .when(!rows.length, (el) =>
                el.child(
                  this.error
                    ? failure("Couldn't list the branches", { text: this.error })
                    : this.list
                      ? empty({ icon: "git-branch", title: "No such branch" })
                      : loading("Loading…"),
                ),
              ),
          )
          .child(Scrollbar.vertical("gb-list").absolute().inset_0()),
      )
      .child(
        div()
          .flex_none()
          .px(8)
          .pt(6)
          .text_size(TEXT.meta)
          .text_color(t.dim)
          .child(
            rows.length === SHOWN
              ? `First ${SHOWN} of ${this.list.length}: type to narrow · › for actions`
              : "Click to look at a branch · › for checkout, merge, rebase",
          ),
      );
  }
}
