import { test } from "node:test"; import assert from "node:assert/strict"; import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os";
// panels.js with a herdr whose layout follows the commands at once: the sidebar stack; and the Inbox opening reviews.
const dir = mkdtempSync(`${tmpdir()}/pg-`); mkdirSync(`${dir}/node_modules/herdr`, { recursive: true });
writeFileSync(`${dir}/node_modules/herdr/package.json`, JSON.stringify({ name: "herdr", type: "module", main: "i.js" }));
writeFileSync(`${dir}/node_modules/herdr/i.js`, `const H = globalThis.H; const find = (n, id) => !n ? null : n.id === id ? n : (n.children ?? []).reduce((f, c) => f ?? find(c, id), null);
export const layout = () => H.layout, shared = (k) => H.shared[k], setShared = (k, v) => { H.shared[k] = v; }, panes = () => H.panes ?? [], agents = () => [], notify = () => {}, openOverlay = () => {}, exec = async () => ({ code: 0 });
export const spaces = () => [{ id: "s", active: true, machine: null, tabs: [{ id: H.tab, active: true }] }];
export const run = (name, a) => { H.ran.push([name, a]); if (name === "layout.show" || name === "layout.hide") find(H.layout, a.id).hidden = name === "layout.hide"; if (name === "layout.select") find(H.layout, a.stack).active = a.child; };`);
writeFileSync(`${dir}/package.json`, JSON.stringify({ type: "module" }));
writeFileSync(`${dir}/panels.js`, readFileSync(new URL("../../mods/panels/panels.js", import.meta.url)));
const H = globalThis.H = {};
const P = await import(`${dir}/panels.js`);
const fresh = (room = 1600) => Object.assign(H, { tab: "a", ran: [], panes: [], shared: { "panels.room": room }, layout: { id: "sheet", children: [{ id: "main" },
  { id: "panel", hidden: true, children: [{ id: "panel-body", active: "files", children: [{ id: "files" }, { id: "side-git" }] }] }] } });

test("the Inbox: reviews by terminal or tab, what waits", () => { fresh(); H.shared["inbox.items"] = [{ id: "r", kind: "review", terminal: "t1", tab: "a", tag: "diff" }, { id: "b", kind: "blocked", terminal: "t2" }, { id: "d", kind: "done", terminal: "t3" }];
  assert.equal(P.reviewOf({ terminal: "t1" }).id, "r"); assert.equal(P.reviewOf({ terminal: "t2" }), null); assert.equal(P.reviewOf({ tab: "a" }).id, "r"); assert.equal(P.reviewLabel(P.reviewOf({ tab: "a" })), "\u25C6 Diff");
  assert.deepEqual(P.waiting().map((i) => i.id), ["r", "b"]); });
test("a review opens as a pane right of its agent's terminal, once; the reader claims it; again shows it", () => { fresh();
  const plan = { id: "p", kind: "review", native: true, terminal: "t1", tab: "a" };
  H.panes = [{ pane: "pa", terminal: "t1", tab: "a" }];
  P.openReview(plan); P.openReview(plan);
  assert.deepEqual(H.ran.filter(([n]) => n === "pane.split"), [["pane.split", { direction: "right", pane: "pa", mod: "agent-history", props: { view: "reader", id: "p" } }]]);
  H.panes.push({ pane: "pr", terminal: null, mod: "agent-history", tab: "a" });
  assert.equal(P.reviewPane("p", "a"), "pr"); H.ran = [];
  P.openReview(plan); assert.deepEqual(H.ran.at(-1), ["pane.focus", { pane: "pr" }]); assert.ok(!H.ran.some(([n]) => n === "pane.split"));
  P.openReview({ id: "b", kind: "blocked", terminal: "t2" }); assert.deepEqual(H.ran.at(-1), ["agent.focus", { terminal: "t2" }]); });
