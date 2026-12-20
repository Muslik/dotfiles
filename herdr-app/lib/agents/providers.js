// @ts-check
import { exec, agents, panes } from "herdr";

// Everything this setup knows about each coding agent: how it names itself, how it starts with the person's
// model / effort / permissions, how a past session goes on (or forks), how it answers once read-only (the AI
// reviewer and Ask), and what its CLI does to archive or delete a session. Herdr's programs.json owns the
// command each one starts with (knownAgents().run); `run` here is only the fallback.

/** @typedef {"low" | "medium" | "high" | "xhigh" | "max"} Effort */
/** @typedef {"ask" | "edits" | "full"} Permission */
/** @typedef {{ model?: string | null, effort?: Effort | null, permission?: Permission | null }} Tune */
/** @typedef {{ enabled: boolean, models: string[], effort: Effort | null, permission: Permission | null }} Prefs */
/** @typedef {{ run?: string[], prompt?: string, cwd?: string | null }} StartOptions */
/** @typedef {{ run?: string[], prefs?: Tune, cwd?: string | null, prompt?: string }} SessionOptions */
/** @typedef {{ defaultAgent?: string | null, agents?: Record<string, Partial<Prefs>>, reviewer?: { agent?: string, model?: string | null, effort?: Effort | null },
 *   usage?: Record<string, boolean> }} Bench workbench.json's agents part; usage: false hides an agent from the usage bar */
/** @typedef {{ status: string, app: string | null }} AgentState */

/**
 * @typedef {object} Provider
 * @property {string} id the key in programs.json, workbench.json and the session readers
 * @property {string[]} apps what it reports as OSC 7501 `app`
 * @property {string} name
 * @property {string[]} run
 * @property {string[]} models offered when the person lists none
 * @property {boolean} tunable takes model, effort and permission flags
 * @property {boolean} queues takes a message typed while it works
 * @property {boolean} sealed keeps its messages in a format of its own: History shows only names, dates and Resume
 * @property {boolean} usage reports plan limits (workbench/usage.py)
 * @property {(prefs?: Tune, opts?: StartOptions) => string[]} start
 * @property {(id: string, opts?: SessionOptions) => string[]} resume
 * @property {((id: string, opts?: SessionOptions) => string[]) | null} fork
 * @property {((tune?: Tune, opts?: { run?: string[] }) => string[]) | null} ask headless and read-only; the prompt comes on stdin
 * @property {((id: string, on: boolean) => string[]) | null} archive its CLI's arguments; null: History keeps the mark itself
 * @property {"trash" | ((id: string) => string[]) | null} remove "trash": its files go to the Trash; else its CLI's arguments
 */

/** @type {Effort[]} */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** @type {[Permission, string][]} */
export const PERMISSIONS = [
  ["ask", "Ask"],
  ["edits", "Accept edits"],
  ["full", "Full access"],
];

// A run's own permission flags (and the value after those that take one), dropped when choosing others.
const LONE = ["--dangerously-skip-permissions", "--dangerously-bypass-approvals-and-sandbox", "--full-auto", "--yolo"];
const PAIRED = ["--permission-mode", "-s", "--sandbox", "-a", "--ask-for-approval"];

/** @param {string[]} list */
function strip(list) {
  /** @type {string[]} */
  const out = [];
  for (let i = 0; i < list.length; i++) {
    if (LONE.includes(list[i])) continue;
    if (PAIRED.includes(list[i])) {
      i++;
      continue;
    }
    if (/^--(permission-mode|sandbox|ask-for-approval)=/.test(list[i])) continue;
    out.push(list[i]);
  }
  return out;
}

/**
 * @typedef {object} Flags
 * @property {(m: string) => string[]} model
 * @property {(e: Effort) => string[]} effort
 * @property {(p: Permission) => string[]} permission
 */

/**
 * The run with the flags this CLI understands.
 * @param {string[]} run
 * @param {Flags | null} flags
 * @param {Tune} [tune]
 */
function tuned(run, flags, { model, effort, permission } = {}) {
  if (!flags) return [...run];
  const [program, ...rest] = run;
  return [
    program,
    ...(permission ? strip(rest) : rest),
    ...(model ? flags.model(model) : []),
    ...(effort ? flags.effort(effort) : []),
    ...(permission ? flags.permission(permission) : []),
  ];
}

/**
 * @param {Pick<Provider, "id" | "name"> & Partial<Provider> & {
 *   flags?: Flags | null,
 *   prompt?: (p: string) => string[],
 *   session: (argv: string[], id: string, fork: boolean, cwd: string | null) => string[],
 *   forks?: boolean,
 *   headless?: ((program: string, rest: string[], tune: string[]) => string[]) | null,
 * }} spec
 * @returns {Provider}
 */
function provider({ flags = null, prompt = (p) => [p], session, forks = true, headless = null, ...spec }) {
  const base = spec.run ?? [spec.id];
  /** @param {string} id @param {boolean} fork @param {SessionOptions} opts */
  const again = (id, fork, { run, prefs, cwd = null, prompt: text } = {}) => {
    const argv = session(tuned(run ?? base, flags, prefs), id, fork, cwd);
    return text ? [...argv, ...prompt(text)] : argv;
  };
  return {
    apps: [spec.id],
    run: base,
    models: [],
    tunable: Boolean(flags),
    queues: false,
    sealed: false,
    usage: false,
    archive: null,
    remove: null,
    ...spec,
    start: (prefs = {}, { run, prompt: text } = {}) => {
      const argv = tuned(run ?? base, flags, prefs);
      return text ? [...argv, ...prompt(text)] : argv;
    },
    resume: (id, opts) => again(id, false, opts),
    fork: forks ? (id, opts) => again(id, true, opts) : null,
    ask:
      headless && flags
        ? (tune = {}, { run } = {}) => {
            const [program, ...rest] = run ?? base;
            return headless(program, strip(rest), [...(tune.model ? flags.model(tune.model) : []), ...(tune.effort ? flags.effort(tune.effort) : [])]);
          }
        : null,
  };
}

