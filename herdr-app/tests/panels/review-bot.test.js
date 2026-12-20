import { describe, expect, test } from "vitest";
import { botState } from "../../mods/bitbucket-pr/review-bot.js";

const MINUTE = 60_000;
const now = 1000 * MINUTE;

const buildRun = (minutesAgo, overrides = {}) => ({ timestamp: now - minutesAgo * MINUTE, building: false, result: "SUCCESS", url: "u", ...overrides });

const stateOf = (data, started) => {
  const { label, busy } = botState({ data, started }, now);
  return { label, busy };
};

describe("botState", () => {
  test("is not run when there are no runs and no verdict", () => {
    expect(stateOf({ runs: [], pr: { verdict: null } })).toEqual({ label: "Not run", busy: false });
  });

  test("is starting right after it was started with no runs", () => {
    expect(stateOf({ runs: [] }, now - MINUTE)).toEqual({ label: "Starting", busy: true });
  });

  test("is starting when it was started after the last run", () => {
    expect(stateOf({ runs: [buildRun(90)] }, now - MINUTE)).toEqual({ label: "Starting", busy: true });
  });

  test("is running while a build is going", () => {
    expect(stateOf({ runs: [buildRun(1, { building: true })] }, now - MINUTE)).toEqual({ label: "Running", busy: true });
  });

  test("waits for the verdict when the last verdict is older than the last run", () => {
    const data = { runs: [buildRun(5)], pr: { verdict: "APPROVED", verdict_date: now - 90 * MINUTE } };

    expect(stateOf(data)).toEqual({ label: "Waiting for the verdict", busy: true });
  });

  test("is approved when the verdict came after the last run", () => {
    const data = { runs: [buildRun(9)], pr: { verdict: "APPROVED", verdict_date: now - MINUTE } };

    expect(stateOf(data)).toEqual({ label: "Approved", busy: false });
  });

  test("counts the comments of a reviewed pull request", () => {
    const data = { runs: [], pr: { verdict: "REVIEWED", verdict_date: 1, inline_warnings_after_summary: 2 } };

    expect(stateOf(data)).toEqual({ label: "2 comments", busy: false });
  });

  test("is failed when the last run failed", () => {
    expect(stateOf({ runs: [buildRun(9, { result: "FAILURE" })], pr: {} })).toEqual({ label: "Failed", busy: false });
  });

  test("has no verdict when a run finished long ago without one", () => {
    expect(stateOf({ runs: [buildRun(300)], pr: {} })).toEqual({ label: "No verdict", busy: false });
  });

  test("gives up on starting after ten minutes", () => {
    expect(stateOf({ runs: [] }, now - 11 * MINUTE)).toEqual({ label: "Not run", busy: false });
  });
});
