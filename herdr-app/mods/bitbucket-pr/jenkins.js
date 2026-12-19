import { exec } from "herdr";
import { basic, buildBase, rootStage, parseFailures } from "./builds.js";

// Why a build on Jenkins failed: the stage it broke in and the failed tests of that stage's log.
// The token is "user:token" in the macOS Keychain (service herdr-jenkins, account: the Jenkins host).

const SERVICE = "herdr-jenkins";
export const JENKINS = "https://build.twiket.com";
const hostOf = (url) => /^https?:\/\/([^/]+)/.exec(url ?? "")?.[1] ?? null;

export async function readJenkinsToken(url = JENKINS) {
  const r = await exec("security", ["find-generic-password", "-s", SERVICE, "-a", hostOf(url), "-w"]).catch(() => null);
  return r?.code === 0 ? r.stdout.trim() || null : null;
}

export async function saveJenkinsToken(value, url = JENKINS) {
  const r = await exec("security", ["add-generic-password", "-U", "-s", SERVICE, "-a", hostOf(url), "-l", "Herdr Jenkins token", "-w", value]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "security failed");
}

async function json(url, auth) {
  const r = await fetch(url, { headers: { Accept: "application/json", Authorization: auth } });
  if (!r.ok) { const e = new Error(`Jenkins answered ${r.status}`); e.status = r.status; throw e; }
  return JSON.parse(await r.text());
}

// { stage, failure: { tests, total, tail }, log } for a finished failed build; null when it has no failed stage.
export async function failureOf(buildUrl) {
  const base = buildBase(buildUrl);
  if (!base) throw new Error("Not a Jenkins build address");
  const token = await readJenkinsToken(base);
  if (!token) { const e = new Error("Connect Jenkins in the settings to see why it failed"); e.status = 401; throw e; }
  const auth = basic(token);
  const stage = rootStage(await json(`${base}wfapi/describe`, auth));
  if (!stage) return null;
  const nodes = (await json(`${base}execution/node/${stage.id}/wfapi/describe`, auth)).stageFlowNodes ?? [];
  const node = nodes.find((n) => n.status === "FAILED") ?? nodes.at(-1);
  const text = node ? (await json(`${base}execution/node/${node.id}/wfapi/log`, auth)).text ?? "" : "";
  return { stage, failure: parseFailures(text), log: node ? `${base}execution/node/${node.id}/log/` : `${base}console` };
}
