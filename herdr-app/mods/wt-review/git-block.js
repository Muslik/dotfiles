import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Textarea } from "gpui-base";
import { settings } from "herdr";
import { barAction, syncCounts } from "./lib/git-ui/git.js";
import { ago, button, glyph, plural } from "./lib/git-ui/widgets.js";

// What goes to git in the Changes pane: History › under the tree, and the git bar across the bottom (branch, ↑↓, one
// action; the commit message opens above it). `g` is the pane's GitPanel (git/panel.js), drawn here instead of its own shell.

const WIP = { kind: "wip" };

export const backToChanges = (g, cx) => (g.view ? g.leaveView(cx) : g.select(WIP, cx));

export function historyBar(review, g, t) {
  const open = Boolean(g.historyOpen), last = !g.view ? g.commits?.[0] : null;
  const toggle = (_e, cx) => { g.historyOpen = !open; review.redraw(cx); g.redraw(cx); };
  const head = h_flex().id("wr-history").h(30).px(10).gap(6).flex_none().items_center().cursor_pointer().text_size(12).border_t(1).border_color(t.border)
    .hover((s) => s.bg(t.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(toggle)
    .child(svg(glyph(open ? "chevron-down" : "chevron-right")).size(12).flex_none().text_color(t.dim))
    .child(div().flex_none().text_color(t.muted).child("History"))
    .when(!open && Boolean(last), (el) => el.child(div().min_w(0).truncate().text_color(t.dim).child(`· last: ${last.subject || "(no message)"} · ${ago(last.at)}`)));
  if (!open) return head;
  return v_flex().flex_1().min_h(0).w_full().child(head).child(div().flex_1().min_h(0).w_full().child(g.parts.history));
}

// The bar across the bottom of the pane: the branch with what it has to send (↑, yellow) or to take (↓, teal), shown
// only when there is some, and the one action that makes sense now (barAction). Fetch runs by itself (main.js) and is
// in the branch menu.
export function gitBar(review, g, t) {
  const s = g.status, running = g.job?.state === "running", off = !s || running || g.conflictMode() || Boolean(g.view);
  const { ahead, behind } = syncCounts(s, g.unpushed.size), n = g.staged();
  const act = off ? { main: null, quiet: null } : barAction({ staged: n, ahead, behind });
  const name = g.view ? g.view.name : s ? s.branch ?? (g.op?.head ? `${g.op.head} · rebasing` : `detached ${s.oid?.slice(0, 7) ?? ""}`) : "…";
  const count = (arrow, k, tone, tip) => h_flex().id(`wr-${arrow}`).gap(2).flex_none().items_center().text_size(12).font_semibold().text_color(tone).tooltip(tip)
    .child(svg(`mods/bitbucket-pr/icons/arrow-${arrow}.svg`).size(12)).child(String(k));
  const outlined = (id, label, arrow, tone, onClick) => h_flex().id(id).h(28).px(11).gap(5).flex_none().items_center().rounded(7).text_size(12).font_medium()
    .border_1().border_color(`${tone}99`).bg(`${tone}14`).text_color(tone).cursor_pointer().hover((x) => x.bg(`${tone}26`))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
    .child(svg(`mods/bitbucket-pr/icons/arrow-${arrow}.svg`).size(12)).child(label);
  const canPush = Boolean(s?.oid && s.branch && (!s.own || s.ahead));
  return h_flex().id("wr-git-bar").h(40).px(10).gap(10).flex_none().w_full().items_center().bg(t.chrome).border_t(1).border_color(t.border)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .child(h_flex().id("wr-branch").h(28).px(7).gap(6).min_w(0).items_center().rounded(6).text_size(12.5).cursor_pointer()
      .hover((x) => x.bg(t.hover)).tooltip("Branches: switch, create, merge / rebase, fetch")
      .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); g.branchAt = e; }).on_click(() => { if (s) g.branchMenu(g.branchAt); })
      .child(svg(glyph("git-branch")).size(13).flex_none().text_color(t.muted))
      .child(div().min_w(0).truncate().child(name))
      .child(svg(glyph("chevron-down")).size(11).flex_none().text_color(t.dim)))
    .when(ahead > 0 && !g.view, (el) => el.child(count("up", ahead, t.ansi3, s?.upstream ? `${plural(ahead, "commit")} to push` : "Commits on no remote")))
    .when(behind > 0 && !g.view, (el) => el.child(count("down", behind, t.ansi6, `${plural(behind, "commit")} to pull from ${s.upstream}`)))
    .child(div().flex_1())
    .when(act.quiet === "push", (el) => el.child(button(t, "wr-push-quiet", `Push ${ahead}`, (_e, cx) => g.push(cx), { disabled: !canPush })))
    .when(act.main === "commit", (el) => el.child(button(t, "wr-commit-open", `Commit ${plural(n, "file")}`, (_e, cx) => openCompose(review, g, cx), { kind: "solid", h: 28 })))
    .when(act.main === "pull", (el) => el.child(outlined("wr-pull", `Pull ${behind}`, "down", t.ansi6, (cx) => g.pull([], cx))))
    .when(act.main === "push" && canPush, (el) => el.child(outlined("wr-push", `Push ${ahead}`, "up", t.ansi3, (cx) => g.push(cx))));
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
  const can = g.canCommit(), pushed = g.amend && g.status?.own && !g.status.ahead, busy = g.workers().find((a) => a.status === "working");
  return v_flex().id("wr-compose").flex_none().w_full().px(10).pt(10).pb(8).gap(8).bg(t.chrome).border_t(1).border_color(t.border)
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); closeCompose(review, g, cx); } })
    .when(Boolean(busy), (el) => el.child(h_flex().gap(6).items_center().text_size(11).text_color(t.ansi3).tooltip("Its next commit may take your changes, or change what is staged")
      .child(div().size(6).rounded(3).bg(t.ansi3)).child(`${busy.program?.name ?? "An agent"} is working in this folder`)))
    .when(Boolean(pushed), (el) => el.child(div().text_size(11).text_color(t.ansi3).whitespace_normal().child("The last commit is already pushed: pushing the new one will need a force push")))
    .child(div().id("wr-commit-message").min_h(64).px(10).py(8).rounded(8).border_1().border_color(t.accent).bg(t.background).cursor_text()
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); g.message.focus(); })
      .child(Textarea.new(g.message).w_full().text_size(12.5).text_color(t.foreground)))
    .child(h_flex().gap(6).items_center()
      .child(button(t, "wr-amend", g.amend ? "Amend: on" : "Amend", (_e, cx) => g.toggleAmend(cx), { kind: g.amend ? "strong" : "ghost", disabled: !g.status?.oid, tip: "Replace the last commit" }))
      .child(div().flex_1())
      .child(button(t, "wr-compose-cancel", "Cancel", (_e, cx) => closeCompose(review, g, cx), { h: 28 }))
      .child(button(t, "wr-commit", g.amend ? "Amend" : "Commit", (_e, cx) => g.commitStaged(cx, false), { kind: "strong", h: 28, disabled: !can, tip: can ? "⌘↵" : "Write a message" }))
      .child(button(t, "wr-commit-push", g.amend ? "Amend & push" : "Commit & push", (_e, cx) => g.commitStaged(cx, true), { kind: "solid", h: 28, disabled: !can })));
}

