import { describe, test, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { codeAnnotations } from "../../lib/clients/plannotator.js";

const script = new URL("../../lib/clients/plannotator/feedback-review.ts", import.meta.url).pathname;

describe("code review feedback for Plannotator", () => {
  test("wt-review comments read as Plannotator's code review feedback", () => {
    const list = codeAnnotations([
      { id: "a", kind: "fix", path: "src/a.js", line: 12, text: "Handle null " },
      { id: "b", kind: "fix", path: "src/a.js", line: 13, oldLine: 7, text: "Why removed?" },
      { id: "c", kind: "ask", path: null, text: "Tests?" },
    ]);

    const feedback = execFileSync("bun", [script, JSON.stringify(list)], { encoding: "utf8" });

    expect(feedback).toMatch(/^# Code Review Feedback\n/);
    expect(feedback).toMatch(/## Global comments\n\nTests\?/);
    expect(feedback).toMatch(/### Line 12 \(new\)\nHandle null\n/);
    expect(feedback).toMatch(/### Line 7 \(old\)\nWhy removed\?/);
  });
});
