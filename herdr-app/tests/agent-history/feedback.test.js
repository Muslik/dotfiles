import { describe, test, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

const script = new URL("../../lib/clients/plannotator/feedback.ts", import.meta.url).pathname;

const exportFeedback = (input) => {
  const file = `${mkdtempSync(`${tmpdir()}/fb-`)}/in.json`;
  writeFileSync(file, JSON.stringify(input));
  return JSON.parse(execFileSync("bun", [script, file], { encoding: "utf8" }));
};

describe("feedback.ts", () => {
  test("notes on the source become Plannotator's feedback, in document order with line labels", () => {
    const markdown = "# Plan\n\nIntro\n\n- step one\n- step two\n";
    const stepTwo = markdown.indexOf("step two");

    const { feedback, annotations } = exportFeedback({
      markdown,
      title: "Plan Feedback",
      subject: "plan",
      annotations: [
        { type: "COMMENT", text: "why?", originalText: "step two", start: stepTwo, end: stepTwo + 8 },
        { type: "DELETION", originalText: "Intro", start: 8, end: 13 },
        { type: "GLOBAL_COMMENT", text: "fine otherwise" },
      ],
    });

    expect(feedback).toMatch(/^# Plan Feedback\n/);
    expect(feedback).toMatch(/## 1\. General feedback about the plan\n> fine otherwise/);
    expect(feedback).toMatch(/## 2\. \(line 3\) Remove this\n```\nIntro\n```/);
    expect(feedback).toMatch(/## 3\. \(line 6\) Feedback on: "step two"\n> why\?/);
    expect(annotations).toHaveLength(3);
  });
});
