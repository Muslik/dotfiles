import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, panes, spaces, terminals, shared, setShared, run, exec, notify, playSound, setBadge, window, checking, watchFolder, layout, nextCommand, appHome, openOverlay } from "herdr";
import * as fs from "fs/promises";
import { pending, pendingDir } from "./plannotator.js";
import { Reader } from "./reader.js";
import { DRAFTS } from "./note.js";
import { Decided } from "./decided.js";
import { programIcon, segments, mono } from "./widgets.js";
import { openInbox, openSide, waiting } from "./panels.js";

// Herdr's Inbox: all that waits for the person. Plannotator reviews (plannotator.js) and agents that are blocked
// or done. A review Herdr can read opens by itself: the Agents panel shows on its Inbox with the review open. The headless copy (props { watch: true }) is the only writer of shared "inbox.items"; the Agents panel
// draws them. shared "agents.segment" says which part of the panel shows: "sessions" | "inbox".

export const ITEMS = "inbox.items", SEGMENT = "agents.segment", OPEN = "inbox.open";
const NOTIFIED = "inbox.notified";
const BEAT = () => `${appHome()}/data/plans/watch.beat`;

const base = (p) => String(p ?? "").split("/").filter(Boolean).at(-1) ?? "";
const find = (n, id) => !n || typeof n !== "object" ? null : n.id === id ? n : [...(n.children ?? []), ...(n.floating ?? [])].reduce((hit, c) => hit ?? find(c, id), null);
const inLayout = (id) => Boolean(find(layout(), id));

// A terminal without a pane (one an agent started with hc run) is where its parent is.
function tabOf(terminal, depth = 0) {
  const tab = agents().find((a) => a.address === terminal)?.tab ?? panes().find((p) => p.terminal === terminal)?.tab;
  const parent = !tab && depth < 5 && terminals().find((x) => x.address === terminal)?.parent;
  return tab ?? (parent ? tabOf(parent, depth + 1) : null);
}

function where(terminal) {
  const agent = agents().find((a) => a.address === terminal), tabId = tabOf(terminal);
  const space = spaces().find((s) => s.tabs.some((t) => t.id === tabId));
  return { agent, space, tab: space?.tabs.find((t) => t.id === tabId) };
}

const tagOf = (r) => r.mode === "plan" ? "plan" : r.mode === "review" ? "diff" : r.kind === "native" ? "md" : "html";
const targetOf = (r) => Array.isArray(r.target) ? r.target[0] : r.target;
const titleOf = (r) => r.label === "annotate-last" ? "Last message" : base(targetOf(r)) || r.label || r.project || "Review";
const subOf = (space, tab, terminal) => [space?.name, tab?.name, terminal].filter(Boolean).join(" · ");

export function inboxItems(reviews) {
  const reviewed = new Set(reviews.map((r) => r.terminal));
  const items = reviews.map((r) => {
    const { space, tab } = where(r.terminal);
    return { id: r.id, kind: "review", terminal: r.terminal ?? null, space: space?.id ?? null, tab: tab?.id ?? null, title: titleOf(r), sub: subOf(space, tab, r.terminal),
      tag: tagOf(r), since: r.openedAt ?? null, url: r.url, mode: r.label === "annotate-last" ? "annotate-last" : r.mode, pid: r.pid, port: r.port, target: targetOf(r) ?? null, project: r.project ?? null,
      native: r.kind === "native", worktree: r.kind === "worktree" };
  });
  for (const a of agents()) {
    if ((a.status !== "blocked" && a.status !== "done") || reviewed.has(a.address)) continue;
    const { space, tab } = where(a.address);
    items.push({ id: `${a.status}:${a.address}`, kind: a.status, terminal: a.address, space: a.space, tab: a.tab,
      title: a.pane_name || (tab?.named ? tab.name : a.title || a.tab_name), sub: subOf(space, tab, a.address), tag: null, since: a.since });
  }
  const rank = (i) => i.kind === "done" ? 1 : 0;
  return items.sort((x, y) => rank(x) - rank(y) || (x.since ?? Infinity) - (y.since ?? Infinity));
}

// The toast's action and any other way in: the Agents panel on its Inbox. Commands reach whichever copy is shown,
// the panel or the headless keeper, so both listen. "inbox.latest" also opens the newest review Herdr can read, "inbox.window" opens it in a window.
export const showInbox = openInbox;
export function listen(cx) {
  cx.spawn(async (cx) => {
    for (;;) {
      const command = await nextCommand();
      const id = (shared(ITEMS) ?? []).filter((i) => i.kind === "review" && i.native).sort((a, b) => (a.since ?? 0) - (b.since ?? 0)).at(-1)?.id ?? null;
      if (command === "inbox.latest" && id) setShared(OPEN, { id, at: Date.now(), click: true });
      if (command.startsWith("inbox.open:")) setShared(OPEN, { id: command.slice("inbox.open:".length), at: Date.now(), click: true });
      if (command === "inbox.window" && id) openOverlay({ kind: "window", key: `plan-reader-${id}`, mod: "agent-history", props: { view: "reader", id }, width: 0.8, height: 0.85 });
      if (command === "inbox" || command === "inbox.latest" || command.startsWith("inbox.open:")) showInbox();
      cx.notify();
    }
  });
}
export const inboxWatched = () => inLayout("inbox-watch");

