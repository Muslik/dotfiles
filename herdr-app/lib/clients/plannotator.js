// @ts-check
// The one client of Plannotator. A review is a file data/plans/pending/<pid>.json written by
// ~/dotfiles/bin/herdr-plannotator-open and the label plannotator.review=<id> on the waiting terminal; its server answers
// on 127.0.0.1:<port>. Only this computer's reviews: the files and the servers are here.
// The Inbox (agent-history) lists, reads and decides reviews; Changes (wt-review) answers a code review; Ask AI asks the
// review server's AI. Feedback text is written by Plannotator's own code: the bun scripts in lib/clients/plannotator/.
import { appHome, exec, home, panes, terminals } from "herdr";
import * as fs from "fs/promises";
import { shared } from "../config/state.js";
import { inside } from "../worktrees/worktrees-git.js";
import { call } from "./http.js";

/**
 * A waiting review, as its pending file says.
 * @typedef {{ id: string, pid?: number, port?: number, mode?: string, label?: string, terminal?: string | null,
 *   target?: string | string[] | null, kind?: "native" | "worktree", project?: string | null, hostSession?: string, openedAt?: number,
 *   startedAt?: string, url?: string, [more: string]: any }} Review
 *   kind: "native" a document Herdr reads, "worktree" a code review of a checkout
 * @typedef {Pick<Review, "id" | "pid" | "port" | "mode" | "terminal" | "target" | "project">} ReviewAt a review's server and what
 *   it is about: a Review, or its Inbox item
 * @typedef {{ label: string, description?: string, recommended?: boolean, settled?: boolean }} QuestionChoice settled: already
 *   decided, stays on
 * @typedef {{ key: string, kind: string, prompt: string, line: number, context?: string, choices?: QuestionChoice[] }} Question
 *   a `:::question` block as Plannotator reads it · kind: "single" | "multi" | "text" · line: 1-based, in the document
 * @typedef {{ path: string, name: string }} Attachment a picture sent with the feedback: an absolute path
 * @typedef {{ type: "COMMENT" | "DELETION" | "GLOBAL_COMMENT", text?: string, originalText?: string, source?: string,
 *   start?: number, end?: number, images?: Attachment[], isQuickLabel?: boolean, quickLabelTip?: string }} Note
 *   a draft note, in Plannotator's shape: start, end are offsets into the whole document; source: the Markdown there
 * @typedef {{ selected: string[], text?: string, note?: string }} Answer the person's answer to a `:::question` block
 * @typedef {{ base: string, text: string, path?: string }} Edit the person's edit: base is the text it was made on; path when
 *   saved to that file
 * @typedef {{ text: string, source?: string }} AiScope the selection an Ask AI question is about
 * @typedef {{ id: string, question: string, scope?: AiScope, answer?: string, error?: string, state: "asking" | "done",
 *   at: number }} AiQuestion a question to the review server's AI and its answer
 * @typedef {{ text: string, serverSession: string, gate?: boolean, planRevision?: number, previous: string | null, original?: string }} ReviewDocument
 *   original: the text as the server sent it, kept by the reader while the person edits `text`
 * @typedef {{ feedback: string, annotations: any[] }} Feedback
 * @typedef {"sent" | "decided" | "stale"} Decision
 * @typedef {{ id?: string, kind?: string, path?: string | null, line?: number, oldLine?: number, text: string }} ReviewComment
 * @typedef {{ available: boolean, providers?: { id: string, label?: string, name?: string }[], defaultProvider?: string }} AiCapabilities
 * @typedef {{ id: string, key: string, at: number, project: string, surface: string, decision: string, title: string,
 *   notes: number, feedback: string | null, record: string | null, document: string | null }} HistoryEntry
 * @typedef {import("herdr").ExecResult} ExecResult
 */

/** The label on a terminal waiting for a review: plannotator.review=<review id>. */
export const LABEL = "plannotator.review";
/**
 * The folder of the pending review files.
 * @returns {string}
 */
export const pendingDir = () => `${appHome()}/data/plans/pending`;
const SCRIPTS = () => `${appHome()}/lib/clients/plannotator`;

