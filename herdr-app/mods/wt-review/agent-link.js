import { exec, agents, panes, readTextFile, appHome } from "herdr";
import { inside, checkoutOf, worktreesOf } from "./lib/worktrees/worktrees-git.js";
import { gitSource } from "./lib/panels/panels.js";

// Talking to the coding agent of a worktree: one message with every comment, its REVIEW: reply line,
// and the read-only AI reviewer.

export const appName = (app) => (app === "claude-code" ? "claude" : app ?? "agent");
export const BUSY = new Set(["working", "blocked"]);
// Programs that queue a message typed while they work. Claude also counts as working while only a
// background shell runs. A blocked one shows a dialog, and typing could answer it: never then.
const QUEUES = new Set(["claude-code", "codex"]);
export const takesMessage = (a) => a.status !== "blocked" && (a.status !== "working" || QUEUES.has(a.app));

// Past sessions of this repository's checkouts, those that last worked in this one first.
export async function pastSessions(root) {
  const { main } = await checkoutOf(root);
  const others = [main, ...(await worktreesOf(main)).map((w) => w.path)].filter((p, i, all) => p !== root && all.indexOf(p) === i);
  const r = await exec("python3", [`${appHome()}/mods/wt-review/sessions.py`, root, ...others]);
  if (r.code !== 0) throw new Error(r.stderr.trim());
  return JSON.parse(r.stdout);
}

// Agents whose terminal works in the worktree, the one in use first, also while the sidebar has the keyboard.
export function agentsIn(root) {
  const cwd = new Map(panes().map((p) => [p.pane, p.cwd]));
  const used = gitSource()?.pane;
  return agents().filter((a) => inside(cwd.get(a.pane), root)).sort((a, b) => Number(b.pane === used) - Number(a.pane === used));
}

const where = (c) => (!c.path ? "общий комментарий" : `${c.path}${c.line ? `:${c.line}` : ""}${c.oldLine ? ` (у удалённой строки ${c.oldLine})` : ""}`);

function item(c) {
  const head = `#${c.n} ${where(c)}${c.sends > 0 ? " — повторно: в прошлый раз не исправлено" : ""}`;
  const code = c.snippet ? `\n\`\`\`\n${c.snippet}\n\`\`\`` : "";
  const re = c.parent ? `\n(продолжение вопроса #${c.parent})` : "";
  return `${head}${code}${re}\n${c.text.trim()}`;
}

export function message(list, branch) {
  const fixes = list.filter((c) => c.kind !== "ask"), asks = list.filter((c) => c.kind === "ask");
  const order = (xs) => [...xs.filter((c) => c.path), ...xs.filter((c) => !c.path)];
  const parts = [`Ревью изменений${branch ? ` в ветке ${branch}` : ""}. Номера — для ответа.`];
  if (fixes.length) parts.push(`## Исправь\n\n${order(fixes).map(item).join("\n\n")}`);
  if (asks.length) parts.push(`## Ответь (код не меняй)\n\n${order(asks).map(item).join("\n\n")}`);
  const kinds = [fixes.length && "#<n> fixed; #<n> not fixed — <почему>", asks.length && "#<n> answer: <ответ>"].filter(Boolean).join("; ");
  parts.push(`Когда закончишь, последней строкой ответа напиши итог по каждому номеру, одной строкой:\nREVIEW: ${kinds}`);
  return parts.join("\n\n");
}

// The last "REVIEW: #1 fixed; #2 not fixed — …" block on the agent's screen, wrapped lines joined.
export function lastReviewBlock(screen) {
  const lines = screen.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const at = lines[i].search(/REVIEW:\s*#\d/);
    if (at < 0) continue;
    const parts = [lines[i].slice(at)];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j];
      if (!next.trim() || /^\s*[╭╰│─>❯⏺✻·*]/.test(next) || !/^\s/.test(next)) break;
      parts.push(next.trim());
    }
    return parts.join(" ").replace(/\s+/g, " ").trim();
  }
  return null;
}

