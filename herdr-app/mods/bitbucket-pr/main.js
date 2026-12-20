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
import { ICON, RADIUS, TEXT, mono, tint, colors } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { button, count, empty, failure, field, iconButton, loading, pill, section, select, tabs } from "./lib/ui/controls.js";
import { TaskBlock } from "./task.js";
import { ReviewBot, botState, DEFAULT_SCRIPT } from "./review-bot.js";
import { gitSource, sideShown } from "./lib/panels/panels.js";
import { checkoutOf } from "./lib/worktrees/worktrees-git.js";
import { agentIn, appOf } from "./lib/agents/providers.js";
import { saveServices, services } from "./lib/config/workbench.js";
import { gitLine } from "./lib/clients/git.js";
const INTERVALS = [30, 60, 120, 300];
// Shared between the headless poller (always in the layout) and the panel; setShared re-renders both.
const KEY = {
  view: "bitbucket-pr.view",
  ask: "bitbucket-pr.ask",
  token: "bitbucket-pr.token-version",
  settings: "bitbucket-pr.open-settings",
  goto: "bitbucket-pr.review-goto",
  summary: (space) => `bitbucket-pr.${space}`,
};

// Shared state, not per-copy storage: the poller and the panel have different props.
// The services' settings live in workbench.json (lib/config/workbench.js); saving publishes them to every copy.
const config = () => services();
const jiraUrl = (key) => `${config().jira.replace(/\/+$/, "")}/browse/${key}`;
const saveConfig = (next) => saveServices(next).catch((e) => notify({ title: "Settings not saved", body: String(e?.message ?? e), level: "error" }));
const setIfChanged = (key, value) => {
  if (JSON.stringify(shared(key) ?? null) !== JSON.stringify(value ?? null)) setShared(key, value);
};

// The repo is a terminal's folder: the focused pane's, or — when a mod pane (the review) has focus —
// the first terminal in the tab. The space's own folder is only a last resort: it is where the space
// was opened, not necessarily the checkout its terminals work in.
function location() {
  const space = spaces().find((s) => s.active),
    f = focused();
  const tab = space?.tabs.find((tb) => tb.active)?.id;
  const pane = (f?.pane && panes().find((p) => p.pane === f.pane && p.cwd)) ?? panes().find((p) => p.tab === tab && p.cwd) ?? null;
  return { space: space?.id ?? null, on: space?.machine ?? null, branch: pane?.branch ?? null, cwd: pane?.cwd || f?.cwd || space?.folder || null };
}
// cwd is left out: a cd inside the same checkout needs no refetch.
const repoKey = (loc) => `${loc.space}|${loc.on}|${loc.branch}`;
const sameRepoView = (a, b) => Boolean(a && b) && a.space === b.space && a.on === b.on && a.branch === b.branch;

