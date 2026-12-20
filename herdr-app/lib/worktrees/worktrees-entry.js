// @ts-check
import { openOverlay, panes, spaces, run } from "herdr";
import { setShared, shared } from "../config/state.js";
import { openMenu } from "../ui/menu.js";
import { kitItems } from "./actions.js";
import { appOf } from "../agents/providers.js";

// Entry points to the worktrees mod for other mods (the + menu, the tab-row branch chip, the space
// menu). They read the index the sidebar tree publishes (shared "worktrees.index": main -> worktrees).
// sync.py copies this file next to them as worktrees-entry.js.

/**
 * @typedef {import("./worktrees-git.js").Worktree} Worktree
 * @typedef {{ main: string, repo: string, list: Worktree[], current: Worktree }} Located
 * @typedef {{ main: string, list: Worktree[], home: Map<string, string>, current: string }} TabPlaces
 * @typedef {{ x: number, y: number }} Point
 * @typedef {import("./actions.js").MenuData} MenuData
 */

/** @param {string | null | undefined} path @param {string} root */
const inside = (path, root) => Boolean(path) && (path === root || path.startsWith(`${root}/`));

/**
 * The repository a folder is in, its worktrees and the one the folder is in.
 * @param {string | null | undefined} cwd
 * @returns {Located | null}
 */
export function locate(cwd) {
  const index = shared("worktrees.index") ?? {};
  for (const [main, list] of Object.entries(index)) {
    const current = list.filter((w) => inside(cwd, w.path)).sort((a, b) => b.path.length - a.path.length)[0];
    if (current) return { main, repo: main.split("/").at(-1), list, current };
  }
  return null;
}

/** @param {string} cwd @param {Worktree[]} list */
const at = (cwd, list) => list.filter((w) => inside(cwd, w.path)).sort((a, b) => b.path.length - a.path.length)[0];

// A space's tabs by checkout: each worktree is a place of its own with its own tabs. A tab is where its first terminal
// is; outside the project's checkouts (a cd to /tmp, a tab still starting) it stays where it last was. Null when the
// space has no worktrees to tell apart. { main, list, home: tab id -> checkout path, current: the shown tab's path }.
/**
 * A space's tabs by checkout, or null when it has no worktrees to tell apart.
 * @param {import("herdr").SpaceInfo | null | undefined} space
 * @returns {TabPlaces | null}
 */
