import { appHome, exec, terminals, home } from "herdr";
import * as fs from "fs/promises";

// The one bridge to Plannotator: pending(), document(id), decide(id, decision, feedback), history().
// A review is a file data/plans/pending/<pid>.json written by ~/dotfiles/bin/herdr-plannotator-open, and the label
// plannotator.review=<id> on the waiting terminal. Only this computer's reviews: the files and the servers are here.

export const LABEL = "plannotator.review";
export const pendingDir = () => `${appHome()}/data/plans/pending`;

const local = (terminal) => Boolean(terminal) && !terminal.includes("/");
const unlabel = (terminal) => exec("hc", ["label", terminal, `${LABEL}=`], { timeout: 5000 }).catch(() => null);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SLACK = 5000;

// When each of the pids started (ms, to the second), or null when ps couldn't say: a pid left out is not running.
async function starts(pids) {
  if (!pids.length) return new Map();
  const r = await exec("env", ["LC_ALL=C", "ps", "-o", "pid=,lstart=", "-p", pids.join(",")], { timeout: 5000 }).catch(() => null);
  if (!r || (r.code !== 0 && r.stderr.trim())) return null;
  const out = new Map();
  for (const line of r.stdout.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+\w+\s+(\w{3})\s+(\d+)\s+(\d+):(\d+):(\d+)\s+(\d{4})$/);
    if (m) out.set(Number(m[1]), new Date(+m[7], MONTHS.indexOf(m[2]), +m[3], +m[4], +m[5], +m[6]).getTime());
  }
  return out;
}

// true, false, or null (unknown: leave the record as it is). A pid now running another process is dead.
function state(r, started) {
  if (!Number.isInteger(r.pid) || r.pid <= 0) return false;
  if (!started) return null;
  if (!started.has(r.pid)) return false;
  const at = Date.parse(r.startedAt ?? "");
  return Number.isNaN(at) || Math.abs(started.get(r.pid) - at) <= SLACK;
}

async function readAll() {
  const dir = pendingDir();
  const names = await fs.readdir(dir);
  const all = await Promise.all(names.filter((n) => n.endsWith(".json") && !n.startsWith(".")).map(async (name) => {
    try { return { file: `${dir}/${name}`, ...JSON.parse(await fs.readFile(`${dir}/${name}`, "utf8")) }; } catch { return null; }
  }));
  return all.filter(Boolean);
}

// The reviews still waiting, oldest first. A dead server's file goes, and so does an older version of a plan (v2 of
// one comes with the same hostSession on the same port); the labels of the records it removed are taken off.
// Throws when the folder can't be read: then nothing is removed.
export async function pending() {
  await fs.mkdir(pendingDir(), { recursive: true }).catch(() => null);
  const labelled = terminals().filter((t) => t.labels?.[LABEL] && local(t.address));
  const all = await readAll();
  const started = await starts([...new Set(all.map((r) => r.pid).filter((pid) => Number.isInteger(pid) && pid > 0))]);
  const states = new Map(all.map((r) => [r, state(r, started)]));
  const seen = new Set(), kept = [], removed = all.filter((r) => states.get(r) === false);
  for (const r of all.filter((x) => states.get(x) !== false).sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))) {
    const key = r.hostSession && r.port ? `${r.hostSession}@${r.port}` : null;
    if (key && seen.has(key)) { if (states.get(r)) removed.push(r); continue; }
    if (key) seen.add(key);
    kept.push(r);
  }
  await Promise.all(removed.map((r) => fs.unlink(r.file).catch(() => null)));
  const keptIds = new Set(kept.map((r) => r.id)), gone = new Set(removed.map((r) => r.id).filter((id) => id && !keptIds.has(id)));
  await Promise.all(labelled.filter((t) => gone.has(t.labels[LABEL])).map((t) => unlabel(t.address)));
  return kept.sort((a, b) => (a.openedAt ?? 0) - (b.openedAt ?? 0)).map(({ file: _file, ...r }) => r);
}

const api = (r, path) => `http://127.0.0.1:${r.port}${path}`;

