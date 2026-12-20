// @ts-check
import { exec } from "herdr";

// Git facts and edits. `repo` is { root, on }: a checkout, here or on another machine.
// Reads take no locks and write nothing under .git: a folder watch would see it and refresh again.
// Commits and anything that runs hooks or the network go through lib/git-ui/run.js (a background terminal).

/**
 * @typedef {import("herdr").ExecResult} ExecResult
 * @typedef {{ root: string, on?: string | null, dir?: string, name?: string }} Repo a checkout: its folder, the machine (null here)
 * @typedef {{ cwd: string, on?: string | null, timeout?: number }} Where
 * @typedef {"ADD" | "DELETE" | "MODIFY" | "CONFLICT" | "RENAME" | "COPY"} ChangeType
 * @typedef {{ path: string, type: ChangeType, x: string, y: string, check: 0 | 1 | 2, untracked: boolean, submodule?: boolean,
 *   conflict?: string, why?: string, recreated?: boolean, added?: number, removed?: number, binary?: boolean }} StatusFile
 *   `check`: 0 nothing staged, 1 all staged, 2 partly
 * @typedef {{ oid: string | null, branch: string | null, upstream: string | null, ahead: number, behind: number,
 *   files: StatusFile[], counted: boolean, own?: boolean }} Status
 * @typedef {{ name: string, note: string }} Side
 * @typedef {{ kind: string, title: string, ours: Side, theirs: Side, key: string, step?: number, steps?: number, head?: string }} Operation
 * @typedef {{ type: "ADDED" | "REMOVED" | "CONTEXT", source: number | null, destination: number | null, text: string }} DiffLine
 * @typedef {{ section: string | null, sourceLine: number, sourceSpan: number, destinationLine: number, destinationSpan: number,
 *   at: string, lines: DiffLine[], raw?: string[], patch?: string | null }} Hunk
 * @typedef {{ hunks: Hunk[], binary: boolean, truncated: boolean, text: string }} Diff
 * @typedef {{ path: string, from: string | null, type: ChangeType, added: number, removed: number, binary?: boolean }} ChangedFile
 * @typedef {{ sha: string, parents: string[], author: string, at: number, refs: string[], subject: string }} LogEntry
 * @typedef {{ sha: string, parents: string[], author: string, email: string, at: number, message: string, from: string }} CommitDetail
 * @typedef {{ name: string, local: boolean, sha: string, at: number, author: string, upstream: string, track: string,
 *   worktree: string, current: boolean, symref: string }} Branch
 * @typedef {{ name: string, ahead: number, behind: number, args: (force: boolean) => string[] }} PushPlan
 * @typedef {{ text: string, conflict?: false }} PlainPart
 * @typedef {{ conflict: true, ours: string, base: string | null, theirs: string, start: number, end?: number, text?: undefined }} ConflictBlock
 * @typedef {PlainPart | ConflictBlock} ConflictPart
 * @typedef {{ id: string, whole: boolean, text?: string, size?: number }} ConflictFile
 */

const READ = [
  "--no-optional-locks",
  "--literal-pathspecs",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.quotePath=false",
  "-c",
  "diff.noprefix=false",
  "-c",
  "diff.mnemonicPrefix=false",
  "-c",
  "log.showSignature=false",
];
const PLAIN = ["--no-color", "--no-ext-diff", "--no-textconv", "--src-prefix=a/", "--dst-prefix=b/"];
const CHUNK = 400;

/** @param {Repo} repo @param {string[]} args @returns {Promise<ExecResult>} */
const read = (repo, args, timeout = 60000) => exec("git", [...READ, ...args], { cwd: repo.root, on: repo.on, timeout });

/**
 * Runs a read-only git command in `cwd` (on machine `on`, null here) with the flags every read uses:
 * no locks, no fsmonitor, paths unquoted. The result as exec gives it.
 * @param {string[]} args
 * @param {Where} where
 * @returns {Promise<ExecResult>}
 */
export const git = (args, { cwd, on = null, timeout = 60000 }) => read({ root: cwd, on }, args, timeout);

/**
 * Like git(), but its output, or an error with git's message.
 * @param {string[]} args
 * @param {Where} where
 * @returns {Promise<string>}
 */
export async function gitText(args, where) {
  const r = await git(args, where);
  if (r.code !== 0) throw fail(r, args);
  return r.stdout;
}

/**
 * git()'s output, trimmed, or "" when git failed.
 * @param {string[]} args
 * @param {Where} where
 * @returns {Promise<string>}
 */
export const gitLine = async (args, where) => {
  const r = await git(args, where);
  return r.code === 0 ? r.stdout.trim() : "";
};
/** @param {ExecResult} r @param {string[]} args */
const fail = (r, args) => new Error((r.stderr || r.stdout || `git ${args[0]} failed`).trim());

/** @param {Repo} repo @param {string[]} args @returns {Promise<string>} */
async function text(repo, args, ok = [0]) {
  const r = await read(repo, args);
  if (!ok.includes(r.code)) throw fail(r, args);
  return r.stdout;
}

/** @param {Repo} repo @param {string[]} args @returns {Promise<string>} */
const line = async (repo, args) => {
  const r = await read(repo, args);
  return r.code === 0 ? r.stdout.trim() : "";
};

// A short local edit (index, files). Commits and anything that runs hooks or the network go through run.js.
/** @param {Repo} repo @param {string[]} args @returns {Promise<void>} */
async function edit(repo, args) {
  const r = await exec("git", ["--literal-pathspecs", ...args], { cwd: repo.root, on: repo.on, timeout: 60000 });
  if (r.code !== 0) throw fail(r, args);
}

