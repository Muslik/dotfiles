import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { spaces, panes, focused, window, checking, settings, nextCommand, run, props, openOverlay, layout, notify, exec } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import {
  DEFAULT_SERVER,
  DEFAULT_JIRA,
  hostOf,
  readToken,
  saveToken,
  deleteToken,
  whoAmI,
  loadPullRequest,
  countsAsOpen,
  myBuilds,
} from "./lib/clients/bitbucket.js";
import { buildNews, fixMessage, duration } from "./lib/clients/builds-data.js";
import { failureOf, saveJenkinsToken } from "./lib/clients/jenkins.js";
import { sendToAgent, sentNote } from "./agent-send.js";
import { LoopWatch, LOOP_KEY, markRead, hideThread } from "./loop-watch.js";
import { agentMessage } from "./lib/clients/loop-data.js";
import { ReviewView } from "./review.js";
import { BoardView } from "./board.js";
import { withKit } from "./lib/ui/popover.js";
import { openMenu } from "./lib/ui/menu.js";
import { HEIGHT, ICON, RADIUS, TEXT, mono, tint, tone, colors } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import {
  avatar,
  button,
  callout,
  copyButton,
  dot,
  empty,
  failure,
  field,
  iconButton,
  loading,
  panelHeader,
  pill,
  row2,
  section,
  select,
  skeleton,
  tabs,
  tag,
} from "./lib/ui/controls.js";
import { TaskBlock } from "./task.js";
import { ReviewBot, botState, DEFAULT_SCRIPT } from "./review-bot.js";
import { gitSource, sideShown } from "./lib/panels/panels.js";
import { checkoutOf } from "./lib/worktrees/worktrees-git.js";
import { agentIn, appOf } from "./lib/agents/providers.js";
import { saveServices, services } from "./lib/config/workbench.js";
import { gitLine } from "./lib/clients/git.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof colors>} Theme
 * @typedef {import("./lib/ui/icons.js").IconName} IconName
 * @typedef {(event: any, cx: Cx) => void} Handler
 * @typedef {"ok" | "bad" | "warn"} Verdict ok passed, bad failed, warn waits on someone
 * @typedef {ReturnType<typeof tones>} Tones
 * @typedef {import("./lib/clients/bitbucket.js").BranchPr} PrSummary the PR of the checkout's branch, as loadPullRequest sums it up
 * @typedef {import("./lib/clients/bitbucket.js").PrThread} PrThread
 * @typedef {import("./lib/clients/bitbucket.js").PrResult} PrResult
 * @typedef {{ ref: import("./lib/clients/bitbucket.js").PrRef, url: string, title: string, from: string, to: string, id: number }} ReviewPr
 *   what the review window needs of a PR
 * @typedef {{ space: string | null, on: string | null, branch: string | null, cwd: string | null }} Place where the panel looks
 * @typedef {{ root: string, branch: string, base: string, ahead: number, behind: number, changed: number }} CheckoutFacts
 * @typedef {{ data: CheckoutFacts | null | undefined, to: string | null, at: number, loading: boolean }} CheckoutEntry
 *   data: null when the folder is no checkout, undefined while it loads
 * @typedef {{ message?: string, status?: number }} FailureError
 * @typedef {{ loading: boolean, data?: Awaited<ReturnType<typeof failureOf>>, error?: FailureError }} FailureEntry a failed build's reason
 * @typedef {{ tone: Verdict | null, text: string, detail?: string }} Note the settings' answer
 * @typedef {import("./loop-watch.js").LoopThread} LoopThread
 * @typedef {import("./review-bot.js").BotState} BotState
 * @typedef {(tone: Verdict | null, text: string, link?: string | null) => El} StatusText
 * @typedef {(tone: Verdict | null, name: IconName) => El} Mark
 */

const INTERVALS = [30, 60, 120, 300];
// Shared between the headless poller (always in the layout) and the panel; setShared re-renders both.
const KEY = /** @type {const} */ ({
  view: "bitbucket-pr.view",
  ask: "bitbucket-pr.ask",
  token: "bitbucket-pr.token-version",
  settings: "bitbucket-pr.open-settings",
  goto: "bitbucket-pr.review-goto",
  summary: (/** @type {string} */ space) => `bitbucket-pr.${space}`,
});

// Shared state, not per-copy storage: the poller and the panel have different props.
// The services' settings live in workbench.json (lib/config/workbench.js); saving publishes them to every copy.
const config = () => services();
/** @param {Partial<import("./lib/config/workbench.js").Services>} next */
const saveConfig = (next) =>
  saveServices(next).catch((e) => notify({ title: "Settings not saved", body: String(/** @type {Error} */ (e)?.message ?? e), level: "error" }));
/** @param {string} key @param {unknown} value */
const setIfChanged = (key, value) => {
  if (JSON.stringify(shared(key) ?? null) !== JSON.stringify(value ?? null)) setShared(key, value);
};

// The repo is a terminal's folder: the focused pane's, or — when a mod pane (the review) has focus —
// the first terminal in the tab. The space's own folder is only a last resort: it is where the space
// was opened, not necessarily the checkout its terminals work in.
/** @returns {Place} */
function location() {
  const space = spaces().find((s) => s.active),
    f = focused();
  const tab = space?.tabs.find((tb) => tb.active)?.id;
  const pane = (f?.pane && panes().find((p) => p.pane === f.pane && p.cwd)) ?? panes().find((p) => p.tab === tab && p.cwd) ?? null;
  return { space: space?.id ?? null, on: space?.machine ?? null, branch: pane?.branch ?? null, cwd: pane?.cwd || f?.cwd || space?.folder || null };
}
// cwd is left out: a cd inside the same checkout needs no refetch.
/** @param {Place} loc */
const repoKey = (loc) => `${loc.space}|${loc.on}|${loc.branch}`;
/** @param {Place | null} a @param {Place | null} b */
const sameRepoView = (a, b) => Boolean(a && b) && a.space === b.space && a.on === b.on && a.branch === b.branch;

/** How long ago, as "5m ago". @param {number} ms @returns {string} */
function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

// The kit's tone of each verdict: ok passed, bad failed, warn waits on someone.
/** @type {Record<string, import("./lib/ui/tokens.js").Tone>} */
const TONE = { ok: "done", bad: "blocked", warn: "working" };
const tones = () => ({ ok: tone("done"), bad: tone("blocked"), warn: tone("working") });

