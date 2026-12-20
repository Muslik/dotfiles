import { exec, appHome, knownAgents, spaces, panes, run, notify } from "herdr";
import { readJson, updateJson, agentArgv, agentPrefs, shellLine } from "./lib/config/workbench-config.js";
import { locate, tabPlaces } from "./lib/worktrees/worktrees-entry.js";
import { activeSpace } from "./lib/panels/panels.js";

// The sessions as index.py finds them, with what is kept here: names given and what was archived of agents that have no
// archive of their own (data/sessions.json { archived: { <agent>:<id>: true }, titles: { … } }).

const NOTES = "data/sessions.json";
export const keyOf = (s) => `${s.agent}:${s.id}`;
export const NAMES = { claude: "Claude", codex: "Codex", opencode: "OpenCode", cursor: "Cursor", pi: "Pi", gemini: "Gemini", antigravity: "Antigravity" };
const SEALED = new Set(["cursor", "antigravity"]); // messages in a format of their own: only names, dates and Resume
export const readable = (s) => !SEALED.has(s.agent);
export const toTrash = (s) => ["claude", "pi", "gemini"].includes(s.agent);

async function index(...args) {
  const r = await exec("python3", [`${appHome()}/mods/agent-history/index.py`, ...args], { timeout: 120000 });
  if (r.code !== 0) throw new Error((r.stderr || "The session index failed").trim().split("\n").at(-1));
  return JSON.parse(r.stdout || "null");
}

// before: the list so far; an agent that can't be read now keeps what it had there.
export async function loadSessions(before = []) {
  const [{ sessions, failed }, { data }] = await Promise.all([index("list"), readJson(NOTES)]);
  const list = sessions.map((s) => ({ ...s, title: data.titles?.[keyOf(s)] ?? (s.title || "Untitled"), archived: s.archived || Boolean(data.archived?.[keyOf(s)]) }));
  return { list: [...list, ...before.filter((s) => failed[s.agent])].sort((a, b) => b.at - a.at), error: Object.entries(failed).map(([agent, why]) => `${NAMES[agent]}: ${why}`).join("\n") || null };
}

export const loadDetail = (s) => index("detail", s.agent, s.id);
export const searchAll = (text) => index("search", text);
export const handoffPrompt = async (s, how) => (await index("handoff", s.agent, s.id, how)).prompt;

const note = (field, s, value) => updateJson(NOTES, (d) => {
  const m = { ...(d[field] ?? {}) };
  if (value) m[keyOf(s)] = value; else delete m[keyOf(s)];
  return { ...d, [field]: m };
});
export const rename = (s, title) => note("titles", s, title);

let agentsKnown = null;
export async function agentFor(key) {
  agentsKnown ??= knownAgents({}).catch((e) => { agentsKnown = null; throw e; });
  return (await agentsKnown).find((a) => a.key === key) ?? null;
}

async function cli(s, ...args) {
  const agent = await agentFor(s.agent), program = agent?.run[0] ?? s.agent;
  // Through the login shell: these are often installed under a Node version manager.
  const r = await exec("sh", ["-c", 'exec "${SHELL:-sh}" -lic \'"$@"\' sh "$@"', "sh", program, ...args], { timeout: 60000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `${program} failed`).trim().split("\n").at(-1));
}

// Asked again right before something is changed: the list is some seconds old.
async function closed(s) {
  const why = await index("running", s.agent, s.id);
  if (why) throw new Error(why);
}

export async function archive(s, on) {
  await closed(s);
  if (s.agent === "codex") return cli(s, on ? "archive" : "unarchive", s.id);
  return note("archived", s, on);
}

export async function remove(s) {
  await closed(s);
  if (toTrash(s)) await index("trash", s.agent, s.id);
  else if (s.agent === "codex") await cli(s, "delete", "--force", s.id);
  else if (s.agent === "opencode") await cli(s, "session", "delete", s.id);
  else throw new Error(`${NAMES[s.agent]} has no way to delete a chat from outside`);
  await updateJson(NOTES, (d) => { for (const f of ["titles", "archived"]) delete d[f]?.[keyOf(s)]; return d; });
}

