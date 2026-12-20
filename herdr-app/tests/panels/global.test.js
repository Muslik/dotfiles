import { beforeEach, describe, expect, test, vi } from "vitest";
import { openReview, reviewLabel, reviewOf, reviewPane, waiting } from "../../mods/panels/panels.js";
import { state } from "./global-herdr.js";

vi.mock("herdr", () => import("./global-herdr.js"));

beforeEach(() => {
  Object.assign(state, {
    tab: "a",
    ran: [],
    panes: [],
    shared: { "panels.room": 1600 },
    layout: {
      id: "sheet",
      children: [
        { id: "main" },
        { id: "panel", hidden: true, children: [{ id: "panel-body", active: "files", children: [{ id: "files" }, { id: "side-git" }] }] },
      ],
    },
  });
});

describe("the Inbox", () => {
  beforeEach(() => {
    state.shared["inbox.items"] = [
      { id: "r", kind: "review", terminal: "t1", tab: "a", tag: "diff" },
      { id: "b", kind: "blocked", terminal: "t2" },
      { id: "d", kind: "done", terminal: "t3" },
    ];
  });

  test("finds a review by its terminal", () => {
    expect(reviewOf({ terminal: "t1" }).id).toBe("r");
  });

  test("finds no review for a terminal that is only blocked", () => {
    expect(reviewOf({ terminal: "t2" })).toBeNull();
  });

  test("finds a review by its tab and labels it by its tag", () => {
    expect(reviewOf({ tab: "a" }).id).toBe("r");
    expect(reviewLabel(reviewOf({ tab: "a" }))).toBe("\u25C6 Diff");
  });

  test("lists what waits: reviews and blocked agents, not done ones", () => {
    expect(waiting().map((item) => item.id)).toEqual(["r", "b"]);
  });
});

describe("openReview", () => {
  const plan = { id: "p", kind: "review", native: true, terminal: "t1", tab: "a" };
  const splits = () => state.ran.filter(([name]) => name === "pane.split");

  beforeEach(() => {
    state.panes = [{ pane: "pa", terminal: "t1", tab: "a" }];
  });

  test("opens as a pane right of its agent's terminal, once", () => {
    openReview(plan);
    openReview(plan);

    expect(splits()).toEqual([["pane.split", { direction: "right", pane: "pa", mod: "agent-history", props: { view: "reader", id: "p" } }]]);
  });

  test("the reader pane claims the review", () => {
    state.panes.push({ pane: "pr", terminal: null, mod: "agent-history", tab: "a" });

    expect(reviewPane("p", "a")).toBe("pr");
  });

  test("opening again shows the pane instead of splitting", () => {
    state.panes.push({ pane: "pr", terminal: null, mod: "agent-history", tab: "a" });

    openReview(plan);

    expect(state.ran.at(-1)).toEqual(["pane.focus", { pane: "pr" }]);
    expect(splits()).toHaveLength(0);
  });

  test("a blocked agent is focused instead", () => {
    openReview({ id: "b", kind: "blocked", terminal: "t2" });

    expect(state.ran.at(-1)).toEqual(["agent.focus", { terminal: "t2" }]);
  });
});