/** @type {Record<string, { label: string, tone: Verdict | null }>} */
const REVIEW = {
  APPROVED: { label: "Approved", tone: "ok" },
  NEEDS_WORK: { label: "Needs work", tone: "warn" },
  UNAPPROVED: { label: "Not reviewed", tone: null },
};
/** @type {Record<string, { label: string, tone: Verdict | null, icon: IconName }>} */
const BUILD = {
  SUCCESSFUL: { label: "Passed", tone: "ok", icon: "check" },
  FAILED: { label: "Failed", tone: "bad", icon: "x" },
  INPROGRESS: { label: "Running", tone: "warn", icon: "loader-circle" },
};

// A reviewer: the kit's avatar with their verdict as a dot on its corner.
/** @param {string} name @param {Verdict | null} verdict */
const reviewer = (name, verdict) =>
  div()
    .flex_none()
    .relative()
    .child(avatar(name, { size: "md" }))
    .when(Boolean(verdict), (el) => el.child(dot(TONE[verdict]).absolute().right(-3).bottom(-3).border_2().border_color(colors().background)));

// The review opens as a window over the workspace, one per tab (its key): minimizing closes it and
// leaves the tab as it was; opening it again restores the file and filters it showed.
/** @param {ReviewPr} pr @param {{ path?: string | null, id?: number } | null} target a thread to show */
function openReview(pr, target) {
  const tab = spaces()
    .find((s) => s.active)
    ?.tabs.find((tb) => tb.active)?.id;
  const meta = { ref: pr.ref, url: pr.url, title: pr.title, from: pr.from, to: pr.to, id: pr.id };
  setShared(`${KEY.goto}.${tab}`, { ref: pr.ref, meta, path: target?.path ?? null, comment: target?.id ?? null, at: Date.now() });
  openOverlay({
    mod: "bitbucket-pr",
    kind: "window",
    key: `bitbucket-pr-review-${tab}`,
    width: 0.94,
    height: 0.92,
    props: { view: "review", pr: { ...meta, tab } },
  });
}

// Headless copy: in the layout from the start, so the tab button is live before the panel is ever opened.
class Poller {
  /** @param {Cx} cx */
  constructor(cx) {
    /** @type {Place | null} */
    this.loc = null;
    /** @type {Map<string, PrResult>} */
    this.cache = new Map();
    /** @type {string | null} */
    this.inflight = null;
    /** @type {boolean} */
    this.watching = false;
    this.gen = 0;
    this.lastPoll = 0;
    this.ask = shared(KEY.ask);
    this.tokenVersion = shared(KEY.token);
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "refresh") this.refresh(cx);
        if (command === "loop") {
          const r = shared(KEY.view)?.result;
          const key = r?.kind === "pr" ? r.pr.task : r?.kind === "none" ? r.task : undefined;
          if (key) this.loop.run(cx, key);
        }
        if (command === "review") {
          const r = shared(KEY.view)?.result;
          const pr = r?.kind === "pr" ? r.pr : undefined;
          if (pr?.ref) openReview(pr, null);
        }
        if (command === "settings") {
          run("layout.select", { stack: "panel-body", child: "pr" });
          run("layout.show", { id: "panel" });
          setShared(KEY.settings, Date.now());
        }
      }
    });
    cx.timer.every(5000, (cx) => {
      if (window()?.visible === false) return;
      if (Date.now() - this.lastPoll >= config().interval * 1000) this.refresh(cx);
      else this.check(cx);
    });
    // Builds of all my open PRs, also while the window is away: a toast when one finishes.
    /** @type {Record<string, string | null> | null} */
    this.told = null;
    this.loop = new LoopWatch(cx);
    cx.timer.after(8000, (cx) => this.watchBuilds(cx));
    cx.timer.every(60000, (cx) => this.watchBuilds(cx));
  }

  /** @param {Cx} cx */
  watchBuilds(cx) {
    if (this.watching) return;
    this.watching = true;
    cx.spawn(async () => {
      try {
        const { server } = config();
        const token = await readToken(server);
        if (!token) return;
        const r = buildNews(this.told ?? {}, await myBuilds(server, token), this.told === null);
        this.told = r.told;
        for (const n of r.news) await this.tellBuild(n);
      } catch {
        // the next minute asks again
      } finally {
        this.watching = false;
      }
    });
  }

  // The toast takes you to the checkout's terminal, where the Task tab tells the rest.
  /** @param {import("./lib/clients/bitbucket.js").PrBuild} n */
  async tellBuild(n) {
    const name = n.task ?? n.branch,
      pane = panes().find((p) => p.branch === n.branch && p.terminal);
    const action = pane ? { name: "pane.focus", args: { pane: pane.pane } } : undefined;
    if (n.state === "SUCCESSFUL") return notify({ title: `${name} built`, body: n.name, level: "success", action });
    let body = n.name;
    const f = await failureOf(n.url).catch(() => /** @type {FailureEntry["data"]} */ (null));
    if (f)
      body = [`Failed in ${f.stage.name}`, f.failure.total ?? (f.failure.tests.length ? `${f.failure.tests.length} tests` : null)].filter(Boolean).join(" · ");
    notify({ title: `${name} build failed`, body, level: "error", action });
  }

  /** @param {Cx} cx */
  check(cx) {
    if (shared(KEY.token) !== this.tokenVersion) {
      this.tokenVersion = shared(KEY.token);
      this.refresh(cx, true);
    } else if (shared(KEY.ask) !== this.ask) {
      this.ask = shared(KEY.ask);
      this.refresh(cx);
    } else if (!sameRepoView(location(), this.loc)) {
      this.refresh(cx);
    }
  }

  /** @param {Cx} cx @param {boolean} [restart] load again even while a load of this place runs */
  refresh(cx, restart = false) {
    const loc = location(),
      cacheKey = repoKey(loc);
    // One load per place at a time: a tick or a refresh press while it is still asking would only throw it away.
    if (this.inflight === cacheKey && !restart) return;
    const gen = ++this.gen;
    this.inflight = cacheKey;
    // Show what this space had last time while it refreshes: only the header spinner says it is loading.
    const keep = this.cache.get(cacheKey) ?? null;
    this.loc = loc;
    this.lastPoll = Date.now();
    setShared(KEY.view, { loading: true, result: keep, key: cacheKey });
    cx.spawn(async () => {
      /** @type {PrResult} */
      let result;
      try {
        const { server } = config();
        const token = await readToken(server);
        if (!token) result = { kind: "disconnected" };
        else if (!loc.cwd) result = { kind: "no-folder" };
        else result = await loadPullRequest({ server, token, cwd: loc.cwd, on: loc.on, branch: loc.branch });
      } catch (e) {
        result = { kind: "error", message: String(/** @type {Error} */ (e)?.message ?? e) };
      }
      if (gen !== this.gen) return;
      this.inflight = null;
      if (result.kind === "error" && keep?.kind === "pr") result = keep;
      this.cache.set(cacheKey, result);
      setShared(KEY.view, { loading: false, result, key: cacheKey });
      if (loc.space && result.kind !== "error") {
        const bb = !["not-bitbucket", "no-folder"].includes(result.kind);
        setIfChanged(
          KEY.summary(loc.space),
          result.kind === "pr"
            ? { bb, id: result.pr.id, tone: result.pr.tone, open: result.pr.open, drafts: result.pr.drafts || 0, task: result.pr.task ?? null }
            : { bb, task: result.kind === "none" ? (result.task ?? null) : null },
        );
      }
    });
  }
}

