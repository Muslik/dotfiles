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

export const LOOP_KEY = "bitbucket-pr.loop";
export const LOOP_LINKS = "bitbucket-pr.loop-links"; // { [task]: [root] } from Jira, published by the Task tab
const TASKS = "tasks.json";
const RECENT = 14 * 86400;

function workTasks() {
  const now = Date.now() / 1000,
    keys = new Set();
  for (const list of Object.values(shared("worktrees.index") ?? {}))
    for (const w of list) if (!w.main && now - (w.at ?? 0) < RECENT && keyOf(w.branch)) keys.add(keyOf(w.branch));
  return [...keys];
}

export class LoopWatch {
  constructor(cx) {
    this.told = null;
    this.api = null;
    this.token = null;
    cx.timer.after(12000, (cx) => this.run(cx));
    cx.timer.every(180000, (cx) => this.run(cx));
  }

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

  async look(keys) {
    const api = this.api,
      me = (await api.me()).id,
      links = shared(LOOP_LINKS) ?? {};
    const notes = (await readJson(TASKS)).data.tasks ?? {};
    const out = { ...(shared(LOOP_KEY) ?? {}) },
      firstSeen = {},
      views = [];
    for (const key of keys) {
      const note = notes[key] ?? {},
        hidden = new Set(note.hidden ?? []);
      const hand = (note.links ?? [])
        .map(classify)
        .filter((l) => l?.kind === "loop")
        .map((l) => l.id);
      const found = rootsOf(await api.search(key).catch(() => null));
      const from = new Map();
      for (const r of hand) from.set(r, "added");
      for (const r of links[key] ?? []) if (!from.has(r)) from.set(r, "jira");
      for (const r of found) if (!from.has(r)) from.set(r, "key");
      const threads = [];
      for (const [root, src] of from) {
        if (hidden.has(root)) continue;
        const thread = await api.thread(root).catch(() => null);
        if (!thread) continue;
        const seen = note.loop?.[root];
        const v = threadView(thread, { root, seen: seen ?? null, me });
        if (seen === undefined) (firstSeen[key] ??= {})[root] = v.at;
        const names = {};
        for (const u of new Set([v.startedBy, v.last?.user, ...v.fresh.map((p) => p.user)].filter(Boolean))) names[u] = await api.name(u);
        threads.push({ ...v, from: src, url: await api.permalink(root), where: v.channel ? await api.where(v.channel) : "", names });
        views.push({ ...v, key });
      }
      threads.sort((a, b) => b.unread - a.unread || b.at - a.at);
      out[key] = { threads, unread: threads.reduce((n, th) => n + th.unread, 0), at: Date.now() };
    }
    if (Object.keys(firstSeen).length)
      await updateJson(TASKS, (d) => {
        for (const [key, roots] of Object.entries(firstSeen)) {
          const t = ((d.tasks ??= {})[key] ??= {});
          t.loop = { ...roots, ...(t.loop ?? {}) };
        }
        return d;
      }).catch(() => null);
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
export async function markRead(key, root, at) {
  await updateJson(TASKS, (d) => {
    const t = ((d.tasks ??= {})[key] ??= {});
    t.loop = { ...(t.loop ?? {}), [root]: at };
    return d;
  });
}

export async function hideThread(key, root) {
  await updateJson(TASKS, (d) => {
    const t = ((d.tasks ??= {})[key] ??= {});
    t.hidden = [...new Set([...(t.hidden ?? []), root])];
    return d;
  });
}
