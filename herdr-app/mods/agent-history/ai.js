import { setShared, shared } from "./lib/config/state.js";
import { ai } from "./lib/clients/plannotator.js";

// Ask AI, as Plannotator's AI tab does it: questions about a review (about a selection or the whole document) go to the
// review server's AI (its default, "Ask this session", is the agent that wrote the document). The thread of one review
// is shared "reader.thread"[review] = [{ id, question, scope?, answer?, error?, state: "asking" | "done" }], so the
// panel and the window show the same; the AI session id per review is shared "reader.ai".

/** The shared key of the questions, by review. */
export const THREAD = "reader.thread";
const SESSIONS = "reader.ai";
// Questions a copy is running, with when it took them: one taken longer ago than the time limit was lost with a closed
// copy, and another copy runs it again.
/**
 * @typedef {{ text: string, source?: string }} Scope the selection a question is about
 * @typedef {{ id: string, question: string, scope?: Scope, answer?: string, error?: string, state: "asking" | "done", at: number }} Question
 * @typedef {import("./lib/clients/plannotator.js").Review} Review
 */
const kept = /** @type {{ readerRunning?: Map<string, number> }} */ (globalThis);
const running = (kept.readerRunning ??= new Map()),
  LIMIT = 190000;

/** The review's questions, oldest first. @param {string} review @returns {Question[]} */
export const thread = (review) => (shared(THREAD) ?? {})[review] ?? [];
/** @param {string} review @param {Question[]} list */
const setThread = (review, list) => setShared(THREAD, { ...(shared(THREAD) ?? {}), [review]: list });
/** @param {string} review @param {string} id @param {Partial<Question>} change */
const patch = (review, id, change) =>
  setThread(
    review,
    thread(review).map((q) => (q.id === id ? { ...q, ...change } : q)),
  );

// Plannotator's own prompt for a question about selected text (useAIChat's buildDefaultPrompt).
/** @param {Scope | null | undefined} scope @param {string} question */
const promptFor = (scope, question) =>
  !scope ? question : `Re: selected text${scope.source ? `\nSource: ${scope.source}` : ""}\n\nSelected text:\n\`\`\`\n${scope.text}\n\`\`\`\n\n${question}`;

// The provider the review server answers with, for the label under the AI tab: "Ask this session · Claude Code".
/** @param {Review} r @returns {Promise<string | null>} null: the review has no AI */
export async function provider(r) {
  const caps = await ai(r).capabilities();
  if (!caps?.available) return null;
  const p = caps.providers?.find((x) => x.id === caps.defaultProvider) ?? caps.providers?.[0];
  return p?.label ?? p?.name ?? "AI";
}

/** @param {Review} r @param {Scope | null | undefined} scope @param {string} question @returns {Promise<string>} */
async function query(r, scope, question) {
  const server = ai(r),
    caps = await server.capabilities();
  if (!caps?.available) throw new Error("Plannotator's AI isn't available for this review");
  const session = async () => {
    const id = await server.session(caps.defaultProvider);
    setShared(SESSIONS, { ...(shared(SESSIONS) ?? {}), [r.id]: id });
    return id;
  };
  const prompt = promptFor(scope, question);
  const answer = (await server.query((shared(SESSIONS) ?? {})[r.id] ?? (await session()), prompt)) ?? (await server.query(await session(), prompt));
  if (answer === null) throw new Error("Plannotator lost the AI session");
  return answer;
}

// Add a question to the review's thread; any shown reader runs it (ask() below), once.
/**
 * @param {string} review
 * @param {string} question
 * @param {Scope | null} [scope] what was selected
 * @returns {string} the question's id
 */
export function addQuestion(review, question, scope = null) {
  const id = `q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  setThread(review, [...thread(review), { id, question, ...(scope ? { scope } : {}), state: "asking", at: Date.now() }]);
  return id;
}

// Run the review's questions still asking; three minutes at most each. cx is the caller's task context.
/** @param {Review} r @param {any} cx */
export function ask(r, cx) {
  for (const q of thread(r.id).filter((x) => x.state === "asking" && !(Date.now() - (running.get(x.id) ?? 0) < LIMIT))) {
    running.set(q.id, Date.now());
    cx.spawn(async (/** @type {any} */ cx) => {
      await cx.sleep(180000);
      if (thread(r.id).find((x) => x.id === q.id)?.state === "asking") patch(r.id, q.id, { state: "done", error: "No answer in 3 minutes." });
    });
    cx.spawn(async () => {
      try {
        patch(r.id, q.id, { state: "done", answer: await query(r, q.scope, q.question) });
      } catch (e) {
        patch(r.id, q.id, { state: "done", error: String(e instanceof Error ? e.message : e) });
      } finally {
        running.delete(q.id);
      }
    });
  }
}

/** Drops the review's questions. @param {string} review */
export const clearThread = (review) => setThread(review, []);
