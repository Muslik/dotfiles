// @ts-check
// Every key of shared state the own mods use: its name, its owner and what it holds (KEYS, checked against the code by
// tests/config/state-keys.test.js), and its type (SharedState). Mods import shared / setShared from here instead of
// "herdr": a listed key's value comes typed. Shared state is live, cross-mod UI state; preferences live in
// workbench.json (lib/config/workbench.js), tokens in Keychain (lib/config/secrets.js).
import { setShared as hostSetShared, shared as hostShared } from "herdr";

/** Owner and meaning of every key; "<name>.*" is a family keyed by a tab, space or folder after the dot. */
export const KEYS = {
  "workbench.config": "workbench: workbench.json as the mods read it (lib/config/workbench.js)",
  "workbench.usage": "workbench: the agents' plan limits for the usage bar",
  "kit.chosen": "lib/ui/menu.js: the time of the last menu choice, so every mod redraws",
  "agents.live": "lib/agents/agent-live.js: what each agent is doing (model, context, background work)",
  "agents.sort": "my-sheet-side: how the Agents list is sorted",
  "agents.segment": "agent-history: Sessions or Inbox in the Agents block",
  "repo-files.options": "repo-files: the Files view options (hidden files, …)",
  "bitbucket-pr.config": "old: the services' settings before workbench.json; read once by the move, then cleared",
  "agent-history.historyAt": "lib/sidebar/needs-you.js: where the History row is, for its popover",
  "inbox.items": "agent-history: Plannotator reviews and asks waiting for the person",
  "inbox.open": "agent-history: a review to open now",
  "inbox.drafts": "agent-history: notes being written, by review",
  "inbox.attachments": "agent-history: pictures attached, by review",
  "inbox.answers": "agent-history: answers to :::question blocks, by review",
  "inbox.edits": "agent-history: the person's edits of a document, by review",
  "inbox.panes": "lib/panels: the pane showing each review",
  "reader.modes": "agent-history: the reader's markup and input modes",
  "reader.ask": "agent-history: a note popup to open",
  "reader.cmd": "agent-history: a command for a review's reader (send, approve)",
  "reader.ai": "agent-history: Ask AI sessions, by review",
  "reader.thread": "agent-history: Ask AI threads, by note",
  "reader.side": "agent-history: the reader's side tab",
  "reader.view": "agent-history: the reader's width (wide, focus, edit)",
  "bitbucket-pr.ask": "bitbucket-pr: open the Task settings to ask for a token",
  "bitbucket-pr.token-version": "bitbucket-pr: bumped when a token changes, so copies read it again",
  "bitbucket-pr.open-settings": "bitbucket-pr: open the Task settings",
  "bitbucket-pr.view": "bitbucket-pr: the Task tab's checkout and PR lookup",
  "bitbucket-pr.board-state": "bitbucket-pr: the board's view and selected card",
  "bitbucket-pr.open-task": "bitbucket-pr: a task to show on the Task tab",
  "bitbucket-pr.loop": "bitbucket-pr: Loop threads of each task, with unread counts",
  "bitbucket-pr.loop-links": "bitbucket-pr: Loop threads linked to a task by hand",
  "bitbucket-pr.review-goto": "bitbucket-pr: a PR review to open",
  "bitbucket-pr.review-goto.*": "bitbucket-pr: a PR review to open, by tab",
  "bitbucket-pr.review-state.*": "bitbucket-pr: a PR review window's selection and filters, by tab",
  "bitbucket-pr.sp*": "bitbucket-pr: the PR summary of each space, for the tab row",
  "contexts.config": "contexts: the sidebar sections (Work, Personal, …)",
  "contexts.of": "contexts: the section of each space",
  "contexts.why": "contexts: why a space is in its section",
  "contexts.ask": "contexts: a change asked of the contexts mod",
  "contexts.create": "contexts: the section a new space goes to",
  "contexts.removing": "contexts: the space being removed",
  "contexts.folded": "contexts: folded sections",
  "worktrees.index": "worktrees: each repository's checkouts",
  "worktrees.folded": "worktrees: spaces whose worktree rows are hidden",
  "worktrees.homes": "worktrees: the checkout each tab works in",
  "worktrees.shown": "worktrees: the checkout each space shows",
  "worktrees.last": "worktrees: the tab used last in each checkout",
  "git-panel.split": "lib/git-ui: files and diff side by side",
  "git-panel.left": "lib/git-ui: the file list's width",
  "git-panel.rows": "lib/git-ui: the history's height",
  "git-panel.*:*": "lib/git-ui: a checkout's commit message and running job, by machine:folder",
  "panels.last": "lib/panels: the panel each tab showed last",
  "panels.focus": "lib/panels: a panel asking for the keyboard",
  "panels.wide": "lib/panels: the side panel is wide",
  "panels.git": "lib/panels: the checkout the Git view is about",
  "panels.room": "my-sheet-tabs: the tab row's width",
  "panels.aside": "lib/panels: global panels beside the sidebar",
  "panels.places": "panels: each space's repository and changed files",
  "panels.toAgent": "lib/panels: a review to hand to an agent",
  "panels.tabs": "lib/panels: the side panel and width of each tab",
  "panes.stack": "lib/panels: tabs shown one pane at a time",
  "panes.mods": "lib/panels: which mod and props each mod pane has",
  "panes.asked": "lib/panels: mod panes being opened",
  "panes.floats": "lib/panels: mod panes floating as windows",
  "panes.work": "lib/panels: the Changes pane of each tab",
  "ports.data": "ports: listening ports and their checkouts",
  "space.icons": "workbench: each space's mark",
  "space.colors": "Herdr's spaces mod and my-sheet-side: each space's color (a theme color's name)",
  "tabs.color": "ctx-menu: each tab's color",
  layout: "Herdr: the layout shown",
};

