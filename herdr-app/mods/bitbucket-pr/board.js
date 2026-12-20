import { div } from "gpui-kit";
import { v_flex, h_flex, TextView, InputState, Input, Scrollbar, ScrollHandle } from "gpui-base";
import { notify, settings, run, spaces, panes, agents, checking, exec, knownAgents, readTextFile, writeTextFile, appHome } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { activeSpace, config, openSide, sideShown, takeFocus } from "./lib/panels/panels.js";
import { openDialog } from "./lib/ui/popover.js";
import { openMenu } from "./lib/ui/menu.js";
import { HEIGHT, ICON, RADIUS, TEXT, colors, mono, tint } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import {
  button,
  callout,
  count,
  dot,
  empty,
  fact,
  failure,
  field,
  iconButton,
  loading,
  radio,
  row,
  row2,
  section,
  tabs,
  tag,
  textarea,
  textareaState,
} from "./lib/ui/controls.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof colors>} Theme
 * @typedef {import("./lib/ui/tokens.js").Color} Color
 * @typedef {import("./lib/ui/tokens.js").Tone} Tone
 * @typedef {import("./lib/ui/menu.js").MenuItem} MenuItem
 * @typedef {ReturnType<typeof textareaState>} TextareaState
 * @typedef {ReturnType<typeof jira>} JiraApi
 * @typedef {import("./lib/clients/jira.js").JiraBoard} JiraBoard
 * @typedef {Awaited<ReturnType<JiraApi["card"]>>} JiraCard a Jira issue as a board card
 * @typedef {Awaited<ReturnType<JiraApi["issue"]>>} IssueDetail a Jira issue for the detail pane
 * @typedef {Awaited<ReturnType<JiraApi["transitions"]>>[number]} Transition
 * @typedef {Awaited<ReturnType<typeof myPullRequests>>[number]} MyPr one of my open PRs
 * @typedef {"AUTHOR" | "REVIEWER"} PrRole
 * @typedef {Partial<JiraCard> & { key: string, summary: string, prOnly?: MyPr }} Card a card: a Jira issue, or a PR without one
 *   (prOnly; its key is the branch's task key or "PR #id")
 * @typedef {{ name: string, statusIds: string[] }} BoardColumn
 * @typedef {{ name: string, cards: Card[] }} Column
 * @typedef {{ id: string, name: string, source: "jql" | "board", jql?: string, board?: number | string, quickFilter?: number | null,
 *   prs: PrRole[], columns: "status" | "board" | "category", hide: string[] }} BoardViewDef a view of board.json: a JQL or a
 *   Jira board, the PRs shown beside, how cards go into columns and the statuses hidden
 * @typedef {{ defaultView: string, columnsBoard: number | string | null, firstMessage: string, views: BoardViewDef[] }} BoardFile
 *   board.json
 * @typedef {{ issues?: Card[] | null, columns?: BoardColumn[] | null, at?: number, error?: string, loading?: boolean }} ViewData
 *   a view's issues as last loaded
 * @typedef {{ path: string, dir: string, repo: string, key: string | null }} LocalWorktree a worktree of a work repository
 * @typedef {{ path: string, name: string }} LocalRepo a work repository
 * @typedef {{ key: string, data?: IssueDetail, loading: boolean, error?: string, tab: string, comment?: TextareaState }} OpenIssue
 * @typedef {{ q: string, found: Card[] | null, loading: boolean, error: string | null, at: number }} Find a search and its hits
 * @typedef {{ id: number, name: string, type: string }} FoundBoard
 * @typedef {{ input: InputState, found: FoundBoard[] | null, loading: boolean, error: string | null, asked?: string }} Picker
 *   a search among Jira's boards
 * @typedef {{ id: string, label: string, argv: (prompt: string) => string[] }} Launcher an agent a session can start with
 * @typedef {{ kind: string, close?: () => void, redraw?: () => void, message?: TextareaState, branchInput?: InputState,
 *   name?: InputState, jql?: TextareaState }} DialogBase a dialog's data; its fields are released when it closes
 * @typedef {DialogBase & { kind: "settings", columns: Picker | null, add?: Picker }} SettingsDialog
 * @typedef {DialogBase & { kind: "start", card: Card, wt: LocalWorktree | null, pr: MyPr | null, reviewing: boolean,
 *   repo: string | null, repos: string[], why: string | null, agent: string | null, agents: { id: string | null, label: string }[],
 *   launchers: Launcher[], showOther?: boolean }} StartDialog
 * @typedef {DialogBase & { kind: "view", isNew: boolean, draft: BoardViewDef,
 *   check: { loading?: boolean, count?: number, error?: string } | null, info?: JiraBoard, picker?: Picker | null }} ViewDialog
 * @typedef {SettingsDialog | StartDialog | ViewDialog} Dialog
 * @typedef {{ id: string | number | null, label: string }} Option a choice of options(); null is "None"
 */
import { methodOf, fill } from "./lib/config/workbench-config.js";
import { publish } from "./lib/config/workbench.js";
import { readJson, updateJson } from "./lib/config/store.js";
import { prefsOf, providerOf } from "./lib/agents/providers.js";
import { worktreesOf } from "./lib/worktrees/worktrees-git.js";
import { jira, readJiraToken, saveJiraToken, DEFAULT_JIRA } from "./lib/clients/jira.js";
import { readToken, myPullRequests } from "./lib/clients/bitbucket.js";
import { OPEN_TASK, chooser, movesToggled, openMoves } from "./task.js";

const KEY_RE = /\b([A-Z][A-Z0-9]+-\d+)\b/;
/** @param {string | null | undefined} text @returns {string | null} the Jira key in it */
const keyIn = (text) => KEY_RE.exec(text ?? "")?.[1] ?? null;
const FILE = () => `${appHome()}/board.json`;
const STATE = "bitbucket-pr.board-state";
const PR_COLUMN = "Pull requests";
const tabNow = () => activeSpace()?.tabs.find((tb) => tb.active)?.id;
/** @returns {{ board?: { firstMessage?: string } }} */
const workbench = () => /** @type {any} */ (config());

/** @param {string} text @param {Color} [color] */
const say = (text, color) =>
  div()
    .text_size(TEXT.meta)
    .text_color(color ?? colors().dim)
    .child(text);
// A task's type: the kit's dot, squared, in the type's color.
/** @param {Color} color */
const square = (color) =>
  dot("idle")
    .rounded(RADIUS.badge / 2)
    .bg(color);
/** @param {string} text */
const keyText = (text) => div().font_family(mono()).text_size(TEXT.meta).text_color(colors().muted).child(text);
/** @param {string} text */
const branchText = (text) =>
  h_flex()
    .gap(4)
    .items_center()
    .min_w(0)
    .text_size(TEXT.meta)
    .text_color(colors().dim)
    .child(icon("git-branch", { size: ICON.sm }))
    .child(div().min_w(0).truncate().child(text));

// What any Jira can show; the person's own views and boards are in board.json. The first message of a session is
// Workbench's (workbench.json board.firstMessage); this one only stands in while it has none.
/** board.json while it is absent, and what it lacks. @type {BoardFile} */
export const DEFAULT_BOARD = {
  defaultView: "my-work",
  columnsBoard: null,
  firstMessage: "{key} — {url}",
  views: [
    {
      id: "my-work",
      name: "My work",
      source: "jql",
      jql: "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC",
      prs: [],
      columns: "status",
      hide: [],
    },
    {
      id: "reported",
      name: "Reported by me",
      source: "jql",
      jql: "reporter = currentUser() AND statusCategory != Done ORDER BY updated DESC",
      prs: [],
      columns: "status",
      hide: [],
    },
  ],
};

/** @type {Record<string, string>} */
const CATEGORY = { new: "To do", indeterminate: "In progress", done: "Done" };
/** @param {string} s */
const slug = (s) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

/**
 * Columns for a view: the Jira board's (status ids per column), by status name, or by category; the PRs last.
 * @param {Pick<BoardViewDef, "hide" | "columns">} view
 * @param {Card[]} issues
 * @param {BoardColumn[] | null | undefined} boardColumns
 * @param {Card[]} prOnly
 * @returns {Column[]} the columns with cards
 */
export function layoutColumns(view, issues, boardColumns, prOnly) {
  const hide = new Set(view.hide ?? []);
  const shown = issues.filter((i) => !hide.has(i.status));
  /** @type {Column[]} */
  const cols = [];
  /** @param {string} name @param {Card} card */
  const put = (name, card) => {
    let col = cols.find((c) => c.name === name);
    if (!col) cols.push((col = { name, cards: [] }));
    col.cards.push(card);
  };
  if (view.columns === "board" && boardColumns?.length) {
    for (const c of boardColumns) cols.push({ name: c.name, cards: [] });
    for (const i of shown) put(boardColumns.find((c) => c.statusIds.includes(i.statusId))?.name ?? i.status, i);
  } else if (view.columns === "category") {
    for (const name of Object.values(CATEGORY)) cols.push({ name, cards: [] });
    for (const i of shown) put(CATEGORY[i.category] ?? "Other", i);
  } else {
    /** @type {Record<string, number>} */
    const order = { new: 0, indeterminate: 1, done: 2 };
    for (const i of [...shown].sort((a, b) => (order[a.category] ?? 1) - (order[b.category] ?? 1))) put(i.status, i);
  }
  for (const p of prOnly) put(PR_COLUMN, p);
  return cols.filter((c) => c.cards.length);
}

/** The Tasks board: Jira views as columns, search, a task's details, sessions started from a card. */
export class BoardView {
  /**
   * @param {Cx} cx
   * @param {{ key: unknown, config: () => Partial<import("./lib/config/workbench.js").Services>, ago: (ms: number) => string,
   *   openReview: (pr: MyPr) => void }} options key: the mod's shared keys; config: the services' settings;
   *   ago: a time as "5 min ago"; openReview: opens a PR's review
   */
  constructor(cx, { key, config, ago, openReview }) {
    this.KEY = key;
    this.appConfig = config;
    this.ago = ago;
    this.openReview = openReview;
    this.width = 1200;
    this.height = 800;
    this.hitScroll = ScrollHandle.new();
    this.board = DEFAULT_BOARD;
    /** @type {string | null} */
    this.boardText = null;
    const saved = shared(STATE) ?? { selected: null, folded: [] };
    /** @type {string | null} */
    this.viewId = null; // the one picked since the start; else the default
    this.selected = saved.selected ?? null;
    this.folded = new Set(saved.folded ?? []); // names of the statuses folded in the narrow list
    /** @type {Map<string, ViewData>} */
    this.data = new Map(); // viewId -> its issues
    /** @type {Map<string, number | null>} */
    this.counts = new Map(); // viewId -> number
    /** @type {BoardColumn[] | null} */
    this.columns = null; // the columns board's columns
    /** @type {string | null} */
    this.columnsName = null;
    /** @type {Record<PrRole, MyPr[]> | null} */
    this.prs = null;
    /** @type {LocalWorktree[]} */
    this.worktrees = [];
    /** @type {LocalRepo[]} */
    this.repos = [];
    /** @type {OpenIssue | null} */
    this.issue = null;
    /** @type {Dialog | null} */
    this.dialog = null; // the open dialog's data
    /** @type {Find | null} */
    this.find = null; // the search
    /** @type {{ mine: boolean, open: boolean }} */
    this.filters = { mine: false, open: false };
    this.typing = false;
    this.query = InputState.new({ placeholder: "Search tasks: words, key or link" });
    this.query.on("change", (_e, cx) => this.search(cx));
    this.query.on("submit", (_e, cx) => {
      const c = this.hits()[this.find?.at ?? 0];
      if (c) this.openIssue(c.key, cx);
    });
    this.query.on("focus", () => {
      this.typing = true;
    });
    this.query.on("blur", () => {
      this.typing = false;
    });
    /** @type {string | null} */
    this.error = null;
    /** @type {string | null} */
    this.me = null;
    /** @type {string | null} */
    this.myName = null;
    /** @type {{ pr: number | undefined, tab: string | undefined } | null} */
    this.from = null; // the PR panel the open task came from
    /** @type {number | undefined} */
    this.askedTask = undefined;
    /** @type {"comment" | "transitions" | "move" | "token" | null} */
    this.busy = null;
    /** @type {string | null} */
    this.hoverView = null;
    /** @type {string | null} */
    this.hoverCard = null;
    this.handle = cx.focus_handle();
    this.born = Date.now();
    this.choose = chooser(cx);
    this.tokenInput = InputState.new({ placeholder: "Jira personal access token" });
    this.tokenInput.set_masked(true);
    if (checking()) return;
    this.start(cx);
    let seen = Date.now();
    cx.timer.every(200, (cx) => {
      if (sideShown() !== "tasks") {
        // Left for the PR: the board gets ready out of view, so that neither flashes before the other.
        if (this.from?.tab === tabNow() && !this.askedFor()) {
          this.from = null;
          this.closeIssue(cx);
        }
        return;
      }
      // A task the PR panel asked for: alone, with a way back there. The Tasks button brings the board again.
      const fresh = this.askedFor();
      this.askedTask = shared(OPEN_TASK)?.at;
      if (takeFocus("tasks", this)) {
        this.handle.focus();
        if (this.from && !fresh) {
          this.from = null;
          this.closeIssue(cx);
        }
      }
      if (fresh) {
        this.from = { pr: fresh.pr, tab: tabNow() };
        this.openIssue(fresh.key, cx);
      }
      if (Date.now() - seen > 120_000) {
        seen = Date.now();
        this.refresh(cx);
      }
    });
  }

  /** Jira's address. @returns {string} */
  server() {
    return this.appConfig().jira ?? DEFAULT_JIRA;
  }

  /** The view shown: the one picked, else the default. @returns {BoardViewDef} */
  view() {
    return this.board.views.find((v) => v.id === this.viewId) ?? this.board.views.find((v) => v.id === this.board.defaultView) ?? this.board.views[0];
  }

  /** Keeps the selected task and the folds in shared state. */
  save() {
    setShared(STATE, { selected: this.selected, folded: [...this.folded] });
  }

  /** An error as text. @param {unknown} e @returns {string} */
  describe(e) {
    return String(/** @type {Error} */ (e)?.message ?? e);
  }

  /** Reads board.json (DEFAULT_BOARD while it is absent). */
  async readBoard() {
    const text = await readTextFile(FILE()).catch(() => /** @type {string | null} */ (null));
    if (text === null) {
      this.board = DEFAULT_BOARD;
      return;
    }
    this.boardText = text;
    try {
      const parsed = JSON.parse(text);
      this.board = { ...DEFAULT_BOARD, ...parsed, views: parsed.views?.length ? parsed.views : DEFAULT_BOARD.views };
    } catch (e) {
      this.error = `board.json is not valid JSON: ${this.describe(e)}`;
    }
  }

  /** Writes board.json over the text it was read from. */
  async writeBoard() {
    const next = JSON.stringify(this.board, null, 2) + "\n";
    await writeTextFile(FILE(), next, this.boardText);
    this.boardText = next;
  }

  /** A Jira client, or null without a token. @returns {Promise<JiraApi | null>} */
  async api() {
    const token = await readJiraToken(this.server());
    this.connected = Boolean(token);
    return token ? jira(this.server(), token) : null;
  }

  /** Reads board.json and the token, then loads everything. @param {Cx} cx */
  start(cx) {
    cx.spawn(async (cx) => {
      await this.readBoard();
      const api = await this.api();
      if (!api) {
        this.needsToken = true;
        cx.notify();
        return;
      }
      if (!this.me) {
        const m = await api.myself().catch(() => /** @type {import("./lib/clients/jira.js").JiraUser | null} */ (null));
        this.me = m?.name ?? null;
        this.myName = m?.displayName ?? null;
      }
      this.scanLocal(cx);
      this.loadPrs(cx);
      this.loadColumns(cx);
      this.loadView(this.view(), cx);
      this.loadCounts(cx);
      if (this.selected) this.openIssue(this.selected, cx);
      cx.notify();
    });
  }

  /** Loads the shown view, the PRs, the worktrees and the counts again. @param {Cx} cx */
  refresh(cx) {
    if (!this.connected) return;
    this.data.delete(this.view().id);
    this.scanLocal(cx);
    this.loadPrs(cx);
    this.loadView(this.view(), cx);
    this.loadCounts(cx);
  }

  /** Work repositories and their worktrees, as git lists them (whatever tool made them). @param {Cx} cx */
  scanLocal(cx) {
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", 'for d in "$HOME"/Projects/work/*/; do [ -d "$d.git" ] && echo "$d"; done']).catch(
        () => /** @type {import("herdr").ExecResult | null} */ (null),
      );
      if (!r) return;
      this.repos = r.stdout
        .split("\n")
        .filter((l) => l.startsWith("/"))
        .map((p) => ({ path: p.replace(/\/$/, ""), name: p.replace(/\/$/, "").split("/").at(-1) }));
      const lists = await Promise.all(
        this.repos.map((repo) =>
          worktreesOf(repo.path)
            .then((l) =>
              l
                .filter((w) => !w.main)
                .map((w) => ({
                  path: w.path,
                  dir: w.branch,
                  repo: repo.name,
                  key: keyIn(w.branch),
                })),
            )
            .catch(() => /** @type {LocalWorktree[]} */ ([])),
        ),
      );
      this.worktrees = lists.flat();
      cx.notify();
    });
  }

  /** Loads my open PRs, as author and as reviewer. @param {Cx} cx */
  loadPrs(cx) {
    cx.spawn(async (cx) => {
      try {
        const server = this.appConfig().server,
          token = await readToken(server);
        if (!token) return;
        const [AUTHOR, REVIEWER] = await Promise.all([myPullRequests(server, token, "AUTHOR"), myPullRequests(server, token, "REVIEWER")]);
        this.prs = { AUTHOR, REVIEWER };
      } catch {}
      cx.notify();
    });
  }

  /** Loads a view's issues. @param {BoardViewDef} view @param {Cx} cx */
  loadView(view, cx) {
    if (this.data.get(view.id)?.loading) return;
    this.data.set(view.id, { ...(this.data.get(view.id) ?? {}), loading: true });
    cx.spawn(async (cx) => {
      try {
        const api = await this.api();
        /** @type {Card[]} */
        let issues,
          /** @type {BoardColumn[] | null} */
          columns = null;
        if (view.source === "board") {
          const board = await api.board(view.board);
          columns = board.columns;
          issues = await api.boardIssues(board, view.quickFilter);
        } else issues = await api.search(view.jql);
        this.data.set(view.id, { issues, columns, at: Date.now() });
        this.counts.set(view.id, issues.filter((i) => !(view.hide ?? []).includes(i.status)).length);
      } catch (e) {
        this.data.set(view.id, { issues: this.data.get(view.id)?.issues ?? null, error: this.describe(e), at: Date.now() });
      }
      cx.notify();
    });
  }

  /** Columns of the JQL views: those of the board chosen in the settings. @param {Cx} cx */
  loadColumns(cx) {
    const id = this.board.columnsBoard;
    this.columns = this.columnsName = null;
    if (!id) return;
    cx.spawn(async (cx) => {
      const b = await (await this.api()).board(id).catch(() => /** @type {JiraBoard | null} */ (null));
      if (!b || this.board.columnsBoard !== id) return;
      this.columns = b.columns;
      this.columnsName = b.name;
      this.dialog?.redraw?.();
      cx.notify();
    });
  }

  // ---- search

  /** Searches Jira for what the search field says, a moment after the typing stops. @param {Cx} cx */
  search(cx) {
    const q = this.query.value().trim();
    if (!q) {
      this.find = null;
      cx.notify();
      return;
    }
    /** @type {Find} */
    const find = (this.find = { q, found: this.find?.found ?? null, loading: true, error: null, at: 0 });
    cx.notify();
    cx.timer.after(300, (cx) => {
      if (this.find !== find) return; // typed on
      cx.spawn(async (cx) => {
        try {
          const found = await (await this.api()).find(q, this.filters);
          if (this.find === find) find.found = found;
        } catch (e) {
          if (this.find === find) Object.assign(find, { found: [], error: this.describe(e) });
        }
        find.loading = false;
        cx.notify();
      });
    });
  }

  /** The loaded tasks that match the search. @returns {Card[]} */
  hitsHere() {
    const words = this.find.q.toLowerCase().split(/\s+/),
      /** @type {Set<string>} */
      seen = new Set();
    return [...this.data.values()]
      .flatMap((d) => d.issues ?? [])
      .filter(
        (c) =>
          !seen.has(c.key) &&
          seen.add(c.key) &&
          words.every((w) => `${c.key} ${c.summary}`.toLowerCase().includes(w)) &&
          (!this.filters.open || c.category !== "done") &&
          (!this.filters.mine || c.assigneeName === this.me),
      );
  }

  /** Tasks already here that match, then the rest of Jira. @returns {Card[]} */
  hits() {
    if (!this.find) return [];
    const here = this.hitsHere(),
      keys = new Set(here.map((c) => c.key));
    return [...here, ...(this.find.found ?? []).filter((c) => !keys.has(c.key))];
  }

  /** Clears the search. @param {Cx} cx */
  stopSearch(cx) {
    this.query.set_value("");
    this.find = null;
    this.handle.focus();
    cx.notify();
  }

  /** The search's hits, with its filters. @param {Theme} t @returns {El} */
  searchView(t) {
    const f = this.find,
      hits = this.hits(),
      here = this.hitsHere().length;
    /** @param {string} id @param {string} label @param {"mine" | "open"} name */
    const chip = (id, label, name) =>
      button(
        id,
        label,
        (_e, cx) => {
          this.filters[name] = !this.filters[name];
          this.search(cx);
        },
        { size: "sm", kind: this.filters[name] ? "secondary" : "ghost", icon: this.filters[name] ? "check" : undefined },
      );
    /** @param {Card} c @param {number} n */
    const hit = (c, n) =>
      div()
        .w_full()
        .flex_shrink_0()
        .rounded(RADIUS.control)
        .border_1()
        .border_color(n === f.at ? t.input : tint(t.input, 0))
        .child(this.card(t, c, c.status));
    return v_flex()
      .flex_1()
      .min_w(0)
      .h_full()
      .min_h(0)
      .child(
        h_flex()
          .flex_none()
          .px(12)
          .pt(10)
          .pb(6)
          .gap(6)
          .items_center()
          .child(chip("bd-f-mine", "Mine", "mine"))
          .child(chip("bd-f-open", "Not done", "open"))
          .child(div().flex_1())
          .child(say(f.loading ? "Searching Jira…" : `${hits.length} found`)),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("bd-hits")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .track_scroll(this.hitScroll)
              .gap(2)
              .px(10)
              .pb(12)
              .children([
                ...(here ? [section("bd-sec-here", "On my boards", { count: here }).px(6).pt(4).flex_shrink_0()] : []),
                ...hits.slice(0, here).map(hit),
                ...(hits.length > here
                  ? [
                      section("bd-sec-jira", "In Jira", { count: hits.length - here })
                        .px(6)
                        .pt(8)
                        .flex_shrink_0(),
                    ]
                  : []),
                ...hits.slice(here).map((c, n) => hit(c, here + n)),
                ...(f.error
                  ? [failure("Jira didn’t answer the search", { text: f.error })]
                  : !hits.length && !f.loading
                    ? [empty({ icon: "search", title: "Nothing found" })]
                    : []),
              ]),
          )
          .child(Scrollbar.vertical("bd-hits").absolute().inset_0()),
      );
  }

  // ---- settings: the view Tasks open with, Jira boards, the first message

  /** Opens the Tasks settings. */
  openSettings() {
    /** @type {SettingsDialog} */
    const d = { kind: "settings", columns: null };
    this.showDialog(d, (t) => this.settingsDialog(t, d), {
      height: 640,
      setup: () => {
        return { message: textareaState({ value: this.firstMessage(), maxRows: 6 }), add: this.boardPicker() };
      },
    });
  }

  // A dialog over the window. Its fields are made in the dialog's copy (setup), so they type there; what it
  // changes on the board runs here (onBoard), and d.redraw() draws the dialog again after it.
  /**
   * @template {Dialog} D
   * @param {D} d
   * @param {(t: Theme, d: D) => El} draw
   * @param {{ height: number, setup?: (cx: Cx) => Partial<D> }} options
   */
  showDialog(d, draw, { height, setup }) {
    this.dialog = d;
    openDialog(
      `bd-${d.kind}`,
      ({ close }) => {
        d.close = close;
        return draw(colors(), d);
      },
      {
        width: 600,
        height,
        setup: (cx) => {
          Object.assign(d, setup?.(cx) ?? {});
          d.redraw = chooser(cx)(() => {});
          return d;
        },
        onClose: () => {
          for (const state of [d.message, d.branchInput, d.name, d.jql]) state?.release?.();
          if (this.dialog === d) this.dialog = null;
        },
      },
    );
  }

  /** Closes the open dialog. */
  closeDialog() {
    this.dialog?.close?.();
  }

  /**
   * A handler for the dialog that runs fn with the board's cx, then redraws the dialog.
   * @param {Dialog} d
   * @param {(cx: Cx) => void} fn
   * @returns {() => void}
   */
  onBoard(d, fn) {
    return this.choose((cx) => {
      fn(cx);
      d.redraw?.();
    });
  }

  /** A dialog: its head, a scrolling body and its buttons. @param {Theme} t @param {string} id @param {El} head @param {El[]} body @param {El[]} foot @returns {El} */
  dialogFrame(t, id, head, body, foot) {
    return v_flex()
      .id(id)
      .size_full()
      .p(16)
      .gap(14)
      .rounded(RADIUS.dialog)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .child(head)
      .child(
        v_flex()
          .id(`${id}-body`)
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .gap(14)
          .children(body.map((x) => x.flex_shrink_0())),
      )
      .child(h_flex().gap(8).justify_end().children(foot));
  }

  /** A search among Jira's boards by name. @returns {Picker} */
  boardPicker() {
    /** @type {Picker} */
    const p = { input: InputState.new({ placeholder: "Find a Jira board by name" }), found: null, loading: false, error: null };
    p.input.on("change", (_e, cx) => {
      const name = (p.asked = p.input.value().trim());
      p.error = null;
      if (!name) {
        p.found = null;
        cx.notify();
        return;
      }
      p.loading = true;
      cx.notify();
      cx.timer.after(300, (cx) => {
        if (p.asked !== name) return;
        cx.spawn(async (cx) => {
          try {
            const found = await (await this.api()).boards(name);
            if (p.asked === name) p.found = found.map((b) => ({ id: b.id, name: b.name.trim(), type: b.type }));
          } catch (e) {
            p.error = this.describe(e);
          }
          if (p.asked === name) p.loading = false;
          cx.notify();
        });
      });
    });
    return p;
  }

  /** A board picker's field and hits. @param {Theme} t @param {string} id @param {Picker} p @param {(board: FoundBoard, cx: Cx) => void} onPick @returns {El} */
  pickerView(t, id, p, onPick) {
    const note = (/** @type {string} */ text) => div().px(8).py(5).text_color(t.dim).whitespace_normal().child(text);
    return v_flex()
      .child(field(`${id}-q`, Input.new(p.input).w_full().text_color(t.foreground), { icon: "search" }))
      .when(Boolean(p.found || p.loading || p.error), (el) =>
        el.child(
          v_flex()
            .id(`${id}-list`)
            .mt(4)
            .p(4)
            .max_h(HEIGHT.md * 6)
            .overflow_y_scroll()
            .rounded(RADIUS.menu)
            .border_1()
            .border_color(t.input)
            .children(
              p.error
                ? [note(p.error)]
                : p.loading && !p.found
                  ? [note("Searching…")]
                  : !p.found.length
                    ? [note("No such board")]
                    : p.found.map((b) =>
                        row(`${id}-${b.id}`, {
                          title: b.name,
                          meta: `${b.type} · ${b.id}`,
                          onClick: (_e, cx) => {
                            onPick(b, cx);
                            cx.notify();
                          },
                        }).flex_shrink_0(),
                      ),
            ),
        ),
      );
  }

  /**
   * Makes a view the one Tasks open with; it comes into view at once.
   * @param {BoardViewDef} view
   * @param {Partial<BoardFile>} patch more to change in board.json
   * @param {Cx} cx
   */
  makeDefault(view, patch, cx) {
    this.viewId = null;
    this.updateBoard({ ...patch, defaultView: view.id }, cx);
    if (!this.data.get(view.id)) this.loadView(view, cx);
  }

  /** @param {Theme} t @param {SettingsDialog} d @returns {El} */
  settingsDialog(t, d) {
    const b = this.board;
    const boards = new Map(b.views.filter((v) => v.source === "board").map((v) => [v.board, v]));
    /** @param {BoardViewDef} v */
    const viewRow = (v) => {
      const on = b.defaultView === v.id;
      return row(`bd-s-${v.id}`, {
        icon: div()
          .size(ICON.sm)
          .flex_none()
          .rounded_full()
          .border_color(on ? t.accent : t.dim)
          .map((el) => (on ? el.border_4() : el.border_1())),
        title: v.name,
        meta: v.source === "board" ? `board ${v.board}` : "JQL",
        onClick: this.onBoard(d, (cx) => this.makeDefault(v, {}, cx)),
        trailing: iconButton(
          `bd-s-edit-${v.id}`,
          "settings",
          "Edit this view",
          () => {
            d.close();
            this.choose((cx) => this.openViewEditor(v, cx))();
          },
          { size: "sm" },
        ),
      });
    };
    const body = [
      v_flex()
        .child(this.label(t, "Open Tasks with"))
        .child(v_flex().p(2).rounded(RADIUS.menu).border_1().border_color(t.border).overflow_hidden().children(b.views.map(viewRow))),
      v_flex()
        .child(this.label(t, "Add a Jira board and open Tasks with it"))
        .child(
          this.pickerView(t, "bd-s-add", d.add, (x) => {
            const known = boards.get(x.id),
              /** @type {BoardViewDef} */
              view = known ?? { id: `board-${x.id}`, name: x.name, source: "board", board: x.id, quickFilter: null, prs: [], columns: "board", hide: [] };
            this.onBoard(d, (cx) => this.makeDefault(view, known ? {} : { views: [...this.board.views, view] }, cx))();
            d.add = this.boardPicker();
          }),
        ),
      v_flex()
        .child(this.label(t, "Columns of the JQL views, like on the board"))
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .child(b.columnsBoard ? (this.columnsName ?? `Board ${b.columnsBoard}`) : "None: grouped by status"),
            )
            .when(Boolean(b.columnsBoard), (el) =>
              el.child(
                button(
                  "bd-s-col-x",
                  "None",
                  this.onBoard(d, (cx) => {
                    this.updateBoard({ columnsBoard: null }, cx);
                    this.loadColumns(cx);
                  }),
                  { kind: "ghost" },
                ),
              ),
            )
            .child(
              button("bd-s-col", d.columns ? "Cancel" : "Change…", (_e, cx) => {
                d.columns = d.columns ? null : this.boardPicker();
                cx.notify();
              }),
            ),
        )
        .when(Boolean(d.columns), (el) =>
          el.child(div().h(6)).child(
            this.pickerView(t, "bd-s-cols", d.columns, (x) => {
              d.columns = null;
              this.onBoard(d, (cx) => {
                this.updateBoard({ columnsBoard: x.id }, cx);
                this.loadColumns(cx);
              })();
            }),
          ),
        ),
      v_flex()
        .child(this.label(t, "First message of a new session"))
        .child(textarea("bd-s-msg", d.message))
        .child(div().mt(4).child(say("{key}, {url} and {pr} are filled in"))),
    ];
    return this.dialogFrame(t, "bd-settings", div().text_size(TEXT.title).font_semibold().child("Tasks settings"), body, [
      button(
        "bd-s-done",
        "Done",
        () => {
          const text = d.message.value().trim();
          if (text && text !== this.firstMessage()) this.onBoard(d, (cx) => this.saveFirstMessage(text, cx))();
          d.close();
        },
        { kind: "primary" },
      ),
    ]);
  }

  /** Counts the issues of the other JQL views. @param {Cx} cx */
  loadCounts(cx) {
    cx.spawn(async (cx) => {
      const api = await this.api();
      await Promise.all(
        this.board.views
          .filter((v) => v.source === "jql" && v.id !== this.view().id)
          .map(async (v) => {
            const hide = (v.hide ?? []).map((s) => `"${s}"`).join(", ");
            const jql = hide ? `(${v.jql.replace(/ORDER BY.*$/i, "")}) AND status not in (${hide})` : v.jql;
            this.counts.set(v.id, await api.count(jql).catch(() => /** @type {number | null} */ (null)));
          }),
      );
      cx.notify();
    });
  }

  // What the board knows about a task beyond Jira: worktree, its tab (named after the key, or with a
  // terminal in the worktree) and space, agents, PR. A space is a project; a task is a tab in it.
  /** @param {string} key */
  local(key) {
    const wt = this.worktrees.find((w) => w.key === key) ?? null;
    const all = spaces();
    const inWt = (/** @type {import("herdr").TabInfo} */ tb) => wt && panes().some((p) => p.tab === tb.id && p.cwd?.startsWith(wt.path));
    let space = null,
      tab = null;
    for (const s of all) {
      tab = s.tabs.find((tb) => (tb.name ?? "").includes(key)) ?? s.tabs.find(inWt) ?? null;
      if (tab) {
        space = s;
        break;
      }
    }
    space ??= all.find((s) => (s.name ?? "").includes(key)) ?? null;
    const spaceAgents = space ? agents().filter((a) => (tab ? a.tab === tab.id : a.space === space.id)) : [];
    /** @type {Record<string, number>} */
    const rank = { blocked: 3, working: 2, done: 1, idle: 0 };
    const agent = spaceAgents.sort((a, b) => (rank[b.status] ?? 0) - (rank[a.status] ?? 0))[0] ?? null;
    const prs = [...(this.prs?.AUTHOR ?? []), ...(this.prs?.REVIEWER ?? [])].filter((p) => keyIn(p.branch) === key || keyIn(p.title) === key);
    return { wt, space, tab, agent, pr: prs[0] ?? null };
  }

  /** Opens a task's details. @param {string} key @param {Cx} cx */
  openIssue(key, cx) {
    this.selected = key;
    if (!this.from) this.save();
    this.issue?.comment?.release();
    const comment = textareaState({ placeholder: "Comment… (Jira markup)" });
    this.issue = { key, loading: true, tab: "description", comment };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const data = await (await this.api()).issue(key);
        if (this.issue?.key === key) Object.assign(this.issue, { data, loading: false });
      } catch (e) {
        if (this.issue?.key === key) Object.assign(this.issue, { error: this.describe(e), loading: false });
      }
      cx.notify();
    });
  }

  /** The task just asked for from the PR panel and not opened yet. */
  askedFor() {
    const asked = shared(OPEN_TASK);
    return asked && asked.at !== this.askedTask && Date.now() - asked.at < 10_000 ? asked : null;
  }

  /** Out of the open task: to the PR it was opened from (the clock then clears it here), else to the board. @param {Cx} cx */
  back(cx) {
    if (this.from) openSide("pr");
    else this.closeIssue(cx);
  }

  /** Closes the open task. @param {Cx} cx */
  closeIssue(cx) {
    this.issue?.comment?.release();
    this.issue = null;
    this.selected = null;
    this.save();
    cx.notify();
  }

  /** Posts the comment typed in the open task. @param {Cx} cx */
  sendComment(cx) {
    const issue = this.issue,
      text = issue?.comment.value().trim();
    if (!text || this.busy) return;
    this.busy = "comment";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await (await this.api()).comment(issue.key, text);
        issue.comment.set_value("");
        this.openIssue(issue.key, cx);
        this.issue.tab = "comments";
      } catch (e) {
        this.error = `Comment failed: ${this.describe(e)}`;
      }
      this.busy = null;
      cx.notify();
    });
  }

  /** The status button opens the transitions as a popover. @param {Cx} cx */
  openTransitions(cx) {
    const key = this.issue?.key;
    if (!key || this.busy || movesToggled("bd-status")) return;
    this.busy = "transitions";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const list = await (await this.api()).transitions(key);
        openMoves("bd-status", `Move ${key} to`, list, (tr) => this.choose((cx) => this.move({ ...tr, key }, cx)));
      } catch (e) {
        this.error = this.describe(e);
      }
      this.busy = null;
      cx.notify();
    });
  }

  /** Moves a task; a move that asks for fields opens Jira. @param {Transition & { key: string }} transition @param {Cx} cx */
  move(transition, cx) {
    if (!transition) return;
    const key = transition.key;
    if (transition.required.length) {
      cx.open_url(`${this.server()}/browse/${key}`);
      return;
    }
    this.busy = "move";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await (await this.api()).transition(key, transition.id);
        this.openIssue(key, cx);
        this.data.delete(this.view().id);
        this.loadView(this.view(), cx);
      } catch (e) {
        this.error = `Move failed: ${this.describe(e)}`;
      }
      this.busy = null;
      cx.notify();
    });
  }

  /** Checks and keeps the Jira token typed. @param {Cx} cx */
  saveToken(cx) {
    const token = this.tokenInput.value().trim();
    if (!token) return;
    this.busy = "token";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await jira(this.server(), token).myself();
        await saveJiraToken(this.server(), token);
        this.needsToken = false;
        this.tokenInput.set_value("");
        this.start(cx);
      } catch (e) {
        this.error = /** @type {any} */ (e)?.status === 401 ? "Jira rejected the token (401)" : `Can’t reach Jira: ${this.describe(e)}`;
      }
      this.busy = null;
      cx.notify();
    });
  }

  // ---- sessions

  // Where a new worktree for this task goes: a [repo] tag in the summary, else the repo most of this
  // project's worktrees are in, else the PR's repo.
  /** @param {Card} card @param {MyPr | null} pr @returns {{ ordered: string[], why: string | null }} */
  suggestRepos(card, pr) {
    const names = this.repos.map((r) => r.name);
    const tagged = [...(card.summary ?? "").matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].toLowerCase()).filter((n) => names.includes(n));
    /** @type {Map<string, number>} */
    const counts = new Map();
    for (const w of this.worktrees) if (w.key?.startsWith(`${card.project}-`) && names.includes(w.repo)) counts.set(w.repo, (counts.get(w.repo) ?? 0) + 1);
    const byHistory = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n);
    const ordered = [...new Set([...(pr ? [pr.repo] : []), ...tagged, ...byHistory])].filter((n) => names.includes(n));
    return {
      ordered,
      why: pr
        ? `the PR is in ${pr.repo}`
        : tagged.length
          ? `[${tagged[0]}] in the summary`
          : byHistory.length
            ? `${counts.get(byHistory[0])} of your ${card.project} worktrees are in ${byHistory[0]}`
            : null,
    };
  }

  /** Opens the dialog that starts a session for a task. @param {Card} card @param {Cx} cx */
  openStart(card, cx) {
    const { wt, pr } = this.local(card.key);
    const { ordered, why } = this.suggestRepos(card, pr);
    const reviewing = pr && pr.role === "REVIEWER";
    const branch = wt ? wt.dir : pr ? pr.branch : `${card.key}${slug(card.summary) ? `-${slug(card.summary)}` : ""}`;
    const text = this.firstMessage()
      .replaceAll("{key}", card.key)
      .replaceAll("{url}", `${this.server()}/browse/${card.key}`)
      .replaceAll("{pr}", pr?.url ?? "");
    /** @type {StartDialog} */
    const d = {
      kind: "start",
      card,
      wt,
      pr,
      reviewing,
      repo: wt?.repo ?? ordered[0] ?? null,
      repos: ordered,
      why,
      agent: null,
      agents: [{ id: null, label: "Shell only" }],
      launchers: [],
    };
    this.showDialog(d, (t) => this.startDialog(t, d), {
      height: 620,
      setup: () => {
        const message = textareaState({ value: text, minRows: 3 });
        return { message, branchInput: InputState.new({ value: branch }) };
      },
    });
    cx.spawn(async () => {
      const { list, preferred } = await this.launchers();
      if (this.dialog !== d) return;
      d.launchers = list;
      d.agents = [...list.map((a) => ({ id: a.id, label: a.label })), { id: null, label: "Shell only" }];
      d.agent = preferred;
      d.redraw?.();
    });
  }

  /** The first message of a new session, with {key}, {url} and {pr} to fill. @returns {string} */
  firstMessage() {
    return workbench().board?.firstMessage ?? this.board.firstMessage;
  }

  /** Keeps the first message in workbench.json. @param {string} text @param {Cx} cx */
  saveFirstMessage(text, cx) {
    cx.spawn(async (cx) => {
      try {
        const bench = await updateJson("workbench.json", (/** @type {Record<string, any>} */ w) => ({
          ...w,
          board: { ...(w.board ?? {}), firstMessage: text },
        }));
        publish(bench);
      } catch (e) {
        this.error = `Couldn’t save workbench.json: ${this.describe(e)}`;
      }
      cx.notify();
    });
  }

  // The agents Workbench has enabled, each started with the person's effort and permissions and a first message;
  // preferred: Workbench's default agent, else the first.
  /** @returns {Promise<{ list: Launcher[], preferred: string | null }>} */
  async launchers() {
    const [known, bench] = await Promise.all([
      knownAgents({}).catch(() => /** @type {Awaited<ReturnType<typeof knownAgents>>} */ ([])),
      readJson("workbench.json"),
    ]);
    /** @type {Launcher[]} */
    const list = known
      .filter((a) => a.installed && prefsOf(bench.data, a.key).enabled)
      .map((a) => {
        const { effort, permission } = prefsOf(bench.data, a.key),
          p = providerOf(a.key);
        return {
          id: a.key,
          label: a.name,
          argv: (prompt) => (p ? p.start({ effort, permission }, { run: a.run, prompt }) : [...a.run, ...(prompt ? [prompt] : [])]),
        };
      });
    const wanted = bench.data.defaultAgent;
    return { list, preferred: list.some((a) => a.id === wanted) ? wanted : (list[0]?.id ?? null) };
  }

  // One space per task. Its terminal creates (or attaches) the worktree with wt, then runs the agent
  // there, so the install shows in the terminal and the agent starts inside the worktree.
  /** @param {StartDialog} d @param {Cx} cx */
  startSession(d, cx) {
    const repo = this.repos.find((r) => r.name === d.repo);
    const branch = d.branchInput.value().trim();
    if (!branch || (!d.wt && !repo)) return;
    const agent = d.launchers.find((a) => a.id === d.agent);
    const run_ = agent ? agent.argv(d.message.value().trim()) : ["sh", "-c", 'exec "${SHELL:-zsh}" -l'];
    const repoName = d.wt?.repo ?? repo.name;
    const project = this.projectSpace(repoName, d.wt ? null : repo.path);
    /** @param {string} folder @param {string[]} argv */
    const open = (folder, argv) => {
      if (project) {
        run("tab.new", { space: project.id, name: d.card.key, folder, argv, focus: true });
        run("space.select", { id: project.id });
      } else {
        run("space.new", { name: repoName, folder: this.repos.find((r) => r.name === repoName)?.path ?? folder, tab: d.card.key, argv, focus: true });
      }
      this.closeDialog();
      this.save();
    };
    if (d.wt) return open(d.wt.path, run_);
    // The worktree tool chosen in Settings > Look (wt, git worktree, custom): see worktrees-tool.js.
    const create = !(d.pr && d.pr.branch === branch);
    cx.spawn(async () => {
      const saved = await readTextFile(`${appHome()}/worktrees.json`)
        .then((s) => JSON.parse(s))
        .catch(() => /** @type {import("./lib/config/workbench-config.js").SavedMethods} */ ({}));
      const tool = methodOf(saved);
      const vars = { branch, base: tool.base, repo: repo.name, main: repo.path, dir: tool.dir };
      const script = [
        'make="$1"; where="$2"; shift 2',
        'd=$(sh -c "$where" 2>/dev/null)',
        'if [ ! -d "$d" ]; then sh -c "$make" && d=$(sh -c "$where"); fi',
        '[ -d "$d" ] || { echo; echo "Worktree not created: $make"; exec "${SHELL:-zsh}" -l; }',
        'cd "$d" && exec "$@"',
      ].join("\n");
      open(repo.path, ["sh", "-c", script, "sh", fill(create ? tool.create : tool.attach, vars), fill(tool.path, vars), ...run_]);
    });
  }

  /**
   * The project's space: named after the repository, or with a terminal in its main checkout.
   * @param {string} repoName
   * @param {string | null} repoPath
   */
  projectSpace(repoName, repoPath) {
    const all = spaces();
    return (
      all.find((s) => s.name === repoName) ??
      (repoPath
        ? all.find((s) => panes().some((p) => s.tabs.some((tb) => tb.id === p.tab) && (p.cwd === repoPath || p.cwd?.startsWith(`${repoPath}/`))))
        : null) ??
      null
    );
  }

  /** Shows the task's session, or offers to start one. @param {Card} card @param {Cx} cx */
  openSession(card, cx) {
    const { space, tab } = this.local(card.key);
    if (space) {
      run("space.select", { id: space.id });
      if (tab) run("tab.select", { id: tab.id });
      this.save();
    } else this.openStart(card, cx);
  }

  /** Starts another session in the task's space. @param {Card} card @param {Cx} cx */
  newSession(card, cx) {
    const { space, wt } = this.local(card.key);
    if (!space) return this.openStart(card, cx);
    const msg = this.firstMessage().replaceAll("{key}", card.key).replaceAll("{url}", `${this.server()}/browse/${card.key}`);
    cx.spawn(async () => {
      const { list, preferred } = await this.launchers(),
        agent = list.find((a) => a.id === preferred);
      run("tab.new", {
        space: space.id,
        name: card.key,
        ...(wt ? { folder: wt.path } : {}),
        argv: agent ? agent.argv(msg) : ["sh", "-c", 'exec "${SHELL:-zsh}" -l'],
        focus: true,
      });
      run("space.select", { id: space.id });
      this.save();
    });
  }

  // ---- views

  /** Opens a view's editor; null makes a new one. @param {BoardViewDef | null} view @param {Cx} cx */
  openViewEditor(view, cx) {
    /** @type {BoardViewDef} */
    const v = view ?? {
      id: `view-${Date.now()}`,
      name: "New view",
      source: "jql",
      jql: "assignee = currentUser() AND statusCategory != Done",
      prs: [],
      columns: this.board.columnsBoard ? "board" : "status",
      hide: [],
    };
    /** @type {ViewDialog} */
    const d = { kind: "view", isNew: !view, draft: { ...v, prs: [...(v.prs ?? [])], hide: [...(v.hide ?? [])] }, check: null };
    this.showDialog(d, (t) => this.viewDialog(t, d), {
      height: 640,
      setup: () => {
        const jql = textareaState({ value: v.jql ?? "", maxRows: 6 });
        return { name: InputState.new({ value: v.name }), jql };
      },
    });
    this.loadInfo(d, cx);
  }

  /** The name and quick filters of the edited view's board. @param {ViewDialog} d @param {Cx} cx */
  loadInfo(d, cx) {
    const id = d.draft.board;
    if (!id) return;
    cx.spawn(async (cx) => {
      const b = await (await this.api()).board(id).catch(() => /** @type {JiraBoard | null} */ (null));
      if (b && d.draft.board === id) d.info = b;
      d.redraw?.();
      cx.notify();
    });
  }

  /** Counts what the edited JQL matches. @param {ViewDialog} d @param {Cx} cx */
  checkJql(d, cx) {
    const jql = d.jql.value().trim();
    d.check = { loading: true };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        d.check = { count: await (await this.api()).count(jql) };
      } catch (e) {
        d.check = { error: /** @type {any} */ (e)?.detail ?? this.describe(e) };
      }
      cx.notify();
    });
  }

  /** Keeps the edited view and shows it. @param {ViewDialog} d @param {Cx} cx */
  saveView(d, cx) {
    /** @type {BoardViewDef} */
    const draft = { ...d.draft, name: d.name.value().trim() || "View", jql: d.jql.value().trim() };
    const views = d.isNew ? [...this.board.views, draft] : this.board.views.map((v) => (v.id === draft.id ? draft : v));
    this.updateBoard({ views }, cx);
    this.viewId = draft.id;
    this.data.delete(draft.id);
    d.close?.();
    this.loadView(draft, cx);
  }

  /** Changes board.json. @param {Partial<BoardFile>} patch @param {Cx} cx */
  updateBoard(patch, cx) {
    this.board = { ...this.board, ...patch };
    cx.spawn(async (cx) => {
      try {
        await this.writeBoard();
      } catch (e) {
        this.error = `Couldn’t save board.json: ${this.describe(e)}`;
        await this.readBoard();
      }
      cx.notify();
    });
  }

  /** A view menu's action. @param {"default" | "edit" | "duplicate" | "up" | "down" | "delete"} action @param {BoardViewDef} view @param {Cx} cx */
  viewAction(action, view, cx) {
    const views = [...this.board.views],
      at = views.findIndex((v) => v.id === view.id);
    if (action === "default") this.updateBoard({ defaultView: view.id }, cx);
    else if (action === "edit") return this.openViewEditor(view, cx);
    else if (action === "duplicate")
      this.updateBoard({ views: [...views.slice(0, at + 1), { ...view, id: `view-${Date.now()}`, name: `${view.name} copy` }, ...views.slice(at + 1)] }, cx);
    else if (action === "up" && at > 0) {
      [views[at - 1], views[at]] = [views[at], views[at - 1]];
      this.updateBoard({ views }, cx);
    } else if (action === "down" && at < views.length - 1) {
      [views[at + 1], views[at]] = [views[at], views[at + 1]];
      this.updateBoard({ views }, cx);
    } else if (action === "delete" && views.length > 1) {
      this.updateBoard(
        {
          views: views.filter((v) => v.id !== view.id),
          ...(this.board.defaultView === view.id ? { defaultView: views.find((v) => v.id !== view.id).id } : {}),
        },
        cx,
      );
      if (this.viewId === view.id) this.viewId = null;
    }
    cx.notify();
  }

  // ---- render

  /**
   * Task type as a colored square: bugs red, stories green, tasks blue, features and epics purple.
   * @param {Theme} t
   * @param {string | null | undefined} type
   * @returns {Color}
   */
  typeColor(t, type) {
    const s = (type ?? "").toLowerCase();
    if (s.includes("bug")) return t.ansi1;
    if (s.includes("story")) return t.ansi2;
    if (s.includes("epic") || s.includes("feature")) return t.ansi5;
    if (s.includes("research") || s.includes("spike")) return t.ansi3;
    if (s.startsWith("pr")) return t.ansi6;
    return t.ansi4;
  }

  /**
   * An agent's status as the kit's tone; no agent or an unknown status is idle.
   * @param {string | null | undefined} status
   * @returns {Tone}
   */
  agentTone(status) {
    return ["blocked", "working", "done"].includes(status) ? /** @type {Tone} */ (status) : "idle";
  }

  /** A PR's state as a tone: blocked, approved or waiting. @param {MyPr} pr @returns {Tone} */
  prTone(pr) {
    return pr.conflicted || pr.needsWork ? "blocked" : pr.approved ? "done" : "working";
  }

  /** A card's menu, hanging from control `menu`. @param {Card} card @param {string} menu */
  cardMenu(card, menu) {
    const act = this.choose;
    if (card.prOnly) {
      openMenu(
        menu,
        [
          { label: "Review changes", icon: "file-diff", onSelect: act(() => this.openReview(card.prOnly)) },
          { label: "Open in Bitbucket", icon: "external-link", onSelect: act((cx) => cx.open_url(card.prOnly.url)) },
          .../** @type {MenuItem[]} */ (
            keyIn(card.key) ? [{ label: "Start session", icon: "play", separated: true, onSelect: act((cx) => this.openStart(card, cx)) }] : []
          ),
        ],
        { title: `PR #${card.prOnly.id}` },
      );
      return;
    }
    const { space } = this.local(card.key);
    /** @type {MenuItem[]} */
    const start = space
      ? [
          { label: "Open session", icon: "play", onSelect: act((cx) => this.openSession(card, cx)) },
          { label: "New session in this worktree", icon: "play", onSelect: act((cx) => this.newSession(card, cx)) },
        ]
      : [{ label: "Start session", icon: "play", onSelect: act((cx) => this.openStart(card, cx)) }];
    openMenu(
      menu,
      [
        ...start,
        { label: "Open details", icon: "file-text", onSelect: act((cx) => this.openIssue(card.key, cx)) },
        { label: "Open in Jira", icon: "external-link", separated: true, onSelect: act((cx) => cx.open_url(`${this.server()}/browse/${card.key}`)) },
        { label: "Copy key", icon: "copy", hint: card.key, onSelect: act((cx) => cx.write_to_clipboard(card.key)) },
      ],
      { title: card.key },
    );
  }

  /** A view's menu. @param {BoardViewDef} view */
  viewMenu(view) {
    /** @param {Parameters<BoardView["viewAction"]>[0]} action */
    const act = (action) =>
      this.choose((cx) => {
        const v = this.board.views.find((x) => x.id === view.id);
        if (v) this.viewAction(action, v, cx);
      });
    openMenu(
      `bd-vm-${view.id}`,
      [
        { label: "Set as default", icon: "star", onSelect: act("default") },
        { label: "Edit…", icon: "settings", onSelect: act("edit") },
        { label: "Duplicate", icon: "copy", onSelect: act("duplicate") },
        { label: "Move up", icon: "arrow-up", separated: true, onSelect: act("up") },
        { label: "Move down", icon: "arrow-down", onSelect: act("down") },
        { label: "Delete", icon: "trash-2", danger: true, separated: true, onSelect: act("delete") },
      ],
      { title: view.name },
    );
  }

  /** Every card loaded, of every view. @returns {Card[]} */
  allCards() {
    return [...this.data.values()].flatMap((d) => d.issues ?? []);
  }

  /** @param {Cx} cx @returns {El} */
  render(cx) {
    const t = colors();
    this.t = t;
    // Its first frame already: the clock opens it a moment later.
    const asked = this.askedFor();
    if (asked && this.issue?.key !== asked.key) this.issue = { key: asked.key, loading: true, tab: "description" };
    if (asked) this.from = { pr: asked.pr, tab: tabNow() };
    const stop = (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => cx.stop_propagation(),
      solo = (this.solo = Boolean(this.issue) && (Boolean(this.from) || this.width < 940));
    return v_flex()
      .id("board")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .relative()
      .on_size_change((size, cx) => {
        const zoom = Number(settings().zoom ?? 1),
          width = size.width / zoom,
          kind = (/** @type {number} */ w) => [w < 1160, w < 940, w < 760].join();
        const changed = kind(width) !== kind(this.width);
        this.width = width;
        this.height = size.height / zoom;
        if (changed) cx.notify();
      })
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        const list = !this.dialog && !this.issue && this.find && (e.key === "up" || e.key === "down");
        if (list) {
          const n = this.hits().length,
            here = this.hitsHere().length;
          this.find.at = Math.max(0, Math.min(n - 1, this.find.at + (e.key === "down" ? 1 : -1)));
          this.hitScroll.scroll_to_item(this.find.at + (here ? 1 : 0) + (this.find.at >= here ? 1 : 0));
          cx.notify();
        } else if (e.key === "/" && !this.typing && !this.dialog && !this.issue) this.query.focus();
        else if (e.key !== "escape" || (!this.issue && !this.find)) return;
        else if (this.issue) this.back(cx);
        else this.stopSearch(cx);
        cx.stop_propagation();
      })
      .child(this.topBar(t))
      .when(Boolean(this.error), (el) =>
        el.child(
          div()
            .px(14)
            .py(6)
            .border_b(1)
            .border_color(t.border)
            .child(
              callout("bd-err", {
                tone: "bad",
                title: "Something went wrong",
                body: this.error,
                action: {
                  label: "Dismiss",
                  onClick: (_e, cx) => {
                    this.error = null;
                    cx.notify();
                  },
                },
              }),
            ),
        ),
      )
      .child(
        h_flex()
          .id("bd-body")
          .flex_1()
          .min_h(0)
          .on_mouse_down("left", stop)
          // The open task first: the columns stay beside it only when a whole one fits, the views after them.
          .when(!this.issue && this.width < 760, (el) =>
            el.child(
              v_flex()
                .size_full()
                .min_w(0)
                .when(!this.find, (x) => x.child(this.viewList(t)))
                .child(this.needsToken ? this.connect(t) : this.find ? this.searchView(t) : this.columnsView(t)),
            ),
          )
          .when(!solo && this.width >= (this.issue ? 1160 : 760), (el) => el.child(this.viewList(t)).child(div().w(1).h_full().bg(t.border)))
          .when(!solo && this.width >= 760, (el) => el.child(this.needsToken ? this.connect(t) : this.find ? this.searchView(t) : this.columnsView(t)))
          .when(solo, (el) => el.child(this.detail(t).flex_1().min_w(0)))
          .when(Boolean(this.issue) && !solo, (el) => el.child(div().w(1).h_full().bg(t.border)).child(this.detail(t))),
      );
  }

  /** @param {Theme} t @returns {El} */
  topBar(t) {
    const view = this.view(),
      entry = this.data.get(view.id);
    if (this.solo)
      return h_flex()
        .h(HEIGHT.header)
        .flex_none()
        .px(8)
        .items_center()
        .border_b(1)
        .border_color(t.border)
        .child(
          button("bd-back", this.from ? `PR #${this.from.pr}` : this.find ? "Search" : view.name, (_e, cx) => this.back(cx), {
            kind: "ghost",
            icon: "arrow-left",
          }),
        );
    return h_flex()
      .h(HEIGHT.header)
      .flex_none()
      .pl(10)
      .pr(8)
      .gap(6)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(
        field("bd-search", Input.new(this.query).w_full().text_color(t.foreground), { icon: "search", focused: this.typing })
          .flex_1()
          .min_w(0)
          .max_w(560)
          .cursor_text()
          .on_mouse_down("left", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
            cx.stop_propagation();
            this.query.focus();
          })
          .when(Boolean(this.find), (/** @type {El} */ el) =>
            el.child(iconButton("bd-search-x", "x", "Clear (Esc)", (_e, cx) => this.stopSearch(cx), { size: "sm" })),
          ),
      )
      .when(this.width >= 760, (el) => el.child(div().flex_1()))
      .when(this.width >= 620, (el) =>
        el.child(
          div()
            .flex_none()
            .child(say(entry?.loading ? "Loading…" : entry?.at ? `updated ${this.ago(entry.at)}` : "")),
        ),
      )
      .child(iconButton("bd-settings-open", "settings", "Tasks settings", () => this.openSettings()))
      .child(
        iconButton("bd-refresh", "refresh-cw", "Refresh", (_e, cx) => {
          this.refresh(cx);
          cx.notify();
        }),
      );
  }

  /** The views, to pick one. @param {Theme} t @returns {El} */
  viewList(t) {
    const current = this.view();
    const items = this.board.views.map((v) => {
      const on = v.id === current.id,
        hovered = this.hoverView === v.id,
        n = this.counts.get(v.id);
      const trailing = hovered
        ? iconButton(`bd-vm-${v.id}`, "ellipsis", "View options", () => this.viewMenu(v), { size: "sm", popover: `bd-vm-${v.id}` })
        : h_flex()
            .gap(6)
            .items_center()
            .when(this.board.defaultView === v.id, (el) => el.child(icon("star", { size: ICON.sm, color: t.dim })))
            .when(n != null, (el) => el.child(count(n)));
      return row(`bd-view-${v.id}`, {
        title: v.name,
        selected: on,
        dim: !on,
        trailing,
        onClick: (_e, cx) => {
          this.viewId = v.id;
          this.save();
          if (!this.data.get(v.id)) this.loadView(v, cx);
          cx.notify();
        },
      })
        .flex_shrink_0()
        .on_hover((/** @type {boolean} */ h, /** @type {Cx} */ cx) => {
          this.hoverView = h ? v.id : this.hoverView === v.id ? null : this.hoverView;
          cx.notify();
        });
    });
    return v_flex()
      .flex_none()
      .p(8)
      .gap(2)
      .when(this.width < 760, (el) => el.w_full().border_b(1).border_color(t.border))
      .when(this.width >= 760, (el) => el.w(200).h_full())
      .child(section("bd-views-h", "Views").px(8))
      .children(items)
      .child(row("bd-new-view", { icon: "plus", title: "New view", dim: true, onClick: (_e, cx) => this.openViewEditor(null, cx) }));
  }

  /** Asks for a Jira token. @param {Theme} t @returns {El} */
  connect(t) {
    return v_flex()
      .flex_1()
      .items_center()
      .justify_center()
      .gap(10)
      .p(24)
      .child(div().text_size(TEXT.title).font_semibold().child("Connect Jira"))
      .child(div().text_color(t.muted).child(`A personal access token for ${this.server()} (Profile → Personal Access Tokens). It is kept in the Keychain.`))
      .child(field("bd-token", Input.new(this.tokenInput).w_full().text_color(t.foreground)).w_full().max_w(420))
      .child(
        button("bd-token-save", this.busy === "token" ? "Checking…" : "Check & save", (_e, cx) => this.saveToken(cx), {
          kind: "primary",
          disabled: this.busy === "token",
        }),
      );
  }

  /**
   * A status as a section heading, as in Task: a dot in its category's tone (to do, in progress, done). In the list it folds.
   * @param {Theme} t
   * @param {Column} c
   * @param {boolean} folds
   * @returns {El}
   */
  statusHeader(t, c, folds) {
    const category = c.cards.find((x) => x.category)?.category;
    /** @type {Record<string, Tone>} */
    const tones = { new: "idle", indeterminate: "working", done: "done" };
    const tone = tones[category] ?? "accent";
    return h_flex()
      .flex_none()
      .gap(6)
      .items_center()
      .child(dot(tone))
      .child(
        section(`bd-status-${c.name}`, c.name, {
          count: c.cards.length,
          folded: folds ? this.folded.has(c.name) : undefined,
          onFold: folds
            ? (_e, cx) => {
                if (this.folded.has(c.name)) this.folded.delete(c.name);
                else this.folded.add(c.name);
                this.save();
                cx.notify();
              }
            : undefined,
        }).flex_1(),
      );
  }

  /** The shown view's cards in columns, or as one list when narrow. @param {Theme} t @returns {El} */
  columnsView(t) {
    const view = this.view(),
      entry = this.data.get(view.id);
    if (!entry?.issues)
      return div()
        .flex_1()
        .min_w(0)
        .p(20)
        .child(
          entry?.error
            ? failure("Jira didn’t answer for this view", {
                text: entry.error,
                retry: (_e, cx) => {
                  this.loadView(view, cx);
                  cx.notify();
                },
              })
            : loading("Loading…"),
        );
    const inView = new Set(entry.issues.map((i) => i.key));
    const prOnly = (view.prs ?? [])
      .flatMap((role) => this.prs?.[role] ?? [])
      .filter((p) => !inView.has(keyIn(p.branch) ?? keyIn(p.title)))
      .map((/** @type {MyPr} */ p) => ({
        key: keyIn(p.branch) ?? keyIn(p.title) ?? `PR #${p.id}`,
        summary: p.title,
        status: "PR",
        type: "PR",
        project: p.repo,
        prOnly: p,
      }));
    const cols = layoutColumns(view, entry.issues, entry.columns ?? this.columns, prOnly);
    if (!cols.length)
      return div()
        .flex_1()
        .p(20)
        .child(empty({ icon: "inbox", title: "Nothing in this view" }));
    // In a narrow sidebar the columns are sections of one list.
    if (this.width < 760)
      return div()
        .flex_1()
        .min_h(0)
        .w_full()
        .relative()
        .child(
          v_flex()
            .id("bd-list")
            .absolute()
            .inset_0()
            .overflow_y_scroll()
            .gap(2)
            .px(10)
            .pt(10)
            .pb(14)
            .children(
              cols.flatMap((c, ci) => [
                this.statusHeader(t, c, true)
                  .mt(ci ? 14 : 0)
                  .mb(2)
                  .flex_shrink_0(),
                ...(this.folded.has(c.name) ? [] : c.cards.map((card) => this.card(t, card).flex_shrink_0())),
              ]),
            ),
        );
    /** @param {Column} c @param {number} ci */
    const column = (c, ci) =>
      v_flex()
        .w(272)
        .flex_none()
        .h_full()
        .min_h(0)
        .child(this.statusHeader(t, c, false).mb(6))
        .child(
          div()
            .flex_1()
            .min_h(0)
            .relative()
            .child(
              v_flex()
                .id(`bd-col-${ci}`)
                .absolute()
                .inset_0()
                .overflow_y_scroll()
                .gap(4)
                .pb(12)
                .children(c.cards.map((card) => this.card(t, card).flex_shrink_0())),
            ),
        );
    return div()
      .flex_1()
      .min_w(0)
      .h_full()
      .relative()
      .child(h_flex().id("bd-cols").absolute().inset_0().overflow_x_scrollbar().gap(10).px(12).pt(12).items_start().children(cols.map(column)));
  }

  /**
   * @param {Theme} t
   * @param {Card} card
   * @param {string | null} [status] shown where the column doesn't say it (the search)
   * @returns {El}
   */
  card(t, card, status = null) {
    const { wt, space, agent, pr } = this.local(card.key),
      me = this.me;
    const role = card.prOnly
      ? "review"
      : me && card.assigneeName !== me && card.reviewerName === me
        ? "review"
        : me && card.assigneeName !== me && card.testerName === me
          ? "test"
          : null;
    const selected = this.selected === card.key,
      hovered = this.hoverCard === card.key;
    /** @type {El[]} */
    const metas = [];
    if (wt) metas.push(branchText(wt.repo));
    else if (card.prOnly) metas.push(branchText(card.prOnly.repo));
    const thePr = pr ?? card.prOnly;
    if (thePr)
      metas.push(
        h_flex()
          .gap(4)
          .items_center()
          .flex_none()
          .child(dot(this.prTone(thePr)))
          .child(say(`#${thePr.id}${thePr.comments ? ` · ${thePr.comments}` : ""}`)),
      );
    return (
      v_flex()
        .id(`bd-card-${card.key}`)
        .w_full()
        .px(11)
        .py(9)
        .gap(5)
        .rounded(RADIUS.control)
        .cursor_pointer()
        .relative()
        .when(selected, (el) => el.bg(t.selected))
        .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
        .on_hover((/** @type {boolean} */ h, /** @type {Cx} */ cx) => {
          this.hoverCard = h ? card.key : this.hoverCard === card.key ? null : this.hoverCard;
          cx.notify();
        })
        .on_click((_e, cx) => (card.prOnly && !keyIn(card.key) ? this.openReview(card.prOnly) : this.openIssue(card.key, cx)))
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .text_size(TEXT.meta)
            .text_color(t.dim)
            .child(square(this.typeColor(t, card.type)))
            .child(keyText(card.key))
            .child(div().min_w(0).truncate().child(card.type))
            .child(div().flex_1())
            .when(Boolean(status), (el) =>
              el.child(
                div()
                  .flex_none()
                  .when(hovered, (x) => x.opacity(0))
                  .child(status),
              ),
            )
            .when(Boolean(role), (el) => el.child(tag(role).when(hovered, (/** @type {El} */ x) => x.opacity(0))))
            .when(Boolean(agent), (el) => el.child(dot(this.agentTone(agent.status)).when(hovered, (/** @type {El} */ x) => x.opacity(0)))),
        )
        // Hover actions float over the card's corner so the card's layout never changes under the pointer.
        .when(hovered, (el) =>
          el.child(
            h_flex()
              .absolute()
              .top(4)
              .right(4)
              .gap(2)
              .child(
                iconButton(`bd-go-${card.key}`, "play", space ? "Open session" : "Start session", (_e, cx) =>
                  space ? this.openSession(card, cx) : this.openStart(card, cx),
                ),
              )
              .child(
                iconButton(`bd-more-${card.key}`, "ellipsis", "More", () => this.cardMenu(card, `bd-more-${card.key}`), { popover: `bd-more-${card.key}` }),
              ),
          ),
        )
        .child(div().line_height("17px").whitespace_normal().max_h(34).overflow_hidden().text_color(t.foreground).child(card.summary))
        .when(metas.length > 0, (el) => el.child(h_flex().gap(10).items_center().min_w(0).overflow_hidden().children(metas)))
    );
  }

  /** The open task: its facts, description, comments and links. @param {Theme} t @returns {El} */
  detail(t) {
    const issue = this.issue,
      d = issue.data;
    const { pr, space, agent } = this.local(issue.key);
    const card = this.allCards().find((c) => c.key === issue.key) ?? {
      key: issue.key,
      summary: d?.summary ?? "",
      project: issue.key.split("-")[0],
      type: d?.type,
    };
    /** @type {El[]} */
    let body;
    if (issue.loading) body = [loading("Loading…")];
    else if (issue.error) body = [failure("Jira didn’t give the task", { text: issue.error, retry: (_e, cx) => this.openIssue(issue.key, cx) })];
    else if (issue.tab === "comments")
      body = d.comments.length
        ? d.comments.map((c) =>
            v_flex()
              .px(16)
              .py(10)
              .gap(6)
              .border_b(1)
              .border_color(t.border)
              .flex_shrink_0()
              .child(
                h_flex()
                  .gap(8)
                  .child(div().font_medium().child(c.author))
                  .child(say(this.ago(c.created))),
              )
              .child(TextView.html(`bd-c-${c.id}`, c.html).selectable(true)),
          )
        : [empty({ icon: "message-square", title: "No comments" })];
    else if (issue.tab === "links")
      body = d.links.length
        ? d.links.map((l, n) =>
            row2(`bd-link-${n}`, {
              lead: keyText(l.key),
              title: l.summary,
              subtitle: [l.kind, l.status].filter(Boolean).join(" · "),
              onClick: (_e, cx) => this.openIssue(l.key, cx),
            }).mx(8),
          )
        : [empty({ icon: "list", title: "No links" })];
    else
      body = [
        div()
          .px(16)
          .py(14)
          .flex_shrink_0()
          .child(
            d.descriptionHtml
              ? TextView.html(`bd-desc-${d.key}`, d.descriptionHtml)
                  .selectable(true)
                  .on_link_click((url, cx) => {
                    const key = keyIn(url);
                    if (key && url.includes("/browse/")) this.openIssue(key, cx);
                    else cx.open_url(url);
                  })
              : empty({ icon: "file-text", title: "No description" }),
          ),
      ];
    return v_flex()
      .w(560)
      .flex_none()
      .h_full()
      .min_h(0)
      .child(
        v_flex()
          .px(16)
          .pt(14)
          .pb(12)
          .gap(10)
          .border_b(1)
          .border_color(t.border)
          .child(
            h_flex()
              .gap(7)
              .items_center()
              .child(square(this.typeColor(t, d?.type ?? card.type)))
              .child(keyText(issue.key))
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_color(t.dim)
                  .child(d ? [d.type, d.parent ? `in ${d.parent.key}` : null].filter(Boolean).join(" · ") : ""),
              )
              .child(iconButton("bd-jira", "external-link", "Open in Jira", (_e, cx) => cx.open_url(`${this.server()}/browse/${issue.key}`)))
              .child(iconButton("bd-dmore", "ellipsis", "More", () => this.cardMenu(card, "bd-dmore"), { popover: "bd-dmore" }))
              .when(!this.solo, (el) => el.child(iconButton("bd-close", "x", "Close", (_e, cx) => this.back(cx)))),
          )
          .when(Boolean(d), (el) =>
            el
              .child(div().text_size(TEXT.title).font_semibold().line_height("21px").whitespace_normal().child(d.summary))
              .child(
                h_flex()
                  .gap(8)
                  .child(
                    space
                      ? button("bd-session", "Open session", (_e, cx) => this.openSession(card, cx), { kind: "primary", icon: "play" })
                      : button("bd-session", "Start session", (_e, cx) => this.openStart(card, cx), { kind: "primary", icon: "play" }),
                  )
                  .child(
                    button("bd-status", `${d.status}`, (_e, cx) => this.openTransitions(cx), {
                      popover: "bd-status",
                      disabled: this.busy === "move",
                      busy: this.busy === "transitions",
                    }).child(icon("chevron-down", { size: ICON.sm })),
                  ),
              )
              .child(
                v_flex().children(
                  [
                    d.assignee && fact("bd-f-assignee", "Assignee", d.assignee),
                    d.reviewer && fact("bd-f-reviewer", "Reviewer", d.reviewer === this.myName ? "you" : d.reviewer),
                    d.tester && fact("bd-f-tester", "Tester", d.tester),
                    d.sprint && fact("bd-f-sprint", "Sprint", d.sprint),
                    pr &&
                      fact(
                        "bd-f-pr",
                        "Pull request",
                        h_flex()
                          .gap(6)
                          .items_center()
                          .min_w(0)
                          .child(dot(this.prTone(pr)))
                          .child(
                            div()
                              .min_w(0)
                              .truncate()
                              .child(`#${pr.id} · ${pr.repo}${pr.comments ? ` · ${pr.comments} comments` : ""}`),
                          ),
                        { onClick: () => this.openReview(pr), go: "Review" },
                      ),
                    space &&
                      fact(
                        "bd-f-session",
                        "Session",
                        h_flex()
                          .gap(6)
                          .items_center()
                          .min_w(0)
                          .child(dot(this.agentTone(agent?.status)))
                          .child(
                            div()
                              .min_w(0)
                              .truncate()
                              .child(`${space.name}${agent ? ` · agent ${agent.status}` : ""}`),
                          ),
                        { onClick: (_e, cx) => this.openSession(card, cx), go: "Open" },
                      ),
                  ].filter(Boolean),
                ),
              ),
          ),
      )
      .when(Boolean(d), (el) =>
        el.child(
          h_flex()
            .px(16)
            .border_b(1)
            .border_color(t.border)
            .child(
              tabs(
                "bd-tab",
                [
                  { value: "description", label: "Description" },
                  { value: "comments", label: "Comments", count: d.comments.length || undefined },
                  { value: "links", label: "Links", count: d.links.length || undefined },
                ],
                issue.tab,
                (value, cx) => {
                  issue.tab = value;
                  cx.notify();
                },
              )
                .pt(8)
                .flex_1()
                .border_color(tint(t.border, 0)),
            ),
        ),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("bd-detail")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .children(body.map((b) => b.flex_shrink_0())),
          )
          .child(Scrollbar.vertical("bd-detail").absolute().inset_0()),
      )
      .when(issue.tab === "comments", (el) =>
        el.child(
          v_flex()
            .p(12)
            .gap(8)
            .border_t(1)
            .border_color(t.border)
            .child(textarea("bd-comment", issue.comment))
            .child(
              h_flex()
                .justify_end()
                .child(
                  button("bd-comment-send", this.busy === "comment" ? "Sending…" : "Comment", (_e, cx) => this.sendComment(cx), {
                    disabled: this.busy === "comment",
                  }),
                ),
            ),
        ),
      );
  }

  /**
   * One of a few, side by side. The kit's radio takes strings: a null choice ("None") travels as "".
   * @template {Option["id"]} V
   * @param {string} id
   * @param {{ id: V, label: string }[]} list
   * @param {V | null | undefined} current
   * @param {(id: V) => void} onPick
   * @returns {El}
   */
  options(id, list, current, onPick) {
    // A quick filter's id is a number: it goes through the radio as it is, so the pick gives the number back.
    return radio(
      id,
      list.map((o) => ({ value: /** @type {string} */ (o.id ?? ""), label: o.label })),
      /** @type {string} */ (current ?? ""),
      (value, cx) => {
        onPick(/** @type {V} */ (value === "" && list.some((o) => o.id == null) ? null : value));
        cx.notify();
      },
      { row: true },
    ).flex_wrap();
  }

  /** A field's label. @param {Theme} t @param {string} text @returns {El} */
  label(t, text) {
    return div().mb(6).text_size(TEXT.meta).text_color(t.dim).child(text);
  }

  /** @param {Theme} t @param {StartDialog} d @returns {El} */
  startDialog(t, d) {
    const repoOpts = [...new Set([...(d.wt ? [d.wt.repo] : []), ...d.repos.slice(0, 3), ...(d.repo ? [d.repo] : [])])].map((n) => ({ id: n, label: n }));
    const other = this.repos.filter((r) => !repoOpts.some((o) => o.id === r.name));
    const head = v_flex()
      .gap(4)
      .child(
        h_flex()
          .gap(7)
          .items_center()
          .child(square(this.typeColor(t, d.card.type)))
          .child(keyText(d.card.key)),
      )
      .child(div().text_size(TEXT.title).font_semibold().whitespace_normal().child(d.card.summary));
    return this.dialogFrame(
      t,
      "bd-start",
      head,
      [
        v_flex()
          .child(this.label(t, "Repository"))
          .child(
            d.wt
              ? div().text_color(t.muted).whitespace_normal().child(`${d.wt.repo} — the worktree exists: ${d.wt.path}`)
              : v_flex()
                  .gap(6)
                  .child(
                    this.options("bd-repo", repoOpts, d.repo, (id) => {
                      d.repo = id;
                    }),
                  )
                  .when(Boolean(d.why), (el) => el.child(say(`suggested: ${d.why}`)))
                  .when(other.length > 0 && !d.showOther, (el) =>
                    el.child(
                      h_flex().child(
                        button(
                          "bd-repo-more",
                          `Other… (${other.length})`,
                          (_e, cx) => {
                            d.showOther = true;
                            cx.notify();
                          },
                          { kind: "ghost", size: "sm" },
                        ),
                      ),
                    ),
                  )
                  .when(Boolean(d.showOther), (el) =>
                    el.child(
                      this.options(
                        "bd-repo-other",
                        other.map((r) => ({ id: r.name, label: r.name })),
                        d.repo,
                        (id) => {
                          d.repo = id;
                        },
                      ),
                    ),
                  ),
          ),
        v_flex()
          .child(this.label(t, d.pr && d.reviewing ? "Branch (the PR's)" : "Branch"))
          .child(field("bd-branch", Input.new(d.branchInput).w_full().text_color(t.foreground), { monospace: true })),
        v_flex()
          .child(this.label(t, "Agent"))
          .child(
            this.options("bd-agent", d.agents, d.agent, (id) => {
              d.agent = id;
            }),
          ),
        v_flex().child(this.label(t, "First message")).child(textarea("bd-msg", d.message)),
      ],
      [
        button("bd-start-cancel", "Cancel", () => d.close(), { kind: "ghost" }),
        button(
          "bd-start-go",
          d.wt ? "Open space & start" : "Create worktree & start",
          this.onBoard(d, (cx) => this.startSession(d, cx)),
          { kind: "primary", icon: "play" },
        ),
      ],
    );
  }

  /** @param {Theme} t @param {ViewDialog} d @returns {El} */
  viewDialog(t, d) {
    const v = d.draft;
    /** @template T @param {T[]} list @param {T} value @returns {T[]} */
    const toggle = (list, value) => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
    const statuses = [...new Set([...(this.data.get(this.view().id)?.issues ?? []).map((i) => i.status), ...v.hide])];
    /** @template {string} T @param {string} id @param {{ id: T, label: string }[]} list @param {T[]} selected @param {(id: T) => void} onPick */
    const multi = (id, list, selected, onPick) =>
      h_flex()
        .flex_wrap()
        .gap(6)
        .children(
          list.map((o, n) => {
            const on = selected.includes(o.id);
            return button(
              `${id}-${n}`,
              o.label,
              (_e, cx) => {
                onPick(o.id);
                cx.notify();
              },
              { size: "sm", kind: on ? "secondary" : "ghost", icon: on ? "check" : "circle-dashed" },
            );
          }),
        );
    const save = (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
      if (v.source === "board" && !v.board) {
        d.picker ??= this.boardPicker();
        cx.notify();
        return;
      }
      this.onBoard(d, (cx) => this.saveView(d, cx))();
    };
    return this.dialogFrame(
      t,
      "bd-view-edit",
      div()
        .text_size(TEXT.title)
        .font_semibold()
        .child(d.isNew ? "New view" : "Edit view"),
      [
        v_flex()
          .child(this.label(t, "Name"))
          .child(field("bd-v-name", Input.new(d.name).w_full().text_color(t.foreground))),
        v_flex()
          .child(this.label(t, "Source"))
          .child(
            this.options(
              "bd-v-src",
              [
                { id: "jql", label: "JQL" },
                { id: "board", label: "Jira board + quick filter" },
              ],
              v.source,
              (id) => {
                v.source = id;
              },
            ),
          ),
        ...(v.source === "jql"
          ? [
              v_flex()
                .child(this.label(t, "JQL"))
                .child(textarea("bd-v-jql", d.jql, { monospace: true }))
                .child(
                  h_flex()
                    .mt(6)
                    .gap(8)
                    .items_center()
                    .child(button("bd-v-check", "Check", (_e, cx) => this.checkJql(d, cx), { kind: "ghost", size: "sm", icon: "check" }))
                    .when(Boolean(d.check), (el) =>
                      el.child(
                        say(d.check.loading ? "Checking…" : d.check.error ? d.check.error : `${d.check.count} issues`, d.check.error ? t.blocked : t.muted),
                      ),
                    ),
                ),
            ]
          : []),
        ...(v.source === "board"
          ? [
              v_flex()
                .child(this.label(t, "Jira board"))
                .child(
                  h_flex()
                    .gap(8)
                    .items_center()
                    .child(
                      div()
                        .flex_1()
                        .min_w(0)
                        .truncate()
                        .child(d.info?.id === v.board ? d.info.name : v.board ? `Board ${v.board}` : "Not chosen"),
                    )
                    .child(
                      button("bd-v-board", d.picker ? "Cancel" : "Change…", (_e, cx) => {
                        d.picker = d.picker ? null : this.boardPicker();
                        cx.notify();
                      }),
                    ),
                )
                .when(Boolean(d.picker), (x) =>
                  x.child(div().h(6)).child(
                    this.pickerView(t, "bd-v-pick", d.picker, (b, cx) => {
                      d.picker = null;
                      v.board = b.id;
                      v.quickFilter = null;
                      this.loadInfo(d, cx);
                    }),
                  ),
                )
                .when(d.info?.id === v.board && d.info?.quickFilters.length > 0, (x) =>
                  x.child(
                    v_flex()
                      .mt(10)
                      .child(this.label(t, "Quick filter"))
                      .child(
                        this.options(
                          "bd-v-qf",
                          [{ id: null, label: "None" }, ...d.info.quickFilters.map((f) => ({ id: f.id, label: f.name }))],
                          v.quickFilter ?? null,
                          (id) => {
                            v.quickFilter = id;
                          },
                        ),
                      ),
                  ),
                ),
            ]
          : []),
        v_flex()
          .child(this.label(t, "Also show"))
          .child(
            multi(
              "bd-v-prs",
              [
                { id: "REVIEWER", label: "PRs I review" },
                { id: "AUTHOR", label: "PRs I authored" },
              ],
              v.prs,
              (id) => {
                v.prs = toggle(v.prs, id);
              },
            ),
          ),
        v_flex()
          .child(this.label(t, "Columns"))
          .child(
            this.options(
              "bd-v-cols",
              [
                { id: "board", label: v.source === "board" ? "The board’s" : (this.columnsName ?? "Jira board") },
                { id: "status", label: "Status" },
                { id: "category", label: "Status category" },
              ],
              v.columns,
              (id) => {
                v.columns = id;
              },
            ),
          ),
        v_flex()
          .child(this.label(t, "Hide statuses"))
          .child(
            multi(
              "bd-v-hide",
              statuses.map((s) => ({ id: s, label: s })),
              v.hide,
              (id) => {
                v.hide = toggle(v.hide, id);
              },
            ),
          ),
      ],
      [button("bd-v-cancel", "Cancel", () => d.close(), { kind: "ghost" }), button("bd-v-save", "Save", save, { kind: "primary" })],
    );
  }
}
