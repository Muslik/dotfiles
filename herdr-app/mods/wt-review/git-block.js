import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { settings } from "herdr";
import { barAction, syncCounts } from "./lib/clients/git.js";
import { ago, plural } from "./lib/git-ui/widgets.js";
import { branchButton, button, checkbox, dot, iconButton, section, splitButton, textarea } from "./lib/ui/controls.js";
import { HEIGHT, TEXT, tint } from "./lib/ui/tokens.js";

// What goes to git in the Changes pane: History › under the tree, and the git bar across the bottom (branch, ↑↓, one
// action; the commit message opens above it). `g` is the pane's GitPanel (git/panel.js), drawn here instead of its own shell.

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof import("./lib/ui/tokens.js").colors>} Theme
 * @typedef {import("./lib/git-ui/panel.js").GitPanel} GitPanel
 * @typedef {import("./local-review.js").LocalReview} LocalReview
 */

/** @type {import("./lib/git-ui/panel.js").Selection} */
const WIP = { kind: "wip" };

/**
 * Back to the uncommitted changes: out of a branch looked at, else the working tree selected.
 * @param {GitPanel} g
 * @param {Cx} cx
 */
export const backToChanges = (g, cx) => (g.view ? g.leaveView(cx) : g.select(WIP, cx));

/**
 * History › under the file tree: folded to its last commit, open to the panel's history.
 * @param {LocalReview} review
 * @param {GitPanel} g
 * @param {Theme} t
 * @returns {El}
 */
export function historyBar(review, g, t) {
  const open = Boolean(g.historyOpen),
    last = !g.view ? g.commits?.[0] : null;
  const toggle = (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
    g.historyOpen = !open;
    review.redraw(cx);
    g.redraw(cx);
  };
  const head = h_flex()
    .id("wr-history")
    .h(HEIGHT.md)
    .px(10)
    .flex_none()
    .items_center()
    .border_t(1)
    .border_color(t.border)
    .on_mouse_down("left", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => cx.stop_propagation())
    .child(
      section("wr-history-head", "History", {
        folded: !open,
        onFold: toggle,
        action:
          !open && last
            ? div()
                .min_w(0)
                .truncate()
                .text_size(TEXT.meta)
                .child(`last: ${last.subject || "(no message)"} · ${ago(last.at)}`)
            : undefined,
      }).flex_1(),
    );
  if (!open) return head;
  return v_flex().flex_1().min_h(0).w_full().child(head).child(div().flex_1().min_h(0).w_full().child(g.parts.history));
}

/**
 * The bar across the bottom of the pane: the branch with what it has to send (↑) or to take (↓), shown only when there
 * is some, and the one action that makes sense now (barAction). Fetch runs by itself (main.js) and is
 * in the branch menu.
 * @param {LocalReview} review
 * @param {GitPanel} g
 * @param {Theme} t
 * @returns {El}
 */
