import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { settings } from "herdr";
import { syncCounts } from "./git/git.js";
import { ago, button, glyph, openMenu, plural } from "./git/widgets.js";

// What goes to git, at the bottom of the Changes pane's left column: History › and the GIT block (branch, ↑↓ with
// Fetch · Pull · Push, the commit line). `g` is the pane's GitPanel (git/panel.js), drawn here instead of its own shell.

const WIP = { kind: "wip" };

export const backToChanges = (g, cx) => (g.view ? g.leaveView(cx) : g.select(WIP, cx));

function pill(t, arrow, n, tone) {
  const on = n > 0;
  return h_flex().id(`wr-pill-${arrow}`).h(20).px(7).gap(3).flex_none().items_center().rounded(10).text_size(11.5).font_family(settings().font ?? "JetBrains Mono")
    .when(on, (el) => el.bg(`${tone}26`).text_color(tone).font_semibold()).when(!on, (el) => el.text_color(t.dim))
    .child(svg(`mods/bitbucket-pr/icons/arrow-${arrow}.svg`).size(11)).child(String(n));
}

// Fetch / Pull / Push: Pull and Push outlined in their arrow's color while there is something to take or to send.
function syncButton(t, id, label, onClick, { tone = null, disabled = false, tip = null } = {}) {
  return button(t, id, label, onClick, { disabled, tip })
    .when(Boolean(tone) && !disabled, (el) => el.border_1().border_color(`${tone}99`).bg(`${tone}14`).text_color(tone).font_medium());
}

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

export function gitBlock(review, g, t) {
  const s = g.status, running = g.job?.state === "running", solving = g.conflictMode(), off = !s || running || solving || Boolean(g.view);
  const { ahead, behind } = syncCounts(s, g.unpushed.size);
  const canPush = Boolean(s?.oid && s.branch && (!s.own || s.ahead));
  const name = g.view ? g.view.name : s ? s.branch ?? (g.op?.head ? `${g.op.head} · rebasing` : `detached ${s.oid?.slice(0, 7) ?? ""}`) : "…";
  const branch = h_flex().id("wr-branch").h(26).px(8).gap(6).flex_1().min_w(0).items_center().rounded(6).bg(t.raised).border_1().border_color(t.input).text_size(12)
    .cursor_pointer().hover((x) => x.bg(t.hover)).tooltip("Branches: checkout, merge, rebase")
    .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); g.branchAt = e; }).on_click(() => { if (s) g.branchMenu(g.branchAt); })
    .child(svg(glyph("git-branch")).size(13).flex_none().text_color(t.muted))
    .child(div().flex_1().min_w(0).truncate().child(name))
    .child(svg(glyph("chevron-down")).size(11).flex_none().text_color(t.dim));
  const sync = h_flex().gap(3).items_center()
    .child(pill(t, "up", ahead, t.ansi3).tooltip(s?.upstream ? `${plural(ahead, "commit")} to push` : "Commits on no remote"))
    .child(pill(t, "down", behind, t.ansi4).tooltip(s?.upstream ? `${plural(behind, "commit")} to pull from ${s.upstream}` : "No upstream branch"))
    .child(div().flex_1())
    .child(syncButton(t, "wr-fetch", "Fetch", (_e, cx) => g.command("Fetching", ["fetch", "--prune"], cx), { disabled: off }))
    .child(syncButton(t, "wr-pull", "Pull", (_e, cx) => g.pull([], cx), { disabled: off || !s?.upstream, tone: behind > 0 ? t.ansi4 : null, tip: s?.upstream ? `git pull from ${s.upstream}` : "No upstream branch" }))
    .child(syncButton(t, "wr-push", ahead ? `Push ${ahead}` : "Push", (_e, cx) => g.push(cx), { disabled: off || !canPush, tone: ahead > 0 ? t.ansi3 : null }));
  return v_flex().flex_none().w_full().px(8).py(8).gap(7).bg(t.chrome).border_t(1).border_color(t.border)
    .child(h_flex().gap(8).items_center().child(div().flex_none().text_size(10.5).text_color(t.dim).child("GIT")).child(branch))
    .child(sync)
    .when(!g.view, (el) => el.child(commitLine(g, t)));
}

function commitLine(g, t) {
  const n = g.staged(), can = g.canCommit(), solving = g.conflictMode(), busy = g.workers().find((a) => a.status === "working");
  const pushed = g.amend && g.status?.own && !g.status.ahead;
  const hint = solving ? "Resolve the conflicts first" : g.amend ? "Message of the amended commit…" : n ? `Commit ${plural(n, "staged file")}…` : "Stage files to commit…";
  const field = h_flex().id("wr-commit-field").h(30).flex_1().min_w(0).px(9).relative().items_center().rounded(7).border_1().border_color(g.amend ? t.accent : t.input).bg(t.background).cursor_text()
    .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); g.message.focus(); })
    .when(!g.filled, (el) => el.child(div().absolute().left(9).top(0).h_full().flex().items_center().text_size(12).text_color(t.dim).child(hint)))
    .child(Input.new(g.message).w_full().text_size(12).text_color(t.foreground));
  const main = h_flex().id("wr-commit").h(30).pl(11).pr(9).flex_none().items_center().rounded_l(7).text_size(12).font_medium()
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .when(can, (el) => el.bg(t.solid).text_color(t.solid_foreground).cursor_pointer().hover((s) => s.opacity(0.9)).on_click((_e, cx) => g.commitStaged(cx, false)))
    .when(!can, (el) => el.bg(t.raised).text_color(t.dim).tooltip(solving ? "Resolve the conflicts first" : n || g.amend ? "Write a message" : "Stage something first"))
    .child(g.amend ? "Amend" : "Commit");
  const more = h_flex().id("wr-commit-more").h(30).w(22).flex_none().items_center().justify_center().rounded_r(7).border_l(1).border_color(t.background)
    .bg(can ? t.solid : t.raised).text_color(can ? t.solid_foreground : t.muted).cursor_pointer().hover((s) => s.opacity(0.85))
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_click((_e, cx) => {
      cx.stop_propagation();
      openMenu(g, [
        { label: g.amend ? "Amend: on" : "Amend the last commit", hint: g.amend ? "✓" : "", disabled: !g.status?.oid || solving, run: (cx) => g.toggleAmend(cx) },
        { label: g.amend ? "Amend & push" : "Commit & push", disabled: !can, run: (cx) => g.commitStaged(cx, true) },
      ]);
    })
    .child(svg(glyph("chevron-down")).size(11));
  return v_flex().gap(5)
    .when(Boolean(busy), (el) => el.child(h_flex().gap(6).items_center().text_size(11).text_color(t.ansi3).tooltip("Its next commit may take your changes, or change what is staged")
      .child(div().size(6).rounded(3).bg(t.ansi3)).child(`${busy.program?.name ?? "An agent"} is working in this folder`)))
    .when(Boolean(pushed), (el) => el.child(div().text_size(11).text_color(t.ansi3).whitespace_normal().child("The last commit is already pushed: pushing the new one will need a force push")))
    .child(h_flex().gap(6).items_center().child(field).child(h_flex().flex_none().child(main).child(more)));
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