/** @param {Repo} repo @param {string[]} args @param {string[]} paths */
async function editPaths(repo, args, paths) {
  for (let i = 0; i < paths.length; i += CHUNK) await edit(repo, [...args, "--", ...paths.slice(i, i + CHUNK)]);
}

// Text as a temporary file beside git, in pieces: one argument holds 128 KB on Linux. `use` gets its path.
const PIECE = 30000;
/**
 * @template T
 * @param {Repo} repo
 * @param {string} body
 * @param {(file: string) => Promise<T>} use
 * @returns {Promise<T>}
 */
async function withFile(repo, body, use) {
  /** @param {string} script @param {string[]} args */
  const sh = async (script, ...args) => {
    const r = await exec("sh", ["-c", script, "sh", ...args], { cwd: repo.root, on: repo.on });
    if (r.code !== 0) throw new Error(r.stderr.trim() || "Couldn't write a temporary file");
    return r.stdout;
  };
  const file = (await sh('mktemp "${TMPDIR:-/tmp}/herdr-git.XXXXXX"')).trim();
  try {
    const chars = [...body];
    for (let i = 0; i < chars.length; i += PIECE) await sh('printf %s "$2" >> "$1"', file, chars.slice(i, i + PIECE).join(""));
    return await use(file);
  } finally {
    await sh('rm -f "$1"', file).catch(() => {});
  }
}

/**
 * The checkout holding `cwd` (on machine `on`), or null when it isn't in one.
 * @param {string} cwd
 * @param {string | null} [on]
 * @returns {Promise<Repo & { dir: string, name: string } | null>}
 */
export async function openRepo(cwd, on) {
  const r = await exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir", "--git-dir"], { cwd, on });
  if (r.code !== 0) {
    if (/not a git repository/i.test(r.stderr)) return null;
    throw fail(r, ["rev-parse"]);
  }
  const [root, common, dir] = r.stdout.trim().split("\n");
  return { root, on, dir, name: (common.endsWith("/.git") ? common.slice(0, -5) : root).split("/").at(-1) };
}

/**
 * Makes `cwd` a new repository.
 * @param {string} cwd
 * @param {string | null} [on]
 * @returns {Promise<void>}
 */
export async function initRepo(cwd, on) {
  const r = await exec("git", ["init"], { cwd, on });
  if (r.code !== 0) throw fail(r, ["init"]);
}

// ---- working tree

/** @type {Record<string, string>} */
const CONFLICTS = {
  DD: "both deleted",
  AU: "added by one side",
  UD: "deleted by one side",
  UA: "added by one side",
  DU: "deleted by one side",
  AA: "both added",
  UU: "both changed",
};

/**
 * Reads `git status --porcelain=v2 -z --branch`: the branch, its upstream counts and the changed files.
 * @param {string} out
 * @returns {Status}
 */
export function parseStatus(out) {
  /** @type {Status} */
  const s = { oid: null, branch: null, upstream: null, ahead: 0, behind: 0, files: [], counted: false };
  for (const e of out.split("\0")) {
    if (e.startsWith("# branch.oid ")) s.oid = e.slice(13) === "(initial)" ? null : e.slice(13);
    else if (e.startsWith("# branch.head ")) s.branch = e.slice(14) === "(detached)" ? null : e.slice(14);
    else if (e.startsWith("# branch.upstream ")) s.upstream = e.slice(18);
    else if (e.startsWith("# branch.ab "))
      ((s.counted = true),
        ([s.ahead, s.behind] = e
          .slice(12)
          .split(" ")
          .map((n) => Math.abs(Number(n)))));
    else if (e.startsWith("? ")) s.files.push({ path: e.slice(2), type: "ADD", x: ".", y: "?", check: 0, untracked: true });
    else if (e.startsWith("1 ")) {
      const f = e.split(" "),
        [x, y] = f[1],
        path = f.slice(8).join(" ");
      const type = x === "A" || y === "A" ? "ADD" : x === "D" || y === "D" ? "DELETE" : "MODIFY";
      s.files.push({ path, type, x, y, check: x === "." ? 0 : y === "." ? 1 : 2, untracked: false, submodule: f[2][0] === "S" });
    } else if (e.startsWith("u ")) {
      const f = e.split(" ");
      s.files.push({ path: f.slice(10).join(" "), type: "CONFLICT", x: f[1][0], y: f[1][1], check: 0, untracked: false, conflict: f[1], why: CONFLICTS[f[1]] });
    }
  }
  // Its own remote branch: an upstream of the same name that still exists. A branch made from origin/main tracks
  // that one, and neither its counts nor a push belong there.
  s.own = Boolean(s.upstream && s.counted && s.upstream.slice(s.upstream.indexOf("/") + 1) === s.branch);
  return s;
}

/** @param {StatusFile[]} files @param {string} out */
function addStats(files, out) {
  const byPath = new Map(files.map((f) => [f.path, f]));
  for (const e of out.split("\0")) {
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(e);
    const f = m && byPath.get(m[3]);
    if (!f) continue;
    f.added = (f.added ?? 0) + (Number(m[1]) || 0);
    f.removed = (f.removed ?? 0) + (Number(m[2]) || 0);
    if (m[1] === "-") f.binary = true;
  }
}

/**
 * The working tree's status with line counts per file.
 * @param {Repo} repo
 * @returns {Promise<Status>}
 */
