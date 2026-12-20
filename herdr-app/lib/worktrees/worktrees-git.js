import { exec } from "herdr";
import { git as runGit, parseStatus } from "../clients/git.js";

// Git facts about checkouts. Shared by the worktrees mod, the sidebar tree and the tab-row chip
// (sync.py copies this file next to them, since a mod imports only its own files).

const git = (cwd, args) => runGit(args, { cwd });
const line = (r) => (r.code === 0 ? r.stdout.trim() : "");

// The checkout a folder is in: its root, whether it's a linked worktree, its branch, and the main checkout.
export async function checkoutOf(cwd) {
  const [top, common] = await Promise.all([
    git(cwd, ["rev-parse", "--path-format=absolute", "--show-toplevel"]),
    git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
  ]);
  if (top.code !== 0 || common.code !== 0) return null;
  const root = line(top), commonDir = line(common);
  const main = commonDir.endsWith("/.git") ? commonDir.slice(0, -5) : root;
  const ref = line(await git(root, ["symbolic-ref", "-q", "--short", "HEAD"]));
  // Detached (a checked-out commit, a rebase): name it by its folder, and say so.
  const detached = ref ? null : line(await git(root, ["rev-parse", "--short", "HEAD"])) || "?";
  const branch = ref || (root !== main ? root.split("/").at(-1) : "HEAD");
  return { root, branch, detached, main, linked: root !== main, repo: main.split("/").at(-1) };
}

// Every worktree of a repository, the main checkout first, each with when it was last touched.
export async function worktreesOf(main) {
  const r = await git(main, ["worktree", "list", "--porcelain"]);
  if (r.code !== 0) return [];
  const list = [];
  for (const block of r.stdout.split("\n\n")) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    if (!path) continue;
    const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? "(detached)";
    list.push({ path, branch, main: path === main, prunable: /^prunable/m.test(block) });
  }
  // One line per path, empty for a missing one, so times stay matched to their worktrees.
  const stat = await exec("sh", ["-c", 'for p in "$@"; do stat -f %m "$p" 2>/dev/null || echo 0; done', "sh", ...list.map((w) => w.path)]).catch(() => null);
  const times = stat?.stdout.trim().split("\n") ?? [];
  list.forEach((w, i) => { w.at = Number(times[i]) || 0; });
  return list.filter((w) => !w.prunable);
}

// Local branches, then remote-only ones, most recently committed first.
export async function branchesOf(main) {
  const r = await git(main, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)", "refs/heads", "refs/remotes/origin"]);
  if (r.code !== 0) return [];
  const local = [], remote = [];
  for (const ref of r.stdout.trim().split("\n")) {
    if (ref.startsWith("refs/heads/")) local.push(ref.slice(11));
    else if (ref.startsWith("refs/remotes/origin/") && !ref.endsWith("/HEAD")) remote.push(ref.slice(20));
  }
  return [...local.map((name) => ({ name, remote: false })),
    ...remote.filter((n) => !local.includes(n)).map((name) => ({ name, remote: true }))];
}

// What removing a worktree would lose: uncommitted files and commits that are on no remote.
export async function lossOf(path) {
  const [status, unpushed] = await Promise.all([
    git(path, ["status", "--porcelain=v2", "-z", "--no-renames", "--untracked-files=all"]),
    git(path, ["rev-list", "--count", "HEAD", "--not", "--remotes"]),
  ]);
  return {
    changed: status.code === 0 ? parseStatus(status.stdout).files.length : 0,
    unpushed: Number(line(unpushed)) || 0,
  };
}

export const inside = (path, root) => Boolean(path) && (path === root || path.startsWith(`${root}/`));

// The worktree root a folder belongs to, among known worktrees (deepest match wins).
export function worktreeAt(cwd, list) {
  return list.filter((w) => inside(cwd, w.path)).sort((a, b) => b.path.length - a.path.length)[0] ?? null;
}

export const keyOf = (branch) => /\b([A-Z][A-Z0-9]+-\d+)\b/.exec(branch ?? "")?.[1] ?? null;
