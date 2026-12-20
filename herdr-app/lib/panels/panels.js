// @ts-check
import { run, panes, agents, spaces, openOverlay, notify, exec, layout } from "herdr";
import { setShared, shared } from "../config/state.js";
import { git } from "../clients/git.js";
import { PANELS, panelList } from "./list.js";

// What opens and shows my panels (the panels themselves: list.js). Everything that opens or names one goes through here.
// Copied by sync.py into the mods that import it.

export { PANELS, panelList };

/**
 * @typedef {import("herdr").PaneInfo} PaneInfo
 * @typedef {import("../config/state.js").InboxItem} InboxItem
 * @typedef {{ id?: string, hidden?: boolean, active?: string, size?: { px?: number, weight?: number }, children?: LayoutNode[] }} LayoutNode
 * @typedef {{ mod: string, props: any, tab: string, title?: string }} PaneMod a mod pane we opened: what it shows
 * @typedef {PaneMod & { at: number }} PaneAsk a mod pane asked for, not there yet
 */

// What the Workbench saved, published by its headless copy: { panels, prefix, keys, commands }.
/** Ids of the global panels (their own column, not a tab's). */
export const GLOBAL = PANELS.filter((p) => p.global).map((p) => p.id);
/** What the Workbench saved (workbench.json), or {}. */
export const config = () => shared("workbench.config") ?? {};

/** The shown space. @returns {import("herdr").SpaceInfo | undefined} */
export const activeSpace = () => spaces().find((s) => s.active);

// The terminal the sidebar is about: the focused one of the shown tab, the last focused while the sidebar has the
// keyboard, else an agent's, else any.
const LAST = "panels.last"; // { tab: pane }, one for every mod: each has its own copy of this file
const inTab = () => {
  const tab = activeSpace()?.tabs.find((tb) => tb.active)?.id;
  return { tab, here: panes().filter((p) => p.tab === tab && p.terminal && p.cwd) };
};
/** @param {string} tab @param {string} pane */
const remember = (tab, pane) => {
  if (shared(LAST)?.[tab] !== pane) setShared(LAST, { ...shared(LAST), [tab]: pane });
};

/** Remembers the shown tab's focused terminal. Called all the time by the headless copy of `panels`, and before the sidebar takes the keyboard. */
export function noteTerminal() {
  const { tab, here } = inTab(),
    focused = here.find((p) => p.focused);
  if (focused) remember(tab, focused.pane);
}

/** The terminal the sidebar is about (see above), or undefined. @returns {PaneInfo | undefined} */
export function gitSource() {
  const { tab, here } = inTab(),
    withAgent = new Set(agents().map((a) => a.pane));
  return here.find((p) => p.focused) ?? here.find((p) => p.pane === shared(LAST)?.[tab]) ?? here.find((p) => withAgent.has(p.pane)) ?? here[0];
}

// ---- the sidebar

/** @type {(n: LayoutNode | null | undefined, id: string) => LayoutNode | null} */
const node = (n, id) => (!n ? null : n.id === id ? n : (n.children ?? []).reduce((/** @type {LayoutNode | null} */ found, c) => found ?? node(c, id), null));

/** The id of the panel in view, or null. @returns {string | null} */
export function sideShown() {
  const root = /** @type {LayoutNode} */ (layout()),
    panel = node(root, "panel");
  return panel && !panel.hidden ? (PANELS.find((p) => p.block === node(root, "panel-body")?.active)?.id ?? null) : null;
}

/** Whether a panel is in view: a tab's in the sidebar, a global one in its own column. @param {string} id @returns {boolean} */
export function panelShown(id) {
  const p = PANELS.find((x) => x.id === id);
  if (p?.pane) return Boolean(workPane());
  if (!p?.global) return sideShown() === id;
  const col = node(/** @type {LayoutNode} */ (layout()), p.block);
  return Boolean(col && !col.hidden);
}

