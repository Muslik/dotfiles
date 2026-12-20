// @ts-check
import * as http from "./http.js";

// Loop (Mattermost) for the Task tab: read only. The token is in the macOS Keychain (service herdr-loop,
// account: the Loop host).

/**
 * @typedef {import("./loop-data.js").LoopPostList} LoopPostList
 * @typedef {{ id: string, username: string, first_name?: string, last_name?: string, [more: string]: any }} LoopUser
 * @typedef {{ id: string, name: string, display_name?: string, type: string, [more: string]: any }} LoopChannel
 *   type: "O" open, "P" private, "D" direct, "G" group
 * @typedef {{ id: string, name: string, [more: string]: any }} LoopTeam
 * @typedef {{
 *   me: () => Promise<LoopUser>,
 *   team: () => Promise<LoopTeam>,
 *   search: (key: string) => Promise<LoopPostList>,
 *   thread: (root: string) => Promise<LoopPostList>,
 *   user: (id: string) => Promise<LoopUser | null>,
 *   channel: (id: string) => Promise<LoopChannel | null>,
 *   name: (id: string) => Promise<string>,
 *   where: (channelId: string) => Promise<string>,
 *   permalink: (root: string) => Promise<string>,
 * }} LoopClient
 */

/** Loop's address. */
export const LOOP = "https://onetwotrip.loop.ru";
const SERVICE = "herdr-loop";

/**
 * The Loop token saved in Keychain, or null.
 * @param {string} [url]
 * @returns {Promise<string | null>}
 */
export const readLoopToken = (url = LOOP) => http.token(SERVICE, url);
/**
 * Saves the Loop token in Keychain.
 * @param {string} value
 * @param {string} [url]
 * @returns {Promise<void>}
 */
export const saveLoopToken = (value, url = LOOP) => http.saveToken(SERVICE, url, value, "Herdr Loop token");

/**
 * A read-only Loop client; calls reject with an http.ServiceError, and a 401 drops the kept token.
 * @param {string} token
 * @param {string} [base]
 * @returns {LoopClient}
 */
export function loopClient(token, base = LOOP) {
  /** @type {Map<string, LoopUser | null>} */
  const users = new Map(),
    /** @type {Map<string, LoopChannel | null>} */
    channels = new Map();
  /** @type {LoopUser | null} */
  let me = null,
    /** @type {LoopTeam | null} */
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
  /** @type {LoopClient} */
  const api = {
    /** @returns {Promise<LoopUser>} */
    async me() {
      return (me ??= await call("/users/me"));
    },
    /** @returns {Promise<LoopTeam>} the first team I am in */
    async team() {
      return (team ??= (await call("/users/me/teams"))[0]);
    },
    /**
     * Posts that mention `key`, in my first team.
     * @param {string} key
     * @returns {Promise<LoopPostList>}
     */
    async search(key) {
      const t = await api.team();
      return call(`/teams/${t.id}/posts/search`, { terms: `"${key}"`, is_or_search: false, per_page: 60 });
    },
    /**
     * A thread's posts.
     * @param {string} root the root post's id
     * @returns {Promise<LoopPostList>}
     */
    thread: (root) => call(`/posts/${root}/thread`),
    /**
     * A user, asked once; null when Loop doesn't say.
     * @param {string} id
     * @returns {Promise<LoopUser | null>}
     */
    async user(id) {
      if (!users.has(id)) users.set(id, await call(`/users/${id}`).catch(() => /** @type {LoopUser | null} */ (null)));
      return users.get(id);
    },
    /**
     * A channel, asked once; null when Loop doesn't say.
     * @param {string} id
     * @returns {Promise<LoopChannel | null>}
     */
    async channel(id) {
      if (!channels.has(id)) channels.set(id, await call(`/channels/${id}`).catch(() => /** @type {LoopChannel | null} */ (null)));
      return channels.get(id);
    },
    /**
     * A user's full name, else their username; "?" when unknown.
     * @param {string} id
     * @returns {Promise<string>}
     */
    async name(id) {
      const u = await api.user(id);
      return u ? [u.first_name, u.last_name].filter(Boolean).join(" ") || u.username : "?";
    },
    /**
     * "~channel", "@person" for a direct message, "group"; "" when the channel is unknown.
     * @param {string} channelId
     * @returns {Promise<string>}
     */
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
    /**
     * The address of a thread in Loop.
     * @param {string} root
     * @returns {Promise<string>}
     */
    async permalink(root) {
      return `${base}/${(await api.team()).name}/pl/${root}`;
    },
  };
  return api;
}