// { n: { verdict: "fixed" | "not fixed" | "answer", text } } from a REVIEW block.
export function parseReview(block) {
  const out = {};
  const body = block.replace(/^REVIEW:\s*/, "");
  const marks = [...body.matchAll(/(?:^|[;,]\s*|\s)#(\d+)\b/g)];
  marks.forEach((m, i) => {
    const end = i + 1 < marks.length ? marks[i + 1].index : body.length;
    const rest = body.slice(m.index + m[0].length, end).replace(/^[\s:.\-—–]+/, "").replace(/[;,\s]+$/, "");
    const v = /^(not fixed|not-fixed|unfixed|fixed|answer|done)\b[\s:—–-]*(.*)$/is.exec(rest);
    const verdict = !v ? "answer" : /^not|^unfixed/i.test(v[1]) ? "not fixed" : /^answer/i.test(v[1]) ? "answer" : "fixed";
    out[m[1]] = { verdict, text: (v ? v[2] : rest).trim() };
  });
  return out;
}

export async function readScreen(terminal) {
  const r = await exec("hc", ["read", terminal, "--lines", "200"]).catch(() => null);
  return r?.code === 0 ? r.stdout : null;
}

export async function send(terminal, text) {
  const r = await exec("hc", ["send", terminal, text], { timeout: 60000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "hc send failed").trim());
}

// ---- AI reviewer

export async function projectRules(root) {
  const read = (name) => readTextFile(`${root}/${name}`).catch(() => null);
  const files = [];
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    const text = await read(name);
    if (text?.trim()) files.push(`### ${name}\n${text.slice(0, 30000)}`);
  }
  return files.join("\n\n");
}

export function reviewPrompt({ root, scope, rules, diff, focus }) {
  const cut = diff.length > 250000;
  return [
    `You are a code reviewer. Review ONLY the changes in the diff below: the working tree of ${root}, ${scope}.`,
    "You may read files in the repository for context. Do not change anything and do not run commands that write.",
    rules ? `Project rules:\n\n${rules}` : "",
    focus ? `What the person asks of this review:\n\n${focus}` : "",
    "Answer with ONLY a JSON array and nothing else:",
    '[{"path": "<file path as in the diff>", "line": <line number in the NEW version>, "severity": "blocker" | "major" | "minor" | "nit", "kind": "fix" | "ask", "text": "<what is wrong and how to fix it, in Russian, short>"}]',
    "kind \"ask\" is a question to the author instead of a change. Return [] if nothing is worth saying. Only real problems: bugs, broken project rules, missing tests, risky changes.",
    `DIFF${cut ? " (truncated)" : ""}:\n${cut ? diff.slice(0, 250000) : diff}`,
  ].filter(Boolean).join("\n\n");
}

// Suggestions from whatever the reviewer printed: a JSON array, fenced or not, or loose objects.
export function parseSuggestions(output) {
  const text = String(output ?? "").replace(/```(?:json)?/gi, "");
  let list = null;
  const start = text.indexOf("["), end = text.lastIndexOf("]");
  if (start >= 0 && end > start) {
    try { list = JSON.parse(text.slice(start, end + 1)); } catch { list = null; }
  }
  if (!Array.isArray(list)) {
    list = [...text.matchAll(/\{[^{}]*\}/g)].map((m) => { try { return JSON.parse(m[0]); } catch { return null; } }).filter(Boolean);
  }
  const SEVERITY = ["blocker", "major", "minor", "nit"];
  return list.filter((x) => x && typeof x.text === "string" && x.text.trim()).map((x) => ({
    path: typeof x.path === "string" && x.path.trim() ? x.path.trim().replace(/^[ab]\//, "") : null,
    line: Number.isFinite(Number(x.line)) && Number(x.line) > 0 ? Math.round(Number(x.line)) : null,
    severity: SEVERITY.includes(String(x.severity).toLowerCase()) ? String(x.severity).toLowerCase() : "minor",
    kind: x.kind === "ask" ? "ask" : "fix",
    text: x.text.trim(),
  }));
}

export async function runReviewer(root, argv, prompt) {
  const r = await exec("sh", ["-c", 'p="$1"; shift; printf "%s" "$p" | "$@"', "sh", prompt, ...argv], { cwd: root, timeout: 600000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `${argv[0]} exited with ${r.code}`).trim().split("\n").slice(-4).join("\n"));
  return parseSuggestions(r.stdout);
}

// ---- Ask: a question about a line, answered at once by the read-only reviewer (as Plannotator's Ask AI), not by the
// agent at work. The thread so far goes with each follow-up.

export function askPrompt({ root, c, thread }) {
  const at = !c.path ? "the change as a whole" : `${c.path}${c.line ? `:${c.line}` : ""}${c.oldLine ? ` (a removed line, ${c.oldLine} in the old version)` : ""}`;
  const before = thread.slice(0, -1).map((q) => `Q: ${q.question}\nA: ${q.answer ?? q.error ?? ""}`).join("\n\n");
  return [
    `You answer a question asked while reviewing the uncommitted changes in ${root}. Read files and run read-only git commands for context; change nothing.`,
    `About: ${at}`,
    c.snippet ? `Code around it (> marks the line):\n\`\`\`\n${c.snippet}\n\`\`\`` : "",
    before ? `Earlier in this thread:\n\n${before}` : "",
    `Question: ${thread.at(-1).question}`,
    "Answer briefly, in Markdown, in the language of the question.",
  ].filter(Boolean).join("\n\n");
}

export async function runAsk(root, argv, prompt) {
  const r = await exec("sh", ["-c", 'p="$1"; shift; printf "%s" "$p" | "$@"', "sh", prompt, ...argv], { cwd: root, timeout: 180000 });
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `${argv[0]} exited with ${r.code}`).trim().split("\n").slice(-4).join("\n"));
  return r.stdout.trim() || "(no answer)";
}
