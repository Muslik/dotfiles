import { test } from "node:test"; import assert from "node:assert/strict"; import { readFileSync, mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os";
const dir = mkdtempSync(`${tmpdir()}/rd-`);
writeFileSync(`${dir}/r.mjs`, readFileSync(new URL("../../mods/agent-history/reader.js", import.meta.url), "utf8").replace(/^import .*$/gm, ""));
const { sections, lineDiff } = await import(`${dir}/r.mjs`);

test("sections cut at headings outside code fences and keep source offsets", () => {
  const md = "# Plan\nintro\n```\n# not a heading\n```\n## Build\n- step\n";
  const parts = sections(md);
  assert.deepEqual(parts.map((p) => [p.heading, p.level]), [["Plan", 1], ["Build", 2]]);
  assert.equal(parts.map((p) => p.text).join(""), md);
  assert.equal(md.slice(parts[1].start).startsWith("## Build"), true);
});

test("lineDiff marks added and removed lines", () => {
  assert.deepEqual(lineDiff("a\nb\nc", "a\nx\nc"), [
    { kind: "same", text: "a" }, { kind: "del", text: "b" }, { kind: "add", text: "x" }, { kind: "same", text: "c" }]);
});