// ---- starting one again

// What each agent takes to continue a session, or a copy of it.
const CONTINUE = {
  claude: ([p, ...rest], id, fork) => [p, ...rest, "--resume", id, ...(fork ? ["--fork-session"] : [])],
  codex: ([p, ...rest], id, fork) => [p, fork ? "fork" : "resume", ...rest, id],
  opencode: ([p, ...rest], id, fork) => [p, ...rest, "--session", id, ...(fork ? ["--fork"] : [])],
  cursor: ([p, ...rest], id) => [p, ...rest, "--resume", id],
  pi: ([p, ...rest], id, fork) => [p, ...rest, fork ? "--fork" : "--session", id],
  gemini: ([p, ...rest], id) => [p, ...rest, "--resume", id],
  antigravity: ([p, ...rest], id) => [p, ...rest, "--conversation", id],
};
export const canFork = (s) => !["cursor", "gemini", "antigravity"].includes(s.agent);

export async function resumeArgv(s, fork = false) {
  const agent = await agentFor(s.agent);
  if (!agent) throw new Error(`${NAMES[s.agent]} isn't set up here`);
  const { data } = await readJson("workbench.json"), prefs = agentPrefs(data, s.agent);
  return CONTINUE[s.agent](agentArgv(agent, { effort: prefs.effort, permission: prefs.permission }), s.id, fork);
}

// Claude's own session goes on from the folder it was started in, and returns to its worktree by itself; a copy or
// another agent stays where it is started, so that is where the session worked last.
export async function folderOf(s, fallback, copy = true) {
  for (const path of [s.agent === "claude" && !copy ? s.start : null, s.cwd]) {
    if (path && (await exec("test", ["-d", path])).code === 0) return path;
  }
  if (s.cwd) notify({ title: "Its folder is gone", body: `${s.cwd}\nIt continues in the current one.`, level: "warning", timeout: 4000 });
  return fallback;
}

// The space a folder belongs to: the project's, else the one shown.
export function spaceFor(folder) {
  const main = locate(folder)?.main;
  return (main && spaces().find((s) => tabPlaces(s)?.main === main)) || activeSpace();
}

const inTab = (folder, argv) => run("tab.new", { space: spaceFor(folder)?.id, folder, argv, focus: true });

// Where it was: typed into this tab's waiting shell when that is the same checkout, else as a new tab there.
export async function resume(s, { fork = false, newTab = false, fallback = null } = {}) {
  if (!fork) await closed(s); // two programs would write one log
  const argv = await resumeArgv(s, fork), folder = await folderOf(s, fallback, fork);
  const tab = activeSpace()?.tabs.find((tb) => tb.active)?.id, shell = newTab ? null : panes().find((p) => p.tab === tab && p.terminal && p.program?.shell && !p.app && p.cwd === folder);
  if (!shell) return inTab(folder, argv);
  run("pane.focus", { pane: shell.pane });
  await exec("hc", ["keys", shell.terminal, "ctrl+u"]);
  const r = await exec("hc", ["send", shell.terminal, shellLine(argv)]);
  if (r.code !== 0) throw new Error(r.stderr.trim());
}

export const start = inTab;

// The terminal a running session is in, when it is one of this Herdr's.
export const paneOf = (s) => (s.live?.terminal ? panes().find((p) => p.terminal === s.live.terminal) : null);

export function goTo(s) {
  const p = paneOf(s), space = p && spaces().find((x) => x.tabs.some((tb) => tb.id === p.tab));
  if (!space) return;
  run("space.select", { id: space.id });
  run("tab.select", { id: p.tab });
  run("pane.focus", { pane: p.pane });
}

export function openLog(path) {
  const show = path.endsWith(".zst") ? 'zstd -dc -- "$1"' : 'cat -- "$1"';
  run("tab.new", { name: "log", argv: ["sh", "-c", `${show} | { command -v jq >/dev/null && jq -C . 2>/dev/null || cat; } | less -R`, "sh", path], focus: true });
}
