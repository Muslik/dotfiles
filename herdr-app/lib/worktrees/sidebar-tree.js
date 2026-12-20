// @ts-check
import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { panes, agents, run, window, settings } from "herdr";
import { setShared, shared } from "../config/state.js";
import { rememberAnchor } from "../ui/popover.js";
import { contextMenu, openMenu as kitMenu } from "../ui/menu.js";
import { kitItems } from "./actions.js";
import { checkoutOf, worktreesOf } from "./worktrees-git.js";
import { goToWorktree, tabPlaces } from "./worktrees-entry.js";
import { gitAt } from "../panels/panels.js";
import { mono as monoFont, tint } from "../ui/tokens.js";

// The sidebar's project tree: under a space (a project), the worktrees its terminals are in and the
// agents in each, then worktrees with no terminal, then "Add worktree". Git is asked on a timer, never
// in render. Copied into my-sheet-side as worktrees-tree.js by workbench/sync.py.

const BRANCH_ICON = "assets/icons/git-branch.svg";
const MORE_ICON = "assets/icons/ellipsis.svg";
const INFO_TTL = 20_000,
  LIST_TTL = 30_000;

/**
 * @typedef {Record<string, import("../ui/tokens.js").Color>} Theme
 * @typedef {import("herdr").AgentInfo} AgentInfo
 * @typedef {import("herdr").SpaceInfo} SpaceInfo
 * @typedef {import("./worktrees-git.js").Checkout} Checkout
 * @typedef {import("./worktrees-git.js").Worktree} Worktree
 * @typedef {import("./actions.js").MenuData} MenuData
 */

// An agent's status, left of its icon: a turning ring while working,
// "!" when it needs you, a filled dot when it finished, a faint one when idle.
/** @param {Theme} t @param {string | null | undefined} status */
function statusMark(t, status) {
  const slot = h_flex().w(14).flex_none().items_center().justify_center();
  if (status === "blocked")
    return h_flex().h(16).px(4).flex_none().items_center().rounded(4).bg(tint(t.blocked, 0.15)).text_color(t.blocked).text_size(10).font_semibold().child("!");
  if (status === "working") return slot.child(svg("assets/icons/loader-circle.svg").size(11).text_color(t.working).spin(900));
  const dot = div().size(7).rounded_full();
  if (status === "idle") return slot.child(div().size(5).rounded_full().bg(t.input));
  return status === "done" ? slot.child(dot.bg(t.done)) : slot;
}

// A session's name: its own title ("KEY · what it does"), else the pane's or tab's name. The key is set apart.
/** @param {Theme} t @param {AgentInfo} a @param {string} mono the monospace font */
function sessionLabel(t, a, mono) {
  const text = a.pane_name || a.title || (/^\d+$/.test(a.tab_name) ? "" : a.tab_name) || a.program?.name || "";
  const m = /^([A-Z][A-Z0-9]+-\d+)\s*(?:·|:|—|-)\s*(.+)$/.exec(text);
  if (!m) return div().flex_1().min_w(0).truncate().child(text);
  return h_flex()
    .flex_1()
    .min_w(0)
    .gap(6)
    .items_center()
    .child(div().flex_none().font_family(mono).text_size(11).text_color(t.dim).child(m[1]))
    .child(div().flex_1().min_w(0).truncate().child(m[2]));
}

/** @param {import("herdr").Program | null | undefined} program @param {number} size @param {Theme} t */
function appIcon(program, size, t) {
  if (!program?.icon) return null;
  return program.tint ? svg(program.icon).size(size).flex_none().text_color(t.foreground) : image(program.icon).size(size).flex_none();
}

// A row's ⋯ remembers itself as its menu's control, and stops the press from reaching the row.
/** @param {string} key @returns {(e: any, cx: any) => void} */
const press = (key) => (e, cx) => {
  rememberAnchor(key, e);
  cx.stop_propagation();
};
/** @param {unknown} _e @param {any} cx */
const stop = (_e, cx) => cx.stop_propagation();

