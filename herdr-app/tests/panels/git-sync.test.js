import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
// git-panel/git.js with a herdr that runs nothing: what the Changes pane's GIT block counts.
const dir = mkdtempSync(`${tmpdir()}/gs-`);
mkdirSync(`${dir}/node_modules/herdr`, { recursive: true });
writeFileSync(`${dir}/node_modules/herdr/package.json`, JSON.stringify({ name: "herdr", type: "module", main: "i.js" }));
writeFileSync(`${dir}/node_modules/herdr/i.js`, "export const exec = async () => ({ code: 1, stdout: '', stderr: '' });");
writeFileSync(`${dir}/package.json`, JSON.stringify({ type: "module" }));
writeFileSync(`${dir}/git.js`, readFileSync(new URL("../../mods/git-panel/git.js", import.meta.url)));
const G = await import(`${dir}/git.js`);
const status = (...lines) => G.parseStatus(lines.join("\0"));

test("its own remote branch: ↑ and ↓ are git's counts", () => {
  const s = status("# branch.oid abc", "# branch.head fix", "# branch.upstream origin/fix", "# branch.ab +36 -2");
  assert.equal(s.own, true);
  assert.deepEqual(G.syncCounts(s, 5), { ahead: 36, behind: 2 });
});
test("made from origin/main: ↑ is its commits on no remote, ↓ what main got", () => {
  const s = status("# branch.oid abc", "# branch.head fix", "# branch.upstream origin/main", "# branch.ab +4 -7");
  assert.equal(s.own, false);
  assert.deepEqual(G.syncCounts(s, 4), { ahead: 4, behind: 7 });
});
test("no upstream: nothing to pull, unpushed commits to push; before the first look nothing", () => {
  assert.deepEqual(G.syncCounts(status("# branch.oid abc", "# branch.head new"), 3), { ahead: 3, behind: 0 });
  assert.deepEqual(G.syncCounts(null, 3), { ahead: 0, behind: 0 });
});
test("staged: fully or partly staged files count, untracked and unstaged don't, a conflict doesn't", () => {
  const s = status(
    "1 M. N... 100644 100644 100644 a b staged.js",
    "1 MM N... 100644 100644 100644 a b part.js",
    "1 .M N... 100644 100644 100644 a b loose.js",
    "? new.txt",
    "u UU N... 100644 100644 100644 100644 a b c both.js",
  );
  assert.deepEqual(
    s.files.map((f) => [f.path, f.check]),
    [
      ["staged.js", 1],
      ["part.js", 2],
      ["loose.js", 0],
      ["new.txt", 0],
      ["both.js", 0],
    ],
  );
  assert.equal(G.stagedCount(s.files), 2);
});
test("the git bar's one action: commit what is staged (push quiet beside it), else pull before pushing, else push, else none", () => {
  assert.deepEqual(G.barAction({ staged: 4, ahead: 2, behind: 1 }), { main: "commit", quiet: "push" });
  assert.deepEqual(G.barAction({ staged: 4 }), { main: "commit", quiet: null });
  assert.deepEqual(G.barAction({ ahead: 3, behind: 2 }), { main: "pull", quiet: null });
  assert.deepEqual(G.barAction({ ahead: 3 }), { main: "push", quiet: null });
  assert.deepEqual(G.barAction({}), { main: null, quiet: null });
});