function ago(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

const initials = (name) =>
  name
    .split(/[\s.@_-]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join("");
const hash = (text) => [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

const REVIEW = {
  APPROVED: { label: "Approved", tone: "ok" },
  NEEDS_WORK: { label: "Needs work", tone: "warn" },
  UNAPPROVED: { label: "Not reviewed", tone: null },
};
const BUILD = {
  SUCCESSFUL: { label: "Passed", tone: "ok", icon: "check" },
  FAILED: { label: "Failed", tone: "bad", icon: "x" },
  INPROGRESS: { label: "Running", tone: "warn", icon: "loader-circle" },
};

export function avatar(t, name, tone, tones, size = 22) {
  const palette = [t.ansi6, t.ansi3, t.ansi5, t.ansi4, t.ansi2];
  return div()
    .size(size)
    .flex_none()
    .relative()
    .rounded_full()
    .flex()
    .items_center()
    .justify_center()
    .bg(palette[hash(name) % palette.length])
    .text_color(t.background)
    .text_size(Math.round(size * 0.45))
    .font_semibold()
    .child(initials(name))
    .when(Boolean(tone), (el) => el.child(div().absolute().right(-3).bottom(-3).size(11).rounded_full().border_2().border_color(t.background).bg(tones[tone])));
}

// The review opens as a window over the workspace, one per tab (its key): minimizing closes it and
// leaves the tab as it was; opening it again restores the file and filters it showed.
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
  constructor(cx) {
    this.loc = null;
    this.cache = new Map();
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
          const key = r?.kind === "pr" ? r.pr.task : r?.task;
          if (key) this.loop.run(cx, key);
        }
        if (command === "review") {
          const pr = shared(KEY.view)?.result?.pr;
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
    this.told = null;
    this.loop = new LoopWatch(cx);
    cx.timer.after(8000, (cx) => this.watchBuilds(cx));
    cx.timer.every(60000, (cx) => this.watchBuilds(cx));
  }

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
  async tellBuild(n) {
    const name = n.task ?? n.branch,
      pane = panes().find((p) => p.branch === n.branch && p.terminal);
    const action = pane ? { name: "pane.focus", args: { pane: pane.pane } } : undefined;
    if (n.state === "SUCCESSFUL") return notify({ title: `${name} built`, body: n.name, level: "success", action });
    let body = n.name;
    const f = await failureOf(n.url).catch(() => null);
    if (f)
      body = [`Failed in ${f.stage.name}`, f.failure.total ?? (f.failure.tests.length ? `${f.failure.tests.length} tests` : null)].filter(Boolean).join(" · ");
    notify({ title: `${name} build failed`, body, level: "error", action });
  }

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
      let result;
      try {
        const { server } = config();
        const token = await readToken(server);
        if (!token) result = { kind: "disconnected" };
        else if (!loc.cwd) result = { kind: "no-folder" };
        else result = await loadPullRequest({ server, token, cwd: loc.cwd, on: loc.on, branch: loc.branch });
      } catch (e) {
        result = { kind: "error", message: String(e?.message ?? e) };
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
            : { bb, task: result.task ?? null },
        );
      }
    });
  }
}

