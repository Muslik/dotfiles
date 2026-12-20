import { describe, test, expect, beforeAll } from "vitest";
import { mkdtempSync, writeFileSync, readFileSync, existsSync, chmodSync, statSync, symlinkSync, unlinkSync, readlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import * as g from "../../mods/git-panel/git.js";

const LINES = 40;

function numberedLines(line) {
  return Array.from({ length: LINES }, (_, i) => line(i + 1)).join("\n") + "\n";
}

function makeRepo({ born = true } = {}) {
  const root = mkdtempSync(`${tmpdir()}/gp-`);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const repo = {
    root,
    on: null,
    git,
    fails(...args) {
      try {
        git(...args);
        return false;
      } catch {
        return true;
      }
    },
    write: (path, text) => writeFileSync(`${root}/${path}`, text),
    read: (path) => readFileSync(`${root}/${path}`, "utf8"),
    status: () => git("-c", "core.quotePath=false", "status", "--porcelain"),
  };

  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "Тест");
  git("config", "rerere.enabled", "false");
  git("config", "diff.noprefix", "true");

  if (born) {
    repo.write(
      "a.txt",
      numberedLines((n) => `l${n}`),
    );
    git("add", ".");
    git("commit", "-qm", "one");
  }

  return repo;
}

function makeBareRemote() {
  const path = mkdtempSync(`${tmpdir()}/gp-up-`);
  execFileSync("git", ["init", "-q", "--bare", path]);
  return path;
}

function makeModifyDeleteConflict() {
  const repo = makeRepo();
  repo.git("switch", "-qc", "x");
  repo.git("rm", "-q", "a.txt");
  repo.git("commit", "-qm", "d");
  repo.git("switch", "-q", "main");
  repo.write("a.txt", "new\n");
  repo.git("commit", "-qam", "m");
  repo.fails("merge", "x");
  return repo;
}

describe("hunks", () => {
  async function makeRepoWithTwoEditedHunks() {
    const repo = makeRepo();
    repo.write(
      "a.txt",
      numberedLines((n) => (n === 2 ? "X2" : n === 35 ? "X35" : `l${n}`)),
    );
    const status = await g.loadStatus(repo);
    const diff = await g.wipDiff(repo, status.files[0]);
    return { repo, diff };
  }

  test("splits an edited file into hunks", async () => {
    const { diff } = await makeRepoWithTwoEditedHunks();

    expect(diff.hunks).toHaveLength(2);
  });

  test("stages a single hunk", async () => {
    const { repo, diff } = await makeRepoWithTwoEditedHunks();

    await g.stageHunk(repo, diff.hunks[1]);

    expect(repo.git("diff", "--cached")).toMatch(/X35/);
    expect(repo.git("diff", "--cached")).not.toMatch(/X2\b/);

    const status = await g.loadStatus(repo);
    expect(status.files[0].check).toBe(2);

    const staged = await g.wipDiff(repo, status.files[0]);
    expect(staged.hunks.map((h) => h.section)).toEqual(["staged", "unstaged"]);
  });

  test("unstages a single hunk", async () => {
    const { repo, diff } = await makeRepoWithTwoEditedHunks();
    await g.stageHunk(repo, diff.hunks[1]);
    const staged = await g.wipDiff(repo, (await g.loadStatus(repo)).files[0]);

    await g.unstageHunk(repo, staged.hunks[0]);

    expect(repo.git("diff", "--cached")).toBe("");
  });

  test("reverts a single hunk", async () => {
    const { repo, diff } = await makeRepoWithTwoEditedHunks();

    await g.revertHunk(repo, diff.hunks[0]);

    expect(repo.read("a.txt")).toMatch(/^l2$/m);
    expect(repo.read("a.txt")).toMatch(/^X35$/m);
  });

  test("stages a hunk at a missing final newline with CRLF", async () => {
    const repo = makeRepo();
    repo.write("n", "a\r\nb\r\nc");
    repo.git("add", ".");
    repo.git("commit", "-qm", "n");
    repo.write("n", "a\r\nb\r\nd");
    const file = (await g.loadStatus(repo)).files[0];

    await g.stageHunk(repo, (await g.wipDiff(repo, file)).hunks[0]);

    expect(repo.git("show", ":n")).toBe("a\r\nb\r\nd");
  });
});