/** A family's pattern as a regular expression: "*" is any text, and a trailing "*" at least one character. @param {string} key */
const pattern = (key) =>
  new RegExp(
    `^${key
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*$/, "(.+)")
      .replace(/\*/g, "(.*)")}$`,
  );
const FAMILIES = Object.keys(KEYS)
  .filter((key) => key.includes("*"))
  .map(pattern);

/** @param {string} name @returns {boolean} whether `name` is a key of KEYS or of one of its families */
export const known = (name) => name in KEYS || FAMILIES.some((family) => family.test(name));

/**
 * @typedef {string} SpaceId
 * @typedef {string} TabId
 * @typedef {string} PaneId
 * @typedef {{ at: number }} Stamped a request: the time makes a repeat a new one
 * @typedef {{ id: string, kind: "review" | "blocked" | "done", terminal: string | null, space: SpaceId | null, tab: TabId | null,
 *   title: string, sub: string, tag: string | null, since: number | null, url?: string, mode?: string, pid?: number, port?: number,
 *   target?: string | null, project?: string | null, native?: boolean, worktree?: boolean }} InboxItem
 *   what waits: a review (its tag: plan | diff | md | html; native: Herdr reads it) or an agent blocked or done
 * @typedef {{ repo: boolean, n: number }} Place
 * @typedef {{ mod: string, props: any, tab: TabId, title?: string }} PaneMod a mod shown as a pane (or floating), with what it was opened with
 * @typedef {{ op: "move", space: SpaceId, context: string } | { op: "rename", context: string, label: string }
 *   | { op: "add", label: string } | { op: "delete", context: string } | { op: "shift", context: string, by: number }
 *   | { op: "move-tab", tab: TabId, space: SpaceId }} ContextsOp a change asked of the contexts mod
 * @typedef {{ key: string, pid: number, port: number, host: string, cmd: string }} Listener a listening socket as lsof shows it
 * @typedef {{ name: string, via: string | null }} Described what the process is: its name and the interpreter running it
 * @typedef {Listener & Described & { cwd: string | null, root: string | null }} Port a listening port with its process and checkout
 * @typedef {{ label: string, used: number, resets_at?: number | null }} UsageWindow one plan window, as usage.py reports it: used
 *   percent, reset time (epoch seconds)
 * @typedef {{ at?: number | null, windows: UsageWindow[] }} UsageReport an agent's plan limits, as usage.py reports them; at: when
 *   read (epoch seconds)
 * @typedef {{ bb: boolean, id?: number, tone?: import("../clients/bitbucket.js").PrTone | null, open?: number | null,
 *   drafts?: number, task: string | null }} SpacePr a space's PR for the tab row: bb, whether its checkout is on Bitbucket
 * @typedef {{ ref?: import("../clients/bitbucket.js").PrRef, meta?: import("../clients/bitbucket.js").ReviewMeta,
 *   path?: string | null, comment?: number | null, at: number }} ReviewGoto a thread for the PR review window to show
 */