const FOCUS = "panels.focus";

// Every tab has its own sidebar (side-keeper.js): an opening says for which tab it is.
/** @param {string} id @param {string} [tab] */
const askFocus = (id, tab = inTab().tab) => setShared(FOCUS, { id, tab, at: Date.now() });

/**
 * Opens panel `id`: a global one in its column, Changes and Git as the tab's pane, else in the sidebar of tab `tab`.
 * @param {string} id
 * @param {string} [tab] the shown one when left out
 */
export function openSide(id, tab) {
  if (GLOBAL.includes(id)) return showGlobal(id);
  if (id === "git" || PANELS.find((p) => p.id === id)?.pane) return openWork(/** @type {"changes" | "git"} */ (id));
  noteTerminal();
  if (narrow()) putAside();
  run("layout.select", { stack: "panel-body", child: PANELS.find((p) => p.id === id).block });
  run("layout.show", { id: "panel" });
  askFocus(id, tab);
}

/** Closes the sidebar, brings back the global columns it put aside and gives the keyboard to its terminal. */
export function closeSide() {
  run("layout.hide", { id: "panel" });
  bringBack();
  const back = gitSource();
  if (back) run("pane.focus", { pane: back.pane });
}

/**
 * Asked by a panel's own clock: was it opened just now, so that it takes the keyboard? Once per opening.
 * @param {string} id
 * @param {object} panel the panel's view; takeFocus notes the opening on it (focusedAt)
 * @returns {boolean}
 */
export function takeFocus(id, panel) {
  const asked = shared(FOCUS),
    seen = /** @type {{ focusedAt?: number }} */ (panel);
  if (asked?.id !== id || asked.at === seen.focusedAt) return false;
  seen.focusedAt = asked.at;
  return Date.now() - asked.at < 2000;
}

// Almost the whole width, a strip of the terminal left, and back to the width it had. room: the width of both.
const STRIP = 300,
  USUAL = 460;
/** The sidebar's width, px. @returns {number} */
export const sideWidth = () => node(/** @type {LayoutNode} */ (layout()), "panel")?.size?.px ?? USUAL;
const WIDE = "panels.wide"; // { px: widened to, back: the width before }
/** @returns {{ px: number, back: number } | undefined} */
const wide = () => /** @type {any} */ (shared(WIDE));
/** Whether the sidebar is at the width toggleWide gave it. @returns {boolean} */
export const isWide = () => Math.abs(sideWidth() - (wide()?.px ?? -100)) < 2; // dragged since: its width is the person's again
/** Widens the sidebar to almost `room`, or back to the width it had. @param {number} room the sheet's width, px */
export function toggleWide(room) {
  if (isWide()) return run("layout.resize", { id: "panel", px: wide().back });
  const px = Math.max(USUAL, Math.round(room - STRIP));
  setShared(WIDE, /** @type {any} */ ({ px, back: sideWidth() < px - 40 ? sideWidth() : USUAL }));
  run("layout.resize", { id: "panel", px });
}

// Opens a panel, or closes the sidebar when it is the one in view. Git on a folder that isn't a repository gets a
// small dialog offering to make one, not an empty panel.
/** Opens panel `id`, or closes it when it is in view. @param {string} id @returns {Promise<unknown>} */
export async function openById(id) {
  if (GLOBAL.includes(id)) return toggleGlobal(id);
  if (id === "changes") return toggleWork(id);
  if (sideShown() === id) return closeSide();
  if ((id === "tasks" || id === "pr") && shared("contexts.of")?.[activeSpace()?.id] === "personal")
    return notify({ title: `${panelList().find((p) => p.id === id).name} is for Work spaces`, body: "Switch to a Work space to open it.", timeout: 4000 });
  const from = id === "git" ? gitSource() : null,
    on = activeSpace()?.machine ?? null;
  if (from) {
    const r = await git(["rev-parse", "--git-dir"], { cwd: from.cwd, on }).catch(/** @returns {null} */ () => null);
    if (r && r.code !== 0 && /not a git repository/i.test(r.stderr))
      return openOverlay({ mod: "wt-review", width: 300, height: 190, kind: "dialog", props: { view: "init", cwd: from.cwd, on } });
  }
  if (id === "git") return openWork("git"); // Changes with its History open: Git has no button of its own
  openSide(id);
}

