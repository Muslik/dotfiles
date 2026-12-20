// @ts-check
import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { run, focused, spaces, agents, settings } from "herdr";
import { setShared, shared } from "../config/state.js";
import { openReview, REVIEW_PANES } from "../panels/panels.js";
import { tint } from "../ui/tokens.js";

// What waits for the person's decision, at the top of the sidebar's Agents block: "Needs you N" with Plannotator
// reviews (plans, documents, code; accent) and agents that ask (blocked; yellow). Agents that are done stay in the
// agents list. A row says whose it is (space · agent) and, past two minutes, how long it waits; a click opens it where
// it is answered (openReview: a review as a pane in its agent's tab). At the bottom, "History ›" opens the past sessions. Lives in agent-history,
// copied into my-sheet-side by workbench/sync.py. The list is agent-history's (shared "inbox.items", already steadied).

/** @typedef {Record<string, import("../ui/tokens.js").Color>} Theme */
/** @typedef {import("../config/state.js").InboxItem} InboxItem */

/** @type {Record<string, string>} */
const TAG = { plan: "Plan", diff: "Code", md: "Doc", html: "Page" };
/** @param {InboxItem} i */
const tagOf = (i) => (i.kind === "review" ? (TAG[i.tag] ?? "Review") : "Ask");
/** @param {number | undefined} at */
const age = (at) => {
  const m = at ? Math.floor((Date.now() - at) / 60000) : 0;
  return m < 2 ? "" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};
// Whose it is: its space, and its agent's title (else its tab's name).
/** @param {InboxItem} i */
function sourceOf(i) {
  const space = spaces().find((s) => s.id === i.space),
    tab = space?.tabs.find((x) => x.id === i.tab),
    agent = agents().find((a) => a.address === i.terminal);
  return [space?.name, agent?.title || tab?.name].filter(Boolean).join(" · ");
}

/**
 * The "Needs you" header and its rows: reviews and agents that ask, each opening where it is answered.
 * @param {Theme} t
 * @param {boolean} narrow the sidebar is a rail: nothing
 * @returns {import("gpui-kit").Element[]}
 */
export function needsYou(t, narrow) {
  const items = (shared("inbox.items") ?? []).filter((i) => i.kind === "review" || i.kind === "blocked"),
    open = shared(REVIEW_PANES) ?? {},
    here = focused()?.pane;
  if (narrow || !items.length) return [];
  const header = h_flex()
    .id("needs-you")
    .mt(4)
    .h(26)
    .px(8)
    .gap(7)
    .flex_none()
    .items_center()
    .text_size(11.5)
    .text_color(t.foreground)
    .child(div().font_medium().child("Needs you"))
    .child(div().text_color(t.dim).child(String(items.length)));
  return [
    header,
    ...items.map((i) => {
      const tag = tagOf(i),
        ask = i.kind === "blocked",
        color = ask ? (t.ansi3 ?? t.blocked) : t.accent,
        selected = Boolean(here) && open[i.id] === here,
        from = sourceOf(i),
        waited = age(i.since);
      return h_flex()
        .id(`needs-${i.id}`)
        .h(28)
        .px(8)
        .gap(8)
        .flex_none()
        .items_center()
        .rounded(7)
        .cursor_pointer()
        .when(selected, (el) => el.bg(t.selected))
        .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
        .tooltip(String(i.sub || i.title || from || tag))
        .on_click(() => openReview(i))
        .child(
          div().h(18).px(6).flex().flex_none().items_center().rounded(5).text_size(10.5).font_semibold().bg(tint(color, 0.15)).text_color(color).child(tag),
        )
        .child(
          h_flex()
            .flex_1()
            .min_w(0)
            .gap(6)
            .items_baseline()
            .overflow_hidden()
            .child(
              div()
                .flex_none()
                .max_w(160)
                .truncate()
                .text_size(13)
                .text_color(t.foreground)
                .child(String((ask ? from.split(" · ")[0] || i.title : i.title) || (ask ? "Agent" : "Review"))),
            )
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(12)
                .text_color(t.dim)
                .child(String((ask ? from.split(" · ").slice(1).join(" · ") || i.title : from) ?? "")),
            ),
        )
        .when(Boolean(waited), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(waited)));
    }),
  ];
}

/**
 * The "History ›" row that opens the past sessions.
 * @param {Theme} t
 * @param {boolean} narrow the sidebar is a rail: nothing
 * @returns {import("gpui-kit").Element[]}
 */
export function historyRow(t, narrow) {
  if (narrow) return [];
  return [
    h_flex()
      .id("agents-history")
      .mt(6)
      .mb(4)
      .h(26)
      .px(8)
      .gap(6)
      .flex_none()
      .items_center()
      .rounded(7)
      .cursor_pointer()
      .text_size(11.5)
      .text_color(t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip("Past sessions: resume one")
      // Where the row is, so the popover opens beside it, the same spot every time (inbox.js openHistory).
      .on_mouse_down("left", (e) => {
        if (e.bounds) setShared("agent-history.historyAt", /** @type {{ x: number, y: number, width: number, height: number }} */ (e.bounds));
      })
      .on_click(() => run("agent-history.history"))
      .child(div().font_medium().child("History"))
      .child(svg("assets/icons/chevron-right.svg").size(13).text_color(t.dim)),
  ];
}
