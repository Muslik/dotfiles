import { describe, expect, test } from "vitest";
import { world } from "herdr";
import { git, parseStatus } from "../../lib/clients/git.js";

const STATUS = [
  "# branch.oid 1111111111111111111111111111111111111111",
  "# branch.head feature",
  "# branch.upstream origin/feature",
  "# branch.ab +2 -1",
  "1 .M N... 100644 100644 100644 aaa aaa src/a.js",
  "1 A. N... 000000 100644 100644 000 bbb src/new.js",
  "1 D. N... 100644 000000 000000 ccc 000 src/gone.js",
  "u UU N... 100644 100644 100644 100644 d1 d2 d3 src/both.js",
  "? notes/todo.md",
  "",
].join("\0");

describe("parseStatus", () => {
  const status = parseStatus(STATUS);

  test("reads the branch, its upstream and how far apart they are", () => {
    expect(status).toMatchObject({ branch: "feature", upstream: "origin/feature", ahead: 2, behind: 1, own: true });
  });

  test("names each file's change", () => {
    expect(status.files.map((f) => [f.path, f.type])).toEqual([
      ["src/a.js", "MODIFY"],
      ["src/new.js", "ADD"],
      ["src/gone.js", "DELETE"],
      ["src/both.js", "CONFLICT"],
      ["notes/todo.md", "ADD"],
    ]);
  });

  test("tells staged, unstaged and untracked apart", () => {
    const by = Object.fromEntries(status.files.map((f) => [f.path, f]));

    expect(by["src/a.js"].check).toBe(0);
    expect(by["src/new.js"].check).toBe(1);
    expect(by["notes/todo.md"].untracked).toBe(true);
    expect(by["src/both.js"].why).toBe("both changed");
  });

  test("a detached HEAD has no branch", () => {
    expect(parseStatus("# branch.head (detached)\0").branch).toBeNull();
  });
});

describe("git", () => {
  test("runs git in the given folder and returns what exec gives", async () => {
    world.terms = new Map();
    const r = await git(["--version"], { cwd: "/" });

    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^git version/);
  });
});
