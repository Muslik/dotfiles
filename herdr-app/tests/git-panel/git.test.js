import { test } from "vitest";
import assert from "node:assert/strict";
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
  assert.equal(d.hunks.length, 2);
  await g.stageHunk(r, d.hunks[1]);
  assert.match(r.g("diff", "--cached"), /X35/);
  assert.doesNotMatch(r.g("diff", "--cached"), /X2\b/);
  s = await g.loadStatus(r);
  assert.equal(s.files[0].check, 2);
  d = await g.wipDiff(r, s.files[0]);
  assert.deepEqual(
    d.hunks.map((h) => h.section),
    ["staged", "unstaged"],
  );
  await g.unstageHunk(r, d.hunks[0]);
  assert.equal(r.g("diff", "--cached"), "");
  d = await g.wipDiff(r, (await g.loadStatus(r)).files[0]);
  await g.revertHunk(r, d.hunks[0]);
  assert.match(r.r("a.txt"), /^l2$/m);
  assert.match(r.r("a.txt"), /^X35$/m);
});
test("hunk at a missing final newline and CRLF", async () => {
  const r = make();
  r.w("n", "a\r\nb\r\nc");
  r.g("add", ".");
  r.g("commit", "-qm", "n");
  r.w("n", "a\r\nb\r\nd");
  const f = (await g.loadStatus(r)).files[0];
  await g.stageHunk(r, (await g.wipDiff(r, f)).hunks[0]);
  assert.equal(r.g("show", ":n"), "a\r\nb\r\nd");
});
test("odd names, new, deleted and binary files", async () => {
  const r = make();
  r.w("папка с пробелом.txt", "x\n");
  r.w("-x [1].txt", "y\n");
  r.w("b.bin", Buffer.from([0, 1, 2]));
  r.w("a.txt", "");
  r.w(" lead\nline", "z");
  let s = await g.loadStatus(r);
  assert.equal(s.files.length, 5);
  for (const f of s.files) await g.wipDiff(r, f);
  assert.equal(
    (
      await g.wipDiff(
        r,
        s.files.find((f) => f.path === "b.bin"),
      )
    ).binary,
    true,
  );
  await g.stage(
    r,
    s.files.map((f) => f.path),
  );
  s = await g.loadStatus(r);
  assert.ok(s.files.every((f) => f.check === 1));
  await g.unstage(
    r,
    s.files.map((f) => f.path),
    true,
  );
  assert.ok((await g.loadStatus(r)).files.every((f) => f.check === 0));
  await g.stage(r, ["-x [1].txt"]);
  s = await g.loadStatus(r);
  await g.revertFiles(r, s.files, s);
  assert.equal(r.st(), "");
});
test("repository without commits", async () => {
  const r = make(false);
  r.w("a", "1\n");
  r.w("b", "2\n");
  let s = await g.loadStatus(r);
  assert.equal(s.oid, null);
  await g.stage(r, ["a", "b"]);
  await g.unstage(r, ["b"], false);
  s = await g.loadStatus(r);
  assert.equal(s.files.find((f) => f.path === "a").check, 1);
  assert.equal(s.files.find((f) => f.path === "b").untracked, true);
  assert.deepEqual(await g.loadLog(r), []);
  await g.wipDiff(r, s.files[0]);
  await g.revertFiles(r, s.files, s);
  assert.ok(!existsSync(`${r.root}/a`));
});
test("deleted from the index, still on disk", async () => {
  const r = make();
  r.g("rm", "-q", "--cached", "a.txt");
  const s = await g.loadStatus(r);
  assert.equal(s.files.length, 1);
  await g.wipDiff(r, s.files[0]);
  await g.revertFiles(r, s.files, s);
  assert.equal(r.st(), "");
});
test("log, commit, rename, root", async () => {
  const r = make();
  r.g("mv", "a.txt", "c.txt");
  r.g("commit", "-qm", "move [x] file\n\nbody");
  const l = await g.loadLog(r);
  assert.deepEqual(
    l.map((c) => c.subject),
    ["move [x] file", "one"],
  );
  assert.deepEqual(l[0].refs, ["HEAD -> main"]);
  const c = await g.loadCommit(r, l[0].sha);
  assert.equal(c.message, "move [x] file\n\nbody");
  const f = await g.changedFiles(r, c.from, c.sha);
  assert.equal(f[0].type, "RENAME");
  assert.equal((await g.rangeDiff(r, c.from, c.sha, f[0])).hunks.length, 0);
  const root = await g.loadCommit(r, l[1].sha);
  assert.equal((await g.changedFiles(r, root.from, root.sha))[0].type, "ADD");
  for (const [q, n] of [
    ["[x]", 1],
    ["@тест", 2],
    ["@nobody", 0],
    ["path:c.txt", 1],
    [l[1].sha.slice(0, 8), 1],
    ["deadbeef0", 0],
  ])
    assert.equal((await g.loadLog(r, { query: q })).length, n, q);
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
  assert.ok(!r.try("rebase", "main"));
  const s = await g.loadStatus(r),
    op = await g.loadOperation(r, s.branch);
  assert.equal(op.title, "Rebase feature onto main");
  assert.equal(op.ours.name, "main");
  assert.equal(op.theirs.name, "feature");
  assert.equal(s.files[0].conflict, "UU");
  const c = await g.readConflict(r, "s.sh"),
    p = g.splitConflicts(c.text).find((x) => x.conflict);
  assert.equal(p.ours, "M\n");
  assert.equal(p.theirs, "F\n");
  assert.equal(g.baseFor(await g.conflictBases(r, "s.sh"), p), "b\n");
  const done = c.text.slice(0, p.start) + p.theirs + c.text.slice(p.end);
  assert.equal(await g.resolveText(r, "s.sh", done, "0".repeat(40)), false);
  assert.ok(await g.resolveText(r, "s.sh", done, c.id));
  assert.equal(r.r("s.sh"), "a\nF\nc\n");
  assert.ok(statSync(`${r.root}/s.sh`).mode & 0o100);
  assert.equal((await g.loadStatus(r)).files[0].check, 1);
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
    assert.ok(!r.try("merge", "x"));
    const s = await g.loadStatus(r);
    assert.equal((await g.loadOperation(r, s.branch)).title, "Merge x into main");
    await g.resolveSide(r, s.files[0], side);
    assert.equal(existsSync(`${r.root}/a.txt`), side === 2);
    assert.ok(!(await g.loadStatus(r)).files.some((f) => f.conflict));
  }
});
test("branches, unpushed, push arguments", async () => {
  const r = make(),
    up = mkdtempSync(`${tmpdir()}/gp-up-`);
  execFileSync("git", ["init", "-q", "--bare", up]);
  let s = await g.loadStatus(r);
  await assert.rejects(g.pushPlan(r, s));
  r.g("remote", "add", "origin", up);
  assert.equal((await g.unpushed(r)).size, 1);
  r.g(...(await g.pushPlan(r, s)).args(false));
  assert.equal((await g.unpushed(r)).size, 0);
  s = await g.loadStatus(r);
  assert.equal(s.upstream, "origin/main");
  assert.deepEqual((await g.pushPlan(r, s)).args(false), ["push", "origin", "refs/heads/main:refs/heads/main"]);
  const wt = `${up}-wt`;
  r.g("worktree", "add", "-q", "-b", "other", wt);
  const b = await g.loadBranches(r);
  assert.ok(b.find((x) => x.name === "other").worktree.endsWith("-wt"));
  assert.ok(b.find((x) => x.name === "main").current);
  assert.ok(b.some((x) => !x.local && x.name === "origin/main"));
  assert.equal(await g.validBranch(r, "a..b"), false);
  assert.equal(await g.validBranch(r, "ok/1"), true);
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
    assert.equal(g.webUrl(u, "S"), e);
});
test("base of a block git cut differently", () => {
  const parts = g.splitConflicts("a\n<<<<<<< 1\nA\n||||||| b\nO\n=======\nB\n>>>>>>> 2\nmid\n<<<<<<< 1\nC\n||||||| b\nP\n=======\nD\n>>>>>>> 2\nz\n");
  assert.equal(g.baseFor(parts, { ours: "A\nmid\nC\n", theirs: "B\nmid\nD\n" }), "O\nmid\nP\n");
  assert.equal(g.baseFor(parts, { ours: "A\n", theirs: "B\n" }), "O\n");
  assert.equal(g.baseFor(parts, { ours: "q\n", theirs: "w\n" }), null);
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
  assert.equal(s.upstream, "origin/main");
  assert.equal(s.own, false);
  r.g(...(await g.pushPlan(r, s)).args(false));
  s = await g.loadStatus(r);
  assert.equal(s.upstream, "origin/feat");
  assert.ok(s.own);
  assert.notEqual(r.g("rev-parse", "origin/main"), r.g("rev-parse", "origin/feat"));
  r.g("commit", "-q", "--amend", "-m", "zz");
  let p = await g.pushPlan(r, s);
  assert.deepEqual([p.ahead, p.behind], [1, 1]);
  r.g(...p.args(true));
  assert.equal((await g.pushPlan(r, s)).ahead, 0);
  r.g("update-ref", "-d", "refs/remotes/origin/feat");
  s = await g.loadStatus(r);
  assert.equal(s.own, false);
  r.g("remote", "add", "fork", fork);
  r.g("config", "remote.pushDefault", "fork");
  assert.equal((await g.pushPlan(r, s)).name, "fork/feat");
  r.g("switch", "-q", "--detach");
  await assert.rejects(g.pushPlan(r, await g.loadStatus(r)));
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
  await assert.rejects(g.resolveSide(r, f, 3), /already resolved/);
  assert.equal(r.r("a.txt"), "merged\n");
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
  assert.ok(!r.try("merge", "x"));
  const s = await g.loadStatus(r);
  const f = (p) => s.files.find((y) => y.path === p);
  assert.ok((await g.readConflict(r, "sub")).whole);
  assert.ok((await g.readConflict(r, "ln")).whole);
  await g.resolveSide(r, f("sub"), 3);
  assert.match(r.g("ls-files", "-s", "sub"), new RegExp(A));
  await g.resolveSide(r, f("ln"), 3);
  assert.equal(readlinkSync(`${r.root}/ln`), "xx");
});
test("revert: intent-to-add is new, and a moved HEAD stops it", async () => {
  const r = make();
  r.w("n", "1\n");
  r.g("add", "-N", "n");
  let s = await g.loadStatus(r);
  assert.ok(g.isNew(s.files[0]));
  assert.equal(s.files[0].type, "ADD");
  r.g("add", "n");
  r.g("commit", "-qm", "n");
  await assert.rejects(g.revertFiles(r, s.files, s), /changed meanwhile/);
  assert.equal(r.r("n"), "1\n");
});
test("unstage an edited file before the first commit", async () => {
  const r = make(false);
  r.w("a", "1\n");
  r.g("add", "a");
  r.w("a", "2\n");
  await g.unstage(r, ["a"], false);
  assert.equal(r.r("a"), "2\n");
  assert.ok((await g.loadStatus(r)).files[0].untracked);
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
  assert.ok(!r.try("rebase", "main"));
  const op = await g.loadOperation(r, null);
  assert.equal(op.ours.name, "main");
  const b = await g.readConflict(r, "b");
  assert.equal(b.size, 9);
  assert.ok(g.hasMarkers(b.text, 9));
  assert.equal(g.splitConflicts(b.text, 9)[0].theirs, "x\n");
  const c = await g.readConflict(r, "a.txt");
  assert.ok(await g.resolveText(r, "a.txt", big + "both\n", c.id));
  assert.ok(r.r("a.txt") === big + "both\n");
});
test("search with a quoted path", () => {
  assert.deepEqual(g.parseSearch('fix path:"a b/c d" @me').paths, ["a b/c d"]);
});