export default withKit(
  "bitbucket-pr",
  class BitbucketPr extends View {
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
      this.settingsSeen = shared(KEY.settings);
      // Opened by the palette's settings command just now: this copy did not exist yet when it was asked.
      if (Date.now() - (this.settingsSeen ?? 0) < 3000) this.screen = "settings";
      this.note = null;
      this.saving = false;
      this.copied = false;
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
        pr: () => shared(KEY.view)?.result?.pr?.id,
        editing: () => this.screen === "settings" && sideShown() === "pr",
        why: async (key) => (this.bot?.found.get(this.bot.path()) ? this.bot.call(["why", key]) : null),
        changed: (cx) => cx.notify(),
      });
      this.checkouts = new Map(); // cwd -> { data: facts | null (not a checkout) | undefined (loading), to, at, loading }
      this.failures = new Map(); // build url -> { loading, data, error }
      this.jenkinsInput = InputState.new({ placeholder: "user:token" });
      this.jenkinsInput.set_masked(true);
      if (!checking())
        cx.timer.every(5000, (cx) => {
          this.loadCheckout(cx);
          this.loadFailure(cx);
        });
    }

    askRefresh() {
      setShared(KEY.ask, Date.now());
    }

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
          this.note = { tone: "bad", text: "Couldn’t check the token", detail: String(e?.message ?? e) };
        }
        this.saving = false;
        cx.notify();
      });
    }

    async connect(server, typed) {
      const token = typed || (await readToken(server));
      if (!token) return { tone: "bad", text: "Paste an HTTP access token" };
      let name;
      try {
        name = await whoAmI(server, token);
      } catch (e) {
        return e?.status === 401
          ? { tone: "bad", text: "Bitbucket rejected the token (401)" }
          : { tone: "bad", text: "Can’t reach Bitbucket", detail: String(e?.message ?? e) };
      }
      try {
        if (typed) await saveToken(server, token);
      } catch (e) {
        return { tone: "bad", text: "Couldn’t save the token to Keychain", detail: String(e?.message ?? e) };
      }
      saveConfig({ server });
      this.tokenInput.set_value("");
      setShared(KEY.token, Date.now());
      return { tone: "ok", text: name ? `Connected as ${name}` : "Connected", detail: "Token is stored in macOS Keychain" };
    }

    disconnect(cx) {
      cx.spawn(async (cx) => {
        try {
          await deleteToken(config().server);
          this.note = { tone: null, text: "Token removed from Keychain" };
        } catch (e) {
          this.note = { tone: "bad", text: "Couldn’t remove the token", detail: String(e?.message ?? e) };
        }
        cx.notify();
      });
    }

    setNote(tone, text, cx) {
      this.note = { tone, text };
      cx.notify();
    }

    openSettings(cx) {
      this.screen = "settings";
      this.note = null;
      this.serverInput.set_value(config().server);
      this.jiraInput.set_value(config().jira);
      this.botInput.set_value(config().reviewBot);
      cx.notify();
    }

    copy(url, cx) {
      cx.write_to_clipboard(url);
      this.copied = true;
      cx.timer.after(1500, (cx) => {
        this.copied = false;
        cx.notify();
      });
      cx.notify();
    }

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
      const tones = { ok: t.ansi2, bad: t.ansi1, warn: t.ansi3 };
      this.ui = { t, tones };
      return v_flex()
        .id("bitbucket-pr")
        .size_full()
        .min_h(0)
        .overflow_hidden()
        .text_color(t.foreground)
        .text_size(TEXT.body)
        .children(this.screen === "settings" ? this.settings(t) : this.main(t));
    }

    header(t, title, actions, back) {
      return h_flex()
        .h(32)
        .flex_none()
        .px(back ? 8 : 14)
        .gap(6)
        .items_center()
        .text_size(TEXT.body)
        .when(Boolean(back), (el) => el.child(iconButton("pr-back", "arrow-left", "Back", back)))
        .when(!back, (el) => el.child(icon("clipboard-check", { color: t.muted })))
        .child(div().font_medium().child(title))
        .child(div().flex_1())
        .children(actions);
    }

    // The checkout the panel is about: its branch, how far from the PR's target (or origin's default), changes.
    // Kept per folder, so a tab never shows another folder's line; the target only from this place's own PR.
    loadCheckout(cx, force = false) {
      if (window()?.visible === false || sideShown() !== "pr") return;
      const loc = location();
      if (!loc.cwd || loc.on) return;
      const view = /** @type {any} */ (shared(KEY.view)),
        pr = view?.key === repoKey(loc) && view.result?.kind === "pr" ? view.result.pr : null,
        to = pr?.to ?? null,
        kept = this.checkouts.get(loc.cwd);
      if (kept?.loading) return;
      if (!force && kept && kept.to === to && Date.now() - kept.at < 30000) return;
      const entry = { data: kept && kept.to === to ? kept.data : undefined, to, at: Date.now(), loading: true };
      this.checkouts.set(loc.cwd, entry);
      cx.spawn(async (cx) => {
        try {
          const c = await checkoutOf(loc.cwd);
          if (!c) {
            entry.data = null;
            return;
          }
          const git = (args) => gitLine(args, { cwd: c.root });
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

    // This folder's checkout facts, or null while they load or when it isn't one.
    checkout() {
      const cwd = location().cwd;
      return (cwd && this.checkouts.get(cwd)?.data) ?? null;
    }

    loadFailure(cx, force = false) {
      const pr = this.result?.kind === "pr" ? this.result.pr : null,
        url = pr?.build?.state === "FAILED" ? pr.build.url : null;
      if (!url || sideShown() !== "pr" || (!force && this.failures.has(url))) return;
      const f = { loading: true };
      this.failures.set(url, f);
      cx.spawn(async (cx) => {
        try {
          f.data = await failureOf(url);
        } catch (e) {
          f.error = e;
        }
        f.loading = false;
        cx.notify();
      });
    }

    // Under a failed build: where it broke, what failed, and the fix handed to the agent.
    failureBlock(t, pr) {
      const f = this.failures.get(pr.build.url),
        bad = t.ansi1,
        stop = (_e, cx) => cx.stop_propagation();
      const box = v_flex()
        .id("pr-fail")
        .mt(8)
        .px(10)
        .py(8)
        .gap(4)
        .rounded(RADIUS.menu)
        .bg(tint(bad, 0.09))
        .border_1()
        .border_color(tint(bad, 0.28))
        .line_height("17px")
        .on_click(stop);
      if (!f || f.loading) return box.child(div().text_color(t.muted).child("Looking at Jenkins…"));
      if (f.error)
        return box
          .child(
            div()
              .whitespace_normal()
              .text_color(t.muted)
              .child(String(f.error.message ?? f.error)),
          )
          .when(f.error.status === 401 || f.error.status === 403, (el) =>
            el.child(
              h_flex()
                .mt(4)
                .child(button("pr-jenkins", "Open settings", (_e, cx) => this.openSettings(cx), { size: "sm" })),
            ),
          );
      const d = f.data;
      if (!d) return box.child(div().text_color(t.muted).child("Jenkins shows no failed stage"));
      const { tests, total, tail } = d.failure,
        shown = tests.slice(0, 5);
      return box
        .child(
          h_flex()
            .gap(6)
            .flex_wrap()
            .child(div().font_semibold().child(`Failed in ${d.stage.name}`))
            .child(
              div()
                .text_color(t.muted)
                .child([duration(d.stage.ms), total].filter(Boolean).join(" · ")),
            ),
        )
        .children(
          shown.map((x, i) =>
            div()
              .id(`pr-fail-${i}`)
              .font_family(mono())
              .text_size(TEXT.meta)
              .text_color(t.muted)
              .truncate()
              .tooltip(`${x.file} › ${x.name}`)
              .child(`× ${x.name}`),
          ),
        )
        .when(tests.length > shown.length, (el) =>
          el.child(
            div()
              .text_size(TEXT.meta)
              .text_color(t.dim)
              .child(`+${tests.length - shown.length} more`),
          ),
        )
        .when(!tests.length, (el) =>
          el.children(tail.slice(-6).map((l) => div().font_family(mono()).text_size(TEXT.meta).text_color(t.muted).truncate().child(l))),
        )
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
                { kind: "primary" },
              ),
            )
            .child(
              button(
                "pr-log",
                "Log",
                (_e, cx) => {
                  cx.stop_propagation();
                  cx.open_url(d.log);
                },
                { icon: "external-link" },
              ),
            )
            .child(
              button(
                "pr-build",
                "Build",
                (_e, cx) => {
                  cx.stop_propagation();
                  cx.open_url(pr.build.url);
                },
                { icon: "external-link" },
              ),
            ),
        );
    }

    fix(pr, d, cx) {
      const text = fixMessage({ key: pr.task, branch: pr.from, url: pr.build.url, stage: d.stage, failure: d.failure });
      cx.spawn(async (cx) => {
        try {
          notify(sentNote(await sendToAgent(this.checkout()?.root, text, cx), "the failed build"));
        } catch (e) {
          notify({ title: "Couldn’t send to the agent", body: String(e?.message ?? e), level: "error" });
        }
      });
    }

    // The Loop tab: the task's threads, the new replies first; a click opens the thread and counts it read.
    loopRows(t, key) {
      const data = shared(LOOP_KEY)?.[key],
        threads = data?.threads ?? [];
      const act = (fn) => (_e, cx) => {
        cx.stop_propagation();
        cx.spawn(async (cx) => {
          try {
            await fn(cx);
          } catch (e) {
            notify({ title: "Loop", body: String(e?.message ?? e), level: "error" });
          }
          run("bitbucket-pr.loop");
        });
      };
      const rows = threads.map((th) => {
        const sub = [th.where, { key: "by key", jira: "from Jira", added: "added" }[th.from]].filter(Boolean).join(" · ");
        return h_flex()
          .id(`pr-loop-${th.root}`)
          .min_h(40)
          .py(5)
          .px(8)
          .mx(-8)
          .gap(10)
          .items_start()
          .rounded(RADIUS.control)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click(
            act(async () => {
              this.openUrl(th.url);
              await markRead(key, th.root, th.at);
            }),
          )
          .child(icon("message-square", { color: th.unread ? t.accent : t.muted }).mt(2))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .child(
                div()
                  .truncate()
                  .text_size(TEXT.meta)
                  .text_color(t.dim)
                  .child(sub || "Loop"),
              )
              .child(
                div()
                  .truncate()
                  .child(th.last ? `${th.names?.[th.last.user] ?? ""}: ${th.last.text}` : th.title),
              ),
          )
          .child(
            h_flex()
              .flex_none()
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
          );
      });
      if (!rows.length) rows.push(data ? empty({ icon: "message-square", title: `No threads mention ${key}` }) : loading("Looking in Loop…"));
      return [div().h(8), ...rows, ...this.task.addLinkRows(t, key, "+ Link a thread")];
    }

    openUrl(url) {
      exec("open", [url]).catch(() => null);
    }

    strip(t) {
      const loc = location(),
        w = loc.cwd && !loc.on ? this.checkouts.get(loc.cwd)?.data : null;
      if (w === undefined)
        return h_flex()
          .h(22)
          .gap(6)
          .items_center()
          .text_size(TEXT.body)
          .text_color(t.dim)
          .child(icon("loader-circle", { color: t.dim }).spin(900))
          .child("Reading the checkout…");
      if (!w) return div().h(22);
      const agent = agentIn(w.root, { source: gitSource()?.pane });
      const tone = { working: t.working, blocked: t.blocked, done: t.done, idle: t.idle }[agent?.status] ?? t.dim;
      const name = agent ? (appOf(agent.app)?.id ?? agent.app ?? "agent") : "no agent";
      const far = [w.ahead && `↑${w.ahead}`, w.behind && `↓${w.behind}`].filter(Boolean).join(" ");
      return h_flex()
        .gap(8)
        .items_center()
        .text_size(TEXT.body)
        .text_color(t.muted)
        .child(
          div()
            .min_w(0)
            .flex_shrink(1)
            .px(6)
            .py(1)
            .rounded(RADIUS.control)
            .bg(t.raised)
            .text_color(t.foreground)
            .font_family(mono())
            .truncate()
            .child(w.branch),
        )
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
            .child(div().size(7).rounded(4).bg(tone))
            .child(agent ? `${name} ${agent.status}` : name),
        );
    }

    main(t) {
      const r = this.result,
        { tones } = this.ui;
      const pr = r?.kind === "pr" ? r.pr : null,
        key = pr ? pr.task : r?.kind === "none" ? r.task : null;
      const actions = h_flex()
        .flex_none()
        .gap(2)
        .items_center()
        .child(iconButton("pr-settings", "settings", "Settings", (_e, cx) => this.openSettings(cx)))
        .child(
          this.loading
            ? div()
                .id("pr-refreshing")
                .size(28)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .text_color(t.muted)
                .tooltip("Refreshing…")
                .child(icon("loader-circle").spin(900))
            : iconButton("pr-refresh", "refresh-cw", "Refresh", (_e, cx) => {
                this.bot?.stale();
                this.task.stale();
                this.askRefresh();
                this.loadCheckout(cx, true);
                run("bitbucket-pr.loop");
              }),
        );
      if (!r) return [this.header(t, "Task", [actions]), this.skeleton(t)];
      if (!pr && r.kind !== "none") return [this.header(t, "Task", [actions]), this.empty(t, r)];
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
                  .child(`No task key in branch ${pr?.from ?? r.branch}`),
              )
              .child(actions),
          )
          .child(this.strip(t));
        return [top, ...this.scroll("pr-task", pr ? this.prTab(t, pr) : [this.noPr(t, r, key)])];
      }
      const loop = shared(LOOP_KEY)?.[key],
        unread = loop?.unread ?? 0;
      const tab = this.tabOf(key);
      const prLabel = pr
        ? h_flex()
            .gap(6)
            .items_center()
            .child("PR")
            .child(
              div()
                .size(7)
                .rounded(4)
                .bg(tones[pr.build?.state === "FAILED" ? "bad" : pr.tone] ?? t.dim),
            )
        : "PR";
      const top = v_flex()
        .flex_none()
        .px(14)
        .pt(10)
        .gap(6)
        .border_b_1()
        .border_color(t.border)
        .child(this.task.head(t, tones, key))
        .child(this.strip(t))
        .child(
          h_flex()
            .items_end()
            .child(
              tabs(
                "pr-tab",
                [
                  { value: "task", label: "Task" },
                  { value: "pr", label: prLabel },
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

    tabOf(key) {
      return this.tabs?.[key] ?? localStorage.getItem(`task.tab.${key}`) ?? "task";
    }

    setTab(key, value) {
      (this.tabs ??= {})[key] = value;
      localStorage.setItem(`task.tab.${key}`, value);
    }

    taskTab(t, key) {
      const { tones } = this.ui,
        chain = this.task.chainRows(t, key);
      return [
        ...(chain.length ? [this.section(t, "Chain", null, chain).mt(10)] : []),
        this.section(t, "Docs", null, this.task.docsRows(t, key)).when(!chain.length, (el) => el.mt(10)),
        this.section(t, "Fields", null, this.task.fieldRows(t, tones, key)),
      ];
    }

    noPr(t, r, key) {
      return h_flex()
        .mt(10)
        .p(8)
        .gap(10)
        .items_center()
        .rounded(RADIUS.menu)
        .border_1()
        .border_color(t.border)
        .child(div().flex_1().text_color(t.muted).child("No pull request for this branch"))
        .when(Boolean(key && r.createUrl), (el) => el.child(button("pr-create", "Create", (_e, cx) => cx.open_url(r.createUrl), { icon: "external-link" })));
    }

    // The PR tab: what it is, a failed build's reason, then all its details.
    prTab(t, pr) {
      return [
        h_flex()
          .mt(10)
          .gap(8)
          .items_center()
          .child(pill(pr.draft ? "Draft" : "Open", pr.draft ? "idle" : "done"))
          .child(div().flex_none().font_semibold().child(`#${pr.id}`))
          .child(div().id("pr-title").flex_1().min_w(0).truncate().text_color(t.muted).tooltip(pr.title).child(pr.title))
          .child(
            iconButton("pr-copy", this.copied ? "check" : "copy", this.copied ? "Copied" : "Copy link", (_e, cx) => this.copy(pr.url, cx), {
              tone: this.copied ? t.ansi2 : undefined,
            }),
          )
          .child(iconButton("pr-open", "external-link", "Open in Bitbucket", (_e, cx) => cx.open_url(pr.url))),
        ...(pr.build?.state === "FAILED" ? [this.failureBlock(t, pr)] : []),
        ...this.prDetails(t, pr),
      ];
    }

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
              .children(children.map((c) => c.flex_shrink_0())),
          )
          .child(Scrollbar.vertical(id).absolute().inset_0()),
      ];
    }

    section(t, title, aside, rows) {
      return v_flex()
        .mt(18)
        .gap(2)
        .child(section(`pr-sec-${title}`, title, { action: aside ? div().text_size(TEXT.meta).child(aside.toUpperCase()) : null }).mb(2))
        .children(rows);
    }

    // Two lines (what, then its detail): taller than the kit's one-line row.
    row(t, id, lead, title, sub, right, onClick) {
      return h_flex()
        .id(id)
        .min_h(32)
        .px(8)
        .mx(-8)
        .gap(10)
        .items_center()
        .rounded(RADIUS.control)
        .when(Boolean(onClick), (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click(onClick),
        )
        .child(lead)
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .child(div().truncate().child(title))
            .when(Boolean(sub), (el) => el.child(div().truncate().text_size(TEXT.meta).text_color(t.muted).child(sub))),
        )
        .child(right);
    }

    prDetails(t, pr) {
      const { tones } = this.ui;
      const build = pr.build && (BUILD[pr.build.state] ?? { label: pr.build.state, tone: null, icon: "circle-dashed" });
      const approved = pr.reviewers.filter((r) => r.status === "APPROVED").length;
      const status = (tone, text, link) =>
        h_flex()
          .gap(6)
          .items_center()
          .text_size(TEXT.body)
          .text_color(tone ? tones[tone] : t.muted)
          .child(text)
          .when(Boolean(link), (el) => el.child(icon("external-link", { size: ICON.sm, color: t.muted })));
      const mark = (tone, name) => icon(name, { size: ICON.lg, color: tone ? tones[tone] : t.dim }).when(name === "loader-circle", (el) => el.spin(900));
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
      const code = (text) => div().px(6).py(1).rounded(RADIUS.control).bg(t.raised).text_color(t.foreground).child(text);

      const content = [
        h_flex()
          .mt(10)
          .gap(6)
          .items_center()
          .font_family(mono())
          .text_size(TEXT.body)
          .text_color(t.muted)
          .child(code(pr.from))
          .child("→")
          .child(code(pr.to))
          .child(div().flex_1())
          .child(
            div()
              .font_family(settings().ui_font ?? "Geist")
              .child(`updated ${ago(pr.updated)}`),
          ),
      ];
      if (pr.blockers.length) {
        const alert = pr.tone === "bad" ? t.ansi1 : t.ansi3;
        content.push(
          h_flex()
            .mt(14)
            .p(10)
            .gap(10)
            .items_start()
            .rounded(RADIUS.menu)
            .bg(tint(alert, 0.09))
            .border_1()
            .border_color(tint(alert, 0.28))
            .child(icon("x", { size: ICON.lg, color: alert }))
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .line_height("17px")
                .child(div().font_semibold().child("Merge blocked"))
                .children(pr.blockers.map((b) => div().mt(2).whitespace_normal().text_color(t.muted).child(b))),
            ),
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
                t,
                "pr-build",
                mark(build.tone, build.icon),
                "Build",
                pr.build.name,
                status(build.tone, build.label, pr.build.url),
                pr.build.url ? (_e, cx) => cx.open_url(pr.build.url) : null,
              )
            : this.row(
                t,
                "pr-build",
                mark(null, "circle-dashed"),
                "Build",
                pr.buildUnknown ? "Couldn’t load build status" : "No builds reported",
                status(null, pr.buildUnknown ? "Unknown" : "—"),
              ),
          pr.mergeUnknown
            ? this.row(t, "pr-merge", mark(null, "circle-dashed"), "Merge", "Couldn’t load merge status", status(null, "Unknown"))
            : this.row(
                t,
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
              return this.row(t, `pr-reviewer-${i}`, avatar(t, r.name, review.tone, tones), r.name, null, status(review.tone, review.label));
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
    botRows(t, pr, mark, status) {
      const e = this.bot?.entry(pr);
      if (!e) return [];
      const s = e.data ? botState(e, Date.now()) : null,
        waits = !s && !e.error;
      const sub = e.error ?? (waits ? "Looking in Jenkins…" : `code_review_bot${s?.at ? ` · ${ago(s.at)}` : ""}`);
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
          t,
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
          v_flex()
            .mt(4)
            .p(10)
            .gap(9)
            .rounded(RADIUS.menu)
            .bg(t.raised)
            .border_1()
            .border_color(t.input)
            .child(
              div()
                .whitespace_normal()
                .line_height("17px")
                .child(`The bot will comment in PR #${pr.id}, everyone sees it. If it rejects the changes, ${e.key} moves to Reopened.`),
            )
            .when(red, (el) => el.child(div().whitespace_normal().text_color(t.ansi3).child("The build hasn’t passed yet.")))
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
        );
      }
      return rows;
    }

    taskLink(t, key) {
      return h_flex()
        .id("pr-task")
        .mt(10)
        .gap(6)
        .items_center()
        .self_start()
        .cursor_pointer()
        .text_size(TEXT.body)
        .text_color(t.accent)
        .hover((s) => s.text_color(t.foreground))
        .tooltip(`Open ${key} in Jira`)
        .on_click((_e, cx) => cx.open_url(jiraUrl(key)))
        .child(div().text_color(t.muted).child("Jira"))
        .child(key)
        .child(icon("external-link", { size: ICON.sm }));
    }

    threadsSection(t, pr) {
      const open = pr.threads.filter(countsAsOpen);
      const resolved = pr.threads.filter((th) => th.resolved).length;
      const shown = open.slice(0, 5);
      const where = (th) => (th.path ? `${th.path.split("/").slice(-2).join("/")}${th.line ? `:${th.line}` : ""}` : "General");
      const rows = shown.map((th) =>
        h_flex()
          .id(`pr-thread-${th.id}`)
          .gap(9)
          .py(6)
          .px(8)
          .mx(-8)
          .items_start()
          .rounded(RADIUS.control)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click(() => openReview(pr, th))
          .child(avatar(t, th.author, null, this.ui.tones, 20))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .child(div().truncate().font_family(mono()).text_size(TEXT.meta).text_color(t.muted).child(where(th)))
              .child(div().truncate().child(th.text.split("\n")[0])),
          )
          .when(th.replies.length > 0, (el) =>
            el.child(
              div()
                .text_size(TEXT.meta)
                .text_color(t.dim)
                .child(`${th.replies.length} repl${th.replies.length === 1 ? "y" : "ies"}`),
            ),
          ),
      );
      if (open.length > shown.length) {
        rows.push(
          div()
            .id("pr-thread-more")
            .pl(29)
            .py(4)
            .cursor_pointer()
            .text_color(t.muted)
            .hover((s) => s.text_color(t.foreground))
            .on_click(() => openReview(pr, null))
            .child(`+${open.length - shown.length} more`),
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
          h_flex()
            .id("pr-drafts")
            .mt(6)
            .px(10)
            .py(7)
            .gap(8)
            .items_center()
            .rounded(RADIUS.control)
            .cursor_pointer()
            .bg(tint(t.ansi3, 0.09))
            .text_color(t.ansi3)
            .hover((s) => s.bg(tint(t.ansi3, 0.16)))
            .on_click(() => openReview(pr, null))
            .child(icon("pencil", { size: ICON.sm }))
            .child(`${pr.drafts} pending in your review`)
            .child(div().flex_1())
            .child(div().text_color(t.muted).child("Continue →")),
        );
      }
      return this.section(t, "Threads", open.length ? `${open.length} unresolved` : null, rows);
    }

    empty(t, r) {
      const { server } = config();
      const open = (_e, cx) => this.openSettings(cx);
      const states = {
        none: {
          title: "No open pull request",
          text: `Branch ${r.branch} in ${r.repo} has no open pull request.`,
          action: button("pr-create", "Create in Bitbucket", (_e, cx) => cx.open_url(r.createUrl), { icon: "external-link" }),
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
          text: `origin is not on ${hostOf(server)}` + (r.remote ? ` · ${r.remote}` : ""),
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
            ? failure("Can’t reach Bitbucket", { text: r.message ?? "", retry: () => this.askRefresh(), retryLabel: "Retry" })
            : empty({
                icon: s.failed ? "circle-alert" : "git-pull-request",
                tone: s.failed ? this.ui.tones.bad : undefined,
                title: s.title,
                text: s.text,
                action: s.action,
              }),
        );
    }

    skeleton(t) {
      const bar = (w, h = 12, mt = 8) => div().w(w).h(h).mt(mt).rounded(6).bg(t.raised);
      return v_flex()
        .flex_1()
        .px(16)
        .pt(14)
        .child(bar(140))
        .child(bar(300, 16, 14))
        .child(bar(200, 16))
        .child(bar(160))
        .child(bar(336, 32, 22))
        .child(bar(336, 32));
    }

    settings(t) {
      const { tones } = this.ui;
      const { interval } = config();
      const label = (text) => section(`pr-label-${text}`, text).mt(12).mb(2);
      const input = (id, state, monospace) => field(id, Input.new(state).w_full().text_color(t.foreground), { monospace });
      const hint = (text) => div().mt(8).text_size(TEXT.meta).line_height("17px").text_color(t.muted).whitespace_normal().child(text);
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
          h_flex()
            .mt(14)
            .px(10)
            .py(7)
            .gap(10)
            .items_center()
            .rounded(RADIUS.control)
            .bg(note.tone ? tint(tones[note.tone], 0.08) : t.surface)
            .when(Boolean(note.tone), (el) => el.child(icon(note.tone === "ok" ? "check" : "x", { size: ICON.lg, color: tones[note.tone] })))
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .child(div().whitespace_normal().child(note.text))
                .when(Boolean(note.detail), (el) => el.child(div().text_size(TEXT.meta).text_color(t.muted).whitespace_normal().child(note.detail))),
            ),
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
        this.header(t, "Bitbucket settings", [], (_e, cx) => {
          this.screen = "pr";
          cx.notify();
        }),
        ...this.scroll("pr-settings", content),
      ];
    }
  },
);
