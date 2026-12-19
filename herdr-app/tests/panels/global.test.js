import { test } from "node:test"; import assert from "node:assert/strict"; import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os";
// panels.js with a herdr whose layout follows the commands at once: the sidebar stack and the Agents column.
const dir = mkdtempSync(`${tmpdir()}/pg-`); mkdirSync(`${dir}/node_modules/herdr`, { recursive: true });
writeFileSync(`${dir}/node_modules/herdr/package.json`, JSON.stringify({ name: "herdr", type: "module", main: "i.js" }));
writeFileSync(`${dir}/node_modules/herdr/i.js`, `const H = globalThis.H; const find = (n, id) => !n ? null : n.id === id ? n : (n.children ?? []).reduce((f, c) => f ?? find(c, id), null);
export const layout = () => H.layout, shared = (k) => H.shared[k], setShared = (k, v) => { H.shared[k] = v; }, panes = () => [], agents = () => [], notify = () => {}, openOverlay = () => {}, exec = async () => ({ code: 0 });
export const spaces = () => [{ id: "s", active: true, machine: null, tabs: [{ id: H.tab, active: true }] }];
export const run = (name, a) => { H.ran.push([name, a]); if (name === "layout.show" || name === "layout.hide") find(H.layout, a.id).hidden = name === "layout.hide"; if (name === "layout.select") find(H.layout, a.stack).active = a.child; };`);
writeFileSync(`${dir}/package.json`, JSON.stringify({ type: "module" }));
writeFileSync(`${dir}/panels.js`, readFileSync(new URL("../../mods/panels/panels.js", import.meta.url)));
const H = globalThis.H = {};
const P = await import(`${dir}/panels.js`);
const fresh = (room = 1600) => Object.assign(H, { tab: "a", ran: [], shared: { "panels.room": room }, layout: { id: "sheet", children: [{ id: "main" },
  { id: "panel", hidden: true, children: [{ id: "panel-body", active: "files", children: [{ id: "files" }, { id: "side-git" }] }] },
  { id: "agents-dock", hidden: true, children: [{ id: "side-agents" }] }] } });
const settle = () => { if (H.shared["panels.aside"]) H.shared["panels.aside"].at -= 10000; };

test("Agents is a column of its own: toggled, never the sidebar's tab", async () => { fresh(); await P.openById("agents"); assert.equal(P.panelShown("agents"), true); assert.equal(P.sideShown(), null); assert.ok(!H.ran.some(([n]) => n === "layout.select"));
  await P.openById("files"); assert.deepEqual([P.sideShown(), P.panelShown("agents")], ["files", true]); await P.openById("agents"); assert.deepEqual([P.sideShown(), P.panelShown("agents")], ["files", false]); });
test("a narrow sheet: a tab's panel puts Agents aside, closing it brings Agents back", async () => { fresh(900); await P.openById("agents"); await P.openById("files"); assert.deepEqual([P.sideShown(), P.panelShown("agents")], ["files", false]); P.closeSide(); assert.deepEqual([P.sideShown(), P.panelShown("agents")], [null, true]); });
test("a narrow sheet: Agents opened over a tab's panel closes the panel; closed by hand it stays closed", async () => { fresh(900); await P.openById("files"); await P.openById("agents"); assert.deepEqual([P.sideShown(), P.panelShown("agents")], [null, true]); await P.openById("agents"); await P.openById("git"); P.closeSide(); assert.equal(P.panelShown("agents"), false); });
test("a tab's panel that came by itself (a switch of tabs) is fitted after the layout settles", async () => { fresh(900); await P.openById("agents"); settle(); H.layout.children[1].hidden = false;
  assert.ok(P.fitGlobal(Date.now() - 10000 + 1) !== null); let fit = P.fitGlobal(); assert.ok(fit.run); fit.run(); assert.equal(P.panelShown("agents"), false);
  H.layout.children[1].hidden = true; assert.ok(P.fitGlobal().later > 0); settle(); fit = P.fitGlobal(); fit.run(); assert.equal(P.panelShown("agents"), true); assert.equal(P.fitGlobal(), null); });
test("a wide sheet has room for both", async () => { fresh(1600); await P.openById("agents"); await P.openById("git"); settle(); assert.deepEqual([P.sideShown(), P.panelShown("agents"), P.fitGlobal()], ["git", true, null]); });
test("the Inbox: reviews by terminal or tab, what waits, and opening Agents on it", () => { fresh(); H.shared["inbox.items"] = [{ id: "r", kind: "review", terminal: "t1", tab: "a", tag: "diff" }, { id: "b", kind: "blocked", terminal: "t2" }, { id: "d", kind: "done", terminal: "t3" }];
  assert.equal(P.reviewOf({ terminal: "t1" }).id, "r"); assert.equal(P.reviewOf({ terminal: "t2" }), null); assert.equal(P.reviewOf({ tab: "a" }).id, "r"); assert.equal(P.reviewLabel(P.reviewOf({ tab: "a" })), "\u25C6 Diff");
  assert.deepEqual(P.waiting().map((i) => i.id), ["r", "b"]); P.openInbox(); assert.equal(H.shared["agents.segment"], "inbox"); assert.equal(P.panelShown("agents"), true); P.openInbox(); assert.equal(P.panelShown("agents"), true); });
