import { test, expect } from "vitest";
import { mkdtempSync, writeFileSync as w, readFileSync as rd, existsSync, chmodSync, statSync, symlinkSync, unlinkSync, readlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import * as g from "./src/git.js";
function make(born = true) {
  const root = mkdtempSync(`${tmpdir()}/gp-`);
  const r = { root, on: null };
  r.g = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  r.try = (...a) => {
    try {
      r.g(...a);
      return true;
    } catch {
      return false;
    }
  };
  r.w = (p, t) => w(`${root}/${p}`, t);
  r.r = (p) => rd(`${root}/${p}`, "utf8");
  r.g("init", "-q", "-b", "main");
  r.g("config", "user.email", "t@example.com");
  r.g("config", "user.name", "Тест");
  r.g("config", "rerere.enabled", "false");
  r.g("config", "diff.noprefix", "true");
  r.st = () => r.g("-c", "core.quotePath=false", "status", "--porcelain");
  if (born) {
    r.w("a.txt", Array.from({ length: 40 }, (_, i) => `l${i + 1}`).join("\n") + "\n");
    r.g("add", ".");
    r.g("commit", "-qm", "one");
  }
  return r;
}
const ten = (f) => Array.from({ length: 40 }, (_, i) => f(i + 1)).join("\n") + "\n";
test("stages, unstages and reverts a single hunk", async () => {
  const r = make();
  r.w(
    "a.txt",
    ten((i) => (i === 2 ? "X2" : i === 35 ? "X35" : `l${i}`)),
  );
  let s = await g.loadStatus(r),
    d = await g.wipDiff(r, s.files[0]);
  expect(d.hunks.length).toBe(2);
  await g.stageHunk(r, d.hunks[1]);
  expect(r.g("diff", "--cached")).toMatch(/X35/);
  expect(r.g("diff", "--cached")).not.toMatch(/X2\b/);
  s = await g.loadStatus(r);
  expect(s.files[0].check).toBe(2);
  d = await g.wipDiff(r, s.files[0]);
  expect(d.hunks.map((h) => h.section)).toEqual(["staged", "unstaged"]);
  await g.unstageHunk(r, d.hunks[0]);
  expect(r.g("diff", "--cached")).toBe("");
  d = await g.wipDiff(r, (await g.loadStatus(r)).files[0]);
  await g.revertHunk(r, d.hunks[0]);
  expect(r.r("a.txt")).toMatch(/^l2$/m);
  expect(r.r("a.txt")).toMatch(/^X35$/m);
});
test("hunk at a missing final newline and CRLF", async () => {
  const r = make();
  r.w("n", "a\r\nb\r\nc");
  r.g("add", ".");
  r.g("commit", "-qm", "n");
  r.w("n", "a\r\nb\r\nd");
  const f = (await g.loadStatus(r)).files[0];
  await g.stageHunk(r, (await g.wipDiff(r, f)).hunks[0]);
  expect(r.g("show", ":n")).toBe("a\r\nb\r\nd");
});
test("odd names, new, deleted and binary files", async () => {
  const r = make();
  r.w("папка с пробелом.txt", "x\n");
  r.w("-x [1].txt", "y\n");
  r.w("b.bin", Buffer.from([0, 1, 2]));
  r.w("a.txt", "");
  r.w(" lead\nline", "z");
  let s = await g.loadStatus(r);
  expect(s.files.length).toBe(5);
  for (const f of s.files) await g.wipDiff(r, f);
  expect(
    (
      await g.wipDiff(
        r,
        s.files.find((f) => f.path === "b.bin"),
      )
    ).binary,
  ).toBe(true);
  await g.stage(
    r,
    s.files.map((f) => f.path),
  );
  s = await g.loadStatus(r);
  expect(s.files.every((f) => f.check === 1)).toBeTruthy();
  await g.unstage(
    r,
    s.files.map((f) => f.path),
    true,
  );
  expect((await g.loadStatus(r)).files.every((f) => f.check === 0)).toBeTruthy();
  await g.stage(r, ["-x [1].txt"]);
  s = await g.loadStatus(r);
  await g.revertFiles(r, s.files, s);
  expect(r.st()).toBe("");
});
test("repository without commits", async () => {
  const r = make(false);
  r.w("a", "1\n");
  r.w("b", "2\n");
  let s = await g.loadStatus(r);
  expect(s.oid).toBe(null);
  await g.stage(r, ["a", "b"]);
  await g.unstage(r, ["b"], false);
  s = await g.loadStatus(r);
  expect(s.files.find((f) => f.path === "a").check).toBe(1);
  expect(s.files.find((f) => f.path === "b").untracked).toBe(true);
  expect(await g.loadLog(r)).toEqual([]);
  await g.wipDiff(r, s.files[0]);
  await g.revertFiles(r, s.files, s);
  expect(!existsSync(`${r.root}/a`)).toBeTruthy();
});
test("deleted from the index, still on disk", async () => {
  const r = make();
  r.g("rm", "-q", "--cached", "a.txt");
  const s = await g.loadStatus(r);
  expect(s.files.length).toBe(1);
  await g.wipDiff(r, s.files[0]);
  await g.revertFiles(r, s.files, s);
  expect(r.st()).toBe("");
});
test("log, commit, rename, root", async () => {
  const r = make();
  r.g("mv", "a.txt", "c.txt");
  r.g("commit", "-qm", "move [x] file\n\nbody");
  const l = await g.loadLog(r);
  expect(l.map((c) => c.subject)).toEqual(["move [x] file", "one"]);
  expect(l[0].refs).toEqual(["HEAD -> main"]);
  const c = await g.loadCommit(r, l[0].sha);
  expect(c.message).toBe("move [x] file\n\nbody");
  const f = await g.changedFiles(r, c.from, c.sha);
  expect(f[0].type).toBe("RENAME");
  expect((await g.rangeDiff(r, c.from, c.sha, f[0])).hunks.length).toBe(0);
  const root = await g.loadCommit(r, l[1].sha);
  expect((await g.changedFiles(r, root.from, root.sha))[0].type).toBe("ADD");
  for (const [q, n] of [
    ["[x]", 1],
    ["@тест", 2],
    ["@nobody", 0],
    ["path:c.txt", 1],
    [l[1].sha.slice(0, 8), 1],
    ["deadbeef0", 0],
  ])
    expect((await g.loadLog(r, { query: q })).length, q).toBe(n);
});
test("rebase conflict: sides by branch, resolve keeps mode, refuses a changed file", async () => {
  const r = make();
  r.w("s.sh", "a\nb\nc\n");
  chmodSync(`${r.root}/s.sh`, 0o755);
  r.g("add", ".");
  r.g("commit", "-qm", "s");
  r.g("switch", "-qc", "feature");
  r.w("s.sh", "a\nF\nc\n");
  r.g("commit", "-qam", "feat");
  r.g("switch", "-q", "main");
  r.w("s.sh", "a\nM\nc\n");
  r.g("commit", "-qam", "m");
  r.g("switch", "-q", "feature");
  expect(!r.try("rebase", "main")).toBeTruthy();
  const s = await g.loadStatus(r),
    op = await g.loadOperation(r, s.branch);
  expect(op.title).toBe("Rebase feature onto main");
  expect(op.ours.name).toBe("main");
  expect(op.theirs.name).toBe("feature");
  expect(s.files[0].conflict).toBe("UU");
  const c = await g.readConflict(r, "s.sh"),
    p = g.splitConflicts(c.text).find((x) => x.conflict);
  expect(p.ours).toBe("M\n");
  expect(p.theirs).toBe("F\n");
  expect(g.baseFor(await g.conflictBases(r, "s.sh"), p)).toBe("b\n");
  const done = c.text.slice(0, p.start) + p.theirs + c.text.slice(p.end);
  expect(await g.resolveText(r, "s.sh", done, "0".repeat(40))).toBe(false);
  expect(await g.resolveText(r, "s.sh", done, c.id)).toBeTruthy();
  expect(r.r("s.sh")).toBe("a\nF\nc\n");
  expect(statSync(`${r.root}/s.sh`).mode & 0o100).toBeTruthy();
  expect((await g.loadStatus(r)).files[0].check).toBe(1);
});
test("modify/delete: either side", async () => {
  for (const side of [2, 3]) {
    const r = make();
    r.g("switch", "-qc", "x");
    r.g("rm", "-q", "a.txt");
    r.g("commit", "-qm", "d");
    r.g("switch", "-q", "main");
    r.w("a.txt", "new\n");
    r.g("commit", "-qam", "m");
    expect(!r.try("merge", "x")).toBeTruthy();
    const s = await g.loadStatus(r);
    expect((await g.loadOperation(r, s.branch)).title).toBe("Merge x into main");
    await g.resolveSide(r, s.files[0], side);
    expect(existsSync(`${r.root}/a.txt`)).toBe(side === 2);
    expect(!(await g.loadStatus(r)).files.some((f) => f.conflict)).toBeTruthy();
  }
});
test("branches, unpushed, push arguments", async () => {
  const r = make(),
    up = mkdtempSync(`${tmpdir()}/gp-up-`);
  execFileSync("git", ["init", "-q", "--bare", up]);
  let s = await g.loadStatus(r);
  await expect(g.pushPlan(r, s)).rejects.toThrow();
  r.g("remote", "add", "origin", up);
  expect((await g.unpushed(r)).size).toBe(1);
  r.g(...(await g.pushPlan(r, s)).args(false));
  expect((await g.unpushed(r)).size).toBe(0);
  s = await g.loadStatus(r);
  expect(s.upstream).toBe("origin/main");
  expect((await g.pushPlan(r, s)).args(false)).toEqual(["push", "origin", "refs/heads/main:refs/heads/main"]);
  const wt = `${up}-wt`;
  r.g("worktree", "add", "-q", "-b", "other", wt);
  const b = await g.loadBranches(r);
  expect(b.find((x) => x.name === "other").worktree.endsWith("-wt")).toBeTruthy();
  expect(b.find((x) => x.name === "main").current).toBeTruthy();
  expect(b.some((x) => !x.local && x.name === "origin/main")).toBeTruthy();
  expect(await g.validBranch(r, "a..b")).toBe(false);
  expect(await g.validBranch(r, "ok/1")).toBe(true);
});
test("web addresses", () => {
  for (const [u, e] of [
    ["git@github.com:o/r.git", "https://github.com/o/r/commit/S"],
    ["https://u:p@gitlab.example.com/a/b/r.git", "https://gitlab.example.com/a/b/r/-/commit/S"],
    ["ssh://git@bitbucket.example.com:7999/pr/r.git", "https://bitbucket.example.com/projects/pr/repos/r/commits/S"],
    ["git@bitbucket.org:o/r.git", "https://bitbucket.org/o/r/commits/S"],
    ["/local/path", null],
    ["git@unknown.host:o/r", null],
  ])
    expect(g.webUrl(u, "S")).toBe(e);
});
test("base of a block git cut differently", () => {
  const parts = g.splitConflicts("a\n<<<<<<< 1\nA\n||||||| b\nO\n=======\nB\n>>>>>>> 2\nmid\n<<<<<<< 1\nC\n||||||| b\nP\n=======\nD\n>>>>>>> 2\nz\n");
  expect(g.baseFor(parts, { ours: "A\nmid\nC\n", theirs: "B\nmid\nD\n" })).toBe("O\nmid\nP\n");
  expect(g.baseFor(parts, { ours: "A\n", theirs: "B\n" })).toBe("O\n");
  expect(g.baseFor(parts, { ours: "q\n", theirs: "w\n" })).toBe(null);
});

test("push goes to a branch of its own name", async () => {
  const r = make(),
    up = mkdtempSync(`${tmpdir()}/gp-up-`),
    fork = mkdtempSync(`${tmpdir()}/gp-fork-`);
  for (const d of [up, fork]) execFileSync("git", ["init", "-q", "--bare", d]);
  r.g("remote", "add", "origin", up);
  r.g("push", "-qu", "origin", "main");
  r.g("switch", "-qc", "feat", "--track", "origin/main");
  r.w("z", "1");
  r.g("add", ".");
  r.g("commit", "-qm", "z");
  let s = await g.loadStatus(r);
  expect(s.upstream).toBe("origin/main");
  expect(s.own).toBe(false);
  r.g(...(await g.pushPlan(r, s)).args(false));
  s = await g.loadStatus(r);
  expect(s.upstream).toBe("origin/feat");
  expect(s.own).toBeTruthy();
  expect(r.g("rev-parse", "origin/main")).not.toBe(r.g("rev-parse", "origin/feat"));
  r.g("commit", "-q", "--amend", "-m", "zz");
  let p = await g.pushPlan(r, s);
  expect([p.ahead, p.behind]).toEqual([1, 1]);
  r.g(...p.args(true));
  expect((await g.pushPlan(r, s)).ahead).toBe(0);
  r.g("update-ref", "-d", "refs/remotes/origin/feat");
  s = await g.loadStatus(r);
  expect(s.own).toBe(false);
  r.g("remote", "add", "fork", fork);
  r.g("config", "remote.pushDefault", "fork");
  expect((await g.pushPlan(r, s)).name).toBe("fork/feat");
  r.g("switch", "-q", "--detach");
  await expect(g.pushPlan(r, await g.loadStatus(r))).rejects.toThrow();
});
test("a side of a file resolved meanwhile is refused", async () => {
  const r = make();
  r.g("switch", "-qc", "x");
  r.g("rm", "-q", "a.txt");
  r.g("commit", "-qm", "d");
  r.g("switch", "-q", "main");
  r.w("a.txt", "new\n");
  r.g("commit", "-qam", "m");
  r.try("merge", "x");
  const f = (await g.loadStatus(r)).files[0];
  r.w("a.txt", "merged\n");
  r.g("add", "a.txt");
  await expect(g.resolveSide(r, f, 3)).rejects.toThrow(/already resolved/);
  expect(r.r("a.txt")).toBe("merged\n");
});
test("submodule and link conflicts", async () => {
  const r = make(),
    sub = make();
  const c = () => {
    sub.g("commit", "-q", "--allow-empty", "-m", `s${Math.random()}`);
    return sub.g("rev-parse", "HEAD").trim();
  };
  r.g("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", sub.root, "sub");
  symlinkSync("one", `${r.root}/ln`);
  r.g("add", ".");
  r.g("commit", "-qm", "b");
  const at = (sha, to) => {
    r.g("update-index", "--cacheinfo", `160000,${sha},sub`);
    unlinkSync(`${r.root}/ln`);
    symlinkSync(to, `${r.root}/ln`);
    r.g("add", "ln");
    r.g("commit", "-qm", to);
  };
  sub.g("switch", "-qc", "l");
  const A = c();
  sub.g("switch", "-q", "main");
  const B = c();
  r.g("switch", "-qc", "x");
  at(A, "xx");
  r.g("switch", "-q", "main");
  at(B, "mm");
  expect(!r.try("merge", "x")).toBeTruthy();
  const s = await g.loadStatus(r);
  const f = (p) => s.files.find((y) => y.path === p);
  expect((await g.readConflict(r, "sub")).whole).toBeTruthy();
  expect((await g.readConflict(r, "ln")).whole).toBeTruthy();
  await g.resolveSide(r, f("sub"), 3);
  expect(r.g("ls-files", "-s", "sub")).toMatch(new RegExp(A));
  await g.resolveSide(r, f("ln"), 3);
  expect(readlinkSync(`${r.root}/ln`)).toBe("xx");
});
test("revert: intent-to-add is new, and a moved HEAD stops it", async () => {
  const r = make();
  r.w("n", "1\n");
  r.g("add", "-N", "n");
  let s = await g.loadStatus(r);
  expect(g.isNew(s.files[0])).toBeTruthy();
  expect(s.files[0].type).toBe("ADD");
  r.g("add", "n");
  r.g("commit", "-qm", "n");
  await expect(g.revertFiles(r, s.files, s)).rejects.toThrow(/changed meanwhile/);
  expect(r.r("n")).toBe("1\n");
});
test("unstage an edited file before the first commit", async () => {
  const r = make(false);
  r.w("a", "1\n");
  r.g("add", "a");
  r.w("a", "2\n");
  await g.unstage(r, ["a"], false);
  expect(r.r("a")).toBe("2\n");
  expect((await g.loadStatus(r)).files[0].untracked).toBeTruthy();
});
test("large resolution, odd marker size, names of branches at one commit", async () => {
  const r = make();
  r.w(".gitattributes", "b conflict-marker-size=9\n");
  const big = "строка с текстом 🙂\n".repeat(60000);
  r.w("a.txt", big + "q\n");
  r.w("b", "1\n");
  r.g("add", ".");
  r.g("commit", "-qm", "b");
  r.g("switch", "-qc", "x");
  r.w("a.txt", big + "x\n");
  r.w("b", "x\n");
  r.g("commit", "-qam", "x");
  r.g("switch", "-q", "main");
  r.w("a.txt", big + "m\n");
  r.w("b", "m\n");
  r.g("commit", "-qam", "m");
  r.g("branch", "aaa");
  r.g("switch", "-q", "x");
  expect(!r.try("rebase", "main")).toBeTruthy();
  const op = await g.loadOperation(r, null);
  expect(op.ours.name).toBe("main");
  const b = await g.readConflict(r, "b");
  expect(b.size).toBe(9);
  expect(g.hasMarkers(b.text, 9)).toBeTruthy();
  expect(g.splitConflicts(b.text, 9)[0].theirs).toBe("x\n");
  const c = await g.readConflict(r, "a.txt");
  expect(await g.resolveText(r, "a.txt", big + "both\n", c.id)).toBeTruthy();
  expect(r.r("a.txt") === big + "both\n").toBeTruthy();
});
test("search with a quoted path", () => {
  expect(g.parseSearch('fix path:"a b/c d" @me').paths).toEqual(["a b/c d"]);
});