// The Git panel on a checkout, in the tab of a terminal standing in it if there is one. It stays there until the
// person goes to another terminal or folder.
export const GIT_AT = "panels.git";
/** Opens the Git panel on checkout `path`, in the tab of a terminal standing in it if there is one. @param {string} path */
export function gitAt(path) {
  // A worktree can lie inside another checkout: a terminal belongs to the innermost one.
  const all = [
    path,
    ...Object.values(shared("worktrees.index") ?? {})
      .flat()
      .map((w) => w.path),
  ];
  /** @param {string} cwd */
  const home = (cwd) => all.filter((w) => cwd === w || cwd.startsWith(`${w}/`)).sort((a, b) => b.length - a.length)[0];
  const p = panes().find((x) => x.terminal && x.cwd && home(x.cwd) === path),
    space = p && spaces().find((s) => s.tabs.some((tb) => tb.id === p.tab));
  if (space) {
    askFocus("git", p.tab); // before the switch, so that the tab doesn't first get what it had
    run("space.select", { id: space.id });
    run("tab.select", { id: p.tab });
    run("pane.focus", { pane: p.pane });
    remember(p.tab, p.pane);
  }
  setShared(GIT_AT, { path, on: null, at: Date.now() });
  openSide("git", p?.tab);
}

// What the tab row knows of a space's folder (a repository until found otherwise, so nothing pops in late):
// { repo, n } (n: changed files), counted by the headless copy of this mod.
/** @param {{ id: string } | null | undefined} space @returns {import("../config/state.js").Place} */
export const placeOf = (space) => shared("panels.places")?.[space?.id] ?? { repo: true, n: 0 };

// ---- the global panels (Agents): their own columns, beside the sidebar

// The width of the sheet (the tab row's), published by my-sheet-tabs. Below NARROW a tab's panel and the Agents column
// don't both fit: opening a tab's panel puts the column aside, closing it brings the column back.
export const ROOM = "panels.room",
  NARROW = 1100;
const ASIDE = "panels.aside"; // { ids: the global panels put aside, to come back; at: the last change of the columns }
const SETTLE = 800; // ms the layout gets to follow before the tab row corrects it
const narrow = () => (shared(ROOM) ?? Infinity) < NARROW;
/** @param {string} id */
const blockOf = (id) => PANELS.find((p) => p.id === id).block;
const aside = () => shared(ASIDE)?.ids ?? [];
/** @param {string[]} ids */
const setAside = (ids) => setShared(ASIDE, { ids, at: Date.now() });

function putAside() {
  const shown = GLOBAL.filter(panelShown);
  if (!shown.length) return;
  setAside([...new Set([...aside(), ...shown])]);
  for (const id of shown) run("layout.hide", { id: blockOf(id) });
}

function bringBack() {
  const back = aside();
  if (!back.length) return;
  setAside([]);
  for (const id of back) run("layout.show", { id: blockOf(id) });
}

/** Shows global panel `id` in its column (on a narrow sheet the sidebar makes room). @param {string} id */
export function showGlobal(id) {
  setAside(aside().filter((x) => x !== id));
  if (narrow() && sideShown()) run("layout.hide", { id: "panel" });
  run("layout.show", { id: blockOf(id) });
  askFocus(id);
}

/** Shows or hides global panel `id`. @param {string} id */
export function toggleGlobal(id) {
  if (!panelShown(id)) return showGlobal(id);
  setAside(aside().filter((x) => x !== id));
  run("layout.hide", { id: blockOf(id) });
  const back = gitSource();
  if (back) run("pane.focus", { pane: back.pane });
}

