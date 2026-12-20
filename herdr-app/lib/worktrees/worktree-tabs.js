// @ts-check
import { spaces, run, nextCommand, window } from "herdr";
import { setShared, shared } from "../config/state.js";
import { tabFolder, tabPlaces } from "./worktrees-entry.js";

// The tab row as one worktree's tabs. Copied by workbench/sync.py into my-sheet-tabs, whose commands
// (my-sheet-tabs.next, .prev, .new, .tab-1 … .tab-9) keys.json and the prefix keys use.

const activeSpace = () => spaces().find((s) => s.active);

/**
 * The tabs of the worktree a space shows (all its tabs when it has no worktrees to tell apart).
 * @param {import("herdr").SpaceInfo | null | undefined} space
 * @returns {import("herdr").TabInfo[]}
 */
export function placeTabs(space) {
  const places = tabPlaces(space);
  return (space?.tabs ?? []).filter((tb) => !places || places.home.get(tb.id) === places.current);
}

/** Selects the next (`by` 1) or previous (-1) tab of the shown worktree, round. @param {number} by */
export function stepTab(by) {
  const tabs = placeTabs(activeSpace());
  if (tabs.length > 1) run("tab.select", { id: tabs[(tabs.findIndex((tb) => tb.active) + by + tabs.length) % tabs.length].id });
}

/** @param {string} name */
function command(name) {
  if (name === "next") stepTab(1);
  else if (name === "prev") stepTab(-1);
  else if (name === "new") run("tab.new", { folder: tabFolder(activeSpace()) });
  else if (/^tab-[1-9]$/.test(name)) {
    const tab = placeTabs(activeSpace())[Number(name.slice(4)) - 1];
    if (tab) run("tab.select", { id: tab.id });
  }
}

/** @param {unknown} a @param {unknown} b */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Remembers where each tab belongs and which one was last shown in each worktree; after a tab is closed, stays in its
// worktree while that one has tabs left (Herdr itself goes to the neighbour in the whole space).
/**
 * Starts the tab row's commands and the watch on each tab's checkout (shared worktrees.homes, .shown, .last).
 * @param {any} cx the tab row's
 */
export function watchTabs(cx) {
  cx.spawn(async () => {
    for (;;) command(await nextCommand());
  });
  /** @type {{ space: string, path: string, active: string, tabs: string[] } | null} */
  let before = null;
  cx.timer.every(200, () => {
    if (!window()) return;
    const all = spaces(),
      last = { ...(shared("worktrees.last") ?? {}) };
    /** @type {Record<string, string>} tab → its checkout */
    const homes = {};
    /** @type {Record<string, string>} space → the checkout it shows */
    const shown = {};
    for (const space of all) {
      const places = tabPlaces(space);
      if (!places) continue;
      for (const [id, path] of places.home) homes[id] = path;
      shown[space.id] = places.current;
    }
    const space = all.find((s) => s.active),
      active = space?.tabs.find((tb) => tb.active)?.id;
    if (before && before.space === space?.id && before.path !== homes[active] && !space.tabs.some((tb) => tb.id === before.active)) {
      const left = before.tabs.filter((id) => homes[id] === before.path),
        from = before.tabs.indexOf(before.active);
      const next = left.find((id) => before.tabs.indexOf(id) > from) ?? left.at(-1);
      if (next) {
        before = { ...before, active: next };
        run("tab.select", { id: next });
        return;
      }
    }
    if (homes[active]) last[homes[active]] = active;
    for (const [path, id] of Object.entries(last)) if (!(id in homes)) delete last[path];
    if (!same(shared("worktrees.homes"), homes)) setShared("worktrees.homes", homes);
    if (!same(shared("worktrees.shown"), shown)) setShared("worktrees.shown", shown);
    if (!same(shared("worktrees.last"), last)) setShared("worktrees.last", last);
    before =
      space && homes[active]
        ? { space: space.id, path: homes[active], active, tabs: space.tabs.filter((tb) => homes[tb.id] === homes[active]).map((tb) => tb.id) }
        : null;
  });
}
