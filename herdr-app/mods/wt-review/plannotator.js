import { exec, shared, appHome, panes, terminals } from "herdr";
import { inside } from "./worktrees-git.js";

// An agent that ran `plannotator review` waits for the answer from Plannotator, not in its terminal. The Inbox
// (agent-history) lists such reviews in shared "inbox.items"; this finds the one for a worktree and answers it.

const cwdOf = (terminal) => panes().find((p) => p.terminal === terminal)?.cwd ?? terminals().find((t) => t.address === terminal)?.cwd ?? null;

// The code review an agent working in root waits for, or null.
export function gateFor(root) {
  return (shared("inbox.items") ?? []).find((i) => i.kind === "review" && i.mode === "review" && i.port && inside(cwdOf(i.terminal), root)) ?? null;
}

// wt-review comments as Plannotator's CodeAnnotation.
export function annotations(list) {
  return list.map((c, n) => ({
    id: c.id ?? `wt-${n}`, type: c.kind === "ask" ? "concern" : "comment", text: c.text.trim(),
    ...(c.path
      ? { scope: "line", filePath: c.path, lineStart: c.line ?? c.oldLine ?? 1, lineEnd: c.line ?? c.oldLine ?? 1, side: c.line ? "new" : "old" }
      : { scope: "general", filePath: "", lineStart: 0, lineEnd: 0, side: "new" }),
  }));
}

async function feedbackOf(list) {
  const res = await exec("bun", [`${appHome()}/mods/wt-review/feedback-review.ts`, JSON.stringify(annotations(list))], { timeout: 20000 });
  if (res.code !== 0) throw new Error(res.stderr.trim().split("\n").at(-1) || `bun exited ${res.code}`);
  return res.stdout;
}

// Sends the comments (none: approves). Throws when Plannotator refuses or is gone.
export async function answer(gate, list) {
  const body = list.length ? { approved: false, feedback: await feedbackOf(list), annotations: annotations(list) } : { approved: true, feedback: "", annotations: [] };
  const res = await fetch(`http://127.0.0.1:${gate.port}/api/feedback`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out?.error ?? `Plannotator answered ${res.status}`);
}