export function tabPlaces(space) {
  if (!space || space.machine) return null;
  const index = shared("worktrees.index") ?? {},
    was = shared("worktrees.homes") ?? {},
    seen = new Map(),
    votes = new Map();
  const all = panes();
  for (const tab of space.tabs) {
    const found = all
      .filter((p) => p.tab === tab.id && p.terminal && p.cwd)
      .map((p) => locate(p.cwd))
      .find(Boolean);
    if (!found) continue;
    seen.set(tab.id, found);
    votes.set(found.main, (votes.get(found.main) ?? 0) + 1);
  }
  /** @param {string} path */
  const known = (path) => Object.keys(index).find((m) => index[m].some((w) => w.path === path));
  const main = [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? known(was[space.tabs.find((tb) => was[tb.id])?.id]);
  const list = index[main];
  if (!list || list.length < 2) return null;
  const paths = new Set(list.map((w) => w.path)),
    kept = (/** @type {string} */ id) => (paths.has(was[id]) ? was[id] : null);
  const last = shared("worktrees.shown")?.[space.id],
    home = new Map();
  for (const tab of space.tabs) {
    const here = seen.get(tab.id);
    home.set(tab.id, here?.main === main ? here.current.path : (kept(tab.id) ?? (tab.active && paths.has(last) ? last : main)));
  }
  return { main, list, home, current: home.get(space.tabs.find((tb) => tb.active)?.id) ?? main };
}

/**
 * Where a new tab starts: in the worktree that is shown, also when the keyboard is in a panel without a folder of its own.
 * @param {import("herdr").SpaceInfo | null | undefined} space
 * @returns {string | undefined}
 */
export function tabFolder(space) {
  if (!space || space.machine) return undefined;
  const tab = space.tabs.find((tb) => tb.active)?.id,
    here = panes().filter((p) => p.tab === tab && p.terminal && p.cwd);
  return (here.find((p) => p.focused) ?? here[0])?.cwd ?? tabPlaces(space)?.current;
}

/**
 * Shows a worktree in its space: the tab last used there, or its first tab.
 * @param {string} spaceId
 * @param {{ path: string }} worktree
 */
export function goToWorktree(spaceId, { path }) {
  const space = spaces().find((s) => s.id === spaceId),
    places = tabPlaces(space);
  if (!space) return;
  const tabs = space.tabs.filter((tb) => places?.home.get(tb.id) === path),
    last = shared("worktrees.last")?.[path];
  if (!tabs.length) return run("tab.new", { space: space.id, folder: path, focus: true });
  run("space.select", { id: space.id });
  run("tab.select", { id: (tabs.find((tb) => tb.id === last) ?? tabs[0]).id });
}

// Menus of the calling mod (the kit opens them as its popups); items carry actions (lib/worktrees/actions.js).
/** @param {string} key @param {string} title @param {MenuData[]} items @param {Point} [at] */
function popup(key, title, items, at) {
  openMenu(key, kitItems(items), { title, width: 300, at });
}

/**
 * Opens the New worktree dialog for the repository `cwd` is in.
 * @param {string | null | undefined} spaceId
 * @param {string | null | undefined} cwd
 * @returns {boolean} false outside a known repository
 */
export function addWorktree(spaceId, cwd) {
  const here = locate(cwd);
  if (!here) return false;
  openOverlay({
    mod: "worktrees",
    kind: "dialog",
    width: 560,
    height: 760,
    props: { view: "add", space: spaceId, main: here.main, repo: here.repo, taken: here.list.map((w) => w.branch) },
  });
  return true;
}

// A list with a filter, for what can be long; `footer` stays whatever the filter.
/** @param {string} key @param {string} title @param {MenuData[]} items @param {MenuData | null} footer @param {Point} [at] */
function pick(key, title, items, footer, at) {
  openMenu(key, kitItems([...items, ...(footer ? [{ ...footer, separated: true, pinned: true }] : [])]), { title, width: 420, at, filter: "Filter…" });
}

// The main checkout, then the ones used last.
/** @param {Worktree[]} list */
const ordered = (list) => [...list].sort((a, b) => Number(b.main) - Number(a.main) || (b.at ?? 0) - (a.at ?? 0));

/**
 * Opens a menu of every checkout of the folder's repository, to go to (goToWorktree).
 * @param {string | null | undefined} spaceId
 * @param {string | null | undefined} cwd
 * @param {Point} [where]
 * @returns {boolean} false outside a known repository
 */
export function openWorktreeMenu(spaceId, cwd, where) {
  const here = locate(cwd);
  if (!here) return false;
  const space = spaces().find((s) => s.id === spaceId),
    places = tabPlaces(space),
    homes = [...(places?.home.values() ?? [])];
  /** @type {MenuData[]} */
  const items = ordered(here.list).map((w) => {
    const n = homes.filter((path) => path === w.path).length;
    return {
      label: w.branch,
      action: { type: "go", space: spaceId, path: w.path, branch: w.branch },
      hint: [w.main && "primary", (places?.current ?? here.current.path) === w.path && space?.active ? "here" : n && `${n} tab${n > 1 ? "s" : ""}`]
        .filter(Boolean)
        .join(" · "),
    };
  });
  pick(
    `worktrees-${spaceId}`,
    `${here.repo} worktrees`,
    items,
    { label: "Add worktree…", icon: "plus", action: { type: "add", space: spaceId, main: here.main, repo: here.repo, taken: here.list.map((w) => w.branch) } },
    where,
  );
  return true;
}

/**
 * The space menu's worktree items (they replace Herdr's, which make a space per worktree).
 * @param {string} spaceId
 * @param {() => void} close closes the menu
 * @returns {{ label: string, icon: string, action: () => void }[]}
 */
export function spaceMenuItems(spaceId, close) {
  const space = spaces().find((s) => s.id === spaceId);
  const cwd = panes().find((p) => p.cwd && space?.tabs.some((tb) => tb.id === p.tab))?.cwd;
  if (!cwd || !locate(cwd))
    return [
      {
        label: "Icon & colors…",
        icon: "settings",
        action: () => {
          close();
          // eslint-disable-next-line no-restricted-syntax -- the space icon editor is still drawn by workbench (moves to the kit in 3d)
          openOverlay({ mod: "workbench", kind: "popup", width: 380, height: 420, props: { view: "space-icon", space: spaceId } });
        },
      },
    ];
  const folded = Boolean(shared("worktrees.folded")?.[spaceId]);
  return [
    {
      label: "Add worktree…",
      icon: "plus",
      action: () => {
        close();
        addWorktree(spaceId, cwd);
      },
    },
    {
      label: "Open worktree…",
      icon: "git-branch",
      action: () => {
        close();
        openWorktreeMenu(spaceId, cwd);
      },
    },
    {
      label: "Icon & colors…",
      icon: "settings",
      action: () => {
        close();
        // eslint-disable-next-line no-restricted-syntax -- the space icon editor is still drawn by workbench (moves to the kit in 3d)
        openOverlay({ mod: "workbench", kind: "popup", width: 380, height: 420, props: { view: "space-icon", space: spaceId } });
      },
    },
    {
      label: folded ? "Show worktrees" : "Hide worktrees",
      icon: "layers",
      action: () => {
        close();
        const next = { ...(shared("worktrees.folded") ?? {}) };
        if (folded) delete next[spaceId];
        else next[spaceId] = true;
        setShared("worktrees.folded", next);
      },
    },
  ];
}

/**
 * Opens a menu to move a tab (all its terminals, agents keep running) to another space. The contexts mod does it.
 * @param {string} tabId
 * @param {Point} [at]
 */
export function moveTabMenu(tabId, at) {
  const from = spaces().find((s) => s.tabs.some((tb) => tb.id === tabId));
  const others = spaces().filter((s) => s.id !== from?.id);
  /** @type {MenuData[]} */
  const items = others.length
    ? others.map((s) => ({ label: s.name, icon: "layers", action: { type: "ask", key: "contexts.ask", value: { op: "move-tab", tab: tabId, space: s.id } } }))
    : [{ label: "No other space", disabled: true }];
  popup(`move-tab-${tabId}`, "Move tab to", items, at);
}

/**
 * The branch chip's menu: move what runs in the pane to another checkout of its repository.
 * @param {string} pane
 * @param {Point} [at]
 * @returns {boolean} false outside a known repository
 */
export function moveMenu(pane, at) {
  const p = panes().find((x) => x.pane === pane);
  const here = p && locate(p.cwd);
  if (!here) return false;
  const who = appOf(p.app)?.id ?? p.app ?? "shell";
  const hint = who === "claude" ? "same session" : p.app ? "new session" : "cd";
  /** @type {MenuData[]} */
  const items = ordered(here.list)
    .filter((w) => w.path !== here.current.path)
    .map((w) => ({
      label: w.branch,
      hint: w.main ? "primary" : "",
      action: { type: "move", pane, target: { path: w.path, branch: w.branch, ...(w.main ? { main: true } : {}) } },
    }));
  pick(
    `move-pane-${pane}`,
    `Move ${who} to · ${hint}`,
    items,
    {
      label: "New worktree…",
      icon: "plus",
      action: { type: "add", space: null, main: here.main, repo: here.repo, taken: here.list.map((w) => w.branch), movePane: pane },
    },
    at,
  );
  return true;
}