/** @param {string | null | undefined} terminal */
const local = (terminal) => Boolean(terminal) && !terminal.includes("/");
/** @param {string} terminal */
const unlabel = (terminal) => exec("hc", ["label", terminal, `${LABEL}=`], { timeout: 5000 }).catch(() => /** @type {ExecResult | null} */ (null));
/** @param {ReviewAt} r @param {string} path */
const api = (r, path) => `http://127.0.0.1:${r.port}${path}`;
/** @param {ReviewAt} r @param {string} path @param {any} body */
const post = (r, path, body) => call(api(r, path), { method: "POST", body });
/** @param {{ json(): Promise<any> }} res @returns {Promise<any>} */
const jsonOf = (res) => res.json().catch(() => ({}));

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SLACK = 5000;

/**
 * When each of the pids started (ms, to the second), or null when ps couldn't say: a pid left out is not running.
 * @param {number[]} pids
 * @returns {Promise<Map<number, number> | null>}
 */
async function starts(pids) {
  if (!pids.length) return new Map();
  const r = await exec("env", ["LC_ALL=C", "ps", "-o", "pid=,lstart=", "-p", pids.join(",")], { timeout: 5000 }).catch(
    () => /** @type {ExecResult | null} */ (null),
  );
  if (!r || (r.code !== 0 && r.stderr.trim())) return null;
  const out = new Map();
  for (const line of r.stdout.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+\w+\s+(\w{3})\s+(\d+)\s+(\d+):(\d+):(\d+)\s+(\d{4})$/);
    if (m) out.set(Number(m[1]), new Date(+m[7], MONTHS.indexOf(m[2]), +m[3], +m[4], +m[5], +m[6]).getTime());
  }
  return out;
}

/**
 * Whether the review's server runs: true, false, or null (unknown: leave the record as it is). A pid now running another
 * process is dead.
 * @param {Review} r
 * @param {Map<number, number> | null} started
 */
function alive(r, started) {
  if (!Number.isInteger(r.pid) || r.pid <= 0) return false;
  if (!started) return null;
  if (!started.has(r.pid)) return false;
  const at = Date.parse(r.startedAt ?? "");
  return Number.isNaN(at) || Math.abs(started.get(r.pid) - at) <= SLACK;
}

/** @returns {Promise<(Review & { file: string })[]>} */
async function readAll() {
  const dir = pendingDir();
  const names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json") && !n.startsWith("."));
  const all = await Promise.all(
    names.map(async (name) => {
      try {
        return { file: `${dir}/${name}`, ...JSON.parse(await fs.readFile(`${dir}/${name}`, "utf8")) };
      } catch {
        return null;
      }
    }),
  );
  return all.filter(Boolean);
}

/**
 * The reviews still waiting, oldest first. A dead server's file goes, and so does an older version of a plan (v2 of one
 * comes with the same hostSession on the same port); the labels of the records it removed are taken off.
 * Throws when the folder can't be read: then nothing is removed.
 * @returns {Promise<Review[]>}
 */
export async function pending() {
  await fs.mkdir(pendingDir(), { recursive: true }).catch(() => /** @type {null} */ (null));
  const labelled = terminals().filter((t) => t.labels?.[LABEL] && local(t.address));
  const all = await readAll();
  const started = await starts([...new Set(all.map((r) => r.pid).filter((pid) => Number.isInteger(pid) && pid > 0))]);
  const states = new Map(all.map((r) => [r, alive(r, started)]));
  const seen = new Set(),
    kept = [],
    removed = all.filter((r) => states.get(r) === false);
  for (const r of all.filter((x) => states.get(x) !== false).sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))) {
    const key = r.hostSession && r.port ? `${r.hostSession}@${r.port}` : null;
    if (key && seen.has(key)) {
      if (states.get(r)) removed.push(r);
      continue;
    }
    if (key) seen.add(key);
    kept.push(r);
  }
  await Promise.all(removed.map((r) => fs.unlink(r.file).catch(() => /** @type {null} */ (null))));
  const keptIds = new Set(kept.map((r) => r.id)),
    gone = new Set(removed.map((r) => r.id).filter((id) => id && !keptIds.has(id)));
  await Promise.all(labelled.filter((t) => gone.has(t.labels[LABEL])).map((t) => unlabel(t.address)));
  return kept.sort((a, b) => (a.openedAt ?? 0) - (b.openedAt ?? 0)).map(({ file: _file, ...r }) => r);
}

