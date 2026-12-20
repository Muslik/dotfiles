// @ts-check
import * as http from "./http.js";
import { buildBase, rootStage, parseFailures } from "./builds-data.js";

// Why a build on Jenkins failed: the stage it broke in and the failed tests of that stage's log.
// The token is "user:token" in the macOS Keychain (service herdr-jenkins, account: the Jenkins host).

const SERVICE = "herdr-jenkins";
export const JENKINS = "https://build.twiket.com";
export const readJenkinsToken = (url = JENKINS) => http.token(SERVICE, url);
/** @param {string} value "user:token" @param {string} [url] */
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
 * { stage, failure: { tests, total, tail }, log } for a finished failed build; null when it has no failed stage.
 * @param {string} buildUrl
 */
export async function failureOf(buildUrl) {
  const base = buildBase(buildUrl);
  if (!base) throw new Error("Not a Jenkins build address");
  const token = await readJenkinsToken(base);
  if (!token) throw Object.assign(new Error("Connect Jenkins in the settings to see why it failed"), { status: 401 });
  const stage = rootStage(await json(`${base}wfapi/describe`, token));
  if (!stage) return null;
  const nodes = (await json(`${base}execution/node/${stage.id}/wfapi/describe`, token)).stageFlowNodes ?? [];
  const node = nodes.find((n) => n.status === "FAILED") ?? nodes.at(-1);
  const text = node ? ((await json(`${base}execution/node/${node.id}/wfapi/log`, token)).text ?? "") : "";
  return { stage, failure: parseFailures(text), log: node ? `${base}execution/node/${node.id}/log/` : `${base}console` };
}