describe("working tree files", () => {
  async function makeRepoWithOddFiles() {
    const repo = makeRepo();
    repo.write("папка с пробелом.txt", "x\n");
    repo.write("-x [1].txt", "y\n");
    repo.write("b.bin", Buffer.from([0, 1, 2]));
    repo.write("a.txt", "");
    repo.write(" lead\nline", "z");
    return { repo, status: await g.loadStatus(repo) };
  }

  test("lists odd names, new, deleted and binary files", async () => {
    const { repo, status } = await makeRepoWithOddFiles();

    expect(status.files).toHaveLength(5);

    for (const file of status.files) await g.wipDiff(repo, file);

    const binary = status.files.find((f) => f.path === "b.bin");
    expect((await g.wipDiff(repo, binary)).binary).toBe(true);
  });

  test("stages and unstages all of them", async () => {
    const { repo, status } = await makeRepoWithOddFiles();
    const paths = status.files.map((f) => f.path);

    await g.stage(repo, paths);

    const staged = await g.loadStatus(repo);
    expect(staged.files.every((f) => f.check === 1)).toBe(true);

    await g.unstage(repo, paths, true);

    expect((await g.loadStatus(repo)).files.every((f) => f.check === 0)).toBe(true);
  });

  test("reverts all of them", async () => {
    const { repo } = await makeRepoWithOddFiles();
    await g.stage(repo, ["-x [1].txt"]);
    const status = await g.loadStatus(repo);

    await g.revertFiles(repo, status.files, status);

    expect(repo.status()).toBe("");
  });

  test("reverts a file deleted from the index but still on disk", async () => {
    const repo = makeRepo();
    repo.git("rm", "-q", "--cached", "a.txt");
    const status = await g.loadStatus(repo);

    expect(status.files).toHaveLength(1);

    await g.wipDiff(repo, status.files[0]);
    await g.revertFiles(repo, status.files, status);

    expect(repo.status()).toBe("");
  });

  test("treats an intent-to-add file as new", async () => {
    const repo = makeRepo();
    repo.write("n", "1\n");
    repo.git("add", "-N", "n");

    const status = await g.loadStatus(repo);

    expect(g.isNew(status.files[0])).toBe(true);
    expect(status.files[0].type).toBe("ADD");
  });

  test("refuses to revert once HEAD has moved", async () => {
    const repo = makeRepo();
    repo.write("n", "1\n");
    repo.git("add", "-N", "n");
    const status = await g.loadStatus(repo);
    repo.git("add", "n");
    repo.git("commit", "-qm", "n");

    await expect(g.revertFiles(repo, status.files, status)).rejects.toThrow(/changed meanwhile/);

    expect(repo.read("n")).toBe("1\n");
  });
});

describe("repository without commits", () => {
  function makeUnbornRepo() {
    const repo = makeRepo({ born: false });
    repo.write("a", "1\n");
    repo.write("b", "2\n");
    return repo;
  }

  test("has no head and an empty log", async () => {
    const repo = makeUnbornRepo();

    const status = await g.loadStatus(repo);

    expect(status.oid).toBeNull();
    expect(await g.loadLog(repo)).toEqual([]);
  });

  test("stages and unstages files", async () => {
    const repo = makeUnbornRepo();

    await g.stage(repo, ["a", "b"]);
    await g.unstage(repo, ["b"], false);

    const status = await g.loadStatus(repo);
    expect(status.files.find((f) => f.path === "a").check).toBe(1);
    expect(status.files.find((f) => f.path === "b").untracked).toBe(true);
  });

  test("shows a diff and reverts files", async () => {
    const repo = makeUnbornRepo();
    await g.stage(repo, ["a", "b"]);
    await g.unstage(repo, ["b"], false);
    const status = await g.loadStatus(repo);

    await g.wipDiff(repo, status.files[0]);
    await g.revertFiles(repo, status.files, status);

    expect(existsSync(`${repo.root}/a`)).toBe(false);
  });

  test("unstages an edited file before the first commit", async () => {
    const repo = makeRepo({ born: false });
    repo.write("a", "1\n");
    repo.git("add", "a");
    repo.write("a", "2\n");

    await g.unstage(repo, ["a"], false);

    expect(repo.read("a")).toBe("2\n");
    expect((await g.loadStatus(repo)).files[0].untracked).toBe(true);
  });
});