/**
 * An answered review leaves at once, not when Plannotator exits: its pending file (the one of this review's server, when
 * the review says which pid it is) and its terminal's label, when the label still names this review.
 * @param {ReviewAt} r
 * @returns {Promise<void>}
 */
export async function settle(r) {
  const dir = pendingDir();
  for (const name of (await fs.readdir(dir).catch(() => /** @type {string[]} */ ([]))).filter((n) => n.endsWith(".json"))) {
    const rec = await fs
      .readFile(`${dir}/${name}`, "utf8")
      .then(JSON.parse)
      .catch(() => /** @type {Review | null} */ (null));
    if (rec?.id === r.id && (!Number.isInteger(r.pid) || rec.pid === r.pid)) await fs.unlink(`${dir}/${name}`).catch(() => /** @type {null} */ (null));
  }
  if (local(r.terminal) && terminals().find((t) => t.address === r.terminal)?.labels?.[LABEL] === r.id) await unlabel(r.terminal);
}

/**
 * The document of a waiting review. Throws when the server is gone or answers in a shape this doesn't know (then the
 * browser is the way).
 * @param {ReviewAt} r
 * @returns {Promise<ReviewDocument>}
 */
export async function document(r) {
  const res = await call(api(r, "/api/plan"));
  if (!res.ok) throw new Error(`Plannotator answered ${res.status}`);
  const body = /** @type {any} */ (await res.json());
  if (typeof body?.plan !== "string" || typeof body?.serverSession !== "string") throw new Error("Plannotator's answer has no plan");
  return {
    text: body.plan,
    serverSession: body.serverSession,
    gate: typeof body.gate === "boolean" ? body.gate : undefined,
    planRevision: typeof body.planRevision === "number" ? body.planRevision : undefined,
    previous: typeof body.previousPlan === "string" ? body.previousPlan : null,
  };
}

/**
 * Runs one of the bun scripts on a temporary input file; resolves its result.
 * @param {string} script @param {string} ext @param {string} text
 * @returns {Promise<import("herdr").ExecResult>}
 */
async function bun(script, ext, text) {
  const dir = `${appHome()}/data/plans/tmp`,
    input = `${dir}/${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.${ext}`;
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(input, text);
  try {
    return await exec("bun", [`${SCRIPTS()}/${script}`, input], { timeout: 20000 });
  } finally {
    await fs.unlink(input).catch(() => /** @type {null} */ (null));
  }
}

/** @param {import("herdr").ExecResult} res */
const failure = (res) => new Error(res.stderr.trim().split("\n").at(-1) || `bun exited ${res.code}`);

/** @type {Record<string, string[]>} */
const SUBJECT = { plan: ["Plan Feedback", "plan"], "annotate-last": ["Message Feedback", "message"] };

/**
 * What the agent reads, written by Plannotator's own exportAnnotations (feedback.ts under bun), from the notes: a general
 * comment, { type: "COMMENT" | "DELETION", text?, originalText, start, end } on the document's Markdown source and pictures
 * attached to the whole review ({ path, name }), and answers to its `:::question` blocks ({ line, answer } with
 * Plannotator's QuestionAnswer). null when there's nothing to say.
 * @param {ReviewAt} r @param {ReviewDocument} doc @param {string} comment @param {any[]} notes
 * @param {{ path: string, name: string }[]} [images] @param {{ line: number, answer: any }[]} [answers]
 * @param {{ base: string, text: string, path?: string } | null} [edit]
 * @returns {Promise<Feedback | null>}
 */
export async function exportFeedback(r, doc, comment, notes, images = [], answers = [], edit = null) {
  const all = [...(comment.trim() ? [{ type: "GLOBAL_COMMENT", text: comment.trim() }] : []), ...notes];
  if (!all.length && !images.length && !answers.length && !edit) return null;
  const [title, subject] = SUBJECT[r.mode] ?? ["File Feedback", "file"];
  const res = await bun("feedback.ts", "json", JSON.stringify({ markdown: doc.text, title, subject, annotations: all, images, answers, edit }));
  if (res.code !== 0) throw failure(res);
  return JSON.parse(res.stdout);
}

