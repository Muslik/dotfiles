import { exec } from "herdr";

// Git commands that run hooks, use the network or take long go through a background herdr-core terminal:
// no time limit, live output, Cancel is a real Ctrl+C, and a passphrase prompt can be answered (Open terminal).
// They start from the login shell, so hooks see the same PATH and Node version as a terminal in that folder.

const ENV = ["env", "GIT_EDITOR=true", "GIT_PAGER=cat"];
const POSIX = /\/(zsh|bash|ksh)$/;
let shell = null;

async function command(args, on) {
  // No --literal-pathspecs here: git passes it on to hooks, and their own `-- '*.js'` would match nothing.
  const git = [...ENV, "git", ...args];
  if (on) return ["sh", "-lc", '"$@"', "sh", ...git];
  shell ??= (await exec("sh", ["-c", 'printf %s "$SHELL"'])).stdout;
  return POSIX.test(shell) ? [shell, "-lic", '"$@"', "git", ...git] : git;
}

const hc = (args, timeout = 30000) => exec("hc", args, { timeout });
const clean = (s) => s.replace(/\s+$/, "").replace(/^\s*\n/, "");

// Running commands by terminal: panels on the same checkout share one, so whoever sees it end tells the others.
const live = new Map();

export class Job {
  constructor(title, repo, args) {
    Object.assign(this, { title, repo, args, started: Date.now(), output: "", state: "running", address: null, cancelled: false });
  }

  // Picks up a command an earlier panel started.
  static attach(saved, repo) {
    if (!live.has(saved.address)) live.set(saved.address, Object.assign(new Job(saved.title, repo, saved.args), saved));
    return live.get(saved.address);
  }
  saved() { return this.state === "running" && this.address ? { title: this.title, args: this.args, address: this.address, started: this.started, thenPush: this.thenPush } : null; }

  async start() {
    const machine = this.repo.on ? ["--on", this.repo.on] : [];
    const r = await hc(["run", "--bg", "--json", "--no-notify", "--no-parent", ...machine, "--cwd", this.repo.root, "--", ...await command(this.args, this.repo.on)]);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
    this.address = JSON.parse(r.stdout).address;
    live.set(this.address, this);
  }

  async read() {
    const r = await hc(["read", this.address, "--lines", "400"]).catch(() => null);
    if (r?.code === 0) this.output = clean(r.stdout);
  }

  // Until the program ends: its exit code. onOutput runs whenever more was printed.
  async finish(cx, onOutput) {
    for (let missed = 0; ;) {
      const r = await hc(["wait", this.address, "--json", "--timeout", "1"]).catch((e) => ({ code: 1, stdout: "", stderr: String(e?.message ?? e) }));
      if (this.code !== undefined) return this.code;
      const before = this.output;
      await this.read();
      if (this.code !== undefined) return this.code;
      if (this.output !== before) onOutput();
      let w = null;
      // One failed look doesn't mean git stopped: an offline machine or a busy core answers again later.
      try { w = JSON.parse(r.stdout); missed = 0; } catch { if (++missed > 10) throw new Error(`Lost sight of the command, it may still be running: ${r.stderr.trim()}`); await cx.sleep(1000); }
      if (w?.reason === "exit" || w?.exit_code != null || w?.signal != null) {
        this.state = w.exit_code === 0 ? "done" : this.cancelled ? "cancelled" : "failed";
        this.code = w.exit_code ?? 1;
        live.delete(this.address);
        hc(["rm", this.address]).catch(() => {});
        return this.code;
      }
      await cx.sleep(200);
    }
  }

  // Ctrl+C, so git removes its locks; killed only if that didn't end it.
  async cancel(cx) {
    if (this.cancelled || this.state !== "running" || !this.address) return;
    this.cancelled = true;
    await hc(["keys", this.address, "ctrl+c"]);
    await cx.sleep(5000);
    if (this.state === "running") await hc(["kill", this.address]);
  }
}
