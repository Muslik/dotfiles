import { exec, home, notify, window } from "herdr";

// The company's AI reviewer: a Jenkins job that comments in the PR as code_review_bot. All of it goes through
// one script (PR panel settings), which knows Jenkins and its login:
//   <script> status KEY --pr URL --json   runs of the job and the bot's verdict
//   <script> run KEY --post               starts it: colleagues see it, and a rejection reopens the task

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {{ url?: string, timestamp: number, building?: boolean, result?: string | null }} BotRun a run of the Jenkins job
 * @typedef {{ verdict?: string | null, verdict_date?: number, inline_warnings_after_summary?: number }} BotVerdict the bot's verdict in the PR
 * @typedef {{ runs?: BotRun[], pr?: BotVerdict }} BotData what `<script> status --json` says
 * @typedef {{ key: string, url: string, data: BotData | null, at: number, started: number | null, error: string | null,
 *   loading?: boolean, sending?: boolean, confirm?: boolean }} BotEntry one PR's bot: its last status, when it was read and
 *   when this window started a run
 * @typedef {{ label: string, tone: "ok" | "bad" | "warn" | null, icon: import("./lib/ui/icons.js").IconName, at: number | null,
 *   url: string | null, busy: boolean }} BotState what to show
 * @typedef {{ task?: string | null, url?: string | null }} BotPr the PR asked about: its task and address
 */

/** The bot's script when the settings name none. */
export const DEFAULT_SCRIPT = "~/Projects/harness/work/skills/auto-code-review/scripts/acr.py";
const START = 10 * 60_000; // a started job gets this long to show up in Jenkins
const VERDICT = 30 * 60_000; // a finished one to bring its verdict
const BUSY = 20_000,
  CALM = 120_000;

/**
 * What to show of a PR's bot.
 * @param {Pick<BotEntry, "data" | "started">} entry
 * @param {number} now
 * @returns {BotState}
 */
export function botState({ data, started }, now) {
  const run = data?.runs?.[0] ?? null,
    pr = data?.pr ?? /** @type {BotVerdict} */ ({});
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

/** The AI reviewer of the PRs: reads each one's status through the script, polls busy ones, starts runs. */
export class ReviewBot {
  /**
   * @param {Cx} cx
   * @param {{ script: () => string, current: () => BotPr | null, changed: (cx: Cx) => void, done: () => void }} hooks
   *   script() is the path in the settings, current() the PR on screen or null; changed(cx) redraws, done() follows a verdict
   */
  constructor(cx, { script, current, changed, done }) {
    this.script = script;
    this.current = current;
    this.changed = changed;
    this.done = done;
    /** @type {Map<string, BotEntry>} */
    this.entries = new Map(); // "KEY|pr url" -> its entry
    /** @type {Map<string, boolean>} */
    this.found = new Map(); // script path -> it is there
    cx.timer.every(3000, (cx) => this.tick(cx));
  }

  /**
   * The PR's entry, made on first ask; null without a task, a URL or the script.
   * @param {BotPr | null | undefined} pr
   * @returns {BotEntry | null}
   */
  entry(pr) {
    if (!pr?.task || !pr.url || !this.found.get(this.path())) return null;
    const id = `${pr.task}|${pr.url}`;
    if (!this.entries.has(id)) this.entries.set(id, { key: pr.task, url: pr.url, data: null, at: 0, started: null, error: null });
    return this.entries.get(id);
  }

  /** The script's path, ~ expanded. @returns {string} */
  path() {
    return this.script()
      .trim()
      .replace(/^~(?=\/)/, home());
  }

  /** Reads every entry again on the next tick. */
  stale() {
    for (const e of this.entries.values()) e.at = 0;
  }

  /** Looks for the script, then reads the shown PR's and busy entries when due. @param {Cx} cx */
  tick(cx) {
    const path = this.path();
    if (path && !this.found.has(path)) {
      this.found.set(path, false);
      cx.spawn(async (cx) => {
        this.found.set(path, (await exec("test", ["-f", path]).catch(() => /** @type {import("herdr").ExecResult | null} */ (null)))?.code === 0);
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

  /**
   * Runs the script; rejects with its last line of output when it fails.
   * @param {string[]} args
   * @returns {Promise<string>} its output
   */
  async call(args) {
    const r = await exec("python3", [this.path(), ...args], { timeout: 60_000 });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || `exit ${r.code}`).trim().split("\n").at(-1));
    return r.stdout;
  }

  /** Reads an entry's status; a run that ended is toasted. @param {BotEntry} e @param {Cx} cx */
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

  /** Starts the bot on the entry's PR. @param {BotEntry} e @param {Cx} cx */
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
