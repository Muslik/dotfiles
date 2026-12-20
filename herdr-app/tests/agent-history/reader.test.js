import { test } from "vitest";
import assert from "node:assert/strict";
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
  for (const b of bs) assert.equal(md.slice(b.start, b.end), b.text);
  assert.deepEqual(
    bs.map((b) => b.kind),
    ["heading", "paragraph", "code", "item", "item", "item", "item", "table", "quote", "image", "rule"],
  );
  assert.equal(bs[3].text, "- one\n  - nested");
  assert.equal(bs[5].text, "1. first\n\n   more of first");
  assert.deepEqual(bs[9].image, { alt: "shot", src: "img/a.png" });
  assert.equal(bs[0].heading, "Plan");
});

test("a longer fence holds shorter ones", () => {
  const md = "````md\n```\ninner\n```\n````\n\nafter";
  assert.deepEqual(
    blocks(md).map((b) => b.kind),
    ["code", "paragraph"],
  );
});

test("blockLabel names a block for Pinpoint", () => {
  assert.equal(blockLabel(blocks("- Хук `PermissionRequest` срабатывает на всё")[0], 20), "list item: “Хук PermissionReque…”");
});

test("lineDiff marks added and removed lines", () => {
  assert.deepEqual(lineDiff("a\nb\nc", "a\nx\nc"), [
    { kind: "same", text: "a" },
    { kind: "del", text: "b" },
    { kind: "add", text: "x" },
    { kind: "same", text: "c" },
  ]);
});
