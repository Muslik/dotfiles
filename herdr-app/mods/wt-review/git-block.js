import { div } from "gpui-kit";
import { v_flex, h_flex, Textarea } from "gpui-base";
import { settings } from "herdr";
import { barAction, syncCounts } from "./lib/clients/git.js";
import { ago, plural } from "./lib/git-ui/widgets.js";
import { button, iconButton } from "./lib/ui/controls.js";
import { icon } from "./lib/ui/icons.js";
import { anchor } from "./lib/ui/popover.js";
import { HEIGHT, ICON, RADIUS, TEXT, tint } from "./lib/ui/tokens.js";

// What goes to git in the Changes pane: History › under the tree, and the git bar across the bottom (branch, ↑↓, one
// action; the commit message opens above it). `g` is the pane's GitPanel (git/panel.js), drawn here instead of its own shell.

const WIP = { kind: "wip" };

export const backToChanges = (g, cx) => (g.view ? g.leaveView(cx) : g.select(WIP, cx));

export function historyBar(review, g, t) {
  const open = Boolean(g.historyOpen),
    last = !g.view ? g.commits?.[0] : null;
  const toggle = (_e, cx) => {
    g.historyOpen = !open;
    review.redraw(cx);
    g.redraw(cx);
  };
  const head = h_flex()
    .id("wr-history")
    .h(30)
    .px(10)
    .gap(6)
    .flex_none()
    .items_center()
    .cursor_pointer()
    .text_size(12)
    .border_t(1)
    .border_color(t.border)
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click(toggle)
    .child(icon(open ? "chevron-down" : "chevron-right", { size: ICON.sm, color: t.dim }))
    .child(div().flex_none().text_color(t.muted).child("History"))
    .when(!open && Boolean(last), (el) =>
      el.child(
        div()
          .min_w(0)
          .truncate()
          .text_color(t.dim)
          .child(`· last: ${last.subject || "(no message)"} · ${ago(last.at)}`),
      ),
    );
  if (!open) return head;
  return v_flex().flex_1().min_h(0).w_full().child(head).child(div().flex_1().min_h(0).w_full().child(g.parts.history));
}

// The bar across the bottom of the pane: the branch with what it has to send (↑, yellow) or to take (↓, teal), shown
// only when there is some, and the one action that makes sense now (barAction). Fetch runs by itself (main.js) and is
// in the branch menu.
export function gitBar(review, g, t) {
  const s = g.status,
    running = g.job?.state === "running",
    off = !s || running || g.conflictMode() || Boolean(g.view);
  const { ahead, behind } = syncCounts(s, g.unpushed.size),
    n = g.staged();
  const act = off ? { main: null, quiet: null } : barAction({ staged: n, ahead, behind });
  const name = g.view ? g.view.name : s ? (s.branch ?? (g.op?.head ? `${g.op.head} · rebasing` : `detached ${s.oid?.slice(0, 7) ?? ""}`)) : "…";
  const count = (arrow, k, tone, tip) =>
    h_flex()
      .id(`wr-${arrow}`)
      .gap(2)
      .flex_none()
      .items_center()
      .text_size(TEXT.body)
      .font_semibold()
      .text_color(tone)
      .tooltip(tip)
      .child(icon(arrow === "up" ? "arrow-up" : "arrow-down", { size: ICON.sm }))
      .child(String(k));
  const canPush = Boolean(s?.oid && s.branch && (!s.own || s.ahead));
  return h_flex()
    .id("wr-git-bar")
    .h(40)
    .px(10)
    .gap(10)
    .flex_none()
    .w_full()
    .items_center()
    .bg(t.chrome)
    .border_t(1)
    .border_color(t.border)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .child(
      anchor(
        h_flex()
          .id("wr-branch")
          .h(HEIGHT.md)
          .px(7)
          .gap(6)
          .min_w(0)
          .items_center()
          .rounded(RADIUS.control)
          .text_size(TEXT.body)
          .cursor_pointer()
          .hover((x) => x.bg(t.hover))
          .tooltip("Branches: switch, create, merge / rebase, fetch")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => {
            if (s) g.branchMenu("above-start");
          })
          .child(icon("git-branch", { color: t.muted }))
          .child(div().min_w(0).truncate().child(name))
          .child(icon("chevron-down", { size: ICON.sm, color: t.dim })),
        g.branchKey(),
      ),
    )
    .when(ahead > 0 && !g.view, (el) => el.child(count("up", ahead, t.ansi3, s?.upstream ? `${plural(ahead, "commit")} to push` : "Commits on no remote")))
    .when(behind > 0 && !g.view, (el) => el.child(count("down", behind, t.ansi6, `${plural(behind, "commit")} to pull from ${s.upstream}`)))
    .child(div().flex_1())
    .when(act.quiet === "push", (el) => el.child(button("wr-push-quiet", `Push ${ahead}`, (_e, cx) => g.push(cx), { kind: "ghost", disabled: !canPush })))
    .when(act.main === "commit", (el) =>
      el.child(button("wr-commit-open", `Commit ${plural(n, "file")}`, (_e, cx) => openCompose(review, g, cx), { kind: "primary" })),
    )
    .when(act.main === "pull", (el) => el.child(button("wr-pull", `Pull ${behind}`, (_e, cx) => g.pull([], cx), { kind: "primary", icon: "arrow-down" })))
    .when(act.main === "push" && canPush, (el) => el.child(button("wr-push", `Push ${ahead}`, (_e, cx) => g.push(cx), { kind: "primary", icon: "arrow-up" })));
}