/**
 * The keys, each with its writer and what it holds.
 * @typedef {{
 *   "workbench.config": import("./workbench.js").WorkbenchConfig,
 *   "workbench.usage": { usage: Record<string, UsageReport | null>, prefs: Record<string, boolean> },
 *   "kit.chosen": number,
 *   "agents.live": Record<string, { agent: string, session: string, model?: string, effort?: string, ctx?: number, tokens?: number, [more: string]: any }>,
 *   "agents.sort": string,
 *   "agents.segment": string,
 *   "repo-files.options": { hidden: boolean, changed: boolean, collapseAt: number },
 *   "bitbucket-pr.config": Partial<import("./workbench.js").Services>,
 *   "agent-history.historyAt": { x: number, y: number, width: number, height: number },
 *   "inbox.items": InboxItem[],
 *   "inbox.open": { id: string, at: number, click?: boolean },
 *   "inbox.drafts": Record<string, import("../clients/plannotator.js").Note[]>,
 *   "inbox.attachments": Record<string, import("../clients/plannotator.js").Attachment[]>,
 *   "inbox.answers": Record<string, Record<string, import("../clients/plannotator.js").Answer>>,
 *   "inbox.edits": Record<string, import("../clients/plannotator.js").Edit>,
 *   "inbox.panes": Record<string, PaneId>,
 *   "reader.modes": { input: string, mode: string },
 *   "reader.ask": { review: string, items: any[], mode: string, at?: { x: number, y: number }, when: number },
 *   "reader.cmd": { review: string, action: string, at: number },
 *   "reader.ai": Record<string, string>,
 *   "reader.thread": Record<string, import("../clients/plannotator.js").AiQuestion[]>,
 *   "reader.side": { review: string, tab: string, at: number },
 *   "reader.view": { wide: boolean, focus: boolean },
 *   "bitbucket-pr.ask": number,
 *   "bitbucket-pr.token-version": number,
 *   "bitbucket-pr.open-settings": number,
 *   "bitbucket-pr.view": { loading: boolean, result: import("../clients/bitbucket.js").PrResult | null, key?: string },
 *   "bitbucket-pr.board-state": { viewId?: string | null, selected: string | null, folded?: string[] },
 *   "bitbucket-pr.open-task": { key: string, pr?: number, at: number },
 *   "bitbucket-pr.loop": Record<string, { threads: import("../clients/loop-data.js").LoopThread[], unread: number, at: number }>,
 *   "bitbucket-pr.loop-links": Record<string, string[]>,
 *   "bitbucket-pr.review-goto": ReviewGoto,
 *   [space: `bitbucket-pr.sp${string}`]: SpacePr,
 *   [tab: `bitbucket-pr.review-state.${TabId}`]: { ref: import("../clients/bitbucket.js").PrRef, selected?: string, filter?: string, showResolved?: boolean, collapsed?: string[] },
 *   [tab: `bitbucket-pr.review-goto.${TabId}`]: ReviewGoto,
 *   "contexts.config": { order: string[], contexts: Record<string, { label: string, color?: string }>, fallback: string },
 *   "contexts.of": Record<SpaceId, string>,
 *   "contexts.why": Record<SpaceId, string>,
 *   "contexts.ask": ContextsOp & Stamped,
 *   "contexts.create": { context: string, at: number } | null,
 *   "contexts.removing": SpaceId | null,
 *   "contexts.folded": string[],
 *   "worktrees.index": Record<string, import("../worktrees/worktrees-git.js").Worktree[]>,
 *   "worktrees.folded": Record<SpaceId, boolean>,
 *   "worktrees.homes": Record<TabId, string>,
 *   "worktrees.shown": Record<SpaceId, string>,
 *   "worktrees.last": Record<string, TabId>,
 *   "git-panel.split": boolean,
 *   "git-panel.left": number,
 *   "git-panel.rows": number,
 *   [root: `git-panel.${string}:${string}`]: import("../git-ui/panel.js").SavedState,
 *   "panels.last": Record<TabId, string>,
 *   "panels.focus": { id: string, tab: TabId, at: number },
 *   "panels.wide": { px: number, back: number },
 *   "panels.git": { path: string, on: string | null, at: number },
 *   "panels.room": number,
 *   "panels.aside": { ids: string[], at: number },
 *   "panels.places": Record<SpaceId, Place>,
 *   "panels.toAgent": { from: PaneId, to: { space: SpaceId, tab: TabId, pane: PaneId } },
 *   "panels.tabs": Record<TabId, { id: string, px: number }>,
 *   "panes.stack": Record<TabId, boolean>,
 *   "panes.mods": Record<PaneId, PaneMod>,
 *   "panes.asked": { mod: string, props: any, tab: TabId, at: number, title?: string }[],
 *   "panes.floats": Record<string, PaneMod>,
 *   "panes.work": Record<TabId, "changes" | "git">,
 *   "ports.data": { ports: Port[], roots: Record<string, string | null> },
 *   "space.icons": Record<SpaceId, { icon?: string, emoji?: string, fg?: string, bg?: string }>,
 *   "space.colors": Record<SpaceId, string>,
 *   "tabs.color": Record<TabId, string>,
 *   "layout": string,
 * }} SharedState
 */