describe("history", () => {
  let repo;
  let log;

  beforeAll(async () => {
    repo = makeRepo();
    repo.git("mv", "a.txt", "c.txt");
    repo.git("commit", "-qm", "move [x] file\n\nbody");
    log = await g.loadLog(repo);
  });

  test("lists commits newest first with their refs", () => {
    expect(log.map((c) => c.subject)).toEqual(["move [x] file", "one"]);
    expect(log[0].refs).toEqual(["HEAD -> main"]);
  });

  test("loads the full message of a commit", async () => {
    const commit = await g.loadCommit(repo, log[0].sha);

    expect(commit.message).toBe("move [x] file\n\nbody");
  });

  test("detects a rename without hunks", async () => {
    const commit = await g.loadCommit(repo, log[0].sha);

    const files = await g.changedFiles(repo, commit.from, commit.sha);

    expect(files[0].type).toBe("RENAME");
    expect((await g.rangeDiff(repo, commit.from, commit.sha, files[0])).hunks).toHaveLength(0);
  });

  test("lists the files of the root commit as added", async () => {
    const root = await g.loadCommit(repo, log[1].sha);

    const files = await g.changedFiles(repo, root.from, root.sha);

    expect(files[0].type).toBe("ADD");
  });

  describe("search", () => {
    test.each([
      ["[x]", 1],
      ["@тест", 2],
      ["@nobody", 0],
      ["path:c.txt", 1],
      ["deadbeef0", 0],
    ])("query %s finds %i commits", async (query, count) => {
      expect(await g.loadLog(repo, { query })).toHaveLength(count);
    });

    test("finds a commit by a sha prefix", async () => {
      expect(await g.loadLog(repo, { query: log[1].sha.slice(0, 8) })).toHaveLength(1);
    });

    test("parses a quoted path", () => {
      expect(g.parseSearch('fix path:"a b/c d" @me').paths).toEqual(["a b/c d"]);
    });
  });
});