export function openCompose(review, g, cx) {
  g.composing = true;
  g.message.focus();
  review.redraw(cx);
}

function closeCompose(review, g, cx) {
  g.composing = false;
  g.amend = false;
  review.redraw(cx);
}

// Above the bar while committing: the message (several lines; ⌘↵ commits), Amend, Cancel, Commit and Commit & push.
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
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_key_down((e, cx) => {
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
          .text_color(t.ansi3)
          .tooltip("Its next commit may take your changes, or change what is staged")
          .child(div().size(6).rounded(3).bg(t.ansi3))
          .child(`${busy.program?.name ?? "An agent"} is working in this folder`),
      ),
    )
    .when(Boolean(pushed), (el) =>
      el.child(
        div()
          .text_size(TEXT.meta)
          .text_color(t.ansi3)
          .whitespace_normal()
          .child("The last commit is already pushed: pushing the new one will need a force push"),
      ),
    )
    .child(
      div()
        .id("wr-commit-message")
        .min_h(64)
        .px(10)
        .py(8)
        .rounded(RADIUS.control)
        .border_1()
        .border_color(t.accent)
        .bg(t.background)
        .cursor_text()
        .on_mouse_down("left", (_e, cx) => {
          cx.stop_propagation();
          g.message.focus();
        })
        .child(Textarea.new(g.message).w_full().text_size(12.5).text_color(t.foreground)),
    )
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .child(
          button("wr-amend", g.amend ? "Amend: on" : "Amend", (_e, cx) => g.toggleAmend(cx), {
            kind: g.amend ? "secondary" : "ghost",
            disabled: !g.status?.oid,
            tip: "Replace the last commit",
          }),
        )
        .child(div().flex_1())
        .child(button("wr-compose-cancel", "Cancel", (_e, cx) => closeCompose(review, g, cx), { kind: "ghost" }))
        .child(
          button("wr-commit", g.amend ? "Amend" : "Commit", (_e, cx) => g.commitStaged(cx, false), { disabled: !can, tip: can ? "⌘↵" : "Write a message" }),
        )
        .child(button("wr-commit-push", g.amend ? "Amend & push" : "Commit & push", (_e, cx) => g.commitStaged(cx, true), { kind: "primary", disabled: !can })),
    );
}

// The diff side while git shows something else than the uncommitted changes: a commit from the History, a branch
// looked at, a comparison. Its files on the left, the diff on the right.
export function commitSide(review, g, t) {
  const c = g.commit,
    sel = g.sel;
  const title = sel.kind === "compare" ? `${sel.name} → working tree` : c ? `${c.sha.slice(0, 7)} · ${c.message.split("\n")[0] || "(no message)"}` : "Loading…";
  return v_flex()
    .size_full()
    .min_w(0)
    .child(
      h_flex()
        .h(34)
        .px(8)
        .gap(8)
        .flex_none()
        .items_center()
        .border_b(1)
        .border_color(t.border)
        .child(
          button("wr-back", "Changes", (_e, cx) => backToChanges(g, cx), {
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

// The git side's diff (or a conflict's resolution), measured: the panel lays its lines out for this width.
export function diffBox(review, g) {
  return div()
    .id("wr-git-diff")
    .flex_1()
    .min_w(0)
    .min_h(0)
    .h_full()
    .on_size_change((size, cx) => {
      const width = size.width / (settings().zoom ?? 1);
      if (Math.abs(width - (review.gitDiffWidth ?? 0)) < 1) return;
      review.gitDiffWidth = width;
      g.relayDiff();
      g.redraw(cx);
    })
    .child(g.parts.diff);
}

// Merge, rebase or conflicts in the working tree: the operation's bar above the diff, and an agent to ask.
export function conflictSide(review, g, t, body) {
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
            button("wr-ask-agent", "Ask an agent to resolve", (_e, cx) => g.askAgent(cx), {
              size: "sm",
              disabled: !workers.length,
              tip: workers.length ? "Sends the list of files; you continue yourself" : "No agent works in this folder",
            }),
          ),
      ),
    )
    .child(div().flex_1().min_h(0).w_full().flex().child(body));
}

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
        (_e, cx) => {
          g.error = null;
          g.redraw(cx);
        },
        { size: "sm" },
      ),
    );
}
