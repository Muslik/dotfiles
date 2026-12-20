import { test, expect } from "vitest";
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
  expect(s.own).toBe(true);
  expect(G.syncCounts(s, 5)).toEqual({ ahead: 36, behind: 2 });
});
test("made from origin/main: ↑ is its commits on no remote, ↓ what main got", () => {
  const s = status("# branch.oid abc", "# branch.head fix", "# branch.upstream origin/main", "# branch.ab +4 -7");
  expect(s.own).toBe(false);
  expect(G.syncCounts(s, 4)).toEqual({ ahead: 4, behind: 7 });
});
test("no upstream: nothing to pull, unpushed commits to push; before the first look nothing", () => {
  expect(G.syncCounts(status("# branch.oid abc", "# branch.head new"), 3)).toEqual({ ahead: 3, behind: 0 });
  expect(G.syncCounts(null, 3)).toEqual({ ahead: 0, behind: 0 });
});
test("staged: fully or partly staged files count, untracked and unstaged don't, a conflict doesn't", () => {
  const s = status(
    "1 M. N... 100644 100644 100644 a b staged.js",
    "1 MM N... 100644 100644 100644 a b part.js",
    "1 .M N... 100644 100644 100644 a b loose.js",
    "? new.txt",
    "u UU N... 100644 100644 100644 100644 a b c both.js",
  );
  expect(s.files.map((f) => [f.path, f.check])).toEqual([
    ["staged.js", 1],
    ["part.js", 2],
    ["loose.js", 0],
    ["new.txt", 0],
    ["both.js", 0],
  ]);
  expect(G.stagedCount(s.files)).toBe(2);
});
test("the git bar's one action: commit what is staged (push quiet beside it), else pull before pushing, else push, else none", () => {
  expect(G.barAction({ staged: 4, ahead: 2, behind: 1 })).toEqual({ main: "commit", quiet: "push" });
  expect(G.barAction({ staged: 4 })).toEqual({ main: "commit", quiet: null });
  expect(G.barAction({ ahead: 3, behind: 2 })).toEqual({ main: "pull", quiet: null });
  expect(G.barAction({ ahead: 3 })).toEqual({ main: "push", quiet: null });
  expect(G.barAction({})).toEqual({ main: null, quiet: null });
});
