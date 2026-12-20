import { describe, test, expect } from "vitest";
import { lineDiff } from "../../mods/agent-history/reader.js";
import { blocks, blockLabel } from "../../mods/agent-history/blocks.js";

describe("blocks", () => {
  const plan = [
    "# Plan",
    "",
    "intro line",
    "second",
    "",
    "```",
    "# not a heading",
    "```",
    "",
    "- one",
    "  - nested",
    "- two",
    "",
    "1. first",
    "",
    "   more of first",
    "2. second",
    "",
    "| a | b |",
    "|---|---|",
    "",
    "> quote",
    "",
    "![shot](img/a.png)",
    "",
    "---",
    "",
  ].join("\n");

  test("each block's offsets cut its own text out of the source", () => {
    for (const block of blocks(plan)) expect(plan.slice(block.start, block.end)).toBe(block.text);
  });

  test("splits the document as Plannotator annotates it", () => {
    const found = blocks(plan);

    expect(found.map((b) => b.kind)).toEqual(["heading", "paragraph", "code", "item", "item", "item", "item", "table", "quote", "image", "rule"]);
    expect(found[0].heading).toBe("Plan");
    expect(found[3].text).toBe("- one\n  - nested");
    expect(found[5].text).toBe("1. first\n\n   more of first");
    expect(found[9].image).toEqual({ alt: "shot", src: "img/a.png" });
  });

  test("a longer fence holds shorter ones", () => {
    expect(blocks("````md\n```\ninner\n```\n````\n\nafter").map((b) => b.kind)).toEqual(["code", "paragraph"]);
  });
});

describe("blockLabel", () => {
  test("names a block for Pinpoint, cut to the given length", () => {
    const [item] = blocks("- Хук `PermissionRequest` срабатывает на всё");

    expect(blockLabel(item, 20)).toBe("list item: “Хук PermissionReque…”");
  });
});

describe("lineDiff", () => {
  test("marks added and removed lines", () => {
    expect(lineDiff("a\nb\nc", "a\nx\nc")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "add", text: "x" },
      { kind: "same", text: "c" },
    ]);
  });
});