// The document of a waiting review: { text, serverSession, planRevision?, previous? }. Throws when the server is gone or
// answers in a shape this doesn't know (then the browser is the way).
export async function document(r) {
  const res = await fetch(api(r, "/api/plan"));
  if (!res.ok) throw new Error(`Plannotator answered ${res.status}`);
  const body = await res.json();
  if (typeof body?.plan !== "string" || typeof body?.serverSession !== "string") throw new Error("Plannotator's answer has no plan");
  return { text: body.plan, serverSession: body.serverSession, gate: typeof body.gate === "boolean" ? body.gate : undefined, planRevision: typeof body.planRevision === "number" ? body.planRevision : undefined,
    previous: typeof body.previousPlan === "string" ? body.previousPlan : null };
}

const SUBJECT = { plan: ["Plan Feedback", "plan"], "annotate-last": ["Message Feedback", "message"] };

// What the agent reads, written by Plannotator's own exportAnnotations (feedback.ts under bun), from the notes: a general
// comment, { type: "COMMENT" | "DELETION", text?, originalText, start, end } on the document's Markdown source and pictures
// attached to the whole review ({ path, name }), and answers to its `:::question` blocks ({ line, answer } with
// Plannotator's QuestionAnswer).
// Resolves { feedback, annotations } in Plannotator's shape, or null when there's nothing to say.
export async function exportFeedback(r, doc, comment, notes, images = [], answers = [], edit = null) {
  const all = [...(comment.trim() ? [{ type: "GLOBAL_COMMENT", text: comment.trim() }] : []), ...notes];
  if (!all.length && !images.length && !answers.length && !edit) return null;
  const [title, subject] = SUBJECT[r.mode] ?? ["File Feedback", "file"];
  const dir = `${appHome()}/data/plans/tmp`, input = `${dir}/${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.json`;
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(input, JSON.stringify({ markdown: doc.text, title, subject, annotations: all, images, answers, edit }));
  try {
    const res = await exec("bun", [`${appHome()}/mods/agent-history/feedback.ts`, input], { timeout: 20000 });
    if (res.code !== 0) throw new Error(res.stderr.trim().split("\n").at(-1) || `bun exited ${res.code}`);
    return JSON.parse(res.stdout);
  } finally { await fs.unlink(input).catch(() => null); }
}

// The document's `:::question` blocks as Plannotator reads them (questions.ts under bun): [{ blockId, line, kind,
// prompt, context, choices, key, recommendation }]. [] when there are none or bun can't read them.
export async function questions(markdown) {
  if (!markdown.includes(":::question")) return [];
  const dir = `${appHome()}/data/plans/tmp`, input = `${dir}/q${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}.md`;
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(input, markdown);
  try {
    const res = await exec("bun", [`${appHome()}/mods/agent-history/questions.ts`, input], { timeout: 20000 });
    return res.code === 0 ? JSON.parse(res.stdout) : [];
  } catch { return []; } finally { await fs.unlink(input).catch(() => null); }
}