/** @param {string} path */
const menuKey = (path) => `wt-menu-${path}`;
/** @param {string} path @param {string} title @param {MenuData[]} items */
const openMenu = (path, title, items) => kitMenu(menuKey(path), kitItems(items), { title, width: 250 });
/** @param {string} path @param {string} title @param {MenuData[]} items @param {any} e the right press */
const rowMenu = (path, title, items, e) => contextMenu(menuKey(path), e, kitItems(items), { title, width: 250 });

/** The project tree under each space of the sidebar: it asks git on a timer and draws from what it knows. */
export class WorktreeTree {
  /** @param {any} cx the spaces list's */
  constructor(cx) {
    /** @type {Map<string, { checkout: Checkout | null, at: number }>} */
    this.info = new Map(); // cwd -> { checkout, at }
    /** @type {Map<string, { list: Worktree[], at: number }>} */
    this.lists = new Map(); // main checkout -> { list, at }
    /** @type {string | null} */
    this.hover = null;
    /** @type {Set<string>} */
    this.expanded = new Set(); // space ids showing all idle worktrees
    this.busy = false;
    cx.timer.every(1500, (/** @type {any} */ cx) => {
      if (window()?.visible !== false) this.tick(cx);
    });
    this.tick(cx);
  }

  /** Asks git about new folders and stale lists; redraws when something changed. @param {any} cx */
  tick(cx) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async (/** @type {any} */ cx) => {
      let changed = false;
      const now = Date.now();
      const cwds = [
        ...new Set(
          panes()
            .map((p) => p.cwd)
            .filter(Boolean),
        ),
      ];
      for (const cwd of cwds) {
        const known = this.info.get(cwd);
        if (known && now - known.at < INFO_TTL) continue;
        const checkout = await checkoutOf(cwd).catch(/** @returns {null} */ () => null);
        if (JSON.stringify(known?.checkout) !== JSON.stringify(checkout)) changed = true;
        this.info.set(cwd, { checkout, at: now });
      }
      const mains = new Set([...this.info.values()].map((v) => v.checkout?.main).filter(Boolean));
      for (const main of mains) {
        const known = this.lists.get(main);
        // A worktree made just now: a terminal is in it, the list doesn't have it yet.
        const fresh = [...this.info.values()].some((v) => v.checkout?.main === main && !known?.list.some((w) => w.path === v.checkout.root));
        if (known && now - known.at < (fresh ? 1000 : LIST_TTL)) continue;
        const list = await worktreesOf(main).catch(/** @returns {Worktree[]} */ () => []);
        if (JSON.stringify(known?.list) !== JSON.stringify(list)) changed = true;
        this.lists.set(main, { list, at: now });
      }
      if (changed) {
        setShared(
          "worktrees.index",
          Object.fromEntries([...this.lists].map(([main, v]) => [main, v.list.map((w) => ({ path: w.path, branch: w.branch, main: w.main, at: w.at }))])),
        );
        cx.notify();
      }
      this.busy = false;
    });
  }

  /** Ask again soon: a worktree was made or removed. */
  stale() {
    for (const v of this.lists.values()) v.at = 0;
  }

  /** The space's agents, each with the checkout it works in. @param {SpaceInfo} space @returns {{ a: AgentInfo, c: Checkout | null }[]} */
  agentsOf(space) {
    const cwd = new Map(panes().map((p) => [p.pane, p.cwd]));
    return agents()
      .filter((a) => a.space === space.id)
      .map((a) => ({ a, c: this.info.get(cwd.get(a.pane))?.checkout ?? null }));
  }

  /**
   * The fold chevron of a space with agents in git (a blank slot otherwise, to keep names aligned).
   * @param {Theme} t @param {SpaceInfo} space @returns {import("gpui-kit").Element}
   */
  chevron(t, space) {
    const main = this.mainOf(space);
    const something = this.agentsOf(space).length > 0 || (main && (this.lists.get(main)?.list ?? []).some((w) => !w.main));
    if (!something) return div().w(12).flex_none();
    const folded = Boolean(shared("worktrees.folded")?.[space.id]);
    return div()
      .id(`fold-${space.id}`)
      .w(12)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_mouse_up("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        const next = { ...(shared("worktrees.folded") ?? {}) };
        if (folded) delete next[space.id];
        else next[space.id] = true;
        setShared("worktrees.folded", next);
      })
      .child(svg(`assets/icons/chevron-${folded ? "right" : "down"}.svg`).size(11));
  }

  /** The space's repository (main checkout): from its agents, else from any of its terminals. @param {SpaceInfo} space @returns {string | null} */
  mainOf(space) {
    const tabIds = new Set(space.tabs.map((tb) => tb.id));
    const pane = panes().find((p) => p.terminal && tabIds.has(p.tab) && this.info.get(p.cwd)?.checkout);
    return pane ? this.info.get(pane.cwd).checkout.main : null;
  }

  /** Whether the space shows a tree (its row then leaves the branch to it). @param {SpaceInfo} space @returns {boolean} */
  shows(space) {
    return !shared("worktrees.folded")?.[space.id] && (this.agentsOf(space).some((x) => x.c) || (this.lists.get(this.mainOf(space))?.list.length ?? 0) > 1);
  }

  /**
   * The most urgent status of the space's agents, for the space's own row: only while they are folded away.
   * @param {Theme} t @param {SpaceInfo} space @returns {import("gpui-kit").Element | null}
   */
  mark(t, space) {
    if (!shared("worktrees.folded")?.[space.id]) return null;
    /** @type {Record<string, number>} */
    const rank = { blocked: 4, working: 3, done: 2, idle: 1 };
    const top = this.agentsOf(space)
      .map((x) => x.a.status)
      .sort((a, b) => (rank[b] ?? 0) - (rank[a] ?? 0))[0];
    return top ? statusMark(t, top) : null;
  }

  /** The tree's rows under a space: worktrees with tabs, agent cards, then the idle worktrees folded. @param {Theme} t @param {SpaceInfo} space @returns {import("gpui-kit").Element[]} */
  rows(t, space) {
    if (shared("worktrees.folded")?.[space.id]) return [];
    const mono = monoFont();
    const all = this.agentsOf(space);
    const mine = all.filter((x) => x.c),
      loose = all.filter((x) => !x.c).map((x) => x.a);
    const main = mine[0]?.c.main ?? this.mainOf(space);
    if (!main && !loose.length) return [];
    /** @type {Map<string, Checkout & { agents: AgentInfo[] }>} */
    const groups = new Map();
    for (const { a, c } of mine) {
      if (!groups.has(c.root)) groups.set(c.root, { ...c, agents: [] });
      groups.get(c.root).agents.push(a);
    }
    const list = main ? (this.lists.get(main)?.list ?? []) : [];
    const ordered = [...groups.values()].sort((a, b) => Number(a.linked) - Number(b.linked) || a.branch.localeCompare(b.branch));
    // Every worktree with tabs in this space gets a row (with agents: a card); the shown one is marked.
    const places = tabPlaces(space),
      count = /** @type {Map<string, number>} */ (new Map()),
      standing = /** @type {Set<string>} */ (new Set());
    for (const path of places?.home.values() ?? []) {
      count.set(path, (count.get(path) ?? 0) + 1);
      if (!groups.has(path)) standing.add(path);
    }
    /** @param {string} path */
    const isHere = (path) => space.active && places?.current === path;
    /** @param {string} path */
    const tabsMark = (path) =>
      count.get(path) > 1
        ? div()
            .flex_none()
            .text_size(10.5)
            .text_color(t.dim)
            .tooltip(`${count.get(path)} tabs`)
            .child(String(count.get(path)))
        : null;
    const idle = list.filter((w) => !w.main && !groups.has(w.path) && !standing.has(w.path)).sort((a, b) => b.at - a.at);
    const showIdle = this.expanded.has(space.id);
    /** @type {import("gpui-kit").Element[]} */
    const out = [];

    /** @param {{ path: string, branch: string }} w @returns {MenuData[]} */
    const menuFor = (w) => [
      { label: "New tab here", icon: "tab-plus", action: { type: "open-tab", space: space.id, path: w.path } },
      { label: "Git", icon: BRANCH_ICON, action: { type: "git", path: w.path } },
      { label: "Open in", icon: "folder-open", openIn: w.path, separated: true },
      { label: "Copy path", icon: "copy", action: { type: "copy", text: w.path } },
      { label: "Copy branch name", icon: "copy", action: { type: "copy", text: w.branch } },
      ...(w.path !== main
        ? /** @type {MenuData[]} */ ([
            {
              label: "Remove worktree…",
              icon: "trash",
              danger: true,
              separated: true,
              action: { type: "remove", path: w.path, branch: w.branch, main, space: space.id },
            },
          ])
        : []),
    ];

    /** @param {Checkout & { path: string }} w @param {{ dim: boolean, open: boolean, onClick: (e: any, cx: any) => void }} options */
    const worktreeRow = (w, { dim, open, onClick }) => {
      const id = `wt-${space.id}-${w.path}`,
        hovered = this.hover === id;
      return h_flex()
        .id(id)
        .h(26)
        .pl(24)
        .pr(4)
        .gap(7)
        .items_center()
        .rounded(7)
        .flex_none()
        .cursor_pointer()
        .text_color(dim ? t.dim : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_hover((h, cx) => {
          this.hover = h ? id : this.hover === id ? null : this.hover;
          cx.notify();
        })
        .on_click(onClick)
        .on_mouse_down("right", (e) => rowMenu(w.path, w.branch, menuFor(w), e))
        .child(svg(BRANCH_ICON).size(13).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(11.5).child(w.branch))
        .when(Boolean(w.detached) && !hovered, (el) =>
          el.child(div().flex_none().text_size(10.5).text_color(t.ansi3).tooltip("No branch: HEAD is a commit").child(`detached @${w.detached}`)),
        )
        .when(hovered, (el) =>
          el.child(
            div()
              .id(`${id}-more`)
              .size(20)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(5)
              .text_color(t.muted)
              .hover((s) => s.bg(t.raised).text_color(t.foreground))
              .on_mouse_down("left", press(menuKey(w.path)))
              .on_click((_e, cx) => {
                cx.stop_propagation();
                openMenu(w.path, w.branch, menuFor(w));
              })
              .child(svg(MORE_ICON).size(13)),
          ),
        );
    };

    /** @type {Record<string, number>} */
    const rank = { blocked: 4, working: 3, done: 2, idle: 1 };
    const activeTab = space.active ? space.tabs.find((tb) => tb.active)?.id : null;
    /** @param {number | null} ms */
    const ago = (ms) => {
      if (!ms) return "";
      const m = Math.floor((Date.now() - ms) / 60000);
      return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
    };
    /** @type {Record<string, import("../ui/tokens.js").Color>} */
    const statusColor = { working: t.working, blocked: t.blocked, done: t.done };
    /** @type {Record<string, string>} */
    const statusWord = { working: "running", blocked: "needs you", done: "done" };
    /** @param {AgentInfo} a */
    const agentRow = (a) =>
      h_flex()
        .id(`wt-a-${a.pane}`)
        .h(24)
        .pr(4)
        .gap(7)
        .items_center()
        .rounded(6)
        .flex_none()
        .cursor_pointer()
        .text_size(12)
        .text_color(a.focused ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("space.select", { id: space.id });
          run("tab.select", { id: a.tab });
          run("pane.focus", { pane: a.pane });
        })
        .child(statusMark(t, a.status))
        .child(appIcon(a.program, 14, t) ?? div().w(14).flex_none())
        .child(sessionLabel(t, a, mono))
        .child(
          div()
            .flex_none()
            .text_size(10.5)
            .text_color(statusColor[a.status] ?? t.dim)
            .child([statusWord[a.status], ago(a.since)].filter((x, i, [word]) => x && !(i && word && x === "now")).join(" ")),
        );

    // The main checkout is always at hand; an agent in it has its card instead.
    const rows =
      list.length > 1
        ? list
            .filter((w) => !groups.has(w.path) && (w.main || standing.has(w.path)))
            .sort((a, b) => Number(b.main) - Number(a.main) || a.branch.localeCompare(b.branch))
        : [];
    for (const w of rows) {
      const here = isHere(w.path),
        tabs = tabsMark(w.path);
      out.push(
        h_flex()
          .id(`wt-row-${space.id}-${w.path}`)
          .h(26)
          .ml(20)
          .mr(2)
          .pl(8)
          .pr(6)
          .gap(7)
          .items_center()
          .rounded(7)
          .flex_none()
          .cursor_pointer()
          .when(here, (el) => el.bg(t.selected).text_color(t.foreground))
          .when(!here, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover)))
          .on_click(() => goToWorktree(space.id, w))
          .on_mouse_down("right", (e) => rowMenu(w.path, w.branch, menuFor(w), e))
          .child(
            svg(BRANCH_ICON)
              .size(13)
              .flex_none()
              .text_color(here ? t.accent : t.dim),
          )
          .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(12).child(w.branch))
          .when(Boolean(tabs), (el) => el.child(tabs))
          .when(w.main, (el) => el.child(div().flex_none().px(5).rounded(4).border_1().border_color(t.input).text_size(10).text_color(t.dim).child("primary"))),
      );
    }

    for (const g of ordered) {
      const id = `wt-${space.id}-${g.root}`,
        hovered = this.hover === id;
      const top = g.agents.map((a) => a.status).sort((x, y) => (rank[y] ?? 0) - (rank[x] ?? 0))[0];
      const here = places ? isHere(g.root) : g.agents.some((a) => a.tab === activeTab),
        tabs = tabsMark(g.root);
      const many = g.agents.length > 3,
        open = !many || this.expanded.has(`agents:${g.root}`);
      const w = { path: g.root, branch: g.branch };
      out.push(
        v_flex()
          .id(id)
          .ml(20)
          .mr(2)
          .my(2)
          .px(8)
          .py(6)
          .gap(2)
          .rounded(9)
          .flex_none()
          .cursor_pointer()
          .border_1()
          .when(here, (el) => el.bg(t.selected).border_color(t.input))
          .when(!here, (el) => el.border_color(tint(t.background, 0)).hover((s) => s.bg(t.hover)))
          .on_hover((h, cx) => {
            this.hover = h ? id : this.hover === id ? null : this.hover;
            cx.notify();
          })
          .on_click(() => {
            if (places) return goToWorktree(space.id, { path: g.root });
            run("space.select", { id: space.id });
            run("tab.select", { id: g.agents[0].tab });
          })
          .on_mouse_down("right", (e) => rowMenu(w.path, g.branch, menuFor(w), e))
          .child(
            h_flex()
              .h(20)
              .gap(7)
              .items_center()
              .child(
                open
                  ? h_flex()
                      .w(14)
                      .flex_none()
                      .justify_center()
                      .child(
                        svg(BRANCH_ICON)
                          .size(13)
                          .text_color(here ? t.accent : t.dim),
                      )
                  : statusMark(t, top),
              )
              .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(12).font_semibold().text_color(t.foreground).child(g.branch))
              .when(Boolean(tabs), (el) => el.child(tabs))
              .when(!g.linked, (el) =>
                el.child(div().flex_none().px(5).rounded(4).border_1().border_color(t.input).text_size(10).text_color(t.muted).child("primary")),
              )
              .when(hovered, (el) =>
                el.child(
                  div()
                    .id(`${id}-review`)
                    .size(20)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(5)
                    .text_color(t.muted)
                    .hover((s) => s.bg(t.raised).text_color(t.foreground))
                    .tooltip("Git")
                    .on_mouse_down("left", stop)
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      gitAt(g.root);
                    })
                    .child(svg(BRANCH_ICON).size(13)),
                ),
              )
              .when(hovered, (el) =>
                el.child(
                  div()
                    .id(`${id}-more`)
                    .size(20)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(5)
                    .text_color(t.muted)
                    .hover((s) => s.bg(t.raised).text_color(t.foreground))
                    .on_mouse_down("left", press(menuKey(w.path)))
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      openMenu(w.path, g.branch, menuFor(w));
                    })
                    .child(svg(MORE_ICON).size(13)),
                ),
              ),
          )
          .when(Boolean(g.detached), (el) => el.child(div().pl(21).text_size(10.5).text_color(t.ansi3).child(`detached @${g.detached}`)))
          .when(many, (el) =>
            el.child(
              h_flex()
                .id(`${id}-agents`)
                .h(22)
                .pl(4)
                .gap(6)
                .items_center()
                .text_size(11.5)
                .text_color(t.dim)
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  const k = `agents:${g.root}`;
                  if (this.expanded.has(k)) this.expanded.delete(k);
                  else this.expanded.add(k);
                  cx.notify();
                })
                .child(div().flex_1().child(`${g.agents.length} agents`))
                .child(svg(`assets/icons/chevron-${open ? "down" : "right"}.svg`).size(11)),
            ),
          )
          .when(open, (el) => el.children(g.agents.map(agentRow))),
      );
    }
    // Agents outside any git checkout (a space on a plain folder): right under the space.
    for (const a of loose) out.push(div().ml(24).mr(2).flex_none().child(agentRow(a)));
    if (idle.length) {
      // A fold, not a checkout: no branch icon, smaller and dimmer than the rows above.
      out.push(
        h_flex()
          .id(`wt-more-${space.id}`)
          .h(22)
          .mt(2)
          .mb(4)
          .ml(20)
          .pl(8)
          .pr(6)
          .gap(7)
          .items_center()
          .rounded(7)
          .flex_none()
          .cursor_pointer()
          .text_size(10.5)
          .text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .on_click((_e, cx) => {
            if (showIdle) this.expanded.delete(space.id);
            else this.expanded.add(space.id);
            cx.notify();
          })
          .child(
            div()
              .w(13)
              .flex_none()
              .flex()
              .justify_center()
              .child(svg(`assets/icons/chevron-${showIdle ? "down" : "right"}.svg`).size(10)),
          )
          .child(
            div()
              .flex_none()
              .child(showIdle ? "Hide the rest" : `${idle.length} more`),
          )
          .child(div().flex_1().h(1).bg(t.border)),
      );
      const all = this.expanded.has(`all:${space.id}`),
        shown = all ? idle : idle.slice(0, 8);
      if (showIdle) {
        for (const w of shown) {
          const id = `wt-${space.id}-${w.path}`,
            hovered = this.hover === id;
          out.push(
            h_flex()
              .id(id)
              .h(24)
              .ml(20)
              .pl(8)
              .pr(4)
              .gap(8)
              .items_center()
              .rounded(7)
              .flex_none()
              .cursor_pointer()
              .text_size(11.5)
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover))
              .on_hover((h, cx) => {
                this.hover = h ? id : this.hover === id ? null : this.hover;
                cx.notify();
              })
              .on_click(() => goToWorktree(space.id, w))
              .on_mouse_down("right", (e) => rowMenu(w.path, w.branch, menuFor(w), e))
              .child(div().size(6).flex_none().rounded_full().bg(t.border))
              .child(div().flex_1().min_w(0).truncate().font_family(mono).child(w.branch))
              .when(hovered, (el) =>
                el.child(
                  div()
                    .id(`${id}-more`)
                    .size(20)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(5)
                    .text_color(t.muted)
                    .hover((s) => s.bg(t.raised).text_color(t.foreground))
                    .on_mouse_down("left", press(menuKey(w.path)))
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      openMenu(w.path, w.branch, menuFor(w));
                    })
                    .child(svg(MORE_ICON).size(13)),
                ),
              ),
          );
        }
        if (idle.length > 8)
          out.push(
            h_flex()
              .id(`wt-all-${space.id}`)
              .h(22)
              .ml(20)
              .pl(22)
              .items_center()
              .flex_none()
              .cursor_pointer()
              .text_size(11)
              .text_color(t.dim)
              .hover((s) => s.text_color(t.muted))
              .on_click((_e, cx) => {
                const k = `all:${space.id}`;
                if (all) this.expanded.delete(k);
                else this.expanded.add(k);
                cx.notify();
              })
              .child(all ? "show fewer" : `show all ${idle.length}`),
          );
      }
    }
    return out;
  }
}
