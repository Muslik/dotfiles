

// Workbench settings in the app home, shared by the workbench, worktrees and bitbucket-pr mods and
// ~/.claude/hooks/worktree-create.py. sync.py copies this file next to the mods that import it.
//   worktrees.json  { methods: [Method], default: id, repos: { <main>: last choices } }
//   workbench.json  { defaultAgent, agents: { <key>: { enabled, models, effort, permission } } }
// Placeholders in a method's commands are shell-quoted: {branch} {base} {path} {repo} {main} {dir}.

export const GIT_METHOD = {
  id: "git",
  name: "git worktree",
  builtIn: true,
  create: "git worktree add -b {branch} {dir}/{repo}/{branch} {base}",
  attach: "git worktree add {dir}/{repo}/{branch} {branch}",
  path: "echo {dir}/{repo}/{branch}",
  remove: "git worktree remove {path}",
  forceRemove: "git worktree remove --force {path}",
  pattern: "",
  dir: "~/.worktrees",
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

// readJson / writeJson / updateJson live in ./store.js.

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
  return String(template ?? "").replace(/\{(branch|base|path|repo|main|dir)\}/g, (_m, k) =>
    k === "dir" ? home(vars.dir ?? "~/.worktrees") : q(vars[k] ?? ""),
  );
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
  if (method.pattern && !patternError(method.pattern) && !new RegExp(method.pattern).test(branch))
    return `Doesn't match ${method.patternHint || method.pattern}`;
  return null;
}

// A command line and back, shell-style: single quotes ('\'' inside), "" for empty, double quotes and \ read too.
export const shellQuote = (a) => (a === "" ? "''" : /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`);
export const shellLine = (argv) => argv.map(shellQuote).join(" ");
export function shellWords(text) {
  const out = [];
  let cur = null,
    i = 0;
  const push = () => {
    if (cur !== null) out.push(cur);
    cur = null;
  };
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      push();
      i++;
      continue;
    }
    cur ??= "";
    if (c === "'") {
      const j = text.indexOf("'", i + 1);
      cur += text.slice(i + 1, j < 0 ? text.length : j);
      i = j < 0 ? text.length : j + 1;
    } else if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') {
        if (text[i] === "\\" && i + 1 < text.length) i++;
        cur += text[i++];
      }
      i++;
    } else if (c === "\\" && i + 1 < text.length) {
      cur += text[i + 1];
      i += 2;
    } else {
      cur += c;
      i++;
    }
  }
  push();
  return out;
}
