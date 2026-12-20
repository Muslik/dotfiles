// @ts-check
import { appHome, exec } from "herdr";
import * as fs from "fs/promises";
import * as http from "./http.js";
import { commitState } from "./builds-data.js";
import { hostOf } from "../config/secrets.js";
import { git } from "./git.js";

// Bitbucket Server REST 1.0: pull requests, their comments, review drafts and the builds of their commits.

/**
 * @typedef {import("./builds-data.js").CommitBuild} CommitBuild
 * @typedef {import("./builds-data.js").CommitState} CommitState
 * @typedef {{ project: string, repo: string, id: number }} PrRef a pull request's address
 * @typedef {{ name?: string, slug?: string, displayName?: string, [more: string]: any }} BbUser
 * @typedef {{ path?: string, srcPath?: string, line?: number, lineType?: string, fileType?: string, orphaned?: boolean,
 *   [more: string]: any }} BbAnchor where a comment sits in the diff
 * @typedef {{ id: number, version: number, author?: BbUser, state?: string, severity?: string, text?: string,
 *   createdDate: number, threadResolved?: boolean, comments?: BbComment[], anchor?: BbAnchor, [more: string]: any }} BbComment
 *   a comment as Bitbucket sends it, its replies nested
 * @typedef {{ action: string, comment?: BbComment, [more: string]: any }} BbActivity an entry of a PR's activity stream
 * @typedef {{ displayId: string, latestCommit: string, repository: { slug: string, project: { key: string, [more: string]: any },
 *   [more: string]: any }, [more: string]: any }} BbRef a PR's source or target branch
 * @typedef {{ user?: BbUser, status: string, [more: string]: any }} BbParticipant a reviewer or participant
 * @typedef {{ id: number, title: string, draft?: boolean, updatedDate?: number, fromRef: BbRef, toRef: BbRef,
 *   author?: BbParticipant, reviewers?: BbParticipant[], participants?: BbParticipant[], links?: { self?: { href: string }[] },
 *   properties?: { commentCount?: number, openTaskCount?: number, mergeResult?: { outcome?: string }, [more: string]: any },
 *   [more: string]: any }} BbPullRequest
 * @typedef {{ conflicted?: boolean, vetoes?: { summaryMessage?: string, detailedMessage?: string }[], [more: string]: any }} BbMerge
 *   a PR's merge check
 * @typedef {{ path: { toString: string }, srcPath?: { toString: string }, type: string,
 *   properties?: { activeComments?: number, [more: string]: any }, [more: string]: any }} BbChange a changed file of a PR
 * @typedef {{ sourceLine: number, sourceSpan: number, destinationLine: number, destinationSpan: number,
 *   segments: { type: "ADDED" | "REMOVED" | "CONTEXT", lines: { source: number, destination: number, line: string }[] }[], [more: string]: any }} BbHunk
 * @typedef {{ fromHash?: string, toHash?: string, truncated?: boolean, diffs?: { binary?: boolean, hunks?: BbHunk[],
 *   lineComments?: BbComment[], fileComments?: BbComment[], [more: string]: any }[], [more: string]: any }} BbDiff
 *   Bitbucket's diff of one file
 * @typedef {{ id: number, version: number, author: string, authorSlug: string | null, pending: boolean, bot: boolean, text: string,
 *   created: number, severity: string, state: string, resolved: boolean, replies: PrComment[] }} PrComment
 * @typedef {PrComment & { path: string | null, line: number | null, lineType: string | null, fileType: string | null,
 *   orphaned: boolean }} PrThread a root comment, where it sits and its replies
 * @typedef {import("./git.js").DiffLine} PrDiffLine
 * @typedef {{ sourceLine: number, sourceSpan: number, destinationLine: number, destinationSpan: number, lines: PrDiffLine[] }} PrHunk
 * @typedef {{ fromHash: string | null, toHash: string | null, binary: boolean, hunks: PrHunk[], threads: PrThread[],
 *   truncated: boolean }} PrDiff
 * @typedef {CommitState & { sha: string, branch: string, repo: string, title: string, task: string | null }} PrBuild
 * @typedef {"ok" | "bad" | "warn"} PrTone ok passed, bad failed, warn waits on someone
 * @typedef {"AUTHOR" | "REVIEWER"} PrRole
 * @typedef {{ id: number, title: string, task: string | null, draft: boolean, url: string | undefined, from: string, to: string,
 *   author: string | undefined, updated: number | undefined, comments: number, openTasks: number,
 *   reviewers: { name: string | undefined, status: string }[], build: CommitState | null, buildUnknown: boolean,
 *   mergeUnknown: boolean, others: number | string, conflicted: boolean, vetoed: boolean, blockers: string[],
 *   tone: PrTone | null }} PrSummary a PR as the Task tab sums it up
 * @typedef {PrSummary & { ref: PrRef, threads: PrThread[] | null, drafts: number, open: number | null }} BranchPr the open PR of a
 *   checkout's branch: its summary, threads (null: not loaded), my pending comments and open threads
 * @typedef {{ kind: "pr", pr: BranchPr } | { kind: "none", branch: string, repo: string, createUrl: string, task: string | null }
 *   | { kind: "unauthorized" } | { kind: "not-bitbucket", remote: string | null } | { kind: "detached" }
 *   | { kind: "error", message: string }} PrLookup what loadPullRequest found
 * @typedef {PrLookup | { kind: "disconnected" } | { kind: "no-folder" }} PrResult what the Task tab shows: loadPullRequest's
 *   answer, or no token / no folder
 * @typedef {{ id: number, title: string, url: string | null, role: PrRole, ref: PrRef, repo: string, branch: string, to: string,
 *   comments: number, openTasks: number, conflicted: boolean, approved: number, reviewers: number, needsWork: boolean,
 *   author: string | null }} MyPr one of my open PRs, for the board
 * @typedef {{ ref?: PrRef, url?: string, title?: string, from?: string, to?: string, id?: number, tab?: string }} ReviewMeta
 *   the PR a review window shows, as the panel opened it (tab: the tab it was opened in)
 */

