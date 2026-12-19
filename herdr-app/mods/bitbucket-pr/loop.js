import { exec } from "herdr";

// Loop (Mattermost) for the Task tab: read only. The token is in the macOS Keychain (service herdr-loop,
// account: the Loop host).

export const LOOP = "https://onetwotrip.loop.ru";
const SERVICE = "herdr-loop";
const host = (url) => /^https?:\/\/([^/]+)/.exec(url)?.[1];

export async function readLoopToken(url = LOOP) {
  const r = await exec("security", ["find-generic-password", "-s", SERVICE, "-a", host(url), "-w"]).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() || null : null;
}

export async function saveLoopToken(value, url = LOOP) {
  const r = await exec("security", ["add-generic-password", "-U", "-s", SERVICE, "-a", host(url), "-l", "Herdr Loop token", "-w", value]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "security failed");
}

export function loopClient(token, base = LOOP) {
  const users = new Map(), channels = new Map();
  let me = null, team = null;
  async function call(path, body) {
    const r = await fetch(`${base}/api/v4${path}`, {
      method: body ? "POST" : "GET",
      headers: { Accept: "application/json", Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!r.ok) { const e = new Error(`Loop answered ${r.status}`); e.status = r.status; throw e; }
    return JSON.parse(await r.text());
  }
  const api = {
    async me() { return me ??= await call("/users/me"); },
    async team() { return team ??= (await call("/users/me/teams"))[0]; },
    async search(key) {
      const t = await api.team();
      return call(`/teams/${t.id}/posts/search`, { terms: `"${key}"`, is_or_search: false, per_page: 60 });
    },
    thread: (root) => call(`/posts/${root}/thread`),
    async user(id) {
      if (!users.has(id)) users.set(id, await call(`/users/${id}`).catch(() => null));
      return users.get(id);
    },
    async channel(id) {
      if (!channels.has(id)) channels.set(id, await call(`/channels/${id}`).catch(() => null));
      return channels.get(id);
    },
    async name(id) {
      const u = await api.user(id);
      return u ? [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username : "?";
    },
    // "~channel" or "@person" for a direct message.
    async where(channelId) {
      const c = await api.channel(channelId);
      if (!c) return "";
      if (c.type === "D") {
        const mine = (await api.me()).id, other = c.name.split("__").find((x) => x !== mine) ?? mine;
        return `@${(await api.user(other))?.username ?? "?"}`;
      }
      return c.type === "G" ? "group" : `~${c.display_name || c.name}`;
    },
    async permalink(root) { return `${base}/${(await api.team()).name}/pl/${root}`; },
  };
  return api;
}
