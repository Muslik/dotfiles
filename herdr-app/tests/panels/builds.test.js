import { test, expect } from "vitest";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const dir = mkdtempSync(`${tmpdir()}/bd-`);
writeFileSync(`${dir}/b.mjs`, readFileSync(new URL("../../mods/bitbucket-pr/builds.js", import.meta.url)));
const { buildBase, rootStage, parseFailures, fixMessage, commitState, buildNews } = await import(`${dir}/b.mjs`);

test("a build's own address from Bitbucket's link to it", () => {
  expect(buildBase("https://build.twiket.com/job/front-avia/job/AVIA-1-x/35/display/redirect")).toBe(
    "https://build.twiket.com/job/front-avia/job/AVIA-1-x/35/",
  );
  expect(buildBase("https://jenkins.twiket.com/job/QA/job/autoCodeReview/36279/")).toBe("https://jenkins.twiket.com/job/QA/job/autoCodeReview/36279/");
  expect(buildBase("https://build.twiket.com/job/front-avia/")).toBe(null);
});

test("the stage it broke in, not those a parallel branch stopped", () => {
  const stages = [
    { id: "19", name: "Install", status: "SUCCESS" },
    { id: "58", name: "Typecheck", status: "ABORTED", error: { message: "Failed in branch Unit tests" } },
    { id: "62", name: "Lint", status: "FAILED", error: { message: "Failed in branch Unit tests" } },
    { id: "66", name: "Unit tests", status: "FAILED", durationMillis: 42272, error: { message: "script returned exit code 1" } },
    { id: "119", name: "Size limit", status: "FAILED", error: { message: "script returned exit code 1" } },
  ];
  expect(rootStage({ stages })).toEqual({ id: "66", name: "Unit tests", ms: 42272, message: "script returned exit code 1" });
  expect(rootStage({ stages: stages.slice(0, 1) })).toBe(null);
});

const JEST = `PASS unit src/a.test.ts
A worker process has failed to exit gracefully
Summary of all failing tests
FAIL src/app/services/sentry/__tests__/initSentry.test.ts (18.876 s)
  ● initSentry › зависший чанк держит старт не дольше 2 с

    thrown: "Exceeded timeout of 5000 ms for a test.
    \u001b[0m \u001b[90m 142 |\u001b[39m   })
      at it (src/app/services/sentry/__tests__/initSentry.test.ts:144:3)
FAIL unit src/b.test.tsx
  ● B › renders &gt; 0

Test Suites: 2 failed, 190 passed, 192 total
Tests:       2 failed, 1690 passed, 1692 total
[ELIFECYCLE] Command failed with exit code 1.`;

test("failed tests out of Jest's summary", () => {
  const f = parseFailures(JEST);
  expect(f.tests).toEqual([
    { file: "src/app/services/sentry/__tests__/initSentry.test.ts", name: "initSentry › зависший чанк держит старт не дольше 2 с" },
    { file: "src/b.test.tsx", name: "B › renders > 0" },
  ]);
  expect(f.total).toBe("2 failed, 1690 passed, 1692 total");
  expect(f.tail.at(-1)).toBe("[ELIFECYCLE] Command failed with exit code 1.");
});

test("no tests in the log: its end", () => {
  const f = parseFailures("<b>step</b>\n\nERROR: size limit exceeded\n   \nscript returned exit code 1");
  expect([f.tests, f.total, f.tail]).toEqual([[], null, ["step", "ERROR: size limit exceeded", "script returned exit code 1"]]);
});

test("the agent gets the build, the stage and what failed", () => {
  const text = fixMessage({ key: "AVIA-1", branch: "AVIA-1-x", url: "https://b/35/", stage: { name: "Unit tests" }, failure: parseFailures(JEST) });
  expect(text).toMatch(
    /^Сборка AVIA-1-x \(AVIA-1\) упала на стадии «Unit tests»\.\nБилд: https:\/\/b\/35\/\nУпали тесты \(2 failed, 1690 passed, 1692 total\):\n- src\/app\/services\/sentry\/__tests__\/initSentry\.test\.ts › initSentry/,
  );
  expect(fixMessage({ branch: "b", url: "u", stage: { name: "Size" }, failure: parseFailures("ERROR: big") })).toMatch(
    /Конец лога стадии:\n```\nERROR: big\n```/,
  );
});

test("one state for a commit's builds, the AI reviewer left out", () => {
  const b = (name, state) => ({ name, state, url: `u/${name}` });
  expect(commitState([b("front-avia » x #3", "SUCCESSFUL"), b("front-avia-container » x", "FAILED")]).state).toBe("FAILED");
  expect(commitState([b("a", "SUCCESSFUL"), b("b", "INPROGRESS")]).state).toBe("INPROGRESS");
  expect(commitState([b("a", "SUCCESSFUL"), b("AI Code Review v4", "FAILED")])).toEqual({ state: "SUCCESSFUL", name: "a", url: "u/a" });
  expect(commitState([b("AI Code Review v4", "SUCCESSFUL")])).toBe(null);
});

test("a toast for each commit's result once, none at the first look", () => {
  const s = (sha, state) => ({ sha, state });
  let r = buildNews({}, { 842: s("a", "SUCCESSFUL"), 911: s("b", "INPROGRESS") }, true);
  expect(r.news).toEqual([]);
  r = buildNews(r.told, { 842: s("a", "SUCCESSFUL"), 911: s("b", "FAILED") }, false);
  expect(r.news.map((n) => [n.pr, n.state])).toEqual([["911", "FAILED"]]);
  r = buildNews(r.told, { 842: s("c", "INPROGRESS"), 911: s("b", "FAILED") }, false);
  expect(r.news).toEqual([]);
  r = buildNews(r.told, { 842: s("c", "SUCCESSFUL"), 911: s("b", "FAILED"), 277: s("d", "SUCCESSFUL") }, false);
  expect(r.news.map((n) => [n.pr, n.state]).sort()).toEqual([
    ["277", "SUCCESSFUL"],
    ["842", "SUCCESSFUL"],
  ]);
});