const onScreen = (tabId) => window()?.visible !== false && spaces().some((s) => s.active && s.tabs.some((t) => t.id === tabId && t.active));

export class InboxWatch {
  constructor(cx) {
    this.reviews = null;
    if (checking()) return;
    this.notified = new Set(JSON.parse(localStorage.getItem(NOTIFIED) ?? "[]"));
    globalThis.inboxWatch?.watch?.cancel?.();
    globalThis.inboxWatch = this;
    cx.spawn(async (cx) => {
      await fs.mkdir(pendingDir(), { recursive: true }).catch(() => null);
      while (this.mine()) {
        try {
          const w = this.watch = watchFolder(pendingDir());
          await this.sync();
          await w;
        } catch { await cx.sleep(5000); }
      }
    });
    cx.spawn(async (cx) => {
      await fs.mkdir(pendingDir(), { recursive: true }).catch(() => null);
      for (; this.mine(); await cx.sleep(3000)) await exec("touch", [BEAT()]).catch(() => null);
    });
    cx.spawn(async (cx) => {
      for (let beat = 1; this.mine(); beat++) {
        await cx.sleep(1000);
        if (beat % (window()?.visible === false ? 10 : 5) === 0) await this.sync();
        else this.publish();
      }
      this.watch?.cancel();
    });
  }

  // One writer: a copy left from an older build or a closed block stops once a newer one starts.
  mine() { return globalThis.inboxWatch === this; }

  close() {
    this.watch?.cancel();
    if (!this.mine()) return;
    globalThis.inboxWatch = null;
    setBadge(null);
  }

  async sync() {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    do {
      this.again = false;
      try { this.reviews = await pending(); } catch (e) { console.log(`inbox: ${e?.message ?? e}`); }
    } while (this.again);
    this.busy = false;
    this.publish();
  }

  publish() {
    if (!this.reviews || !this.mine()) return;
    const items = inboxItems(this.reviews), json = JSON.stringify(items);
    if (json !== JSON.stringify(shared(ITEMS) ?? null)) setShared(ITEMS, items);
    const n = waiting(items).length;
    if (n !== this.badge) { this.badge = n; setBadge(n ? String(n) : null); }
    // Drafts of a review gone for about 20 s are dropped (one bad read of a pending file drops nothing).
    const live = new Set(this.reviews.map((r) => r.id));
    this.missing ??= new Map();
    for (const key of [DRAFTS, "inbox.attachments", "inbox.answers", "inbox.edits", "reader.ai", "reader.thread"]) {
      const kept = shared(key) ?? {}, gone = Object.keys(kept).filter((id) => !live.has(id));
      for (const id of gone) this.missing.set(id, (this.missing.get(id) ?? 0) + 1);
      const drop = gone.filter((id) => this.missing.get(id) >= 3 * 6);
      if (drop.length) setShared(key, Object.fromEntries(Object.entries(kept).filter(([id]) => !drop.includes(id))));
    }
    for (const id of live) this.missing.delete(id);
    this.announce(items.filter((i) => i.kind === "review"));
  }

  announce(reviews) {
    const ids = new Set(reviews.map((r) => r.id));
    let changed = false;
    for (const id of this.notified) if (!ids.has(id)) { this.notified.delete(id); changed = true; }
    for (const r of reviews) {
      if (this.notified.has(r.id)) continue;
      this.notified.add(r.id);
      changed = true;
      const { agent, space } = where(r.terminal);
      notify({ title: r.tag === "diff" ? "Diff waiting for review" : r.tag === "html" ? "Page waiting for review" : "Plan waiting for review",
        body: [agent?.program?.name, space?.name, r.title].filter(Boolean).join(" · "), level: "info", action: { name: r.native ? `agent-history.inbox.open:${r.id}` : "agent-history.inbox" } });
      if (!onScreen(r.tab)) playSound("blocked");
      if (r.native) { setShared(OPEN, { id: r.id, at: Date.now() }); showInbox(); }
    }
    if (changed) localStorage.setItem(NOTIFIED, JSON.stringify([...this.notified]));
  }
}

// ---- the panel