/** The Task panel (PR, Task and Loop tabs, settings), its headless poller copy, the review window and the board. */
export default withKit(
  "bitbucket-pr",
  class BitbucketPr extends View {
    /** @param {unknown} _props @param {Cx} cx */
    init(_props, cx) {
      if (props()?.view === "review") {
        this.review = new ReviewView(cx, { key: KEY, config, ago }).mount(cx);
        return;
      }
      if (props()?.view === "board") {
        this.boardView = new BoardView(cx, {
          key: KEY,
          config,
          ago,
          openReview: (p) => openReview({ ref: p.ref, url: p.url, title: p.title, from: p.branch, to: p.to, id: p.id }, null),
        });
        return;
      }
      this.headless = props()?.headless === true;
      if (this.headless) {
        if (!checking()) this.poller = new Poller(cx);
        return;
      }
      this.screen = "pr";
      /** @type {Record<string, string>} */
      this.tabs = {}; // task key -> the tab shown for it
      this.settingsSeen = shared(KEY.settings);
      // Opened by the palette's settings command just now: this copy did not exist yet when it was asked.
      if (Date.now() - (this.settingsSeen ?? 0) < 3000) this.screen = "settings";
      /** @type {Note | null} */
      this.note = null;
      this.saving = false;
      this.serverInput = InputState.new({ placeholder: DEFAULT_SERVER, value: config().server });
      this.jiraInput = InputState.new({ placeholder: DEFAULT_JIRA, value: config().jira });
      this.botInput = InputState.new({ placeholder: "Empty: not shown", value: config().reviewBot });
      this.tokenInput = InputState.new({ placeholder: "Paste token" });
      this.tokenInput.set_masked(true);
      if (!checking())
        this.bot = new ReviewBot(cx, {
          script: () => config().reviewBot,
          current: () => {
            const r = shared(KEY.view)?.result;
            return sideShown() === "pr" && r?.kind === "pr" ? r.pr : null;
          },
          changed: (cx) => cx.notify(),
          done: () => this.askRefresh(),
        });
      this.task = new TaskBlock(cx, {
        config,
        save: saveConfig,
        ago,
        current: () => {
          const r = shared(KEY.view)?.result;
          return sideShown() !== "pr" ? null : r?.kind === "pr" ? r.pr.task : r?.kind === "none" ? r.task : null;
        },
        place: () => location(),
        pr: () => {
          const r = shared(KEY.view)?.result;
          return r?.kind === "pr" ? r.pr.id : undefined;
        },
        editing: () => this.screen === "settings" && sideShown() === "pr",
        why: async (/** @type {string} */ key) => (this.bot?.found.get(this.bot.path()) ? this.bot.call(["why", key]) : null),
        changed: (cx) => cx.notify(),
      });
      /** @type {Map<string, CheckoutEntry>} */
      this.checkouts = new Map(); // cwd -> its facts
      /** @type {Map<string, FailureEntry>} */
      this.failures = new Map(); // build url -> why it failed
      this.jenkinsInput = InputState.new({ placeholder: "user:token" });
      this.jenkinsInput.set_masked(true);
      if (!checking())
        cx.timer.every(5000, (cx) => {
          this.loadCheckout(cx);
          this.loadFailure(cx);
        });
    }

    /** Asks the poller to load the PR again. */
    askRefresh() {
      setShared(KEY.ask, Date.now());
    }

    /** Saves the settings and checks the token. @param {Cx} cx */
    saveSettings(cx) {
      if (this.saving) return;
      const server = this.serverInput.value().trim().replace(/\/+$/, "") || DEFAULT_SERVER;
      const typed = this.tokenInput.value().trim();
      const jira = this.jiraInput.value().trim().replace(/\/+$/, "") || DEFAULT_JIRA;
      if (!hostOf(server) || !hostOf(jira)) return this.setNote("bad", "Servers must be http(s) addresses", cx);
      saveConfig({ jira, reviewBot: this.botInput.value().trim() });
      const jenkins = this.jenkinsInput.value().trim();
      this.saving = true;
      this.note = null;
      cx.notify();
      cx.spawn(async (cx) => {
        try {
          if (jenkins) {
            if (!/^[^:\s]+:\S+$/.test(jenkins)) throw new Error("Jenkins: write it as user:token");
            await saveJenkinsToken(jenkins);
            this.jenkinsInput.set_value("");
            this.failures.clear();
          }
          this.note = await this.connect(server, typed);
        } catch (e) {
          this.note = { tone: "bad", text: "Couldn’t check the token", detail: String(/** @type {Error} */ (e)?.message ?? e) };
        }
        this.saving = false;
        cx.notify();
      });
    }

    /**
     * Checks the typed token (else the kept one) and keeps it.
     * @param {string} server
     * @param {string} typed
     * @returns {Promise<Note>}
     */
    async connect(server, typed) {
      const token = typed || (await readToken(server));
      if (!token) return { tone: "bad", text: "Paste an HTTP access token" };
      let name;
      try {
        name = await whoAmI(server, token);
      } catch (e) {
        return /** @type {any} */ (e)?.status === 401
          ? { tone: "bad", text: "Bitbucket rejected the token (401)" }
          : { tone: "bad", text: "Can’t reach Bitbucket", detail: String(/** @type {Error} */ (e)?.message ?? e) };
      }
      try {
        if (typed) await saveToken(server, token);
      } catch (e) {
        return { tone: "bad", text: "Couldn’t save the token to Keychain", detail: String(/** @type {Error} */ (e)?.message ?? e) };
      }
      saveConfig({ server });
      this.tokenInput.set_value("");
      setShared(KEY.token, Date.now());
      return { tone: "ok", text: name ? `Connected as ${name}` : "Connected", detail: "Token is stored in macOS Keychain" };
    }

    /** Forgets the token. @param {Cx} cx */
    disconnect(cx) {
      cx.spawn(async (cx) => {
        try {
          await deleteToken(config().server);
          this.note = { tone: null, text: "Token removed from Keychain" };
        } catch (e) {
          this.note = { tone: "bad", text: "Couldn’t remove the token", detail: String(/** @type {Error} */ (e)?.message ?? e) };
        }
        cx.notify();
      });
    }

    /** @param {Verdict | null} tone @param {string} text @param {Cx} cx */
    setNote(tone, text, cx) {
      this.note = { tone, text };
      cx.notify();
    }

    /** @param {Cx} cx */
    openSettings(cx) {
      this.screen = "settings";
      this.note = null;
      this.serverInput.set_value(config().server);
      this.jiraInput.set_value(config().jira);
      this.botInput.set_value(config().reviewBot);
      cx.notify();
    }

    /** @param {Cx} cx @returns {El} */
    render(cx) {
      if (this.review) return div().size_full().child(this.review);
      if (this.boardView) return this.boardView.render(cx);
      if (this.headless) {
        this.poller?.check(cx);
        return div();
      }
      if (shared(KEY.settings) !== this.settingsSeen) {
        this.settingsSeen = shared(KEY.settings);
        this.screen = "settings";
        this.note = null;
      }
      const view = shared(KEY.view);
      this.result = view?.result ?? null;
      this.loading = view?.loading ?? true;
      this.hasToken = Boolean(this.result) && this.result.kind !== "disconnected";
      if (!checking()) this.loadCheckout(cx);
      const t = colors();
      this.ui = { t, tones: tones() };
      return v_flex()
        .id("bitbucket-pr")
        .size_full()
        .min_h(0)
        .overflow_hidden()
        .text_color(t.foreground)
        .text_size(TEXT.body)
        .children(this.screen === "settings" ? this.settings(t) : this.main(t));
    }

    /** @param {string} title @param {El[]} actions @param {Handler} [back] @returns {El} */
    header(title, actions, back) {
      return panelHeader("pr-header", { title, icon: back ? iconButton("pr-back", "arrow-left", "Back", back) : "clipboard-check", actions });
    }

    // The checkout the panel is about: its branch, how far from the PR's target (or origin's default), changes.
    // Kept per folder, so a tab never shows another folder's line; the target only from this place's own PR.
    /** @param {Cx} cx @param {boolean} [force] */
    loadCheckout(cx, force = false) {
      if (window()?.visible === false || sideShown() !== "pr") return;
      const loc = location();
      if (!loc.cwd || loc.on) return;
      const view = shared(KEY.view),
        pr = view?.key === repoKey(loc) && view.result?.kind === "pr" ? view.result.pr : null,
        to = pr?.to ?? null,
        kept = this.checkouts.get(loc.cwd);
      if (kept?.loading) return;
      if (!force && kept && kept.to === to && Date.now() - kept.at < 30000) return;
      /** @type {CheckoutEntry} */
      const entry = { data: kept && kept.to === to ? kept.data : undefined, to, at: Date.now(), loading: true };
      this.checkouts.set(loc.cwd, entry);
      cx.spawn(async (cx) => {
        try {
          const c = await checkoutOf(loc.cwd);
          if (!c) {
            entry.data = null;
            return;
          }
          const git = (/** @type {string[]} */ args) => gitLine(args, { cwd: c.root });
          const base = to ? `origin/${to}` : (await git(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"])) || "origin/master";
          const [counts, status] = await Promise.all([git(["rev-list", "--left-right", "--count", `${base}...HEAD`]), git(["status", "--porcelain"])]);
          const [behind, ahead] = counts.split(/\s+/).map(Number);
          entry.data = {
            root: c.root,
            branch: c.branch,
            base: base.replace(/^origin\//, ""),
            ahead: ahead || 0,
            behind: behind || 0,
            changed: status ? status.split("\n").length : 0,
          };
        } catch {
          if (entry.data === undefined) entry.data = null;
        } finally {
          entry.at = Date.now();
          entry.loading = false;
          cx.notify();
        }
      });
    }

    /** This folder's checkout facts, or null while they load or when it isn't one. @returns {CheckoutFacts | null} */
    checkout() {
      const cwd = location().cwd;
      return (cwd && this.checkouts.get(cwd)?.data) ?? null;
    }

    /** Reads why the PR's build failed. @param {Cx} cx @param {boolean} [force] */
    loadFailure(cx, force = false) {
      const pr = this.result?.kind === "pr" ? this.result.pr : null,
        url = pr?.build?.state === "FAILED" ? pr.build.url : null;
      if (!url || sideShown() !== "pr" || (!force && this.failures.has(url))) return;
      /** @type {FailureEntry} */
      const f = { loading: true };
      this.failures.set(url, f);
      cx.spawn(async (cx) => {
        try {
          f.data = await failureOf(url);
        } catch (e) {
          f.error = /** @type {FailureError} */ (e);
        }
        f.loading = false;
        cx.notify();
      });
    }

    // Under a failed build: where it broke, what failed, and the fix handed to the agent.
    /** @param {Theme} t @param {PrSummary} pr @returns {El} */
    failureBlock(t, pr) {
      const f = this.failures.get(pr.build.url);
      /** @param {string} title @param {string | El} body @param {{ label: string, onClick: Handler }} [action] */
      const note = (title, body, action) =>
        callout("pr-fail", { tone: "bad", title, body, action })
          .mt(8)
          .on_click((/** @type {any} */ _e, /** @type {Cx} */ cx) => cx.stop_propagation());
      if (!f || f.loading) return note("Build failed", "Looking at Jenkins…");
      if (f.error)
        return note(
          "Build failed",
          String(f.error.message ?? f.error),
          f.error.status === 401 || f.error.status === 403 ? { label: "Open settings", onClick: (_e, cx) => this.openSettings(cx) } : undefined,
        );
      const d = f.data;
      if (!d) return note("Build failed", "Jenkins shows no failed stage");
      const { tests, total, tail } = d.failure,
        shown = tests.slice(0, 5),
        line = (/** @type {string} */ text) => div().font_family(mono()).truncate().child(text);
      const open = (/** @type {string} */ id, /** @type {string} */ label, /** @type {string} */ url) =>
        button(
          id,
          label,
          (_e, cx) => {
            cx.stop_propagation();
            cx.open_url(url);
          },
          { size: "sm", icon: "external-link" },
        );
      return note(
        `Failed in ${d.stage.name}`,
        v_flex()
          .gap(2)
          .child([duration(d.stage.ms), total].filter(Boolean).join(" · "))
          .children(shown.map((x, i) => line(`× ${x.name}`).id(`pr-fail-${i}`).tooltip(`${x.file} › ${x.name}`)))
          .when(tests.length > shown.length, (el) =>
            el.child(
              div()
                .text_color(t.dim)
                .child(`+${tests.length - shown.length} more`),
            ),
          )
          .when(!tests.length, (el) => el.children(tail.slice(-6).map(line)))
          .child(
            h_flex()
              .mt(6)
              .gap(8)
              .child(
                button(
                  "pr-fix",
                  "Fix with agent",
                  (_e, cx) => {
                    cx.stop_propagation();
                    this.fix(pr, d, cx);
                  },
                  { size: "sm", kind: "primary" },
                ),
              )
              .child(open("pr-log", "Log", d.log))
              .child(open("pr-build", "Build", pr.build.url)),
          ),
      );
    }

    /** Hands the failed build to the checkout's agent. @param {PrSummary} pr @param {FailureEntry["data"]} d @param {Cx} cx */
    fix(pr, d, cx) {
      const text = fixMessage({ key: pr.task, branch: pr.from, url: pr.build.url, stage: d.stage, failure: d.failure });
      cx.spawn(async (cx) => {
        try {
          notify(sentNote(await sendToAgent(this.checkout()?.root, text, cx), "the failed build"));
        } catch (e) {
          notify({ title: "Couldn’t send to the agent", body: String(/** @type {Error} */ (e)?.message ?? e), level: "error" });
        }
      });
    }

    // The Loop tab: the task's threads, the new replies first; a click opens the thread and counts it read.
    /** @param {Theme} t @param {string} key @returns {El[]} */
    loopRows(t, key) {
      const data = shared(LOOP_KEY)?.[key],
        /** @type {LoopThread[]} */
        threads = data?.threads ?? [];
      /** @param {(cx: Cx) => Promise<unknown>} fn @returns {Handler} */
      const act = (fn) => (_e, cx) => {
        cx.stop_propagation();
        cx.spawn(async (cx) => {
          try {
            await fn(cx);
          } catch (e) {
            notify({ title: "Loop", body: String(/** @type {Error} */ (e)?.message ?? e), level: "error" });
          }
          run("bitbucket-pr.loop");
        });
      };
      const rows = threads.map((th) => {
        const sub = [th.where, { key: "by key", jira: "from Jira", added: "added" }[th.from]].filter(Boolean).join(" · ");
        return row2(`pr-loop-${th.root}`, {
          lead: icon("message-square", { color: th.unread ? t.accent : t.muted }),
          title: th.last ? `${th.names?.[th.last.user] ?? ""}: ${th.last.text}` : th.title,
          subtitle: sub || "Loop",
          onClick: act(async () => {
            this.openUrl(th.url);
            await markRead(key, th.root, th.at);
          }),
          trailing: h_flex()
            .gap(2)
            .items_center()
            .child(
              th.unread
                ? pill(`${th.unread} new`, "accent")
                : div()
                    .text_size(TEXT.meta)
                    .text_color(t.dim)
                    .child(`${th.replies} repl${th.replies === 1 ? "y" : "ies"}`),
            )
            .when(th.unread > 0, (el) =>
              el
                .child(
                  iconButton(
                    `pr-loop-agent-${th.root}`,
                    "bot",
                    "Give the new replies to the agent",
                    act(async (cx) => {
                      const text = agentMessage({ key, url: th.url, where: th.where, posts: th.fresh, name: (u) => th.names?.[u] ?? "?" });
                      notify(sentNote(await sendToAgent(this.checkout()?.root, text, cx), "the new replies"));
                      await markRead(key, th.root, th.at);
                    }),
                  ),
                )
                .child(
                  iconButton(
                    `pr-loop-read-${th.root}`,
                    "check",
                    "Mark read",
                    act(() => markRead(key, th.root, th.at)),
                  ),
                ),
            )
            .child(
              iconButton(
                `pr-loop-hide-${th.root}`,
                "x",
                "Not about this task: hide",
                act(() => hideThread(key, th.root)),
              ),
            ),
        }).mx(-8);
      });
      if (!rows.length) rows.push(data ? empty({ icon: "message-square", title: `No threads mention ${key}` }) : loading("Looking in Loop…"));
      return [div().h(8), ...rows, ...this.task.addLinkRows(t, key, "+ Link a thread")];
    }

    /** @param {string} url */
    openUrl(url) {
      exec("open", [url]).catch(() => {});
    }

    /** The checkout's line: branch, how far from the target, changes, its agent. @param {Theme} t @returns {El} */
    strip(t) {
      const loc = location(),
        w = loc.cwd && !loc.on ? this.checkouts.get(loc.cwd)?.data : null;
      if (w === undefined)
        return h_flex()
          .h(HEIGHT.badge)
          .gap(6)
          .items_center()
          .text_size(TEXT.body)
          .text_color(t.dim)
          .child(icon("loader-circle", { color: t.dim }).spin(900))
          .child("Reading the checkout…");
      if (!w) return div().h(HEIGHT.badge);
      const agent = agentIn(w.root, { source: gitSource()?.pane });
      const name = agent ? (appOf(agent.app)?.id ?? agent.app ?? "agent") : "no agent";
      const far = [w.ahead && `↑${w.ahead}`, w.behind && `↓${w.behind}`].filter(Boolean).join(" ");
      return h_flex()
        .gap(8)
        .items_center()
        .text_size(TEXT.body)
        .text_color(t.muted)
        .child(tag(w.branch, { mono: true, icon: "git-branch", maxWidth: 320 }))
        .child(
          div()
            .id("pr-strip-base")
            .flex_none()
            .tooltip(`against ${w.base}`)
            .child([far || `even with ${w.base}`, w.changed ? `${w.changed} changed` : "clean"].join(" · ")),
        )
        .child(div().flex_1())
        .child(
          h_flex()
            .flex_none()
            .gap(6)
            .items_center()
            .child(dot(["working", "blocked", "done"].includes(agent?.status) ? agent.status : "idle"))
            .child(agent ? `${name} ${agent.status}` : name),
        );
    }

    /** The panel's PR, Task and Loop tabs. @param {Theme} t @returns {El[]} */
    main(t) {
      const r = this.result;
      const pr = r?.kind === "pr" ? r.pr : null,
        key = pr ? pr.task : r?.kind === "none" ? r.task : null;
      const actions = h_flex()
        .flex_none()
        .gap(2)
        .items_center()
        .child(iconButton("pr-settings", "settings", "Settings", (_e, cx) => this.openSettings(cx)))
        .child(
          iconButton(
            "pr-refresh",
            "refresh-cw",
            this.loading ? "Refreshing…" : "Refresh",
            (_e, cx) => {
              this.bot?.stale();
              this.task.stale();
              this.askRefresh();
              this.loadCheckout(cx, true);
              run("bitbucket-pr.loop");
            },
            { busy: this.loading },
          ),
        );
      if (!r) return [this.header("Task", [actions]), this.skeleton()];
      if (!pr && r.kind !== "none") return [this.header("Task", [actions]), this.empty(t, r)];
      if (!key) {
        const top = v_flex()
          .flex_none()
          .px(14)
          .pt(10)
          .pb(10)
          .gap(6)
          .border_b_1()
          .border_color(t.border)
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .child(
                div()
                  .flex_1()
                  .text_color(t.muted)
                  .child(`No task key in branch ${pr?.from ?? (r.kind === "none" ? r.branch : undefined)}`),
              )
              .child(actions),
          )
          .child(this.strip(t));
        return [top, ...this.scroll("pr-task", pr ? this.prTab(t, pr) : [this.noPr(t, r, key)])];
      }
      const loop = shared(LOOP_KEY)?.[key],
        unread = loop?.unread ?? 0;
      const tab = this.tabOf(key);
      const top = v_flex()
        .flex_none()
        .px(14)
        .pt(10)
        .gap(6)
        .border_b_1()
        .border_color(t.border)
        .child(this.task.head(t, this.ui.tones, key))
        .child(this.strip(t))
        .child(
          h_flex()
            .items_end()
            .child(
              tabs(
                "pr-tab",
                [
                  { value: "task", label: "Task" },
                  { value: "pr", label: "PR", dot: pr ? (TONE[pr.build?.state === "FAILED" ? "bad" : pr.tone] ?? "idle") : undefined },
                  { value: "loop", label: "Loop", count: unread > 0 ? unread : undefined },
                ],
                tab,
                (value, cx) => {
                  this.setTab(key, value);
                  cx.notify();
                },
              ).border_color(tint(t.border, 0)),
            )
            .child(div().flex_1())
            .child(div().pb(4).child(actions)),
        );
      const body = tab === "pr" ? (pr ? this.prTab(t, pr) : [this.noPr(t, r, key)]) : tab === "loop" ? this.loopRows(t, key) : this.taskTab(t, key);
      return [top, ...this.scroll(`pr-tab-${tab}`, body)];
    }

    /** @param {string} key @returns {string} */
    tabOf(key) {
      return this.tabs?.[key] ?? localStorage.getItem(`task.tab.${key}`) ?? "task";
    }

    /** @param {string} key @param {string} value */
    setTab(key, value) {
      (this.tabs ??= {})[key] = value;
      localStorage.setItem(`task.tab.${key}`, value);
    }

    /** @param {Theme} t @param {string} key @returns {El[]} */
    taskTab(t, key) {
      const { tones } = this.ui,
        chain = this.task.chainRows(t, key);
      return [
        ...(chain.length ? [this.section(t, "Chain", null, chain).mt(10)] : []),
        this.section(t, "Docs", null, this.task.docsRows(t, key)).when(!chain.length, (/** @type {El} */ el) => el.mt(10)),
        this.section(t, "Fields", null, this.task.fieldRows(t, tones, key)),
      ];
    }

    /** @param {Theme} t @param {PrResult} r @param {string | null} key @returns {El} */
    noPr(t, r, key) {
      return callout("pr-none", {
        tone: "info",
        icon: "git-pull-request",
        title: "No pull request for this branch",
        action: key && r.kind === "none" && r.createUrl ? { label: "Create", onClick: (_e, cx) => cx.open_url(r.createUrl) } : undefined,
      }).mt(10);
    }

    // The PR tab: what it is, a failed build's reason, then all its details.
    /** @param {Theme} t @param {PrSummary} pr @returns {El[]} */
    prTab(t, pr) {
      return [
        h_flex()
          .mt(10)
          .gap(8)
          .items_center()
          .child(pill(pr.draft ? "Draft" : "Open", pr.draft ? "idle" : "done"))
          .child(div().flex_none().font_semibold().child(`#${pr.id}`))
          .child(div().id("pr-title").flex_1().min_w(0).truncate().text_color(t.muted).tooltip(pr.title).child(pr.title))
          .child(copyButton("pr-copy", pr.url, { tip: "Copy link", size: "md" }))
          .child(iconButton("pr-open", "external-link", "Open in Bitbucket", (_e, cx) => cx.open_url(pr.url))),
        ...(pr.build?.state === "FAILED" ? [this.failureBlock(t, pr)] : []),
        ...this.prDetails(t, pr),
      ];
    }

    /** @param {string} id @param {El[]} children @returns {El[]} */
    scroll(id, children) {
      return [
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id(id)
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .px(16)
              .pt(10)
              .pb(16)
              .children(children.map((/** @type {El} */ c) => c.flex_shrink_0())),
          )
          .child(Scrollbar.vertical(id).absolute().inset_0()),
      ];
    }

    /** @param {Theme} t @param {string} title @param {string | null} aside @param {El[]} rows @returns {El} */
    section(t, title, aside, rows) {
      return v_flex()
        .mt(18)
        .gap(2)
        .child(section(`pr-sec-${title}`, title, { action: aside ? div().text_size(TEXT.meta).child(aside.toUpperCase()) : null }).mb(2))
        .children(rows);
    }

    // Two lines (what, then its detail), its edge in line with the section titles.
    /**
     * @param {string} id @param {El} lead @param {string} title @param {string | null} sub @param {El} right
     * @param {Handler | null} [onClick]
     * @returns {El}
     */
    row(id, lead, title, sub, right, onClick) {
      return row2(id, { lead, title, subtitle: sub ?? undefined, trailing: right, onClick: onClick ?? undefined }).mx(-8);
    }

    /** @param {Theme} t @param {PrSummary} pr @returns {El[]} */
    prDetails(t, pr) {
      const { tones } = this.ui;
      const build = pr.build && (BUILD[pr.build.state] ?? { label: pr.build.state, tone: null, icon: "circle-dashed" });
      const approved = pr.reviewers.filter((r) => r.status === "APPROVED").length;
      /** @type {StatusText} */
      const status = (tone, text, link) =>
        h_flex()
          .gap(6)
          .items_center()
          .text_size(TEXT.body)
          .text_color(tone ? tones[tone] : t.muted)
          .child(text)
          .when(Boolean(link), (el) => el.child(icon("external-link", { size: ICON.sm, color: t.muted })));
      /** @type {Mark} */
      const mark = (tone, name) => icon(name, { size: ICON.lg, color: tone ? tones[tone] : t.dim }).when(name === "loader-circle", (el) => el.spin(900));
      /** @param {number} value @param {string} label @param {Verdict | null} [tone] */
      const stat = (value, label, tone) =>
        v_flex()
          .flex_1()
          .px(10)
          .py(9)
          .rounded(RADIUS.menu)
          .bg(t.raised)
          .child(
            div()
              .text_size(TEXT.title)
              .font_semibold()
              .text_color(tone ? tones[tone] : t.foreground)
              .child(String(value)),
          )
          .child(div().text_size(TEXT.meta).text_color(t.muted).child(label));

      const content = [
        h_flex()
          .mt(10)
          .gap(6)
          .items_center()
          .font_family(mono())
          .text_size(TEXT.body)
          .text_color(t.muted)
          .child(tag(pr.from, { mono: true, maxWidth: 260 }))
          .child("→")
          .child(tag(pr.to, { mono: true, maxWidth: 200 }))
          .child(div().flex_1())
          .child(
            div()
              .font_family(String(settings().ui_font ?? "Geist"))
              .child(`updated ${ago(pr.updated)}`),
          ),
      ];
      if (pr.blockers.length) {
        content.push(
          callout("pr-blocked", {
            tone: pr.tone === "bad" ? "bad" : "warn",
            title: "Merge blocked",
            body: v_flex()
              .gap(2)
              .children(pr.blockers.map((b) => div().whitespace_normal().child(b))),
          }).mt(14),
        );
      }
      if (pr.threads) content.push(this.threadsSection(t, pr));
      content.push(
        h_flex()
          .mt(14)
          .child(
            button("pr-review", "Review changes", () => openReview(pr, null), { icon: "file-diff" })
              .flex_1()
              .justify_center(),
          ),
      );
      content.push(
        this.section(t, "Checks", null, [
          build
            ? this.row(
                "pr-build",
                mark(build.tone, build.icon),
                "Build",
                pr.build.name,
                status(build.tone, build.label, pr.build.url),
                pr.build.url ? (_e, cx) => cx.open_url(pr.build.url) : null,
              )
            : this.row(
                "pr-build",
                mark(null, "circle-dashed"),
                "Build",
                pr.buildUnknown ? "Couldn’t load build status" : "No builds reported",
                status(null, pr.buildUnknown ? "Unknown" : "—"),
              ),
          pr.mergeUnknown
            ? this.row("pr-merge", mark(null, "circle-dashed"), "Merge", "Couldn’t load merge status", status(null, "Unknown"))
            : this.row(
                "pr-merge",
                mark(pr.conflicted ? "bad" : pr.vetoed ? "warn" : "ok", pr.conflicted || pr.vetoed ? "x" : "check"),
                "Merge",
                pr.conflicted ? `Conflicts with ${pr.to}` : pr.vetoed ? "Blocked by merge checks" : `No conflicts with ${pr.to}`,
                status(pr.conflicted ? "bad" : pr.vetoed ? "warn" : "ok", pr.conflicted ? "Conflicted" : pr.vetoed ? "Blocked" : "Clean"),
              ),
          ...this.botRows(t, pr, mark, status),
        ]),
      );
      if (pr.reviewers.length) {
        content.push(
          this.section(
            t,
            "Reviewers",
            `${approved} of ${pr.reviewers.length} approved`,
            pr.reviewers.map((r, i) => {
              const review = REVIEW[r.status] ?? { label: r.status, tone: null };
              return this.row(`pr-reviewer-${i}`, reviewer(r.name, review.tone), r.name, null, status(review.tone, review.label));
            }),
          ),
        );
      }
      content.push(
        this.section(t, "Activity", null, [
          h_flex()
            .gap(8)
            .child(stat(pr.comments, pr.comments === 1 ? "comment" : "comments"))
            .child(stat(pr.openTasks, pr.openTasks === 1 ? "open task" : "open tasks", pr.openTasks ? "warn" : null)),
        ]),
      );
      if (pr.author) {
        content.push(h_flex().mt(18).justify_between().text_size(TEXT.body).child(div().text_color(t.muted).child("Author")).child(pr.author));
      }
      return content;
    }

    // The company's AI reviewer: its last verdict, and a start that is confirmed first.
    /** @param {Theme} t @param {PrSummary} pr @param {Mark} mark @param {StatusText} status @returns {El[]} */
    botRows(t, pr, mark, status) {
      const e = this.bot?.entry(pr);
      if (!e) return [];
      const s = e.data ? botState(e, Date.now()) : null,
        waits = !s && !e.error;
      const sub = e.error ?? (waits ? "Looking in Jenkins…" : `code_review_bot${s?.at ? ` · ${ago(s.at)}` : ""}`);
      /** @param {string} id @param {string} text @param {(cx: Cx) => void} onClick @param {boolean} [primary] */
      const small = (id, text, onClick, primary) =>
        button(
          id,
          text,
          (_e, cx) => {
            cx.stop_propagation();
            onClick(cx);
          },
          { size: "sm", kind: primary ? "primary" : "secondary" },
        );
      const right = h_flex()
        .gap(10)
        .items_center()
        .flex_none()
        .when(Boolean(s), (el) => el.child(status(s.tone, s.label, s.url)))
        .when(Boolean(s) && !s.busy && !e.confirm, (el) =>
          el.child(
            e.sending
              ? div().text_size(TEXT.body).text_color(t.muted).child("Starting…")
              : small("pr-bot-run", s.at ? "Run again" : "Run", (cx) => {
                  e.confirm = true;
                  cx.notify();
                }),
          ),
        );
      const rows = [
        this.row(
          "pr-bot",
          mark(e.error ? "bad" : s?.tone, e.error ? "x" : (s?.icon ?? "loader-circle")),
          "AI review",
          sub,
          right,
          s?.url ? (_e, cx) => cx.open_url(s.url) : null,
        ),
      ];
      if (e.confirm) {
        const red = pr.build?.state !== "SUCCESSFUL";
        rows.push(
          callout("pr-bot-confirm", {
            tone: red ? "warn" : "info",
            title: "Run the AI review?",
            body: v_flex()
              .gap(8)
              .child(`The bot will comment in PR #${pr.id}, everyone sees it. If it rejects the changes, ${e.key} moves to Reopened.`)
              .when(red, (el) => el.child(div().text_color(tone("working")).child("The build hasn’t passed yet.")))
              .child(
                h_flex()
                  .gap(8)
                  .justify_end()
                  .child(
                    small("pr-bot-cancel", "Cancel", (cx) => {
                      e.confirm = false;
                      cx.notify();
                    }),
                  )
                  .child(small("pr-bot-go", "Run AI review", (cx) => this.bot.run(e, cx), true)),
              ),
          }).mt(4),
        );
      }
      return rows;
    }

    /** @param {Theme} t @param {PrSummary} pr @returns {El} */
    threadsSection(t, pr) {
      const open = pr.threads.filter(countsAsOpen);
      const resolved = pr.threads.filter((th) => th.resolved).length;
      const shown = open.slice(0, 5);
      const where = (/** @type {PrThread} */ th) => (th.path ? `${th.path.split("/").slice(-2).join("/")}${th.line ? `:${th.line}` : ""}` : "General");
      const rows = shown.map((th) =>
        row2(`pr-thread-${th.id}`, {
          lead: avatar(th.author),
          title: th.text.split("\n")[0],
          subtitle: div().font_family(mono()).child(where(th)),
          trailing:
            th.replies.length > 0
              ? div()
                  .text_size(TEXT.meta)
                  .text_color(t.dim)
                  .child(`${th.replies.length} repl${th.replies.length === 1 ? "y" : "ies"}`)
              : null,
          onClick: () => openReview(pr, th),
        }).mx(-8),
      );
      if (open.length > shown.length) {
        rows.push(
          div()
            .self_start()
            .child(button("pr-thread-more", `+${open.length - shown.length} more`, () => openReview(pr, null), { kind: "ghost", size: "sm" })),
        );
      }
      if (!open.length)
        rows.push(
          div()
            .text_color(t.dim)
            .child(resolved ? `All ${resolved} threads resolved` : "No threads yet"),
        );
      if (pr.drafts) {
        rows.push(
          callout("pr-drafts", {
            tone: "warn",
            icon: "pencil",
            title: `${pr.drafts} pending in your review`,
            action: { label: "Continue", onClick: () => openReview(pr, null) },
          }).mt(6),
        );
      }
      return this.section(t, "Threads", open.length ? `${open.length} unresolved` : null, rows);
    }

    /** Why there is no PR to show. @param {Theme} t @param {PrResult} r @returns {El} */
    empty(t, r) {
      const { server } = config();
      /** @type {Handler} */
      const open = (_e, cx) => this.openSettings(cx);
      const none = r.kind === "none" ? r : null;
      /** @type {Record<string, { title: string, text: string, action?: El, failed?: boolean }>} */
      const states = {
        none: {
          title: "No open pull request",
          text: `Branch ${none?.branch} in ${none?.repo} has no open pull request.`,
          action: button("pr-create", "Create in Bitbucket", (_e, cx) => cx.open_url(none?.createUrl), { icon: "external-link" }),
        },
        disconnected: {
          title: "Connect Bitbucket",
          text: "Add an HTTP access token to see pull requests for your branches.",
          action: button("pr-connect", "Open settings", open, { kind: "primary" }),
        },
        unauthorized: {
          failed: true,
          title: "Token rejected",
          text: "Bitbucket answered 401. The token may have expired or been revoked.",
          action: button("pr-connect", "Open settings", open, { kind: "primary" }),
        },
        "not-bitbucket": {
          title: "Not a Bitbucket repository",
          text: `origin is not on ${hostOf(server)}` + (r.kind === "not-bitbucket" && r.remote ? ` · ${r.remote}` : ""),
          action: button("pr-connect", "Open settings", open),
        },
        detached: { title: "No branch", text: "HEAD is detached: check out a branch to see its pull request." },
        "no-folder": { title: "No folder", text: "This space has no folder to look in." },
      };
      const s = states[r.kind];
      return v_flex()
        .flex_1()
        .min_h(0)
        .justify_center()
        .p(24)
        .child(
          !s
            ? failure("Can’t reach Bitbucket", { text: r.kind === "error" ? r.message : "", retry: () => this.askRefresh(), retryLabel: "Retry" })
            : empty({
                icon: s.failed ? "circle-alert" : "git-pull-request",
                tone: s.failed ? this.ui.tones.bad : undefined,
                title: s.title,
                text: s.text,
                action: s.action,
              }),
        );
    }

    /** @returns {El} */
    skeleton() {
      return v_flex()
        .flex_1()
        .px(16)
        .pt(14)
        .gap(8)
        .child(skeleton({ width: "40%" }))
        .child(skeleton({ width: "85%", height: TEXT.prose }))
        .child(skeleton({ width: "60%", height: TEXT.prose }))
        .child(skeleton({ width: "45%" }))
        .child(skeleton({ height: HEIGHT.md }).mt(14))
        .child(skeleton({ height: HEIGHT.md }));
    }

    /** @param {Theme} t @returns {El[]} */
    settings(t) {
      const { interval } = config();
      const label = (/** @type {string} */ text) => section(`pr-label-${text}`, text).mt(12).mb(2);
      const input = (/** @type {string} */ id, /** @type {import("gpui-base").InputState} */ state, /** @type {boolean} */ monospace) =>
        field(id, Input.new(state).w_full().text_color(t.foreground), { monospace });
      const hint = (/** @type {string} */ text) => div().mt(8).text_size(TEXT.meta).line_height("17px").text_color(t.muted).whitespace_normal().child(text);
      const note = this.note;
      const content = [
        label("Bitbucket server").mt(4),
        input("pr-server", this.serverInput, true),
        label("Jira server"),
        input("pr-jira", this.jiraInput, true),
        label("AI review script"),
        input("pr-bot", this.botInput, true),
        label("HTTP access token"),
        input("pr-token", this.tokenInput, false),
        hint(
          this.hasToken
            ? "A token is saved in Keychain. Paste a new one to replace it, or press Check & save to test it."
            : "Bitbucket → Profile → Manage account → HTTP access tokens. Read access is enough.",
        ),
        h_flex()
          .mt(16)
          .child(
            button("pr-save", this.saving ? "Checking…" : "Check & save", (_e, cx) => this.saveSettings(cx), { kind: "primary", disabled: this.saving })
              .flex_1()
              .justify_center(),
          ),
      ];
      if (note) {
        content.push(
          callout("pr-note", { tone: note.tone === "ok" ? "good" : note.tone === "bad" ? "bad" : "info", title: note.text, body: note.detail }).mt(14),
        );
      }
      content.push(
        label("Jenkins (build.twiket.com)"),
        input("pr-jenkins-token", this.jenkinsInput, false),
        hint("user:API token, stored in Keychain. Shows why a build failed. Saved with Check & save."),
      );
      content.push(label("Task fields"), ...this.task.settingsRows(t));
      content.push(
        this.section(t, "Refresh", null, [
          h_flex()
            .gap(10)
            .items_center()
            .child(div().flex_1().child("Poll every"))
            .child(
              select(
                "pr-interval",
                `${interval} s`,
                () =>
                  openMenu(
                    "pr-interval",
                    INTERVALS.map((n) => ({ label: `${n} s`, checked: n === interval, onSelect: () => saveConfig({ interval: n }) })),
                    { placement: "below-end", width: 140 },
                  ),
                { popover: "pr-interval" },
              ).w(120),
            ),
        ]),
      );
      if (this.hasToken) {
        content.push(
          h_flex()
            .mt(18)
            .child(
              button("pr-disconnect", "Disconnect", (_e, cx) => this.disconnect(cx), { kind: "danger" })
                .flex_1()
                .justify_center(),
            ),
        );
      }
      return [
        this.header("Bitbucket settings", [], (_e, cx) => {
          this.screen = "pr";
          cx.notify();
        }),
        ...this.scroll("pr-settings", content),
      ];
    }
  },
);
