import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const dir = mkdtempSync(`${tmpdir()}/rb-`);
writeFileSync(
  `${dir}/b.mjs`,
  readFileSync(new URL("../../mods/bitbucket-pr/review-bot.js", import.meta.url), "utf8").replace(
    /^import .*herdr";$/m,
    "const exec = null, home = () => '/h', notify = null, window = null;",
  ),
);
const { botState } = await import(`${dir}/b.mjs`),
  M = 60_000,
  now = 1000 * M;
const run = (ago, more = {}) => ({ timestamp: now - ago * M, building: false, result: "SUCCESS", url: "u", ...more });
const say = (data, started) => {
  const s = botState({ data, started }, now);
  return [s.label, s.busy];
};
test("states of the bot", () => {
  assert.deepEqual(say({ runs: [], pr: { verdict: null } }), ["Not run", false]);
  assert.deepEqual(say({ runs: [] }, now - M), ["Starting", true]);
  assert.deepEqual(say({ runs: [run(90)] }, now - M), ["Starting", true]);
  assert.deepEqual(say({ runs: [run(1, { building: true })] }, now - M), ["Running", true]);
  assert.deepEqual(say({ runs: [run(5)], pr: { verdict: "APPROVED", verdict_date: now - 90 * M } }), ["Waiting for the verdict", true]);
  assert.deepEqual(say({ runs: [run(9)], pr: { verdict: "APPROVED", verdict_date: now - M } }), ["Approved", false]);
  assert.deepEqual(say({ runs: [], pr: { verdict: "REVIEWED", verdict_date: 1, inline_warnings_after_summary: 2 } }), ["2 comments", false]);
  assert.deepEqual(say({ runs: [run(9, { result: "FAILURE" })], pr: {} }), ["Failed", false]);
  assert.deepEqual(say({ runs: [run(300)], pr: {} }), ["No verdict", false]);
  assert.deepEqual(say({ runs: [] }, now - 11 * M), ["Not run", false]);
});
