import { test } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { W } from "herdr";
import { loadKeys } from "./src/keys-view.js";
import { actions, norm, pretty, chord } from "./src/keymap.js";
import { PanelsView } from "./src/panels-view.js";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  CX = (globalThis.CX = { notify() {}, sleep, spawn: (f) => Promise.resolve(f(CX)) });
const file = {
  global: {
    "cmd-t": "tab.new",
    "ctrl-a": "prefix-keys.open",
    "cmd-d": "pane.split:right",
    "cmd-9": { command: "layout.resize", args: { id: "sidebar", px: 240 } },
  },
  terminal: { "cmd-c": "terminal.copy" },
  "layout:my-main": { "cmd-t": "my-sheet-tabs.new" },
  "mod:prefix-keys": { "ctrl-a": "prefix-keys.literal" },
  "mod:other": { "ctrl-s": "other.save" },
};
const read = (n) => JSON.parse(readFileSync(`${W.home}/${n}`, "utf8"));
const open = async (bench = {}, f = file) => {
  W.home = mkdtempSync(`${tmpdir()}/wk-`);
  writeFileSync(`${W.home}/keys.json`, JSON.stringify(f));
  return loadKeys(bench);
};
const ev = (key, m = {}) => ({ key, modifiers: { control: false, alt: false, shift: false, platform: false, ...m } });
const recordFails = async () => {
  const v = await open();
  writeFileSync(`${W.home}/keys.json`, "{ nope");
  await v.record({ kind: "after", id: "zoom" }, CX);
  return v;
};
const press = async (v, what, e) => {
  await v.record(what, CX);
  assert.ok(v.recording.ready);
  if (typeof e === "string") v.onCommand(`rec-${v.taken.indexOf(e)}`, [], CX);
  else v.onKey(e, [], CX);
  await sleep(20);
};
test("a key after the prefix: set, taken over, removed, back", async () => {
  const v = await open();
  await press(v, { kind: "after", id: "zoom" }, ev("m"));
  assert.equal(v.keys.zoom, "m");
  assert.equal(v.recording, null);
  assert.ok(!("mod:workbench" in read("keys.json")));
  await press(v, { kind: "after", id: "zoom" }, ev("g"));
  assert.equal(v.conflict.other.id, "git-history");
  v.replace(CX);
  assert.equal(v.keys.zoom, "g");
  assert.equal(v.keys["git-history"], null);
  await press(v, { kind: "after", id: "zoom" }, ev("backspace"));
  assert.equal(v.keys.zoom, null);
  const saved = v.saved([]);
  assert.deepEqual(saved.keys, { zoom: null, "git-history": null });
  assert.equal(actions({ ...saved, panels: [] }).find((a) => a.id === "zoom").key, null);
});
test("escape leaves everything as it was", async () => {
  const v = await open();
  await press(v, { kind: "after", id: "zoom" }, ev("escape"));
  assert.deepEqual(v.keys, {});
  assert.equal(v.recording, null);
});
test("a direct key that is bound elsewhere is recorded, not run; only the change is written", async () => {
  const v = await open();
  const row = v.rows([]).find((x) => x.action === "pane.split:right");
  await press(v, { kind: "direct", id: row.id, row }, "cmd-9");
  assert.equal(v.conflict.key, "cmd-9");
  v.replace(CX);
  await sleep(10);
  const now = read("keys.json");
  now.global["cmd-e"] = "added.meanwhile";
  writeFileSync(`${W.home}/keys.json`, JSON.stringify(now));
  await v.write();
  const g = read("keys.json");
  assert.deepEqual(g.global, { "cmd-t": "tab.new", "ctrl-a": "prefix-keys.open", "cmd-9": "pane.split:right", "cmd-e": "added.meanwhile" });
  assert.deepEqual(g["mod:other"], file["mod:other"]);
  assert.deepEqual(g.terminal, file.terminal);
  assert.deepEqual(read("data/keys-baseline.json").global, file.global);
});
test("a panel gets a direct key; a bare letter is refused; what programs need is said", async () => {
  const v = await open();
  const row = v.rows([]).find((x) => x.action === "panels.changes");
  assert.equal(row.key, null);
  await v.record({ kind: "direct", id: row.id, row }, CX);
  v.onKey(ev("g"), [], CX);
  assert.ok(v.recording);
  assert.match(v.note, /types a character/);
  v.onKey(ev("g", { platform: true, shift: true }), [], CX);
  await sleep(10);
  await v.write();
  assert.equal(read("keys.json").global["cmd-shift-g"], "panels.changes");
  const again = v.rows([]).find((x) => x.action === "panels.changes");
  await press(v, { kind: "direct", id: again.id, row: again }, ev("c", { control: true }));
  assert.match(v.note, /stops programs/);
});
test("another prefix moves both of its bindings", async () => {
  const v = await open();
  await press(v, { kind: "prefix" }, ev("b", { control: true }));
  await v.write();
  const k = read("keys.json");
  assert.equal(k.global["ctrl-b"], "prefix-keys.open");
  assert.equal(k.global["ctrl-a"], undefined);
  assert.deepEqual(k["mod:prefix-keys"], { "ctrl-b": "prefix-keys.literal" });
  assert.equal(v.saved([]).prefix, "ctrl-b");
});
test("the usual direct key comes back", async () => {
  const v = await open();
  let row = v.rows([]).find((x) => x.action === "pane.split:right");
  await press(v, { kind: "direct", id: row.id, row }, ev("y", { platform: true }));
  await v.write();
  const w = await loadKeys({});
  row = w.rows([]).find((x) => x.action === "pane.split:right");
  assert.equal(row.key, "cmd-y");
  w.restore(row, CX);
  await w.write();
  assert.equal(read("keys.json").global["cmd-d"], "pane.split:right");
  assert.equal(read("keys.json").global["cmd-y"], undefined);
});
test("a broken keys.json is left alone", async () => {
  W.home = mkdtempSync(`${tmpdir()}/wk-`);
  writeFileSync(`${W.home}/keys.json`, "{ nope");
  await assert.rejects(loadKeys({}), /not valid JSON/);
  assert.equal(readFileSync(`${W.home}/keys.json`, "utf8"), "{ nope");
});
test("own commands and panels", async () => {
  const v = await open({ commands: [{ id: "a", name: "Tests", command: "npm test" }], keys: { "command-a": "m", gone: "x" } });
  v.commands.push(v.command());
  assert.deepEqual(v.saved([]).commands, [{ id: "a", name: "Tests", command: "npm test" }]);
  assert.deepEqual(v.saved([]).keys, { "command-a": "m" });
  const p = new PanelsView({ panels: [{ id: "changes", name: "Гит", hidden: true }] });
  assert.equal(p.rows[0].id, "changes");
  p.move(0, 1);
  assert.deepEqual(p.value().slice(0, 2), [{ id: "files" }, { id: "changes", name: "Гит", hidden: true }]);
});
test("chords are compared however they were written", () => {
  assert.equal(norm("shift-cmd-D"), "cmd-shift-d");
  assert.equal(norm("cmd--"), "cmd--");
  assert.equal(pretty("cmd-shift-d"), "⇧⌘D");
  assert.equal(pretty("cmd--"), "⌘-");
  assert.equal(chord(ev("shift", { shift: true })), null);
  assert.equal(chord(ev("&", { shift: true })), "shift-7");
});
test("a removed direct key keeps its row and comes back", async () => {
  const v = await open(),
    find = () => v.rows([]).find((x) => x.action === "pane.split:right");
  await press(v, { kind: "direct", id: find().id, row: find() }, ev("backspace"));
  assert.equal(find().key, null);
  await v.write();
  assert.equal(find().key, null);
  const w = await loadKeys({});
  const row = w.rows([]).find((x) => x.action === "pane.split:right");
  assert.equal(row.key, null);
  w.restore(row, CX);
  assert.equal(w.map.global["cmd-d"], "pane.split:right");
});
test("back to the usual key never takes it from another action", async () => {
  const v = await open();
  v.rebind("global", "cmd-d", "cmd-y", "pane.split:right");
  v.rebind("global", null, "cmd-d", "space.new");
  v.restore(
    v.rows([]).find((x) => x.action === "pane.split:right"),
    CX,
  );
  assert.equal(v.map.global["cmd-d"], "space.new");
  assert.equal(v.map.global["cmd-y"], "pane.split:right");
  assert.match(v.note, /New space/);
  v.keys = { zoom: "g", "git-history": null };
  v.usual(
    actions(v.draft([])).find((a) => a.id === "git-history"),
    [],
    CX,
  );
  assert.equal(v.keys["git-history"], null);
});
test("keys that can't follow the prefix are refused, and the prefix can't be taken", async () => {
  const v = await open();
  for (const [e, why] of [
    ["cmd-d", /works at once/],
    ["ctrl-a", /prefix itself/],
    [ev("4"), /digits/],
  ]) {
    await press(v, { kind: "after", id: "zoom" }, e);
    assert.match(v.note, why);
    assert.ok(!("zoom" in v.keys));
    await v.stop(CX);
  }
  const row = v.rows([]).find((x) => x.action === "pane.split:right");
  await press(v, { kind: "direct", id: row.id, row }, "ctrl-a");
  assert.match(v.note, /is the prefix/);
  assert.equal(v.conflict, null);
  await v.stop(CX);
});
test("cancelled while it starts, the section doesn't stay; a broken file is said", async () => {
  const v = await open();
  const going = v.record({ kind: "after", id: "zoom" }, CX);
  await v.stop(CX);
  await going;
  assert.ok(!("mod:workbench" in read("keys.json")));
  const w = await recordFails();
  assert.equal(w.recording, null);
  assert.match(w.note, /Can't record/);
});
test("shifted signs are their keys", () => {
  assert.equal(chord(ev("?", { shift: true })), "shift-/");
  assert.equal(chord(ev("{", { shift: true, platform: true })), "cmd-shift-[");
});
test("a direct key that an action after the prefix has asks first", async () => {
  const v = await open();
  const row = v.rows([]).find((x) => x.action === "pane.split:right"),
    next = actions({}).find((a) => a.key === "ctrl-n");
  await press(v, { kind: "direct", id: row.id, row }, ev("n", { control: true }));
  assert.equal(v.conflict.other.id, next.id);
  v.replace(CX);
  assert.equal(v.keys[next.id], null);
  assert.equal(v.map.global["ctrl-n"], "pane.split:right");
});
