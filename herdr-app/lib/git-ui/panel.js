// @ts-check
import { View, div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, TextareaState, ScrollHandle } from "gpui-base";
import { props, settings, panes, run, notify, window, watchFolder, nextCommand, checking, exec, home } from "herdr";
import { setShared, shared } from "../config/state.js";
import { DiffReview, fileTree, highlightDiff, plain } from "../review/review-core.js";
import * as git from "../clients/git.js";
import { Job } from "./run.js";
import { panels, newId } from "./registry.js";
import { GIT_AT, activeSpace, gitSource, sideShown, takeFocus } from "../panels/panels.js";
import { agentsIn, send, takesMessages } from "../agents/providers.js";
import { BranchPopup, HEIGHT } from "./branches.js";
import { plural } from "./widgets.js";
import { anchor, openDialog, togglePopover } from "../ui/popover.js";
import { button, field, iconButton, loading } from "../ui/controls.js";
import { icon } from "../ui/icons.js";
import { HEIGHT as CONTROL, ICON, RADIUS, TEXT, colors, mono, tint } from "../ui/tokens.js";
import { contextMenu, openMenu } from "../ui/menu.js";
import { historyView, historyRows } from "./history.js";
import { filesView, formView } from "./files.js";
import { diffView, diffRows, diffShape } from "./diff.js";
import { conflictView, Conflict } from "./conflicts.js";
import { layLanes } from "./graph.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof colors>} Theme
 * @typedef {import("../clients/git.js").Repo} Repo
 * @typedef {import("../clients/git.js").Status} Status
 * @typedef {import("../clients/git.js").StatusFile} StatusFile
 * @typedef {import("../clients/git.js").ChangedFile} ChangedFile
 * @typedef {import("../clients/git.js").ChangeType} ChangeType
 * @typedef {import("../clients/git.js").Branch} Branch
 * @typedef {import("../clients/git.js").LogEntry} LogEntry
 * @typedef {import("../clients/git.js").Hunk} Hunk
 * @typedef {import("../clients/git.js").Diff} Diff
 * @typedef {import("../clients/git.js").Operation} Operation
 * @typedef {import("./run.js").SavedJob} SavedJob
 * @typedef {Partial<StatusFile> & Partial<ChangedFile> & { path: string, type: ChangeType }} GitFile a file of the list: uncommitted (StatusFile) or of a commit (ChangedFile)
 * @typedef {{ kind: "wip" | "commit" | "compare", sha?: string, name?: string }} Selection what the file list shows
 * @typedef {Branch & { twin?: Branch | null }} ListedBranch a branch of the popup; a remote one with its local twin
 * @typedef {{ name: string, ref: string, branch: ListedBranch }} LookedAt a branch looked at without checking it out
 * @typedef {import("../clients/git.js").CommitDetail & { url?: string | null }} Commit
 * @typedef {{ key: string, diff?: Diff, tokens?: import("../ui/highlight.js").Token[][][], rows?: import("./diff.js").DiffRow[], shape?: string, error?: string }} DiffEntry the open file's diff
 * @typedef {{ path: string, id: string, text: string }} Draft a conflicted file's text being resolved
 * @typedef {{ message: string, drafts: Draft[], op: string | null, job: SavedJob | null }} SavedState
 * @typedef {(cx: Cx, value?: string) => unknown} AnswerRun
 * @typedef {[string, "danger" | "strong" | "solid", AnswerRun]} Answer a dialog button: its label, look, what it does
 * @typedef {{ title: string, body: string, buttons: Answer[], error: string | null, input: import("gpui-base").InputState | null, repo: Repo, close: (() => void) | null }} Dialog
 * @typedef {Omit<import("../ui/menu.js").MenuItem, "onSelect"> & { run: (cx: Cx) => unknown }} PanelItem
 * @typedef {import("./history.js").HistoryRow} HistoryRow
 * @typedef {import("gpui-base").InputState | import("gpui-base").TextareaState | import("gpui-base").EditorState} TextState
 */

const COLORED_LINES = 4000;
/** @type {Record<string, "danger" | "secondary" | "primary">} */
const ANSWER = { danger: "danger", strong: "secondary", solid: "primary" };
let asked = 0;
const CONFLICTED = /^CONFLICT |could not apply|Merge conflict in /m,
  STASH_KEPT = /resulted in conflicts|safe in the stash/;
/** @param {string} path @param {string} root */
const inside = (path, root) => Boolean(path) && (path === root || path.startsWith(`${root}/`));
/** @type {Selection} */
const WIP = { kind: "wip" };

class Part extends View {
  /** @param {{ draw: (cx: Cx) => El }} p */
  init(p) {
    this.draw = p.draw;
  }
  /** @param {Cx} cx */
  render(cx) {
    return this.draw(cx);
  }
}

// One checkout's git. Drawn in parts that redraw on their own (a render has 50 ms); every change goes through redraw().
const LEFT = "git-panel.left",
  ROWS = "git-panel.rows"; // the sizes the person dragged to

/**
 * One checkout's git: changes, history, branches, conflicts and the commands with hooks or network.
 * @extends {DiffReview<GitFile>}
 */
