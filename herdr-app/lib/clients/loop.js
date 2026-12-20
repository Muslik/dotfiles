// @ts-check
import * as http from "./http.js";

// Loop (Mattermost) for the Task tab: read only. The token is in the macOS Keychain (service herdr-loop,
// account: the Loop host).

export const LOOP = "https://onetwotrip.loop.ru";
const SERVICE = "herdr-loop";

export const readLoopToken = (url = LOOP) => http.token(SERVICE, url);
/** @param {string} value @param {string} [url] */
export const saveLoopToken = (value, url = LOOP) => http.saveToken(SERVICE, url, value, "Herdr Loop token");

/**
 * A read-only Loop client; calls reject with an http.ServiceError, and a 401 drops the kept token.
 * @param {string} token
 * @param {string} [base]
 */
export function loopClient(token, base = LOOP) {
  const users = new Map(),
    channels = new Map();
  let me = null,
    team = null;
  /** @param {string} path @param {unknown} [body] @returns {Promise<any>} */
  async function call(path, body) {
    try {
      return await http.request(`${base}/api/v4${path}`, { auth: { bearer: token }, method: body ? "POST" : "GET", body });
    } catch (e) {
      if (e instanceof http.ServiceError && e.status === 401) http.forgetToken(SERVICE, base);
      throw e;
    }
  }
  const api = {
    async me() {
      return (me ??= await call("/users/me"));
    },
    async team() {
      return (team ??= (await call("/users/me/teams"))[0]);
    },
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
        const mine = (await api.me()).id,
          other = c.name.split("__").find((x) => x !== mine) ?? mine;
        return `@${(await api.user(other))?.username ?? "?"}`;
      }
      return c.type === "G" ? "group" : `~${c.display_name || c.name}`;
    },
    async permalink(root) {
      return `${base}/${(await api.team()).name}/pl/${root}`;
    },
  };
  return api;
}