/**
 * The document's `:::question` blocks as Plannotator reads them (questions.ts under bun): [{ blockId, line, kind, prompt,
 * context, choices, key, recommendation }]. [] when there are none or bun can't read them.
 * @param {string} markdown
 * @returns {Promise<Question[]>}
 */
export async function questions(markdown) {
  if (!markdown.includes(":::question")) return [];
  try {
    const res = await bun("questions.ts", "md", markdown);
    return res.code === 0 ? JSON.parse(res.stdout) : [];
  } catch {
    return [];
  }
}

/**
 * Answers a plan or document review. decision: "approve" | "changes"; out: exportFeedback's answer or null.
 * Resolves "sent", "decided" (someone answered first) or "stale" (a new version came); throws when the server can't be
 * reached or refuses.
 * @param {ReviewAt} r @param {ReviewDocument} doc @param {"approve" | "changes"} decision @param {Feedback | null} out
 * @returns {Promise<Decision>}
 */
export async function decide(r, doc, decision, out) {
  const plan = r.mode === "plan",
    feedback = out?.feedback ?? "",
    annotations = out?.annotations ?? [];
  const base = { serverSession: doc.serverSession, ...(doc.planRevision !== undefined ? { planRevision: doc.planRevision } : {}) };
  const [path, body] =
    decision === "approve"
      ? ["/api/approve", plan ? { ...base, ...(feedback ? { feedback } : {}) } : { ...base, feedback, annotations }]
      : [plan ? "/api/deny" : "/api/feedback", { ...base, feedback, annotations }];
  const res = await post(r, path, body);
  const answer = await jsonOf(res);
  if (res.status === 409 && answer?.code === "already_decided") return "decided";
  if (answer?.code === "plan_revised") return "stale";
  if (!res.ok) throw new Error(answer?.error ?? `Plannotator answered ${res.status}`);
  if (answer?.duplicate) return "decided";
  await settle(r);
  return "sent";
}

/**
 * Closes a document review without an answer, as Plannotator's Close does (/api/exit: the agent gets "dismissed").
 * Resolves true when it is closed (or someone answered first); plans have no such way and stay.
 * @param {ReviewAt} r @param {ReviewDocument} doc
 * @returns {Promise<boolean>}
 */
export async function dismiss(r, doc) {
  if (r.mode === "plan") return false;
  const res = await call(api(r, `/api/exit?serverSession=${encodeURIComponent(doc.serverSession)}`), { method: "POST" });
  const answer = await jsonOf(res);
  if (!res.ok && !(res.status === 409 && answer?.code === "already_decided")) throw new Error(answer?.error ?? `Plannotator answered ${res.status}`);
  await settle(r);
  return true;
}

/** @param {string} terminal */
const cwdOf = (terminal) => panes().find((p) => p.terminal === terminal)?.cwd ?? terminals().find((t) => t.address === terminal)?.cwd ?? null;

/**
 * The code review (`plannotator review`) an agent working in root waits for, from the Inbox's shared "inbox.items", or null.
 * @param {string} root
 * @returns {import("../config/state.js").InboxItem | null}
 */
export function codeReviewFor(root) {
  return (shared("inbox.items") ?? []).find((i) => i.kind === "review" && i.worktree && i.port && inside(cwdOf(i.terminal), root)) ?? null;
}

/**
 * wt-review comments as Plannotator's CodeAnnotation.
 * @param {ReviewComment[]} list
 * @returns {{ id: string, type: string, text: string, scope: string, filePath: string, lineStart: number, lineEnd: number,
 *   side: string }[]}
 */
export function codeAnnotations(list) {
  return list.map((c, n) => ({
    id: c.id ?? `wt-${n}`,
    type: c.kind === "ask" ? "concern" : "comment",
    text: c.text.trim(),
    ...(c.path
      ? {
          scope: "line",
          filePath: c.path,
          ...(c.oldLine ? { lineStart: c.oldLine, lineEnd: c.oldLine, side: "old" } : { lineStart: c.line ?? 1, lineEnd: c.line ?? 1, side: "new" }),
        }
      : { scope: "general", filePath: "", lineStart: 0, lineEnd: 0, side: "new" }),
  }));
}

