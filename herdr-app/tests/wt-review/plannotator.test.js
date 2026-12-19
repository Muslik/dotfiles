import { test } from "node:test"; import assert from "node:assert/strict"; import { readFileSync, mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { execFileSync } from "node:child_process";
const dir = mkdtempSync(`${tmpdir()}/wtp-`);
writeFileSync(`${dir}/p.mjs`, readFileSync(new URL("../../mods/wt-review/plannotator.js", import.meta.url), "utf8").replace(/^import .*$/gm, ""));
const { annotations } = await import(`${dir}/p.mjs`);
const script = new URL("../../mods/wt-review/feedback-review.ts", import.meta.url).pathname;

test("wt-review comments read as Plannotator's code review feedback", () => {
  const list = annotations([
    { id: "a", kind: "fix", path: "src/a.js", line: 12, text: "Handle null " },
    { id: "b", kind: "fix", path: "src/a.js", line: null, oldLine: 7, text: "Why removed?" },
    { id: "c", kind: "ask", path: null, text: "Tests?" }]);
  const out = execFileSync("bun", [script, JSON.stringify(list)], { encoding: "utf8" });
  assert.match(out, /^# Code Review Feedback\n/);
  assert.match(out, /## Global comments\n\nTests\?/);
  assert.match(out, /### Line 12 \(new\)\nHandle null\n/);
  assert.match(out, /### Line 7 \(old\)\nWhy removed\?/);
});
