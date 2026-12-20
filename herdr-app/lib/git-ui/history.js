// @ts-check
import { div } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { ago, longList, plural } from "./widgets.js";
import { button, empty, iconButton, pill, section, tag } from "../ui/controls.js";
import { icon } from "../ui/icons.js";
import { ICON, RADIUS } from "../ui/tokens.js";
import { graphCell } from "./graph.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof import("../ui/tokens.js").colors>} Theme
 * @typedef {import("./panel.js").GitPanel} GitPanel
 * @typedef {import("./panel.js").GitFile} GitFile
 * @typedef {{ key: string, h: number, label?: string, commit?: import("../clients/git.js").LogEntry, mine?: boolean,
 *   lane?: import("./graph.js").LaneRow | null, sel?: import("./panel.js").Selection }} HistoryRow a group heading, a commit, or the uncommitted changes
 */

const ROW = 42;

// The history as rows, laid out when it loads: pushed and unpushed apart, unless it is searched or drawn as a graph.
/**
 * The history's rows: the uncommitted changes, then the commits, pushed and unpushed apart when that applies.
 * @param {{ commits: import("../clients/git.js").LogEntry[], unpushed: Set<string>, loadedAll?: boolean, loadedQuery?: string, lanes?: import("./graph.js").LaneRow[] | null, view?: unknown }} p
 * @returns {HistoryRow[]}
 */
export function historyRows(p) {
  /** @type {HistoryRow[]} */
  const rows = [],
    grouped = !p.loadedAll && !p.loadedQuery && p.unpushed.size > 0;
  /** @type {string | null} */
  let group = null;
  p.commits.forEach((c, i) => {
    const mine = p.unpushed.has(c.sha),
      name = mine ? "NOT PUSHED" : "PUSHED";
    if (grouped && name !== group) {
      rows.push({ key: `g:${rows.length}`, h: 24, label: name });
      group = name;
    }
    rows.push({ key: `commit ${c.sha}`, h: ROW, commit: c, mine, lane: p.lanes?.[i] ?? null, sel: { kind: "commit", sha: c.sha } });
  });
  return p.view ? rows : [{ key: "wip", h: ROW + 2, sel: { kind: "wip" } }, ...rows];
}

/** @param {string} name @returns {El} */
function refTag(name) {
  const head = name.startsWith("HEAD -> "),
    label = name.replace(/^HEAD -> |^tag: /, "");
  return (head ? pill(label, "accent") : tag(label, { icon: name.startsWith("tag: ") ? "tag" : undefined })).max_w(150).overflow_hidden();
}

/**
 * The history list with its search box and scope.
 * @param {GitPanel} p
 * @param {Theme} t
 * @returns {El}
 */