/**
 * Answers a code review with the comments (none: approves); the text is Plannotator's exportReviewFeedback
 * (feedback-review.ts under bun). Throws when Plannotator refuses or is gone.
 * @param {ReviewAt} r @param {ReviewComment[]} list
 * @returns {Promise<void>}
 */
export async function answerCodeReview(r, list) {
  /** @type {{ approved: boolean, feedback: string, annotations: any[] }} */
  let body = { approved: true, feedback: "", annotations: [] };
  if (list.length) {
    const annotations = codeAnnotations(list);
    const res = await exec("bun", [`${SCRIPTS()}/feedback-review.ts`, JSON.stringify(annotations)], { timeout: 20000 });
    if (res.code !== 0) throw failure(res);
    body = { approved: false, feedback: res.stdout, annotations };
  }
  const res = await post(r, "/api/feedback", body);
  const out = await jsonOf(res);
  if (!res.ok) throw new Error(out?.error ?? `Plannotator answered ${res.status}`);
  await settle(r);
}

/** @param {string} body @param {number} status */
const errorOf = (body, status) => {
  try {
    return JSON.parse(body).error ?? `HTTP ${status}`;
  } catch {
    return body.trim().slice(0, 200) || `HTTP ${status}`;
  }
};

/**
 * The review server's AI, as Plannotator's AI tab uses it.
 * @param {ReviewAt} r
 * @returns the AI: capabilities, session, query
 */
export function ai(r) {
  return {
    /** What the server's AI offers, or null when it has none or can't be reached. @returns {Promise<AiCapabilities | null>} */
    capabilities: () =>
      call(api(r, "/api/ai/capabilities"))
        .then((x) => (x.ok ? x.json() : null))
        .then((caps) => /** @type {AiCapabilities | null} */ (caps))
        .catch(() => /** @type {AiCapabilities | null} */ (null)),

    /**
     * A new AI session about the review's document; resolves its id, throws when the server refuses.
     * @param {string} [providerId]
     * @returns {Promise<string>}
     */
    async session(providerId) {
      const doc = await document(r);
      const context =
        r.mode === "plan" ? { mode: "plan-review", plan: { plan: doc.text } } : { mode: "annotate", annotate: { content: doc.text, filePath: r.target ?? "" } };
      const made = await post(r, "/api/ai/session", { context, ...(providerId ? { providerId } : {}) });
      const body = await made.text();
      let id = null;
      try {
        id = made.ok ? JSON.parse(body).sessionId : null;
      } catch {}
      if (!id) throw new Error(`AI session: ${errorOf(body, made.status)}`);
      return id;
    },

    /**
     * Asks the session; resolves the answer's text, or null when the server no longer knows the session (start another).
     * An answer cut short by an error keeps what came, with the error under it.
     * @param {string} sessionId @param {string} prompt
     * @returns {Promise<string | null>}
     */
    async query(sessionId, prompt) {
      const res = await post(r, "/api/ai/query", { sessionId, prompt });
      if (res.status === 404) return null;
      const body = await res.text();
      if (!res.ok) throw new Error(errorOf(body, res.status));
      let text = "",
        error = null;
      for (const line of body.split("\n")) {
        if (!line.startsWith("data: ")) continue;
        let m = null;
        try {
          m = JSON.parse(line.slice(6));
        } catch {}
        if (m?.type === "text_delta") text += m.delta ?? m.text ?? "";
        else if (m?.type === "text" && typeof m.text === "string") text = m.text;
        else if (m?.type === "error") error = m.error ?? m.message ?? "AI error";
      }
      if (error && !text) throw new Error(error);
      return error ? `${text.trim()}\n\n_(cut short: ${error})_` : text.trim();
    },
  };
}

