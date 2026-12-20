import { describe, expect, test } from "vitest";
import { buildBase, buildNews, commitState, fixMessage, parseFailures, rootStage } from "../../mods/bitbucket-pr/builds.js";

const JEST_LOG = `PASS unit src/a.test.ts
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

describe("buildBase", () => {
  test("takes a build's own address from Bitbucket's link to it", () => {
    expect(buildBase("https://build.twiket.com/job/front-avia/job/AVIA-1-x/35/display/redirect")).toBe(
      "https://build.twiket.com/job/front-avia/job/AVIA-1-x/35/",
    );
  });

  test("keeps an address that is already a build's", () => {
    expect(buildBase("https://jenkins.twiket.com/job/QA/job/autoCodeReview/36279/")).toBe("https://jenkins.twiket.com/job/QA/job/autoCodeReview/36279/");
  });

  test("a link to a job without a build has no base", () => {
    expect(buildBase("https://build.twiket.com/job/front-avia/")).toBeNull();
  });
});

describe("rootStage", () => {
  const stages = [
    { id: "19", name: "Install", status: "SUCCESS" },
    { id: "58", name: "Typecheck", status: "ABORTED", error: { message: "Failed in branch Unit tests" } },
    { id: "62", name: "Lint", status: "FAILED", error: { message: "Failed in branch Unit tests" } },
    { id: "66", name: "Unit tests", status: "FAILED", durationMillis: 42272, error: { message: "script returned exit code 1" } },
    { id: "119", name: "Size limit", status: "FAILED", error: { message: "script returned exit code 1" } },
  ];

  test("is the stage it broke in, not those a parallel branch stopped", () => {
    expect(rootStage({ stages })).toEqual({ id: "66", name: "Unit tests", ms: 42272, message: "script returned exit code 1" });
  });

  test("is null when nothing failed", () => {
    expect(rootStage({ stages: stages.slice(0, 1) })).toBeNull();
  });
});

describe("parseFailures", () => {
  test("takes failed tests out of Jest's summary", () => {
    const failures = parseFailures(JEST_LOG);

    expect(failures.tests).toEqual([
      { file: "src/app/services/sentry/__tests__/initSentry.test.ts", name: "initSentry › зависший чанк держит старт не дольше 2 с" },
      { file: "src/b.test.tsx", name: "B › renders > 0" },
    ]);
    expect(failures.total).toBe("2 failed, 1690 passed, 1692 total");
    expect(failures.tail.at(-1)).toBe("[ELIFECYCLE] Command failed with exit code 1.");
  });

  test("with no tests in the log, keeps its end", () => {
    const failures = parseFailures("<b>step</b>\n\nERROR: size limit exceeded\n   \nscript returned exit code 1");

    expect(failures.tests).toEqual([]);
    expect(failures.total).toBeNull();
    expect(failures.tail).toEqual(["step", "ERROR: size limit exceeded", "script returned exit code 1"]);
  });
});

describe("fixMessage", () => {
  test("gives the agent the build, the stage and what failed", () => {
    const text = fixMessage({ key: "AVIA-1", branch: "AVIA-1-x", url: "https://b/35/", stage: { name: "Unit tests" }, failure: parseFailures(JEST_LOG) });

    expect(text).toMatch(
      /^Сборка AVIA-1-x \(AVIA-1\) упала на стадии «Unit tests»\.\nБилд: https:\/\/b\/35\/\nУпали тесты \(2 failed, 1690 passed, 1692 total\):\n- src\/app\/services\/sentry\/__tests__\/initSentry\.test\.ts › initSentry/,
    );
  });

  test("without failed tests, gives the end of the stage's log", () => {
    const text = fixMessage({ branch: "b", url: "u", stage: { name: "Size" }, failure: parseFailures("ERROR: big") });

    expect(text).toMatch(/Конец лога стадии:\n```\nERROR: big\n```/);
  });
});

describe("commitState", () => {
  const build = (name, state) => ({ name, state, url: `u/${name}` });

  test("is failed when any build failed", () => {
    const builds = [build("front-avia » x #3", "SUCCESSFUL"), build("front-avia-container » x", "FAILED")];

    expect(commitState(builds).state).toBe("FAILED");
  });

  test("is in progress when a build is still running", () => {
    expect(commitState([build("a", "SUCCESSFUL"), build("b", "INPROGRESS")]).state).toBe("INPROGRESS");
  });

  test("leaves the AI reviewer out", () => {
    expect(commitState([build("a", "SUCCESSFUL"), build("AI Code Review v4", "FAILED")])).toEqual({ state: "SUCCESSFUL", name: "a", url: "u/a" });
  });

  test("is null when only the AI reviewer built", () => {
    expect(commitState([build("AI Code Review v4", "SUCCESSFUL")])).toBeNull();
  });
});

describe("buildNews", () => {
  const commit = (sha, state) => ({ sha, state });
  const toPrAndState = (news) => news.map((item) => [item.pr, item.state]);

  test("tells nothing at the first look", () => {
    const { news } = buildNews({}, { 842: commit("a", "SUCCESSFUL"), 911: commit("b", "INPROGRESS") }, true);

    expect(news).toEqual([]);
  });

  test("tells a commit's result once it is final", () => {
    const first = buildNews({}, { 842: commit("a", "SUCCESSFUL"), 911: commit("b", "INPROGRESS") }, true);

    const { news } = buildNews(first.told, { 842: commit("a", "SUCCESSFUL"), 911: commit("b", "FAILED") }, false);

    expect(toPrAndState(news)).toEqual([["911", "FAILED"]]);
  });

  test("tells nothing while a new commit is building", () => {
    const first = buildNews({}, { 842: commit("a", "SUCCESSFUL"), 911: commit("b", "INPROGRESS") }, true);
    const second = buildNews(first.told, { 842: commit("a", "SUCCESSFUL"), 911: commit("b", "FAILED") }, false);

    const { news } = buildNews(second.told, { 842: commit("c", "INPROGRESS"), 911: commit("b", "FAILED") }, false);

    expect(news).toEqual([]);
  });

  test("tells each new commit's result and a new pull request, but not a result already told", () => {
    const first = buildNews({}, { 842: commit("a", "SUCCESSFUL"), 911: commit("b", "INPROGRESS") }, true);
    const second = buildNews(first.told, { 842: commit("a", "SUCCESSFUL"), 911: commit("b", "FAILED") }, false);
    const third = buildNews(second.told, { 842: commit("c", "INPROGRESS"), 911: commit("b", "FAILED") }, false);

    const { news } = buildNews(third.told, { 842: commit("c", "SUCCESSFUL"), 911: commit("b", "FAILED"), 277: commit("d", "SUCCESSFUL") }, false);

    expect(toPrAndState(news).sort()).toEqual([
      ["277", "SUCCESSFUL"],
      ["842", "SUCCESSFUL"],
    ]);
  });
});
