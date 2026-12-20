import { exec, agents, panes } from "herdr";
import { inside } from "./lib/worktrees/worktrees-git.js";

// Programs that queue a message typed while they work; a blocked one shows a dialog that typing could answer.
const QUEUES = new Set(["claude-code", "codex"]);
export const takesMessage = (a) => a.status !== "blocked" && (a.status !== "working" || QUEUES.has(a.app));

// The agent working in a checkout, the focused one first.
export function agentIn(root) {
  if (!root) return null;
  const cwd = new Map(panes().map((p) => [p.pane, p.cwd]));
  return agents().filter((a) => inside(cwd.get(a.pane), root)).sort((a, b) => Number(b.focused) - Number(a.focused))[0] ?? null;
}

// Sends text to the checkout's agent. "sent" | "copied: no agent" | "copied: waiting" (the clipboard has it then).
export async function sendToAgent(root, text, cx) {
  const agent = agentIn(root);
  if (!agent || !takesMessage(agent)) {
    cx.write_to_clipboard(text);
    return agent ? "waiting" : "none";
  }
  const r = await exec("hc", ["send", agent.address, text], { timeout: 60000 }).catch((err) => ({ code: 1, stderr: String(err?.message ?? err) }));
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || "hc send failed").trim());
  return "sent";
}

export const sentNote = (how, what) => how === "sent" ? { title: `Sent ${what} to the agent` }
  : { title: `Copied ${what}`, body: how === "waiting" ? "The agent here is waiting for an answer: paste it yourself" : "No agent works in this checkout" };
