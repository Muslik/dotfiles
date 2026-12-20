import { test, expect } from "vitest";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const dir = mkdtempSync(`${tmpdir()}/rd-`);
writeFileSync(`${dir}/r.mjs`, readFileSync(new URL("../../mods/agent-history/reader.js", import.meta.url), "utf8").replace(/^import .*$/gm, ""));
const { lineDiff } = await import(`${dir}/r.mjs`);
const { blocks, blockLabel } = await import(new URL("../../mods/agent-history/blocks.js", import.meta.url));

test("blocks keep source offsets and cut what Plannotator annotates", () => {
  const md =
    "# Plan\n\nintro line\nsecond\n\n```\n# not a heading\n```\n\n- one\n  - nested\n- two\n\n1. first\n\n   more of first\n2. second\n\n| a | b |\n|---|---|\n\n> quote\n\n![shot](img/a.png)\n\n---\n";
  const bs = blocks(md);
  for (const b of bs) expect(md.slice(b.start, b.end)).toBe(b.text);
  expect(bs.map((b) => b.kind)).toEqual(["heading", "paragraph", "code", "item", "item", "item", "item", "table", "quote", "image", "rule"]);
  expect(bs[3].text).toBe("- one\n  - nested");
  expect(bs[5].text).toBe("1. first\n\n   more of first");
  expect(bs[9].image).toEqual({ alt: "shot", src: "img/a.png" });
  expect(bs[0].heading).toBe("Plan");
});

test("a longer fence holds shorter ones", () => {
  const md = "````md\n```\ninner\n```\n````\n\nafter";
  expect(blocks(md).map((b) => b.kind)).toEqual(["code", "paragraph"]);
});

test("blockLabel names a block for Pinpoint", () => {
  expect(blockLabel(blocks("- Хук `PermissionRequest` срабатывает на всё")[0], 20)).toBe("list item: “Хук PermissionReque…”");
});

test("lineDiff marks added and removed lines", () => {
  expect(lineDiff("a\nb\nc", "a\nx\nc")).toEqual([
    { kind: "same", text: "a" },
    { kind: "del", text: "b" },
    { kind: "add", text: "x" },
    { kind: "same", text: "c" },
  ]);
});
