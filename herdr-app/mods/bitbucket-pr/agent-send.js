import { agentIn, takesMessages, send } from "./lib/agents/providers.js";
import { gitSource } from "./lib/panels/panels.js";

/**
 * Sends text to the checkout's agent, else copies it (the clipboard has it then).
 * @param {string} root the checkout
 * @param {string} text
 * @param {import("gpui-kit").Context} cx
 * @returns {Promise<"sent" | "waiting" | "none">} sent, copied as the agent waits for an answer, or copied as no agent works there
 */
export async function sendToAgent(root, text, cx) {
  const agent = agentIn(root, { source: gitSource()?.pane });
  if (!agent || !takesMessages(agent)) {
    cx.write_to_clipboard(text);
    return agent ? "waiting" : "none";
  }
  await send(agent.address, text);
  return "sent";
}

/**
 * The toast after sendToAgent.
 * @param {"sent" | "waiting" | "none"} how what sendToAgent did
 * @param {string} what what was sent ("the review", …)
 * @returns {{ title: string, body?: string }}
 */
export const sentNote = (how, what) =>
  how === "sent"
    ? { title: `Sent ${what} to the agent` }
    : { title: `Copied ${what}`, body: how === "waiting" ? "The agent here is waiting for an answer: paste it yourself" : "No agent works in this checkout" };
