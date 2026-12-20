// Stand-ins for Herdr's modules in tests: tests/setup.mjs resolves "herdr" here.
import { spawn, execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
export const W = { panes: [], agents: [], shared: {}, notes: [], overlays: [], execDelay: null, terms: new Map(), ran: [] };
const proc = (c, a, o) =>
  new Promise((ok, no) => {
    const p = spawn(c, a, { cwd: o.cwd, stdio: ["ignore", "pipe", "pipe"] });
    let out = "",
      err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", no);
    p.on("close", (code) => ok({ code, stdout: out, stderr: err }));
    if (o.term) {
      o.term.p = p;
      p.stdout.on("data", (d) => (o.term.out += d));
      p.stderr.on("data", (d) => (o.term.out += d));
    }
  });
const J = (x, code = 0) => ({ code, stdout: JSON.stringify(x), stderr: "" });
export async function exec(c, a = [], o = {}) {
  if (c === "bat") return { code: 1, stdout: "", stderr: "" };
  if (c !== "hc") {
    if (W.execDelay && a.includes("--git-dir")) await W.execDelay();
    return proc(c, a, o);
  }
  const [cmd, t] = a,
    term = W.terms.get(t);
  if (cmd === "run") {
    const at = a.indexOf("--"),
      argv = a.slice(at + 1),
      cwd = a[a.indexOf("--cwd") + 1],
      i = argv.indexOf("env"),
      address = `t${W.terms.size + 1}`,
      n = { out: "" };
    W.terms.set(address, n);
    W.ran.push([cwd, argv.slice(argv.indexOf("git", i) + 1)]);
    n.done = proc(argv[i], argv.slice(i + 1), { cwd, term: n }).then((r) => (n.code = r.code));
    return J({ address });
  }
  if (!term) return { code: 1, stdout: "", stderr: "not_found" };
  if (cmd === "wait") {
    await Promise.race([term.done, new Promise((r) => setTimeout(r, 100))]);
    return J(term.code === undefined ? { ended: false, reason: "timeout" } : { ended: true, reason: "exit", exit_code: term.code });
  }
  if (cmd === "read") return { code: 0, stdout: term.out, stderr: "" };
  if (cmd === "rm") {
    W.terms.set(t, null);
    return J({});
  }
  return J({});
}
export const props = () => ({}),
  theme = () => ({}),
  settings = () => ({}),
  shared = (k) => W.shared[k],
  setShared = (k, v) => {
    W.shared[k] = v;
  },
  panes = () => W.panes,
  agents = () => W.agents,
  spaces = () => [{ active: true, id: "s", machine: null, tabs: [{ id: "tab", active: true }] }];
export const run = () => {},
  notify = (n) => W.notes.push(n),
  window = () => ({ visible: true }),
  watchFolder = () => {
    let end;
    const p = new Promise((r) => (end = r));
    p.cancel = () => end([]);
    return p;
  },
  closeOverlay = () => {},
  openOverlay = (o) => W.overlays.push(o),
  nextCommand = () => new Promise(() => {}),
  checking = () => false,
  home = () => "/home/nobody";
const PANEL_TREE = { id: "root", children: [{ id: "panel", children: [{ id: "panel-body", active: "side-git" }] }] };
export const layout = () => (W.layout === undefined ? PANEL_TREE : W.layout),
  keys = () => W.keys ?? [],
  appHome = () => W.home,
  knownAgents = async () => W.known ?? [];
import { readFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
const text = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
};
export const readTextFile = async (p) => text(p);
export const writeTextFile = async (p, t, expected) => {
  if (text(p) !== expected) throw new Error("stale");
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, t);
  W.keys = p.endsWith("keys.json")
    ? Object.entries(JSON.parse(t)).flatMap(([section, m]) => Object.entries(m).map(([keys, action]) => ({ section, keys, action })))
    : W.keys;
};
