import { exec, appHome } from "herdr";
import { parseDiff as withPatches } from "./lib/clients/git.js";
import { git as runGit } from "./lib/clients/git.js";

// The local source of the review window: a worktree's changes as git trees. The working tree (with
// untracked files, minus ignored ones) is written as a tree object through a throwaway index, so every
// scope is a plain tree-to-tree diff and a "review sent" snapshot is just that tree's id.

/**
 * @typedef {import("herdr").ExecResult} ExecResult
 * @typedef {import("./lib/clients/git.js").Hunk} GitHunk
 * @typedef {import("./lib/review/review-core.js").Hunk} ReviewHunk
 * @typedef {"ADD" | "DELETE" | "MODIFY" | "RENAME" | "COPY"} FileType
 * @typedef {{ path: string, from: string | null, type: FileType, added: number, removed: number, binary: boolean, blob: string }} LocalFile
 *   a file changed between two trees; blob: the new side's object id ("deleted" when gone)
 * @typedef {{ base: string | null, head: string | null, mergeBase: string | null }} Revisions
 * @typedef {{ line: number, gone: boolean }} Mapped
 */

/**
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<ExecResult>}
 */
const git = (cwd, args, timeout = 60000) => runGit(args, { cwd, timeout });

/**
 * @param {string} cwd
 * @param {string[]} args
 * @param {number} [timeout]
 */
async function out(cwd, args, timeout) {
  const r = await git(cwd, args, timeout);
  if (r.code !== 0) throw new Error((r.stderr || r.stdout || `git ${args[0]} failed`).trim());
  return r.stdout;
}

/** @param {ExecResult} r */
const line = (r) => (r.code === 0 ? r.stdout.trim() : "");

// The working tree as a tree object: the real index copied (its stat cache keeps `add -A` fast), then
// every change added to the copy. The real index and the files stay as they were.
const SNAPSHOT = [
  'idx=$(mktemp -u "${TMPDIR:-/tmp}/herdr-review.XXXXXX")',
  "trap 'rm -f \"$idx\"' EXIT",
  "src=$(git rev-parse --git-path index)",
  'if [ -f "$src" ]; then cp "$src" "$idx"; else GIT_INDEX_FILE="$idx" git read-tree HEAD 2>/dev/null; fi',
  'GIT_INDEX_FILE="$idx" git add -A . >/dev/null 2>&1',
  'GIT_INDEX_FILE="$idx" git write-tree',
].join("\n");

/**
 * The working tree (untracked files included, ignored ones not) written as a tree object; its id.
 * @param {string} root
 */
export async function worktreeTree(root) {
  const r = await exec("sh", ["-c", SNAPSHOT], { cwd: root, timeout: 120000 });
  const tree = r.stdout.trim();
  if (r.code !== 0 || !/^[0-9a-f]{40,64}$/.test(tree)) throw new Error((r.stderr || "Couldn't read the working tree").trim());
  return tree;
}

/**
 * Whether `object` (a tree or commit id) is still in the repository.
 * @param {string} root
 * @param {string | null | undefined} object
 */
export async function exists(root, object) {
  return Boolean(object) && (await git(root, ["cat-file", "-e", object])).code === 0;
}

/**
 * The branch this one is compared with: origin's default, else master / main.
 * @param {string} root
 * @returns {Promise<string | null>}
 */
export async function baseBranch(root) {
  const head = line(await git(root, ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]));
  if (head) return head;
  for (const name of ["origin/master", "origin/main", "master", "main"]) {
    if ((await git(root, ["rev-parse", "-q", "--verify", `${name}^{commit}`])).code === 0) return name;
  }
  return null;
}

/**
 * The base branch, HEAD and their merge base.
 * @param {string} root
 * @returns {Promise<Revisions>}
 */
export async function revisions(root) {
  const base = await baseBranch(root);
  const [head, mergeBase] = await Promise.all([
    git(root, ["rev-parse", "-q", "--verify", "HEAD^{commit}"]).then(line),
    base ? git(root, ["merge-base", "HEAD", base]).then(line) : "",
  ]);
  return { base, head: head || null, mergeBase: mergeBase || null };
}

