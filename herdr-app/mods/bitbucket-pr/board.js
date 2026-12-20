import { div } from "gpui-kit";
import { v_flex, h_flex, TextView, TextareaState, Textarea, InputState, Input, Scrollbar, ScrollHandle } from "gpui-base";
import { notify, settings, run, spaces, panes, agents, checking, exec, knownAgents, readTextFile, writeTextFile, appHome } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { activeSpace, config, openSide, sideShown, takeFocus } from "./lib/panels/panels.js";
import { openDialog } from "./lib/ui/popover.js";
import { openMenu } from "./lib/ui/menu.js";
import { RADIUS, TEXT, colors, mono, tint } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { button, count, empty, fact, failure, field, iconButton, loading, row, section, segments, tabs, tag } from "./lib/ui/controls.js";

/** @typedef {import("./lib/ui/menu.js").MenuItem} MenuItem */
import { methodOf, fill } from "./lib/config/workbench-config.js";
import { readJson, updateJson } from "./lib/config/store.js";
import { prefsOf, providerOf } from "./lib/agents/providers.js";
import { worktreesOf } from "./lib/worktrees/worktrees-git.js";
import { jira, readJiraToken, saveJiraToken, DEFAULT_JIRA } from "./lib/clients/jira.js";
import { readToken, myPullRequests } from "./lib/clients/bitbucket.js";
import { OPEN_TASK, chooser, movesToggled, openMoves } from "./task.js";

const KEY_RE = /\b([A-Z][A-Z0-9]+-\d+)\b/;
const keyIn = (text) => KEY_RE.exec(text ?? "")?.[1] ?? null;
const FILE = () => `${appHome()}/board.json`;
const STATE = "bitbucket-pr.board-state";
const PR_COLUMN = "Pull requests";
const tabNow = () => activeSpace()?.tabs.find((tb) => tb.active)?.id;
/** @returns {{ board?: { firstMessage?: string } }} */
const workbench = () => /** @type {any} */ (config());

const say = (text, color) =>
  div()
    .text_size(TEXT.meta)
    .text_color(color ?? colors().dim)
    .child(text);
const dot = (color, size = 7) => div().size(size).flex_none().rounded_full().bg(color);
const square = (color) => div().size(8).flex_none().rounded(2).bg(color);
const keyText = (text) => div().font_family(mono()).text_size(TEXT.meta).text_color(colors().muted).child(text);
const branchText = (text) =>
  h_flex()
    .gap(4)
    .items_center()
    .min_w(0)
    .text_size(TEXT.meta)
    .text_color(colors().dim)
    .child(icon("git-branch", { size: 11 }))
    .child(div().min_w(0).truncate().child(text));

// What any Jira can show; the person's own views and boards are in board.json. The first message of a session is
// Workbench's (workbench.json board.firstMessage); this one only stands in while it has none.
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

const CATEGORY = { new: "To do", indeterminate: "In progress", done: "Done" };
const slug = (s) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);

// Columns for a view: the Jira board's (status ids per column), by status name, or by category.
export function layoutColumns(view, issues, boardColumns, prOnly) {
  const hide = new Set(view.hide ?? []);
  const shown = issues.filter((i) => !hide.has(i.status));
  const cols = [];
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
    const order = { new: 0, indeterminate: 1, done: 2 };
    for (const i of [...shown].sort((a, b) => (order[a.category] ?? 1) - (order[b.category] ?? 1))) put(i.status, i);
  }
  for (const p of prOnly) put(PR_COLUMN, p);
  return cols.filter((c) => c.cards.length);
}