const age = (at) => {
  if (!at) return "";
  const m = Math.floor((Date.now() - at) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m} min` : m < 1440 ? `${Math.floor(m / 60)} h` : `${Math.floor(m / 1440)} d`;
};

const programOf = (terminal) => agents().find((a) => a.address === terminal)?.program ?? panes().find((p) => p.terminal === terminal)?.program ?? terminals().find((x) => x.address === terminal)?.program ?? null;

function browse(it) {
  if (it.url) exec("open", [it.url]).catch((e) => notify({ title: "Couldn't open the review", body: String(e?.message ?? e), level: "error" }));
}

export class InboxPanel {
  constructor() {
    this.born = Date.now() - 15000;
    this.selected = null;
    this.reader = null;
    this.decided = new Decided();
  }

  open(it, cx) {
    this.selected = it.id;
    if (it.kind !== "review") return run("agent.focus", { terminal: it.terminal });
    if (it.worktree && it.terminal) return this.review(it, cx);
    if (!it.native) return browse(it);
    this.reader?.release();
    const reader = this.reader = new Reader(it, cx, { onBack: (cx) => { if (this.reader !== reader) return; reader.release(); this.reader = null; cx.notify(); } });
  }

  // A diff the agent asked to have reviewed: its worktree in the Changes panel (wt-review), which answers it.
  review(it, cx) {
    run("agent.focus", { terminal: it.terminal });
    cx.spawn(async (cx) => { await cx.sleep(250); openSide("changes"); });
  }

  close() { this.reader?.release(); this.reader = null; }

  mark(t, it) {
    if (it.kind === "review") {
      const text = it.tag === "diff" || it.tag === "html" ? `${it.tag} ↗` : it.tag;
      if (it.tag === "diff") return div().id(`ib-web-${it.id}`).h(17).px(5).flex().items_center().rounded(4).border_1().border_color(t.border).font_family(mono()).text_size(10.5).text_color(t.muted)
        .cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click((_e, cx) => { cx.stop_propagation(); browse(it); }).child(text);
      return div().h(17).px(5).flex().items_center().rounded(4).border_1().border_color(t.border).font_family(mono()).text_size(10.5).text_color(t.muted).child(text);
    }
    const blocked = it.kind === "blocked";
    return div().h(17).px(6).flex().items_center().rounded(4).text_size(10.5).font_medium()
      .bg(blocked ? t.blocked : `${t.done}2e`).text_color(blocked ? t.background : t.done).child(blocked ? "Needs you" : "Done");
  }

  row(t, it) {
    const selected = this.selected === it.id;
    return h_flex().id(`ib-${it.id}`).flex_shrink_0().mx(6).px(10).py(7).gap(10).items_start().rounded(7).cursor_pointer()
      .when(selected, (el) => el.bg(t.selected)).when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => { this.open(it, cx); cx.notify(); })
      .child(div().pt(2).flex_none().child(programIcon(programOf(it.terminal), 14, t)))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().truncate().text_size(13).font_medium().child(it.title))
        .child(div().truncate().font_family(mono()).text_size(11).text_color(t.dim).child(it.sub)))
      .child(v_flex().flex_none().items_end().gap(4).child(this.mark(t, it))
        .child(div().font_family(mono()).text_size(11).text_color(t.dim).child(age(it.since))));
  }

  // A new review, a toast clicked or `agent-history.inbox.latest` run: shared OPEN names the review to read. Called by
  // the panel's timer, never while drawing (a reader's scroll and text states can't be made then). A review you are
  // writing in stays open; the new one waits in the list (its toast still opens it).
  follow(cx, items) {
    this.reader?.tick(cx);
    const ask = shared(OPEN);
    if (!ask?.at || ask.at === this.asked || ask.at < this.born) return;
    const it = items.find((i) => i.id === ask.id);
    if (!it) return;
    this.asked = ask.at;
    if (this.reader?.item.id === ask.id) return;
    if (this.reader && this.reader.writing && !ask.click) return;
    this.open(it, cx);
    cx.notify();
  }

  render(t, cx, items) {
    if (this.reader) return this.reader.render(t, cx);
    if (this.decided.open) return this.decided.view(t);
    this.decided.refresh(cx, items.filter((i) => i.kind === "review").map((i) => i.id).join(","));
    return div().size_full().relative().child(v_flex().id("ib-list").absolute().inset_0().overflow_y_scroll().py(6).gap(2)
      .when(items.length > 0, (el) => el.children(items.map((it) => this.row(t, it))))
      .when(!items.length, (el) => el.child(v_flex().flex_shrink_0().pt(40).pb(20).px(16).gap(4).items_center().text_size(12.5).text_color(t.dim)
        .child(div().text_color(t.muted).child("Nothing is waiting."))
        .child(div().whitespace_normal().text_center().child("Plannotator reviews and agents that need you show up here."))))
      .children(this.decided.section(t)));
  }
}

// The Agents panel: its head with the two parts, then the part shown.
export function agentsPanel(t, cx, history, inbox) {
  const items = shared(ITEMS) ?? [], n = waiting(items).length, part = shared(SEGMENT) === "inbox" ? "inbox" : "sessions";
  return v_flex().id("agents-panel").size_full().min_h(0).overflow_hidden().bg(t.background).text_color(t.foreground)
    .child(v_flex().flex_none().px(12).pt(9).pb(8).gap(8).border_b(1).border_color(t.border)
      .child(h_flex().gap(8).items_baseline().child(div().text_size(13).font_semibold().child("Agents"))
        .when(n > 0, (el) => el.child(div().text_size(12).text_color(t.dim).child(`${n} waiting`))))
      .child(h_flex().child(segments(t, "ag-part", [["sessions", "Sessions"], ["inbox", n ? `Inbox ${n}` : "Inbox"]], part, (v) => setShared(SEGMENT, v)))))
    .child(v_flex().flex_1().min_h(0).child(part === "inbox" ? inbox.render(t, cx, items) : history.render(t, cx)));
}