describe("conflicts", () => {
  function makeRebaseConflict() {
    const repo = makeRepo();
    repo.write("s.sh", "a\nb\nc\n");
    chmodSync(`${repo.root}/s.sh`, 0o755);
    repo.git("add", ".");
    repo.git("commit", "-qm", "s");
    repo.git("switch", "-qc", "feature");
    repo.write("s.sh", "a\nF\nc\n");
    repo.git("commit", "-qam", "feat");
    repo.git("switch", "-q", "main");
    repo.write("s.sh", "a\nM\nc\n");
    repo.git("commit", "-qam", "m");
    repo.git("switch", "-q", "feature");
    expect(repo.fails("rebase", "main")).toBe(true);
    return repo;
  }

  describe("in a rebase", () => {
    test("names the sides by branch", async () => {
      const repo = makeRebaseConflict();
      const status = await g.loadStatus(repo);

      const operation = await g.loadOperation(repo, status.branch);

      expect(operation.title).toBe("Rebase feature onto main");
      expect(operation.ours.name).toBe("main");
      expect(operation.theirs.name).toBe("feature");
      expect(status.files[0].conflict).toBe("UU");
    });

    test("reads both sides and the base of a conflict block", async () => {
      const repo = makeRebaseConflict();

      const conflict = await g.readConflict(repo, "s.sh");
      const block = g.splitConflicts(conflict.text).find((part) => part.conflict);

      expect(block.ours).toBe("M\n");
      expect(block.theirs).toBe("F\n");
      expect(g.baseFor(await g.conflictBases(repo, "s.sh"), block)).toBe("b\n");
    });

    test("resolves a file and keeps its mode", async () => {
      const repo = makeRebaseConflict();
      const conflict = await g.readConflict(repo, "s.sh");
      const block = g.splitConflicts(conflict.text).find((part) => part.conflict);
      const resolved = conflict.text.slice(0, block.start) + block.theirs + conflict.text.slice(block.end);

      expect(await g.resolveText(repo, "s.sh", resolved, conflict.id)).toBeTruthy();

      expect(repo.read("s.sh")).toBe("a\nF\nc\n");
      expect(statSync(`${repo.root}/s.sh`).mode & 0o100).toBeTruthy();
      expect((await g.loadStatus(repo)).files[0].check).toBe(1);
    });

    test("refuses to resolve a file that changed meanwhile", async () => {
      const repo = makeRebaseConflict();
      const conflict = await g.readConflict(repo, "s.sh");
      const block = g.splitConflicts(conflict.text).find((part) => part.conflict);
      const resolved = conflict.text.slice(0, block.start) + block.theirs + conflict.text.slice(block.end);

      expect(await g.resolveText(repo, "s.sh", resolved, "0".repeat(40))).toBe(false);
    });
  });

  describe("modify/delete", () => {
    test.each([2, 3])("resolves by taking side %i", async (side) => {
      const repo = makeModifyDeleteConflict();
      const status = await g.loadStatus(repo);

      expect((await g.loadOperation(repo, status.branch)).title).toBe("Merge x into main");

      await g.resolveSide(repo, status.files[0], side);

      expect(existsSync(`${repo.root}/a.txt`)).toBe(side === 2);
      expect((await g.loadStatus(repo)).files.some((f) => f.conflict)).toBe(false);
    });

    test("refuses a side of a file resolved meanwhile", async () => {
      const repo = makeModifyDeleteConflict();
      const file = (await g.loadStatus(repo)).files[0];
      repo.write("a.txt", "merged\n");
      repo.git("add", "a.txt");

      await expect(g.resolveSide(repo, file, 3)).rejects.toThrow(/already resolved/);

      expect(repo.read("a.txt")).toBe("merged\n");
    });
  });

  describe("submodule and link", () => {
    async function makeSubmoduleAndLinkConflict() {
      const repo = makeRepo();
      const sub = makeRepo();
      const commitInSub = () => {
        sub.git("commit", "-q", "--allow-empty", "-m", `s${Math.random()}`);
        return sub.git("rev-parse", "HEAD").trim();
      };
      const pointTo = (sha, linkTarget) => {
        repo.git("update-index", "--cacheinfo", `160000,${sha},sub`);
        unlinkSync(`${repo.root}/ln`);
        symlinkSync(linkTarget, `${repo.root}/ln`);
        repo.git("add", "ln");
        repo.git("commit", "-qm", linkTarget);
      };

      repo.git("-c", "protocol.file.allow=always", "submodule", "--quiet", "add", sub.root, "sub");
      symlinkSync("one", `${repo.root}/ln`);
      repo.git("add", ".");
      repo.git("commit", "-qm", "b");

      sub.git("switch", "-qc", "l");
      const theirSha = commitInSub();
      sub.git("switch", "-q", "main");
      const oursSha = commitInSub();

      repo.git("switch", "-qc", "x");
      pointTo(theirSha, "xx");
      repo.git("switch", "-q", "main");
      pointTo(oursSha, "mm");
      expect(repo.fails("merge", "x")).toBe(true);

      const status = await g.loadStatus(repo);
      return { repo, theirSha, file: (path) => status.files.find((f) => f.path === path) };
    }

    test("reads them as whole-file conflicts", async () => {
      const { repo } = await makeSubmoduleAndLinkConflict();

      expect((await g.readConflict(repo, "sub")).whole).toBeTruthy();
      expect((await g.readConflict(repo, "ln")).whole).toBeTruthy();
    });

    test("resolves a submodule by its side", async () => {
      const { repo, theirSha, file } = await makeSubmoduleAndLinkConflict();

      await g.resolveSide(repo, file("sub"), 3);

      expect(repo.git("ls-files", "-s", "sub")).toMatch(new RegExp(theirSha));
    });

    test("resolves a link by its side", async () => {
      const { repo, file } = await makeSubmoduleAndLinkConflict();

      await g.resolveSide(repo, file("ln"), 3);

      expect(readlinkSync(`${repo.root}/ln`)).toBe("xx");
    });
  });

  describe("large files with an odd marker size", () => {
    const big = "строка с текстом 🙂\n".repeat(60000);

    function makeLargeConflict() {
      const repo = makeRepo();
      repo.write(".gitattributes", "b conflict-marker-size=9\n");
      repo.write("a.txt", big + "q\n");
      repo.write("b", "1\n");
      repo.git("add", ".");
      repo.git("commit", "-qm", "b");
      repo.git("switch", "-qc", "x");
      repo.write("a.txt", big + "x\n");
      repo.write("b", "x\n");
      repo.git("commit", "-qam", "x");
      repo.git("switch", "-q", "main");
      repo.write("a.txt", big + "m\n");
      repo.write("b", "m\n");
      repo.git("commit", "-qam", "m");
      repo.git("branch", "aaa");
      repo.git("switch", "-q", "x");
      expect(repo.fails("rebase", "main")).toBe(true);
      return repo;
    }

    test("names the side by the branch that is not the first at its commit", async () => {
      const repo = makeLargeConflict();

      const operation = await g.loadOperation(repo, null);

      expect(operation.ours.name).toBe("main");
    });

    test("reads markers of a custom size", async () => {
      const repo = makeLargeConflict();

      const conflict = await g.readConflict(repo, "b");

      expect(conflict.size).toBe(9);
      expect(g.hasMarkers(conflict.text, 9)).toBeTruthy();
      expect(g.splitConflicts(conflict.text, 9)[0].theirs).toBe("x\n");
    });

    test("resolves a large file", async () => {
      const repo = makeLargeConflict();
      const conflict = await g.readConflict(repo, "a.txt");

      expect(await g.resolveText(repo, "a.txt", big + "both\n", conflict.id)).toBeTruthy();

      expect(repo.read("a.txt")).toBe(big + "both\n");
    });
  });

  test("finds the base of a block git cut differently", () => {
    const parts = g.splitConflicts("a\n<<<<<<< 1\nA\n||||||| b\nO\n=======\nB\n>>>>>>> 2\nmid\n<<<<<<< 1\nC\n||||||| b\nP\n=======\nD\n>>>>>>> 2\nz\n");

    expect(g.baseFor(parts, { ours: "A\nmid\nC\n", theirs: "B\nmid\nD\n" })).toBe("O\nmid\nP\n");
    expect(g.baseFor(parts, { ours: "A\n", theirs: "B\n" })).toBe("O\n");
    expect(g.baseFor(parts, { ours: "q\n", theirs: "w\n" })).toBeNull();
  });
});