export class GitPanel extends DiffReview {
  /**
   * @param {Cx} cx
   * @param {{ cwd?: string | null, on?: string | null, source?: () => { cwd?: string, pane?: string } | null | undefined, shown?: () => boolean, onRedraw?: (cx: Cx) => void, diffWidth?: () => number }} p
   *   source: the terminal it follows (a pane of its own tab), else the sidebar's · shown: whether it is in view ·
   *   onRedraw / diffWidth: when drawn inside another view (the Changes pane)
   */
  constructor(cx, p) {
    super();
    this.id = newId();
    this.cwd = p.cwd ?? null;
    this.on = p.on ?? null;
    // A pane of its own tab follows that tab's terminal (source) and is in view while its tab shows it (shown);
    // in the sidebar, the terminal in use and the Git panel being open.
    this.source = p.source ?? gitSource;
    this.inView = p.shown ?? (() => sideShown() === "git");
    this.pinned = Boolean(p.source);
    // Drawn inside another view (the Changes pane): it redraws with this, and gives the diff's width.
    this.onRedraw = p.onRedraw ?? null;
    this.sizeOf = p.diffWidth ?? null;
    /** @type {Repo & { dir?: string, name?: string } | null} */
    this.repo = null;
    /** @type {Status | null} */
    this.status = null;
    /** @type {Operation | null} */
    this.op = null;
    /** @type {Selection} */
    this.sel = WIP; // what the file list shows: wip | commit | compare
    /** @type {LogEntry[] | null} */
    this.commits = null;
    /** @type {Set<string>} */
    this.unpushed = new Set();
    this.all = false;
    /** @type {LookedAt | null} */
    this.view = null; // a branch looked at without checking it out: { name, ref }
    /** @type {Commit | null} */
    this.commit = null; // the selected commit's details
    /** @type {DiffEntry | null} */
    this.entry = null; // the open file's diff: { key, diff, tokens, rows, width }
    /** @type {Map<string, Conflict>} */
    this.conflicts = new Map(); // path -> Conflict, kept while other files are looked at
    /** @type {Set<string>} */
    this.met = new Set(); // conflicted paths seen in the operation in progress
    /** @type {Job | null} */
    this.job = null;
    /** @type {Dialog | null} */
    this.dialog = null;
    this.holding = 0; // steps of one action under way: the panel stays on this checkout
    /** @type {(() => Promise<unknown>)[]} */
    this.edits = []; // short edits under way, one after another
    /** @type {((cx: Cx) => unknown)[]} */
    this.todo = []; // what popups asked for
    /** @type {Map<import("gpui-base").ScrollHandle, Map<string, number>>} */
    this.placed = new Map();
    // Set as it goes (by switchTo, loadHistory and the views), declared here.
    /** @type {boolean} */
    this.filled;
    /** @type {number} */
    this.searchAt;
    /** @type {number | undefined} */
    this.askedAt;
    /** @type {TextState | null | undefined} the text field being typed in */
    this.typing;
    /** @type {Set<Promise<string[]> & { cancel(): void }>} */
    this.watches;
    /** @type {boolean} */
    this.closed;
    /** @type {string} */
    this.loadedQuery;
    /** @type {boolean} */
    this.loadedAll;
    /** @type {string | undefined} */
    this.loadedRev;
    /** @type {boolean} */
    this.ended;
    /** @type {HistoryRow[] | null} */
    this.historyList;
    /** Whether the Changes pane shows History under its tree (mods/wt-review/git-block.js). @type {boolean | undefined} */
    this.historyOpen;
    /** @type {import("./graph.js").LaneRow[] | null} */
    this.lanes;
    /** @type {Map<string, GitFile>} */
    this.byPath;
    /** @type {string[]} */
    this.worktrees;
    /** @type {SavedState | null} */
    this.saved;
    /** @type {string[]} the files in the list's order, for the arrow keys */
    this.fileOrder;
    /** @type {{ kind: "left" | "rows", at: number, from: number, to: number } | null} */
    this.drag;
    /** @type {boolean | string} false, or the sha of the commit to amend */
    this.amend;
    /** @type {boolean} */
    this.noRepo;
    /** @type {boolean} */
    this.diffOpen;
    /** @type {boolean} */
    this.showBase;
    /** @type {boolean} */
    this.showOutput;
    /** @type {number | undefined} set by panels.js's takeFocus */
    this.focusedAt;
    this.historyScroll = ScrollHandle.new();
    this.area = "files";
    this.width = 1000;
    this.handle = cx.focus_handle();
    this.search = InputState.new({ placeholder: "Search · @author · path:src/…" });
    this.search.on("change", () => {
      this.searchAt = Date.now() + 250;
    });
    this.message = TextareaState.new({ placeholder: "Commit message" });
    this.message.on("change", (_e, cx) => {
      const filled = Boolean(this.message.value().trim());
      if (filled !== this.filled) {
        this.filled = filled;
        this.redraw(cx);
      }
    });
    this.message.on("submit", (_e, cx) => this.commitStaged(cx, false));
    for (const input of [this.search, this.message]) this.watchTyping(input);
    const asked = shared(GIT_AT);
    if (asked && Date.now() - asked.at > 5000) this.askedAt = asked.at; // one of long ago, kept by the app
    if (checking()) return;
    panels.set(this.id, this);
    this.refresh(cx, true);
    this.watchScroll(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.handle.focus();
      }
    });
  }

  /** Tracks whether `input` is being typed in, so the panel stays on this checkout. @param {TextState} input */
  watchTyping(input) {
    input.on("focus", () => {
      this.typing = input;
    });
    input.on("blur", () => {
      if (this.typing === input) this.typing = null;
    });
  }

  /**
   * Makes the parts (shell, history, files, form, diff) and returns the shell to render.
   * @param {any} cx a Context; gpui-kit.d.ts declares its `new` as a construct signature, so cx.new can't be typed
   * @returns {import("gpui-kit").Entity}
   */
  mount(cx) {
    /** @param {(t: Theme, cx: Cx) => El} draw */
    const part = (draw) =>
      cx.new(Part, {
        draw: (/** @type {Cx} */ cx) => {
          this.t = colors();
          this.mono = mono();
          return draw(this.t, cx);
        },
      });
    this.parts = {
      shell: part((t, cx) => this.render(t, cx)),
      history: part((t) => historyView(this, t)),
      files: part((t) => filesView(this, t)),
      form: part((t) => formView(this, t)),
      diff: part((t) => (this.openConflict() ? conflictView(this, t) : diffView(this, t))),
    };
    return this.parts.shell;
  }

  hoverAt() {}

  /** Redraws every part, and the view this one is drawn in. @param {Cx} cx */
  redraw(cx) {
    super.redraw(cx);
    this.onRedraw?.(cx);
  }

  /** @param {any} e an error or anything thrown @returns {string} */
  describe(e) {
    return String(e?.message ?? e);
  }

  /** Runs `fn` as the panel's own task, on its next tick (a popup's tasks end when it closes). @param {(cx: Cx) => unknown} fn */
  act(fn) {
    this.todo.push(fn);
  }

  // Menu items whose run(cx) goes as the panel's task, and does nothing once the panel left this checkout.
  /** @param {PanelItem[]} items @returns {import("../ui/menu.js").MenuItem[]} */
  menuItems(items) {
    const repo = this.repo;
    return items.map(({ run, ...it }) => ({ ...it, onSelect: () => this.act((cx) => this.still(repo) && run(cx)) }));
  }

  // A menu under its control (`key`, anchored), or at a right-click `e`.
  /**
   * Opens a menu under its control `key`, or at a right-click `e`.
   * @param {string} key
   * @param {PanelItem[]} items
   * @param {{ e?: any } & Parameters<typeof openMenu>[2]} [options]
   */
  menu(key, items, { e, ...options } = {}) {
    return e ? contextMenu(key, e, this.menuItems(items)) : openMenu(key, this.menuItems(items), options);
  }

  // What was offered for one checkout never runs in another.
  /** Whether the panel is still on `repo`; says so when it isn't. @param {Repo | null} repo @returns {boolean} */
  still(repo) {
    if (repo === this.repo) return true;
    notify({ title: "Nothing was done", body: "The panel moved to another folder meanwhile.", level: "warning", timeout: 3500 });
    return false;
  }

  /**
   * Runs `job` with the panel held on this checkout.
   * @template T
   * @param {() => Promise<T>} job
   * @returns {Promise<T>}
   */
  async hold(job) {
    this.holding++;
    try {
      return await job();
    } finally {
      this.holding--;
    }
  }

  // Free to show another checkout: nothing runs, nothing is being asked or written.
  /** @returns {boolean} */
  free() {
    return !this.loading && !this.busy && !this.dialog && !this.typing && !this.holding && this.job?.state !== "running";
  }

  /** The panel goes: stop watching, keep what was being written. */
  close() {
    this.closed = true;
    panels.delete(this.id);
    for (const w of this.watches ?? []) w.cancel();
    this.keep();
    for (const path of [...this.conflicts.keys()]) this.dropConflict(path);
  }

  /** Whether short edits are under way. @returns {boolean} */
  get busy() {
    return this.edits.length > 0;
  }

  /** @param {string} path */
  dropConflict(path) {
    const c = this.conflicts.get(path);
    if (!c) return;
    this.conflicts.delete(path);
    if (this.typing === c.state) this.typing = null;
    c.release();
  }

  // ---- refreshing

  /** @returns {boolean} */
  shown() {
    return window()?.visible !== false && this.inView();
  }

  // The panel's one clock: popups' picks, lists scrolled past what is drawn, the search box, due refreshes, live data.
  /** @param {Cx} cx */
  watchScroll(cx) {
    let beat = 0;
    cx.timer.every(80, (cx) => {
      for (const fn of this.todo.splice(0)) fn(cx);
      if (!this.shown()) return;
      if (!this.pinned && takeFocus("git", this)) {
        this.followed = null;
        this.goWithTerminal(cx);
        this.handle.focus();
      }
      for (const [scroll, { was, part }] of this.drawn) if (this.stretch(scroll).join("|") !== was) cx.notify(this.parts[part]);
      const now = Date.now(),
        s = this.historyScroll;
      if (this.commits?.length && s.offset().y + s.viewport_size().height > s.content_size().height - 1200) this.loadMore(cx);
      if (this.searchAt && now > this.searchAt) {
        this.searchAt = 0;
        this.loadHistory(cx);
      }
      if (beat++ % 5) return;
      this.goWithTerminal(cx);
      if (!this.loading && !this.busy && now > (this.dueAt ?? 0)) this.refresh(cx);
      const set = settings();
      const live = JSON.stringify([
        colors(),
        set.font,
        set.ui_font,
        set.zoom,
        Math.floor(now / 60000),
        this.workers().map((a) => a.address + a.status),
        this.job?.state === "running" && Math.floor(now / 1000),
      ]);
      if (live !== this.live) {
        this.live = live;
        this.redraw(cx);
      }
    });
  }

  // The checkout, and a linked worktree's own git folder, which is elsewhere: staging and commits show there.
  /** @param {Cx} cx */
  watchFiles(cx) {
    if (this.on) return;
    const repo = this.repo,
      { root, dir } = repo;
    this.watches = new Set();
    for (const folder of inside(dir, root) ? [root] : [root, dir])
      cx.spawn(async () => {
        try {
          while (!this.closed && this.repo === repo) {
            const watch = watchFolder(folder);
            this.watches.add(watch);
            const changed = await watch;
            this.watches.delete(watch);
            // A burst of writes (an install, a build) costs one look; a slow repository is looked at less often.
            if (changed.length) this.dueAt = Math.min(this.dueAt ?? Infinity, Math.max(Date.now() + 300, (this.lookedAt ?? 0) + 5 * (this.lookTook ?? 0)));
          }
        } catch {} // too many folders watched: the ten-second look remains
      });
  }

  // The sidebar is about the terminal in use: another one, or a cd, brings its checkout here, or says that its folder is
  // no repository. A checkout asked for by name stays until then. What was being written stays saved.
  /** @param {Cx} cx */
  goWithTerminal(cx) {
    const asked = this.pinned ? null : shared(GIT_AT),
      named = asked && asked.at !== this.askedAt ? asked : null,
      from = this.source();
    const on = named ? named.on : (activeSpace()?.machine ?? null),
      cwd = named ? named.path : from?.cwd,
      place = `${activeSpace()?.machine ?? null}|${from?.cwd}`;
    if (!cwd || (!named && place === this.followed) || !(this.repo || this.failedLook || !this.cwd) || !this.free()) return;
    this.followed = place;
    this.askedAt = asked?.at;
    if (on === this.on && cwd === this.cwd) return;
    const was = this.repo;
    cx.spawn(async (cx) => {
      const repo = await git.openRepo(cwd, on).catch(/** @returns {null} */ () => null);
      if (this.followed !== place || this.repo !== was || this.closed || (was && repo?.root === was.root && on === this.on)) return;
      if (!this.free()) {
        this.followed = null;
        if (named) this.askedAt = null;
        return;
      }
      this.switchTo(repo?.root ?? cwd, cx, on);
    });
  }

  // Another checkout in this panel. What was being written in the old one stays saved.
  /** Shows another checkout. @param {string} cwd @param {Cx} cx @param {string | null} [on] */
  switchTo(cwd, cx, on = this.on) {
    this.keep();
    for (const w of this.watches ?? []) w.cancel();
    for (const path of [...this.conflicts.keys()]) this.dropConflict(path);
    this.logGen = (this.logGen ?? 0) + 1;
    this.diffGen = (this.diffGen ?? 0) + 1;
    this.met.clear();
    Object.assign(this, {
      cwd,
      on,
      repo: null,
      noRepo: false,
      failedLook: false,
      status: null,
      op: null,
      sel: WIP,
      commit: null,
      commits: null,
      historyList: null,
      loadedQuery: "",
      unpushed: new Set(),
      files: null,
      tree: null,
      byPath: null,
      selected: null,
      entry: null,
      saved: null,
      worktrees: null,
      amend: false,
      job: null,
      error: null,
      view: null,
      filled: false,
      place: null,
      diffOpen: false,
    });
    this.message.set_value("");
    this.search.set_value("");
    this.searchAt = 0;
    this.redraw(cx);
    this.refresh(cx, true);
  }

  // A branch picked to look at, with the terminal and its checkout left alone: one that is checked out in a worktree
  // brings that worktree here, any other shows its history.
  /** @param {ListedBranch} b @param {Cx} cx */
  show(b, cx) {
    if (this.running()) return;
    if (b.current) return this.leaveView(cx);
    if (b.worktree) {
      cx.spawn(async (cx) => {
        try {
          const repo = await git.openRepo(b.worktree, this.on);
          if (!repo) throw new Error(`${b.worktree} is gone`);
          while (this.loading || this.busy) await cx.sleep(30);
          if (repo.root !== this.repo?.root) this.switchTo(repo.root, cx);
        } catch (e) {
          this.error = this.describe(e);
          this.redraw(cx);
        }
      });
      return;
    }
    this.view = { name: b.name, ref: `refs/${b.local ? "heads" : "remotes"}/${b.name}`, branch: b };
    this.all = false;
    this.sel = WIP;
    this.files = this.tree = this.entry = this.commit = null;
    this.byPath = new Map();
    this.selected = null;
    this.diffOpen = false;
    this.search.set_value("");
    this.commits = this.historyList = null;
    this.loadHistory(cx);
    this.redraw(cx);
  }

  /** Back from a branch looked at to the checkout. @param {Cx} cx */
  leaveView(cx) {
    this.view = null;
    this.select(WIP, cx);
    this.loadHistory(cx);
  }

  /** Looks at the checkout again. @param {Cx} cx */
  refresh(cx, first = false) {
    cx.spawn((cx) => this.look(cx, first));
  }

  /** @param {Cx} cx */
  async look(cx, first = false) {
    if (!this.cwd) return;
    if (this.loading) {
      this.again = true;
      return;
    }
    this.loading = true;
    const started = Date.now();
    this.dueAt = started + 10000;
    {
      try {
        if (!this.repo) {
          this.repo = await git.openRepo(this.cwd, this.on);
          this.noRepo = !this.repo;
          if (this.noRepo) {
            this.failedLook = true;
            this.error = null;
            return;
          }
          first = true;
          this.restore(cx);
          this.watchFiles(cx);
        }
        const [status, worktrees, refs] = await Promise.all([
          git.loadStatus(this.repo),
          git.worktreePaths(this.repo),
          this.all || this.view ? git.refsKey(this.repo) : "",
        ]);
        const op = await git.loadOperation(this.repo, status.branch);
        this.worktrees = worktrees;
        const conflicted = status.files.filter((f) => f.conflict);
        if ((op?.key ?? null) !== (this.op?.key ?? null) || (!op && !conflicted.length)) {
          this.met.clear();
          for (const path of [...this.conflicts.keys()]) this.dropConflict(path);
        }
        if ((op || conflicted.length) && !this.op && !this.conflictMode()) {
          this.sel = WIP;
          this.view = null;
        }
        for (const f of conflicted) this.met.add(f.path);
        if (conflicted.length && this.job?.state === "failed" && CONFLICTED.test(this.job.output)) this.job = null; // the conflicts say it, with a way on
        const place = [status.oid, status.branch, status.upstream, status.ahead, status.behind, refs].join("|");
        const moved = place !== this.place;
        this.place = place;
        this.status = status;
        this.op = op;
        if (this.view && this.sel.kind === "wip")
          this.files = null; // its first commit is on the way
        else if (this.sel.kind === "wip") this.setFiles(status.files);
        else if (first) await this.loadSelection();
        if (moved || first) this.loadHistory(cx);
        await this.readDiff(cx);
        this.loadConflict(cx);
        this.relayDiff();
        if (this.failedLook) {
          this.failedLook = false;
          this.error = null;
        }
      } catch (e) {
        this.failedLook = true;
        this.error = this.describe(e);
      } finally {
        this.loading = false;
        this.lookedAt = Date.now();
        this.lookTook = this.lookedAt - started;
        if (this.again) {
          this.again = false;
          this.dueAt = 0;
        }
        this.redraw(cx);
      }
    }
  }

  /** git init in the folder. @param {Cx} cx */
  init(cx) {
    if (this.creating) return;
    this.creating = true;
    cx.spawn(async (cx) => {
      try {
        await git.initRepo(this.cwd, this.on);
      } catch (e) {
        this.error = this.describe(e);
      } finally {
        this.creating = false;
      }
      await this.look(cx, true);
    });
    this.redraw(cx);
  }

  /** @param {Theme} t @returns {El} */
  noRepoView(t) {
    const atHome = !this.on && this.cwd === home();
    return v_flex()
      .flex_1()
      .w_full()
      .items_center()
      .justify_center()
      .gap(10)
      .p(24)
      .child(icon("git-branch", { size: ICON.xl, color: t.dim }))
      .child(div().text_size(14).font_semibold().child("Not a git repository yet"))
      .child(div().max_w(460).truncate().font_family(this.mono).text_size(11.5).text_color(t.dim).child(this.cwd))
      .when(atHome, (el) =>
        el.child(
          div()
            .max_w(420)
            .text_center()
            .whitespace_normal()
            .text_color(t.ansi3)
            .child("This is your home folder: everything in it would count as part of the repository."),
        ),
      )
      .child(
        div()
          .pt(6)
          .child(
            button("gp-init", this.creating ? "Creating…" : "Initialize repository", (_e, cx) => this.init(cx), {
              kind: "primary",
              disabled: Boolean(this.creating),
              tip: "git init in this folder",
            }),
          ),
      );
  }

  /** Whether a merge, rebase or the like is under way, or files are conflicted. @returns {boolean} */
  conflictMode() {
    return Boolean(this.op) || Boolean(this.status?.files.some((f) => f.conflict));
  }

  /** @param {GitFile[]} files */
  setFiles(files) {
    const same = this.files && files.length === this.files.length && files.every((f, i) => f.path === this.files[i].path);
    this.files = files;
    this.byPath = new Map(files.map((f) => [f.path, f]));
    // The tree holds file objects: keep it only while the list is the same, with the new facts looked up by path.
    if (!same) this.tree = fileTree(files);
    if (!this.byPath.has(this.selected))
      this.selected = (files.find((f) => f.conflict) ?? this.tree(new Set()).find((r) => r.kind === "file")?.file)?.path ?? null;
  }

  /** @param {Cx} cx */
  loadHistory(cx) {
    if (!this.repo) return;
    const gen = (this.logGen = (this.logGen ?? 0) + 1),
      query = this.search.value(),
      all = this.all,
      view = this.view,
      rev = view?.ref;
    const count =
      query === this.loadedQuery && all === this.loadedAll && rev === this.loadedRev ? Math.max(git.PAGE, Math.min(this.commits?.length ?? 0, 2000)) : git.PAGE;
    cx.spawn(async (cx) => {
      try {
        const [commits, unpushed] = await Promise.all([git.loadLog(this.repo, { query, all, rev, count }), git.unpushed(this.repo, rev)]);
        if (gen !== this.logGen) return;
        Object.assign(this, { commits, unpushed, loadedQuery: query, loadedAll: all, loadedRev: rev, ended: commits.length < count });
        this.layHistory();
        if (view && this.sel.kind === "wip" && commits.length) this.select({ kind: "commit", sha: commits[0].sha }, cx);
      } catch (e) {
        if (gen === this.logGen) this.error = this.describe(e);
      }
      this.redraw(cx);
    });
  }

  /** @param {Cx} cx */
  loadMore(cx) {
    if (this.ended || this.loadingMore) return;
    this.loadingMore = true;
    const gen = this.logGen;
    cx.spawn(async (cx) => {
      try {
        const more = await git.loadLog(this.repo, { query: this.loadedQuery, all: this.loadedAll, rev: this.loadedRev, skip: this.commits.length });
        if (gen !== this.logGen) return;
        const known = new Set(this.commits.map((c) => c.sha));
        this.commits = [...this.commits, ...more.filter((c) => !known.has(c.sha))];
        this.ended = more.length < git.PAGE;
        this.layHistory();
        this.redraw(cx);
      } catch (e) {
        this.ended = true;
        this.error = this.describe(e);
      } finally {
        this.loadingMore = false;
      }
    });
  }

  layHistory() {
    this.lanes = this.loadedAll && !this.loadedQuery ? layLanes(this.commits) : null;
    this.historyList = historyRows(this);
  }

  /** @returns {string} */
  selKey() {
    return this.sel.kind === "wip" ? "wip" : `${this.sel.kind} ${this.sel.sha}`;
  }

  /** @param {Selection} sel @param {Cx} cx @returns {void} */
  select(sel, cx) {
    this.sel = sel;
    this.commit = null;
    this.files = this.tree = this.entry = null;
    this.selected = null;
    if (sel.kind === "wip") {
      this.setFiles(this.status?.files ?? []);
      this.loadDiff(cx);
      this.loadConflict(cx);
      return this.redraw(cx);
    }
    this.redraw(cx);
    cx.spawn(async (cx) => {
      try {
        await this.loadSelection();
        this.loadDiff(cx);
      } catch (e) {
        this.error = this.describe(e);
      }
      this.redraw(cx);
    });
  }

  /** @param {string} sha @param {string} name @param {Cx} cx */
  compare(sha, name, cx) {
    this.select({ kind: "compare", sha, name }, cx);
  }

  async loadSelection() {
    const sel = this.sel;
    if (sel.kind === "compare") {
      const files = await git.changedFiles(this.repo, sel.sha, null);
      if (this.sel === sel) this.setFiles(files);
      return;
    }
    /** @type {Commit} */
    const commit = await git.loadCommit(this.repo, sel.sha);
    const files = await git.changedFiles(this.repo, commit.from, commit.sha);
    commit.url = await git.commitUrl(this.repo, commit.sha);
    if (this.sel !== sel) return;
    this.commit = commit;
    this.setFiles(files);
  }

  /** The open file when it is a conflicted one, or null. @returns {GitFile | null} */
  openConflict() {
    return this.sel.kind === "wip" && this.byPath?.get(this.selected)?.conflict ? this.byPath.get(this.selected) : null;
  }

  /** @param {Cx} cx */
  loadConflict(cx) {
    const f = this.openConflict();
    if (!f) return;
    let c = this.conflicts.get(f.path);
    if (!c) this.conflicts.set(f.path, (c = new Conflict(this, f)));
    c.load(cx);
  }

  // The open file's diff. The old one stays on screen until a different one is there.
  /** @param {Cx} cx */
  loadDiff(cx) {
    cx.spawn((cx) => this.readDiff(cx));
  }

  /** @param {Cx} cx */
  async readDiff(cx) {
    const f = this.byPath?.get(this.selected),
      sel = this.sel;
    if (!f || this.openConflict()) {
      if (!f) this.entry = null;
      return;
    }
    const key = `${this.selKey()}\0${f.path}`,
      gen = (this.diffGen = (this.diffGen ?? 0) + 1);
    try {
      const diff =
        sel.kind === "wip"
          ? await git.wipDiff(this.repo, /** @type {StatusFile} */ (f))
          : await git.rangeDiff(this.repo, sel.kind === "compare" ? sel.sha : this.commit.from, sel.kind === "compare" ? null : this.commit.sha, f);
      if (gen !== this.diffGen || (this.entry?.key === key && this.entry.diff?.text === diff.text)) return;
      /** @type {DiffEntry} */
      const entry = (this.entry = { key, diff, tokens: plain(diff) });
      this.layDiff();
      this.redraw(cx);
      if (!diff.hunks.length || diff.hunks.reduce((n, h) => n + h.lines.length, 0) > COLORED_LINES) return;
      cx.spawn(async (cx) => {
        const tokens = await highlightDiff(diff, f.path);
        if (!tokens || this.entry !== entry) return;
        entry.tokens = tokens;
        this.layDiff();
        this.redraw(cx);
      });
    } catch (e) {
      if (gen === this.diffGen) this.entry = { key, error: this.describe(e) };
      this.redraw(cx);
    }
  }

  layDiff() {
    if (this.entry?.diff) Object.assign(this.entry, diffRows(this, this.entry));
  }

  // Again when the diff got another width or mode.
  relayDiff() {
    if (this.entry?.diff && this.entry.shape !== JSON.stringify(diffShape(this))) this.layDiff();
  }

  /** The file column's width, 0 when narrow. @returns {{ left: number }} */
  columns() {
    if (this.width < 700) return { left: 0 };
    const own = this.drag?.kind === "left" ? this.drag.to : (shared(LEFT) ?? Math.max(290, Math.min(420, this.width * 0.34)));
    return { left: Math.round(Math.max(260, Math.min(this.width - 360, own))) };
  }

  // The files' share of the column's height; the history has the rest.
  /** @returns {number} */
  filesShare() {
    return Math.max(0.2, Math.min(0.85, this.drag?.kind === "rows" ? this.drag.to : (shared(ROWS) ?? 0.5)));
  }

  // A border to drag: between the column and the diff (left), between the files and the history (rows).
  /** @param {Theme} t @param {"left" | "rows"} kind @returns {El} */
  divider(t, kind) {
    const flat = kind === "rows",
      on = this.drag?.kind === kind;
    return div()
      .id(`gp-${kind}`)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .map((el) => (flat ? el.w_full().h(7).cursor_row_resize() : el.h_full().w(7).cursor_col_resize()))

      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        const from = flat ? this.filesShare() : this.columns().left;
        this.drag = { kind, at: flat ? e.position.y : e.position.x, from, to: from };
        this.redraw(cx);
      })
      .child(
        div()
          .map((el) => (flat ? el.w_full().h(on ? 2 : 1) : el.h_full().w(on ? 2 : 1)))
          .bg(on ? t.accent : t.border),
      );
  }

  /** @param {import("gpui-kit").MouseMoveEvent} e @param {Cx} cx @returns {void} */
  dragging(e, cx) {
    if (!this.drag) return;
    if (e.pressed_button !== "left") return this.dropped(cx); // let go outside the window
    const { kind, at, from } = this.drag,
      zoom = /** @type {number} */ (settings().zoom ?? 1);
    this.drag.to = kind === "rows" ? from + (e.position.y - at) / zoom / Math.max(1, this.columnHeight ?? 800) : from + (e.position.x - at) / zoom;
    this.redraw(cx);
  }

  /** @param {Cx} cx */
  dropped(cx) {
    if (!this.drag) return;
    const { kind } = this.drag,
      value = kind === "rows" ? this.filesShare() : this.columns().left;
    this.drag = null;
    setShared(kind === "rows" ? ROWS : LEFT, value);
    this.relayDiff();
    this.redraw(cx);
  }

  /** @returns {number} */
  diffWidth() {
    if (this.sizeOf) return this.sizeOf();
    const { left } = this.columns();
    return this.width - (left ? left + 7 : 0);
  }

  /** @param {Cx} cx */
  toggleSplit(cx) {
    setShared("git-panel.split", shared("git-panel.split") !== true);
    this.layDiff();
    this.redraw(cx);
  }

  /** Opens a file's diff. @param {string} path @param {Cx} cx */
  pick(path, cx) {
    this.selected = path;
    this.diffOpen = true;
    if (this.entry && !this.entry.key.endsWith(`\0${path}`)) this.entry = null;
    this.loadDiff(cx);
    this.loadConflict(cx);
    this.redraw(cx);
  }

  // ---- edits

  /** Whether a git command runs; says so when it does. @returns {boolean} */
  running() {
    if (this.job?.state !== "running") return false;
    notify({ title: "Wait for git to finish", body: `${this.job.title}…`, timeout: 2500 });
    return true;
  }

  // A short edit of the index or the files. They run in turn, and it stays busy until the panel shows the result:
  // what is on screen until then is out of date.
  /** @param {() => Promise<unknown>} job @param {Cx} cx */
  edit(job, cx) {
    if (this.running()) return;
    this.error = null;
    this.edits.push(job);
    if (this.edits.length > 1) return;
    cx.spawn(async (cx) => {
      while (this.edits.length) {
        try {
          await this.edits[0]();
        } catch (e) {
          this.error = this.describe(e);
        }
        if (this.edits.length === 1) {
          while (this.loading) await cx.sleep(20);
          const error = this.error;
          await this.look(cx);
          this.error ??= error;
        }
        this.edits.shift();
      }
      this.redraw(cx);
    });
  }

  // During a merge or rebase a resolved file can only be staged again: unstaging it would leave it out of the commit.
  /** @param {GitFile} f @returns {boolean} */
  canToggle(f) {
    return !f.conflict && !(f.submodule && this.conflictMode() && this.met.has(f.path)) && !(this.conflictMode() && this.met.has(f.path) && f.check === 1);
  }

  // Left to do before Continue. A submodule's choice is in the index; its folder may stand at another commit.
  /** @param {GitFile} f @returns {boolean} */
  unsolved(f) {
    return Boolean(f.conflict) || (this.met.has(f.path) && f.check !== 1 && !f.submodule);
  }

  /** @param {GitFile[]} files @param {Cx} cx */
  toggleStage(files, cx) {
    files = files.filter((f) => this.canToggle(f));
    if (!files.length) return;
    const add = files.some((f) => f.check !== 1);
    this.edit(
      () =>
        add
          ? git.stage(
              this.repo,
              files.filter((f) => f.check !== 1).map((f) => f.path),
            )
          : git.unstage(
              this.repo,
              files.map((f) => f.path),
              Boolean(this.status.oid),
            ),
      cx,
    );
  }

  /** @param {Hunk} h @param {"stage" | "unstage" | "revert"} what @param {Cx} cx */
  hunk(h, what, cx) {
    if (this.busy) return; // its place in the file may have moved
    const job = { stage: git.stageHunk, unstage: git.unstageHunk, revert: git.revertHunk }[what];
    /** @param {Cx} cx */
    const go = (cx) => this.edit(() => job(this.repo, h), cx);
    if (what !== "revert") return go(cx);
    this.ask(
      { title: "Revert this hunk?", body: "Its changes are removed from the file. This can't be undone.", buttons: [["Revert hunk", "danger", go]] },
      cx,
    );
  }

  /** @param {GitFile[]} files @param {Cx} cx */
  askRevert(files, cx) {
    const status = this.status,
      modules = files.filter((f) => f.submodule).length;
    files = files.filter((f) => !f.submodule);
    const fresh = files.filter((f) => git.isNew(f) || !status.oid).length,
      n = files.length;
    if (!n) return notify({ title: "Submodules are reverted in their own folder", body: "Use git submodule update.", timeout: 3500 });
    this.ask(
      {
        title: n === 1 ? `Revert ${files[0].path.split("/").at(-1)}?` : `Revert ${plural(n, "file")}?`,
        body: `${n - fresh ? `${plural(n - fresh, "file")} back to the last commit. ` : ""}${fresh ? `${plural(fresh, "new file")} deleted. ` : ""}Staged changes are lost too.${modules ? " Submodules stay as they are." : ""} This can't be undone.`,
        buttons: [["Revert", "danger", (cx) => this.edit(() => git.revertFiles(this.repo, /** @type {StatusFile[]} */ (files), status), cx)]],
      },
      cx,
    );
  }

  // ---- commands with hooks or network

  // Runs one git command in the background with its output in the panel. Resolves with its exit code, null when it couldn't start.
  /** @param {string} title @param {string[]} args @param {Cx} cx @returns {Promise<number | null>} */
  async git(title, args, cx, thenPush = false) {
    if (this.running()) return null;
    const job = (this.job = Object.assign(new Job(title, this.repo, args), { thenPush }));
    this.error = null;
    this.redraw(cx);
    try {
      while (this.edits.length) await cx.sleep(30);
      await job.start();
      this.keep();
    } catch (e) {
      job.state = "failed";
      job.output = this.describe(e);
      this.redraw(cx);
      return null;
    }
    return this.follow(job, cx);
  }

  /** Waits for a job to end, then looks again; its exit code. @param {Job} job @param {Cx} cx @returns {Promise<number | null>} */
  async follow(job, cx) {
    let code = null;
    try {
      code = await job.finish(cx, () => this.redraw(cx));
    } catch (e) {
      job.state = "failed";
      job.output = `${job.output}\n${this.describe(e)}`.trim();
    }
    // Stashed changes that didn't go back on cleanly: git reports success and leaves them in the stash.
    if (code === 0 && STASH_KEPT.test(job.output)) job.state = "done, but your stashed changes conflict. They are still in the stash";
    else if (code === 0 && this.job === job) this.job = null;
    if (this.closed) return code;
    this.keep();
    if (this.entry?.diff) this.entry.diff.text = null; // hooks may have rewritten the file
    if (code === 0 && job.args[0] === "commit") {
      // Panels on the same checkout all see the commit end: one of them pushes.
      const push = job.thenPush;
      job.thenPush = false;
      await this.hold(() => this.committed(job.args.at(-1), push, cx));
    }
    this.refresh(cx);
    return code;
  }

  /** Runs a git command in the background. @param {string} title @param {string[]} args @param {Cx} cx */
  command(title, args, cx) {
    cx.spawn((cx) => this.git(title, args, cx));
  }

  /** @returns {number} */
  staged() {
    return git.stagedCount(this.status?.files ?? []);
  }

  /** @returns {boolean} */
  canCommit() {
    return Boolean(this.repo && !this.conflictMode() && this.message.value().trim() && (this.staged() || this.amend) && this.job?.state !== "running");
  }

  /** @param {Cx} cx @param {boolean} push */
  commitStaged(cx, push) {
    if (!this.canCommit()) return;
    const text = this.message.value().trim(),
      amend = this.amend;
    cx.spawn((cx) =>
      this.hold(async () => {
        // Someone committed, or another branch was checked out: the last commit is not the one that was to be amended.
        if (amend && (await git.head(this.repo)) !== amend) {
          this.amend = false;
          this.error = "The last commit changed since you chose Amend, so nothing was committed. Check the message and choose it again.";
          return this.refresh(cx);
        }
        await this.git(amend ? "Amending the last commit" : "Committing", ["commit", ...(amend ? ["--amend"] : []), "-m", text], cx, push);
      }),
    );
  }

  // Typed on while the hooks ran: that text is the next message.
  /** @param {string} text @param {boolean} push @param {Cx} cx */
  async committed(text, push, cx) {
    this.amend = false;
    this.composing = false; // the Changes pane's message area closes
    if (this.message.value().trim() === text) this.message.set_value("");
    this.filled = Boolean(this.message.value().trim());
    this.keep();
    this.redraw(cx);
    if (!push) return;
    this.status = await git.loadStatus(this.repo);
    await this.pushNow(cx);
  }

  /** @param {Cx} cx */
  toggleAmend(cx) {
    this.amend = this.amend ? false : this.status.oid;
    this.redraw(cx);
    if (!this.amend || this.message.value().trim()) return;
    cx.spawn(async (cx) => {
      this.message.set_value(await git.lastMessage(this.repo));
      this.filled = true;
      this.redraw(cx);
    });
  }

  /** @param {Cx} cx */
  push(cx) {
    cx.spawn((cx) => this.hold(() => this.pushNow(cx)));
  }

  /** @param {Cx} cx */
  async pushNow(cx) {
    try {
      const plan = await git.pushPlan(this.repo, this.status),
        go = (/** @type {boolean} */ force) => this.git(force ? "Force pushing" : `Pushing to ${plan.name}`, plan.args(force), cx);
      if (!plan.ahead) return notify({ title: "Nothing to push", body: `${plan.name} has every commit.`, timeout: 2500 });
      if (!plan.behind) return await go(false);
      this.ask(
        {
          title: `${plan.name} has ${plural(plan.behind, "commit")} you don't have`,
          body: "Pull to take them. Force push replaces them with your commits: right after amending or rebasing your own branch, wrong if someone else pushed. It refuses if the remote moved since your last fetch.",
          buttons: [
            ["Force push", "danger", (cx) => this.command("Force pushing", plan.args(true), cx)],
            ...(this.status.own ? [/** @type {Answer} */ (["Pull", "strong", (cx) => this.pull([], cx)])] : []),
          ],
        },
        cx,
      );
    } catch (e) {
      this.error = this.describe(e);
      this.redraw(cx);
    }
  }

  /** @param {string[]} flags @param {Cx} cx */
  pull(flags, cx) {
    this.withCleanTree("Pulling", ["pull", "--no-edit", ...flags], cx);
  }

  /** @param {"merge" | "rebase"} kind @param {string} name @param {Cx} cx */
  integrate(kind, name, cx) {
    const here = this.status.branch ?? "HEAD";
    if (kind === "merge") this.withCleanTree(`Merging ${name} into ${here}`, ["merge", "--no-edit", name], cx);
    else this.withCleanTree(`Rebasing ${here} onto ${name}`, ["rebase", name], cx);
  }

  // Merge, rebase and pull with uncommitted work: stash it around the command, or don't start.
  /** @param {string} title @param {string[]} args @param {Cx} cx @returns {void} */
  withCleanTree(title, args, cx) {
    const dirty = this.status.files.filter((f) => !f.untracked).length;
    if (!dirty) return this.command(title, args, cx);
    this.ask(
      {
        title: `${plural(dirty, "uncommitted file")}`,
        body: "Git can set these changes aside (stash) and put them back when it is done; what was staged comes back unstaged. Or commit them first.",
        buttons: [["Stash and continue", "strong", (cx) => this.command(title, [args[0], "--autostash", ...args.slice(1)], cx)]],
      },
      cx,
    );
  }

  /** @param {"continue" | "skip" | "abort"} what @param {Cx} cx @returns {void} */
  continueOp(what, cx) {
    const kind = this.op.kind;
    if (what !== "abort") return this.command(`${what === "skip" ? "Skipping the commit" : "Continuing"}`, [kind, `--${what}`], cx);
    this.ask(
      {
        title: `Abort this ${kind}?`,
        body: "The branch goes back to where it was before. Conflicts resolved so far are lost.",
        buttons: [["Abort", "danger", (cx) => this.command("Aborting", [kind, "--abort"], cx)]],
      },
      cx,
    );
  }

  /** @param {Branch} b @param {Cx} cx */
  checkout(b, cx) {
    const own = b.name.slice(b.name.indexOf("/") + 1);
    cx.spawn(async (cx) => {
      if ((await this.git(`Checking out ${b.name}`, b.local ? ["switch", b.name] : ["switch", "-c", own, "--track", b.name], cx)) === 0 && this.view)
        this.leaveView(cx);
    });
  }

  // In this checkout, and not in another one that lies inside it.
  /** @param {string} cwd @returns {boolean} */
  belongs(cwd, root = this.repo?.root) {
    return Boolean(root) && inside(cwd, root) && !(this.worktrees ?? []).some((w) => w.length > root.length && inside(w, root) && inside(cwd, w));
  }

  // ---- dialogs

  /**
   * Asks in a dialog; a button's run goes as the panel's task, with the typed value when there is an input.
   * @param {{ title: string, body?: string, input?: { value?: string, placeholder?: string } | null, buttons: Answer[] }} question
   * @param {Cx} cx
   */
  ask({ title, body = "", input = null, buttons }, cx) {
    this.dialog?.close?.();
    /** @type {Dialog} */
    const d = (this.dialog = { title, body, buttons, error: null, input: null, repo: this.repo, close: null });
    const lines = body ? body.split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / 52)), 0) : 0;
    openDialog(`git-ask-${this.id}-${++asked}`, ({ close }) => this.dialogView(d, close), {
      width: 420,
      height: 16 + 32 + 22 + (lines ? 10 + lines * 18 : 0) + (input ? 10 + CONTROL.field : 0) + 14 + CONTROL.md,
      setup:
        input &&
        (() => {
          const state = (d.input = InputState.new({ value: input.value ?? "", placeholder: input.placeholder ?? "" }));
          state.on("submit", (_e, cx) => this.answer(buttons[0], cx));
          state.on("change", (_e, cx) => {
            d.error = null;
            cx?.notify();
          });
          state.focus();
          return state;
        }),
      onClose: () => {
        d.input?.release();
        if (this.dialog !== d) return;
        this.dialog = null;
        this.act((cx) => {
          this.handle.focus();
          this.redraw(cx);
        });
      },
    });
    this.redraw(cx);
  }

  // A button of the dialog: what it does runs as the panel's task (the dialog's own tasks end with it).
  /** @param {Answer} answer @param {Cx} cx @returns {void} */
  answer([, , fn], cx) {
    const d = this.dialog;
    if (!d) return;
    if (!this.still(d.repo)) return this.closeDialog(cx);
    if (!d.input) {
      this.closeDialog(cx);
      return this.act(fn);
    }
    const value = d.input.value().trim();
    if (!value) return;
    cx.spawn(async (cx) => {
      try {
        if (!(await git.validBranch(this.repo, value))) throw new Error("Not a valid branch name");
      } catch (e) {
        d.error = this.describe(e);
        return cx.notify();
      }
      this.closeDialog(cx);
      this.act(async (cx) => {
        try {
          await fn(cx, value);
        } catch (e) {
          this.error = this.describe(e);
          this.redraw(cx);
        }
      });
    });
  }

  /** @param {Cx} [_cx] */
  closeDialog(_cx) {
    const d = this.dialog;
    if (!d) return;
    this.dialog = null;
    d.close?.();
    this.act((cx) => {
      this.handle.focus();
      this.redraw(cx);
    });
  }

  /** @param {string} from @param {Cx} cx */
  askBranch(from, cx) {
    const at = /^[0-9a-f]{40,}$/.test(from) ? from.slice(0, 7) : from;
    this.ask(
      {
        title: "New branch",
        body: `Starts at ${at} and is checked out.`,
        input: { placeholder: "Branch name" },
        buttons: [["Create", "solid", (cx, name) => this.command(`Creating ${name}`, ["switch", "--no-track", "-c", name, from], cx)]],
      },
      cx,
    );
  }

  /** @param {string} name @param {Cx} cx */
  askRename(name, cx) {
    this.ask(
      {
        title: `Rename ${name}`,
        body: "Only the local branch. Its remote branch keeps the old name.",
        input: { value: name },
        buttons: [
          [
            "Rename",
            "solid",
            async (cx, next) => {
              await git.renameBranch(this.repo, name, next);
              this.refresh(cx);
            },
          ],
        ],
      },
      cx,
    );
  }

  /** @param {Branch} b @param {Cx} cx */
  askDelete(b, cx) {
    this.ask(
      {
        title: `Delete ${b.name}?`,
        body: "Only the local branch.",
        buttons: [
          [
            "Delete",
            "danger",
            (cx) =>
              cx.spawn(async (cx) => {
                try {
                  await git.deleteBranch(this.repo, b.name, false);
                  notify({ title: `Deleted ${b.name}`, timeout: 2500 });
                  this.refresh(cx);
                } catch (e) {
                  if (!/not fully merged/.test(/** @type {any} */ (e).message)) {
                    this.error = this.describe(e);
                    return this.redraw(cx);
                  }
                  this.ask(
                    {
                      title: `${b.name} isn't fully merged`,
                      body: `Its commits may be in no other branch, and deleting it loses them. The last one is ${b.sha.slice(0, 7)}.`,
                      buttons: [["Delete anyway", "danger", (cx) => this.edit(() => git.deleteBranch(this.repo, b.name, true), cx)]],
                    },
                    cx,
                  );
                }
              }),
          ],
        ],
      },
      cx,
    );
  }

  /** @param {{ sha: string, subject: string }} c @param {Cx} cx */
  askReset(c, cx) {
    const go = (/** @type {string} */ mode) => (/** @type {Cx} */ cx) => this.edit(() => git.resetTo(this.repo, c.sha, mode), cx);
    this.ask(
      {
        title: `Reset ${this.status.branch ?? "HEAD"} to ${c.sha.slice(0, 7)}?`,
        body: `“${c.subject}” becomes the last commit. What happens to the commits after it:\nSoft: their changes stay, staged.\nMixed: their changes stay, unstaged.\nHard: their changes and everything uncommitted are lost.`,
        buttons: [
          ["Hard", "danger", go("hard")],
          ["Mixed", "strong", go("mixed")],
          ["Soft", "strong", go("soft")],
        ],
      },
      cx,
    );
  }

  /** @param {{ sha: string, parents: string[], subject: string }} c @param {string} key @param {any} [e] a right-click */
  commitMenu(c, key, e) {
    const busy = this.conflictMode(),
      merge = c.parents.length > 1,
      short = c.sha.slice(0, 7);
    this.menu(
      key,
      [
        { label: "Compare with working tree", disabled: busy, run: (cx) => this.compare(c.sha, short, cx) },
        { label: "New branch from here…", disabled: busy, run: (cx) => this.askBranch(c.sha, cx) },
        { label: "Checkout commit", hint: "detached", disabled: busy, run: (cx) => this.command(`Checking out ${short}`, ["switch", "--detach", c.sha], cx) },
        {
          label: "Cherry-pick to current branch",
          separated: true,
          disabled: busy || merge,
          run: (cx) => this.command(`Cherry-picking ${short}`, ["cherry-pick", c.sha], cx),
        },
        { label: "Revert commit", disabled: busy || merge, run: (cx) => this.command(`Reverting ${short}`, ["revert", "--no-edit", c.sha], cx) },
        { label: "Reset current branch to here…", danger: true, disabled: busy, run: (cx) => this.askReset(c, cx) },
        { label: "Copy hash", separated: true, hint: short, run: (cx) => cx.write_to_clipboard(c.sha) },
        {
          label: "Open on remote",
          run: (cx) =>
            cx.spawn(async (cx) => {
              const url = await git.commitUrl(this.repo, c.sha);
              if (url) cx.open_url(url);
              else notify({ title: "No web page known for this remote", level: "warning", timeout: 3000 });
            }),
        },
      ],
      { e },
    );
  }

  /** @param {GitFile} f @param {any} e a right-click */
  fileMenu(f, e) {
    const wip = this.sel.kind === "wip",
      gone = f.type === "DELETE";
    this.menu(
      `file-${this.id}-${f.path}`,
      [
        ...(wip && this.canToggle(f) ? [{ label: f.check === 1 ? "Unstage" : "Stage", run: (/** @type {Cx} */ cx) => this.toggleStage([f], cx) }] : []),
        { label: "Open in editor", disabled: gone, run: () => this.openFile(f.path) },
        {
          label: "History of this file",
          run: (cx) => {
            this.search.set_value(/\s/.test(f.path) ? `path:"${f.path}"` : `path:${f.path}`);
            this.searchAt = 1;
          },
        },
        { label: "Copy path", run: (cx) => cx.write_to_clipboard(f.path) },
        ...(wip && !f.conflict ? [{ label: "Revert file…", danger: true, separated: true, run: (/** @type {Cx} */ cx) => this.askRevert([f], cx) }] : []),
      ],
      { e },
    );
  }

  // In git's own editor, as a terminal below.
  /** @param {string} path */
  openFile(path) {
    run("pane.split", { direction: "down", argv: ["sh", "-c", 'cd "$1" && eval "$(git var GIT_EDITOR) \\"\\$2\\""', "sh", this.repo.root, path] });
  }

  // ---- agents

  /** The agents working in this checkout. @returns {ReturnType<typeof agentsIn>} */
  workers() {
    const cwd = new Map(panes().map((p) => [p.pane, p.cwd]));
    return agentsIn(this.repo?.root, { on: this.on, source: gitSource()?.pane }).filter((a) => this.belongs(cwd.get(a.pane)));
  }

  /** @param {Cx} cx */
  askAgent(cx) {
    const agent = this.workers().find(takesMessages),
      files = this.status.files.filter((f) => f.conflict).map((f) => `- ${f.path} (${f.why})`);
    if (!agent) return notify({ title: "No free agent in this worktree", body: "Start one in a terminal of this folder.", level: "warning", timeout: 3500 });
    const text = `${this.op?.title ?? "There are git conflicts"}: resolve the conflicts in these files.\n${files.join("\n")}\n\nKeep the intent of both sides. Remove every conflict marker and \`git add\` each resolved file. Don't run \`git ${this.op?.kind ?? "stash"} --continue\`, commit or push: I will check the result first.`;
    cx.spawn(async (cx) => {
      try {
        await send(agent.address, text);
        notify({ title: `Sent to ${agent.program?.name ?? "the agent"}`, timeout: 2500 });
      } catch (e) {
        this.error = (e instanceof Error && e.message) || "Couldn't reach the agent";
      }
      this.redraw(cx);
    });
  }

  // ---- kept between checkouts

  /** @returns {string} */
  stateKey() {
    return `git-panel.${this.on ?? ""}:${this.repo.root}`;
  }

  // The message being written, half-resolved files and a running command outlive the panel. Another panel on the same
  // checkout may have saved its own: only what changed here is written.
  keep() {
    if (!this.repo || !this.status || checking()) return; // before the first look nothing was loaded to compare with
    const op = this.op?.key ?? null,
      open = [...this.conflicts.values()],
      message = this.message.value();
    /** @type {Draft[]} */
    const unopened =
      this.saved?.op === op
        ? (this.saved?.drafts ?? []).filter((d) => !this.conflicts.get(d.path)?.state && (!this.status || this.byPath?.get(d.path)?.conflict))
        : [];
    const drafts = [...open.map((c) => c.draft()).filter(Boolean), ...unopened],
      job = this.job?.saved() ?? null;
    /** @type {SavedState | null} */
    const state = message.trim() || drafts.length || job ? { message, drafts, op, job } : null;
    if (JSON.stringify(this.saved ?? null) === JSON.stringify(state)) return;
    this.saved = state;
    setShared(this.stateKey(), state);
  }

  /** @param {Cx} cx */
  restore(cx) {
    const state = (this.saved = /** @type {SavedState | null} */ (shared(this.stateKey())) ?? null);
    if (!state) return;
    this.message.set_value(state.message ?? "");
    this.filled = Boolean(state.message?.trim());
    if (!state.job) return;
    const job = (this.job = Job.attach(state.job, this.repo));
    cx.spawn((cx) => this.follow(job, cx));
  }

  /** The branch popover's key: its control is marked with anchor(el, branchKey()). */
  branchKey() {
    return `branches-${this.id}`;
  }

  /** @param {import("../ui/popover.js").Placement} [placement] */
  branchMenu(placement = "below-start") {
    togglePopover(this.branchKey(), ({ close, state }) => state.render(colors(), close), {
      width: 420,
      height: HEIGHT,
      placement,
      setup: (cx) => new BranchPopup(cx, this),
    });
  }

  // ---- keys

  /** @param {import("gpui-base").ScrollHandle} scroll @param {string} key */
  reveal(scroll, key) {
    const at = this.placed.get(scroll)?.get(key);
    if (at !== undefined) scroll.scroll_to_item(at);
  }

  /** @param {number} by @param {Cx} cx @returns {void} */
  step(by, cx) {
    if (this.area === "history" && !this.conflictMode()) {
      const rows = this.historyList?.filter((r) => r.sel) ?? [];
      const next = rows[Math.max(0, Math.min(rows.length - 1, rows.findIndex((r) => r.key === this.selKey()) + by))];
      if (!next) return;
      this.reveal(this.historyScroll, next.key);
      return this.select(next.sel, cx);
    }
    const files = this.fileOrder ?? [];
    const next = files[Math.max(0, Math.min(files.length - 1, files.indexOf(this.selected) + by))];
    if (!next) return;
    this.reveal(this.treeScroll, `f:${next}`);
    this.pick(next, cx);
  }

  /** @param {import("gpui-kit").KeyEvent} e @param {Cx} cx @returns {void} */
  key(e, cx) {
    if (e.key === "escape") {
      if (this.dialog) this.closeDialog(cx);
      else if (this.typing) this.handle.focus();
      else if (this.diffOpen && this.width < 700) {
        this.diffOpen = false;
        this.redraw(cx);
      } else return;
      return cx.stop_propagation();
    }
    if (this.typing || this.dialog || e.modifiers.control || e.modifiers.alt || e.modifiers.platform) return;
    const f = this.byPath?.get(this.selected);
    if (e.key === "j" || e.key === "down") this.step(1, cx);
    else if (e.key === "k" || e.key === "up") this.step(-1, cx);
    else if (e.key === "tab") {
      this.area = this.area === "files" ? "history" : "files";
      this.redraw(cx);
    } else if (e.key === "space" && this.sel.kind === "wip" && f) this.toggleStage([f], cx);
    else if (e.key === "c" && this.sel.kind === "wip") this.message.focus();
    else if (e.key === "/") this.search.focus();
    else return;
    cx.stop_propagation();
  }

  // ---- shell

  /** @param {Theme} t @param {Cx} cx @returns {El} */
  render(t, cx) {
    const { left } = this.columns(),
      narrow = this.width < 700,
      solving = this.conflictMode();
    const files = v_flex()
      .min_h(0)
      .w_full()
      .map((el) => (solving ? el.flex_1() : el.h(`${Math.round(this.filesShare() * 1000) / 10}%`).flex_none()))
      .child(div().flex_1().min_h(0).w_full().child(this.parts.files))
      .when(this.sel.kind === "wip" && !this.view, (el) => el.child(div().flex_none().w_full().child(this.parts.form)));
    // What is being committed on top, the history under it.
    const column = v_flex()
      .id("gp-column")
      .h_full()
      .min_w(0)
      .on_size_change((/** @type {import("gpui-kit").Size} */ size) => {
        this.columnHeight = size.height / /** @type {number} */ (settings().zoom ?? 1);
      })
      .child(files)
      .when(!solving, (el) => el.child(this.divider(t, "rows")).child(div().flex_1().min_h(0).w_full().child(this.parts.history)));
    const diff = div().flex_1().min_w(0).h_full().child(this.parts.diff);
    const body = h_flex().flex_1().min_h(0).w_full().items_start();
    let content;
    if (this.noRepo && !this.repo) content = this.noRepoView(t);
    else if (!this.status)
      content = div()
        .flex_1()
        .child(this.error ? "" : this.cwd ? loading("Loading…") : div().p(16).text_color(t.dim).child("No folder"));
    else if (narrow) {
      content = this.diffOpen && this.selected ? body.child(diff) : body.child(column.flex_1());
    } else content = body.child(column.w(left).flex_none()).child(this.divider(t, "left")).child(diff);
    return v_flex()
      .id("git-panel")
      .size_full()
      .min_h(0)
      .relative()
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(12.5)
      .on_size_change((size, cx) => {
        const width = size.width / /** @type {number} */ (settings().zoom ?? 1),
          kind = (/** @type {number} */ w) => [w < 700, Math.round(w / 20)].join();
        if (kind(width) === kind(this.width)) return;
        this.width = width;
        this.relayDiff();
        this.redraw(cx);
      })
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_window_mouse_move((e, cx) => this.dragging(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.dropped(cx))
      .when(Boolean(this.repo) || !this.noRepo, (el) => el.child(this.topBar(t)))
      .when(Boolean(this.view), (el) => el.child(this.viewBar(t)))
      .when(solving, (el) => el.child(this.opBar(t)))
      .when(Boolean(this.job), (el) => el.child(this.jobBar(t)))
      .when(Boolean(this.error), (el) => el.child(this.errorBar(t)))
      .child(content);
  }

  /** @param {Theme} t @returns {El} */
  topBar(t) {
    const s = this.status,
      running = this.job?.state === "running",
      off = !s || running || this.conflictMode() || Boolean(this.view),
      tight = this.width < 820;
    const unpushed = git.syncCounts(s, this.unpushed.size).ahead;
    const canPush = Boolean(s?.oid && s.branch && (!s.own || s.ahead));
    return h_flex()
      .h(40)
      .px(10)
      .gap(tight ? 2 : 4)
      .items_center()
      .flex_none()
      .border_b(1)
      .border_color(t.border)
      .when(this.width >= 1000 && Boolean(this.repo), (el) => el.child(div().px(4).flex_none().text_color(t.muted).child(this.repo.name)))
      .child(
        anchor(
          h_flex()
            .id("gp-branch")
            .h(CONTROL.md)
            .px(9)
            .gap(6)
            .min_w(0)
            .max_w(340)
            .items_center()
            .rounded(RADIUS.control)
            .bg(t.raised)
            .border_1()
            .border_color(t.input)
            .text_size(TEXT.body)
            .cursor_pointer()
            .hover((x) => x.bg(t.hover))
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click(() => {
              if (s) this.branchMenu();
            })
            .child(icon("git-branch", { color: t.muted }))
            .child(
              div()
                .min_w(0)
                .truncate()
                .child(
                  this.view ? this.view.name : s ? (s.branch ?? (this.op?.head ? `${this.op.head} · rebasing` : `detached ${s.oid?.slice(0, 7) ?? ""}`)) : "…",
                ),
            )
            .child(icon("chevron-down", { size: ICON.sm, color: t.dim })),
          this.branchKey(),
        ),
      )
      .when(Boolean(!this.view && (s?.ahead || s?.behind)), (el) =>
        el.child(
          div()
            .px(5)
            .flex_none()
            .text_size(TEXT.meta)
            .text_color(t.dim)
            .tooltip(`${s.ahead} to push, ${s.behind} to pull (${s.upstream})`)
            .child(`↑${s.ahead} ↓${s.behind}`),
        ),
      )
      .child(div().flex_1())
      .child(button("gp-fetch", "Fetch", (_e, cx) => this.command("Fetching", ["fetch", "--prune"], cx), { kind: "ghost", disabled: off }))
      .child(
        h_flex()
          .flex_none()
          .child(
            button("gp-pull", s?.behind ? `Pull ${s.behind}` : "Pull", (_e, cx) => this.pull([], cx), {
              disabled: off || !s?.upstream,
              kind: s?.behind ? "secondary" : "ghost",
            }),
          )
          .child(
            iconButton(
              "gp-pull-more",
              "chevron-down",
              "Pull options",
              () =>
                this.menu(`pull-${this.id}`, [
                  { label: "Pull and merge", run: (cx) => this.pull(["--no-rebase"], cx) },
                  { label: "Pull and rebase", run: (cx) => this.pull(["--rebase"], cx) },
                  { label: "Pull, fast-forward only", run: (cx) => this.pull(["--ff-only"], cx) },
                ]),
              { disabled: off || !s?.upstream, popover: `pull-${this.id}` },
            ),
          ),
      )
      .child(
        button("gp-push", unpushed ? `Push ${unpushed}` : "Push", (_e, cx) => this.push(cx), {
          disabled: off || !canPush,
          kind: canPush && !off ? "secondary" : "ghost",
        }),
      );
  }

  /** @param {Theme} t @returns {El} */
  viewBar(t) {
    const b = this.view.branch,
      own = b.twin ?? b,
      here = this.status?.branch ?? "a detached commit";
    return h_flex()
      .h(34)
      .px(12)
      .gap(8)
      .items_center()
      .flex_none()
      .bg(tint(t.accent, 0.07))
      .border_b(1)
      .border_color(t.border)
      .text_size(TEXT.body)
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(`Only looking: ${here} is still checked out here`))
      .child(
        button("gv-checkout", "Checkout", (_e, cx) => this.checkout(own, cx), {
          size: "sm",
          disabled: this.job?.state === "running" || Boolean(own.worktree),
          tip: own.worktree ? "Already checked out in a worktree" : `Switch this folder to ${own.name}`,
        }),
      )
      .child(button("gv-back", `Back to ${here}`, (_e, cx) => this.leaveView(cx), { kind: "ghost", size: "sm" }));
  }

  /** @param {Theme} t @returns {El} */
  opBar(t) {
    const open = this.status.files.filter((f) => this.unsolved(f)),
      left = open.length,
      met = this.met.size,
      op = this.op,
      running = this.job?.state === "running";
    return h_flex()
      .min_h(40)
      .py(6)
      .px(12)
      .gap(8)
      .items_center()
      .flex_none()
      .flex_wrap()
      .bg(tint(t.ansi3, 0.08))
      .border_b(1)
      .border_color(t.border)
      .child(
        div()
          .size(8)
          .flex_none()
          .rounded(4)
          .bg(left ? t.ansi3 : t.ansi2),
      )
      .child(
        div()
          .min_w(0)
          .truncate()
          .child(op?.title ?? "Conflicts in the working tree"),
      )
      .child(
        div()
          .flex_none()
          .text_color(t.muted)
          .child(
            [op?.steps && `commit ${op.step} of ${op.steps}`, met ? `${met - left} of ${plural(met, "file")} resolved` : "no conflicts"]
              .filter(Boolean)
              .join(" · "),
          ),
      )
      .child(div().flex_1())
      .when(Boolean(op) && op?.kind !== "merge", (el) =>
        el.child(button("gp-skip", "Skip commit", (_e, cx) => this.continueOp("skip", cx), { kind: "ghost", disabled: running })),
      )
      .when(Boolean(op), (el) =>
        el.child(button("gp-abort", "Abort", (_e, cx) => this.continueOp("abort", cx), { kind: "danger", disabled: running })).child(
          button("gp-continue", "Continue", (_e, cx) => this.continueOp("continue", cx), {
            kind: "primary",
            disabled: running || left > 0,
            tip: left ? "Resolve and stage every file first" : undefined,
          }),
        ),
      );
  }

  /** @param {Theme} t @returns {El} */
  jobBar(t) {
    const j = this.job,
      running = j.state === "running",
      took = Math.floor((Date.now() - j.started) / 1000),
      open = !running || this.showOutput;
    const lines = j.output.split("\n").slice(-200);
    return v_flex()
      .flex_none()
      .border_b(1)
      .border_color(t.border)
      .bg(running ? t.surface : tint(t.ansi1, 0.07))
      .child(
        h_flex()
          .h(34)
          .px(12)
          .gap(8)
          .items_center()
          .child(running ? icon("loader-circle", { size: ICON.sm, color: t.muted }).spin(900) : div().size(8).rounded(4).bg(t.ansi1))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .child(running ? `${j.cancelled ? "Cancelling" : j.title}…${took > 2 ? `  ${took}s` : ""}` : `${j.title}: ${j.state}`),
          )
          .when(running, (el) =>
            el
              .child(
                button(
                  "gj-out",
                  this.showOutput ? "Hide output" : "Output",
                  (_e, cx) => {
                    this.showOutput = !this.showOutput;
                    this.redraw(cx);
                  },
                  { kind: "ghost", size: "sm" },
                ),
              )
              .child(
                button("gj-term", "Open terminal", () => run("terminal.peek", { terminal: j.address }), {
                  kind: "ghost",
                  size: "sm",
                  disabled: !j.address,
                  tip: "To answer a prompt, such as a passphrase",
                }),
              )
              .child(
                button(
                  "gj-cancel",
                  "Cancel",
                  (_e, cx) => {
                    cx.spawn((/** @type {Cx} */ cx) => j.cancel(cx));
                    this.redraw(cx);
                  },
                  { kind: "ghost", size: "sm", disabled: j.cancelled || !j.address },
                ),
              ),
          )
          .when(!running, (el) =>
            el.child(button("gj-copy", "Copy output", (_e, cx) => cx.write_to_clipboard(j.output), { kind: "ghost", size: "sm" })).child(
              iconButton(
                "gj-close",
                "x",
                "Dismiss",
                (_e, cx) => {
                  this.job = null;
                  this.redraw(cx);
                },
                { size: "sm" },
              ),
            ),
          ),
      )
      .when(open && Boolean(j.output), (el) =>
        el.child(
          v_flex()
            .id("gj-text")
            .max_h(190)
            .overflow_y_scroll()
            .px(12)
            .pb(8)
            .font_family(this.mono)
            .text_size(TEXT.meta)
            .text_color(t.muted)
            .children(
              lines.map((l) =>
                div()
                  .flex_shrink_0()
                  .whitespace_normal()
                  .child(l || " "),
              ),
            ),
        ),
      );
  }

  /** @param {Dialog} d @param {() => void} close @returns {El} */
  dialogView(d, close) {
    d.close = close;
    const t = colors();
    return v_flex()
      .id("gd")
      .size_full()
      .p(16)
      .gap(10)
      .bg(t.popover)
      .rounded(RADIUS.dialog)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .child(
        div()
          .text_size(TEXT.title + 0.5)
          .font_semibold()
          .whitespace_normal()
          .child(d.title),
      )
      .when(Boolean(d.body), (el) =>
        el.child(
          v_flex()
            .gap(3)
            .text_color(t.muted)
            .children(d.body.split("\n").map((l) => div().whitespace_normal().child(l))),
        ),
      )
      .when(Boolean(d.input), (el) => el.child(field("gd-input", Input.new(d.input).w_full().text_color(t.foreground), { focused: true, invalid: d.error })))
      .child(div().flex_1())
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(button("gd-cancel", "Cancel", () => this.closeDialog(), { kind: "ghost" }))
          .children(d.buttons.map((b, i) => button(`gd-${i}`, b[0], (_e, cx) => this.answer(b, cx), { kind: ANSWER[b[1]] }))),
      );
  }
}