// Asked by the tab row on every render: on a narrow sheet a tab's panel that came by itself (a switch of tabs) puts
// the global columns aside too, and its leaving brings them back. Returns { run } to do in a timer, { later: ms } to
// ask again once the layout had time to follow, or null.
/** @param {number} [now] ms @returns {{ run: () => void, later?: undefined } | { later: number, run?: undefined } | null} */
export function fitGlobal(now = Date.now()) {
  const both = narrow() && Boolean(sideShown());
  const todo = both && GLOBAL.some(panelShown) ? putAside : !both && aside().length ? bringBack : null;
  if (!todo) return null;
  const wait = SETTLE - (now - (shared(ASIDE)?.at ?? 0));
  return wait > 0 ? { later: wait + 50 } : { run: todo };
}

// ---- the Inbox (published by agent-history's watcher): reviews and agents waiting for the person

/** The Inbox: reviews and agents waiting. @returns {InboxItem[]} */
export const inboxItems = () => shared("inbox.items") ?? [];
/** The items waiting for the person's decision: reviews and agents that ask. @param {InboxItem[]} [items] @returns {InboxItem[]} */
export const waiting = (items = inboxItems()) => items.filter((i) => i.kind === "review" || i.kind === "blocked");
/** The review waiting on a terminal (else on a tab), or null. @param {{ terminal?: string, tab?: string }} where @returns {InboxItem | null} */
export const reviewOf = ({ terminal, tab }) => inboxItems().find((i) => i.kind === "review" && (terminal ? i.terminal === terminal : i.tab === tab)) ?? null;
/** @param {InboxItem} item @returns {string} */
export const reviewLabel = (item) => (item.tag === "diff" ? "\u25C6 Diff" : "\u25C6 Review");

// What waits for the person, opened where it is answered. A review Herdr reads: a pane in its agent's tab, right of the
// agent's terminal (once: again shows that pane; an agent without a pane of its own gets a window). A code review: the
// agent's worktree in Changes. A page or PR: the browser. An agent that waits: the agent. focus: also show that tab.
export const REVIEW_PANES = "inbox.panes"; // { [review id]: its pane }
const kept = /** @type {{ reviewOpening?: Map<string, number> }} */ (globalThis);
const opening = (kept.reviewOpening ??= new Map()); // review id -> when its pane was asked for
/**
 * Opens what waits for the person where it is answered (see above).
 * @param {InboxItem} [item] the first native review, else the first waiting item
 * @param {{ focus?: boolean }} [options] focus: also show that tab
 * @returns {unknown}
 */
export function openReview(item = waiting().find((i) => i.kind === "review" && i.native) ?? waiting()[0], { focus = true } = {}) {
  if (!item) return;
  if (item.kind !== "review") return item.terminal && run("agent.focus", { terminal: item.terminal });
  if (item.worktree && item.terminal) {
    run("agent.focus", { terminal: item.terminal });
    return openSide("changes");
  }
  if (!item.native) return item.url && exec("open", [item.url]).catch(/** @returns {null} */ () => null);
  const known = (shared(REVIEW_PANES) ?? {})[item.id];
  if (known && panes().some((p) => p.pane === known)) {
    if (focus && item.terminal) run("agent.focus", { terminal: item.terminal });
    return run("pane.focus", { pane: known });
  }
  const host = panes().find((p) => p.terminal === item.terminal);
  // A reader pane already in that tab nobody claimed (it opened while the tab was out of view, so it hasn't started).
  const there = host && reviewPane(item.id, host.tab);
  if (there) {
    if (focus) run("agent.focus", { terminal: item.terminal });
    return run("pane.focus", { pane: there });
  }
  if (!host)
    return openOverlay({
      kind: "window",
      key: `plan-reader-${item.id}`,
      mod: "agent-history",
      props: { view: "reader", id: item.id },
      width: 0.8,
      height: 0.85,
    });
  // The reader in the new pane writes down its pane (reviewPane); until then a second open waits for it.
  if (Date.now() - (opening.get(item.id) ?? 0) < 3000) return;
  opening.set(item.id, Date.now());
  if (focus) run("agent.focus", { terminal: item.terminal });
  splitMod(host, "agent-history", { view: "reader", id: item.id }, { title: item.title || "Review" });
}

