// @ts-check
import * as http from "./http.js";
import { buildBase, rootStage, parseFailures } from "./builds-data.js";

// Why a build on Jenkins failed: the stage it broke in and the failed tests of that stage's log.
// The token is "user:token" in the macOS Keychain (service herdr-jenkins, account: the Jenkins host).

/**
 * @typedef {import("./builds-data.js").FailedStage} FailedStage
 * @typedef {import("./builds-data.js").Failures} Failures
 * @typedef {{ id: string, status: string, [more: string]: any }} JenkinsNode a step of a stage's wfapi/describe
 */

const SERVICE = "herdr-jenkins";
/** Jenkins' address. */
export const JENKINS = "https://build.twiket.com";
/**
 * The Jenkins token ("user:token") saved in Keychain, or null.
 * @param {string} [url]
 * @returns {Promise<string | null>}
 */
export const readJenkinsToken = (url = JENKINS) => http.token(SERVICE, url);
/**
 * Saves the Jenkins token in Keychain.
 * @param {string} value "user:token"
 * @param {string} [url]
 * @returns {Promise<void>}
 */
export const saveJenkinsToken = (value, url = JENKINS) => http.saveToken(SERVICE, url, value, "Herdr Jenkins token");

/** @param {string} url @param {string} token "user:token" @returns {Promise<any>} */
async function json(url, token) {
  try {
    return await http.request(url, { auth: { basic: token } });
  } catch (e) {
    if (e instanceof http.ServiceError && e.status === 401) http.forgetToken(SERVICE, url);
    throw e;
  }
}

/**
 * Where a finished failed build broke: its stage, the failed tests of that stage's log and the log's address;
 * null when it has no failed stage. Rejects with status 401 when Jenkins isn't connected.
 * @param {string} buildUrl any page of the build
 * @returns {Promise<{ stage: FailedStage, failure: Failures, log: string } | null>}
 */
export async function failureOf(buildUrl) {
  const base = buildBase(buildUrl);
  if (!base) throw new Error("Not a Jenkins build address");
  const token = await readJenkinsToken(base);
  if (!token) throw Object.assign(new Error("Connect Jenkins in the settings to see why it failed"), { status: 401 });
  const stage = rootStage(await json(`${base}wfapi/describe`, token));
  if (!stage) return null;
  /** @type {JenkinsNode[]} */
  const nodes = (await json(`${base}execution/node/${stage.id}/wfapi/describe`, token)).stageFlowNodes ?? [];
  const node = nodes.find((n) => n.status === "FAILED") ?? nodes.at(-1);
  const text = node ? ((await json(`${base}execution/node/${node.id}/wfapi/log`, token)).text ?? "") : "";
  return { stage, failure: parseFailures(text), log: node ? `${base}execution/node/${node.id}/log/` : `${base}console` };
}
