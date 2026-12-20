import { exec, appHome, knownAgents, spaces, panes, run, notify } from "herdr";
import { shellLine } from "./lib/config/workbench-config.js";
import { readJson, updateJson } from "./lib/config/store.js";
import { PROVIDERS, prefsOf, providerOf, send } from "./lib/agents/providers.js";
import { locate, tabPlaces } from "./lib/worktrees/worktrees-entry.js";
import { activeSpace } from "./lib/panels/panels.js";

// The sessions as index.py finds them, with what is kept here: names given and what was archived of agents that have no
// archive of their own (data/sessions.json { archived: { <agent>:<id>: true }, titles: { … } }).

/**
 * A session as index.py lists it, with the name given here and the archive mark kept here.
 * @typedef {{ status: string | null, terminal: string | null }} Live a program has it open: its status, its terminal when in this Herdr
 * @typedef {{ agent: string, id: string, at: number, log: string | null, live: Live | null, archived: boolean, title: string,
 *   who: string, text: string, msgs: number | null, subagents: number, model: string | null, branch: string | null, cwd: string,
 *   start?: string, project: string, projectName: string }} Session
 *   who, text: the last message ("you" | "agent" | "") · start: where Claude's session began · project: what it is grouped under
 * @typedef {{ title: string, kind: string, done: boolean, msgs: number | null, log: string | null }} Subagent
 * @typedef {{ first: string, turns: [string, string][], subagents: Subagent[], log: string | null, msgs?: number }} Detail
 *   the log as it is now: the first prompt, the latest turns as [who ("you" | "agent"), text]
 * @typedef {{ archived?: Record<string, boolean>, titles?: Record<string, string> }} Notes data/sessions.json, by keyOf()
 */

const NOTES = "data/sessions.json";
/** @param {{ agent: string, id: string }} s @returns {string} */
export const keyOf = (s) => `${s.agent}:${s.id}`;
/** @type {Record<string, string>} */
export const NAMES = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.name]));
/** History can read its messages. @param {Session} s */
export const readable = (s) => !providerOf(s.agent)?.sealed;
/** Deleting it moves its files to the Trash. @param {Session} s */
export const toTrash = (s) => providerOf(s.agent)?.remove === "trash";

/** What index.py printed. @param {...string} args @returns {Promise<unknown>} */
async function index(...args) {
  const r = await exec("python3", [`${appHome()}/mods/agent-history/index.py`, ...args], { timeout: 120000 });
  if (r.code !== 0) throw new Error((r.stderr || "The session index failed").trim().split("\n").at(-1));
  return JSON.parse(r.stdout || "null");
}

/**
 * Every agent's sessions, newest first. before: the list so far; an agent that can't be read now keeps what it had there.
 * @param {Session[]} [before]
 * @returns {Promise<{ list: Session[], error: string | null }>}
 */
export async function loadSessions(before = []) {
  const [listed, notes] = await Promise.all([index("list"), readJson(NOTES)]);
  const { sessions, failed } = /** @type {{ sessions: Session[], failed: Record<string, string> }} */ (listed),
    /** @type {Notes} */ data = notes.data;
  const list = sessions.map((s) => ({
    ...s,
    title: data.titles?.[keyOf(s)] ?? (s.title || "Untitled"),
    archived: s.archived || Boolean(data.archived?.[keyOf(s)]),
  }));
  return {
    list: [...list, ...before.filter((s) => failed[s.agent])].sort((a, b) => b.at - a.at),
    error:
      Object.entries(failed)
        .map(([agent, why]) => `${NAMES[agent]}: ${why}`)
        .join("\n") || null,
  };
}

/** @param {Session} s */
export const loadDetail = (s) => /** @type {Promise<Detail>} */ (index("detail", s.agent, s.id));
/** The sessions that say `text` somewhere, by keyOf(). @param {string} text */
export const searchAll = (text) => /** @type {Promise<string[]>} */ (index("search", text));
/**
 * The first prompt of a session that goes on from this one.
 * @param {Session} s @param {string} how "summary" | "full"
 * @returns {Promise<string>}
 */
export const handoffPrompt = async (s, how) => /** @type {{ prompt: string }} */ (await index("handoff", s.agent, s.id, how)).prompt;

/** @param {keyof Notes} field @param {Session} s @param {string | boolean} value */
const note = (field, s, value) =>
  updateJson(NOTES, (/** @type {Notes} */ d) => {
    const m = { ...(d[field] ?? {}) };
    if (value) m[keyOf(s)] = value;
    else delete m[keyOf(s)];
    return { ...d, [field]: m };
  });
/** Names it here; "" gives it its own name back. @param {Session} s @param {string} title */
export const rename = (s, title) => note("titles", s, title);

/** @typedef {Awaited<ReturnType<typeof knownAgents>>[number]} KnownAgent */
/** @type {Promise<KnownAgent[]> | null} */
let agentsKnown = null;
/** The agent as Herdr knows it, or null when it isn't set up. @param {string} key @returns {Promise<KnownAgent | null>} */
export async function agentFor(key) {
  agentsKnown ??= knownAgents({}).catch((/** @type {unknown} */ e) => {
    agentsKnown = null;
    throw e;
  });
  return (await agentsKnown).find((a) => a.key === key) ?? null;
}

