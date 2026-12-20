import { exec, home, notify, window } from "herdr";

// The company's AI reviewer: a Jenkins job that comments in the PR as code_review_bot. All of it goes through
// one script (PR panel settings), which knows Jenkins and its login:
//   <script> status KEY --pr URL --json   runs of the job and the bot's verdict
//   <script> run KEY --post               starts it: colleagues see it, and a rejection reopens the task

export const DEFAULT_SCRIPT = "~/Projects/harness/work/skills/auto-code-review/scripts/acr.py";
const START = 10 * 60_000; // a started job gets this long to show up in Jenkins
const VERDICT = 30 * 60_000; // a finished one to bring its verdict
const BUSY = 20_000,
  CALM = 120_000;

// What to show: { label, tone, icon, at, url, busy }.
export function botState({ data, started }, now) {
  const run = data?.runs?.[0] ?? null,
    pr = data?.pr ?? {};
  const said = pr.verdict && (!run || pr.verdict_date > run.timestamp);
  const base = { url: run?.url ?? null, at: run?.timestamp ?? null, busy: false };
  if (started && !(run && run.timestamp > started - 60_000) && now - started < START)
    return { ...base, label: "Starting", tone: "warn", icon: "loader-circle", at: started, busy: true };
  if (run?.building) return { ...base, label: "Running", tone: "warn", icon: "loader-circle", busy: true };
  if (said) {
    const n = pr.inline_warnings_after_summary ?? 0,
      at = pr.verdict_date;
    return pr.verdict === "APPROVED"
      ? { ...base, at, label: "Approved", tone: "ok", icon: "check" }
      : { ...base, at, label: n ? `${n} comment${n > 1 ? "s" : ""}` : "Not approved", tone: "bad", icon: "x" };
  }
  if (run && run.result !== "SUCCESS") return { ...base, label: run.result === "ABORTED" ? "Aborted" : "Failed", tone: "bad", icon: "x" };
  if (run && now - run.timestamp < VERDICT) return { ...base, label: "Waiting for the verdict", tone: "warn", icon: "loader-circle", busy: true };
  return { ...base, label: run ? "No verdict" : "Not run", tone: null, icon: "circle-dashed" };
}

export class ReviewBot {
  // script() is the path in the settings, current() the PR on screen or null; changed(cx) redraws, done() follows a verdict.
  constructor(cx, { script, current, changed, done }) {
    this.script = script;
    this.current = current;
    this.changed = changed;
    this.done = done;
    this.entries = new Map(); // "KEY|pr url" -> { key, url, data, at, started, error, loading, sending, confirm }
    this.found = new Map(); // script path -> it is there
    cx.timer.every(3000, (cx) => this.tick(cx));
  }

  entry(pr) {
    if (!pr?.task || !pr.url || !this.found.get(this.path())) return null;
    const id = `${pr.task}|${pr.url}`;
    if (!this.entries.has(id)) this.entries.set(id, { key: pr.task, url: pr.url, data: null, at: 0, started: null, error: null });
    return this.entries.get(id);
  }

  path() {
    return this.script()
      .trim()
      .replace(/^~(?=\/)/, home());
  }

  stale() {
    for (const e of this.entries.values()) e.at = 0;
  }

  tick(cx) {
    const path = this.path();
    if (path && !this.found.has(path)) {
      this.found.set(path, false);
      cx.spawn(async (cx) => {
        this.found.set(path, (await exec("test", ["-f", path]).catch(() => null))?.code === 0);
        this.changed(cx);
      });
      return;
    }
    const shown = window()?.visible === false ? null : this.entry(this.current()),
      now = Date.now();
    for (const e of this.entries.values()) {
      const busy = e.data && botState(e, now).busy;
      if ((e === shown || (busy && e.started)) && !e.loading && now - e.at >= (busy ? BUSY : CALM)) this.load(e, cx);
    }
  }

  async call(args) {
    const r = await exec("python3", [this.path(), ...args], { timeout: 60_000 });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").at(-1));
    return r.stdout;
  }

  load(e, cx) {
    e.loading = true;
    const was = e.data ? botState(e, Date.now()) : null;
    cx.spawn(async (cx) => {
      try {
        e.data = JSON.parse(await this.call(["status", e.key, "--pr", e.url, "--json"]));
        e.error = null;
        const is = botState(e, Date.now());
        if (was?.busy && !is.busy) {
          e.started = null;
          notify({ title: `AI review of ${e.key}: ${is.label.toLowerCase()}`, level: is.tone === "ok" ? "success" : "warning" });
          this.done();
        }
      } catch (err) {
        e.error = String(/** @type {Error} */ (err)?.message ?? err);
      }
      e.at = Date.now();
      e.loading = false;
      this.changed(cx);
    });
  }

  run(e, cx) {
    if (e.sending || botState(e, Date.now()).busy) return;
    e.sending = true;
    e.confirm = false;
    this.changed(cx);
    cx.spawn(async (cx) => {
      try {
        const at = Date.now();
        await this.call(["run", e.key, "--post"]);
        e.started = at;
        e.at = Date.now() - BUSY / 2;
        e.error = null;
      } catch (err) {
        e.error = `Couldn’t start it: ${String(/** @type {Error} */ (err)?.message ?? err)}`;
      }
      e.sending = false;
      this.changed(cx);
    });
  }
}