export async function loadStatus(repo) {
  const s = parseStatus(await text(repo, ["status", "--porcelain=v2", "-z", "--branch", "--no-renames", "--untracked-files=all"]));
  // A path deleted in the index and present again as a new file is one row, not two.
  /** @type {Map<string, StatusFile>} */
  const byPath = new Map();
  for (const f of s.files) {
    const old = byPath.get(f.path);
    if (old) Object.assign(old, { y: "?", check: 2, type: "MODIFY", recreated: true });
    else byPath.set(f.path, f);
  }
  s.files = [...byPath.values()];
  if (s.files.some((f) => !f.untracked)) {
    const [staged, unstaged] = await Promise.all([
      text(repo, ["diff", "--cached", "--numstat", "-z", "--no-renames"]),
      text(repo, ["diff", "--numstat", "-z", "--no-renames"]),
    ]);
    addStats(s.files, staged);
    addStats(s.files, unstaged);
  }
  return s;
}

const OP = `d=$(git rev-parse --absolute-git-dir) || exit 1
v() { [ -f "$1" ] && printf '%s=%s\\n' "$2" "$(head -n 1 "$1")"; }
if [ -d "$d/rebase-merge" ]; then echo op=rebase; v "$d/rebase-merge/head-name" head; v "$d/rebase-merge/onto" onto; v "$d/rebase-merge/msgnum" step; v "$d/rebase-merge/end" steps; v "$d/REBASE_HEAD" commit
elif [ -f "$d/rebase-apply/applying" ]; then echo op=am
elif [ -d "$d/rebase-apply" ]; then echo op=rebase; v "$d/rebase-apply/head-name" head; v "$d/rebase-apply/onto" onto; v "$d/rebase-apply/next" step; v "$d/rebase-apply/last" steps; v "$d/REBASE_HEAD" commit
elif [ -f "$d/MERGE_HEAD" ]; then echo op=merge; v "$d/MERGE_HEAD" commit; v "$d/MERGE_MSG" message
elif [ -f "$d/CHERRY_PICK_HEAD" ]; then echo op=cherry-pick; v "$d/CHERRY_PICK_HEAD" commit
elif [ -f "$d/REVERT_HEAD" ]; then echo op=revert; v "$d/REVERT_HEAD" commit
fi
exit 0`;

/** @param {Repo} repo @param {string} sha @returns {Promise<string>} */
const nameOf = async (repo, sha) =>
  (await line(repo, ["for-each-ref", "--points-at", sha, "--format=%(refname:short)", "refs/heads", "refs/remotes"]))
    .split("\n")
    .filter((n) => n && !n.endsWith("/HEAD"))[0] ?? sha.slice(0, 7);

// What a rebase was started onto, as it was typed: several branches can point at that commit.
/** @param {Repo} repo @param {string} sha @returns {Promise<string>} */
async function ontoName(repo, sha) {
  const log = await line(repo, ["reflog", "show", "-n", "200", "--format=%gs", "HEAD"]);
  const typed = log
    .split("\n")
    .map((l) => /\(start\): checkout (\S+)$/.exec(l)?.[1])
    .find(Boolean);
  return typed && !/^[0-9a-f]{40,}$/.test(typed) && (await line(repo, ["rev-parse", "-q", "--verify", `${typed}^{commit}`])) === sha
    ? typed
    : nameOf(repo, sha);
}

// The operation in progress, whoever started it, or null. ours / theirs name the sides of a conflict:
// in a rebase git's "ours" is the branch being rebased onto, so the sides go by branch, never by those words.
/**
 * The rebase, merge, am, cherry-pick or revert in progress, or null.
 * @param {Repo} repo
 * @param {string | null} branch the checked out branch
 * @returns {Promise<Operation | null>}
 */
export async function loadOperation(repo, branch) {
  const r = await exec("sh", ["-c", OP], { cwd: repo.root, on: repo.on });
  const v = Object.fromEntries(
    r.stdout
      .split("\n")
      .filter(Boolean)
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  );
  if (!v.op) return null;
  const subject = v.commit ? await line(repo, ["show", "-s", "--format=%h %s", v.commit]) : "";
  if (v.op === "rebase") {
    const onto = v.onto ? await ontoName(repo, v.onto) : "upstream",
      head = (v.head ?? "").replace(/^refs\/heads\//, "") || "HEAD";
    return {
      kind: "rebase",
      title: `Rebase ${head} onto ${onto}`,
      step: Number(v.step) || 0,
      steps: Number(v.steps) || 0,
      ours: { name: onto, note: "the new base" },
      theirs: { name: head, note: subject },
      key: `rebase ${v.onto} ${v.step}`,
      head,
    };
  }
  const here = { name: branch ?? "HEAD", note: "current branch" };
  if (v.op === "merge") {
    const name = /^Merge (?:remote-tracking )?branch '([^']+)'/.exec(v.message ?? "")?.[1] ?? (await nameOf(repo, v.commit));
    return { kind: "merge", title: `Merge ${name} into ${here.name}`, ours: here, theirs: { name, note: subject }, key: `merge ${v.commit}` };
  }
  if (v.op === "am") return { kind: "am", title: "Applying patches", ours: here, theirs: { name: "patch", note: "" }, key: "am" };
  const pick = v.op === "cherry-pick";
  return {
    kind: v.op,
    title: `${pick ? "Cherry-pick" : "Revert"} ${subject}`,
    ours: here,
    theirs: { name: pick ? "picked commit" : "before that commit", note: subject },
    key: `${v.op} ${v.commit}`,
  };
}

// ---- diffs

const MAX_LINES = 20000;

// Hunks with their own patch text (raw), so one hunk can be staged or reverted by `git apply`.
/**
 * Splits `git diff` output into hunks, each with its own patch (null for a new or deleted file).
 * @param {string} out
 * @param {string | null} [section] "staged" or "unstaged"
 * @returns {Diff}
 */