export class BoardView {
  constructor(cx, { key, config, ago, openReview }) {
    this.KEY = key;
    this.appConfig = config;
    this.ago = ago;
    this.openReview = openReview;
    this.width = 1200;
    this.height = 800;
    this.hitScroll = ScrollHandle.new();
    this.board = DEFAULT_BOARD;
    this.boardText = null;
    const saved = shared(STATE) ?? {};
    this.viewId = null; // the one picked since the start; else the default
    this.selected = saved.selected ?? null;
    this.folded = new Set(saved.folded ?? []); // names of the statuses folded in the narrow list
    this.data = new Map(); // viewId -> { issues, prOnly, at, error, loading }
    this.counts = new Map(); // viewId -> number
    this.columns = null; // the columns board's columns
    this.prs = null; // { AUTHOR: [], REVIEWER: [] }
    this.worktrees = []; // { path, repo, dir, key }
    this.repos = []; // { name, path }
    this.issue = null; // { key, data, loading, error, tab, comment: TextareaState }
    this.dialog = null; // the open dialog's data: { kind: start | view | settings, close, redraw, … }
    this.find = null; // the search: { q, found, loading, error, at }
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
    this.error = null;
    this.me = null;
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

  server() {
    return this.appConfig().jira ?? DEFAULT_JIRA;
  }

  view() {
    return this.board.views.find((v) => v.id === this.viewId) ?? this.board.views.find((v) => v.id === this.board.defaultView) ?? this.board.views[0];
  }

  save() {
    setShared(STATE, { selected: this.selected, folded: [...this.folded] });
  }

  describe(e) {
    return String(e?.message ?? e);
  }

  async readBoard() {
    const text = await readTextFile(FILE()).catch(() => null);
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

  async writeBoard() {
    const next = JSON.stringify(this.board, null, 2) + "\n";
    await writeTextFile(FILE(), next, this.boardText);
    this.boardText = next;
  }

  async api() {
    const token = await readJiraToken(this.server());
    this.connected = Boolean(token);
    return token ? jira(this.server(), token) : null;
  }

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
        const m = await api.myself().catch(() => null);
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

  refresh(cx) {
    if (!this.connected) return;
    this.data.delete(this.view().id);
    this.scanLocal(cx);
    this.loadPrs(cx);
    this.loadView(this.view(), cx);
    this.loadCounts(cx);
  }

  // Work repositories and their worktrees, as git lists them (whatever tool made them).
  scanLocal(cx) {
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", 'for d in "$HOME"/Projects/work/*/; do [ -d "$d.git" ] && echo "$d"; done']).catch(() => null);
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
            .catch(() => []),
        ),
      );
      this.worktrees = lists.flat();
      cx.notify();
    });
  }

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

  loadView(view, cx) {
    if (this.data.get(view.id)?.loading) return;
    this.data.set(view.id, { ...(this.data.get(view.id) ?? {}), loading: true });
    cx.spawn(async (cx) => {
      try {
        const api = await this.api();
        let issues,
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

  // Columns of the JQL views: those of the board chosen in the settings.
  loadColumns(cx) {
    const id = this.board.columnsBoard;
    this.columns = this.columnsName = null;
    if (!id) return;
    cx.spawn(async (cx) => {
      const b = await (await this.api()).board(id).catch(() => null);
      if (!b || this.board.columnsBoard !== id) return;
      this.columns = b.columns;
      this.columnsName = b.name;
      this.dialog?.redraw?.();
      cx.notify();
    });
  }

  // ---- search

  search(cx) {
    const q = this.query.value().trim();
    if (!q) {
      this.find = null;
      cx.notify();
      return;
    }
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

  // Tasks already here that match, then the rest of Jira.
  hitsHere() {
    const words = this.find.q.toLowerCase().split(/\s+/),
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

  hits() {
    if (!this.find) return [];
    const here = this.hitsHere(),
      keys = new Set(here.map((c) => c.key));
    return [...here, ...(this.find.found ?? []).filter((c) => !keys.has(c.key))];
  }

  stopSearch(cx) {
    this.query.set_value("");
    this.find = null;
    this.handle.focus();
    cx.notify();
  }

  searchView(t) {
    const f = this.find,
      hits = this.hits(),
      here = this.hitsHere().length;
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
    const hit = (c, n) =>
      div()
        .w_full()
        .flex_shrink_0()
        .rounded(RADIUS.menu)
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

  openSettings() {
    const d = { kind: "settings", columns: null };
    this.showDialog(d, (t, d) => this.settingsDialog(t, d), {
      height: 640,
      setup: () => {
        const message = TextareaState.new({ value: this.firstMessage() });
        message.set_auto_grow(2, 6);
        return { message, add: this.boardPicker() };
      },
    });
  }

  // A dialog over the window. Its fields are made in the dialog's copy (setup), so they type there; what it
  // changes on the board runs here (onBoard), and d.redraw() draws the dialog again after it.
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

  closeDialog() {
    this.dialog?.close?.();
  }

  // A handler for the dialog that runs fn with the board's cx, then redraws the dialog.
  onBoard(d, fn) {
    return this.choose((cx) => {
      fn(cx);
      d.redraw?.();
    });
  }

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

  // A search among Jira's boards by name.
  boardPicker() {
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

  pickerView(t, id, p, onPick) {
    const note = (text) => div().px(8).py(5).text_color(t.dim).whitespace_normal().child(text);
    return v_flex()
      .child(field(`${id}-q`, Input.new(p.input).w_full().text_color(t.foreground), { icon: "search" }))
      .when(Boolean(p.found || p.loading || p.error), (el) =>
        el.child(
          v_flex()
            .id(`${id}-list`)
            .mt(4)
            .p(4)
            .max_h(190)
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

  // The view Tasks open with; it comes into view at once.
  makeDefault(view, patch, cx) {
    this.viewId = null;
    this.updateBoard({ ...patch, defaultView: view.id }, cx);
    if (!this.data.get(view.id)) this.loadView(view, cx);
  }

  settingsDialog(t, d) {
    const b = this.board;
    const boards = new Map(b.views.filter((v) => v.source === "board").map((v) => [v.board, v]));
    const viewRow = (v) => {
      const on = b.defaultView === v.id;
      return row(`bd-s-${v.id}`, {
        icon: div()
          .size(13)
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
        .child(this.area(t, "bd-s-msg", Textarea.new(d.message).w_full().text_size(TEXT.body).text_color(t.foreground)))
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

  loadCounts(cx) {
    cx.spawn(async (cx) => {
      const api = await this.api();
      await Promise.all(
        this.board.views
          .filter((v) => v.source === "jql" && v.id !== this.view().id)
          .map(async (v) => {
            const hide = (v.hide ?? []).map((s) => `"${s}"`).join(", ");
            const jql = hide ? `(${v.jql.replace(/ORDER BY.*$/i, "")}) AND status not in (${hide})` : v.jql;
            this.counts.set(v.id, await api.count(jql).catch(() => null));
          }),
      );
      cx.notify();
    });
  }

  // What the board knows about a task beyond Jira: worktree, its tab (named after the key, or with a
  // terminal in the worktree) and space, agents, PR. A space is a project; a task is a tab in it.
  local(key) {
    const wt = this.worktrees.find((w) => w.key === key) ?? null;
    const all = spaces();
    const inWt = (tb) => wt && panes().some((p) => p.tab === tb.id && p.cwd?.startsWith(wt.path));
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
    const rank = { blocked: 3, working: 2, done: 1, idle: 0 };
    const agent = spaceAgents.sort((a, b) => (rank[b.status] ?? 0) - (rank[a.status] ?? 0))[0] ?? null;
    const prs = [...(this.prs?.AUTHOR ?? []), ...(this.prs?.REVIEWER ?? [])].filter((p) => keyIn(p.branch) === key || keyIn(p.title) === key);
    return { wt, space, tab, agent, pr: prs[0] ?? null };
  }

  openIssue(key, cx) {
    this.selected = key;
    if (!this.from) this.save();
    this.issue?.comment?.release();
    const comment = TextareaState.new({ placeholder: "Comment… (Jira markup)" });
    comment.set_auto_grow(2, 8);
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

  // The task just asked for from the PR panel and not opened yet.
  askedFor() {
    const asked = shared(OPEN_TASK);
    return asked && asked.at !== this.askedTask && Date.now() - asked.at < 10_000 ? asked : null;
  }

  // Out of the open task: to the PR it was opened from (the clock then clears it here), else to the board.
  back(cx) {
    if (this.from) openSide("pr");
    else this.closeIssue(cx);
  }

  closeIssue(cx) {
    this.issue?.comment?.release();
    this.issue = null;
    this.selected = null;
    this.save();
    cx.notify();
  }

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

  // The status button opens the transitions as a popover.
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
        this.error = e?.status === 401 ? "Jira rejected the token (401)" : `Can’t reach Jira: ${this.describe(e)}`;
      }
      this.busy = null;
      cx.notify();
    });
  }

  // ---- sessions

  // Where a new worktree for this task goes: a [repo] tag in the summary, else the repo most of this
  // project's worktrees are in, else the PR's repo.
  suggestRepos(card, pr) {
    const names = this.repos.map((r) => r.name);
    const tagged = [...(card.summary ?? "").matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].toLowerCase()).filter((n) => names.includes(n));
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

  openStart(card, cx) {
    const { wt, pr } = this.local(card.key);
    const { ordered, why } = this.suggestRepos(card, pr);
    const reviewing = pr && pr.role === "REVIEWER";
    const branch = wt ? wt.dir : pr ? pr.branch : `${card.key}${slug(card.summary) ? `-${slug(card.summary)}` : ""}`;
    const text = this.firstMessage()
      .replaceAll("{key}", card.key)
      .replaceAll("{url}", `${this.server()}/browse/${card.key}`)
      .replaceAll("{pr}", pr?.url ?? "");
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
    this.showDialog(d, (t, d) => this.startDialog(t, d), {
      height: 620,
      setup: () => {
        const message = TextareaState.new({ value: text });
        message.set_auto_grow(3, 8);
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

  firstMessage() {
    return workbench().board?.firstMessage ?? this.board.firstMessage;
  }

  saveFirstMessage(text, cx) {
    cx.spawn(async (cx) => {
      try {
        const bench = await updateJson("workbench.json", (w) => ({ ...w, board: { ...(w.board ?? {}), firstMessage: text } }));
        setShared("workbench.config", { ...workbench(), board: bench.board });
      } catch (e) {
        this.error = `Couldn’t save workbench.json: ${this.describe(e)}`;
      }
      cx.notify();
    });
  }

  // The agents Workbench has enabled, each started with the person's effort and permissions and a first message;
  // preferred: Workbench's default agent, else the first.
  async launchers() {
    const [known, bench] = await Promise.all([knownAgents({}).catch(() => []), readJson("workbench.json")]);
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
  startSession(d, cx) {
    const repo = this.repos.find((r) => r.name === d.repo);
    const branch = d.branchInput.value().trim();
    if (!branch || (!d.wt && !repo)) return;
    const agent = d.launchers.find((a) => a.id === d.agent);
    const run_ = agent ? agent.argv(d.message.value().trim()) : ["sh", "-c", 'exec "${SHELL:-zsh}" -l'];
    const repoName = d.wt?.repo ?? repo.name;
    const project = this.projectSpace(repoName, d.wt ? null : repo.path);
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
        .catch(() => ({}));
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

  // The project's space: named after the repository, or with a terminal in its main checkout.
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

  openSession(card, cx) {
    const { space, tab } = this.local(card.key);
    if (space) {
      run("space.select", { id: space.id });
      if (tab) run("tab.select", { id: tab.id });
      this.save();
    } else this.openStart(card, cx);
  }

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

  openViewEditor(view, cx) {
    const v = view ?? {
      id: `view-${Date.now()}`,
      name: "New view",
      source: "jql",
      jql: "assignee = currentUser() AND statusCategory != Done",
      prs: [],
      columns: this.board.columnsBoard ? "board" : "status",
      hide: [],
    };
    const d = { kind: "view", isNew: !view, draft: { ...v, prs: [...(v.prs ?? [])], hide: [...(v.hide ?? [])] }, check: null };
    this.showDialog(d, (t, d) => this.viewDialog(t, d), {
      height: 640,
      setup: () => {
        const jql = TextareaState.new({ value: v.jql ?? "" });
        jql.set_auto_grow(2, 6);
        return { name: InputState.new({ value: v.name }), jql };
      },
    });
    this.loadInfo(d, cx);
  }

  // The name and quick filters of the edited view's board.
  loadInfo(d, cx) {
    const id = d.draft.board;
    if (!id) return;
    cx.spawn(async (cx) => {
      const b = await (await this.api()).board(id).catch(() => null);
      if (b && d.draft.board === id) d.info = b;
      d.redraw?.();
      cx.notify();
    });
  }

  checkJql(d, cx) {
    const jql = d.jql.value().trim();
    d.check = { loading: true };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        d.check = { count: await (await this.api()).count(jql) };
      } catch (e) {
        d.check = { error: e?.detail ?? this.describe(e) };
      }
      cx.notify();
    });
  }

  saveView(d, cx) {
    const draft = { ...d.draft, name: d.name.value().trim() || "View", jql: d.jql.value().trim() };
    const views = d.isNew ? [...this.board.views, draft] : this.board.views.map((v) => (v.id === draft.id ? draft : v));
    this.updateBoard({ views }, cx);
    this.viewId = draft.id;
    this.data.delete(draft.id);
    d.close?.();
    this.loadView(draft, cx);
  }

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

  // Task type as a colored square: bugs red, stories green, tasks blue, features and epics purple.
  typeColor(t, type) {
    const s = (type ?? "").toLowerCase();
    if (s.includes("bug")) return t.ansi1;
    if (s.includes("story")) return t.ansi2;
    if (s.includes("epic") || s.includes("feature")) return t.ansi5;
    if (s.includes("research") || s.includes("spike")) return t.ansi3;
    if (s.startsWith("pr")) return t.ansi6;
    return t.ansi4;
  }

  agentColor(t, status) {
    return { blocked: t.blocked, working: t.working, done: t.done, idle: t.idle }[status] ?? t.dim;
  }

  prColor(t, pr) {
    return pr.conflicted || pr.needsWork ? t.ansi1 : pr.approved ? t.ansi2 : t.ansi3;
  }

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

  viewMenu(view) {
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

  allCards() {
    return [...this.data.values()].flatMap((d) => d.issues ?? []);
  }

  render(cx) {
    const t = colors();
    this.t = t;
    // Its first frame already: the clock opens it a moment later.
    const asked = this.askedFor();
    if (asked && this.issue?.key !== asked.key) this.issue = { key: asked.key, loading: true, tab: "description" };
    if (asked) this.from = { pr: asked.pr, tab: tabNow() };
    const stop = (_e, cx) => cx.stop_propagation(),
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
        const width = size.width / (settings().zoom ?? 1),
          kind = (w) => [w < 1160, w < 940, w < 760].join();
        const changed = kind(width) !== kind(this.width);
        this.width = width;
        this.height = size.height / (settings().zoom ?? 1);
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
          h_flex()
            .px(14)
            .py(6)
            .gap(8)
            .items_center()
            .bg(tint(t.ansi1, 0.09))
            .border_b(1)
            .border_color(t.border)
            .child(div().flex_1().min_w(0).whitespace_normal().text_color(t.ansi1).child(this.error))
            .child(
              iconButton("bd-err", "x", "Dismiss", (_e, cx) => {
                this.error = null;
                cx.notify();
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

  topBar(t) {
    const view = this.view(),
      entry = this.data.get(view.id);
    if (this.solo)
      return h_flex()
        .h(40)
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
      .h(44)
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
          .on_mouse_down("left", (_e, cx) => {
            cx.stop_propagation();
            this.query.focus();
          })
          .when(Boolean(this.find), (el) => el.child(iconButton("bd-search-x", "x", "Clear (Esc)", (_e, cx) => this.stopSearch(cx), { size: "sm" }))),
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
            .when(this.board.defaultView === v.id, (el) => el.child(icon("star", { size: 11, color: t.dim })))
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
        .on_hover((h, cx) => {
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

  // A status as a band: its color says how far it is (Jira's category: to do, in progress, done). In the list it folds.
  statusHeader(t, c, folds) {
    const category = c.cards.find((x) => x.category)?.category,
      tone = { new: t.muted, indeterminate: t.ansi3, done: t.ansi2 }[category] ?? t.ansi4;
    return h_flex()
      .id(`bd-status-${c.name}`)
      .h(30)
      .flex_none()
      .px(9)
      .gap(8)
      .items_center()
      .rounded(RADIUS.control)
      .bg(t.raised)
      .when(folds, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            if (this.folded.has(c.name)) this.folded.delete(c.name);
            else this.folded.add(c.name);
            this.save();
            cx.notify();
          }),
      )
      .child(div().w(3).h(14).flex_none().rounded(2).bg(tone))
      .child(div().min_w(0).truncate().text_size(TEXT.body).font_semibold().text_color(t.foreground).child(c.name))
      .child(count(c.cards.length))
      .child(div().flex_1())
      .when(folds, (el) => el.child(icon(this.folded.has(c.name) ? "chevron-right" : "chevron-down", { size: 12, color: t.dim })));
  }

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
      .map((p) => ({ key: keyIn(p.branch) ?? keyIn(p.title) ?? `PR #${p.id}`, summary: p.title, status: "PR", type: "PR", project: p.repo, prOnly: p }));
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

  // status: shown where the column doesn't say it (the search).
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
          .child(dot(this.prColor(t, thePr), 6))
          .child(say(`#${thePr.id}${thePr.comments ? ` · ${thePr.comments}` : ""}`)),
      );
    return (
      v_flex()
        .id(`bd-card-${card.key}`)
        .w_full()
        .px(11)
        .py(9)
        .gap(5)
        .rounded(RADIUS.menu)
        .cursor_pointer()
        .relative()
        .when(selected, (el) => el.bg(t.selected))
        .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
        .on_hover((h, cx) => {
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
            .when(Boolean(role), (el) => el.child(tag(role).when(hovered, (x) => x.opacity(0))))
            .when(Boolean(agent), (el) => el.child(dot(this.agentColor(t, agent.status)).when(hovered, (x) => x.opacity(0)))),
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
            h_flex()
              .id(`bd-link-${n}`)
              .px(16)
              .h(32)
              .gap(8)
              .items_center()
              .cursor_pointer()
              .flex_shrink_0()
              .hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.openIssue(l.key, cx))
              .child(
                div()
                  .w(110)
                  .flex_none()
                  .truncate()
                  .text_size(TEXT.meta)
                  .text_color(t.dim)
                  .child(l.kind ?? ""),
              )
              .child(keyText(l.key))
              .child(div().flex_1().min_w(0).truncate().child(l.summary))
              .child(say(l.status)),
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
                    button("bd-status", `${d.status}`, (_e, cx) => this.openTransitions(cx), { popover: "bd-status", disabled: this.busy === "move" }).child(
                      this.busy === "transitions" ? icon("loader-circle", { size: 12 }).spin(900) : icon("chevron-down", { size: 12 }),
                    ),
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
                          .child(dot(this.prColor(t, pr)))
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
                          .child(dot(this.agentColor(t, agent?.status)))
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
            .child(this.area(t, "bd-comment", Textarea.new(issue.comment).w_full().text_size(TEXT.body).text_color(t.foreground)))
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

  options(id, list, current, onPick) {
    return segments(
      id,
      list.map((o) => ({ value: o.id, label: o.label })),
      current,
      (value, cx) => {
        onPick(value);
        cx.notify();
      },
    ).flex_wrap();
  }

  label(t, text) {
    return div().mb(6).text_size(TEXT.meta).text_color(t.dim).child(text);
  }

  // A frame for a Textarea (the kit's field is one line high).
  area(t, id, el, monospace) {
    return div()
      .id(id)
      .min_h(34)
      .px(10)
      .py(7)
      .flex()
      .items_center()
      .rounded(RADIUS.control)
      .border_1()
      .border_color(t.input)
      .bg(t.surface)
      .cursor_text()
      .when(Boolean(monospace), (x) => x.font_family(mono()).text_size(TEXT.body))
      .child(el);
  }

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
        v_flex()
          .child(this.label(t, "First message"))
          .child(this.area(t, "bd-msg", Textarea.new(d.message).w_full().text_size(TEXT.body).text_color(t.foreground))),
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

  viewDialog(t, d) {
    const v = d.draft;
    const toggle = (list, value) => (list.includes(value) ? list.filter((x) => x !== value) : [...list, value]);
    const statuses = [...new Set([...(this.data.get(this.view().id)?.issues ?? []).map((i) => i.status), ...v.hide])];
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
    const save = (_e, cx) => {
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
                .child(this.area(t, "bd-v-jql", Textarea.new(d.jql).w_full().font_family(mono()).text_size(TEXT.body).text_color(t.foreground), true))
                .child(
                  h_flex()
                    .mt(6)
                    .gap(8)
                    .items_center()
                    .child(button("bd-v-check", "Check", (_e, cx) => this.checkJql(d, cx), { kind: "ghost", size: "sm", icon: "check" }))
                    .when(Boolean(d.check), (el) =>
                      el.child(
                        say(d.check.loading ? "Checking…" : d.check.error ? d.check.error : `${d.check.count} issues`, d.check.error ? t.ansi1 : t.muted),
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
