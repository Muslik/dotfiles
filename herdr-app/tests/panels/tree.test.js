import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// treeRows and fileTree taken out of review-core.js: the module itself needs Herdr.
const src = readFileSync(new URL("../../mods/bitbucket-pr/review-core.js", import.meta.url), "utf8");
const cut = (from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
const fileTree = new Function(`${cut("export function fileTree", "\nexport const plain").replace("export ", "")}; return fileTree;`)();
const treeRows = new Function(`return { ${cut("  treeRows(visible)", "\n  // A folder row")} }.treeRows;`)();
test("a filter that matches nothing doesn't empty the list of all files", () => {
  const files = ["src/a.js", "b.md"].map((path) => ({ path })),
    all = new Set(files.map((f) => f.path));
  const p = { files, collapsed: new Set(), tree: fileTree(files), treeRows };
  assert.equal(p.treeRows(new Set()).length, 0);
  assert.equal(p.treeRows(all).filter((r) => r.kind === "file").length, 2);
  assert.equal(p.treeRows(new Set(["b.md"])).length, 1);
});
