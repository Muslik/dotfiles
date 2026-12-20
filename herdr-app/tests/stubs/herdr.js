// Stand-in for Herdr's `herdr` module in tests. Tests arrange and inspect `world`:
// panes, agents and shared state the mod reads; notes, overlays and `hc run` calls it made.
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const world = {
  panes: [],
  agents: [],
  shared: {},
  /** notify() calls */
  notes: [],
  /** openOverlay() calls */
  overlays: [],
  /** awaited before every git command that names --git-dir, to hold git while a test acts */
  execDelay: null,
  /** background terminals started with `hc run`, by address */
  terms: new Map(),
  /** [cwd, git args] of every `hc run` */
  ran: [],
  /** layout() answer; undefined means a sidebar whose panel shows git */
  layout: undefined,
  /** keys() answer; written keys.json updates it */
  keys: undefined,
  /** appHome() */
  home: undefined,
  /** knownAgents() answer */
  known: undefined,
  /** theme() answer */
  theme: {},
  /** settings() answer */
  settings: {},
  /** props() answer */
  props: {},
  /** closeOverlay() calls */
  closed: [],
  /** terminals() answer */
  terminals: [],
  /** args of every `hc` call */
  hc: [],
};

const PANEL_TREE = { id: "root", children: [{ id: "panel", children: [{ id: "panel-body", active: "side-git" }] }] };

const result = (stdout, code = 0) => ({ code, stdout, stderr: "" });
const json = (value) => result(JSON.stringify(value));

/** Runs a real process; with `term`, its output also goes to that fake terminal. */
function runProcess(command, args, { cwd, term } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (data) => (stdout += data));
    child.stderr.on("data", (data) => (stderr += data));
    if (term) {
      term.process = child;
      child.stdout.on("data", (data) => (term.out += data));
      child.stderr.on("data", (data) => (term.out += data));
    }
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

/** `hc run ... -- env ... git ...` starts the git command as a background terminal. */
function hcRun(args) {
  const argv = args.slice(args.indexOf("--") + 1);
  const cwd = args[args.indexOf("--cwd") + 1];
  const envAt = argv.indexOf("env");
  const address = `t${world.terms.size + 1}`;
  const term = { out: "" };
  world.terms.set(address, term);
  world.ran.push([cwd, argv.slice(argv.indexOf("git", envAt) + 1)]);
  term.done = runProcess(argv[envAt], argv.slice(envAt + 1), { cwd, term }).then((r) => (term.code = r.code));
  return json({ address });
}

/** Real programs run for real (git in temp repos); `hc` is played by background processes; `bat` is missing. */
export async function exec(command, args = [], options = {}) {
  if (command === "bat") return { code: 1, stdout: "", stderr: "" };
  if (command !== "hc") {
    if (world.execDelay && args.includes("--git-dir")) await world.execDelay();
    return runProcess(command, args, options);
  }

  world.hc.push(args);
  const [subcommand, address] = args;
  if (subcommand === "run") return hcRun(args);

  const term = world.terms.get(address);
  if (!term) return { code: 1, stdout: "", stderr: "not_found" };
  switch (subcommand) {
    case "wait": {
      await Promise.race([term.done, new Promise((resolve) => setTimeout(resolve, 100))]);
      return json(term.code === undefined ? { ended: false, reason: "timeout" } : { ended: true, reason: "exit", exit_code: term.code });
    }
    case "read":
      return result(term.out);
    case "rm":
      world.terms.set(address, null);
      return json({});
    default:
      return json({});
  }
}

export const props = () => world.props;
export const theme = () => world.theme;
export const settings = () => world.settings;
export const checking = () => false;
export const home = () => "/home/nobody";
export const appHome = () => world.home;
export const window = () => ({ visible: true });

export const shared = (key) => world.shared[key];
export const setShared = (key, value) => {
  world.shared[key] = value;
};
export const panes = () => world.panes;
export const agents = () => world.agents;
export const terminals = () => world.terminals;
export const spaces = () => [{ id: "s", active: true, machine: null, tabs: [{ id: "tab", active: true }] }];
export const layout = () => (world.layout === undefined ? PANEL_TREE : world.layout);
export const keys = () => world.keys ?? [];
export const knownAgents = async () => world.known ?? [];

export const run = () => {};
export const notify = (note) => world.notes.push(note);
/** Returns the overlay's id, as Herdr does: `o<n>`. */
export const openOverlay = (overlay) => `o${world.overlays.push(overlay)}`;
export const closeOverlay = (id) => world.closed.push(id);
export const nextCommand = () => new Promise(() => {});

/** A watch that never fires until cancelled, as an idle folder. */
export function watchFolder() {
  let finish;
  const watch = new Promise((resolve) => (finish = resolve));
  watch.cancel = () => finish([]);
  return watch;
}

const readOrNull = (path) => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
};

export const readTextFile = async (path) => readOrNull(path);

/** Writes only over the text the caller expects, as Herdr does; a written keys.json becomes keys(). */
export async function writeTextFile(path, text, expected) {
  if (readOrNull(path) !== expected) throw new Error("stale");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  if (path.endsWith("keys.json")) {
    world.keys = Object.entries(JSON.parse(text)).flatMap(([section, bindings]) =>
      Object.entries(bindings).map(([keys, action]) => ({ section, keys, action })),
    );
  }
}
