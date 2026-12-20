import { test, vi } from "vitest";
import assert from "node:assert/strict";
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
  assert.equal(P.reviewOf({ terminal: "t1" }).id, "r");
  assert.equal(P.reviewOf({ terminal: "t2" }), null);
  assert.equal(P.reviewOf({ tab: "a" }).id, "r");
  assert.equal(P.reviewLabel(P.reviewOf({ tab: "a" })), "\u25C6 Diff");
  assert.deepEqual(
    P.waiting().map((i) => i.id),
    ["r", "b"],
  );
});
test("a review opens as a pane right of its agent's terminal, once; the reader claims it; again shows it", () => {
  fresh();
  const plan = { id: "p", kind: "review", native: true, terminal: "t1", tab: "a" };
  H.panes = [{ pane: "pa", terminal: "t1", tab: "a" }];
  P.openReview(plan);
  P.openReview(plan);
  assert.deepEqual(
    H.ran.filter(([n]) => n === "pane.split"),
    [["pane.split", { direction: "right", pane: "pa", mod: "agent-history", props: { view: "reader", id: "p" } }]],
  );
  H.panes.push({ pane: "pr", terminal: null, mod: "agent-history", tab: "a" });
  assert.equal(P.reviewPane("p", "a"), "pr");
  H.ran = [];
  P.openReview(plan);
  assert.deepEqual(H.ran.at(-1), ["pane.focus", { pane: "pr" }]);
  assert.ok(!H.ran.some(([n]) => n === "pane.split"));
  P.openReview({ id: "b", kind: "blocked", terminal: "t2" });
  assert.deepEqual(H.ran.at(-1), ["agent.focus", { terminal: "t2" }]);
});
