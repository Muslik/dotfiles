// @ts-check
// Tokens in the macOS Keychain: one generic password per service and host (service "herdr-jira", account
// "jira.twiket.com"). Every service reads, saves and forgets them the same way.
import { exec } from "herdr";

/** Keychain's code for "no such item". */
const NOT_FOUND = 44;

/**
 * The lowercase host of an address ("https://jira.twiket.com/x" → "jira.twiket.com"), or null.
 * @param {string | null | undefined} url
 * @returns {string | null}
 */
export const hostOf = (url) => /^https?:\/\/([^/:]+)/i.exec((url ?? "").trim())?.[1]?.toLowerCase() ?? null;

/**
 * The token saved for `service` at the host of `url`, or null when there is none.
 * Throws when Keychain can't be asked (locked, denied).
 * @param {string} service e.g. "herdr-jira"
 * @param {string} url the service's address
 * @returns {Promise<string | null>}
 */
export async function readSecret(service, url) {
  const host = hostOf(url);
  if (!host) return null;
  const r = await exec("security", ["find-generic-password", "-s", service, "-a", host, "-w"]);
  if (r.code === NOT_FOUND) return null;
  if (r.code !== 0) throw new Error(r.stderr.trim() || `Keychain didn't answer for ${service}`);
  return r.stdout.trim() || null;
}

/**
 * Saves (or replaces) the token for `service` at the host of `url`.
 * @param {string} service
 * @param {string} url
 * @param {string} value
 * @param {string} label what Keychain Access shows ("Herdr Jira token")
 */
export async function saveSecret(service, url, value, label) {
  const host = hostOf(url);
  if (!host) throw new Error(`Not an address: ${url}`);
  const r = await exec("security", ["add-generic-password", "-U", "-s", service, "-a", host, "-l", label, "-w", value]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Keychain refused the token");
}

/**
 * Forgets the token for `service` at the host of `url`; nothing saved is fine.
 * @param {string} service
 * @param {string} url
 */
export async function deleteSecret(service, url) {
  const host = hostOf(url);
  if (!host) return;
  const r = await exec("security", ["delete-generic-password", "-s", service, "-a", host]);
  if (r.code !== 0 && r.code !== NOT_FOUND) throw new Error(r.stderr.trim() || "Keychain refused to delete the token");
}
