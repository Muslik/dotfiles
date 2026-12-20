import { exec } from "herdr";

const LISTENERS = `
lsof -nP -iTCP -sTCP:LISTEN -F pcn 2>/dev/null
pids=$(lsof -nP -iTCP -sTCP:LISTEN -t 2>/dev/null | sort -un | paste -sd, -)
echo @@cwd
[ -n "$pids" ] && lsof -a -d cwd -F pn -p "$pids" 2>/dev/null
echo @@ps
[ -n "$pids" ] && ps -ww -o pid=,args= -p "$pids" 2>/dev/null
echo @@comm
[ -n "$pids" ] && ps -ww -o pid=,comm= -p "$pids" 2>/dev/null
exit 0`;

const TOPLEVELS = `for d in "$@"; do printf '%s\\t%s\\n' "$d" "$(git -C "$d" rev-parse --show-toplevel 2>/dev/null)"; done`;

const INTERPRETERS = /^(node|bun|deno|python[\d.]*|ruby|php|java|uv|uvx|npx|pnpm|yarn)$/;
const GENERIC = new Set(["index", "cli", "main", "bin", "server", "start", "run"]);

/**
 * @typedef {{ key: string, pid: number, port: number, host: string, cmd: string }} Listener a listening socket as lsof shows it
 * @typedef {{ name: string, via: string | null }} Described what the process is: its name and the interpreter running it
 * @typedef {Listener & Described & { cwd: string | null, root: string | null }} Port a listening port with its process and checkout
 */

/** @param {string} out */
function sections(out) {
  const [listen = "", rest = ""] = out.split("\n@@cwd\n");
  const [cwd = "", tail = ""] = rest.split("\n@@ps\n");
  const [ps = "", comm = ""] = tail.split("\n@@comm\n");
  return { listen, cwd, ps, comm };
}

/**
 * @param {string} text
 * @returns {Listener[]}
 */
function listeners(text) {
  /** @type {Map<string, Listener>} */
  const found = new Map();
  let pid = 0;
  let cmd = "";
  for (const line of text.split("\n")) {
    const v = line.slice(1);
    if (line[0] === "p") pid = Number(v);
    else if (line[0] === "c") cmd = v;
    else if (line[0] === "n") {
      const m = v.match(/^(.*):(\d+)$/);
      if (!m || !pid) continue;
      const key = `${pid}:${m[2]}`;
      const prev = found.get(key);
      if (!prev || (prev.host.startsWith("[") && !m[1].startsWith("["))) {
        found.set(key, { key, pid, port: Number(m[2]), host: m[1], cmd });
      }
    }
  }
  return [...found.values()];
}

/** @param {string} text */
function cwds(text) {
  /** @type {Map<number, string>} */
  const map = new Map();
  let pid = 0;
  for (const line of text.split("\n")) {
    if (line[0] === "p") pid = Number(line.slice(1));
    else if (line[0] === "n" && pid) map.set(pid, line.slice(1));
  }
  return map;
}

/** @param {string} text */
function commands(text) {
  /** @type {Map<number, string>} */
  const map = new Map();
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (m) map.set(Number(m[1]), m[2]);
  }
  return map;
}

/** @param {string} path */
function scriptName(path) {
  const pkg = path.match(/node_modules\/((?:@[^/]+\/)?[^/.][^/]*)\//);
  if (pkg) return pkg[1].split("/").pop();
  const parts = path.split("/");
  const base = parts.pop().replace(/\.(m?[jt]s|cjs|py|rb)$/, "");
  return GENERIC.has(base) ? parts.pop() || base : base;
}

/**
 * Names the process behind a port: the script an interpreter runs, else the executable.
 * @param {string | undefined} exe the executable path (ps comm)
 * @param {string | undefined} args the whole command line (ps args)
 * @param {string} cmd lsof's short command name
 * @returns {Described}
 */
export function describe(exe, args, cmd) {
  const path = exe || cmd;
  const rest = args && args.startsWith(path) ? args.slice(path.length) : (args ?? "").replace(/^\S+/, "");
  const argv = rest.split(/\s+/).filter(Boolean);
  const parts = path.split("/");
  let name = parts.pop() || cmd;
  const versions = parts.lastIndexOf("versions");
  if (versions > 0 && /^\d/.test(name)) name = parts[versions - 1];
  if (INTERPRETERS.test(name)) {
    const script = argv.find((a) => !a.startsWith("-"));
    if (script) return { name: scriptName(script), via: name };
  }
  return { name, via: null };
}

/**
 * host:port, with `*` shown as 0.0.0.0.
 * @param {{ host: string, port: number }} p
 */
export const address = (p) => `${p.host === "*" ? "0.0.0.0" : p.host}:${p.port}`;

/**
 * The URL to open the port in a browser: localhost for loopback and wildcard hosts.
 * @param {{ host: string, port: number }} p
 */
export function url(p) {
  const local = p.host === "*" || p.host.startsWith("127.") || p.host === "[::1]" || p.host === "[::]" || p.host === "0.0.0.0";
  return `http://${local ? "localhost" : p.host}:${p.port}`;
}

/** Scans listening ports and remembers which checkout each folder belongs to. */
export class Scanner {
  constructor() {
    /** @type {Map<string, string | null>} folder → its git toplevel, null outside a repo */
    this.roots = new Map();
  }

  /**
   * The listening ports, sorted, each with its folder and checkout; also resolves the checkouts of `spaceDirs`.
   * @param {string[]} spaceDirs
   * @returns {Promise<Port[]>}
   */
  async scan(spaceDirs) {
    const r = await exec("sh", ["-c", LISTENERS]);
    const { listen, cwd, ps, comm } = sections(r.stdout);
    const dirOf = cwds(cwd);
    const argsOf = commands(ps);
    const exeOf = commands(comm);
    const ports = listeners(listen).map((p) => ({ ...p, cwd: dirOf.get(p.pid) ?? null, ...describe(exeOf.get(p.pid), argsOf.get(p.pid), p.cmd) }));
    await this.resolve([...ports.map((p) => p.cwd), ...spaceDirs]);
    return ports.map((p) => ({ ...p, root: p.cwd ? (this.roots.get(p.cwd) ?? null) : null })).sort((a, b) => a.port - b.port);
  }

  /** @param {(string | null)[]} dirs */
  async resolve(dirs) {
    const unknown = [...new Set(dirs.filter((d) => d && d !== "/" && !this.roots.has(d)))];
    if (!unknown.length) return;
    const r = await exec("sh", ["-c", TOPLEVELS, "sh", ...unknown]);
    for (const line of r.stdout.split("\n")) {
      const [dir, root] = line.split("\t");
      if (dir) this.roots.set(dir, root || null);
    }
  }

  /**
   * @param {string} dir
   * @returns {string | null}
   */
  root(dir) {
    return this.roots.get(dir) ?? null;
  }
}