/** @type {Record<string, FileType>} */
const TYPES = { A: "ADD", D: "DELETE", M: "MODIFY", T: "MODIFY", R: "RENAME", C: "COPY" };

/**
 * Changed files between two trees: { path, from, type, added, removed, blob } (blob: the new side's id).
 * @param {string} root
 * @param {string} from
 * @param {string} to
 * @returns {Promise<LocalFile[]>}
 */
export async function changedFiles(root, from, to) {
  const [raw, num] = await Promise.all([
    out(root, ["diff", "--raw", "-z", "-M", "--no-abbrev", from, to]),
    out(root, ["diff", "--numstat", "-z", "-M", from, to]),
  ]);
  /** @type {LocalFile[]} */
  const files = [];
  const parts = raw.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const meta = parts[i];
    if (!meta.startsWith(":")) continue;
    const [, , , blob, status] = meta.slice(1).split(" ");
    const type = TYPES[status[0]] ?? "MODIFY";
    const first = parts[++i];
    const second = type === "RENAME" || type === "COPY" ? parts[++i] : null;
    files.push({ path: second ?? first, from: second ? first : null, type, added: 0, removed: 0, binary: false, blob: type === "DELETE" ? "deleted" : blob });
  }
  const byPath = new Map(files.map((f) => [f.path, f]));
  const n = num.split("\0");
  for (let i = 0; i < n.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(n[i]);
    if (!m) continue;
    const path = m[3] === "" ? ((i += 2), n[i]) : m[3];
    const f = byPath.get(path);
    if (!f) continue;
    f.binary = m[1] === "-";
    f.added = Number(m[1]) || 0;
    f.removed = Number(m[2]) || 0;
  }
  return files;
}

/**
 * A unified diff in the review's shape: hunks of ADDED / REMOVED / CONTEXT lines with both line numbers.
 * @param {string} text
 * @returns {{ hunks: ReviewHunk[], binary: boolean, threads: [] }}
 */
export function parseDiff(text) {
  /** @type {ReviewHunk[]} */
  const hunks = [];
  let binary = false,
    /** @type {ReviewHunk | null} */
    cur = null,
    o = 0,
    n = 0;
  for (const raw of text.split("\n")) {
    const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (m) {
      cur = { sourceLine: +m[1], sourceSpan: m[2] == null ? 1 : +m[2], destinationLine: +m[3], destinationSpan: m[4] == null ? 1 : +m[4], lines: [] };
      hunks.push(cur);
      o = cur.sourceLine;
      n = cur.destinationLine;
      continue;
    }
    if (!cur) {
      if (/^Binary files /.test(raw)) binary = true;
      continue;
    }
    const c = raw[0],
      text = raw.slice(1);
    if (c === "+") cur.lines.push({ type: "ADDED", source: null, destination: n++, text });
    else if (c === "-") cur.lines.push({ type: "REMOVED", source: o++, destination: null, text });
    else if (c === " ") cur.lines.push({ type: "CONTEXT", source: o++, destination: n++, text });
  }
  return { hunks, binary, threads: [] };
}

/**
 * One file's diff between two trees. With each hunk's own patch (git/git.js), so one hunk can be reverted: a/ b/ prefixes whatever the person's config says.
 * @param {string} root
 * @param {string} from
 * @param {string} to
 * @param {{ path: string, from?: string | null }} file
 * @returns {Promise<import("./lib/clients/git.js").Diff & { threads: [] }>}
 */
export async function fileDiff(root, from, to, file, context = 3) {
  const paths = file.from && file.from !== file.path ? [file.from, file.path] : [file.path];
  const text = await out(root, [
    "-c",
    "diff.noprefix=false",
    "-c",
    "diff.mnemonicPrefix=false",
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    `-U${context}`,
    "-M",
    from,
    to,
    "--",
    ...paths,
  ]);
  return { ...withPatches(text), threads: [] };
}

