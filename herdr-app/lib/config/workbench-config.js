import { readTextFile, writeTextFile, appHome } from "herdr";

// Workbench settings in the app home, shared by the workbench, worktrees and bitbucket-pr mods and
// ~/.claude/hooks/worktree-create.py. sync.py copies this file next to the mods that import it.
//   worktrees.json  { methods: [Method], default: id, repos: { <main>: last choices } }
//   workbench.json  { defaultAgent, agents: { <key>: { enabled, models, effort, permission } } }
// Placeholders in a method's commands are shell-quoted: {branch} {base} {path} {repo} {main} {dir}.

export const GIT_METHOD = {
  id: "git", name: "git worktree", builtIn: true,
  create: "git worktree add -b {branch} {dir}/{repo}/{branch} {base}",
  attach: "git worktree add {dir}/{repo}/{branch} {branch}",
  path: "echo {dir}/{repo}/{branch}",
  remove: "git worktree remove {path}",
  forceRemove: "git worktree remove --force {path}",
  pattern: "", dir: "~/.worktrees",
};

export const METHOD_FIELDS = [
  ["create", "Create (new branch)", "git worktree add -b {branch} … {base}"],
  ["attach", "Attach (existing branch)", "git worktree add … {branch}"],
  ["path", "Print the path", "echo {dir}/{repo}/{branch}"],
  ["remove", "Remove", "git worktree remove {path}"],
  ["forceRemove", "Remove with changes", "git worktree remove --force {path}"],
  ["pattern", "Branch name pattern (regex)", "empty: any name"],
  ["dir", "Folder for {dir}", "~/.worktrees"],
];

const file = (name) => `${appHome()}/${name}`;

// A JSON file and the text it was read from (writeTextFile replaces only what it read).
export async function readJson(name) {
  const text = await readTextFile(file(name)).catch(() => null);
  try {
    return { data: text ? JSON.parse(text) : {}, text };
  } catch {
    return { data: {}, text, broken: true };
  }
}

export async function writeJson(name, data, text) {
  const next = JSON.stringify(data, null, 2) + "\n";
  await writeTextFile(file(name), next, text ?? null);
  return next;
}

// Read, change, write; retried once when another writer got there first.
export async function updateJson(name, change) {
  for (let attempt = 0; ; attempt++) {
    const { data, text, broken } = await readJson(name);
    if (broken) throw new Error(`${name} is not valid JSON`);
    const next = change(JSON.parse(JSON.stringify(data))) ?? data;
    try {
      await writeJson(name, next, text);
      return next;
    } catch (e) {
      if (attempt) throw e;
    }
  }
}

// Methods: the built-in git one, then the person's own. An old { tool } (one custom method) becomes "wt".
export function methodsOf(saved) {
  const own = [...(saved?.methods ?? [])];
  if (!own.length && saved?.tool) own.push({ id: "wt", name: "wt", ...saved.tool });
  return [GIT_METHOD, ...own.filter((m) => m.id !== "git")];
}

export function defaultMethodId(saved) {
  const methods = methodsOf(saved);
  const wanted = saved?.default ?? (saved?.tool ? "wt" : "git");
  return methods.some((m) => m.id === wanted) ? wanted : "git";
}

export function methodOf(saved, id) {
  const methods = methodsOf(saved);
  const m = methods.find((x) => x.id === (id ?? defaultMethodId(saved))) ?? GIT_METHOD;
  return { ...GIT_METHOD, pattern: "", builtIn: false, ...m };
}

// The saved file in the methods shape (drops the old single { tool }).
export function normalized(saved) {
  const methods = methodsOf(saved).filter((m) => !m.builtIn);
  const { tool: _old, ...rest } = saved ?? {};
  return { ...rest, methods, default: defaultMethodId(saved) };
}

const q = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;
const home = (s) => String(s ?? "").replace(/^~(?=\/|$)/, '"$HOME"');

export function fill(template, vars) {
  return String(template ?? "").replace(/\{(branch|base|path|repo|main|dir)\}/g,
    (_m, k) => (k === "dir" ? home(vars.dir ?? "~/.worktrees") : q(vars[k] ?? "")));
}

export function patternError(pattern) {
  if (!pattern) return null;
  try {
    new RegExp(pattern);
    return null;
  } catch (e) {
    return `Branch name pattern: ${String(e?.message ?? e)}`;
  }
}

export function nameError(method, branch) {
  if (!branch) return "Name the branch";
  if (/\s/.test(branch)) return "No spaces in a branch name";
  if (method.pattern && !patternError(method.pattern) && !new RegExp(method.pattern).test(branch)) return `Doesn't match ${method.patternHint || method.pattern}`;
  return null;
}

