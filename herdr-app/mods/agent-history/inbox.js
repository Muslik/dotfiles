import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  agents,
  panes,
  spaces,
  terminals,
  run,
  exec,
  notify,
  playSound,
  setBadge,
  window,
  checking,
  watchFolder,
  layout,
  nextCommand,
  appHome,
  openOverlay,
  settings,
} from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import * as fs from "fs/promises";
import { pending, pendingDir } from "./lib/clients/plannotator.js";
import { DRAFTS } from "./note.js";
import { Decided } from "./decided.js";
import { TEXT, mono, colors } from "./lib/ui/tokens.js";
import { programIcon } from "./lib/ui/icons.js";
import { empty, pill, segments, tag } from "./lib/ui/controls.js";
import { openReview, openSide, waiting } from "./lib/panels/panels.js";
import { popoverOpen, togglePopover } from "./lib/ui/popover.js";
import { HistoryPanel } from "./history.js";

// Herdr's Inbox: all that waits for the person. Plannotator reviews (lib/clients/plannotator.js) and agents that are blocked
// or done. A review Herdr can read opens by itself: the Agents panel shows on its Inbox with the review open. The headless copy (props { watch: true }) is the only writer of shared "inbox.items"; the Agents panel
// draws them. shared "agents.segment" says which part of the panel shows: "sessions" | "inbox".

export const ITEMS = "inbox.items",
  SEGMENT = "agents.segment";
const NOTIFIED = "inbox.notified";
const BEAT = () => `${appHome()}/data/plans/watch.beat`;

const base = (p) =>
  String(p ?? "")
    .split("/")
    .filter(Boolean)
    .at(-1) ?? "";
const find = (n, id) =>
  !n || typeof n !== "object" ? null : n.id === id ? n : [...(n.children ?? []), ...(n.floating ?? [])].reduce((hit, c) => hit ?? find(c, id), null);
const inLayout = (id) => Boolean(find(layout(), id));

// A terminal without a pane (one an agent started with hc run) is where its parent is.
function tabOf(terminal, depth = 0) {
  const tab = agents().find((a) => a.address === terminal)?.tab ?? panes().find((p) => p.terminal === terminal)?.tab;
  const parent = !tab && depth < 5 && terminals().find((x) => x.address === terminal)?.parent;
  return tab ?? (parent ? tabOf(parent, depth + 1) : null);
}

function where(terminal) {
  const agent = agents().find((a) => a.address === terminal),
    tabId = tabOf(terminal);
  const space = spaces().find((s) => s.tabs.some((t) => t.id === tabId));
  return { agent, space, tab: space?.tabs.find((t) => t.id === tabId) };
}

const tagOf = (r) => (r.mode === "plan" ? "plan" : r.mode === "review" ? "diff" : r.kind === "native" ? "md" : "html");
const targetOf = (r) => (Array.isArray(r.target) ? r.target[0] : r.target);
const titleOf = (r) => (r.label === "annotate-last" ? "Last message" : base(targetOf(r)) || r.label || r.project || "Review");
const subOf = (space, tab, terminal) => [space?.name, tab?.name, terminal].filter(Boolean).join(" · ");

export function inboxItems(reviews) {
  const reviewed = new Set(reviews.map((r) => r.terminal));
  const items = reviews.map((r) => {
    const { space, tab } = where(r.terminal);
    return {
      id: r.id,
      kind: "review",
      terminal: r.terminal ?? null,
      space: space?.id ?? null,
      tab: tab?.id ?? null,
      title: titleOf(r),
      sub: subOf(space, tab, r.terminal),
      tag: tagOf(r),
      since: r.openedAt ?? null,
      url: r.url,
      mode: r.label === "annotate-last" ? "annotate-last" : r.mode,
      pid: r.pid,
      port: r.port,
      target: targetOf(r) ?? null,
      project: r.project ?? null,
      native: r.kind === "native",
      worktree: r.kind === "worktree",
    };
  });
  for (const a of agents()) {
    if ((a.status !== "blocked" && a.status !== "done") || reviewed.has(a.address)) continue;
    const { space, tab } = where(a.address);
    items.push({
      id: `${a.status}:${a.address}`,
      kind: a.status,
      terminal: a.address,
      space: a.space,
      tab: a.tab,
      title: a.pane_name || (tab?.named ? tab.name : a.title || a.tab_name),
      sub: subOf(space, tab, a.address),
      tag: null,
      since: a.since,
    });
  }
  const rank = (i) => (i.kind === "done" ? 1 : 0);
  return items.sort((x, y) => rank(x) - rank(y) || (x.since ?? Infinity) - (y.since ?? Infinity));
}