export function parseDiff(out, section = null) {
  /** @type {Hunk[]} */
  const hunks = [];
  /** @type {string[]} */
  let header = [];
  /** @type {Hunk} */
  let cur = null,
    o = 0,
    n = 0,
    count = 0,
    binary = false,
    truncated = false;
  const lines = out.split("\n");
  if (lines.at(-1) === "") lines.pop();
  for (const raw of lines) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)/.exec(raw);
    if (m) {
      cur = {
        section,
        sourceLine: +m[1],
        sourceSpan: m[2] == null ? 1 : +m[2],
        destinationLine: +m[3],
        destinationSpan: m[4] == null ? 1 : +m[4],
        at: m[5].trim(),
        lines: [],
        raw: [raw],
      };
      hunks.push(cur);
      o = cur.sourceLine;
      n = cur.destinationLine;
      continue;
    }
    if (!cur) {
      if (raw.startsWith("Binary files ")) binary = true;
      header.push(raw);
      continue;
    }
    cur.raw.push(raw);
    const c = raw[0];
    if (c === "\\") continue;
    if (++count > MAX_LINES) {
      truncated = true;
      if (c === "+") n++;
      else if (c === "-") o++;
      else {
        o++;
        n++;
      }
      continue;
    }
    const body = raw.slice(1).replace(/\r$/, "");
    if (c === "+") cur.lines.push({ type: "ADDED", source: null, destination: n++, text: body });
    else if (c === "-") cur.lines.push({ type: "REMOVED", source: o++, destination: null, text: body });
    else cur.lines.push({ type: "CONTEXT", source: o++, destination: n++, text: body });
  }
  const partial = !header.some((l) => /^(new|deleted) file mode/.test(l)) && !out.includes("\ufffd");
  for (const h of hunks) h.patch = partial ? `${[...header, ...h.raw].join("\n")}\n` : null;
  for (const h of hunks) delete h.raw;
  return { hunks, binary, truncated, text: out };
}

/** @param {Diff[]} diffs @returns {Diff} */
const join = (...diffs) => ({
  hunks: diffs.flatMap((d) => d.hunks),
  binary: diffs.some((d) => d.binary),
  truncated: diffs.some((d) => d.truncated),
  text: diffs.map((d) => d.text).join("\0"),
});

// An uncommitted file: what is staged, then what isn't.
/**
 * An uncommitted file's diff: its staged hunks, then its unstaged ones.
 * @param {Repo} repo
 * @param {StatusFile} f
 * @returns {Promise<Diff>}
 */
export async function wipDiff(repo, f) {
  const untracked = async () => parseDiff(await text(repo, ["diff", ...PLAIN, "--no-index", "--", "/dev/null", f.path], [0, 1]), "unstaged");
  if (f.untracked) return untracked();
  const [staged, unstaged] = await Promise.all([
    f.x === "." ? "" : text(repo, ["diff", "--cached", ...PLAIN, "--no-renames", "--", f.path]),
    f.y === "." || f.recreated ? "" : text(repo, ["diff", ...PLAIN, "--no-renames", "--", f.path]),
  ]);
  return join(parseDiff(staged, "staged"), f.recreated ? await untracked() : parseDiff(unstaged, "unstaged"));
}

/** @type {Record<string, ChangeType>} */
const TYPES = { A: "ADD", D: "DELETE", M: "MODIFY", T: "MODIFY", R: "RENAME", C: "COPY" };

// Files changed between two revisions; `to` null means the working tree.
/**
 * Files changed between two revisions, with line counts; `to` null means the working tree.
 * @param {Repo} repo
 * @param {string} from
 * @param {string | null} to
 * @returns {Promise<ChangedFile[]>}
 */
export async function changedFiles(repo, from, to) {
  const range = to ? [from, to] : [from];
  const [names, num] = await Promise.all([
    text(repo, ["diff", "--name-status", "-z", "-M", ...range]),
    text(repo, ["diff", "--numstat", "-z", "-M", ...range]),
  ]);
  /** @type {ChangedFile[]} */
  const files = [],
    n = names.split("\0");
  for (let i = 0; i + 1 < n.length; i++) {
    const type = TYPES[n[i][0]] ?? "MODIFY",
      first = n[++i];
    const second = type === "RENAME" || type === "COPY" ? n[++i] : null;
    files.push({ path: second ?? first, from: second ? first : null, type, added: 0, removed: 0 });
  }
  const byPath = new Map(files.map((f) => [f.path, f])),
    s = num.split("\0");
  for (let i = 0; i < s.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t([\s\S]*)$/.exec(s[i]);
    if (!m) continue;
    const f = byPath.get(m[3] === "" ? s[(i += 2)] : m[3]);
    if (f) Object.assign(f, { added: Number(m[1]) || 0, removed: Number(m[2]) || 0, binary: m[1] === "-" });
  }
  return files;
}

/**
 * One file's diff between two revisions (`to` null: the working tree).
 * @param {Repo} repo
 * @param {string} from
 * @param {string | null} to
 * @param {{ path: string, from?: string | null }} f
 * @returns {Promise<Diff>}
 */
export async function rangeDiff(repo, from, to, f) {
  const paths = f.from ? [f.from, f.path] : [f.path];
  return parseDiff(await text(repo, ["diff", ...PLAIN, "-M", from, ...(to ? [to] : []), "--", ...paths]));
}

// ---- history

const FIELDS = "%H%x1f%P%x1f%an%x1f%at%x1f%D%x1f%s%x1e";
/** Commits per page of history. */
export const PAGE = 200;

// "text", "@author", "path:src/x" (or path:"with spaces") in any mix; a commit hash alone finds that commit.
/**
 * A history search as git log arguments, or the commit hash it names.
 * @param {string} query
 * @returns {{ hash: string | null, args: string[], paths: string[] }}
 */