/**
 * The value of shared key `name`, typed when the key is listed in SharedState.
 * @template {string} K
 * @param {K} name
 * @returns {K extends keyof SharedState ? SharedState[K] | undefined : unknown}
 */
export const shared = (name) => /** @type {any} */ (hostShared(name));

/**
 * Sets shared key `name` (every mod redraws); null clears it.
 * @template {string} K
 * @param {K} name
 * @param {K extends keyof SharedState ? SharedState[K] | null : unknown} value
 */
export const setShared = (name, value) => hostSetShared(name, value);

/** Namespaces only the own mods write: a key there that KEYS doesn't know is a leftover. */
const OWN_NAMESPACES = [
  "workbench",
  "kit",
  "agent-history",
  "inbox",
  "reader",
  "bitbucket-pr",
  "contexts",
  "worktrees",
  "git-panel",
  "panels",
  "panes",
  "ports",
  "repo-files",
  "zz",
];
/** Families keyed by a tab: their entries go with the tab. */
const BY_TAB = ["bitbucket-pr.review-state.", "bitbucket-pr.review-goto."];

/**
 * The keys to clear: leftovers in the own namespaces (debug keys, renamed ones) and entries of tabs that are gone.
 * Keys of Herdr and its mods (layout, sidebar.*, agents.*, space.*) are never touched.
 * @param {string[]} names the keys now in shared state
 * @param {Set<string>} tabs the tabs that exist
 * @returns {string[]}
 */
export function staleKeys(names, tabs) {
  return names.filter((name) => {
    const tab = BY_TAB.find((prefix) => name.startsWith(prefix));
    if (tab) return !tabs.has(name.slice(tab.length));
    const space = name.split(/[.:]/)[0];
    return OWN_NAMESPACES.includes(space) && !known(name);
  });
}