// The toast's action and any other way in: what waits opens where it is answered (openReview: a review as a pane in
// its agent's tab). Commands reach whichever copy is shown, the headless keeper always, so both listen; one acts.
// "inbox.latest": the newest review Herdr reads · "inbox.open:<id>": that one · "inbox.window": the newest in a window ·
// "history": the past sessions in a window.
export const showInbox = () => openReview();
export function listen(cx) {
  cx.spawn(async (cx) => {
    for (;;) {
      const command = await nextCommand(),
        done = (globalThis.inboxCommands ??= new Map());
      if (Date.now() - (done.get(command) ?? 0) < 400) continue;
      done.set(command, Date.now());
      const items = shared(ITEMS) ?? [],
        newest = items
          .filter((i) => i.kind === "review" && i.native)
          .sort((a, b) => (a.since ?? 0) - (b.since ?? 0))
          .at(-1);
      if (command === "inbox" || command === "inbox.latest") openReview(newest);
      if (command.startsWith("inbox.open:")) openReview(items.find((i) => i.id === command.slice("inbox.open:".length)));
      if (command === "inbox.window" && newest)
        openOverlay({
          kind: "window",
          key: `plan-reader-${newest.id}`,
          mod: "agent-history",
          props: { view: "reader", id: newest.id },
          width: 0.8,
          height: 0.85,
        });
      if (command === "history") openHistory();
      cx.notify();
    }
  });
}