export function parseSearch(query) {
  /** @type {string[]} */
  const words = [],
    args = [],
    paths = [];
  for (const [w, quoted] of query.matchAll(/path:"([^"]+)"|\S+/g)) {
    if (quoted) paths.push(quoted);
    else if (w.length > 1 && w[0] === "@") args.push(`--author=${w.slice(1)}`);
    else if (w.length > 5 && w.startsWith("path:")) paths.push(w.slice(5));
    else words.push(w);
  }
  if (words.length === 1 && /^[0-9a-f]{7,64}$/i.test(words[0]) && !args.length && !paths.length) return { hash: words[0], args, paths };
  if (words.length) args.push(`--grep=${words.join(" ")}`);
  if (args.length) args.push("-i", "--fixed-strings");
  return { hash: null, args, paths };
}

/**
 * A page of history: of `rev`, or of every branch with `all`, filtered by a search.
 * @param {Repo} repo
 * @param {{ query?: string, all?: boolean, rev?: string, skip?: number, count?: number }} [options]
 * @returns {Promise<LogEntry[]>}
 */
export async function loadLog(repo, { query = "", all = false, rev = "HEAD", skip = 0, count = PAGE } = {}) {
  const s = parseSearch(query);
  if (s.hash && skip) return [];
  const revs = s.hash ? ["-n", "1", s.hash] : ["-n", String(count), `--skip=${skip}`, ...(all ? ["--topo-order", "--branches", "--remotes", "HEAD"] : [rev])];
  const r = await read(repo, ["log", `--format=${FIELDS}`, ...s.args, ...revs, "--", ...s.paths]);
  if (r.code !== 0) {
    if (s.hash || /does not have any commits|unknown revision|bad revision/.test(r.stderr)) return [];
    throw fail(r, ["log"]);
  }
  return r.stdout
    .split("\x1e")
    .map((e) => e.replace(/^\n/, ""))
    .filter(Boolean)
    .map((e) => {
      const [sha, parents, author, at, refs, subject] = e.split("\x1f");
      return {
        sha,
        parents: parents ? parents.split(" ") : [],
        author,
        at: Number(at) * 1000,
        refs: refs ? refs.split(", ").filter((n) => !n.endsWith("/HEAD")) : [],
        subject,
      };
    });
}

// Commits of a branch (the checked out one) that are on no remote.
/**
 * Shas of `rev`'s commits that are on no remote (at most 1000).
 * @param {Repo} repo
 * @param {string} [rev]
 * @returns {Promise<Set<string>>}
 */
export async function unpushed(repo, rev = "HEAD") {
  if (!(await line(repo, ["remote"]))) return new Set();
  return new Set((await line(repo, ["rev-list", "-n", "1000", rev, "--not", "--remotes"])).split("\n").filter(Boolean));
}

/**
 * One commit's author, message and parents; `from` is its first parent, or the empty tree for a root commit.
 * @param {Repo} repo
 * @param {string} sha
 * @returns {Promise<CommitDetail>}
 */
export async function loadCommit(repo, sha) {
  const [body, empty] = await Promise.all([
    text(repo, ["show", "-s", "--format=%H%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%B", sha]),
    line(repo, ["hash-object", "-t", "tree", "/dev/null"]),
  ]);
  const [full, parents, author, email, at, ...message] = body.split("\x1f");
  const list = parents ? parents.split(" ") : [];
  return { sha: full, parents: list, author, email, at: Number(at) * 1000, message: message.join("\x1f").trim(), from: list[0] ?? empty };
}

/**
 * The last commit's message.
 * @param {Repo} repo
 * @returns {Promise<string>}
 */
export const lastMessage = (repo) => line(repo, ["show", "-s", "--format=%B", "HEAD"]);

// A web page for a commit, for the hosts whose addresses are known; null otherwise.
/**
 * A web page for a commit on the repo's remote (origin first), or null.
 * @param {Repo} repo
 * @param {string} sha
 * @returns {Promise<string | null>}
 */
export async function commitUrl(repo, sha) {
  const remotes = (await line(repo, ["remote"])).split("\n").filter(Boolean);
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  return remote ? webUrl(await line(repo, ["remote", "get-url", remote]), sha) : null;
}

/**
 * A commit's web page from a remote's address (GitHub, GitLab, Bitbucket), or null for other hosts.
 * @param {string} url
 * @param {string} sha
 * @returns {string | null}
 */
export function webUrl(url, sha) {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|[^@/\s]+@)([^:/]+)(?::\d+(?=\/))?[:/](.+?)(?:\.git)?\/?$/.exec(url);
  if (!m) return null;
  const [, host, path] = m;
  if (/(^|\.)github\./.test(host)) return `https://${host}/${path}/commit/${sha}`;
  if (/(^|\.)gitlab\./.test(host)) return `https://${host}/${path}/-/commit/${sha}`;
  if (host === "bitbucket.org") return `https://${host}/${path}/commits/${sha}`;
  if (/(^|\.)bitbucket\./.test(host)) {
    const p = /^(?:scm\/)?(~?[^/]+)\/([^/]+)$/.exec(path);
    if (!p) return null;
    return `https://${host}/${p[1][0] === "~" ? `users/${p[1].slice(1)}` : `projects/${p[1]}`}/repos/${p[2]}/commits/${sha}`;
  }
  return null;
}

// ---- branches

/**
 * Local and remote branches, newest commit first, without symbolic refs.
 * @param {Repo} repo
 * @returns {Promise<Branch[]>}
 */
export async function loadBranches(repo) {
  const format = ["refname", "objectname", "committerdate:unix", "authorname", "upstream:short", "upstream:track,nobracket", "worktreepath", "HEAD", "symref"]
    .map((f) => `%(${f})`)
    .join("%1f");
  const out = await text(repo, ["for-each-ref", "--sort=-committerdate", `--format=${format}`, "refs/heads", "refs/remotes"]);
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [ref, sha, at, author, upstream, track, worktree, head, symref] = l.split("\x1f");
      const local = ref.startsWith("refs/heads/");
      return { name: ref.slice(local ? 11 : 13), local, sha, at: Number(at) * 1000, author, upstream, track, worktree, current: head === "*", symref };
    })
    .filter((b) => !b.symref);
}

