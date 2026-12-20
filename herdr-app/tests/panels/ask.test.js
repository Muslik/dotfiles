import { describe, expect, test } from "vitest";
import { askPrompt } from "../../mods/wt-review/agent-link.js";

describe("askPrompt", () => {
  test("carries the line asked about and the code around it", () => {
    const comment = { path: "src/a.js", line: 12, oldLine: null, snippet: ">   12  x()" };

    const prompt = askPrompt({ root: "/r", c: comment, thread: [{ question: "why x?" }] });

    expect(prompt).toMatch(/About: src\/a\.js:12/);
    expect(prompt).toContain(">   12  x()");
  });

  test("carries the thread so far and asks the last question", () => {
    const comment = { path: "src/a.js", line: 12, oldLine: null, snippet: ">   12  x()" };
    const thread = [{ question: "why x?", answer: "because" }, { question: "and y?" }];

    const prompt = askPrompt({ root: "/r", c: comment, thread });

    expect(prompt).toMatch(/Q: why x\?\nA: because/);
    expect(prompt).toMatch(/Question: and y\?$/m);
    expect(prompt).not.toMatch(/Q: and y/);
  });

  test("a first question has no earlier thread", () => {
    const prompt = askPrompt({ root: "/r", c: { path: "a", line: 3, oldLine: 5 }, thread: [{ question: "q" }] });

    expect(prompt).not.toMatch(/Earlier in this thread/);
  });

  test("a removed line says which line it was in the old version", () => {
    const prompt = askPrompt({ root: "/r", c: { path: "a", line: 3, oldLine: 5 }, thread: [{ question: "q" }] });

    expect(prompt).toMatch(/removed line, 5 in the old version/);
  });

  test("a general question is about the change as a whole", () => {
    const prompt = askPrompt({ root: "/r", c: { path: null }, thread: [{ question: "q" }] });

    expect(prompt).toMatch(/About: the change as a whole/);
  });
});
