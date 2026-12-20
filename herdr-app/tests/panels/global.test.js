import { test, vi, expect } from "vitest";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
// panels.js with a herdr whose layout follows the commands at once: the sidebar stack; and the Inbox opening reviews.
vi.mock("herdr", () => import("./global-herdr.js"));
const H = (globalThis.H = {});
const P = await import("../../mods/panels/panels.js");
const fresh = (room = 1600) =>
  Object.assign(H, {
    tab: "a",
    ran: [],
    panes: [],
    shared: { "panels.room": room },
    layout: {
      id: "sheet",
      children: [
        { id: "main" },
        { id: "panel", hidden: true, children: [{ id: "panel-body", active: "files", children: [{ id: "files" }, { id: "side-git" }] }] },
      ],
    },
  });

test("the Inbox: reviews by terminal or tab, what waits", () => {
  fresh();
  H.shared["inbox.items"] = [
    { id: "r", kind: "review", terminal: "t1", tab: "a", tag: "diff" },
    { id: "b", kind: "blocked", terminal: "t2" },
    { id: "d", kind: "done", terminal: "t3" },
  ];
  expect(P.reviewOf({ terminal: "t1" }).id).toBe("r");
  expect(P.reviewOf({ terminal: "t2" })).toBe(null);
  expect(P.reviewOf({ tab: "a" }).id).toBe("r");
  expect(P.reviewLabel(P.reviewOf({ tab: "a" }))).toBe("\u25C6 Diff");
  expect(P.waiting().map((i) => i.id)).toEqual(["r", "b"]);
});
test("a review opens as a pane right of its agent's terminal, once; the reader claims it; again shows it", () => {
  fresh();
  const plan = { id: "p", kind: "review", native: true, terminal: "t1", tab: "a" };
  H.panes = [{ pane: "pa", terminal: "t1", tab: "a" }];
  P.openReview(plan);
  P.openReview(plan);
  expect(H.ran.filter(([n]) => n === "pane.split")).toEqual([
    ["pane.split", { direction: "right", pane: "pa", mod: "agent-history", props: { view: "reader", id: "p" } }],
  ]);
  H.panes.push({ pane: "pr", terminal: null, mod: "agent-history", tab: "a" });
  expect(P.reviewPane("p", "a")).toBe("pr");
  H.ran = [];
  P.openReview(plan);
  expect(H.ran.at(-1)).toEqual(["pane.focus", { pane: "pr" }]);
  expect(!H.ran.some(([n]) => n === "pane.split")).toBeTruthy();
  P.openReview({ id: "b", kind: "blocked", terminal: "t2" });
  expect(H.ran.at(-1)).toEqual(["agent.focus", { terminal: "t2" }]);
});