/**
 * The pane a review's reader is in: the one it wrote down, else an agent-history pane in that tab nobody claimed.
 * @param {string} id the review
 * @param {string} tab
 * @returns {string | null}
 */
export function reviewPane(id, tab) {
  const all = shared(REVIEW_PANES) ?? {},
    mine = all[id];
  if (mine && panes().some((p) => p.pane === mine)) return mine;
  const taken = new Set(Object.values(all)),
    free = panes().filter((p) => p.mod === "agent-history" && p.tab === tab && !taken.has(p.pane));
  if (free.length !== 1) return null;
  setShared(REVIEW_PANES, { ...all, [id]: free[0].pane });
  opening.delete(id);
  return free[0].pane;
}
/** @param {InboxItem} [item] */
export const openInbox = (item) => openReview(item);

// ---- a tab's panes side by side (Split) or one at a time (Stack). Stack is Herdr's zoom, kept on by the headless copy
// of panels: in a stacked tab one pane is always zoomed, the pane header (my-sheet-pane) shows them all as tabs.

export const STACK = "panes.stack"; // { [tab]: true }
const tabNow = () => activeSpace()?.tabs.find((tb) => tb.active)?.id ?? null;
/** Whether tab `tab` shows one pane at a time. @param {string | null} [tab] @returns {boolean} */
export const stacked = (tab = tabNow()) => Boolean(tab && shared(STACK)?.[tab]);
/** @param {string | null} tab @returns {PaneInfo[]} */
export const tabPanes = (tab) => panes().filter((p) => p.tab === tab);

/** Switches a tab between Split and Stack. @param {string | null} [tab] */
export function toggleStack(tab = tabNow()) {
  if (!tab) return;
  const on = !stacked(tab),
    next = { ...(shared(STACK) ?? {}) };
  if (on) next[tab] = true;
  else delete next[tab];
  setShared(STACK, next);
  const list = tabPanes(tab),
    zoomed = list.find((p) => p.zoomed);
  if (on && !zoomed && list.length > 1) run("pane.zoom", { pane: (list.find((p) => p.focused) ?? list[0]).pane });
  if (!on && zoomed) run("pane.zoom", { pane: zoomed.pane });
}

/** The next (by 1) or previous (by -1) pane of a stacked tab to the front, in the header's order, round. @param {number} by @param {string | null} [tab] */
export function stackStep(by, tab = tabNow()) {
  const list = tabPanes(tab);
  if (list.length < 2) return;
  const at = Math.max(
    0,
    list.findIndex((p) => p.zoomed),
  );
  showInStack(list[(at + by + list.length) % list.length].pane);
}

/** Brings a pane of a stacked tab to the front. @param {string} pane @returns {unknown} */
export function showInStack(pane) {
  const p = panes().find((x) => x.pane === pane);
  if (!p) return;
  const zoomed = tabPanes(p.tab).find((x) => x.zoomed);
  if (zoomed?.pane === pane) return run("pane.focus", { pane });
  if (zoomed) run("pane.zoom", { pane: zoomed.pane });
  run("pane.zoom", { pane });
}

