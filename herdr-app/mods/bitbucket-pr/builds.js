// Why a Jenkins build failed, worked out of its pipeline description and the failed step's log, and what the
// Task tab says about builds. No UI and no Herdr here (tests/panels/builds.test.js).

// https://build.twiket.com/job/a/job/b/35/display/redirect -> https://build.twiket.com/job/a/job/b/35/
export function buildBase(url) {
  const m = /^(https?:\/\/[^?#]+?\/\d+)(?:\/|$)/.exec(url ?? "");
  return m ? `${m[1]}/` : null;
}

// The stage the build broke in: the first failed one, not those stopped because a parallel branch failed.
export function rootStage(describe) {
  const stages = describe?.stages ?? [];
  const failed = stages.filter((s) => s.status === "FAILED" || s.status === "UNSTABLE");
  const own = failed.find((s) => !/^Failed in branch/i.test(s.error?.message ?? "")) ?? failed[0];
  return own ? { id: own.id, name: own.name, ms: own.durationMillis ?? 0, message: own.error?.message ?? "" } : null;
}

const ENTITIES = { "&gt;": ">", "&lt;": "<", "&amp;": "&", "&quot;": '"', "&#39;": "'" };
export const plain = (text) => String(text ?? "").replace(/<[^>]+>/g, "").replace(/&(?:gt|lt|amp|quot|#39);/g, (e) => ENTITIES[e])
  .replace(/\u001b\[[0-9;]*m/g, "").replace(/\[(?:\d+;)*\d*m/g, "");

// { tests: [{ file, name }], total: "1 failed, 1690 passed, 1691 total" | null, tail: [lines] } from a step's log.
export function parseFailures(log) {
  const lines = plain(log).split("\n");
  const tests = [];
  let file = null;
  const summary = lines.findIndex((l) => /Summary of all failing tests/.test(l));
  for (const l of summary >= 0 ? lines.slice(summary) : lines) {
    const f = /^\s*FAIL\s+(?:\S+\s+)?(\S+\.(?:[cm]?[jt]sx?))\b/.exec(l);
    if (f) { file = f[1]; continue; }
    const vitest = /^\s*(?:FAIL|×|✗)\s+(\S+\.(?:[cm]?[jt]sx?))\s+>\s+(.+?)\s*(?:\d+ms)?$/.exec(l);
    if (vitest) { tests.push({ file: vitest[1], name: vitest[2].replace(/\s+>\s+/g, " › ") }); continue; }
    const t = /^\s*●\s+(.+)$/.exec(l);
    if (t && file && !/^Console$/.test(t[1]) && !tests.some((x) => x.file === file && x.name === t[1].trim())) tests.push({ file, name: t[1].trim() });
  }
  const total = lines.map((l) => /^\s*Tests:\s+(.*\bfailed\b.*)$/.exec(l)?.[1]).filter(Boolean).at(-1)?.trim() ?? null;
  const tail = lines.map((l) => l.trimEnd()).filter((l) => l.trim() && !/^\s*\|?\s*$/.test(l)).slice(-12);
  return { tests, total, tail };
}

const minutes = (ms) => ms >= 60000 ? `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s` : `${Math.round(ms / 1000)}s`;
export const duration = minutes;

// One message for the checkout's agent: the build, where it broke and what to fix.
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

// The builds of one commit as one state: failed if any failed, running if any runs, passed when all passed.
// The company's AI reviewer reports as a build too: it is not one.
export function commitState(builds) {
  const own = (builds ?? []).filter((b) => !/^AI Code Review/i.test(b.name ?? ""));
  if (!own.length) return null;
  const state = own.some((b) => b.state === "FAILED") ? "FAILED" : own.some((b) => b.state === "INPROGRESS") ? "INPROGRESS" : "SUCCESSFUL";
  const main = own.find((b) => b.state === state) ?? own[0];
  return { state, name: main.name, url: main.url };
}

// Toasts for builds that finished since the last look, each commit's result once; a PR seen for the first time
// tells nothing. before/after: { [pr]: { sha, state, ... } }; told: { [pr]: "<sha>:<state>" } already said.
export function buildNews(told, after, first) {
  const news = [], next = {};
  for (const [pr, now] of Object.entries(after)) {
    const mark = now?.state && now.state !== "INPROGRESS" ? `${now.sha}:${now.state}` : null;
    next[pr] = mark ?? told[pr] ?? null;
    if (mark && !first && pr in told && told[pr] !== mark) news.push({ pr, ...now });
    if (mark && !first && !(pr in told)) news.push({ pr, ...now });
  }
  return { news, told: next };
}

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
// Basic auth for "user:token" (UTF-8), with no btoa in the mod runtime.
export function basic(credentials) {
  const bytes = [...unescape(encodeURIComponent(credentials))].map((c) => c.charCodeAt(0));
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b = 0, c = 0] = bytes.slice(i, i + 3), n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? B64[n & 63] : "=");
  }
  return `Basic ${out}`;
}