const ARCHIVE = () => `${home()}/.plannotator/feedback`;
/** @param {any} d */
const titleOfDecision = (d) => {
  const t = d.target ?? {},
    name = (/** @type {any} */ p) =>
      String(p ?? "")
        .split("/")
        .filter(Boolean)
        .at(-1) ?? "";
  if (d.surface === "plan") return t.slug ?? "Plan";
  if (d.surface === "review") return t.review?.gitRef ?? "Code review";
  if (d.surface === "annotate-last") return "Last message";
  if (t.documents?.length) return `${name(t.documents[0].path)}${t.documents.length > 1 ? ` +${t.documents.length - 1}` : ""}`;
  return name(t.filePath) || d.surface;
};

/**
 * Which document a decision was about, so its rounds group: a plan by its slug, a file by its path.
 * @param {any} d @param {string} project @param {string} ts
 */
const docKey = (d, project, ts) => {
  const t = d.target ?? {};
  const k = t.slug
    ? `plan:${t.slug}`
    : t.documents?.length
      ? `file:${t.documents[0].path}`
      : t.filePath && t.filePath !== "last-message"
        ? `file:${t.filePath}`
        : t.review?.gitRef
          ? `review:${t.review.gitRef}`
          : `one:${ts}`;
  return `${project}|${k}`;
};

/**
 * Plannotator's decisions since `since` (ms), from any client (browser or Herdr), newest first. key names the document;
 * record and document are files to read. Plannotator never prunes its archive, so callers ask for a window of time.
 * @param {number} [since]
 * @returns {Promise<HistoryEntry[]>}
 */
export async function history(since = 0) {
  const projects = await fs.readdir(ARCHIVE()).catch(() => /** @type {string[]} */ ([]));
  /** @type {HistoryEntry[]} */
  const all = [];
  await Promise.all(
    projects.map(async (project) => {
      const dir = `${ARCHIVE()}/${project}`,
        text = await fs.readFile(`${dir}/index.jsonl`, "utf8").catch(() => "");
      for (const [n, line] of text.split("\n").entries()) {
        if (!line.trim()) continue;
        try {
          const d = JSON.parse(line),
            at = Date.parse(d.ts);
          if (Number.isNaN(at) || at < since) continue;
          all.push({
            id: `${project}@${d.ts}#${n}`,
            key: docKey(d, project, d.ts),
            at,
            project: d.project ?? project,
            surface: d.surface,
            decision: d.decision,
            title: titleOfDecision(d),
            notes: d.counts?.annotations ?? 0,
            feedback: typeof d.feedback === "string" ? d.feedback : null,
            record: d.recordFile ? `${dir}/${d.recordFile}` : null,
            document: d.target?.planVersionFile ?? (d.target?.filePath?.startsWith("/") ? d.target.filePath : null) ?? d.target?.documents?.[0]?.path ?? null,
          });
        } catch {
          /* a line being written */
        }
      }
    }),
  );
  return all.sort((a, b) => b.at - a.at);
}

/**
 * The version of an annotated file before this one, from Plannotator's history (~/.plannotator/history/<project>/
 * annotate-<name>-<hash>/NNN.md): the folder whose newest version is this text. null when there is none.
 * @param {ReviewAt} r @param {string} text
 * @returns {Promise<string | null>}
 */
export async function previousVersion(r, text) {
  const name = String(r.target ?? "")
    .split("/")
    .at(-1)
    ?.toLowerCase()
    .replace(/[^a-z0-9]+/g, "-");
  if (!name || !r.project) return null;
  const root = `${home()}/.plannotator/history/${r.project}`;
  for (const dir of (await fs.readdir(root).catch(() => /** @type {string[]} */ ([]))).filter((d) => d.startsWith(`annotate-${name}`))) {
    const files = (await fs.readdir(`${root}/${dir}`).catch(() => /** @type {string[]} */ ([]))).filter((f) => /^\d+\.md$/.test(f)).sort();
    if (files.length < 2) continue;
    if ((await fs.readFile(`${root}/${dir}/${files.at(-1)}`, "utf8").catch(() => /** @type {string | null} */ (null))) !== text) continue;
    return fs.readFile(`${root}/${dir}/${files.at(-2)}`, "utf8").catch(() => /** @type {string | null} */ (null));
  }
  return null;
}
