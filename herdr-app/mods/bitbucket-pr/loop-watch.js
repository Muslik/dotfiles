import { panes, notify } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { readLoopToken, loopClient } from "./lib/clients/loop.js";
import { rootsOf, threadView, loopNews, preview } from "./lib/clients/loop-data.js";
import { classify } from "./links.js";
import { keyOf } from "./lib/worktrees/worktrees-git.js";
import { readJson, updateJson } from "./lib/config/store.js";

// The Loop threads of my work tasks, kept fresh by the headless copy also while the window is away:
// shared(LOOP_KEY) = { [task]: { threads: [view + url, where, from, names], unread, at } }, and a toast per new reply.
// The tasks: the keys in the branches of checkouts touched in the last two weeks (personal branches have none). The threads: those the key is in,
// the Loop links the Task tab found in Jira (shared(LOOP_LINKS)) and those added by hand (tasks.json), less hidden.

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {import("./lib/clients/loop-data.js").ThreadView} ThreadView
 * @typedef {ThreadView & { from: "added" | "jira" | "key", url: string, where: string, names: Record<string, string> }} LoopThread
 *   a thread as the Loop tab shows it: why it is listed, its address, its channel and its people's names
 * @typedef {{ links?: string[], hidden?: string[], loop?: Record<string, number> }} TaskNote a task in tasks.json: links added by
 *   hand, hidden threads and each thread read up to when
 */

/** Shared key: the Loop threads of each task. */
export const LOOP_KEY = "bitbucket-pr.loop";
/** Shared key: Loop threads linked from Jira, by task. */
export const LOOP_LINKS = "bitbucket-pr.loop-links"; // { [task]: [root] } from Jira, published by the Task tab
const TASKS = "tasks.json";
const RECENT = 14 * 86400;

/** The keys of the tasks worked on lately. @returns {string[]} */
function workTasks() {
  const now = Date.now() / 1000,
    /** @type {Set<string>} */
    keys = new Set();
  for (const list of Object.values(shared("worktrees.index") ?? {}))
    for (const w of list) if (!w.main && now - (w.at ?? 0) < RECENT && keyOf(w.branch)) keys.add(keyOf(w.branch));
  return [...keys];
}

/** Keeps shared(LOOP_KEY) fresh and toasts new replies. */
export class LoopWatch {
  /** @param {Cx} cx */
  constructor(cx) {
    /** @type {Set<string> | null} */
    this.told = null;
    /** @type {ReturnType<typeof loopClient> | null} */
    this.api = null;
    /** @type {string | null} */
    this.token = null;
    /** @type {boolean} */
    this.busy = false;
    cx.timer.after(12000, (cx) => this.run(cx));
    cx.timer.every(180000, (cx) => this.run(cx));
  }

  /** Looks at the work tasks, or only at one. @param {Cx} cx @param {string} [only] */
  run(cx, only) {
    if (this.busy) return;
    this.busy = true;
    cx.spawn(async () => {
      try {
        const token = await readLoopToken();
        if (!token) return;
        if (token !== this.token) {
          this.token = token;
          this.api = loopClient(token);
        }
        await this.look(only ? [only] : workTasks());
      } catch {
        // a 401 drops the kept token: the next run reads Keychain again
      } finally {
        this.busy = false;
      }
    });
  }

  /** @param {string[]} keys */
  async look(keys) {
    const api = this.api,
      me = (await api.me()).id,
      links = shared(LOOP_LINKS) ?? {};
    /** @type {Record<string, TaskNote>} */
    const notes = (await readJson(TASKS)).data.tasks ?? {};
    const out = { ...(shared(LOOP_KEY) ?? {}) },
      /** @type {Record<string, Record<string, number>>} */
      firstSeen = {},
      /** @type {(ThreadView & { key: string })[]} */
      views = [];
    for (const key of keys) {
      const note = notes[key] ?? {},
        hidden = new Set(note.hidden ?? []);
      const hand = (note.links ?? [])
        .map(classify)
        .filter((l) => l?.kind === "loop")
        .map((l) => l.id);
      const found = rootsOf(await api.search(key).catch(() => /** @type {import("./lib/clients/loop-data.js").LoopPostList | null} */ (null)));
      /** @type {Map<string, LoopThread["from"]>} */
      const from = new Map();
      for (const r of hand) from.set(r, "added");
      for (const r of links[key] ?? []) if (!from.has(r)) from.set(r, "jira");
      for (const r of found) if (!from.has(r)) from.set(r, "key");
      /** @type {LoopThread[]} */
      const threads = [];
      for (const [root, src] of from) {
        if (hidden.has(root)) continue;
        const thread = await api.thread(root).catch(() => /** @type {import("./lib/clients/loop-data.js").LoopPostList | null} */ (null));
        if (!thread) continue;
        const seen = note.loop?.[root];
        const v = threadView(thread, { root, seen: seen ?? null, me });
        if (seen === undefined) (firstSeen[key] ??= {})[root] = v.at;
        /** @type {Record<string, string>} */
        const names = {};
        for (const u of new Set([v.startedBy, v.last?.user, ...v.fresh.map((p) => p.user)].filter(Boolean))) names[u] = await api.name(u);
        threads.push({ ...v, from: src, url: await api.permalink(root), where: v.channel ? await api.where(v.channel) : "", names });
        views.push({ ...v, key });
      }
      threads.sort((a, b) => b.unread - a.unread || b.at - a.at);
      out[key] = { threads, unread: threads.reduce((n, th) => n + th.unread, 0), at: Date.now() };
    }
    if (Object.keys(firstSeen).length)
      await updateJson(TASKS, (/** @type {{ tasks?: Record<string, TaskNote> }} */ d) => {
        for (const [key, roots] of Object.entries(firstSeen)) {
          const t = ((d.tasks ??= {})[key] ??= {});
          t.loop = { ...roots, ...(t.loop ?? {}) };
        }
        return d;
      }).catch(() => {});
    if (JSON.stringify(out) !== JSON.stringify(shared(LOOP_KEY) ?? {})) setShared(LOOP_KEY, out);
    const r = loopNews(this.told ?? new Set(), views, this.told === null);
    this.told = r.told;
    for (const p of r.news.slice(0, 3)) {
      const v = views.find((x) => x.root === p.root),
        th = out[v.key]?.threads.find((x) => x.root === p.root);
      const pane = panes().find((x) => keyOf(x.branch) === v.key && x.terminal);
      notify({
        title: `${v.key} · ${th?.names?.[p.user] ?? "someone"} in Loop`,
        body: preview(p.text),
        level: "info",
        action: pane ? { name: "pane.focus", args: { pane: pane.pane } } : undefined,
      });
    }
  }
}

// Read up to a time, hide, or after any change: ask the watcher to look at that task again.

/** Marks a thread of the task read up to `at`. @param {string} key @param {string} root @param {number} at */
export async function markRead(key, root, at) {
  await updateJson(TASKS, (/** @type {{ tasks?: Record<string, TaskNote> }} */ d) => {
    const t = ((d.tasks ??= {})[key] ??= {});
    t.loop = { ...(t.loop ?? {}), [root]: at };
    return d;
  });
}

/** Hides a thread of the task. @param {string} key @param {string} root */
export async function hideThread(key, root) {
  await updateJson(TASKS, (/** @type {{ tasks?: Record<string, TaskNote> }} */ d) => {
    const t = ((d.tasks ??= {})[key] ??= {});
    t.hidden = [...new Set([...(t.hidden ?? []), root])];
    return d;
  });
}
