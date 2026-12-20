import { setShared, shared } from "./lib/config/state.js";

// Ask AI, as Plannotator's AI tab does it: questions about a review (about a selection or the whole document) go to the
// review server's AI (its default, "Ask this session", is the agent that wrote the document). The thread of one review
// is shared "reader.thread"[review] = [{ id, question, scope?, answer?, error?, state: "asking" | "done" }], so the
// panel and the window show the same; the AI session id per review is shared "reader.ai".

export const THREAD = "reader.thread";
const SESSIONS = "reader.ai";
// Questions a copy is running, with when it took them: one taken longer ago than the time limit was lost with a closed
// copy, and another copy runs it again.
const running = (globalThis.readerRunning ??= new Map()), LIMIT = 190000;

export const thread = (review) => (shared(THREAD) ?? {})[review] ?? [];
const setThread = (review, list) => setShared(THREAD, { ...(shared(THREAD) ?? {}), [review]: list });
const patch = (review, id, change) => setThread(review, thread(review).map((q) => q.id === id ? { ...q, ...change } : q));

// Plannotator's own prompt for a question about selected text (useAIChat's buildDefaultPrompt).
const promptFor = (scope, question) => !scope ? question
  : `Re: selected text${scope.source ? `\nSource: ${scope.source}` : ""}\n\nSelected text:\n\`\`\`\n${scope.text}\n\`\`\`\n\n${question}`;

const errorOf = (body, status) => { try { return JSON.parse(body).error ?? `HTTP ${status}`; } catch { return body.trim().slice(0, 200) || `HTTP ${status}`; } };

// The provider the review server answers with, for the label under the AI tab: "Ask this session · Claude Code".
export async function provider(port) {
  const caps = await fetch(`http://127.0.0.1:${port}/api/ai/capabilities`).then((r) => r.ok ? r.json() : null).catch(() => null);
  if (!caps?.available) return null;
  const p = caps.providers?.find((x) => x.id === caps.defaultProvider) ?? caps.providers?.[0];
  return p?.label ?? p?.name ?? "AI";
}

async function query(r, scope, question) {
  const api = (path) => `http://127.0.0.1:${r.port}${path}`, post = (path, body) => fetch(api(path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const caps = await fetch(api("/api/ai/capabilities")).then((x) => x.ok ? x.json() : null).catch(() => null);
  if (!caps?.available) throw new Error("Plannotator's AI isn't available for this review");
  const session = async () => {
    const plan = await fetch(api("/api/plan"));
    if (!plan.ok) throw new Error(`The review answered ${plan.status}`);
    const doc = await plan.json();
    const context = r.mode === "plan" ? { mode: "plan-review", plan: { plan: doc.plan } } : { mode: "annotate", annotate: { content: doc.plan, filePath: r.target ?? "" } };
    const made = await post("/api/ai/session", { context, ...(caps.defaultProvider ? { providerId: caps.defaultProvider } : {}) });
    const body = await made.text();
    const id = made.ok ? (() => { try { return JSON.parse(body).sessionId; } catch { return null; } })() : null;
    if (!id) throw new Error(`AI session: ${errorOf(body, made.status)}`);
    setShared(SESSIONS, { ...(shared(SESSIONS) ?? {}), [r.id]: id });
    return id;
  };
  let id = (shared(SESSIONS) ?? {})[r.id] ?? await session();
  let res = await post("/api/ai/query", { sessionId: id, prompt: promptFor(scope, question) });
  if (res.status === 404) { id = await session(); res = await post("/api/ai/query", { sessionId: id, prompt: promptFor(scope, question) }); }
  const body = await res.text();
  if (!res.ok) throw new Error(errorOf(body, res.status));
  let text = "", error = null;
  for (const line of body.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const m = (() => { try { return JSON.parse(line.slice(6)); } catch { return null; } })();
    if (m?.type === "text_delta") text += m.delta ?? m.text ?? "";
    else if (m?.type === "text" && typeof m.text === "string") text = m.text;
    else if (m?.type === "error") error = m.error ?? m.message ?? "AI error";
  }
  if (error && !text) throw new Error(error);
  return error ? `${text.trim()}\n\n_(cut short: ${error})_` : text.trim();
}

// Add a question to the review's thread; any shown reader runs it (ask() below), once.
export function addQuestion(review, question, scope = null) {
  const id = `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  setThread(review, [...thread(review), { id, question, ...(scope ? { scope } : {}), state: "asking", at: Date.now() }]);
  return id;
}

// Run the review's questions still asking; three minutes at most each. cx is the caller's task context.
export function ask(r, cx) {
  for (const q of thread(r.id).filter((x) => x.state === "asking" && !(Date.now() - (running.get(x.id) ?? 0) < LIMIT))) {
    running.set(q.id, Date.now());
    cx.spawn(async (cx) => { await cx.sleep(180000); if (thread(r.id).find((x) => x.id === q.id)?.state === "asking") patch(r.id, q.id, { state: "done", error: "No answer in 3 minutes." }); });
    cx.spawn(async () => {
      try { patch(r.id, q.id, { state: "done", answer: await query(r, q.scope, q.question) }); } catch (e) { patch(r.id, q.id, { state: "done", error: String(e?.message ?? e) }); } finally { running.delete(q.id); }
    });
  }
}

export const clearThread = (review) => setThread(review, []);
