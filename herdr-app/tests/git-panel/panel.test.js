import { afterAll, test } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync as wr, readFileSync as rd, realpathSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { W } from "herdr";
import { GitPanel } from "./src/panel.js";
import { openMenu } from "./src/widgets.js";
import { BranchPopup } from "./src/branches.js";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  timers = [];
const CX = (globalThis.CX = {
  notify() {},
  sleep,
  spawn: (f) => Promise.resolve().then(() => f(CX)),
  timer: { every: (ms, f) => timers.push(setInterval(() => f(CX), ms)) },
  focus_handle: () => ({ focus() {} }),
  new: () => ({}),
});
const until = async (f, what, ms = 8000) => {
  const end = Date.now() + ms;
  while (!f()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(20);
  }
};
function repo(name) {
  const root = realpathSync(mkdtempSync(`${tmpdir()}/gh-${name}-`));
  const g = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  g("init", "-qb", "main");
  g("config", "user.email", "t@example.com");
  g("config", "user.name", "t");
  g("config", "rerere.enabled", "false");
  for (const n of [1, 2]) {
    wr(`${root}/a.txt`, `${name}${n}\n`);
    g("add", ".");
    g("commit", "-qm", `${name}${n}`);
  }
  wr(`${root}/a.txt`, `${name} work\n`);
  return { root, g, w: (p, t) => wr(`${root}/${p}`, t), r: (p) => rd(`${root}/${p}`, "utf8"), head: () => g("rev-parse", "HEAD").trim() };
}
let n = 0;
async function open(r, opts = {}) {
  const pane = `p${++n}`;
  W.panes = [{ pane, terminal: pane, cwd: r.root, tab: "tab" }];
  const p = new GitPanel(CX, { cwd: r.root, on: null, shown: () => true, ...opts });
  p.mount(CX);
  await until(() => p.status && p.commits && !p.loading, "open");
  p.cd = (to) => {
    W.panes.find((x) => x.pane === pane).cwd = to.root ?? to;
  };
  return p;
}
const shows = (p, r) => until(() => p.repo?.root === r.root && p.status && !p.loading, "switch");
test("follows its terminal, and a menu opened before does nothing there", async () => {
  const a = repo("a"),
    b = repo("b"),
    p = await open(a);
  let did = 0;
  openMenu(p, [{ label: "x", run: () => did++ }]);
  const old = p.menu[0];
  const pop = new BranchPopup(CX, p);
  await sleep(200);
  p.cd(b);
  await shows(p, b);
  p.act(old.run);
  pop.pick(() => did++);
  await sleep(300);
  assert.equal(did, 0);
  openMenu(p, [{ label: "x", run: () => did++ }]);
  p.act(p.menu[0].run);
  await sleep(200);
  assert.equal(did, 1);
  p.close();
});
test("a dialog opened while the switch is prepared keeps the panel there", async () => {
  const a = repo("a"),
    b = repo("b"),
    p = await open(a),
    bh = b.head();
  let go;
  const gate = new Promise((r) => (go = r));
  W.execDelay = () => gate;
  p.cd(b);
  await sleep(700);
  p.askReset(p.commits[1], CX);
  go();
  W.execDelay = null;
  await sleep(700);
  assert.equal(p.repo.root, a.root);
  p.answer(p.dialog.buttons[0], CX);
  await until(() => a.head() !== bh && a.g("log", "--oneline").trim().split("\n").length === 1, "reset a");
  assert.equal(b.head(), bh);
  assert.equal(b.r("a.txt"), "b work\n");
  await shows(p, b);
  p.close();
});
test("stays while a message is being typed, then keeps it for that folder", async () => {
  const a = repo("a"),
    b = repo("b"),
    p = await open(a);
  p.message.focus();
  p.message.set_value("text a");
  p.cd(b);
  await sleep(1000);
  assert.equal(p.repo.root, a.root);
  p.message.blur();
  await shows(p, b);
  assert.equal(p.message.value(), "");
  p.cd(a);
  await shows(p, a);
  assert.equal(p.message.value(), "text a");
  p.close();
});
test("commit & push stays with its repository though the terminal left", async () => {
  const a = repo("a"),
    b = repo("b"),
    up = mkdtempSync(`${tmpdir()}/gh-up-`);
  execFileSync("git", ["init", "-q", "--bare", up]);
  for (const r of [a, b]) r.g("remote", "add", "origin", up);
  wr(`${a.root}/.git/hooks/pre-commit`, "#!/bin/sh\nsleep 1\n");
  chmodSync(`${a.root}/.git/hooks/pre-commit`, 0o755);
  const p = await open(a);
  p.toggleStage(p.files, CX);
  await until(() => !p.busy && p.staged(), "staged");
  p.message.set_value("both");
  W.ran.length = 0;
  p.commitStaged(CX, true);
  await sleep(300);
  p.cd(b);
  await shows(p, b);
  assert.deepEqual(
    W.ran.map(([c, x]) => [c, x[0]]),
    [
      [a.root, "commit"],
      [a.root, "push"],
    ],
  );
  assert.equal(execFileSync("git", ["-C", up, "log", "-1", "--format=%s", "main"], { encoding: "utf8" }).trim(), "both");
  p.close();
});
test("two panels and a closed one share a running commit: one push, message cleared", async () => {
  const a = repo("a"),
    up = mkdtempSync(`${tmpdir()}/gh-up-`);
  execFileSync("git", ["init", "-q", "--bare", up]);
  a.g("remote", "add", "origin", up);
  wr(`${a.root}/.git/hooks/pre-commit`, "#!/bin/sh\nsleep 2\n");
  chmodSync(`${a.root}/.git/hooks/pre-commit`, 0o755);
  const p = await open(a);
  p.toggleStage(p.files, CX);
  await until(() => !p.busy && p.staged(), "staged");
  p.message.set_value("shared");
  W.ran.length = 0;
  p.commitStaged(CX, true);
  await until(() => p.job?.address, "started");
  await sleep(100);
  const q = await open(a);
  assert.equal(q.job, p.job);
  p.close();
  await until(() => W.ran.length === 2 && q.job === null && !q.holding, "pushed");
  await sleep(500);
  assert.deepEqual(
    W.ran.map(([, x]) => x[0]),
    ["commit", "push"],
  );
  assert.equal(q.message.value(), "");
  assert.equal(W.shared[q.stateKey()] ?? null, null);
  q.close();
});
test("a submodule's chosen side lets the merge continue", async () => {
  const r = repo("m"),
    s = repo("s");
  r.g("checkout", "-q", ".");
  r.g("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", s.root, "sub");
  r.g("commit", "-qm", "sub");
  const at = (sha, m) => {
    r.g("update-index", "--cacheinfo", `160000,${sha},sub`);
    r.g("commit", "-qm", m);
  };
  const c = (m) => {
    s.g("commit", "-q", "--allow-empty", "-m", m);
    return s.head();
  };
  s.g("switch", "-qc", "x");
  const X = c("x");
  s.g("switch", "-q", "main");
  const M = c("m");
  r.g("switch", "-qc", "x");
  at(X, "x");
  r.g("switch", "-q", "main");
  at(M, "m");
  try {
    r.g("merge", "x");
  } catch {}
  const p = await open(r);
  assert.ok(p.openConflict());
  await until(() => p.conflicts.get("sub")?.whole, "whole");
  p.conflicts.get("sub").keepSide(3, CX);
  await until(() => !p.busy && !p.status.files.some((f) => f.conflict), "chosen");
  assert.ok(!p.status.files.some((f) => p.unsolved(f)));
  p.toggleStage(p.files, CX);
  await sleep(300);
  p.continueOp("continue", CX);
  await until(() => !p.op, "merged");
  assert.match(r.g("ls-tree", "HEAD", "sub"), new RegExp(X));
  p.close();
});
test("closing before the first look keeps what was saved; a folder that isn't a repository is left by cd", async () => {
  const a = repo("a");
  const key = `git-panel.:${a.root}`;
  W.shared[key] = { message: "kept", drafts: [], op: null, job: null };
  const q = new GitPanel(CX, { cwd: a.root, on: null, shown: () => true });
  await until(() => q.repo, "repo");
  q.close();
  assert.equal(W.shared[key].message, "kept");
  const dir = realpathSync(mkdtempSync(`${tmpdir()}/gh-none-`));
  W.panes = [{ pane: `p${++n}`, terminal: "x", cwd: dir, tab: "tab" }];
  const p = new GitPanel(CX, { cwd: dir, on: null, shown: () => true });
  await until(() => p.noRepo, "no repository");
  W.panes.at(-1).cwd = a.root;
  await shows(p, a);
  assert.equal(p.error, null);
  p.close();
});
test("looks at any branch without touching the checkout", async () => {
  const a = repo("a");
  a.g("switch", "-qc", "other");
  a.g("checkout", "-q", "--", ".");
  a.w("o", "1");
  a.g("add", "o");
  a.g("commit", "-qm", "on other");
  a.g("switch", "-q", "main");
  const wt = `${a.root}-wt`;
  a.g("worktree", "add", "-q", "-b", "tree", wt);
  wr(`${wt}/w`, "1");
  a.w("a.txt", "dirty\n");
  const p = await open(a),
    head = a.head();
  const pop = new BranchPopup(CX, p);
  await until(() => pop.list, "branches");
  const b = (n) => pop.list.find((x) => x.name === n);
  p.show(b("other"), CX);
  await until(() => p.commit && p.files, "other");
  assert.equal(p.commits[0].subject, "on other");
  assert.deepEqual(
    p.files.map((f) => f.path),
    ["o"],
  );
  assert.ok(!p.historyList.some((r) => r.key === "wip"));
  await p.look(CX);
  assert.equal(p.sel.kind, "commit");
  assert.equal(a.head(), head);
  assert.equal(a.g("branch", "--show-current").trim(), "main");
  p.leaveView(CX);
  await until(() => p.files?.[0]?.path === "a.txt" && p.historyList.some((r) => r.key === "wip"), "back");
  p.show(b("tree"), CX);
  await until(() => p.repo?.root === realpathSync(wt) && p.status && !p.loading, "worktree");
  assert.deepEqual(
    p.files.map((f) => f.path),
    ["w"],
  );
  await sleep(800);
  assert.equal(p.repo.root, realpathSync(wt));
  assert.equal(a.head(), head);
  const main = { name: "main", local: true, worktree: a.root };
  p.show(main, CX);
  await shows(p, a);
  a.g("checkout", "-q", "--", ".");
  p.show(b("other"), CX);
  await until(() => p.commit, "other again");
  p.checkout(p.view.branch, CX);
  await until(() => !p.view && p.status.branch === "other", "checked out");
  p.close();
});
test("makes a repository when asked, and only then", async () => {
  const dir = realpathSync(mkdtempSync(`${tmpdir()}/gh-new-`));
  wr(`${dir}/f`, "1");
  const p = new GitPanel(CX, { cwd: dir, on: null, shown: () => true });
  await until(() => p.noRepo, "no repository");
  assert.equal(existsSync(`${dir}/.git`), false);
  p.init(CX);
  await until(() => p.status && !p.loading, "made");
  assert.equal(p.noRepo, false);
  assert.equal(p.error ?? null, null);
  assert.deepEqual(
    p.files.map((f) => f.path),
    ["f"],
  );
  p.toggleStage(p.files, CX);
  await until(() => p.staged() && !p.busy, "staged");
  p.message.set_value("first");
  p.commitStaged(CX, false);
  await until(() => p.status.oid && !p.job, "committed");
  p.close();
});
test("another terminal's folder without a repository leaves nothing of the old one to commit to; a named checkout stays until the terminal moves", async () => {
  const a = repo("a"),
    b = repo("b"),
    p = await open(a),
    dir = realpathSync(mkdtempSync(`${tmpdir()}/gh-none-`));
  p.cd(dir);
  await until(() => p.noRepo, "no repository");
  assert.equal(p.repo, null);
  assert.equal(p.status, null);
  p.cd(a);
  await shows(p, a);
  W.shared["panels.git"] = { path: b.root, on: null, at: 1 };
  await shows(p, b);
  await sleep(900);
  assert.equal(p.repo.root, b.root);
  p.cd(dir);
  await until(() => p.noRepo, "left");
  delete W.shared["panels.git"];
  p.close();
});
test("opens on the terminal used last, not on the one it had before, nor on an old request", async () => {
  const a = repo("a"),
    b = repo("b"),
    p = await open(a);
  W.panes = [
    { pane: "x", terminal: "x", cwd: a.root, tab: "tab" },
    { pane: "y", terminal: "y", cwd: b.root, tab: "tab" },
  ];
  W.shared["panels.last"] = { tab: "y" };
  await shows(p, b);
  W.shared["panels.last"] = { tab: "x" };
  W.shared["panels.focus"] = { id: "git", at: Date.now() };
  await shows(p, a);
  p.close();
  W.shared["panels.git"] = { path: b.root, on: null, at: Date.now() - 86400000 };
  const q = new GitPanel(CX, { cwd: a.root, on: null, shown: () => true });
  q.mount(CX);
  await shows(q, a);
  await sleep(900);
  assert.equal(q.repo.root, a.root);
  delete W.shared["panels.git"];
  q.close();
});
test("goes into a repository inside the one shown", async () => {
  const a = repo("a"),
    p = await open(a),
    nested = `${a.root}/nested`;
  execFileSync("git", ["init", "-q", nested]);
  p.cd(nested);
  await until(() => p.repo?.root === nested, "nested");
  p.close();
});
test("back before the other folder was looked at: stays; opened again: the terminal's, not the one named before", async () => {
  const a = repo("a"),
    b = repo("b"),
    p = await open(a);
  await sleep(500);
  let go;
  const gate = new Promise((r) => (go = r));
  W.execDelay = () => gate;
  p.cd(b);
  await sleep(600);
  p.cd(a);
  await sleep(600);
  go();
  W.execDelay = null;
  await sleep(900);
  assert.equal(p.repo.root, a.root);
  W.shared["panels.git"] = { path: b.root, on: null, at: Date.now() };
  await shows(p, b);
  W.shared["panels.focus"] = { id: "git", at: Date.now() };
  await shows(p, a);
  delete W.shared["panels.git"];
  p.close();
});
afterAll(() => {
  timers.forEach(clearInterval);
});