describe("push plan", () => {
  test("refuses to push without a remote", async () => {
    const repo = makeRepo();
    const status = await g.loadStatus(repo);

    await expect(g.pushPlan(repo, status)).rejects.toThrow();
  });

  test("counts unpushed commits and pushes to the branch of the same name", async () => {
    const repo = makeRepo();
    const first = await g.loadStatus(repo);
    repo.git("remote", "add", "origin", makeBareRemote());

    expect((await g.unpushed(repo)).size).toBe(1);

    repo.git(...(await g.pushPlan(repo, first)).args(false));

    expect((await g.unpushed(repo)).size).toBe(0);

    const status = await g.loadStatus(repo);
    expect(status.upstream).toBe("origin/main");
    expect((await g.pushPlan(repo, status)).args(false)).toEqual(["push", "origin", "refs/heads/main:refs/heads/main"]);
  });

  describe("of a branch tracking another name", () => {
    function makeFeatureTrackingMain() {
      const repo = makeRepo();
      const fork = makeBareRemote();
      repo.git("remote", "add", "origin", makeBareRemote());
      repo.git("push", "-qu", "origin", "main");
      repo.git("switch", "-qc", "feat", "--track", "origin/main");
      repo.write("z", "1");
      repo.git("add", ".");
      repo.git("commit", "-qm", "z");
      return { repo, fork };
    }

    async function pushFeature(repo) {
      const status = await g.loadStatus(repo);
      repo.git(...(await g.pushPlan(repo, status)).args(false));
      return g.loadStatus(repo);
    }

    test("starts with the shared upstream", async () => {
      const { repo } = makeFeatureTrackingMain();

      const status = await g.loadStatus(repo);

      expect(status.upstream).toBe("origin/main");
      expect(status.own).toBe(false);
    });

    test("pushes to a branch of its own name", async () => {
      const { repo } = makeFeatureTrackingMain();

      const status = await pushFeature(repo);

      expect(status.upstream).toBe("origin/feat");
      expect(status.own).toBeTruthy();
      expect(repo.git("rev-parse", "origin/main")).not.toBe(repo.git("rev-parse", "origin/feat"));
    });

    test("force pushes an amended commit", async () => {
      const { repo } = makeFeatureTrackingMain();
      const status = await pushFeature(repo);
      repo.git("commit", "-q", "--amend", "-m", "zz");

      const plan = await g.pushPlan(repo, status);

      expect([plan.ahead, plan.behind]).toEqual([1, 1]);

      repo.git(...plan.args(true));

      expect((await g.pushPlan(repo, status)).ahead).toBe(0);
    });

    test("falls back to the push default remote when its own branch is gone", async () => {
      const { repo, fork } = makeFeatureTrackingMain();
      await pushFeature(repo);
      repo.git("update-ref", "-d", "refs/remotes/origin/feat");

      const status = await g.loadStatus(repo);
      expect(status.own).toBe(false);

      repo.git("remote", "add", "fork", fork);
      repo.git("config", "remote.pushDefault", "fork");

      expect((await g.pushPlan(repo, status)).name).toBe("fork/feat");
    });

    test("refuses to push a detached HEAD", async () => {
      const { repo } = makeFeatureTrackingMain();
      repo.git("switch", "-q", "--detach");

      await expect(g.pushPlan(repo, await g.loadStatus(repo))).rejects.toThrow();
    });
  });
});