// The headless copy, often: a stacked tab with two panes or more shows one; one just opened (a split, a review) or
// given the focus comes to the front. seen: Map tab -> the panes it had last time. Closed tabs leave the list.
/** @param {Map<string, Set<string>>} seen tab -> the panes it had last time */
export function keepStacks(seen) {
  const map = shared(STACK) ?? {},
    tabs = new Set(spaces().flatMap((s) => s.tabs.map((tb) => tb.id)));
  for (const tab of Object.keys(map)) {
    if (!tabs.has(tab)) continue;
    const list = tabPanes(tab),
      known = seen.get(tab);
    seen.set(tab, new Set(list.map((p) => p.pane)));
    if (list.length < 2) continue;
    const zoomed = list.find((p) => p.zoomed),
      fresh = known && list.find((p) => !known.has(p.pane)),
      focus = list.find((p) => p.focused);
    if (fresh && zoomed?.pane !== fresh.pane) showInStack(fresh.pane);
    // Focus went to a pane behind the front one (a click in Needs you, pane.go, an agent picked): it comes forward.
    else if (focus && zoomed && focus.pane !== zoomed.pane) showInStack(focus.pane);
    else if (!zoomed) run("pane.zoom", { pane: (focus ?? list[0]).pane });
  }
  if (Object.keys(map).some((tab) => !tabs.has(tab)))
    setShared(
      STACK,
      Object.fromEntries(
        Object.keys(map)
          .filter((tab) => tabs.has(tab))
          .map((tab) => [tab, true]),
      ),
    );
}

// ---- mod panes we open (a review, Changes): what they are, so the header can float one as a window and put it back.
// Herdr doesn't tell a pane's props, so the opener writes them down (PANE_ASKED) and the headless copy of panels pairs
// them with the pane that appears (PANE_MODS).

export const PANE_MODS = "panes.mods"; // { [pane]: { mod, props, tab, title } }
const PANE_ASKED = "panes.asked"; // [{ mod, props, tab, title, at }]
export const FLOATS = "panes.floats"; // { [window key]: { mod, props, tab, title } }

/**
 * Opens mod `mod` as a pane beside `host` and writes down what it shows (claimPanes pairs it with the pane).
 * @param {{ pane: string, tab: string }} host
 * @param {string} mod
 * @param {any} modProps
 * @param {{ title?: string, direction?: "right" | "down" }} [options]
 */
export function splitMod(host, mod, modProps, { title = mod, direction = "right" } = {}) {
  /** @type {PaneAsk[]} */
  const asked = (shared(PANE_ASKED) ?? []).filter((a) => Date.now() - a.at < 15000);
  /** @type {PaneAsk} */
  const ask = { mod, props: modProps ?? {}, tab: host.tab, title, at: Date.now() };
  setShared(PANE_ASKED, [...asked, ask]);
  run("pane.split", { direction, pane: host.pane, mod, props: modProps ?? {} });
}

/** The headless copy, often: a new mod pane takes the oldest matching ask of its tab; gone panes leave the list. */
export function claimPanes() {
  const known = /** @type {Record<string, PaneMod>} */ (shared(PANE_MODS) ?? {});
  const all = panes(),
    live = new Set(all.map((p) => p.pane));
  /** @type {PaneAsk[]} */
  let asked = (shared(PANE_ASKED) ?? []).filter((a) => Date.now() - a.at < 15000),
    changed = false;
  /** @type {Record<string, PaneMod>} */
  const next = Object.fromEntries(Object.entries(known).filter(([pane]) => live.has(pane)));
  if (Object.keys(next).length !== Object.keys(known).length) changed = true;
  for (const p of all) {
    if (!p.mod || next[p.pane]) continue;
    const i = asked.findIndex((a) => a.mod === p.mod && a.tab === p.tab);
    if (i < 0) continue;
    const { at, ...info } = asked[i];
    next[p.pane] = info;
    asked = asked.filter((_, n) => n !== i);
    if (info.title && !p.name) run("pane.rename", { pane: p.pane, name: info.title });
    changed = true;
  }
  if (changed) {
    setShared(PANE_MODS, next);
    setShared(PANE_ASKED, asked);
  }
}

/** @param {PaneMod} info */
const floatKey = (info) => `float-${info.mod}-${[...JSON.stringify(info.props)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36)}`;