// The diff side while git shows something else than the uncommitted changes: a commit from the History, a branch
// looked at, a comparison. Its files on the left, the diff on the right.
export function commitSide(review, g, t) {
  const c = g.commit, sel = g.sel;
  const title = sel.kind === "compare" ? `${sel.name} → working tree` : c ? `${c.sha.slice(0, 7)} · ${c.message.split("\n")[0] || "(no message)"}` : "Loading…";
  return v_flex().size_full().min_w(0)
    .child(h_flex().h(34).px(8).gap(8).flex_none().items_center().border_b(1).border_color(t.border)
      .child(button(t, "wr-back", h_flex().gap(4).items_center().child(svg(glyph("chevron-left")).size(12)).child("Changes"), (_e, cx) => backToChanges(g, cx), { tip: "Back to the uncommitted changes" }))
      .child(div().flex_1().min_w(0).truncate().font_medium().child(title)))
    .when(Boolean(g.view), (el) => el.child(g.viewBar(t)))
    .child(h_flex().flex_1().min_h(0).w_full()
      .child(div().w(250).h_full().flex_none().border_r(1).border_color(t.border).child(g.parts.files))
      .child(diffBox(review, g)));
}

// The git side's diff (or a conflict's resolution), measured: the panel lays its lines out for this width.
export function diffBox(review, g) {
  return div().id("wr-git-diff").flex_1().min_w(0).min_h(0).h_full()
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
  const left = (g.status?.files ?? []).some((f) => f.conflict), workers = g.workers();
  return v_flex().size_full().min_w(0)
    .child(g.opBar(t))
    .when(left, (el) => el.child(h_flex().px(10).py(5).gap(8).flex_none().items_center().border_b(1).border_color(t.border).text_size(11.5).text_color(t.dim)
      .child(div().flex_1().min_w(0).truncate().child("Files marked ! are in conflict: pick one to resolve it here"))
      .child(button(t, "wr-ask-agent", "Ask an agent to resolve", (_e, cx) => g.askAgent(cx), { kind: "strong", disabled: !workers.length, tip: workers.length ? "Sends the list of files; you continue yourself" : "No agent works in this folder" }))))
    .child(div().flex_1().min_h(0).w_full().flex().child(body));
}

export function gitError(g, t) {
  return h_flex().px(12).py(6).gap(8).flex_none().items_center().bg(`${t.ansi1}17`).border_t(1).border_color(t.border)
    .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.ansi1).child(g.error))
    .child(button(t, "wr-git-error-x", svg(glyph("x")).size(12), (_e, cx) => { g.error = null; g.redraw(cx); }, { tip: "Dismiss" }));
}
