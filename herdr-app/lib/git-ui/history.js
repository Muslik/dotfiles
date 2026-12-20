import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input } from "gpui-base";
import { ago, glyph, longList, plural, section } from "./widgets.js";
import { anchor } from "../ui/popover.js";
import { graphCell } from "./graph.js";

const ROW = 42;

// The history as rows, laid out when it loads: pushed and unpushed apart, unless it is searched or drawn as a graph.
export function historyRows(p) {
  const rows = [], grouped = !p.loadedAll && !p.loadedQuery && p.unpushed.size > 0;
  let group = null;
  p.commits.forEach((c, i) => {
    const mine = p.unpushed.has(c.sha), name = mine ? "NOT PUSHED" : "PUSHED";
    if (grouped && name !== group) { rows.push({ key: `g:${rows.length}`, h: 26, label: name }); group = name; }
    rows.push({ key: `commit ${c.sha}`, h: ROW, commit: c, mine, lane: p.lanes?.[i] ?? null, sel: { kind: "commit", sha: c.sha } });
  });
  return p.view ? rows : [{ key: "wip", h: ROW + 2, sel: { kind: "wip" } }, ...rows];
}

function refTag(t, name) {
  const head = name.startsWith("HEAD -> "), tag = name.startsWith("tag: ");
  return div().h(16).px(4).flex().items_center().flex_none().max_w(150).overflow_hidden().rounded(4).border_1().border_color(head ? t.accent : t.input).text_size(10)
    .text_color(head ? t.accent : tag ? t.ansi3 : t.muted).child(div().min_w(0).truncate().child(name.replace(/^HEAD -> |^tag: /, "")));
}

export function historyView(p, t) {
  const chosen = p.selKey(), files = p.status?.files ?? [];
  const row = (r, inner) => h_flex().id(`h-${r.key}`).h(r.h).px(8).gap(8).items_center().rounded(7).cursor_pointer()
    .when(r.key === chosen, (el) => el.bg(t.selected)).when(r.key !== chosen, (el) => el.hover((s) => s.bg(t.hover)))
    .on_click((_e, cx) => { p.area = "history"; p.handle.focus(); p.select(r.sel, cx); }).children(inner);
  const draw = (r) => {
    if (r.label) return section(t, r.label, r.label === "NOT PUSHED" ? div().child(String(p.unpushed.size)) : null);
    if (r.key === "wip") {
      const add = files.reduce((n, f) => n + (f.added ?? 0), 0), del = files.reduce((n, f) => n + (f.removed ?? 0), 0), staged = p.staged();
      return row(r, [div().size(8).flex_none().rounded(4).bg(files.length ? t.ansi3 : t.dim),
        v_flex().flex_1().min_w(0).gap(1).child(div().truncate().child("Uncommitted changes"))
          .child(h_flex().gap(6).text_size(11).text_color(t.dim).child(files.length ? plural(files.length, "file") : "nothing changed")
            .when(add > 0, (el) => el.child(div().text_color(t.ansi2).child(`+${add}`))).when(del > 0, (el) => el.child(div().text_color(t.ansi1).child(`−${del}`)))
            .when(staged > 0, (el) => el.child(`${staged} staged`)))]);
    }
    const c = r.commit;
    return row(r, [r.lane ? graphCell(t, r.lane, ROW) : div().size(8).flex_none().rounded(4).bg(r.mine ? t.accent : t.dim),
      v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().child(c.subject || "(no message)"))
        .child(h_flex().gap(5).items_center().overflow_hidden().text_size(11).text_color(t.dim)
          .children(c.refs.slice(0, 2).map((n) => refTag(t, n))).when(c.refs.length > 2, (el) => el.child(div().flex_none().child(`+${c.refs.length - 2}`)))
          .child(div().flex_none().font_family(p.mono).child(c.sha.slice(0, 7)))
          .child(div().min_w(0).truncate().child(c.author)).child(div().flex_none().child(ago(c.at))))])
      .on_mouse_down("right", (e, cx) => { cx.stop_propagation(); p.commitMenu(c, `commit-${p.id}-${c.sha}`, e); });
  };
  const rows = p.historyList ?? historyRows({ commits: [], unpushed: new Set() });
  return v_flex().size_full().min_h(0)
    .child(h_flex().flex_none().p(8).pb(4).gap(6).items_center()
      .child(h_flex().h(28).flex_1().min_w(0).px(8).gap(6).items_center().rounded(7).border_1().border_color(t.input)
        .child(svg(glyph("search")).size(12).flex_none().text_color(t.dim)).child(Input.new(p.search).flex_1().min_w(0).text_size(12).text_color(t.foreground))
        .when(Boolean(p.loadedQuery), (el) => el.child(div().id("gh-clear").size(16).flex_none().flex().items_center().justify_center().cursor_pointer().tooltip("Clear the search")
          .on_click(() => { p.search.set_value(""); p.searchAt = 1; }).child(svg(glyph("x")).size(11).text_color(t.muted)))))
      .child(anchor(h_flex().id("gh-scope").h(28).px(7).gap(4).flex_none().items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover))
        .on_click(() => p.menu(`scope-${p.id}`, [["This branch", false], ["All branches", true]].map(([label, all]) => ({ label, checked: p.all === all, run: (cx) => { p.all = all; if (p.view) p.leaveView(cx); else p.loadHistory(cx); } }))))
        .child(p.all ? "All" : "Branch").child(svg(glyph("chevron-down")).size(11)), `scope-${p.id}`)))
    .child(longList(p, "gh-list", p.historyScroll, "history", rows.map((r) => ({ ...r, el: () => draw(r) }))))
    .when(p.commits?.length === 0, (el) => el.child(div().p(12).text_color(t.dim).child(p.loadedQuery ? "No commit matches" : "No commits yet")));
}