/**
 * Whether `name` can be a branch's name.
 * @param {Repo} repo
 * @param {string} name
 * @returns {Promise<boolean>}
 */
export const validBranch = async (repo, name) => (await read(repo, ["check-ref-format", "--branch", name])).code === 0 && !name.startsWith("-");

/**
 * HEAD's sha, or "" before the first commit.
 * @param {Repo} repo
 * @returns {Promise<string>}
 */
export const head = (repo) => line(repo, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]);
/**
 * Every ref and its sha in one string: changes when any ref moves.
 * @param {Repo} repo
 * @returns {Promise<string>}
 */
export const refsKey = (repo) => line(repo, ["for-each-ref", "--format=%(objectname)%(refname)"]);

// Checkouts of this repository: their folders.
/**
 * The folders of this repository's checkouts.
 * @param {Repo} repo
 * @returns {Promise<string[]>}
 */
export async function worktreePaths(repo) {
  return (await line(repo, ["worktree", "list", "--porcelain"]))
    .split("\n")
    .filter((l) => l.startsWith("worktree "))
    .map((l) => l.slice(9));
}

// Where a push goes: always a branch of the same name, on the remote git is told to push to, else the upstream's, else
// origin. ahead / behind count against that branch; behind > 0 means only a force push could replace it.
/**
 * Where the checked out branch pushes, how far ahead and behind it is there, and the push's arguments.
 * @param {Repo} repo
 * @param {Status} status
 * @returns {Promise<PushPlan>}
 */
export async function pushPlan(repo, status) {
  const b = status.branch;
  if (!b) throw new Error("No branch is checked out: create one to push");
  /** @param {string} key */
  const config = (key) => line(repo, ["config", "--get", key]);
  const [remotes, pushRemote, pushDefault, tracked] = await Promise.all([
    line(repo, ["remote"]),
    config(`branch.${b}.pushRemote`),
    config("remote.pushDefault"),
    config(`branch.${b}.remote`),
  ]);
  const names = remotes.split("\n").filter(Boolean);
  const remote = [pushRemote, pushDefault, tracked, "origin", names[0]].find((n) => n && names.includes(n));
  if (!remote) throw new Error("This repository has no remote to push to");
  const ref = `refs/remotes/${remote}/${b}`,
    there = await line(repo, ["rev-parse", "-q", "--verify", ref]);
  const [ahead, behind] = there ? (await text(repo, ["rev-list", "--left-right", "--count", `HEAD...${ref}`])).trim().split(/\s+/).map(Number) : [1, 0];
  const track = !status.own && !pushRemote && !pushDefault;
  /** @param {boolean} force */
  const args = (force) => [
    "push",
    ...(force ? ["--force-with-lease", "--force-if-includes"] : []),
    ...(track ? ["-u"] : []),
    remote,
    `refs/heads/${b}:refs/heads/${b}`,
  ];
  return { name: `${remote}/${b}`, ahead, behind, args };
}

// What the checked out branch has to push and to pull. Against its own remote branch, else its commits on no remote;
// one made from origin/main pulls from there.
/**
 * Commits to push and to pull for the checked out branch.
 * @param {Status | null} s
 * @param {number} [unpushed] its commits on no remote, when it has no remote branch of its own
 * @returns {{ ahead: number, behind: number }}
 */
export function syncCounts(s, unpushed = 0) {
  if (!s) return { ahead: 0, behind: 0 };
  return { ahead: s.own ? s.ahead : unpushed, behind: s.upstream ? s.behind : 0 };
}

// The one action the Changes pane's git bar offers: commit what is staged (push beside it, quiet), else pull what the
// remote has (before pushing, as git would require), else push; nothing when all is in sync.
/**
 * The git bar's main action (commit, pull, push or none) and a quiet one beside it.
 * @param {{ staged?: number, ahead?: number, behind?: number }} [counts]
 * @returns {{ main: "commit" | "pull" | "push" | null, quiet: "push" | null }}
 */
export function barAction({ staged = 0, ahead = 0, behind = 0 } = {}) {
  if (staged) return { main: "commit", quiet: ahead ? "push" : null };
  if (behind) return { main: "pull", quiet: null };
  if (ahead) return { main: "push", quiet: null };
  return { main: null, quiet: null };
}

// A fetch nobody waits for (the Changes pane's, every few minutes): never asks for a password, gives up after a minute.
/**
 * Fetches and prunes without asking for a password; a minute at most.
 * @param {Repo} repo
 * @returns {Promise<void>}
 */
export async function quietFetch(repo) {
  const r = await exec("sh", ["-c", "GIT_TERMINAL_PROMPT=0 git fetch --prune --quiet"], { cwd: repo.root, on: repo.on, timeout: 60000 });
  if (r.code !== 0) throw fail(r, ["fetch"]);
}

// ---- staging and reverting

/**
 * How many files have something staged.
 * @param {StatusFile[]} files
 * @returns {number}
 */
export const stagedCount = (files) => files.filter((f) => f.check !== 0).length;

/**
 * Stages these paths whole.
 * @param {Repo} repo
 * @param {string[]} paths
 * @returns {Promise<void>}
 */
export const stage = (repo, paths) => editPaths(repo, ["add", "-A"], paths);
/**
 * Unstages these paths.
 * @param {Repo} repo
 * @param {string[]} paths
 * @param {boolean} born whether HEAD has a commit
 * @returns {Promise<void>}
 */