/** Bitbucket's address. */
export const DEFAULT_SERVER = "https://bitbucket.twiket.com";
export { DEFAULT_JIRA } from "./jira.js";

/**
 * The first Jira key (ABC-123) in any of the texts, or null.
 * @param {...(string | null | undefined)} texts
 * @returns {string | null}
 */
export const taskKey = (...texts) => texts.map((t) => /\b[A-Z][A-Z0-9]+-\d+\b/.exec(t ?? "")?.[0]).find(Boolean) ?? null;
const KEYCHAIN_SERVICE = "herdr-bitbucket";

export { hostOf };
/**
 * The Bitbucket token saved in Keychain for `server`, or null.
 * @param {string} server
 * @returns {Promise<string | null>}
 */
export const readToken = (server) => http.token(KEYCHAIN_SERVICE, server);
/**
 * Saves the Bitbucket token in Keychain.
 * @param {string} server
 * @param {string} token
 * @returns {Promise<void>}
 */
export const saveToken = (server, token) => http.saveToken(KEYCHAIN_SERVICE, server, token, "Herdr Bitbucket token");
/**
 * Deletes the Bitbucket token from Keychain.
 * @param {string} server
 * @returns {Promise<void>}
 */
export const deleteToken = (server) => http.deleteToken(KEYCHAIN_SERVICE, server);

/**
 * The host, project and repo of a git remote; null when it isn't one of these:
 * ssh://git@host/proj/repo.git, git@host:proj/repo.git, https://host/scm/proj/repo.git
 * @param {string} url
 * @returns {{ host: string, project: string, repo: string } | null}
 */
