import { describe, test, expect } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { world } from "herdr";
import { loadKeys } from "../../mods/workbench/keys-view.js";
import { actions, norm, pretty, chord } from "../../mods/workbench/keymap.js";
import { PanelsView } from "../../mods/workbench/panels-view.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const CX = (globalThis.CX = { notify() {}, sleep, spawn: (task) => Promise.resolve(task(CX)) });

const KEYS_JSON = {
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

const readHomeJson = (name) => JSON.parse(readFileSync(`${world.home}/${name}`, "utf8"));
const writeKeysJson = (text) => writeFileSync(`${world.home}/keys.json`, text);

/** A Keys view over a fresh app home holding `keysJson`. */
async function openKeys(workbench = {}, keysJson = KEYS_JSON) {
  world.home = mkdtempSync(`${tmpdir()}/wk-`);
  writeKeysJson(JSON.stringify(keysJson));
  return loadKeys(workbench);
}

const keyEvent = (key, modifiers = {}) => ({ key, modifiers: { control: false, alt: false, shift: false, platform: false, ...modifiers } });

/** Starts recording `what`, then presses `key`: a key event, or a chord bound elsewhere (it arrives as the view's own command). */
async function recordKey(view, what, key) {
  await view.record(what, CX);
  expect(view.recording.ready).toBeTruthy();
  if (typeof key === "string") view.onCommand(`rec-${view.taken.indexOf(key)}`, [], CX);
  else view.onKey(key, [], CX);
  await sleep(20);
}

const AFTER_PREFIX_ZOOM = { kind: "after", id: "zoom" };
const rowOf = (view, action) => view.rows([]).find((row) => row.action === action);
const direct = (row) => ({ kind: "direct", id: row.id, row });

describe("a key after the prefix", () => {
  test("is set, taken over from another action, removed and saved", async () => {
    const view = await openKeys();

    await recordKey(view, AFTER_PREFIX_ZOOM, keyEvent("m"));
    expect(view.keys.zoom).toBe("m");
    expect(view.recording).toBeNull();
    expect(readHomeJson("keys.json")).not.toHaveProperty("mod:workbench");

    await recordKey(view, AFTER_PREFIX_ZOOM, keyEvent("g"));
    expect(view.conflict.other.id).toBe("git-history");
    view.replace(CX);
    expect(view.keys.zoom).toBe("g");
    expect(view.keys["git-history"]).toBeNull();

    await recordKey(view, AFTER_PREFIX_ZOOM, keyEvent("backspace"));
    expect(view.keys.zoom).toBeNull();

    const saved = view.saved([]);
    expect(saved.keys).toEqual({ zoom: null, "git-history": null });
    expect(actions({ ...saved, panels: [] }).find((a) => a.id === "zoom").key).toBeNull();
  });

  test("escape leaves everything as it was", async () => {
    const view = await openKeys();

    await recordKey(view, AFTER_PREFIX_ZOOM, keyEvent("escape"));

    expect(view.keys).toEqual({});
    expect(view.recording).toBeNull();
  });

  test.each([
    ["a direct chord", "cmd-d", /works at once/],
    ["the prefix itself", "ctrl-a", /prefix itself/],
    ["a digit", keyEvent("4"), /digits/],
  ])("%s is refused", async (_name, key, why) => {
    const view = await openKeys();

    await recordKey(view, AFTER_PREFIX_ZOOM, key);

    expect(view.note).toMatch(why);
    expect(view.keys).not.toHaveProperty("zoom");
    await view.stop(CX);
  });

  test("cancelled while recording starts, the recording section doesn't stay in keys.json", async () => {
    const view = await openKeys();

    const starting = view.record(AFTER_PREFIX_ZOOM, CX);
    await view.stop(CX);
    await starting;

    expect(readHomeJson("keys.json")).not.toHaveProperty("mod:workbench");
  });

  test("a keys.json broken meanwhile stops the recording and says so", async () => {
    const view = await openKeys();
    writeKeysJson("{ nope");

    await view.record(AFTER_PREFIX_ZOOM, CX);

    expect(view.recording).toBeNull();
    expect(view.note).toMatch(/Can't record/);
  });

  test("going back to the usual key never takes it from another action", async () => {
    const view = await openKeys();
    view.keys = { zoom: "g", "git-history": null };

    view.usual(
      actions(view.draft([])).find((a) => a.id === "git-history"),
      [],
      CX,
    );

    expect(view.keys["git-history"]).toBeNull();
  });
});

describe("a direct key", () => {
  test("bound elsewhere is recorded, not run, and only the change is written", async () => {
    const view = await openKeys();

    await recordKey(view, direct(rowOf(view, "pane.split:right")), "cmd-9");
    expect(view.conflict.key).toBe("cmd-9");
    view.replace(CX);
    await sleep(10);

    const meanwhile = readHomeJson("keys.json");
    meanwhile.global["cmd-e"] = "added.meanwhile";
    writeKeysJson(JSON.stringify(meanwhile));
    await view.write();

    const written = readHomeJson("keys.json");
    expect(written.global).toEqual({ "cmd-t": "tab.new", "ctrl-a": "prefix-keys.open", "cmd-9": "pane.split:right", "cmd-e": "added.meanwhile" });
    expect(written["mod:other"]).toEqual(KEYS_JSON["mod:other"]);
    expect(written.terminal).toEqual(KEYS_JSON.terminal);
    expect(readHomeJson("data/keys-baseline.json").global).toEqual(KEYS_JSON.global);
  });

  test("for a panel: a bare letter is refused, a chord is written", async () => {
    const view = await openKeys();
    const row = rowOf(view, "panels.changes");
    expect(row.key).toBeNull();

    await view.record(direct(row), CX);
    view.onKey(keyEvent("g"), [], CX);
    expect(view.recording).toBeTruthy();
    expect(view.note).toMatch(/types a character/);

    view.onKey(keyEvent("g", { platform: true, shift: true }), [], CX);
    await sleep(10);
    await view.write();
    expect(readHomeJson("keys.json").global["cmd-shift-g"]).toBe("panels.changes");
  });

  test("a chord programs rely on is taken with a warning", async () => {
    const view = await openKeys();

    await recordKey(view, direct(rowOf(view, "panels.changes")), keyEvent("c", { control: true }));

    expect(view.note).toMatch(/stops programs/);
  });

  test("the prefix can't be taken", async () => {
    const view = await openKeys();

    await recordKey(view, direct(rowOf(view, "pane.split:right")), "ctrl-a");

    expect(view.note).toMatch(/is the prefix/);
    expect(view.conflict).toBeNull();
    await view.stop(CX);
  });

  test("one that an action after the prefix has asks first, then moves", async () => {
    const view = await openKeys();
    const nextSpace = actions({}).find((a) => a.key === "ctrl-n");

    await recordKey(view, direct(rowOf(view, "pane.split:right")), keyEvent("n", { control: true }));
    expect(view.conflict.other.id).toBe(nextSpace.id);
    view.replace(CX);

    expect(view.keys[nextSpace.id]).toBeNull();
    expect(view.map.global["ctrl-n"]).toBe("pane.split:right");
  });

  test("the usual key comes back after a change", async () => {
    const view = await openKeys();
    await recordKey(view, direct(rowOf(view, "pane.split:right")), keyEvent("y", { platform: true }));
    await view.write();

    const reopened = await loadKeys({});
    const row = rowOf(reopened, "pane.split:right");
    expect(row.key).toBe("cmd-y");
    reopened.restore(row, CX);
    await reopened.write();

    expect(readHomeJson("keys.json").global["cmd-d"]).toBe("pane.split:right");
    expect(readHomeJson("keys.json").global).not.toHaveProperty("cmd-y");
  });

  test("a removed key keeps its row and can come back", async () => {
    const view = await openKeys();
    const split = () => rowOf(view, "pane.split:right");

    await recordKey(view, direct(split()), keyEvent("backspace"));
    expect(split().key).toBeNull();
    await view.write();
    expect(split().key).toBeNull();

    const reopened = await loadKeys({});
    const row = rowOf(reopened, "pane.split:right");
    expect(row.key).toBeNull();
    reopened.restore(row, CX);
    expect(reopened.map.global["cmd-d"]).toBe("pane.split:right");
  });

  test("going back to the usual key never takes it from another action", async () => {
    const view = await openKeys();
    view.rebind("global", "cmd-d", "cmd-y", "pane.split:right");
    view.rebind("global", null, "cmd-d", "space.new");

    view.restore(rowOf(view, "pane.split:right"), CX);

    expect(view.map.global["cmd-d"]).toBe("space.new");
    expect(view.map.global["cmd-y"]).toBe("pane.split:right");
    expect(view.note).toMatch(/New space/);
  });
});

describe("the prefix", () => {
  test("another prefix moves both of its bindings", async () => {
    const view = await openKeys();

    await recordKey(view, { kind: "prefix" }, keyEvent("b", { control: true }));
    await view.write();

    const written = readHomeJson("keys.json");
    expect(written.global["ctrl-b"]).toBe("prefix-keys.open");
    expect(written.global).not.toHaveProperty("ctrl-a");
    expect(written["mod:prefix-keys"]).toEqual({ "ctrl-b": "prefix-keys.literal" });
    expect(view.saved([]).prefix).toBe("ctrl-b");
  });
});

describe("keys.json", () => {
  test("a broken file is left alone", async () => {
    world.home = mkdtempSync(`${tmpdir()}/wk-`);
    writeKeysJson("{ nope");

    await expect(loadKeys({})).rejects.toThrow(/not valid JSON/);
    expect(readFileSync(`${world.home}/keys.json`, "utf8")).toBe("{ nope");
  });
});

describe("own commands", () => {
  test("a new empty command isn't saved, nor keys of commands that are gone", async () => {
    const view = await openKeys({ commands: [{ id: "a", name: "Tests", command: "npm test" }], keys: { "command-a": "m", gone: "x" } });

    view.commands.push(view.command());

    expect(view.saved([]).commands).toEqual([{ id: "a", name: "Tests", command: "npm test" }]);
    expect(view.saved([]).keys).toEqual({ "command-a": "m" });
  });
});

describe("panels", () => {
  test("keep the saved order and names; a move reorders them", () => {
    const panels = new PanelsView({ panels: [{ id: "changes", name: "Гит", hidden: true }] });
    expect(panels.rows[0].id).toBe("changes");

    panels.move(0, 1);

    expect(panels.value().slice(0, 2)).toEqual([{ id: "files" }, { id: "changes", name: "Гит", hidden: true }]);
  });
});

describe("chords", () => {
  test("are compared however they were written", () => {
    expect(norm("shift-cmd-D")).toBe("cmd-shift-d");
    expect(norm("cmd--")).toBe("cmd--");
  });

  test("are shown with key signs", () => {
    expect(pretty("cmd-shift-d")).toBe("⇧⌘D");
    expect(pretty("cmd--")).toBe("⌘-");
  });

  test("a bare modifier is no chord; shifted signs are their keys", () => {
    expect(chord(keyEvent("shift", { shift: true }))).toBeNull();
    expect(chord(keyEvent("&", { shift: true }))).toBe("shift-7");
    expect(chord(keyEvent("?", { shift: true }))).toBe("shift-/");
    expect(chord(keyEvent("{", { shift: true, platform: true }))).toBe("cmd-shift-[");
  });
});
