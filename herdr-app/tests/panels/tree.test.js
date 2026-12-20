import { describe, expect, test } from "vitest";
import { DiffReview, fileTree } from "../../mods/bitbucket-pr/review-core.js";

describe("DiffReview.treeRows", () => {
  const files = ["src/a.js", "b.md"].map((path) => ({ path }));
  const review = { files, collapsed: new Set(), tree: fileTree(files), treeRows: DiffReview.prototype.treeRows };

  test("a filter that matches nothing leaves no rows", () => {
    expect(review.treeRows(new Set())).toHaveLength(0);
  });

  test("a filter that matches every file lists all of them", () => {
    const rows = review.treeRows(new Set(files.map((file) => file.path)));

    expect(rows.filter((row) => row.kind === "file")).toHaveLength(2);
  });

  test("a filter that matches one file lists just that file", () => {
    expect(review.treeRows(new Set(["b.md"]))).toHaveLength(1);
  });
});
