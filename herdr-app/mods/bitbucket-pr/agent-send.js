import { agentIn, takesMessages, send } from "./lib/agents/providers.js";
import { gitSource } from "./lib/panels/panels.js";

// Sends text to the checkout's agent. "sent" | "copied: no agent" | "copied: waiting" (the clipboard has it then).
export async function sendToAgent(root, text, cx) {
  const agent = agentIn(root, { source: gitSource()?.pane });
  if (!agent || !takesMessages(agent)) {
    cx.write_to_clipboard(text);
    return agent ? "waiting" : "none";
  }
  await send(agent.address, text);
  return "sent";
}

export const sentNote = (how, what) =>
  how === "sent"
    ? { title: `Sent ${what} to the agent` }
    : { title: `Copied ${what}`, body: how === "waiting" ? "The agent here is waiting for an answer: paste it yourself" : "No agent works in this checkout" };