// Past sessions (and the full Inbox) in a popover beside the sidebar's History row, its bottom at the row's; a second
// click on History closes it. The row is another mod's: it leaves its bounds in shared "agent-history.historyAt".
const HISTORY_HEIGHT = 560;
export function openHistory() {
  if (!popoverOpen("history")) setShared(SEGMENT, "sessions");
  // The sidebar's History row saves its bounds as the press reported them (window pixels), as the kit takes them.
  const bounds = shared("agent-history.historyAt") ?? undefined;
  const held = {};
  togglePopover(
    "history",
    ({ state }) =>
      div()
        .id("history-pop")
        .w_full()
        .h(HISTORY_HEIGHT)
        .child(agentsPanel(colors(), state.later, state.panel, state.inbox)),
    {
      width: 460,
      height: HISTORY_HEIGHT,
      placement: "right-end",
      bounds,
      setup: (cx) => {
        const panel = new HistoryPanel(cx);
        // Popover content gets no cx: what needs one (the Decided list's loading) runs as the panel's own task.
        const later = { spawn: (job) => panel.act((cx) => cx.spawn(job)), notify: () => panel.act((cx) => cx.notify()) };
        return Object.assign(held, { panel, inbox: new InboxPanel(), later });
      },
      onClose: () => {
        held.panel?.close();
        held.inbox?.close();
      },
    },
  );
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
          const w = (this.watch = watchFolder(pendingDir()));
          await this.sync();
          await w;
        } catch {
          await cx.sleep(5000);
        }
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
  mine() {
    return globalThis.inboxWatch === this;
  }

  close() {
    this.watch?.cancel();
    if (!this.mine()) return;
    globalThis.inboxWatch = null;
    setBadge(null);
  }

  async sync() {
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    do {
      this.again = false;
      try {
        this.reviews = await pending();
      } catch (e) {
        console.log(`inbox: ${e?.message ?? e}`);
      }
    } while (this.again);
    this.busy = false;
    this.publish();
  }

  // Without twitching: an agent that waits shows after 1.5 s of waiting and goes 3 s after it stopped; reviews at once.
  steady(fresh) {
    const now = Date.now(),
      seen = (this.seen ??= new Map()),
      out = [];
    for (const i of fresh) {
      const s = seen.get(i.id);
      seen.set(i.id, { first: s?.first ?? now, last: now, item: i });
    }
    for (const [id, s] of seen) {
      if (now - s.last > (s.item.kind === "review" ? 0 : 3000)) {
        seen.delete(id);
        continue;
      }
      if (s.item.kind === "review" || now - s.first >= 1500) out.push(s.item);
    }
    const order = (i) => (i.kind === "done" ? 1 : 0);
    return out.sort((x, y) => order(x) - order(y) || (x.since ?? Infinity) - (y.since ?? Infinity));
  }

  publish() {
    if (!this.reviews || !this.mine()) return;
    const items = this.steady(inboxItems(this.reviews)),
      json = JSON.stringify(items);
    if (json !== JSON.stringify(shared(ITEMS) ?? null)) setShared(ITEMS, items);
    const n = waiting(items).length;
    if (n !== this.badge) {
      this.badge = n;
      setBadge(n ? String(n) : null);
    }
    // Drafts of a review gone for about 20 s are dropped (one bad read of a pending file drops nothing).
    const live = new Set(this.reviews.map((r) => r.id));
    this.missing ??= new Map();
    for (const key of [DRAFTS, "inbox.attachments", "inbox.answers", "inbox.edits", "inbox.panes", "reader.ai", "reader.thread"]) {
      const kept = shared(key) ?? {},
        gone = Object.keys(kept).filter((id) => !live.has(id));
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
    for (const id of this.notified)
      if (!ids.has(id)) {
        this.notified.delete(id);
        changed = true;
      }
    for (const r of reviews) {
      if (this.notified.has(r.id)) continue;
      this.notified.add(r.id);
      changed = true;
      const { agent, space } = where(r.terminal);
      notify({
        title: r.tag === "diff" ? "Diff waiting for review" : r.tag === "html" ? "Page waiting for review" : "Plan waiting for review",
        body: [agent?.program?.name, space?.name, r.title].filter(Boolean).join(" · "),
        level: "info",
        action: { name: `agent-history.inbox.open:${r.id}` },
      });
      if (!onScreen(r.tab)) playSound("blocked");
      if (r.native) openReview(r, { focus: false });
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

const programOf = (terminal) =>
  agents().find((a) => a.address === terminal)?.program ??
  panes().find((p) => p.terminal === terminal)?.program ??
  terminals().find((x) => x.address === terminal)?.program ??
  null;

function browse(it) {
  if (it.url) exec("open", [it.url]).catch((e) => notify({ title: "Couldn't open the review", body: String(e?.message ?? e), level: "error" }));
}

export class InboxPanel {
  constructor() {
    this.selected = null;
    this.decided = new Decided();
  }

  open(it) {
    this.selected = it.id;
    openReview(it);
  }

  close() {}

  mark(t, it) {
    if (it.kind === "review") {
      const text = it.tag === "diff" || it.tag === "html" ? `${it.tag} ↗` : it.tag;
      if (it.tag === "diff")
        return div()
          .id(`ib-web-${it.id}`)
          .cursor_pointer()
          .tooltip("Open in the browser")
          .on_click((_e, cx) => {
            cx.stop_propagation();
            browse(it);
          })
          .child(tag(text, { mono: true }));
      return tag(text, { mono: true });
    }
    return it.kind === "blocked" ? pill("Needs you", "blocked") : pill("Done", "done");
  }

  row(t, it) {
    const selected = this.selected === it.id;
    return h_flex()
      .id(`ib-${it.id}`)
      .flex_shrink_0()
      .mx(6)
      .px(10)
      .py(7)
      .gap(10)
      .items_start()
      .rounded(7)
      .cursor_pointer()
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => {
        this.open(it);
        cx.notify();
      })
      .child(
        div()
          .pt(2)
          .flex_none()
          .child(programIcon(programOf(it.terminal))),
      )
      .child(
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(2)
          .child(div().truncate().text_size(TEXT.title).font_medium().child(it.title))
          .child(div().truncate().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(it.sub)),
      )
      .child(
        v_flex()
          .flex_none()
          .items_end()
          .gap(4)
          .child(this.mark(t, it))
          .child(div().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(age(it.since))),
      );
  }

  render(t, cx, items) {
    if (this.decided.open) return this.decided.view(t);
    this.decided.refresh(
      cx,
      items
        .filter((i) => i.kind === "review")
        .map((i) => i.id)
        .join(","),
    );
    return div()
      .size_full()
      .relative()
      .child(
        v_flex()
          .id("ib-list")
          .absolute()
          .inset_0()
          .overflow_y_scroll()
          .py(6)
          .gap(2)
          .when(items.length > 0, (el) => el.children(items.map((it) => this.row(t, it))))
          .when(!items.length, (el) =>
            el.child(
              div()
                .flex_shrink_0()
                .pt(18)
                .child(empty({ icon: "inbox", title: "Nothing is waiting.", text: "Plannotator reviews and agents that need you show up here." })),
            ),
          )
          .children(this.decided.section(t)),
      );
  }
}

// The Agents panel: its head with the two parts, then the part shown.
export function agentsPanel(t, cx, history, inbox) {
  const items = shared(ITEMS) ?? [],
    n = waiting(items).length,
    part = shared(SEGMENT) === "inbox" ? "inbox" : "sessions";
  return v_flex()
    .id("agents-panel")
    .size_full()
    .min_h(0)
    .overflow_hidden()
    .bg(t.background)
    .text_color(t.foreground)
    .child(
      v_flex()
        .flex_none()
        .px(12)
        .pt(9)
        .pb(8)
        .gap(8)
        .border_b(1)
        .border_color(t.border)
        .child(
          h_flex()
            .gap(8)
            .items_baseline()
            .child(div().text_size(TEXT.title).font_semibold().child("Agents"))
            .when(n > 0, (el) => el.child(div().text_size(TEXT.body).text_color(t.dim).child(`${n} waiting`))),
        )
        .child(
          h_flex().child(
            segments(
              "ag-part",
              [
                { value: "sessions", label: "Sessions" },
                { value: "inbox", label: "Inbox", count: n || undefined },
              ],
              part,
              (v) => setShared(SEGMENT, v),
            ),
          ),
        ),
    )
    .child(
      v_flex()
        .flex_1()
        .min_h(0)
        .child(part === "inbox" ? inbox.render(t, cx, items) : history.render(t, cx)),
    );
}
