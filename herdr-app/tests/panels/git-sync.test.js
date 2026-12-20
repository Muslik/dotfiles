import { describe, expect, test } from "vitest";
import { barAction, parseStatus, stagedCount, syncCounts } from "../../mods/git-panel/git.js";

const status = (...lines) => parseStatus(lines.join("\0"));

describe("syncCounts", () => {
  test("its own remote branch: ahead and behind are git's counts", () => {
    const parsed = status("# branch.oid abc", "# branch.head fix", "# branch.upstream origin/fix", "# branch.ab +36 -2");

    expect(parsed.own).toBe(true);
    expect(syncCounts(parsed, 5)).toEqual({ ahead: 36, behind: 2 });
  });

  test("made from origin/main: ahead is its commits on no remote, behind is what main got", () => {
    const parsed = status("# branch.oid abc", "# branch.head fix", "# branch.upstream origin/main", "# branch.ab +4 -7");

    expect(parsed.own).toBe(false);
    expect(syncCounts(parsed, 4)).toEqual({ ahead: 4, behind: 7 });
  });

  test("no upstream: nothing to pull, unpushed commits to push", () => {
    const parsed = status("# branch.oid abc", "# branch.head new");

    expect(syncCounts(parsed, 3)).toEqual({ ahead: 3, behind: 0 });
  });

  test("before the first look: nothing", () => {
    expect(syncCounts(null, 3)).toEqual({ ahead: 0, behind: 0 });
  });
});

describe("staged files", () => {
  test("fully or partly staged files count, untracked, unstaged and conflicted don't", () => {
    const parsed = status(
      "1 M. N... 100644 100644 100644 a b staged.js",
      "1 MM N... 100644 100644 100644 a b part.js",
      "1 .M N... 100644 100644 100644 a b loose.js",
      "? new.txt",
      "u UU N... 100644 100644 100644 100644 a b c both.js",
    );

    expect(parsed.files.map((file) => [file.path, file.check])).toEqual([
      ["staged.js", 1],
      ["part.js", 2],
      ["loose.js", 0],
      ["new.txt", 0],
      ["both.js", 0],
    ]);
    expect(stagedCount(parsed.files)).toBe(2);
  });
});

describe("barAction", () => {
  test("commits what is staged, with push quiet beside it", () => {
    expect(barAction({ staged: 4, ahead: 2, behind: 1 })).toEqual({ main: "commit", quiet: "push" });
  });

  test("commits what is staged, with nothing beside it when there is nothing to push", () => {
    expect(barAction({ staged: 4 })).toEqual({ main: "commit", quiet: null });
  });

  test("pulls before pushing", () => {
    expect(barAction({ ahead: 3, behind: 2 })).toEqual({ main: "pull", quiet: null });
  });

  test("pushes when only ahead", () => {
    expect(barAction({ ahead: 3 })).toEqual({ main: "push", quiet: null });
  });

  test("has no action when there is nothing to do", () => {
    expect(barAction({})).toEqual({ main: null, quiet: null });
  });
});