/** A mod pane into a window over the workspace: a bar to drag it by (the float mod), the mod below. @param {string} pane */
export function floatPane(pane) {
  const info = /** @type {PaneMod} */ ((shared(PANE_MODS) ?? {})[pane]);
  if (!info) return;
  const key = floatKey(info);
  setShared(FLOATS, { ...(shared(FLOATS) ?? {}), [key]: info });
  run("pane.close", { pane });
  openOverlay({
    kind: "window",
    key,
    keep: true,
    width: 560,
    height: 720,
    layout: {
      type: "column",
      children: [
        { type: "block", size: { px: 30 }, content: { mod: "float", props: { key } } },
        { type: "block", content: { mod: info.mod, props: { ...info.props, floating: true } } },
      ],
    },
  });
}

/** A floating mod back into its tab, right of the tab's first terminal (the tab gone: the tab in view). @param {string} key */
export function dockFloat(key) {
  /** @type {PaneMod} */
  const info = (shared(FLOATS) ?? {})[key];
  if (!info) return;
  const rest = { ...(shared(FLOATS) ?? {}) };
  delete rest[key];
  setShared(FLOATS, rest);
  const tab = spaces().some((s) => s.tabs.some((tb) => tb.id === info.tab)) ? info.tab : tabNow();
  const host = panes().find((p) => p.tab === tab && p.terminal) ?? panes().find((p) => p.tab === tab);
  if (host) splitMod(host, info.mod, info.props, { title: info.title });
}

/** Forgets a floating mod (its window closed). @param {string} key */
export function forgetFloat(key) {
  const rest = { ...(shared(FLOATS) ?? {}) };
  delete rest[key];
  setShared(FLOATS, rest);
}

// ---- Changes: one pane right of the tab's terminal (wt-review with props.pane), its git at the bottom of it.

export const WORK_VIEW = "panes.work"; // { [tab]: "changes" | "git" }: "git" asks the pane to open its History, once
/** What the tab's Changes pane shows. @param {string | null} [tab] @returns {"changes" | "git"} */
export const workView = (tab = tabNow()) => (shared(WORK_VIEW) ?? {})[tab] ?? "changes";
/** @param {string} tab @param {"changes" | "git"} view */
export function setWorkView(tab, view) {
  setShared(WORK_VIEW, { ...(shared(WORK_VIEW) ?? {}), [tab]: view });
}

/** The tab's Changes pane, or null. @param {string | null} [tab] @returns {PaneInfo | null} */
export function workPane(tab = tabNow()) {
  const mods = shared(PANE_MODS) ?? {};
  return panes().find((p) => p.tab === tab && p.mod === "wt-review" && mods[p.pane]?.props?.pane) ?? null;
}

/** Shows the tab's Changes pane (opens it right of its terminal). @param {"changes" | "git"} view @param {string | null} [tab] @returns {unknown} */
export function openWork(view, tab = tabNow()) {
  if (!tab) return;
  setWorkView(tab, view);
  const pane = workPane(tab);
  if (pane) return stacked(tab) ? showInStack(pane.pane) : run("pane.focus", { pane: pane.pane });
  if ((shared(PANE_ASKED) ?? []).some((a) => a.mod === "wt-review" && a.tab === tab && Date.now() - a.at < 3000)) return;
  const host = panes().find((p) => p.tab === tab && p.focused && p.terminal) ?? panes().find((p) => p.tab === tab && p.terminal);
  if (host) splitMod(host, "wt-review", { pane: { tab } }, { title: "Changes" });
}

/** The tab row's Changes: shown — close the pane; else open it. @param {"changes" | "git"} view @param {string | null} [tab] @returns {unknown} */
export function toggleWork(view, tab = tabNow()) {
  const pane = workPane(tab);
  if (pane) return run("pane.close", { pane: pane.pane });
  openWork(view, tab);
}