/** Runs the agent's own CLI on the session. @param {Session} s @param {...string} args */
async function cli(s, ...args) {
  const agent = await agentFor(s.agent),
    program = agent?.run[0] ?? s.agent;
  // Through the login shell: these are often installed under a Node version manager.
  const r = await exec("sh", ["-c", 'exec "${SHELL:-sh}" -lic \'"$@"\' sh "$@"', "sh", program, ...args], { timeout: 60000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `${program} failed`).trim().split("\n").at(-1));
}

// Asked again right before something is changed: the list is some seconds old.
/** Throws when a program has the session open. @param {Session} s */
async function closed(s) {
  const why = /** @type {string | null} */ (await index("running", s.agent, s.id));
  if (why) throw new Error(why);
}

/** Into the archive (on) or out of it. @param {Session} s @param {boolean} on */
export async function archive(s, on) {
  await closed(s);
  const own = providerOf(s.agent)?.archive;
  if (own) return cli(s, ...own(s.id, on));
  return note("archived", s, on);
}

/** Deletes it: to the Trash, or through the agent's CLI. @param {Session} s */
export async function remove(s) {
  await closed(s);
  const how = providerOf(s.agent)?.remove;
  if (how === "trash") await index("trash", s.agent, s.id);
  else if (how) await cli(s, ...how(s.id));
  else throw new Error(`${NAMES[s.agent]} has no way to delete a chat from outside`);
  await updateJson(NOTES, (/** @type {Notes} */ d) => {
    for (const f of /** @type {(keyof Notes)[]} */ (["titles", "archived"])) delete d[f]?.[keyOf(s)];
    return d;
  });
}

// ---- starting one again

/** @param {Session} s */
export const canFork = (s) => Boolean(providerOf(s.agent)?.fork);

/**
 * The command that continues the session (or a fork of it), with the person's effort and permissions.
 * @param {Session} s @param {boolean} [fork]
 * @returns {Promise<string[]>}
 */
export async function resumeArgv(s, fork = false) {
  const agent = await agentFor(s.agent),
    p = providerOf(s.agent);
  if (!agent || !p) throw new Error(`${NAMES[s.agent] ?? s.agent} isn't set up here`);
  const { data } = await readJson("workbench.json"),
    { effort, permission } = prefsOf(data, s.agent);
  const opts = { run: agent.run, prefs: { effort, permission } };
  return fork && p.fork ? p.fork(s.id, opts) : p.resume(s.id, opts);
}

// Claude's own session goes on from the folder it was started in, and returns to its worktree by itself; a copy or
// another agent stays where it is started, so that is where the session worked last.
/**
 * Where it goes on: its folder while it exists, else `fallback`.
 * @param {Session} s @param {string | null} fallback @param {boolean} [copy] a fork or a hand-off
 * @returns {Promise<string | null>}
 */
export async function folderOf(s, fallback, copy = true) {
  for (const path of [s.agent === "claude" && !copy ? s.start : null, s.cwd]) {
    if (path && (await exec("test", ["-d", path])).code === 0) return path;
  }
  if (s.cwd) notify({ title: "Its folder is gone", body: `${s.cwd}\nIt continues in the current one.`, level: "warning", timeout: 4000 });
  return fallback;
}

// The space a folder belongs to: the project's, else the one shown.
/** @param {string | null} folder */
export function spaceFor(folder) {
  const main = locate(folder)?.main;
  return (main && spaces().find((s) => tabPlaces(s)?.main === main)) || activeSpace();
}

/** @param {string | null} folder @param {string[]} argv */
const inTab = (folder, argv) => run("tab.new", { space: spaceFor(folder)?.id, folder, argv, focus: true });

// Where it was: typed into this tab's waiting shell when that is the same checkout, else as a new tab there.
/**
 * @param {Session} s
 * @param {{ fork?: boolean, newTab?: boolean, fallback?: string | null }} [options] fallback: the folder when its own is gone
 */
export async function resume(s, { fork = false, newTab = false, fallback = null } = {}) {
  if (!fork) await closed(s); // two programs would write one log
  const argv = await resumeArgv(s, fork),
    folder = await folderOf(s, fallback, fork);
  const tab = activeSpace()?.tabs.find((tb) => tb.active)?.id,
    shell = newTab ? null : panes().find((p) => p.tab === tab && p.terminal && p.program?.shell && !p.app && p.cwd === folder);
  if (!shell) return inTab(folder, argv);
  run("pane.focus", { pane: shell.pane });
  await send(shell.terminal, shellLine(argv), { clear: true });
}

/** A new tab running argv, in the space of the folder. */
export const start = inTab;

// The terminal a running session is in, when it is one of this Herdr's.
/** @param {Session} s */
export const paneOf = (s) => (s.live?.terminal ? panes().find((p) => p.terminal === s.live.terminal) : null);

/** Shows the tab of the running session. @param {Session} s */
export function goTo(s) {
  const p = paneOf(s),
    space = p && spaces().find((x) => x.tabs.some((tb) => tb.id === p.tab));
  if (!space) return;
  run("space.select", { id: space.id });
  run("tab.select", { id: p.tab });
  run("pane.focus", { pane: p.pane });
}

/** The log in a new tab, through less. @param {string} path */
export function openLog(path) {
  const show = path.endsWith(".zst") ? 'zstd -dc -- "$1"' : 'cat -- "$1"';
  run("tab.new", {
    name: "log",
    argv: ["sh", "-c", `${show} | { command -v jq >/dev/null && jq -C . 2>/dev/null || cat; } | less -R`, "sh", path],
    focus: true,
  });
}