export const unstage = (repo, paths, born) => editPaths(repo, born ? ["restore", "--staged"] : ["rm", "-q", "-f", "--cached"], paths);

/** @param {Repo} repo @param {string} patch @param {string[]} flags @returns {Promise<void>} */
const apply = (repo, patch, flags) =>
  withFile(repo, patch, async (file) => {
    const r = await exec("git", ["apply", "--whitespace=nowarn", ...flags, file], { cwd: repo.root, on: repo.on });
    if (r.code !== 0) throw new Error(`The file changed meanwhile: ${r.stderr.trim()}`);
  });
/**
 * Stages one hunk.
 * @param {Repo} repo
 * @param {Hunk} h
 * @returns {Promise<void>}
 */
export const stageHunk = (repo, h) => apply(repo, h.patch, ["--cached"]);
/**
 * Unstages one hunk.
 * @param {Repo} repo
 * @param {Hunk} h
 * @returns {Promise<void>}
 */
export const unstageHunk = (repo, h) => apply(repo, h.patch, ["--cached", "--reverse"]);
/**
 * Takes one hunk out of the working tree.
 * @param {Repo} repo
 * @param {Hunk} h
 * @returns {Promise<void>}
 */
export const revertHunk = (repo, h) => apply(repo, h.patch, ["--reverse"]);

// A file the last commit doesn't have: reverting deletes it.
/**
 * Whether the last commit lacks this file, so reverting deletes it.
 * @param {{ untracked?: boolean, x?: string, y?: string }} f
 * @returns {boolean}
 */
export const isNew = (f) => f.untracked || f.x === "A" || f.y === "A";

// Files back as in the last commit; new ones are deleted. `status` is what the person was shown and agreed to.
/**
 * Puts files back as in the last commit, deleting new ones; refuses when the repo changed since `status`.
 * @param {Repo} repo
 * @param {StatusFile[]} files
 * @param {Status} status
 * @returns {Promise<void>}
 */
export async function revertFiles(repo, files, status) {
  const now = await loadStatus(repo),
    byPath = new Map(now.files.map((f) => [f.path, f])),
    born = Boolean(status.oid);
  if (now.oid !== status.oid || files.some((f) => !byPath.has(f.path) || isNew(byPath.get(f.path)) !== isNew(f) || byPath.get(f.path).conflict))
    throw new Error("The repository changed meanwhile, nothing was reverted. Look again and retry.");
  const fresh = files.filter((f) => isNew(f) || !born).map((f) => f.path);
  const tracked = files.filter((f) => !fresh.includes(f.path)).map((f) => f.path);
  if (tracked.length) await editPaths(repo, ["restore", "--source=HEAD", "--staged", "--worktree"], tracked);
  const staged = files.filter((f) => fresh.includes(f.path) && !f.untracked).map((f) => f.path);
  if (staged.length) await editPaths(repo, ["rm", "-q", "-f", "--cached"], staged);
  if (fresh.length) await editPaths(repo, ["clean", "-q", "-f"], fresh);
}

/**
 * Moves the branch to `sha` (git reset --soft, --mixed or --hard).
 * @param {Repo} repo
 * @param {string} sha
 * @param {string} mode
 * @returns {Promise<void>}
 */
export const resetTo = (repo, sha, mode) => edit(repo, ["reset", "-q", `--${mode}`, sha]);
/**
 * Renames a local branch.
 * @param {Repo} repo
 * @param {string} from
 * @param {string} to
 * @returns {Promise<void>}
 */
export const renameBranch = (repo, from, to) => edit(repo, ["branch", "-m", from, to]);
/**
 * Deletes a local branch; `force` also when it isn't merged.
 * @param {Repo} repo
 * @param {string} name
 * @param {boolean} force
 * @returns {Promise<void>}
 */
export const deleteBranch = (repo, name, force) => edit(repo, ["branch", force ? "-D" : "-d", "--", name]);

// ---- conflicts

const HASH = 'git hash-object --no-filters -- "$1"';
const LINK = "120000",
  SUBMODULE = "160000";

// The sides git still holds for a conflicted path: { stage: { mode, sha } }, empty once it is resolved.
/** @param {Repo} repo @param {string} path @returns {Promise<Record<string, { mode: string, sha: string }>>} */
async function stages(repo, path) {
  /** @type {Record<string, { mode: string, sha: string }>} */
  const out = {};
  for (const e of (await text(repo, ["ls-files", "-u", "-z", "--", path])).split("\0").filter(Boolean)) {
    const [mode, sha, stage] = e.slice(0, e.indexOf("\t")).split(" ");
    out[stage] = { mode, sha };
  }
  return out;
}

// A conflicted file's text with its id, to write it back only if nobody changed it meanwhile.
// `whole`: there is no text to merge (a link, a submodule, a binary).
/**
 * A conflicted file's text and id, `whole` when it has no text to merge; null when the file is gone.
 * @param {Repo} repo
 * @param {string} path
 * @returns {Promise<ConflictFile | null>}
 */
export async function readConflict(repo, path) {
  const modes = Object.values(await stages(repo, path)).map((s) => s.mode);
  if (modes.includes(LINK) || modes.includes(SUBMODULE)) return { id: modes.join(), whole: true };
  const size = Number(/: (\d+)$/.exec(await line(repo, ["check-attr", "conflict-marker-size", "--", path]))?.[1]) || 7;
  const r = await exec("sh", ["-c", `[ -f "$1" ] || exit 3; ${HASH} && cat -- "$1"`, "sh", path], { cwd: repo.root, on: repo.on });
  if (r.code === 3) return null;
  if (r.code !== 0) throw new Error(r.stderr.trim());
  const at = r.stdout.indexOf("\n"),
    body = r.stdout.slice(at + 1);
  return { id: r.stdout.slice(0, at), text: body, size, whole: body.includes("\0") || body.includes("\ufffd") };
}

