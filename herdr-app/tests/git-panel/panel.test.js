import { afterAll, afterEach, describe, test, expect } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, realpathSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { world } from "herdr";
import { GitPanel } from "../../lib/git-ui/panel.js";
import { BranchPopup } from "../../lib/git-ui/branches.js";
import { withKit } from "../../lib/ui/popover.js";

// The panel opens its dialogs through the kit, which needs the mod it draws them in.
withKit("wt-review", class {});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const timers = [];

const cx = (globalThis.CX = {
  notify() {},
  sleep,
  spawn: (f) => Promise.resolve().then(() => f(cx)),
  timer: { every: (ms, f) => timers.push(setInterval(() => f(cx), ms)) },
  focus_handle: () => ({ focus() {} }),
  new: () => ({}),
});

async function until(condition, what, ms = 8000) {
  const end = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`timeout: ${what}`);
    await sleep(20);
  }
}

function makeRepo(name) {
  const root = realpathSync(mkdtempSync(`${tmpdir()}/gh-${name}-`));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

  git("init", "-qb", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("config", "rerere.enabled", "false");

  for (const n of [1, 2]) {
    writeFileSync(`${root}/a.txt`, `${name}${n}\n`);
    git("add", ".");
    git("commit", "-qm", `${name}${n}`);
  }
  writeFileSync(`${root}/a.txt`, `${name} work\n`);

  return {
    root,
    git,
    write: (path, text) => writeFileSync(`${root}/${path}`, text),
    read: (path) => readFileSync(`${root}/${path}`, "utf8"),
    head: () => git("rev-parse", "HEAD").trim(),
  };
}

function makeBareRemote() {
  const path = mkdtempSync(`${tmpdir()}/gh-up-`);
  execFileSync("git", ["init", "-q", "--bare", path]);
  return path;
}

function makeEmptyFolder(name) {
  return realpathSync(mkdtempSync(`${tmpdir()}/gh-${name}-`));
}

function installHook(repo, name, script) {
  const path = `${repo.root}/.git/hooks/${name}`;
  writeFileSync(path, script);
  chmodSync(path, 0o755);
}

function holdGitCalls() {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  world.execDelay = () => gate;
  return () => {
    release();
    world.execDelay = null;
  };
}

let paneCount = 0;

async function openPanel(repo, props = {}) {
  const pane = `p${++paneCount}`;
  world.panes = [{ pane, terminal: pane, cwd: repo.root, tab: "tab" }];

  const panel = new GitPanel(cx, { cwd: repo.root, on: null, shown: () => true, ...props });
  panel.mount(cx);
  await until(() => panel.status && panel.commits && !panel.loading, "open");

  panel.cd = (to) => {
    world.panes.find((p) => p.pane === pane).cwd = to.root ?? to;
  };
  return panel;
}

const untilShowing = (panel, repo) => until(() => panel.repo?.root === repo.root && panel.status && !panel.loading, "switch");

afterEach(() => {
  world.shared = {};
  world.execDelay = null;
});

afterAll(() => {
  timers.forEach(clearInterval);
});

describe("following its terminal", () => {
  test("ignores a menu and a branch popup opened before the switch", async () => {
    const repoA = makeRepo("a");
    const repoB = makeRepo("b");
    const panel = await openPanel(repoA);
    let runs = 0;
    const [staleItem] = panel.menuItems([{ label: "x", run: () => runs++ }]);
    const popup = new BranchPopup(cx, panel);
    await sleep(200);
    panel.cd(repoB);
    await untilShowing(panel, repoB);

    staleItem.onSelect(cx);
    popup.pick(() => runs++);
    await sleep(300);

    expect(runs).toBe(0);

    panel.close();
  });

  test("runs a menu opened after the switch", async () => {
    const repoA = makeRepo("a");
    const repoB = makeRepo("b");
    const panel = await openPanel(repoA);
    let runs = 0;
    await sleep(200);
    panel.cd(repoB);
    await untilShowing(panel, repoB);
    panel.menuItems([{ label: "x", run: () => runs++ }])[0].onSelect(cx);
    await sleep(200);

    expect(runs).toBe(1);

    panel.close();
  });

  test("a dialog opened while the switch is prepared keeps the panel there", async () => {
    const repoA = makeRepo("a");
    const repoB = makeRepo("b");
    const panel = await openPanel(repoA);
    const headB = repoB.head();
    const release = holdGitCalls();
    panel.cd(repoB);
    await sleep(700);
    panel.askReset(panel.commits[1], cx);
    release();
    await sleep(700);

    expect(panel.repo.root).toBe(repoA.root);

    panel.answer(panel.dialog.buttons[0], cx);
    await until(() => repoA.head() !== headB && repoA.git("log", "--oneline").trim().split("\n").length === 1, "reset a");

    expect(repoB.head()).toBe(headB);
    expect(repoB.read("a.txt")).toBe("b work\n");

    await untilShowing(panel, repoB);
    panel.close();
  });

  test("stays while a message is being typed, then keeps it for that folder", async () => {
    const repoA = makeRepo("a");
    const repoB = makeRepo("b");
    const panel = await openPanel(repoA);
    panel.message.focus();
    panel.message.set_value("text a");
    panel.cd(repoB);
    await sleep(1000);

    expect(panel.repo.root).toBe(repoA.root);

    panel.message.blur();
    await untilShowing(panel, repoB);

    expect(panel.message.value()).toBe("");

    panel.cd(repoA);
    await untilShowing(panel, repoA);

    expect(panel.message.value()).toBe("text a");

    panel.close();
  });

  test("goes into a repository inside the one shown", async () => {
    const repoA = makeRepo("a");
    const panel = await openPanel(repoA);
    const nested = `${repoA.root}/nested`;
    execFileSync("git", ["init", "-q", nested]);

    panel.cd(nested);

    await until(() => panel.repo?.root === nested, "nested");

    panel.close();
  });

  test("leaves a folder that isn't a repository when the terminal moves", async () => {
    const repoA = makeRepo("a");
    const folder = makeEmptyFolder("none");
    world.panes = [{ pane: `p${++paneCount}`, terminal: "x", cwd: folder, tab: "tab" }];
    const panel = new GitPanel(cx, { cwd: folder, on: null, shown: () => true });
    await until(() => panel.noRepo, "no repository");

    world.panes.at(-1).cwd = repoA.root;
    await untilShowing(panel, repoA);

    expect(panel.error).toBeNull();

    panel.close();
  });

  test("an empty folder leaves nothing of the old repository to commit to", async () => {
    const repoA = makeRepo("a");
    const panel = await openPanel(repoA);

    panel.cd(makeEmptyFolder("none"));
    await until(() => panel.noRepo, "no repository");

    expect(panel.repo).toBeNull();
    expect(panel.status).toBeNull();

    panel.close();
  });

  test("a named checkout stays until the terminal moves", async () => {
    const repoA = makeRepo("a");
    const repoB = makeRepo("b");
    const panel = await openPanel(repoA);

    world.shared["panels.git"] = { path: repoB.root, on: null, at: 1 };
    await untilShowing(panel, repoB);
    await sleep(900);

    expect(panel.repo.root).toBe(repoB.root);

    panel.cd(makeEmptyFolder("none"));
    await until(() => panel.noRepo, "left");

    panel.close();
  });

  test("opens on the terminal used last, not the one it had before", async () => {
    const repoA = makeRepo("a");
    const repoB = makeRepo("b");
    const panel = await openPanel(repoA);
    world.panes = [
      { pane: "x", terminal: "x", cwd: repoA.root, tab: "tab" },
      { pane: "y", terminal: "y", cwd: repoB.root, tab: "tab" },
    ];

    world.shared["panels.last"] = { tab: "y" };
    await untilShowing(panel, repoB);

    world.shared["panels.last"] = { tab: "x" };
    world.shared["panels.focus"] = { id: "git", at: Date.now() };
    await untilShowing(panel, repoA);

    panel.close();
  });

  test("opens on the terminal, not on an old request", async () => {
    const repoA = makeRepo("a");
    const repoB = makeRepo("b");
    world.panes = [
      { pane: "x", terminal: "x", cwd: repoA.root, tab: "tab" },
      { pane: "y", terminal: "y", cwd: repoB.root, tab: "tab" },
    ];
    world.shared["panels.last"] = { tab: "x" };
    world.shared["panels.git"] = { path: repoB.root, on: null, at: Date.now() - 86400000 };

    const panel = new GitPanel(cx, { cwd: repoA.root, on: null, shown: () => true });
    panel.mount(cx);
    await untilShowing(panel, repoA);
    await sleep(900);

    expect(panel.repo.root).toBe(repoA.root);

    panel.close();
  });

  test("stays when the terminal goes back before the other folder was looked at", async () => {
    const repoA = makeRepo("a");
    const repoB = makeRepo("b");
    const panel = await openPanel(repoA);
    await sleep(500);
    const release = holdGitCalls();
    panel.cd(repoB);
    await sleep(600);
    panel.cd(repoA);
    await sleep(600);
    release();
    await sleep(900);

    expect(panel.repo.root).toBe(repoA.root);

    panel.close();
  });

  test("opened again, follows the terminal and not the checkout named before", async () => {
    const repoA = makeRepo("a");
    const repoB = makeRepo("b");
    const panel = await openPanel(repoA);

    world.shared["panels.git"] = { path: repoB.root, on: null, at: Date.now() };
    await untilShowing(panel, repoB);

    world.shared["panels.focus"] = { id: "git", at: Date.now() };
    await untilShowing(panel, repoA);

    panel.close();
  });
});

describe("saved state", () => {
  test("closing before the first look keeps what was saved", async () => {
    const repoA = makeRepo("a");
    const key = `git-panel.:${repoA.root}`;
    world.shared[key] = { message: "kept", drafts: [], op: null, job: null };
    const panel = new GitPanel(cx, { cwd: repoA.root, on: null, shown: () => true });
    await until(() => panel.repo, "repo");

    panel.close();

    expect(world.shared[key].message).toBe("kept");
  });
});

describe("a folder without a repository", () => {
  test("makes a repository when asked, and only then", async () => {
    const folder = makeEmptyFolder("new");
    writeFileSync(`${folder}/f`, "1");
    const panel = new GitPanel(cx, { cwd: folder, on: null, shown: () => true });
    await until(() => panel.noRepo, "no repository");

    expect(existsSync(`${folder}/.git`)).toBe(false);

    panel.init(cx);
    await until(() => panel.status && !panel.loading, "made");

    expect(panel.noRepo).toBe(false);
    expect(panel.error ?? null).toBeNull();
    expect(panel.files.map((f) => f.path)).toEqual(["f"]);

    panel.toggleStage(panel.files, cx);
    await until(() => panel.staged() && !panel.busy, "staged");
    panel.message.set_value("first");
    panel.commitStaged(cx, false);
    await until(() => panel.status.oid && !panel.job, "committed");

    panel.close();
  });
});

describe("commit and push", () => {
  async function openWithStagedChange(repo, message) {
    const panel = await openPanel(repo);
    panel.toggleStage(panel.files, cx);
    await until(() => !panel.busy && panel.staged(), "staged");
    panel.message.set_value(message);
    world.ran.length = 0;
    return panel;
  }

  test("stays with its repository though the terminal left", async () => {
    const repoA = makeRepo("a");
    const repoB = makeRepo("b");
    const remote = makeBareRemote();
    for (const repo of [repoA, repoB]) repo.git("remote", "add", "origin", remote);
    installHook(repoA, "pre-commit", "#!/bin/sh\nsleep 1\n");
    const panel = await openWithStagedChange(repoA, "both");

    panel.commitStaged(cx, true);
    await sleep(300);
    panel.cd(repoB);
    await untilShowing(panel, repoB);

    expect(world.ran.map(([cwd, argv]) => [cwd, argv[0]])).toEqual([
      [repoA.root, "commit"],
      [repoA.root, "push"],
    ]);
    expect(execFileSync("git", ["-C", remote, "log", "-1", "--format=%s", "main"], { encoding: "utf8" }).trim()).toBe("both");

    panel.close();
  });

  test("two panels and a closed one share a running commit: one push, message cleared", async () => {
    const repoA = makeRepo("a");
    repoA.git("remote", "add", "origin", makeBareRemote());
    installHook(repoA, "pre-commit", "#!/bin/sh\nsleep 2\n");
    const panel = await openWithStagedChange(repoA, "shared");
    panel.commitStaged(cx, true);
    await until(() => panel.job?.address, "started");
    await sleep(100);

    const second = await openPanel(repoA);

    expect(second.job).toBe(panel.job);

    panel.close();
    await until(() => world.ran.length === 2 && second.job === null && !second.holding, "pushed");
    await sleep(500);

    expect(world.ran.map(([, argv]) => argv[0])).toEqual(["commit", "push"]);
    expect(second.message.value()).toBe("");
    expect(world.shared[second.stateKey()] ?? null).toBeNull();

    second.close();
  });
});

describe("a submodule conflict", () => {
  test("a chosen side lets the merge continue", async () => {
    const repo = makeRepo("m");
    const sub = makeRepo("s");
    const commitInSub = (message) => {
      sub.git("commit", "-q", "--allow-empty", "-m", message);
      return sub.head();
    };
    const pointTo = (sha, message) => {
      repo.git("update-index", "--cacheinfo", `160000,${sha},sub`);
      repo.git("commit", "-qm", message);
    };
    repo.git("checkout", "-q", ".");
    repo.git("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", sub.root, "sub");
    repo.git("commit", "-qm", "sub");
    sub.git("switch", "-qc", "x");
    const theirSha = commitInSub("x");
    sub.git("switch", "-q", "main");
    const oursSha = commitInSub("m");
    repo.git("switch", "-qc", "x");
    pointTo(theirSha, "x");
    repo.git("switch", "-q", "main");
    pointTo(oursSha, "m");
    try {
      repo.git("merge", "x");
    } catch {}
    const panel = await openPanel(repo);

    expect(panel.openConflict()).toBeTruthy();

    await until(() => panel.conflicts.get("sub")?.whole, "whole");
    panel.conflicts.get("sub").keepSide(3, cx);
    await until(() => !panel.busy && !panel.status.files.some((f) => f.conflict), "chosen");

    expect(panel.status.files.some((f) => panel.unsolved(f))).toBe(false);

    panel.toggleStage(panel.files, cx);
    await sleep(300);
    panel.continueOp("continue", cx);
    await until(() => !panel.op, "merged");

    expect(repo.git("ls-tree", "HEAD", "sub")).toMatch(new RegExp(theirSha));

    panel.close();
  });
});

describe("looking at other branches", () => {
  async function openWithOtherBranchAndWorktree() {
    const repo = makeRepo("a");
    repo.git("switch", "-qc", "other");
    repo.git("checkout", "-q", "--", ".");
    repo.write("o", "1");
    repo.git("add", "o");
    repo.git("commit", "-qm", "on other");
    repo.git("switch", "-q", "main");
    const worktree = `${repo.root}-wt`;
    repo.git("worktree", "add", "-q", "-b", "tree", worktree);
    writeFileSync(`${worktree}/w`, "1");
    repo.write("a.txt", "dirty\n");

    const panel = await openPanel(repo);
    const head = repo.head();
    const popup = new BranchPopup(cx, panel);
    await until(() => popup.list, "branches");
    const branchNamed = (name) => popup.list.find((b) => b.name === name);
    return { repo, panel, head, worktree, branchNamed };
  }

  test("shows another branch without touching the checkout", async () => {
    const { repo, panel, head, branchNamed } = await openWithOtherBranchAndWorktree();

    panel.show(branchNamed("other"), cx);
    await until(() => panel.commit && panel.files, "other");

    expect(panel.commits[0].subject).toBe("on other");
    expect(panel.files.map((f) => f.path)).toEqual(["o"]);
    expect(panel.historyList.some((row) => row.key === "wip")).toBe(false);

    await panel.look(cx);

    expect(panel.sel.kind).toBe("commit");
    expect(repo.head()).toBe(head);
    expect(repo.git("branch", "--show-current").trim()).toBe("main");

    panel.close();
  });

  test("goes back to the working tree", async () => {
    const { panel, branchNamed } = await openWithOtherBranchAndWorktree();
    panel.show(branchNamed("other"), cx);
    await until(() => panel.commit && panel.files, "other");

    panel.leaveView(cx);

    await until(() => panel.files?.[0]?.path === "a.txt" && panel.historyList.some((row) => row.key === "wip"), "back");

    panel.close();
  });

  test("shows a branch checked out in another worktree", async () => {
    const { repo, panel, head, worktree, branchNamed } = await openWithOtherBranchAndWorktree();

    panel.show(branchNamed("tree"), cx);
    await until(() => panel.repo?.root === realpathSync(worktree) && panel.status && !panel.loading, "worktree");

    expect(panel.files.map((f) => f.path)).toEqual(["w"]);

    await sleep(800);

    expect(panel.repo.root).toBe(realpathSync(worktree));
    expect(repo.head()).toBe(head);

    panel.close();
  });

  test("checks out the branch being looked at", async () => {
    const { repo, panel, branchNamed } = await openWithOtherBranchAndWorktree();
    repo.git("checkout", "-q", "--", ".");
    panel.show(branchNamed("other"), cx);
    await until(() => panel.commit, "other");

    panel.checkout(panel.view.branch, cx);

    await until(() => !panel.view && panel.status.branch === "other", "checked out");

    panel.close();
  });

  test("returns from a worktree to the main checkout", async () => {
    const { repo, panel, worktree, branchNamed } = await openWithOtherBranchAndWorktree();
    panel.show(branchNamed("tree"), cx);
    await until(() => panel.repo?.root === realpathSync(worktree) && panel.status && !panel.loading, "worktree");

    panel.show({ name: "main", local: true, worktree: repo.root }, cx);

    await untilShowing(panel, repo);

    panel.close();
  });
});
