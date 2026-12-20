// @ts-check
// Every key of shared state the own mods use: its name, what it holds and who writes it. Read and write through
// get() / put(): a name not listed here, or a value of the wrong shape, is a type error (npm run typecheck).
// shared state is for live, cross-mod UI state; preferences live in workbench.json (lib/config/workbench.js).
import { setShared, shared } from "herdr";

/**
 * @typedef {string} SpaceId
 * @typedef {string} TabId
 * @typedef {string} PaneId
 * @typedef {{ at: number }} Stamped a request: the time makes a repeat a new one
 * @typedef {{ id: string, kind: string, title?: string, agent?: string, space?: string, tab?: string, pane?: string, folder?: string, at?: number, [more: string]: any }} InboxItem
 * @typedef {{ repo: boolean, n: number }} Place
 */

/**
 * The keys, each with its writer and what it holds.
 * @typedef {{
 *   "workbench.config": import("./workbench.js").WorkbenchConfig,
 *   "workbench.usage": { usage: Record<string, any>, prefs: Record<string, any> },
 *   "kit.chosen": number,
 *   "agents.live": Record<string, { agent: string, session: string, model?: string, effort?: string, ctx?: number, tokens?: number, [more: string]: any }>,
 *   "agents.sort": string,
 *   "agent-history.historyAt": { x: number, y: number, width: number, height: number },
 *   "inbox.items": InboxItem[],
 *   "inbox.open": { id: string, at: number, click?: boolean },
 *   "inbox.drafts": Record<string, any>,
 *   "inbox.attachments": Record<string, any[]>,
 *   "inbox.answers": Record<string, any>,
 *   "inbox.edits": Record<string, any>,
 *   "inbox.panes": Record<string, PaneId>,
 *   "reader.modes": { input: string, mode: string },
 *   "reader.ask": { review: string, items: any[], mode: string, at?: { x: number, y: number }, when: number },
 *   "reader.cmd": { review: string, action: string, at: number },
 *   "reader.ai": Record<string, any>,
 *   "reader.thread": Record<string, any>,
 *   "reader.side": any,
 *   "reader.view": any,
 *   "bitbucket-pr.ask": number,
 *   "bitbucket-pr.token-version": number,
 *   "bitbucket-pr.open-settings": number,
 *   "bitbucket-pr.view": { loading: boolean, result: any },
 *   "bitbucket-pr.board-state": { viewId: string | null, selected: string | null },
 *   "bitbucket-pr.open-task": { key: string, pr?: number, at: number },
 *   "bitbucket-pr.loop": Record<string, { threads: any[], unread: number, at: number }>,
 *   "bitbucket-pr.loop-links": Record<string, string[]>,
 *   "bitbucket-pr.review-goto": any,
 *   [space: `bitbucket-pr.sp${string}`]: any,
 *   [tab: `bitbucket-pr.review-state.${TabId}`]: { ref: { project: string, repo: string, id: number }, selected?: string, filter?: string, showResolved?: boolean, collapsed?: string[] },
 *   [tab: `bitbucket-pr.review-goto.${TabId}`]: { ref: any, meta: any, path: string | null, comment: number | null, at: number },
 *   "contexts.config": { order: string[], contexts: Record<string, { label: string, color?: string }>, fallback: string },
 *   "contexts.of": Record<SpaceId, string>,
 *   "contexts.why": Record<SpaceId, string>,
 *   "contexts.ask": { op: string, at: number, [more: string]: any },
 *   "contexts.create": { context: string, at: number } | null,
 *   "contexts.removing": SpaceId | null,
 *   "contexts.folded": string[],
 *   "worktrees.index": Record<string, any[]>,
 *   "worktrees.folded": Record<SpaceId, boolean>,
 *   "worktrees.homes": Record<TabId, string>,
 *   "worktrees.shown": Record<SpaceId, string>,
 *   "worktrees.last": Record<string, TabId>,
 *   "git-panel.split": boolean,
 *   "git-panel.left": number,
 *   "git-panel.rows": number,
 *   [root: `git-panel.${string}:${string}`]: any,
 *   "panels.last": Record<TabId, string>,
 *   "panels.focus": { id: string, tab: TabId, at: number },
 *   "panels.wide": boolean,
 *   "panels.git": any,
 *   "panels.room": number,
 *   "panels.aside": { ids: string[], at: number },
 *   "panels.places": Record<SpaceId, Place>,
 *   "panels.toAgent": any,
 *   "panels.tabs": Record<TabId, { id: string, px: number }>,
 *   "panes.stack": Record<TabId, boolean>,
 *   "panes.mods": Record<PaneId, { mod: string, props: any }>,
 *   "panes.asked": { mod: string, props: any, tab: TabId, at: number }[],
 *   "panes.floats": Record<string, any>,
 *   "panes.work": Record<TabId, PaneId>,
 *   "ports.data": { ports: any[], roots: Record<string, string | null> },
 *   "space.icons": Record<SpaceId, { icon?: string, emoji?: string, fg?: string, bg?: string }>,
 *   "tabs.color": Record<TabId, string>,
 *   "layout": string,
 * }} SharedState
 */

/**
 * The value of shared key `name`, or undefined when it was never set.
 * @template {keyof SharedState} K
 * @param {K} name
 * @returns {SharedState[K] | undefined}
 */
export const get = (name) => /** @type {any} */ (shared(/** @type {string} */ (name)));

/**
 * Sets shared key `name` (every mod redraws). null clears it.
 * @template {keyof SharedState} K
 * @param {K} name
 * @param {SharedState[K] | null} value
 */
export const put = (name, value) => setShared(/** @type {string} */ (name), value);