// Writes in place, keeping the file's mode, then marks it resolved. False: it changed on disk since it was read.
/**
 * Writes a resolved file and stages it, unless it changed since it was read (then false).
 * @param {Repo} repo
 * @param {string} path
 * @param {string} body
 * @param {string} id the id readConflict gave
 * @returns {Promise<boolean>}
 */
export async function resolveText(repo, path, body, id) {
  return withFile(repo, body, async (file) => {
    const r = await exec("sh", ["-c", `[ "$(${HASH})" = "$3" ] || exit 9; cat "$2" > "$1" && git --literal-pathspecs add -- "$1"`, "sh", path, file, id], {
      cwd: repo.root,
      on: repo.on,
    });
    if (r.code === 9) return false;
    if (r.code !== 0) throw new Error(r.stderr.trim());
    return true;
  });
}

// The whole file from one side (stage 2 or 3); a side without the file deletes it.
/**
 * Resolves a conflicted file with one side whole: 2 ours, 3 theirs.
 * @param {Repo} repo
 * @param {{ path: string }} f
 * @param {2 | 3} side
 * @returns {Promise<void>}
 */
export async function resolveSide(repo, f, side) {
  const all = await stages(repo, f.path),
    mine = all[side];
  if (!Object.keys(all).length) throw new Error(`${f.path} is already resolved`);
  if (!mine) return edit(repo, ["rm", "-q", "-f", "--", f.path]);
  // The index decides which commit a submodule is at; its folder follows with `git submodule update`.
  if (mine.mode === SUBMODULE) return edit(repo, ["update-index", "--cacheinfo", `${mine.mode},${mine.sha},${f.path}`]);
  await edit(repo, ["checkout", side === 2 ? "--ours" : "--theirs", "--", f.path]);
  await edit(repo, ["add", "--", f.path]);
}

// The same merge with what both sides started from (diff3), cut like splitConflicts; empty when git can't tell.
/**
 * The file's conflicts redone with their base (diff3), as splitConflicts parts; empty when git can't tell.
 * @param {Repo} repo
 * @param {string} path
 * @returns {Promise<ConflictPart[]>}
 */
export async function conflictBases(repo, path) {
  const r = await read(repo, ["merge-file", "-p", "--diff3", "--marker-size=7", "--object-id", `:2:${path}`, `:1:${path}`, `:3:${path}`]);
  return r.code >= 0 && r.code < 128 ? splitConflicts(r.stdout) : [];
}

// The base of one conflict block. diff3 cuts blocks differently than the file on disk (close ones apart, shared
// edges kept), so it is the shortest run of diff3 parts holding both of the block's sides.
/**
 * The base text of one conflict block, found among conflictBases' parts; null when none holds both its sides.
 * @param {ConflictPart[]} parts
 * @param {{ ours: string, theirs: string }} card
 * @returns {string | null}
 */
export function baseFor(parts, card) {
  /** @param {ConflictPart[]} run @param {"ours" | "theirs" | "base"} side */
  const join = (run, side) => run.map((p) => (p.conflict ? (p[side] ?? "") : p.text)).join("");
  let loose = null;
  for (let size = 1; size <= 17; size += 2) {
    for (let i = 0; i + size <= parts.length; i++) {
      const run = parts.slice(i, i + size);
      if (!run[0].conflict || !run.at(-1).conflict) continue;
      const ours = join(run, "ours"),
        theirs = join(run, "theirs");
      if (ours === card.ours && theirs === card.theirs) return join(run, "base");
      if (card.ours && card.theirs && ours.includes(card.ours) && theirs.includes(card.theirs)) loose ??= join(run, "base");
    }
  }
  return loose;
}

// Text cut at conflict markers: { text } and { conflict, ours, base, theirs, start, end } (offsets of the whole block).
/**
 * Cuts text at conflict markers into plain parts and conflict blocks.
 * @param {string} body
 * @param {number} [size] the markers' length
 * @returns {ConflictPart[]}
 */
export function splitConflicts(body, size = 7) {
  /** @type {ConflictPart[]} */
  const parts = [];
  const mark = (/** @type {string} */ c) => new RegExp(`^${c}{${size}}( |$)`),
    [open, base, close] = ["<", "\\|", ">"].map(mark),
    middle = "=".repeat(size);
  let at = 0,
    plain = 0;
  /** @type {ConflictBlock} */
  let cur = null;
  /** @type {"ours" | "base" | "theirs"} */
  let side = null;
  for (const raw of body.split(/(?<=\n)/)) {
    const l = raw.replace(/\r?\n$/, "");
    if (open.test(l)) ((cur = { conflict: true, ours: "", base: null, theirs: "", start: at }), (side = "ours"));
    else if (cur && side === "ours" && base.test(l)) ((cur.base = ""), (side = "base"));
    else if (cur && side !== "theirs" && l === middle) side = "theirs";
    else if (cur && side === "theirs" && close.test(l)) {
      if (cur.start > plain) parts.push({ text: body.slice(plain, cur.start) });
      cur.end = at + raw.length;
      parts.push(cur);
      plain = cur.end;
      cur = null;
    } else if (cur) cur[side] += raw;
    at += raw.length;
  }
  if (plain < body.length) parts.push({ text: body.slice(plain) });
  return parts;
}
/**
 * Whether text still has conflict markers.
 * @param {string} body
 * @param {number} [size]
 * @returns {boolean}
 */
export const hasMarkers = (body, size = 7) => new RegExp(`^(<{${size}}|>{${size}})( |\\r?$)`, "m").test(body);
