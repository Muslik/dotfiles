import { test, expect } from "vitest";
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
  expect(v.recording.ready).toBeTruthy();
  if (typeof e === "string") v.onCommand(`rec-${v.taken.indexOf(e)}`, [], CX);
  else v.onKey(e, [], CX);
  await sleep(20);
};
test("a key after the prefix: set, taken over, removed, back", async () => {
  const v = await open();
  await press(v, { kind: "after", id: "zoom" }, ev("m"));
  expect(v.keys.zoom).toBe("m");
  expect(v.recording).toBe(null);
  expect(!("mod:workbench" in read("keys.json"))).toBeTruthy();
  await press(v, { kind: "after", id: "zoom" }, ev("g"));
  expect(v.conflict.other.id).toBe("git-history");
  v.replace(CX);
  expect(v.keys.zoom).toBe("g");
  expect(v.keys["git-history"]).toBe(null);
  await press(v, { kind: "after", id: "zoom" }, ev("backspace"));
  expect(v.keys.zoom).toBe(null);
  const saved = v.saved([]);
  expect(saved.keys).toEqual({ zoom: null, "git-history": null });
  expect(actions({ ...saved, panels: [] }).find((a) => a.id === "zoom").key).toBe(null);
});
test("escape leaves everything as it was", async () => {
  const v = await open();
  await press(v, { kind: "after", id: "zoom" }, ev("escape"));
  expect(v.keys).toEqual({});
  expect(v.recording).toBe(null);
});
test("a direct key that is bound elsewhere is recorded, not run; only the change is written", async () => {
  const v = await open();
  const row = v.rows([]).find((x) => x.action === "pane.split:right");
  await press(v, { kind: "direct", id: row.id, row }, "cmd-9");
  expect(v.conflict.key).toBe("cmd-9");
  v.replace(CX);
  await sleep(10);
  const now = read("keys.json");
  now.global["cmd-e"] = "added.meanwhile";
  writeFileSync(`${W.home}/keys.json`, JSON.stringify(now));
  await v.write();
  const g = read("keys.json");
  expect(g.global).toEqual({ "cmd-t": "tab.new", "ctrl-a": "prefix-keys.open", "cmd-9": "pane.split:right", "cmd-e": "added.meanwhile" });
  expect(g["mod:other"]).toEqual(file["mod:other"]);
  expect(g.terminal).toEqual(file.terminal);
  expect(read("data/keys-baseline.json").global).toEqual(file.global);
});
test("a panel gets a direct key; a bare letter is refused; what programs need is said", async () => {
  const v = await open();
  const row = v.rows([]).find((x) => x.action === "panels.changes");
  expect(row.key).toBe(null);
  await v.record({ kind: "direct", id: row.id, row }, CX);
  v.onKey(ev("g"), [], CX);
  expect(v.recording).toBeTruthy();
  expect(v.note).toMatch(/types a character/);
  v.onKey(ev("g", { platform: true, shift: true }), [], CX);
  await sleep(10);
  await v.write();
  expect(read("keys.json").global["cmd-shift-g"]).toBe("panels.changes");
  const again = v.rows([]).find((x) => x.action === "panels.changes");
  await press(v, { kind: "direct", id: again.id, row: again }, ev("c", { control: true }));
  expect(v.note).toMatch(/stops programs/);
});
test("another prefix moves both of its bindings", async () => {
  const v = await open();
  await press(v, { kind: "prefix" }, ev("b", { control: true }));
  await v.write();
  const k = read("keys.json");
  expect(k.global["ctrl-b"]).toBe("prefix-keys.open");
  expect(k.global["ctrl-a"]).toBe(undefined);
  expect(k["mod:prefix-keys"]).toEqual({ "ctrl-b": "prefix-keys.literal" });
  expect(v.saved([]).prefix).toBe("ctrl-b");
});
test("the usual direct key comes back", async () => {
  const v = await open();
  let row = v.rows([]).find((x) => x.action === "pane.split:right");
  await press(v, { kind: "direct", id: row.id, row }, ev("y", { platform: true }));
  await v.write();
  const w = await loadKeys({});
  row = w.rows([]).find((x) => x.action === "pane.split:right");
  expect(row.key).toBe("cmd-y");
  w.restore(row, CX);
  await w.write();
  expect(read("keys.json").global["cmd-d"]).toBe("pane.split:right");
  expect(read("keys.json").global["cmd-y"]).toBe(undefined);
});
test("a broken keys.json is left alone", async () => {
  W.home = mkdtempSync(`${tmpdir()}/wk-`);
  writeFileSync(`${W.home}/keys.json`, "{ nope");
  await expect(loadKeys({})).rejects.toThrow(/not valid JSON/);
  expect(readFileSync(`${W.home}/keys.json`, "utf8")).toBe("{ nope");
});
test("own commands and panels", async () => {
  const v = await open({ commands: [{ id: "a", name: "Tests", command: "npm test" }], keys: { "command-a": "m", gone: "x" } });
  v.commands.push(v.command());
  expect(v.saved([]).commands).toEqual([{ id: "a", name: "Tests", command: "npm test" }]);
  expect(v.saved([]).keys).toEqual({ "command-a": "m" });
  const p = new PanelsView({ panels: [{ id: "changes", name: "Гит", hidden: true }] });
  expect(p.rows[0].id).toBe("changes");
  p.move(0, 1);
  expect(p.value().slice(0, 2)).toEqual([{ id: "files" }, { id: "changes", name: "Гит", hidden: true }]);
});
test("chords are compared however they were written", () => {
  expect(norm("shift-cmd-D")).toBe("cmd-shift-d");
  expect(norm("cmd--")).toBe("cmd--");
  expect(pretty("cmd-shift-d")).toBe("⇧⌘D");
  expect(pretty("cmd--")).toBe("⌘-");
  expect(chord(ev("shift", { shift: true }))).toBe(null);
  expect(chord(ev("&", { shift: true }))).toBe("shift-7");
});
test("a removed direct key keeps its row and comes back", async () => {
  const v = await open(),
    find = () => v.rows([]).find((x) => x.action === "pane.split:right");
  await press(v, { kind: "direct", id: find().id, row: find() }, ev("backspace"));
  expect(find().key).toBe(null);
  await v.write();
  expect(find().key).toBe(null);
  const w = await loadKeys({});
  const row = w.rows([]).find((x) => x.action === "pane.split:right");
  expect(row.key).toBe(null);
  w.restore(row, CX);
  expect(w.map.global["cmd-d"]).toBe("pane.split:right");
});
test("back to the usual key never takes it from another action", async () => {
  const v = await open();
  v.rebind("global", "cmd-d", "cmd-y", "pane.split:right");
  v.rebind("global", null, "cmd-d", "space.new");
  v.restore(
    v.rows([]).find((x) => x.action === "pane.split:right"),
    CX,
  );
  expect(v.map.global["cmd-d"]).toBe("space.new");
  expect(v.map.global["cmd-y"]).toBe("pane.split:right");
  expect(v.note).toMatch(/New space/);
  v.keys = { zoom: "g", "git-history": null };
  v.usual(
    actions(v.draft([])).find((a) => a.id === "git-history"),
    [],
    CX,
  );
  expect(v.keys["git-history"]).toBe(null);
});
test("keys that can't follow the prefix are refused, and the prefix can't be taken", async () => {
  const v = await open();
  for (const [e, why] of [
    ["cmd-d", /works at once/],
    ["ctrl-a", /prefix itself/],
    [ev("4"), /digits/],
  ]) {
    await press(v, { kind: "after", id: "zoom" }, e);
    expect(v.note).toMatch(why);
    expect(!("zoom" in v.keys)).toBeTruthy();
    await v.stop(CX);
  }
  const row = v.rows([]).find((x) => x.action === "pane.split:right");
  await press(v, { kind: "direct", id: row.id, row }, "ctrl-a");
  expect(v.note).toMatch(/is the prefix/);
  expect(v.conflict).toBe(null);
  await v.stop(CX);
});
test("cancelled while it starts, the section doesn't stay; a broken file is said", async () => {
  const v = await open();
  const going = v.record({ kind: "after", id: "zoom" }, CX);
  await v.stop(CX);
  await going;
  expect(!("mod:workbench" in read("keys.json"))).toBeTruthy();
  const w = await recordFails();
  expect(w.recording).toBe(null);
  expect(w.note).toMatch(/Can't record/);
});
test("shifted signs are their keys", () => {
  expect(chord(ev("?", { shift: true }))).toBe("shift-/");
  expect(chord(ev("{", { shift: true, platform: true }))).toBe("cmd-shift-[");
});
test("a direct key that an action after the prefix has asks first", async () => {
  const v = await open();
  const row = v.rows([]).find((x) => x.action === "pane.split:right"),
    next = actions({}).find((a) => a.key === "ctrl-n");
  await press(v, { kind: "direct", id: row.id, row }, ev("n", { control: true }));
  expect(v.conflict.other.id).toBe(next.id);
  v.replace(CX);
  expect(v.keys[next.id]).toBe(null);
  expect(v.map.global["ctrl-n"]).toBe("pane.split:right");
});