describe("branches", () => {
  test("lists local, remote and worktree branches", async () => {
    const repo = makeRepo();
    repo.git("remote", "add", "origin", makeBareRemote());
    repo.git("push", "-qu", "origin", "main");
    const worktree = `${repo.root}-wt`;
    repo.git("worktree", "add", "-q", "-b", "other", worktree);

    const branches = await g.loadBranches(repo);

    expect(branches.find((b) => b.name === "other").worktree.endsWith("-wt")).toBe(true);
    expect(branches.find((b) => b.name === "main").current).toBeTruthy();
    expect(branches.some((b) => !b.local && b.name === "origin/main")).toBe(true);
  });

  test("validates branch names", async () => {
    const repo = makeRepo();

    expect(await g.validBranch(repo, "a..b")).toBe(false);
    expect(await g.validBranch(repo, "ok/1")).toBe(true);
  });
});

describe("web addresses", () => {
  test.each([
    ["git@github.com:o/r.git", "https://github.com/o/r/commit/S"],
    ["https://u:p@gitlab.example.com/a/b/r.git", "https://gitlab.example.com/a/b/r/-/commit/S"],
    ["ssh://git@bitbucket.example.com:7999/pr/r.git", "https://bitbucket.example.com/projects/pr/repos/r/commits/S"],
    ["git@bitbucket.org:o/r.git", "https://bitbucket.org/o/r/commits/S"],
    ["/local/path", null],
    ["git@unknown.host:o/r", null],
  ])("maps remote %s to its commit page", (remote, expected) => {
    expect(g.webUrl(remote, "S")).toBe(expected);
  });
});
