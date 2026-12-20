import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const dir = mkdtempSync(`${tmpdir()}/sk-`);
writeFileSync(`${dir}/k.mjs`, readFileSync(new URL("../../mods/panels/side-keeper.js", import.meta.url)));
const { SideKeeper } = await import(`${dir}/k.mjs`);
const ALL = ["files", "agents", "git", "changes", "tasks", "pr"],
  BARE = ["files", "agents"];
// The layout, the tab in view and a clock, as the tab row has them.
function world(sides) {
  const w = { k: new SideKeeper(sides), tab: "a", now: null, px: 460, enabled: ALL, asked: null, time: 0, known: new Set(["a", "b", "c"]) };
  w.step = () => {
    const r = w.k.step(w);
    if (r?.hide) w.now = null;
    if (r?.show) {
      w.now = r.show;
      w.px = r.px;
    }
    w.time += 50;
    return r;
  };
  w.run = () => {
    for (let i = 0; i < 4; i++) w.step();
  };
  w.open = (id) => {
    w.now = id;
    w.asked = { id, tab: w.tab, at: ++w.time };
    w.run();
  };
  w.go = (tab, enabled = ALL) => {
    w.tab = tab;
    w.enabled = enabled;
    w.run();
  };
  w.run();
  return w;
}
test("open in one tab, closed in the others, back with its width", () => {
  const w = world();
  w.open("git");
  w.px = 900;
  w.run();
  w.go("b");
  assert.equal(w.now, null);
  w.go("a");
  assert.equal(w.now, "git");
  assert.equal(w.px, 900);
});
test("closed by the person stays closed", () => {
  const w = world();
  w.open("git");
  w.go("b");
  w.go("a");
  w.now = null;
  w.run();
  w.go("b");
  w.go("a");
  assert.equal(w.now, null);
});
test("each tab its own panel", () => {
  const w = world();
  w.open("git");
  w.go("b");
  w.open("changes");
  w.px = 700;
  w.run();
  w.go("a");
  assert.deepEqual([w.now, w.px], ["git", 460]);
  w.go("b");
  assert.deepEqual([w.now, w.px], ["changes", 700]);
});
test("switched and opened at once (a worktree's Git button): the opening wins, the tab left keeps its own", () => {
  const w = world();
  w.open("files");
  w.asked = { id: "git", tab: "b", at: 999 };
  w.step();
  w.tab = "b";
  w.step();
  w.now = "git";
  w.run();
  assert.equal(w.now, "git");
  w.go("a");
  assert.equal(w.now, "files");
  w.go("b");
  assert.equal(w.now, "git");
});
test("a folder without a repository: Git steps aside, and comes back with it", () => {
  const w = world();
  w.open("git");
  w.enabled = BARE;
  w.run();
  assert.equal(w.now, null);
  w.enabled = ALL;
  w.run();
  assert.equal(w.now, "git");
  w.enabled = BARE;
  w.run();
  w.open("files");
  w.enabled = ALL;
  w.run();
  assert.equal(w.now, "files");
});
test("what is known of the folder comes late: the tab's panel still comes back", () => {
  const w = world();
  w.open("git");
  w.go("b", BARE);
  w.go("a", BARE);
  assert.equal(w.now, null);
  w.enabled = ALL;
  w.run();
  assert.equal(w.now, "git");
});
test("opened where it has no use yet (a repository just made): stays", () => {
  const w = world();
  w.go("b", BARE);
  w.open("git");
  w.run();
  assert.equal(w.now, "git");
  w.enabled = ALL;
  w.run();
  assert.equal(w.now, "git");
});
test("a slow layout isn't taken for the person's choice", () => {
  const w = world();
  w.open("git");
  w.tab = "b";
  assert.deepEqual(w.k.step(w), { hide: true });
  w.time += 50;
  assert.equal(w.k.step(w), null);
  w.now = null;
  w.time += 50;
  w.run();
  w.tab = "a";
  w.run();
  w.go("b");
  assert.equal(w.now, null);
});
test("after a restart the tab in view keeps what the layout shows; closed tabs are forgotten", () => {
  const w = world({ b: { id: "pr", px: 500 }, gone: { id: "git", px: 1 } });
  w.open("git");
  w.go("b");
  assert.equal(w.now, "pr");
  assert.deepEqual(Object.keys(w.k.sides).sort(), ["a", "b"]);
});
test("global panels (Agents) are neither remembered nor opened per tab", () => {
  const w = world({ b: { id: "agents", px: 340 } });
  w.k = new SideKeeper({ b: { id: "agents", px: 340 } }, ["agents"]);
  w.run();
  w.open("git");
  w.asked = { id: "agents", tab: "a", at: ++w.time };
  w.run();
  w.go("b");
  assert.equal(w.now, null);
  w.go("a");
  assert.equal(w.now, "git");
  assert.ok(Object.values(w.k.sides).every((s) => s.id !== "agents"));
});
