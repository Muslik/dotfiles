import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
// wt-review's agent-link.js with a herdr that does nothing: the prompt of an Ask in the Changes pane.
const dir = mkdtempSync(`${tmpdir()}/ask-`);
mkdirSync(`${dir}/node_modules/herdr`, { recursive: true });
writeFileSync(`${dir}/node_modules/herdr/package.json`, JSON.stringify({ name: "herdr", type: "module", main: "i.js" }));
writeFileSync(
  `${dir}/node_modules/herdr/i.js`,
  ["exec", "agents", "panes", "spaces", "readTextFile", "appHome", "run", "openOverlay", "notify", "shared", "setShared", "layout"]
    .map((n) => `export const ${n} = () => null;`)
    .join("\n"),
);
writeFileSync(`${dir}/package.json`, JSON.stringify({ type: "module" }));
for (const f of ["agent-link.js", "worktrees-git.js", "panels.js"])
  writeFileSync(`${dir}/${f}`, readFileSync(new URL(`../../mods/wt-review/${f}`, import.meta.url)));
const { askPrompt } = await import(`${dir}/agent-link.js`);

test("an Ask carries its line, the code around it and the thread so far; the last question is the one asked", () => {
  const c = { path: "src/a.js", line: 12, oldLine: null, snippet: ">   12  x()" };
  const p = askPrompt({ root: "/r", c, thread: [{ question: "why x?", answer: "because" }, { question: "and y?" }] });
  assert.match(p, /About: src\/a\.js:12/);
  assert.match(p, />   12  x\(\)/);
  assert.match(p, /Q: why x\?\nA: because/);
  assert.match(p, /Question: and y\?$/m);
  assert.doesNotMatch(p, /Q: and y/);
});
test("a first question has no earlier thread; a removed line and a general question say so", () => {
  assert.doesNotMatch(askPrompt({ root: "/r", c: { path: "a", line: 3, oldLine: 5 }, thread: [{ question: "q" }] }), /Earlier in this thread/);
  assert.match(askPrompt({ root: "/r", c: { path: "a", line: 3, oldLine: 5 }, thread: [{ question: "q" }] }), /removed line, 5 in the old version/);
  assert.match(askPrompt({ root: "/r", c: { path: null }, thread: [{ question: "q" }] }), /About: the change as a whole/);
});
