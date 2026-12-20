import { describe, test, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { ACTIONS, actions, hintOf, norm } from "../../lib/actions/registry.js";

const root = new URL("../../", import.meta.url).pathname;

/** tools/sync.py's palette() over the registry source, with `existing` entries already in mod.json. */
function syncPalette(existing = []) {
  const script = [
    "import importlib.util, json, sys",
    "spec = importlib.util.spec_from_file_location('sync', sys.argv[1])",
    "sync = importlib.util.module_from_spec(spec); spec.loader.exec_module(sync)",
    "print(json.dumps(sync.palette(open(sys.argv[2]).read(), json.loads(sys.argv[3]))))",
  ].join("\n");
  const out = execFileSync("python3", ["-I", "-c", script, `${root}tools/sync.py`, `${root}lib/actions/registry.js`, JSON.stringify(existing)], {
    encoding: "utf8",
  });
  return JSON.parse(out);
}

describe("the action registry", () => {
  test("no two actions have one id", () => {
    const ids = actions({ commands: [{ id: "c1", name: "Tests", command: "npm test" }] }).map((a) => a.id);

    expect(ids.length).toBe(new Set(ids).size);
  });

  test("no two actions have one key after the prefix", () => {
    const keys = actions({})
      .filter((a) => a.key)
      .map((a) => norm(a.key));

    expect(keys.length).toBe(new Set(keys).size);
  });

  test("every palette action has a label", () => {
    const unnamed = actions({}).filter((a) => a.palette && !a.label?.trim());

    expect(unnamed).toEqual([]);
  });

  test("an action added with palette: true is in the palette, the prefix popup and Workbench > Keys", () => {
    const float = actions({}).find((a) => a.id === "float");

    expect(float).toMatchObject({ label: "Float pane", group: "Panes", palette: true, key: "shift-f" });
  });
});

describe("hintOf", () => {
  const bound = [
    { section: "global", keys: "cmd-d", action: "pane.split:right" },
    { section: "layout:my-main", keys: "cmd-t", action: "my-sheet-tabs.new" },
    { section: "global", keys: "cmd-t", action: "tab.new" },
    { section: "global", keys: "cmd-k", action: "prefix-keys.stack" },
  ];

  test("shows the direct key when keys.json binds one", () => {
    expect(hintOf("split-right", { bound, config: {} })).toBe("⌘D");
    expect(hintOf("stack", { bound, config: {} })).toBe("⌘K");
  });

  test("else the prefix and the key after it, as the person chose them", () => {
    expect(hintOf("zoom", { bound, config: {} })).toBe("⌃A Z");
    expect(hintOf("zoom", { bound, config: { prefix: "ctrl-b", keys: { zoom: "shift-z" } } })).toBe("⌃B ⇧Z");
  });

  test("nothing without either", () => {
    expect(hintOf("quit", { bound, config: {} })).toBe("");
  });
});

describe("tools/sync.py's palette", () => {
  test("is every palette action of the registry, in its order, then Workbench's panels and commands", () => {
    const own = [
      { title: "Files", command: "prefix-keys.panel-files", group: "Panels" },
      { title: "Old", command: "prefix-keys.zoom", group: "Panes" },
    ];

    const fixed = ACTIONS.filter((a) => a.palette).map((a) => ({
      title: a.label,
      command: `prefix-keys.${a.id}`,
      group: a.group,
      ...(a.words ? { words: a.words } : {}),
    }));
    expect(syncPalette(own)).toEqual([...fixed, own[0]]);
  });
});