// A command line and back, shell-style: single quotes ('\'' inside), "" for empty, double quotes and \ read too.
export const shellQuote = (a) => (a === "" ? "''" : /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`);
export const shellLine = (argv) => argv.map(shellQuote).join(" ");
export function shellWords(text) {
  const out = [];
  let cur = null, i = 0;
  const push = () => { if (cur !== null) out.push(cur); cur = null; };
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) { push(); i++; continue; }
    cur ??= "";
    if (c === "'") { const j = text.indexOf("'", i + 1); cur += text.slice(i + 1, j < 0 ? text.length : j); i = j < 0 ? text.length : j + 1; }
    else if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') { if (text[i] === "\\" && i + 1 < text.length) i++; cur += text[i++]; }
      i++;
    } else if (c === "\\" && i + 1 < text.length) { cur += text[i + 1]; i += 2; }
    else { cur += c; i++; }
  }
  push();
  return out;
}

// ---- agents

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export const PERMISSIONS = [["ask", "Ask"], ["edits", "Accept edits"], ["full", "Full access"]];

// What each agent's CLI takes for model, effort and permissions. Others get only what's in their command.
export const AGENT_FLAGS = {
  claude: {
    models: ["opus", "fable", "sonnet", "haiku"],
    model: (m) => ["--model", m],
    effort: (e) => ["--effort", e],
    permission: (p) => ["--permission-mode", { ask: "default", edits: "acceptEdits", full: "bypassPermissions" }[p]],
    // A copy (fork) when it's open elsewhere, so two terminals never write one transcript, and when it
    // last worked in another worktree: the original would go back there.
    resume: ([program, ...rest], s) => [program, ...rest, "--resume", s.id, ...(s.live || !s.here ? ["--fork-session"] : [])],
  },
  codex: {
    models: [],
    model: (m) => ["-m", m],
    effort: (e) => ["-c", `model_reasoning_effort="${e === "max" ? "xhigh" : e}"`],
    permission: (p) => (p === "full" ? ["--dangerously-bypass-approvals-and-sandbox"] : p === "edits" ? ["-s", "workspace-write", "-a", "on-request"] : ["-s", "read-only", "-a", "on-request"]),
    resume: ([program, ...rest], s, cwd) => [program, "resume", ...rest, ...(cwd ? ["-C", cwd] : []), s.id],
  },
};

export function agentPrefs(bench, key) {
  return { enabled: true, models: AGENT_FLAGS[key]?.models ?? [], effort: null, permission: null, ...(bench?.agents?.[key] ?? {}) };
}

// Drops a run's own permission flags (and the value after those that take one) when choosing others.
function strip(list) {
  const lone = ["--dangerously-skip-permissions", "--dangerously-bypass-approvals-and-sandbox", "--full-auto", "--yolo"];
  const paired = ["--permission-mode", "-s", "--sandbox", "-a", "--ask-for-approval"];
  const out = [];
  for (let i = 0; i < list.length; i++) {
    if (lone.includes(list[i])) continue;
    if (paired.includes(list[i])) { i++; continue; }
    if (/^--(permission-mode|sandbox|ask-for-approval)=/.test(list[i])) continue;
    out.push(list[i]);
  }
  return out;
}

// How an agent takes a first prompt, when not as its last argument (OpenCode reads that as a folder).
const PROMPT = { opencode: (p) => ["--prompt", p], antigravity: (p) => ["--prompt-interactive", p] };

// The argv to start an agent: its run, with model / effort / permissions it understands.
// session: a past one to continue ({ id, live, here }), in the folder cwd.
export function agentArgv(agent, { model, effort, permission, prompt, session, cwd } = {}) {
  const flags = AGENT_FLAGS[agent.key];
  const run = [...agent.run];
  let argv = run;
  if (flags) {
    if (permission) argv = [argv[0], ...strip(argv.slice(1))];
    argv = [...argv, ...(model ? flags.model(model) : []), ...(effort ? flags.effort(effort) : []), ...(permission ? flags.permission(permission) : [])];
  }
  if (session && flags?.resume) argv = flags.resume(argv, session, cwd);
  return prompt ? [...argv, ...(PROMPT[agent.key]?.(prompt) ?? [prompt])] : argv;
}

// The AI reviewer: the agent run once, without a UI and unable to write; the prompt comes on stdin.
// Workbench → Agents → Reviewer keeps the default ({ agent, model, effort } in workbench.json "reviewer").
export const REVIEWERS = ["claude", "codex"];

export function reviewerArgv(agent, { model, effort } = {}) {
  const flags = AGENT_FLAGS[agent.key];
  const [program, ...rest] = agent.run;
  const tune = [...(model ? flags.model(model) : []), ...(effort ? flags.effort(effort) : [])];
  if (agent.key === "claude") return [program, ...strip(rest), "-p", "--permission-mode", "plan", ...tune];
  if (agent.key === "codex") return [program, "exec", ...strip(rest), "-s", "read-only", ...tune, "-"];
  return null;
}