/** @type {Provider[]} */
export const PROVIDERS = [
  provider({
    id: "claude",
    name: "Claude",
    apps: ["claude-code", "claude"],
    models: ["opus", "fable", "sonnet", "haiku"],
    queues: true,
    usage: true,
    remove: "trash",
    flags: {
      model: (m) => ["--model", m],
      effort: (e) => ["--effort", e],
      permission: (p) => ["--permission-mode", { ask: "default", edits: "acceptEdits", full: "bypassPermissions" }[p]],
    },
    session: (argv, id, fork) => [...argv, "--resume", id, ...(fork ? ["--fork-session"] : [])],
    headless: (program, rest, tune) => [program, ...rest, "-p", "--permission-mode", "plan", ...tune],
  }),
  provider({
    id: "codex",
    name: "Codex",
    queues: true,
    usage: true,
    flags: {
      model: (m) => ["-m", m],
      effort: (e) => ["-c", `model_reasoning_effort="${e === "max" ? "xhigh" : e}"`],
      permission: (p) =>
        p === "full"
          ? ["--dangerously-bypass-approvals-and-sandbox"]
          : p === "edits"
            ? ["-s", "workspace-write", "-a", "on-request"]
            : ["-s", "read-only", "-a", "on-request"],
    },
    session: ([program, ...rest], id, fork, cwd) => [program, fork ? "fork" : "resume", ...rest, ...(cwd ? ["-C", cwd] : []), id],
    headless: (program, rest, tune) => [program, "exec", ...rest, "-s", "read-only", ...tune, "-"],
    archive: (id, on) => [on ? "archive" : "unarchive", id],
    remove: (id) => ["delete", "--force", id],
  }),
  provider({
    id: "opencode",
    name: "OpenCode",
    prompt: (p) => ["--prompt", p], // a last argument is a folder to it
    session: (argv, id, fork) => [...argv, "--session", id, ...(fork ? ["--fork"] : [])],
    remove: (id) => ["session", "delete", id],
  }),
  provider({ id: "cursor", name: "Cursor", sealed: true, forks: false, session: (argv, id) => [...argv, "--resume", id] }),
  provider({ id: "gemini", name: "Gemini", remove: "trash", forks: false, session: (argv, id) => [...argv, "--resume", id] }),
  provider({ id: "pi", name: "Pi", remove: "trash", session: (argv, id, fork) => [...argv, fork ? "--fork" : "--session", id] }),
  provider({
    id: "antigravity",
    name: "Antigravity",
    sealed: true,
    forks: false,
    prompt: (p) => ["--prompt-interactive", p],
    session: (argv, id) => [...argv, "--conversation", id],
  }),
];

/** @param {string | null | undefined} id */
export const providerOf = (id) => PROVIDERS.find((p) => p.id === id) ?? null;

/** The provider an agent's reported app belongs to. @param {string | null | undefined} app */
export const appOf = (app) => (app ? (PROVIDERS.find((p) => p.apps.includes(app)) ?? null) : null);

/** The person's launch defaults for an agent (workbench.json agents.<id>). @param {Bench | null | undefined} bench @param {string | null} id @returns {Prefs} */
export function prefsOf(bench, id) {
  return { enabled: true, models: providerOf(id)?.models ?? [], effort: null, permission: null, ...(bench?.agents?.[id ?? ""] ?? {}) };
}

/** Typing now reaches the agent's prompt: a blocked one shows a dialog that typing could answer. @param {AgentState} agent */
export const takesMessages = (agent) => agent.status !== "blocked" && (agent.status !== "working" || Boolean(appOf(agent.app)?.queues));

/**
 * Types text into a terminal and presses Enter; clear empties its input line first (ctrl+u).
 * @param {string} address @param {string} text @param {{ clear?: boolean }} [options]
 */
export async function send(address, text, { clear = false } = {}) {
  /** @param {string[]} args */
  const hc = (args) => exec("hc", args, { timeout: 60000 }).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
  if (clear) await hc(["keys", address, "ctrl+u"]);
  const r = await hc(["send", address, text]);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "hc send failed").trim());
}

/** @param {string | null | undefined} path @param {string} root */
const inside = (path, root) => Boolean(path) && (path === root || path.startsWith(`${root}/`));

/**
 * Agents whose terminal works in a checkout on that machine (on: null here): the focused one first, then the one
 * in the git source pane (panels.js gitSource()), then in pane order.
 * @param {string | null | undefined} root
 * @param {{ on?: string | null, source?: string | null }} [options]
 */
export function agentsIn(root, { on = null, source = null } = {}) {
  if (!root) return [];
  const cwd = new Map(panes().map((p) => [p.pane, p.cwd]));
  /** @param {{ address: string }} a */
  const machine = (a) => (a.address.includes("/") ? a.address.split("/")[0] : null);
  /** @param {{ focused: boolean, pane: string }} a */
  const rank = (a) => (a.focused ? 0 : a.pane === source ? 1 : 2);
  return agents()
    .filter((a) => machine(a) === on && inside(cwd.get(a.pane), root))
    .sort((a, b) => rank(a) - rank(b));
}

/** @param {string | null | undefined} root @param {{ on?: string | null, source?: string | null }} [options] */
export const agentIn = (root, options) => agentsIn(root, options)[0] ?? null;
