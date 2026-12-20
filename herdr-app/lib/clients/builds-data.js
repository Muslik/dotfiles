// @ts-check
// Why a Jenkins build failed, worked out of its pipeline description and the failed step's log, and what the
// Task tab says about builds. No UI and no Herdr here (tests/clients/builds-data.test.js).

/**
 * @typedef {{ id: string, name: string, status: string, durationMillis?: number, error?: { message?: string },
 *   [more: string]: any }} JenkinsStage a stage of Jenkins' wfapi/describe
 * @typedef {{ stages?: JenkinsStage[], [more: string]: any }} JenkinsDescribe Jenkins' wfapi/describe of a build
 * @typedef {{ id: string, name: string, ms: number, message: string }} FailedStage
 * @typedef {{ file: string, name: string }} FailedTest
 * @typedef {{ tests: FailedTest[], total: string | null, tail: string[] }} Failures
 * @typedef {{ name?: string, state?: string, url?: string, [more: string]: any }} CommitBuild a Bitbucket build status of a commit
 * @typedef {{ state: string, name: string, url: string }} CommitState
 * @typedef {{ sha?: string, state?: string | null, [more: string]: any }} PrBuild one PR's build state, as the watch keeps it
 */

/**
 * A build's base address, from any page of it; null when it isn't a build's.
 * https://build.twiket.com/job/a/job/b/35/display/redirect -> https://build.twiket.com/job/a/job/b/35/
 * @param {string | null | undefined} url
 * @returns {string | null}
 */