export function historyView(p, t) {
  const chosen = p.selKey(),
    files = p.status?.files ?? [];
  /** @param {HistoryRow} r @param {El[]} inner */
  const row = (r, inner) =>
    h_flex()
      .id(`h-${r.key}`)
      .h(r.h)
      .px(8)
      .gap(8)
      .items_center()
      .rounded(RADIUS.control)
      .cursor_pointer()
      .when(r.key === chosen, (el) => el.bg(t.selected))
      .when(r.key !== chosen, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => {
        p.area = "history";
        p.handle.focus();
        p.select(r.sel, cx);
      })
      .children(inner);
  /** @param {HistoryRow} r @returns {El} */
  const draw = (r) => {
    if (r.label) return section(`gh-${r.key}`, r.label, { count: r.label === "NOT PUSHED" ? p.unpushed.size : undefined }).px(8);
    if (r.key === "wip") {
      const add = files.reduce((n, f) => n + (f.added ?? 0), 0),
        del = files.reduce((n, f) => n + (f.removed ?? 0), 0),
        staged = p.staged();
      return row(r, [
        div()
          .size(8)
          .flex_none()
          .rounded(4)
          .bg(files.length ? t.ansi3 : t.dim),
        v_flex()
          .flex_1()
          .min_w(0)
          .gap(1)
          .child(div().truncate().child("Uncommitted changes"))
          .child(
            h_flex()
              .gap(6)
              .text_size(11)
              .text_color(t.dim)
              .child(files.length ? plural(files.length, "file") : "nothing changed")
              .when(add > 0, (el) => el.child(div().text_color(t.ansi2).child(`+${add}`)))
              .when(del > 0, (el) => el.child(div().text_color(t.ansi1).child(`−${del}`)))
              .when(staged > 0, (el) => el.child(`${staged} staged`)),
          ),
      ]);
    }
    const c = r.commit;
    return row(r, [
      r.lane
        ? graphCell(t, r.lane, ROW)
        : div()
            .size(8)
            .flex_none()
            .rounded(4)
            .bg(r.mine ? t.accent : t.dim),
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(1)
        .child(
          div()
            .truncate()
            .child(c.subject || "(no message)"),
        )
        .child(
          h_flex()
            .gap(5)
            .items_center()
            .overflow_hidden()
            .text_size(11)
            .text_color(t.dim)
            .children(c.refs.slice(0, 2).map((n) => refTag(n)))
            .when(c.refs.length > 2, (el) =>
              el.child(
                div()
                  .flex_none()
                  .child(`+${c.refs.length - 2}`),
              ),
            )
            .child(div().flex_none().font_family(p.mono).child(c.sha.slice(0, 7)))
            .child(div().min_w(0).truncate().child(c.author))
            .child(div().flex_none().child(ago(c.at))),
        ),
    ]).on_mouse_down("right", (/** @type {any} */ e, /** @type {Cx} */ cx) => {
      cx.stop_propagation();
      p.commitMenu(c, `commit-${p.id}-${c.sha}`, e);
    });
  };
  const rows = p.historyList ?? historyRows({ commits: [], unpushed: new Set() });
  return v_flex()
    .size_full()
    .min_h(0)
    .child(
      h_flex()
        .flex_none()
        .p(8)
        .pb(4)
        .gap(6)
        .items_center()
        .child(
          h_flex()
            .h(28)
            .flex_1()
            .min_w(0)
            .px(8)
            .gap(6)
            .items_center()
            .rounded(RADIUS.control)
            .border_1()
            .border_color(t.input)
            .child(icon("search", { size: ICON.sm, color: t.dim }))
            .child(Input.new(p.search).flex_1().min_w(0).text_size(12).text_color(t.foreground))
            .when(Boolean(p.loadedQuery), (el) =>
              el.child(
                iconButton(
                  "gh-clear",
                  "x",
                  "Clear the search",
                  () => {
                    p.search.set_value("");
                    p.searchAt = 1;
                  },
                  { size: "sm" },
                ),
              ),
            ),
        )
        .child(
          button(
            "gh-scope",
            p.all ? "All" : "Branch",
            () =>
              p.menu(
                `scope-${p.id}`,
                /** @type {[string, boolean][]} */ ([
                  ["This branch", false],
                  ["All branches", true],
                ]).map(([label, all]) => ({
                  label,
                  checked: p.all === all,
                  run: (/** @type {Cx} */ cx) => {
                    p.all = all;
                    if (p.view) p.leaveView(cx);
                    else p.loadHistory(cx);
                  },
                })),
              ),
            { kind: "ghost", icon: "chevron-down", popover: `scope-${p.id}` },
          ),
        ),
    )
    .child(
      longList(
        p,
        "gh-list",
        p.historyScroll,
        "history",
        rows.map((r) => ({ ...r, el: () => draw(r) })),
      ),
    )
    .when(p.commits?.length === 0, (el) =>
      el.child(empty({ icon: p.loadedQuery ? "search" : "git-commit-horizontal", title: p.loadedQuery ? "No commit matches" : "No commits yet" })),
    );
}