export function parseRemote(url) {
  const match = /^(?:ssh:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[/:](?:scm\/)?([^/]+)\/([^/]+?)(?:\.git)?\/?$/i.exec(
    url.trim().replace(/^https?:\/\/(?:[^@/]+@)?/i, "x@"),
  );
  return match ? { host: match[1].toLowerCase(), project: match[2], repo: match[3] } : null;
}

/**
 * One call to Bitbucket; a 401 drops the kept token.
 * @param {string} server @param {string} token @param {string} path @param {string} [method] @param {unknown} [body]
 * @returns {Promise<any>}
 */
async function request(server, token, path, method = "GET", body) {
  try {
    return await http.request(`${server.replace(/\/+$/, "")}${path}`, { auth: { bearer: token }, method, body });
  } catch (e) {
    if (e instanceof http.ServiceError && e.status === 401) http.forgetToken(KEYCHAIN_SERVICE, server);
    throw e;
  }
}
/** @param {string} server @param {string} token @param {string} path @returns {Promise<any>} */
const get = (server, token, path) => request(server, token, path);

/**
 * A PR's REST path.
 * @param {PrRef} pr
 * @returns {string}
 */
export const prPath = ({ project, repo, id }) => `/rest/api/1.0/projects/${encodeURIComponent(project)}/repos/${encodeURIComponent(repo)}/pull-requests/${id}`;
/** @param {string} path @returns {string} */
const encodePath = (path) => path.split("/").map(encodeURIComponent).join("/");

/** @param {BbUser | undefined} user @returns {boolean} */
const isBot = (user) => [user?.name, user?.slug].some((n) => /(^|[\s._-])bot$/i.test(n ?? ""));

/**
 * @param {BbComment} c
 * @returns {PrComment}
 */
function comment(c) {
  return {
    id: c.id,
    version: c.version,
    author: c.author?.displayName ?? c.author?.name ?? "?",
    authorSlug: c.author?.slug ?? null,
    pending: c.state === "PENDING",
    bot: isBot(c.author),
    text: c.text ?? "",
    created: c.createdDate,
    severity: c.severity,
    state: c.state,
    resolved: Boolean(c.threadResolved) || c.state === "RESOLVED",
    replies: (c.comments ?? []).map(comment),
  };
}

/**
 * @param {BbComment} c
 * @returns {PrThread}
 */
function thread(c) {
  const a = c.anchor;
  return {
    ...comment(c),
    path: a?.path ?? null,
    line: a?.line ?? null,
    lineType: a?.lineType ?? null,
    fileType: a?.fileType ?? null,
    orphaned: Boolean(a?.orphaned),
  };
}

/**
 * Root comments with their replies nested, from the PR's activity stream.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @returns {Promise<PrThread[]>}
 */
export async function loadThreads(server, token, pr) {
  /** @type {BbActivity[]} */
  const values = [];
  for (let start = 0; ;) {
    const page = await get(server, token, `${prPath(pr)}/activities?limit=500&start=${start}`);
    values.push(...(page.values ?? []));
    if (page.isLastPage !== false || page.nextPageStart == null) break;
    start = page.nextPageStart;
  }
  return threadsFromActivities({ values });
}

/**
 * The threads of a page of activities: root comments, oldest first, each with its replies nested.
 * @param {{ values?: BbActivity[] }} page
 * @returns {PrThread[]}
 */
export function threadsFromActivities(page) {
  /** @type {Map<number, BbComment>} */
  const roots = new Map(),
    /** @type {Set<number>} */
    replies = new Set();
  /** @param {BbComment} c @returns {void} */
  const collect = (c) =>
    (c.comments ?? []).forEach((r) => {
      replies.add(r.id);
      collect(r);
    });
  for (const a of page.values ?? []) {
    if (a.action !== "COMMENTED" || !a.comment) continue;
    collect(a.comment);
    if (!roots.has(a.comment.id)) roots.set(a.comment.id, a.comment);
  }
  return [...roots.values()]
    .filter((c) => !replies.has(c.id))
    .map(thread)
    .sort((a, b) => a.created - b.created);
}

/**
 * Whether a thread is open and waits for an answer; the bot's summary is not a review thread.
 * @param {{ resolved: boolean, bot: boolean, path: string | null }} t
 * @returns {boolean}
 */
export const countsAsOpen = (t) => !t.resolved && !(t.bot && !t.path);

/**
 * The files a PR changes, with how many comments each has.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @returns {Promise<{ path: string, from: string | null, type: string, comments: number }[]>}
 */
export async function loadChanges(server, token, pr) {
  const page = await get(server, token, `${prPath(pr)}/changes?limit=1000`);
  return (page.values ?? []).map((/** @type {BbChange} */ v) => ({
    path: v.path.toString,
    from: v.srcPath?.toString ?? null,
    type: v.type,
    comments: v.properties?.activeComments ?? 0,
  }));
}

/**
 * One file's diff in a PR, with its comments. srcPath: the old path of a renamed or moved file, so the diff compares it
 * with its source.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @param {string} path
 * @param {string | null} [srcPath]
 * @returns {Promise<PrDiff>}
 */
export async function loadDiff(server, token, pr, path, srcPath) {
  const src = srcPath ? `&srcPath=${encodeURIComponent(srcPath)}` : "";
  return diffFromResponse(await get(server, token, `${prPath(pr)}/diff/${encodePath(path)}?withComments=true&contextLines=5${src}`), path);
}

/**
 * Saves a file at a commit for image previews (fetch gives text only, so curl downloads it). The token reaches curl
 * in a config file in a folder only I can read, deleted right after: never in a process's arguments or a script.
 * Does nothing when `out` exists.
 * @param {string} server
 * @param {{ project: string, repo: string }} pr
 * @param {string} path
 * @param {string} hash the commit
 * @param {string} out where to save it
 * @returns {Promise<void>}
 */
export async function downloadRaw(server, pr, path, hash, out) {
  if (await fs.exists(out)) return;
  const url = `${server.replace(/\/+$/, "")}/rest/api/1.0/projects/${encodeURIComponent(pr.project)}/repos/${encodeURIComponent(pr.repo)}/raw/${encodePath(path)}?at=${hash}`;
  const token = await readToken(server);
  if (!token) throw new Error("No token in Keychain");
  const dir = `${appHome()}/data/bitbucket-pr/auth`,
    config = `${dir}/${hash.slice(0, 12)}-${Math.random().toString(36).slice(2)}.curl`;
  const made = await exec("sh", ["-c", 'mkdir -p "$1" && chmod 700 "$1"', "sh", dir]);
  if (made.code !== 0) throw new Error(made.stderr.trim() || "Couldn’t make a private folder for the download");
  await fs.writeFile(config, `header = "Authorization: Bearer ${token.replace(/[\\"]/g, "\\$&")}"\n`);
  try {
    const r = await exec("sh", ["-c", 'mkdir -p "$(dirname "$3")" && curl -sSf --config "$1" -o "$3.part" "$2" && mv "$3.part" "$3"', "sh", config, url, out], {
      timeout: 30000,
    });
    if (r.code === 22 && /\b401\b/.test(r.stderr)) http.forgetToken(KEYCHAIN_SERVICE, server);
    if (r.code !== 0) throw new Error(r.stderr.trim() || `download failed (${r.code})`);
  } finally {
    await fs.unlink(config).catch(() => {});
  }
}

/**
 * Bitbucket's diff of one file as the review shows it: hunks of lines, and the file's threads.
 * @param {BbDiff} d
 * @param {string} path
 * @returns {PrDiff}
 */
export function diffFromResponse(d, path) {
  const diff = d.diffs?.[0] ?? {};
  return {
    fromHash: d.fromHash ?? null,
    toHash: d.toHash ?? null,
    binary: Boolean(diff.binary),
    hunks: (diff.hunks ?? []).map((h) => ({
      sourceLine: h.sourceLine,
      sourceSpan: h.sourceSpan,
      destinationLine: h.destinationLine,
      destinationSpan: h.destinationSpan,
      lines: h.segments.flatMap((s) => s.lines.map((l) => ({ type: s.type, source: l.source, destination: l.destination, text: l.line }))),
    })),
    threads: [...(diff.lineComments ?? []), ...(diff.fileComments ?? [])].map((c) => ({ ...thread(c), path })),
    truncated: Boolean(d.truncated),
  };
}

/**
 * My review draft: the threads holding my pending comments — a pending root, or someone's thread
 * with my pending reply nested in it. Only I see them until the review is published.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @returns {Promise<PrThread[]>}
 */
export async function loadReview(server, token, pr) {
  const page = await get(server, token, `${prPath(pr)}/review?limit=500`);
  return (page.values ?? []).map(thread);
}

/**
 * My pending comments in the threads, each with the thread it is in.
 * @template {PrComment} T
 * @param {T[]} threads
 * @returns {{ comment: PrComment, root: T }[]}
 */
export const pendingComments = (threads) => {
  /** @type {{ comment: PrComment, root: T }[]} */
  const out = [];
  /** @param {PrComment} c @param {T} root */
  const walk = (c, root) => {
    if (c.pending) out.push({ comment: c, root });
    c.replies.forEach((r) => walk(r, root));
  };
  threads.forEach((th) => walk(th, th));
  return out;
};

/**
 * A comment on a line (anchor), a reply (parentId) or a general one; pending puts it in my review draft.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @param {{ text: string, anchor?: BbAnchor, parentId?: number, pending?: boolean }} comment
 * @returns {Promise<BbComment>}
 */
export function createComment(server, token, pr, { text, anchor, parentId, pending }) {
  /** @type {Record<string, unknown>} */
  const body = { text };
  if (anchor) body.anchor = anchor;
  if (parentId) body.parent = { id: parentId };
  if (pending) body.state = "PENDING";
  return request(server, token, `${prPath(pr)}/comments`, "POST", body);
}

/**
 * Changes a comment's text.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @param {number} id
 * @param {number} version the version it is edited from
 * @param {string} text
 * @returns {Promise<BbComment>}
 */
export function editComment(server, token, pr, id, version, text) {
  return request(server, token, `${prPath(pr)}/comments/${id}`, "PUT", { text, version });
}

/**
 * Deletes a comment.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @param {number} id
 * @param {number} version
 * @returns {Promise<unknown>}
 */
export function deleteComment(server, token, pr, id, version) {
  return request(server, token, `${prPath(pr)}/comments/${id}?version=${version}`, "DELETE");
}

/**
 * What the review needs about the PR itself: the head commit it reviews, and every reviewer's status by slug.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @returns {Promise<{ latestCommit: string | null, statuses: Record<string, string>, authorSlug: string | null }>}
 */
export async function loadPrState(server, token, pr) {
  /** @type {BbPullRequest} */
  const p = await get(server, token, prPath(pr));
  return {
    latestCommit: p.fromRef?.latestCommit ?? null,
    statuses: Object.fromEntries([...(p.reviewers ?? []), ...(p.participants ?? [])].map((r) => [r.user?.slug, r.status])),
    authorSlug: p.author?.user?.slug ?? null,
  };
}

/**
 * My user slug: the author of one of my PRs (an HTTP token carries no username the API hands back); null without PRs.
 * @param {string} server
 * @param {string} token
 * @returns {Promise<string | null>}
 */
export async function mySlug(server, token) {
  const page = await get(server, token, "/rest/api/1.0/dashboard/pull-requests?role=AUTHOR&limit=1");
  return page.values?.[0]?.author?.user?.slug ?? null;
}

/**
 * Publishes the draft in one go, with an optional summary and my verdict
 * (APPROVED, NEEDS_WORK, or UNAPPROVED for "comment only"; none in my own PR).
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @param {{ text?: string, status?: string, commit?: string | null }} review commit: the head commit reviewed
 * @returns {Promise<unknown>}
 */
export function finishReview(server, token, pr, { text, status, commit }) {
  /** @type {Record<string, unknown>} */
  const body = status ? { participantStatus: status } : {};
  if (text) body.commentText = text;
  if (commit) body.lastReviewedCommit = commit;
  return request(server, token, `${prPath(pr)}/review`, "PUT", body);
}

/**
 * Deletes my review draft.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @returns {Promise<unknown>}
 */
export function discardReview(server, token, pr) {
  return request(server, token, `${prPath(pr)}/review`, "DELETE");
}

/**
 * A verdict without a draft: the participants endpoint, as the PR page's Approve button does.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @param {string} slug my user slug
 * @param {string} status APPROVED, NEEDS_WORK or UNAPPROVED
 * @param {string | null} [commit] the head commit reviewed
 * @returns {Promise<unknown>}
 */
export function setStatus(server, token, pr, slug, status, commit) {
  /** @type {Record<string, unknown>} */
  const body = { status };
  if (commit) body.lastReviewedCommit = commit;
  return request(server, token, `${prPath(pr)}/participants/${encodeURIComponent(slug)}`, "PUT", body);
}

/**
 * The builds of my open PRs' last commits, one state per PR: { "<repo>/<id>": { sha, state, name, url, branch, repo, title, task } }.
 * @param {string} server
 * @param {string} token
 * @returns {Promise<Record<string, PrBuild>>}
 */
export async function myBuilds(server, token) {
  const page = await get(server, token, "/rest/api/1.0/dashboard/pull-requests?role=AUTHOR&state=OPEN&limit=100");
  /** @type {Record<string, PrBuild>} */
  const out = {};
  await Promise.all(
    (page.values ?? []).map(async (/** @type {BbPullRequest} */ p) => {
      const sha = p.fromRef.latestCommit;
      const builds = await get(server, token, `/rest/build-status/1.0/commits/${sha}`)
        .then((x) => x.values ?? [])
        .catch(() => /** @type {CommitBuild[] | null} */ (null));
      const state = builds && commitState(builds);
      if (!state) return;
      out[`${p.fromRef.repository.slug}/${p.id}`] = {
        sha,
        ...state,
        branch: p.fromRef.displayId,
        repo: p.fromRef.repository.slug,
        title: p.title,
        task: taskKey(p.fromRef.displayId, p.title),
      };
    }),
  );
  return out;
}

/**
 * My open PRs in one role, across all repos: for the task board.
 * @param {string} server
 * @param {string} token
 * @param {PrRole} role
 * @returns {Promise<MyPr[]>}
 */
export async function myPullRequests(server, token, role) {
  const page = await get(server, token, `/rest/api/1.0/dashboard/pull-requests?role=${role}&state=OPEN&limit=100`);
  return (page.values ?? []).map((/** @type {BbPullRequest} */ p) => {
    const repo = p.toRef.repository;
    const reviewers = p.reviewers ?? [];
    return {
      id: p.id,
      title: p.title,
      url: p.links?.self?.[0]?.href ?? null,
      role,
      ref: { project: repo.project.key, repo: repo.slug, id: p.id },
      repo: repo.slug,
      branch: p.fromRef.displayId,
      to: p.toRef.displayId,
      comments: p.properties?.commentCount ?? 0,
      openTasks: p.properties?.openTaskCount ?? 0,
      conflicted: p.properties?.mergeResult?.outcome === "CONFLICTED",
      approved: reviewers.filter((r) => r.status === "APPROVED").length,
      reviewers: reviewers.length,
      needsWork: reviewers.some((r) => r.status === "NEEDS_WORK"),
      author: p.author?.user?.displayName ?? null,
    };
  });
}

/**
 * Answers a comment, published at once.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @param {number} parentId
 * @param {string} text
 * @returns {Promise<BbComment>}
 */
export function reply(server, token, pr, parentId, text) {
  return request(server, token, `${prPath(pr)}/comments`, "POST", { text, parent: { id: parentId } });
}

/**
 * Resolves or reopens a thread. Tasks (blocker comments) resolve through state; ordinary threads through threadResolved.
 * @param {string} server
 * @param {string} token
 * @param {PrRef} pr
 * @param {number} commentId the thread's root
 * @param {boolean} resolved
 * @returns {Promise<BbComment>}
 */
export async function setResolved(server, token, pr, commentId, resolved) {
  /** @type {BbComment} */
  const root = await get(server, token, `${prPath(pr)}/comments/${commentId}`);
  const body =
    root.severity === "BLOCKER" ? { version: root.version, state: resolved ? "RESOLVED" : "OPEN" } : { version: root.version, threadResolved: resolved };
  return request(server, token, `${prPath(pr)}/comments/${commentId}`, "PUT", body);
}

/**
 * My display name: the author of one of my PRs; null without PRs.
 * @param {string} server
 * @param {string} token
 * @returns {Promise<string | null>}
 */
export async function whoAmI(server, token) {
  const page = await get(server, token, "/rest/api/1.0/dashboard/pull-requests?role=AUTHOR&limit=1");
  return page.values?.[0]?.author?.user?.displayName ?? null;
}

/**
 * A PR as the panel shows it. merge / builds are null when their request failed: shown as unknown, never as clean.
 * @param {BbPullRequest} pr
 * @param {BbMerge | null} merge
 * @param {CommitBuild[] | null} builds
 * @param {number | string} others how many other open PRs the branch has ("25+" past a page)
 * @returns {PrSummary}
 */
function summarize(pr, merge, builds, others) {
  const build = builds ? commitState(builds) : null;
  const reviewers = (pr.reviewers ?? []).map((r) => ({ name: r.user.displayName, status: r.status }));
  const needsWork = reviewers.filter((r) => r.status === "NEEDS_WORK").length;
  const conflicted = merge ? Boolean(merge.conflicted) : pr.properties?.mergeResult?.outcome === "CONFLICTED";
  const vetoes = (merge?.vetoes ?? [])
    .map((v) =>
      [v.summaryMessage, v.detailedMessage]
        .map((m) => m?.trim())
        .filter(Boolean)
        .join(": "),
    )
    .filter(Boolean);
  const blockers = [
    conflicted && `Conflicts with ${pr.toRef.displayId}`,
    needsWork && `${needsWork} reviewer${needsWork > 1 ? "s" : ""} requested changes`,
    ...vetoes,
  ].filter(Boolean);
  const tone =
    build?.state === "FAILED" || conflicted || needsWork ? "bad" : build?.state === "INPROGRESS" || vetoes.length ? "warn" : !merge || !builds ? null : "ok";
  return {
    id: pr.id,
    title: pr.title,
    task: taskKey(pr.fromRef.displayId, pr.title),
    draft: Boolean(pr.draft),
    url: pr.links?.self?.[0]?.href,
    from: pr.fromRef.displayId,
    to: pr.toRef.displayId,
    author: pr.author?.user?.displayName,
    updated: pr.updatedDate,
    comments: pr.properties?.commentCount ?? 0,
    openTasks: pr.properties?.openTaskCount ?? 0,
    reviewers,
    build: build && { state: build.state, name: build.name, url: build.url },
    buildUnknown: !builds,
    mergeUnknown: !merge && !conflicted,
    others,
    conflicted,
    vetoed: vetoes.length > 0,
    blockers,
    tone,
  };
}

/**
 * The open PR of a checkout's branch. One of: {kind: "pr", pr} | {kind: "none", branch, repo, createUrl, task}
 * | {kind: "unauthorized"} | {kind: "not-bitbucket", remote} | {kind: "detached"} | {kind: "error", message}
 * @param {{ server: string, token: string, cwd: string, on?: string | null, branch?: string | null }} where branch: the
 *   checkout's current one when not given
 * @returns {Promise<PrLookup>}
 */
export async function loadPullRequest({ server, token, cwd, on, branch }) {
  const remote = await git(["remote", "get-url", "origin"], { cwd, on });
  const parsed = remote.code === 0 ? parseRemote(remote.stdout) : null;
  if (!parsed || parsed.host !== hostOf(server)) return { kind: "not-bitbucket", remote: remote.stdout.trim() || null };
  if (!branch) {
    const head = await git(["branch", "--show-current"], { cwd, on });
    branch = head.stdout.trim();
  }
  if (!branch) return { kind: "detached" };
  const { project, repo } = parsed;
  const base = `/rest/api/1.0/projects/${encodeURIComponent(project)}/repos/${encodeURIComponent(repo)}`;
  try {
    const page = await get(server, token, `${base}/pull-requests?at=${encodeURIComponent(`refs/heads/${branch}`)}&direction=OUTGOING&state=OPEN&limit=25`);
    // Oldest first: a stable pick that does not flip when the other PR gets a comment.
    /** @type {BbPullRequest[]} */
    const open = (page.values ?? []).sort((/** @type {BbPullRequest} */ a, /** @type {BbPullRequest} */ b) => a.id - b.id);
    const pr = open[0];
    if (!pr) {
      const createUrl = `${server.replace(/\/+$/, "")}/projects/${project}/repos/${repo}/pull-requests?create&sourceBranch=${encodeURIComponent(`refs/heads/${branch}`)}`;
      return { kind: "none", branch, repo, createUrl, task: taskKey(branch) };
    }
    const [merge, builds] = await Promise.all([
      get(server, token, `${base}/pull-requests/${pr.id}/merge`).catch(() => /** @type {BbMerge | null} */ (null)),
      get(server, token, `/rest/build-status/1.0/commits/${pr.fromRef.latestCommit}`)
        .then((p) => p.values ?? [])
        .catch(() => /** @type {CommitBuild[] | null} */ (null)),
    ]);
    const ref = { project, repo, id: pr.id };
    const [threads, draft] = await Promise.all([
      loadThreads(server, token, ref).catch(() => /** @type {PrThread[] | null} */ (null)),
      loadReview(server, token, ref).catch(() => /** @type {PrThread[] | null} */ (null)),
    ]);
    const summary = summarize(pr, merge, builds, page.isLastPage === false ? "25+" : open.length - 1);
    const drafts = draft ? pendingComments(draft).length : 0;
    return { kind: "pr", pr: { ...summary, ref, threads, drafts, open: threads ? threads.filter(countsAsOpen).length : null } };
  } catch (e) {
    if (e instanceof http.ServiceError && e.status === 401) return { kind: "unauthorized" };
    return { kind: "error", message: e instanceof Error ? e.message : String(e) };
  }
}