export function buildBase(url) {
  const m = /^(https?:\/\/[^?#]+?\/\d+)(?:\/|$)/.exec(url ?? "");
  return m ? `${m[1]}/` : null;
}

/**
 * The stage the build broke in: the first failed one, not those stopped because a parallel branch failed.
 * @param {JenkinsDescribe | null | undefined} describe
 * @returns {FailedStage | null}
 */
export function rootStage(describe) {
  const stages = describe?.stages ?? [];
  const failed = stages.filter((s) => s.status === "FAILED" || s.status === "UNSTABLE");
  const own = failed.find((s) => !/^Failed in branch/i.test(s.error?.message ?? "")) ?? failed[0];
  return own ? { id: own.id, name: own.name, ms: own.durationMillis ?? 0, message: own.error?.message ?? "" } : null;
}

/** @type {Record<string, string>} */
const ENTITIES = { "&gt;": ">", "&lt;": "<", "&amp;": "&", "&quot;": '"', "&#39;": "'" };
/**
 * Text without HTML tags, the entities Jenkins writes, or terminal colors.
 * @param {unknown} text
 * @returns {string}
 */
export const plain = (text) =>
  String(text ?? "")
    .replace(/<[^>]+>/g, "")
    .replace(/&(?:gt|lt|amp|quot|#39);/g, (e) => ENTITIES[e])
    .replace(/\u001b\[[0-9;]*m/g, "")
    .replace(/\[(?:\d+;)*\d*m/g, "");

/**
 * The failed tests, the summary line ("1 failed, 1690 passed, 1691 total") and the last lines of a step's log.
 * @param {string | null | undefined} log
 * @returns {Failures}
 */
export function parseFailures(log) {
  const lines = plain(log).split("\n");
  /** @type {FailedTest[]} */
  const tests = [];
  /** @type {string | null} */
  let file = null;
  const summary = lines.findIndex((l) => /Summary of all failing tests/.test(l));
  for (const l of summary >= 0 ? lines.slice(summary) : lines) {
    const f = /^\s*FAIL\s+(?:\S+\s+)?(\S+\.(?:[cm]?[jt]sx?))\b/.exec(l);
    if (f) {
      file = f[1];
      continue;
    }
    const vitest = /^\s*(?:FAIL|×|✗)\s+(\S+\.(?:[cm]?[jt]sx?))\s+>\s+(.+?)\s*(?:\d+ms)?$/.exec(l);
    if (vitest) {
      tests.push({ file: vitest[1], name: vitest[2].replace(/\s+>\s+/g, " › ") });
      continue;
    }
    const t = /^\s*●\s+(.+)$/.exec(l);
    if (t && file && !/^Console$/.test(t[1]) && !tests.some((x) => x.file === file && x.name === t[1].trim())) tests.push({ file, name: t[1].trim() });
  }
  const total =
    lines
      .map((l) => /^\s*Tests:\s+(.*\bfailed\b.*)$/.exec(l)?.[1])
      .filter(Boolean)
      .at(-1)
      ?.trim() ?? null;
  const tail = lines
    .map((l) => l.trimEnd())
    .filter((l) => l.trim() && !/^\s*\|?\s*$/.test(l))
    .slice(-12);
  return { tests, total, tail };
}

/** @param {number} ms @returns {string} */
const minutes = (ms) => (ms >= 60000 ? `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s` : `${Math.round(ms / 1000)}s`);
/** A duration as "3m 12s" or "45s". */
export const duration = minutes;

/**
 * One message for the checkout's agent: the build, where it broke and what to fix.
 * @param {{ key?: string | null, branch?: string | null, url: string, stage?: { name: string } | null, failure?: Failures | null }} build
 * @returns {string}
 */
export function fixMessage({ key, branch, url, stage, failure }) {
  const parts = [`Сборка ${branch ?? ""}${key ? ` (${key})` : ""} упала${stage ? ` на стадии «${stage.name}»` : ""}.`.replace("  ", " "), `Билд: ${url}`];
  if (failure?.tests.length) {
    parts.push(`Упали тесты${failure.total ? ` (${failure.total})` : ""}:`, ...failure.tests.map((t) => `- ${t.file} › ${t.name}`));
  } else if (failure?.tail.length) {
    parts.push("Конец лога стадии:", "```", ...failure.tail, "```");
  }
  parts.push("", "Разберись в причине, почини и запушь. Если причина не в коде ветки (инфраструктура, флак), скажи и ничего не меняй.");
  return parts.join("\n");
}

/**
 * The builds of one commit as one state: failed if any failed, running if any runs, passed when all passed.
 * The company's AI reviewer reports as a build too: it is not one. Null when there is no build.
 * @param {CommitBuild[] | null | undefined} builds
 * @returns {CommitState | null}
 */
export function commitState(builds) {
  const own = (builds ?? []).filter((b) => !/^AI Code Review/i.test(b.name ?? ""));
  if (!own.length) return null;
  const state = own.some((b) => b.state === "FAILED") ? "FAILED" : own.some((b) => b.state === "INPROGRESS") ? "INPROGRESS" : "SUCCESSFUL";
  const main = own.find((b) => b.state === state) ?? own[0];
  return { state, name: main.name, url: main.url };
}

/**
 * Toasts for builds that finished since the last look, each commit's result once; a PR seen for the first time
 * tells nothing. after: { [pr]: { sha, state, ... } }; told: { [pr]: "<sha>:<state>" } already said.
 * @template {PrBuild} B
 * @param {Record<string, string | null>} told
 * @param {Record<string, B>} after
 * @param {boolean} first the first look: nothing is news yet
 * @returns {{ news: (B & { pr: string })[], told: Record<string, string | null> }}
 */
export function buildNews(told, after, first) {
  /** @type {(B & { pr: string })[]} */
  const news = [],
    /** @type {Record<string, string | null>} */
    next = {};
  for (const [pr, now] of Object.entries(after)) {
    const mark = now?.state && now.state !== "INPROGRESS" ? `${now.sha}:${now.state}` : null;
    next[pr] = mark ?? told[pr] ?? null;
    if (mark && !first && pr in told && told[pr] !== mark) news.push({ pr, ...now });
    if (mark && !first && !(pr in told)) news.push({ pr, ...now });
  }
  return { news, told: next };
}