export function gitBar(review, g, t) {
  const s = g.status,
    running = g.job?.state === "running",
    off = !s || running || g.conflictMode() || Boolean(g.view);
  const { ahead, behind } = syncCounts(s, g.unpushed.size),
    n = g.staged();
  const act = off ? { main: null, quiet: null } : barAction({ staged: n, ahead, behind });
  const name = g.view ? g.view.name : s ? (s.branch ?? (g.op?.head ? `${g.op.head} · rebasing` : `detached ${s.oid?.slice(0, 7) ?? ""}`)) : "…";
  const canPush = Boolean(s?.oid && s.branch && (!s.own || s.ahead));
  return h_flex()
    .id("wr-git-bar")
    .h(HEIGHT.header)
    .px(10)
    .gap(10)
    .flex_none()
    .w_full()
    .items_center()
    .bg(t.chrome)
    .border_t(1)
    .border_color(t.border)
    .on_mouse_down("left", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => cx.stop_propagation())
    .child(
      branchButton(
        "wr-branch",
        name,
        () => {
          if (s) g.branchMenu("above-start");
        },
        { popover: g.branchKey(), ahead: g.view ? 0 : ahead, behind: g.view ? 0 : behind, maxWidth: 260, size: "md", tip: g.branchTip(ahead, behind) },
      ),
    )
    .child(div().flex_1())
    .when(act.quiet === "push", (el) =>
      el.child(
        button("wr-push-quiet", `Push ${ahead}`, (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => g.push(cx), { kind: "ghost", disabled: !canPush }),
      ),
    )
    .when(act.main === "commit", (el) =>
      el.child(
        button("wr-commit-open", `Commit ${plural(n, "file")}`, (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => openCompose(review, g, cx), {
          kind: "primary",
        }),
      ),
    )
    .when(act.main === "pull", (el) =>
      el.child(
        button("wr-pull", `Pull ${behind}`, (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => g.pull([], cx), { kind: "primary", icon: "arrow-down" }),
      ),
    )
    .when(act.main === "push" && canPush, (el) =>
      el.child(button("wr-push", `Push ${ahead}`, (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => g.push(cx), { kind: "primary", icon: "arrow-up" })),
    );
}

/**
 * Opens the commit message above the bar.
 * @param {LocalReview} review
 * @param {GitPanel} g
 * @param {Cx} cx
 */
export function openCompose(review, g, cx) {
  g.composing = true;
  g.message.focus();
  review.redraw(cx);
}

/**
 * @param {LocalReview} review
 * @param {GitPanel} g
 * @param {Cx} cx
 */
function closeCompose(review, g, cx) {
  g.composing = false;
  g.amend = false;
  review.redraw(cx);
}

/**
 * Above the bar while committing: the message (several lines; ⌘↵ commits), Amend, Cancel, Commit and Commit & push.
 * @param {LocalReview} review
 * @param {GitPanel} g
 * @param {Theme} t
 * @returns {El}
 */
export function composeArea(review, g, t) {
  const can = g.canCommit(),
    pushed = g.amend && g.status?.own && !g.status.ahead,
    busy = g.workers().find((a) => a.status === "working");
  return v_flex()
    .id("wr-compose")
    .flex_none()
    .w_full()
    .px(10)
    .pt(10)
    .pb(8)
    .gap(8)
    .bg(t.chrome)
    .border_t(1)
    .border_color(t.border)
    .on_mouse_down("left", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => cx.stop_propagation())
    .on_key_down((/** @type {any} */ e, /** @type {Cx} */ cx) => {
      if (e.key === "escape") {
        cx.stop_propagation();
        closeCompose(review, g, cx);
      }
    })
    .when(Boolean(busy), (el) =>
      el.child(
        h_flex()
          .gap(6)
          .items_center()
          .text_size(TEXT.meta)
          .text_color(t.working)
          .tooltip("Its next commit may take your changes, or change what is staged")
          .child(dot("working", { size: 6 }))
          .child(`${busy.program?.name ?? "An agent"} is working in this folder`),
      ),
    )
    .when(Boolean(pushed), (el) =>
      el.child(
        div()
          .text_size(TEXT.meta)
          .text_color(t.working)
          .whitespace_normal()
          .child("The last commit is already pushed: pushing the new one will need a force push"),
      ),
    )
    .child(
      textarea("wr-commit-message", g.message, { focused: true }).on_mouse_down("left", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
        cx.stop_propagation();
        g.message.focus();
      }),
    )
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(
          checkbox("wr-amend", Boolean(g.amend), (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => g.toggleAmend(cx), {
            label: "Amend",
            tip: "Replace the last commit",
            disabled: !g.status?.oid,
          }),
        )
        .child(div().flex_1())
        .child(button("wr-compose-cancel", "Cancel", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => closeCompose(review, g, cx), { kind: "ghost" }))
        .child(
          splitButton(
            "wr-commit",
            g.amend ? "Amend" : "Commit",
            (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => g.commitStaged(cx, false),
            g.menuItems([{ label: g.amend ? "Amend & push" : "Commit & push", disabled: !can, run: (/** @type {Cx} */ cx) => g.commitStaged(cx, true) }]),
            { kind: "primary", disabled: !can, tip: can ? "⌘↵" : "Write a message" },
          ),
        ),
    );
}

/**
 * The diff side while git shows something else than the uncommitted changes: a commit from the History, a branch
 * looked at, a comparison. Its files on the left, the diff on the right.
 * @param {LocalReview} review
 * @param {GitPanel} g
 * @param {Theme} t
 * @returns {El}
 */
export function commitSide(review, g, t) {
  const c = g.commit,
    sel = g.sel;
  const title = sel.kind === "compare" ? `${sel.name} → working tree` : c ? `${c.sha.slice(0, 7)} · ${c.message.split("\n")[0] || "(no message)"}` : "Loading…";
  return v_flex()
    .size_full()
    .min_w(0)
    .child(
      h_flex()
        .h(HEIGHT.header)
        .px(8)
        .gap(8)
        .flex_none()
        .items_center()
        .border_b(1)
        .border_color(t.border)
        .child(
          button("wr-back", "Changes", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => backToChanges(g, cx), {
            kind: "ghost",
            size: "sm",
            icon: "chevron-left",
            tip: "Back to the uncommitted changes",
          }),
        )
        .child(div().flex_1().min_w(0).truncate().font_medium().child(title)),
    )
    .when(Boolean(g.view), (el) => el.child(g.viewBar(t)))
    .child(
      h_flex()
        .flex_1()
        .min_h(0)
        .w_full()
        .child(div().w(250).h_full().flex_none().border_r(1).border_color(t.border).child(g.parts.files))
        .child(diffBox(review, g)),
    );
}

/**
 * The git side's diff (or a conflict's resolution), measured: the panel lays its lines out for this width.
 * @param {LocalReview} review
 * @param {GitPanel} g
 * @returns {El}
 */
export function diffBox(review, g) {
  return div()
    .id("wr-git-diff")
    .flex_1()
    .min_w(0)
    .min_h(0)
    .h_full()
    .on_size_change((/** @type {{ width: number, height: number }} */ size, /** @type {Cx} */ cx) => {
      const width = size.width / Number(settings().zoom ?? 1);
      if (Math.abs(width - (review.gitDiffWidth ?? 0)) < 1) return;
      review.gitDiffWidth = width;
      g.relayDiff();
      g.redraw(cx);
    })
    .child(g.parts.diff);
}

/**
 * Merge, rebase or conflicts in the working tree: the operation's bar above the diff, and an agent to ask.
 * @param {LocalReview} _review
 * @param {GitPanel} g
 * @param {Theme} t
 * @param {El} body
 * @returns {El}
 */
export function conflictSide(_review, g, t, body) {
  const left = (g.status?.files ?? []).some((f) => f.conflict),
    workers = g.workers();
  return v_flex()
    .size_full()
    .min_w(0)
    .child(g.opBar(t))
    .when(left, (el) =>
      el.child(
        h_flex()
          .px(10)
          .py(5)
          .gap(8)
          .flex_none()
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .text_size(TEXT.meta)
          .text_color(t.dim)
          .child(div().flex_1().min_w(0).truncate().child("Files marked ! are in conflict: pick one to resolve it here"))
          .child(
            button("wr-ask-agent", "Ask an agent to resolve", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => g.askAgent(cx), {
              size: "sm",
              disabled: !workers.length,
              tip: workers.length ? "Sends the list of files; you continue yourself" : "No agent works in this folder",
            }),
          ),
      ),
    )
    .child(div().flex_1().min_h(0).w_full().flex().child(body));
}

/**
 * The git panel's error, dismissable.
 * @param {GitPanel} g
 * @param {Theme} t
 * @returns {El}
 */
export function gitError(g, t) {
  return h_flex()
    .px(12)
    .py(6)
    .gap(8)
    .flex_none()
    .items_center()
    .bg(tint(t.ansi1, 0.09))
    .border_t(1)
    .border_color(t.border)
    .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.ansi1).child(g.error))
    .child(
      iconButton(
        "wr-git-error-x",
        "x",
        "Dismiss",
        (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
          g.error = null;
          g.redraw(cx);
        },
        { size: "sm" },
      ),
    );
}
