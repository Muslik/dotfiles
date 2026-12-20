// @ts-check
// Every HTTP service (Jira, Bitbucket, Loop, Jenkins) is asked through request(): one way to authorize, one error,
// one timeout. Their tokens come through token(): read from Keychain once, kept until a token is saved or deleted
// (shared TOKEN_VERSION changes, in any mod) or the service answers 401 (forgetToken).
import { exec } from "herdr";
import { deleteSecret, hostOf, readSecret, saveSecret } from "../config/secrets.js";
import { setShared, shared } from "../config/state.js";

/** Bumped when a token is saved or deleted, so every copy of every mod reads tokens again. */
export const TOKEN_VERSION = "bitbucket-pr.token-version";

/**
 * A service's answer other than 2xx, or no answer in time (status 0).
 * `detail` is what the service said about it, when it said something readable.
 */
export class ServiceError extends Error {
  /**
   * @param {number} status
   * @param {string} url
   * @param {string | null} [detail]
   */
  constructor(status, url, detail = null) {
    super(
      detail
        ? `HTTP ${status}: ${detail}`
        : status === 0
          ? `No answer from ${hostOf(url) ?? url} in time`
          : status === 403
            ? `${hostOf(url) ?? url} refuses connections from this network (403). Is the VPN on?`
            : `HTTP ${status} on ${url}`,
    );
    this.status = status;
    this.url = url;
    this.detail = detail;
  }
}

/** @typedef {{ bearer: string } | { basic: string }} Auth `basic` is "user:token" */

/**
 * @typedef {{
 *   auth?: Auth,
 *   method?: string,
 *   body?: unknown,
 *   headers?: Record<string, string>,
 *   timeout?: number,
 *   text?: boolean,
 * }} RequestOptions `body` is sent as JSON; `timeout` in ms (none by default); `text` returns the answer as text
 */

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/**
 * Basic auth for "user:token" (UTF-8), with no btoa in the mod runtime.
 * @param {string} credentials
 * @returns {string} the Authorization header's value
 */
export function basic(credentials) {
  const bytes = [...unescape(encodeURIComponent(credentials))].map((c) => c.charCodeAt(0));
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b = 0, c = 0] = bytes.slice(i, i + 3),
      n = (a << 16) | (b << 8) | c;
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < bytes.length ? B64[n & 63] : "=");
  }
  return `Basic ${out}`;
}

/**
 * What an error answer says: Jira's errorMessages and errors, Bitbucket's errors[].message, Mattermost's message.
 * @param {string} text
 * @returns {string | null}
 */
function detailOf(text) {
  let j;
  try {
    j = JSON.parse(text);
  } catch {
    return null;
  }
  const errors = Array.isArray(j?.errors) ? j.errors.map((/** @type {any} */ e) => e?.message ?? e) : Object.values(j?.errors ?? {});
  const all = [...(j?.errorMessages ?? []), ...errors, j?.message].filter((x) => typeof x === "string" && x);
  return all.join("; ") || null;
}

/**
 * Waits `ms`, then fails with a ServiceError: the mod runtime has no timer outside a view's cx.
 * @param {string} url
 * @param {number} ms
 * @returns {Promise<never>}
 */
async function deadline(url, ms) {
  await exec("sleep", [String(ms / 1000)], { timeout: ms + 5000 });
  throw new ServiceError(0, url);
}

/**
 * Asks a service and answers whatever it said, without judging the status: for a client that needs the status of an
 * error answer (Plannotator's 409 "already decided", a 404 for a session that's gone). Most callers want request().
 * @param {string} url
 * @param {{ method?: string, body?: unknown, headers?: Record<string, string> }} [options] body: sent as JSON
 * @returns {Promise<{ ok: boolean, status: number, text(): Promise<string>, json(): Promise<any> }>}
 */
export async function call(url, { method = "GET", body, headers = {} } = {}) {
  const r = await fetch(url, {
    method,
    headers: body === undefined ? headers : { "Content-Type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const answer = await r.text();
  return { ok: r.ok, status: r.status, text: async () => answer, json: async () => JSON.parse(answer) };
}

/**
 * Asks a service. Resolves with the parsed JSON answer ({} when empty), or its text with `text: true`;
 * rejects with a ServiceError on a non-2xx answer or after `timeout` ms.
 * @param {string} url
 * @param {RequestOptions} [options]
 * @returns {Promise<any>}
 */
export async function request(url, { auth, method = "GET", body, headers = {}, timeout, text = false } = {}) {
  /** @type {Record<string, string>} */
  const head = { Accept: text ? "*/*" : "application/json", ...headers };
  if (auth && "bearer" in auth) head.Authorization = `Bearer ${auth.bearer}`;
  if (auth && "basic" in auth) head.Authorization = basic(auth.basic);
  if (body !== undefined) head["Content-Type"] = "application/json";
  const asked = (async () => {
    const r = await fetch(url, { method, headers: head, body: body === undefined ? undefined : JSON.stringify(body) });
    const answer = await r.text();
    if (!r.ok) throw new ServiceError(r.status, url, detailOf(answer));
    if (text) return answer;
    return answer ? JSON.parse(answer) : {};
  })();
  return timeout ? Promise.race([asked, deadline(url, timeout)]) : asked;
}

/** @type {Map<string, { version: unknown, value: Promise<string | null> }>} */
const tokens = new Map();
/** @param {string} service @param {string} url */
const tokenKey = (service, url) => `${service} ${hostOf(url)}`;

/**
 * The token saved for `service` at the host of `url`, or null; read from Keychain once and kept until a token is
 * saved or deleted anywhere (TOKEN_VERSION) or forgetToken. A failed read isn't kept.
 * @param {string} service e.g. "herdr-jira"
 * @param {string} url the service's address
 * @returns {Promise<string | null>}
 */
export function token(service, url) {
  const key = tokenKey(service, url),
    version = shared(TOKEN_VERSION) ?? null,
    kept = tokens.get(key);
  if (kept && kept.version === version) return kept.value;
  const entry = { version, value: readSecret(service, url) };
  tokens.set(key, entry);
  entry.value.catch(() => tokens.get(key) === entry && tokens.delete(key));
  return entry.value;
}

/**
 * Drops the kept token, after the service rejected it (401): the next token() reads Keychain again.
 * @param {string} service
 * @param {string} url
 * @returns {void}
 */
export function forgetToken(service, url) {
  tokens.delete(tokenKey(service, url));
}

/**
 * Saves the token in Keychain; every copy of every mod reads it from the next request on.
 * @param {string} service
 * @param {string} url
 * @param {string} value
 * @param {string} label what Keychain Access shows ("Herdr Jira token")
 * @returns {Promise<void>}
 */
export async function saveToken(service, url, value, label) {
  await saveSecret(service, url, value, label);
  forgetToken(service, url);
  setShared(TOKEN_VERSION, Date.now());
}

/**
 * Deletes the token from Keychain, everywhere at once.
 * @param {string} service
 * @param {string} url
 * @returns {Promise<void>}
 */
export async function deleteToken(service, url) {
  await deleteSecret(service, url);
  forgetToken(service, url);
  setShared(TOKEN_VERSION, Date.now());
}
