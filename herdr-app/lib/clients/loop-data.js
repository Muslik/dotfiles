// @ts-check
// A task's Loop threads, worked out of Mattermost's answers. No UI and no Herdr here (tests/clients/loop-data.test.js).

/**
 * @typedef {{ id: string, root_id?: string, channel_id?: string, user_id?: string, message?: string, create_at: number,
 *   type?: string, props?: { from_bot?: string | boolean, from_webhook?: string, [more: string]: any }, [more: string]: any }} LoopPost
 *   a Mattermost post
 * @typedef {{ order?: string[], posts?: Record<string, LoopPost>, [more: string]: any }} LoopPostList
 *   Mattermost's answer of a search or a thread
 * @typedef {{ id: string, user: string, text: string, at: number }} FreshPost
 * @typedef {{ root: string, channel: string | null, startedBy: string | null, title: string,
 *   last: { user: string, text: string, at: number } | undefined, replies: number, unread: number, at: number,
 *   fresh: FreshPost[] }} ThreadView
 * @typedef {ThreadView & { from: "added" | "jira" | "key", url: string, where: string, names: Record<string, string> }} LoopThread
 *   a thread as the Loop tab shows it: why it is listed, its address, its channel and its people's names
 */

/**
 * The threads a search for the task's key found: each post's root, bots and webhooks (digests, Jira notices) left out.
 * @param {LoopPostList | null | undefined} search
 * @returns {string[]}
 */
export function rootsOf(search) {
  /** @type {string[]} */
  const roots = [];
  for (const id of search?.order ?? Object.keys(search?.posts ?? {})) {
    const p = search.posts?.[id];
    if (!p || p.props?.from_bot === "true" || p.props?.from_bot === true || p.props?.from_webhook) continue;
    const root = p.root_id || p.id;
    if (!roots.includes(root)) roots.push(root);
  }
  return roots;
}

/** @param {unknown} text @returns {string} */
const firstLine = (text) =>
  String(text ?? "")
    .split("\n")
    .map((l) => l.trim())
    .find(Boolean) ?? "";
/**
 * A post's first line without Markdown marks, cut to `max` characters.
 * @param {unknown} text
 * @param {number} [max]
 * @returns {string}
 */
export const preview = (text, max = 140) => {
  const l = firstLine(text)
    .replace(/[*_`>#]+/g, "")
    .trim();
  return l.length > max ? `${l.slice(0, max - 1)}…` : l;
};

/**
 * One thread as the Task tab shows it. thread: Mattermost's { order, posts }; seen: the time read up to (null: never
 * looked, so all of it counts as read); me: my user id (my own posts are never new).
 * @param {LoopPostList | null | undefined} thread
 * @param {{ root: string, seen: number | null, me: string }} where
 * @returns {ThreadView}
 */
export function threadView(thread, { root, seen, me }) {
  const posts = Object.values(thread?.posts ?? {})
    .filter((p) => !p.type || p.type === "")
    .sort((a, b) => a.create_at - b.create_at);
  const first = posts.find((p) => p.id === root) ?? posts[0];
  const last = posts.at(-1);
  const since = seen ?? last?.create_at ?? 0;
  const fresh = posts.filter((p) => p.create_at > since && p.user_id !== me);
  return {
    root,
    channel: first?.channel_id ?? null,
    startedBy: first?.user_id ?? null,
    title: preview(first?.message),
    last: last && { user: last.user_id, text: preview(last.message), at: last.create_at },
    replies: Math.max(0, posts.length - 1),
    unread: fresh.length,
    at: last?.create_at ?? 0,
    fresh: fresh.map((p) => ({ id: p.id, user: p.user_id, text: p.message, at: p.create_at })),
  };
}

/**
 * The newest post time of a thread: where "read" moves to.
 * @param {ThreadView} view
 * @returns {number}
 */
export const readUpTo = (view) => view.at;

/**
 * Posts not toasted yet: those fresh now and not in told; the first look toasts nothing.
 * @param {Set<string>} told ids of posts already toasted
 * @param {ThreadView[]} views
 * @param {boolean} first
 * @returns {{ news: (FreshPost & { root: string })[], told: Set<string> }}
 */
export function loopNews(told, views, first) {
  const all = views.flatMap((v) => v.fresh.map((p) => ({ ...p, root: v.root })));
  return { news: first ? [] : all.filter((p) => !told.has(p.id)), told: new Set([...told, ...all.map((p) => p.id)]) };
}

/**
 * The new replies of a thread for the checkout's agent, to read and not to answer on its own.
 * @param {{ key?: string | null, url: string, where?: string, posts: FreshPost[], name: (user: string) => string }} thread
 * @returns {string}
 */
export function agentMessage({ key, url, where, posts, name }) {
  const lines = [`Новые ответы в треде Loop${key ? ` по ${key}` : ""}${where ? ` (${where})` : ""}: ${url}`, ""];
  for (const p of posts) lines.push(`**${name(p.user)}**:`, p.text.trim(), "");
  lines.push("Прочитай и скажи, что из этого нужно сделать в коде. В тред не пиши, пока не попрошу.");
  return lines.join("\n");
}
