import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, run, focused } from "herdr";
import { openReview, REVIEW_PANES } from "./panels.js";

// What waits for the person, at the top of the sidebar's Agents block: "Needs you N" with Plannotator reviews (plans,
// documents, code), agents that ask and agents done for review; a row opens it where it is answered (openReview: a
// review as a pane in its agent's tab). At the bottom, "History ›" opens the past sessions. Lives in agent-history,
// copied into my-sheet-side by workbench/sync.py. The list is agent-history's (shared "inbox.items", already steadied).

const TAG = { plan: "Plan", diff: "Code", md: "Doc", html: "Page" };
const tagOf = (i) => i.kind === "review" ? TAG[i.tag] ?? "Review" : i.kind === "blocked" ? "Ask" : "Done";
const age = (at) => {
  if (!at) return "";
  const m = Math.floor((Date.now() - at) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};

export function needsYou(t, narrow) {
  const items = shared("inbox.items") ?? [], open = shared(REVIEW_PANES) ?? {}, here = focused()?.pane;
  if (narrow || !items.length) return [];
  const header = h_flex().id("needs-you").mt(4).h(26).px(8).gap(7).flex_none().items_center().text_size(11.5).text_color(t.blocked)
    .child(div().font_medium().child("Needs you")).child(div().text_color(t.dim).child(String(items.length)));
  return [header, ...items.map((i) => {
    const tag = tagOf(i), done = i.kind === "done", selected = Boolean(here) && open[i.id] === here;
    return h_flex().id(`needs-${i.id}`).h(28).px(8).gap(8).flex_none().items_center().rounded(7).cursor_pointer()
      .when(selected, (el) => el.bg(t.selected)).when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .tooltip(i.sub || i.title).on_click(() => openReview(i))
      .child(div().h(18).px(6).flex().flex_none().items_center().rounded(5).text_size(10.5).font_semibold()
        .bg(done ? `${t.done}26` : `${t.blocked}26`).text_color(done ? t.done : t.blocked).child(tag))
      .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(i.title || "Review"))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(age(i.since)));
  })];
}

export function historyRow(t, narrow) {
  if (narrow) return [];
  return [h_flex().id("agents-history").mt(6).mb(4).h(26).px(8).gap(6).flex_none().items_center().rounded(7).cursor_pointer()
    .text_size(11.5).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip("Past sessions: resume one").on_click(() => run("agent-history.history"))
    .child(div().font_medium().child("History"))
    .child(svg("mods/workspace-chrome/chevron-right.svg").size(13).text_color(t.dim))];
}