/**
 * The whole diff between two trees, as text.
 * @param {string} root
 * @param {string} from
 * @param {string} to
 */
export async function wholeDiff(root, from, to) {
  return out(root, ["diff", "--no-color", "--no-ext-diff", "-U3", "-M", from, to], 120000);
}

/**
 * A file's text in a tree, null when it isn't there.
 * @param {string} root
 * @param {string} tree
 * @param {string} path
 * @returns {Promise<string | null>}
 */
export async function fileText(root, tree, path) {
  const r = await git(root, ["cat-file", "-p", `${tree}:${path}`]);
  return r.code === 0 ? r.stdout : null;
}

/**
 * The lines of `text` within `radius` of `line` (1-based).
 * @param {string | null | undefined} text
 * @param {number} line
 */
export const around = (text, line, radius = 3) => {
  const lines = (text ?? "").split("\n");
  return lines.slice(Math.max(0, line - 1 - radius), Math.max(0, line + radius)).join("\n");
};

/**
 * Where a line of `from` is in `to`, the way git shifts lines: { line, gone } (gone: its own line was
 * rewritten or removed; line is then where the replacement starts). Null when the file is gone.
 * @param {string} root
 * @param {string} from
 * @param {string} to
 * @param {string} path
 * @param {number} line
 * @returns {Promise<Mapped | null>}
 */
export async function mapLine(root, from, to, path, line) {
  if (from === to) return { line, gone: false };
  const r = await git(root, ["diff", "--no-color", "--no-ext-diff", "-U0", from, to, "--", path]);
  if (r.code !== 0) return { line, gone: false };
  if (/^deleted file mode/m.test(r.stdout)) return null;
  let shift = 0;
  for (const h of parseDiff(r.stdout).hunks) {
    const s = h.sourceLine,
      ss = h.sourceSpan,
      d = h.destinationLine,
      ds = h.destinationSpan;
    if (ss === 0) {
      if (s < line) shift += ds;
      continue;
    }
    if (s + ss - 1 < line) shift += ds - ss;
    else if (s <= line) return { line: Math.max(1, ds ? d : d + 1), gone: true };
  }
  return { line: line + shift, gone: false };
}

/**
 * Puts a file back as it is in `base` (a commit or tree): a file the scope added is deleted.
 * @param {string} root
 * @param {string} base
 * @param {{ path: string, from?: string | null, type?: string }} file
 * @returns {Promise<void>}
 */
export async function revertFile(root, base, file) {
  const drop = async (/** @type {string} */ path) => {
    await git(root, ["rm", "-q", "-f", "--ignore-unmatch", "--", path]);
    await exec("rm", ["-f", "--", `${root}/${path}`]);
  };
  if (file.type === "ADD" || file.type === "COPY") return drop(file.path);
  if (file.type === "RENAME" && file.from) {
    await out(root, ["checkout", base, "--", file.from]);
    return drop(file.path);
  }
  await out(root, ["checkout", base, "--", file.path]);
}

/**
 * An image of a tree as a file the app can show (path under the app home), one per content.
 * @param {string} root
 * @param {string} tree
 * @param {string} path
 * @returns {Promise<string>} the path under the app home
 */
export async function imageFile(root, tree, path) {
  const sha = line(await git(root, ["rev-parse", `${tree}:${path}`]));
  if (!sha) throw new Error("not in this revision");
  const rel = `data/wt-review/img/${sha}.${path.split(".").pop().toLowerCase()}`,
    file = `${appHome()}/${rel}`;
  const r = await exec(
    "sh",
    [
      "-c",
      'mkdir -p "${2%/*}" && find "${2%/*}" -type f -mtime +3 -delete; [ -s "$2" ] || { git cat-file blob "$1" > "$2.$$" && mv "$2.$$" "$2"; }',
      "sh",
      sha,
      file,
    ],
    { cwd: root },
  );
  if (r.code !== 0) throw new Error(r.stderr.trim() || "git cat-file failed");
  return rel;
}