// decision: "approve" | "changes"; out: exportFeedback's answer or null. Resolves "sent", "decided" (someone answered
// first) or "stale" (a new version came); throws when the server can't be reached.
export async function decide(r, doc, decision, out) {
  const plan = r.mode === "plan", feedback = out?.feedback ?? "", annotations = out?.annotations ?? [];
  const base = { serverSession: doc.serverSession, ...(doc.planRevision !== undefined ? { planRevision: doc.planRevision } : {}) };
  const [path, body] = decision === "approve"
    ? ["/api/approve", plan ? { ...base, ...(feedback ? { feedback } : {}) } : { ...base, feedback, annotations }]
    : [plan ? "/api/deny" : "/api/feedback", { ...base, feedback, annotations }];
  const res = await fetch(api(r, path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const answer = await res.json().catch(() => ({}));
  if (res.status === 409 && answer?.code === "already_decided") return "decided";
  if (answer?.code === "plan_revised") return "stale";
  if (!res.ok) throw new Error(answer?.error ?? `Plannotator answered ${res.status}`);
  if (answer?.duplicate) return "decided";
  await settle(r);
  return "sent";
}

// Close a document review without an answer, as Plannotator's Close does (/api/exit: the agent gets "dismissed").
// Resolves true when it is closed (or someone answered first); plans have no such way and stay.
export async function dismiss(r, doc) {
  if (r.mode === "plan") return false;
  const res = await fetch(api(r, `/api/exit?serverSession=${encodeURIComponent(doc.serverSession)}`), { method: "POST" });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok && !(res.status === 409 && answer?.code === "already_decided")) throw new Error(answer?.error ?? `Plannotator answered ${res.status}`);
  await settle(r);
  return true;
}

// A decided review leaves at once: its file and its terminal's label.
async function settle(r) {
  const files = await fs.readdir(pendingDir()).catch(() => []);
  for (const name of files.filter((n) => n.endsWith(".json"))) {
    const file = `${pendingDir()}/${name}`;
    const rec = await fs.readFile(file, "utf8").then(JSON.parse).catch(() => null);
    if (rec?.id === r.id) await fs.unlink(file).catch(() => null);
  }
  if (r.terminal && local(r.terminal) && terminals().find((t) => t.address === r.terminal)?.labels?.[LABEL] === r.id) await unlabel(r.terminal);
}

const ARCHIVE = () => `${home()}/.plannotator/feedback`;
const titleOfDecision = (d) => {
  const t = d.target ?? {}, name = (p) => String(p ?? "").split("/").filter(Boolean).at(-1) ?? "";
  if (d.surface === "plan") return t.slug ?? "Plan";
  if (d.surface === "review") return t.review?.gitRef ?? "Code review";
  if (d.surface === "annotate-last") return "Last message";
  if (t.documents?.length) return `${name(t.documents[0].path)}${t.documents.length > 1 ? ` +${t.documents.length - 1}` : ""}`;
  return name(t.filePath) || d.surface;
};

// Which document a decision was about, so its rounds group: a plan by its slug, a file by its path.
const docKey = (d, project, ts) => {
  const t = d.target ?? {};
  const k = t.slug ? `plan:${t.slug}` : t.documents?.length ? `file:${t.documents[0].path}` : t.filePath && t.filePath !== "last-message" ? `file:${t.filePath}` : t.review?.gitRef ? `review:${t.review.gitRef}` : `one:${ts}`;
  return `${project}|${k}`;
};

// Plannotator's decisions since `since` (ms), from any client (browser or Herdr), newest first:
// { id, key, at, project, surface, decision, title, notes, record, document }. key names the document; record and
// document are files to read. Plannotator never prunes its archive, so callers ask for a window of time.
export async function history(since = 0) {
  const projects = await fs.readdir(ARCHIVE()).catch(() => []);
  const all = [];
  await Promise.all(projects.map(async (project) => {
    const dir = `${ARCHIVE()}/${project}`, text = await fs.readFile(`${dir}/index.jsonl`, "utf8").catch(() => "");
    for (const [n, line] of text.split("\n").entries()) {
      if (!line.trim()) continue;
      try {
        const d = JSON.parse(line), at = Date.parse(d.ts);
        if (Number.isNaN(at) || at < since) continue;
        all.push({ id: `${project}@${d.ts}#${n}`, key: docKey(d, project, d.ts), at, project: d.project ?? project, surface: d.surface, decision: d.decision, title: titleOfDecision(d),
          notes: d.counts?.annotations ?? 0, feedback: typeof d.feedback === "string" ? d.feedback : null,
          record: d.recordFile ? `${dir}/${d.recordFile}` : null,
          document: d.target?.planVersionFile ?? (d.target?.filePath?.startsWith("/") ? d.target.filePath : null) ?? d.target?.documents?.[0]?.path ?? null });
      } catch { /* a line being written */ }
    }
  }));
  return all.sort((a, b) => b.at - a.at);
}

// The version of an annotated file before this one, from Plannotator's history (~/.plannotator/history/<project>/
// annotate-<name>-<hash>/NNN.md): the folder whose newest version is this text. null when there is none.
export async function previousVersion(r, text) {
  const name = String(r.target ?? "").split("/").at(-1)?.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  if (!name || !r.project) return null;
  const root = `${home()}/.plannotator/history/${r.project}`;
  for (const dir of (await fs.readdir(root).catch(() => [])).filter((d) => d.startsWith(`annotate-${name}`))) {
    const files = (await fs.readdir(`${root}/${dir}`).catch(() => [])).filter((f) => /^\d+\.md$/.test(f)).sort();
    if (files.length < 2) continue;
    if (await fs.readFile(`${root}/${dir}/${files.at(-1)}`, "utf8").catch(() => null) !== text) continue;
    return fs.readFile(`${root}/${dir}/${files.at(-2)}`, "utf8").catch(() => null);
  }
  return null;
}
