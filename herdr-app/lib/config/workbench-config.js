// @ts-check
// Workbench settings in the app home, shared by the workbench, worktrees and bitbucket-pr mods and
// ~/.claude/hooks/worktree-create.py. sync.py copies this file next to the mods that import it.
//   worktrees.json  { methods: [Method], default: id, repos: { <main>: last choices } }
//   workbench.json  { defaultAgent, agents: { <key>: { enabled, models, effort, permission } } }
// Placeholders in a method's commands are shell-quoted: {branch} {base} {path} {repo} {main} {dir}.

/**
 * A way to make worktrees: shell command templates with {branch} {base} {path} {repo} {main} {dir}.
 * @typedef {{ id: string, name: string, builtIn?: boolean, create?: string, attach?: string, path?: string, remove?: string,
 *   forceRemove?: string, pattern?: string, patternHint?: string, dir?: string, [more: string]: any }} Method
 * @typedef {{ methods?: Method[], default?: string, tool?: Partial<Method>, repos?: Record<string, { method?: string, base?: string }>, [more: string]: any }} SavedMethods worktrees.json
 */

/** The built-in method: plain `git worktree`. @type {Method} */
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

/** A method's editable fields: key, label, placeholder. @type {[keyof Method & string, string, string][]} */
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

/**
 * Every method: git first, then the saved ones (an old single { tool } becomes "wt").
 * @param {SavedMethods | null | undefined} saved
 * @returns {Method[]}
 */
export function methodsOf(saved) {
  /** @type {Method[]} */
  const own = [...(saved?.methods ?? [])];
  if (!own.length && saved?.tool) own.push({ id: "wt", name: "wt", ...saved.tool });
  return [GIT_METHOD, ...own.filter((m) => m.id !== "git")];
}

/**
 * The id of the default method, "git" when the saved one is gone.
 * @param {SavedMethods | null | undefined} saved
 * @returns {string}
 */
export function defaultMethodId(saved) {
  const methods = methodsOf(saved);
  const wanted = saved?.default ?? (saved?.tool ? "wt" : "git");
  return methods.some((m) => m.id === wanted) ? wanted : "git";
}

/**
 * Method `id` (else the default), with git's commands filling the fields it leaves out.
 * @param {SavedMethods | null | undefined} saved
 * @param {string | null} [id]
 * @returns {Method}
 */
export function methodOf(saved, id) {
  const methods = methodsOf(saved);
  const m = methods.find((x) => x.id === (id ?? defaultMethodId(saved))) ?? GIT_METHOD;
  return { ...GIT_METHOD, pattern: "", builtIn: false, ...m };
}

/**
 * The saved file in the methods shape (drops the old single { tool }).
 * @param {SavedMethods | null | undefined} saved
 * @returns {SavedMethods & { methods: Method[], default: string }}
 */
export function normalized(saved) {
  const methods = methodsOf(saved).filter((m) => !m.builtIn);
  const { tool: _old, ...rest } = saved ?? {};
  return { ...rest, methods, default: defaultMethodId(saved) };
}

/** @param {unknown} s */
const q = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;
/** @param {string | null | undefined} s */
const home = (s) => String(s ?? "").replace(/^~(?=\/|$)/, '"$HOME"');

/**
 * Fills a command template's placeholders, shell-quoted ({dir} keeps ~ as $HOME).
 * @param {string | null | undefined} template
 * @param {Partial<Record<"branch" | "base" | "path" | "repo" | "main" | "dir", string>>} vars
 * @returns {string}
 */
export function fill(template, vars) {
  return String(template ?? "").replace(/\{(branch|base|path|repo|main|dir)\}/g, (_m, /** @type {keyof typeof vars} */ k) =>
    k === "dir" ? home(vars.dir ?? "~/.worktrees") : q(vars[k] ?? ""),
  );
}

/**
 * Why branch name pattern `pattern` isn't a valid regex, or null.
 * @param {string | null | undefined} pattern
 * @returns {string | null}
 */
export function patternError(pattern) {
  if (!pattern) return null;
  try {
    new RegExp(pattern);
    return null;
  } catch (e) {
    return `Branch name pattern: ${String(/** @type {Error} */ (e)?.message ?? e)}`;
  }
}

/**
 * What is wrong with branch name `branch` for `method`, or null.
 * @param {Pick<Method, "pattern" | "patternHint">} method
 * @param {string | null | undefined} branch
 * @returns {string | null}
 */
export function nameError(method, branch) {
  if (!branch) return "Name the branch";
  if (/\s/.test(branch)) return "No spaces in a branch name";
  if (method.pattern && !patternError(method.pattern) && !new RegExp(method.pattern).test(branch))
    return `Doesn't match ${method.patternHint || method.pattern}`;
  return null;
}

// A command line and back, shell-style: single quotes ('\'' inside), "" for empty, double quotes and \ read too.
/** One word, quoted for the shell when it needs it. @param {string} a @returns {string} */
export const shellQuote = (a) => (a === "" ? "''" : /^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replaceAll("'", `'\\''`)}'`);
/** A command line of `argv`. @param {string[]} argv @returns {string} */
export const shellLine = (argv) => argv.map(shellQuote).join(" ");
/**
 * The words of command line `text`, shell-style.
 * @param {string} text
 * @returns {string[]}
 */
export function shellWords(text) {
  /** @type {string[]} */
  const out = [];
  /** @type {string | null} */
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
