import { test } from "vitest";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const script = new URL("../../mods/agent-history/feedback.ts", import.meta.url).pathname;
const run = (input) => {
  const file = `${mkdtempSync(`${tmpdir()}/fb-`)}/in.json`;
  writeFileSync(file, JSON.stringify(input));
  return JSON.parse(execFileSync("bun", [script, file], { encoding: "utf8" }));
};

test("notes on the source become Plannotator's feedback, in document order with line labels", () => {
  const markdown = "# Plan\n\nIntro\n\n- step one\n- step two\n",
    at = markdown.indexOf("step two");
  const { feedback, annotations } = run({
    markdown,
    title: "Plan Feedback",
    subject: "plan",
    annotations: [
      { type: "COMMENT", text: "why?", originalText: "step two", start: at, end: at + 8 },
      { type: "DELETION", originalText: "Intro", start: 8, end: 13 },
      { type: "GLOBAL_COMMENT", text: "fine otherwise" },
    ],
  });
  assert.match(feedback, /^# Plan Feedback\n/);
  assert.match(feedback, /## 1\. General feedback about the plan\n> fine otherwise/);
  assert.match(feedback, /## 2\. \(line 3\) Remove this\n```\nIntro\n```/);
  assert.match(feedback, /## 3\. \(line 6\) Feedback on: "step two"\n> why\?/);
  assert.equal(annotations.length, 3);
});
