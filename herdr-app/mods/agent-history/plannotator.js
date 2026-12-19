import { appHome, exec, terminals } from "herdr";
import * as fs from "fs/promises";

// The one bridge to Plannotator: pending(), document(id), decide(id, decision, feedback), history().
// A review is a file data/plans/pending/<pid>.json written by ~/dotfiles/bin/herdr-plannotator-open, and the label
// plannotator.review=<id> on the waiting terminal. Only this computer's reviews: the files and the servers are here.

export const LABEL = "plannotator.review";
export const pendingDir = () => `${appHome()}/data/plans/pending`;

const local = (terminal) => Boolean(terminal) && !terminal.includes("/");
const unlabel = (terminal) => exec("hc", ["label", terminal, `${LABEL}=`], { timeout: 5000 }).catch(() => null);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const SLACK = 5000;

// When each of the pids started (ms, to the second), or null when ps couldn't say: a pid left out is not running.
async function starts(pids) {
  if (!pids.length) return new Map();
  const r = await exec("env", ["LC_ALL=C", "ps", "-o", "pid=,lstart=", "-p", pids.join(",")], { timeout: 5000 }).catch(() => null);
  if (!r || (r.code !== 0 && r.stderr.trim())) return null;
  const out = new Map();
  for (const line of r.stdout.split("\n")) {
    const m = line.trim().match(/^(\d+)\s+\w+\s+(\w{3})\s+(\d+)\s+(\d+):(\d+):(\d+)\s+(\d{4})$/);
    if (m) out.set(Number(m[1]), new Date(+m[7], MONTHS.indexOf(m[2]), +m[3], +m[4], +m[5], +m[6]).getTime());
  }
  return out;
}

// true, false, or null (unknown: leave the record as it is). A pid now running another process is dead.
function state(r, started) {
  if (!Number.isInteger(r.pid) || r.pid <= 0) return false;
  if (!started) return null;
  if (!started.has(r.pid)) return false;
  const at = Date.parse(r.startedAt ?? "");
  return Number.isNaN(at) || Math.abs(started.get(r.pid) - at) <= SLACK;
}

async function readAll() {
  const dir = pendingDir();
  const names = await fs.readdir(dir);
  const all = await Promise.all(names.filter((n) => n.endsWith(".json") && !n.startsWith(".")).map(async (name) => {
    try { return { file: `${dir}/${name}`, ...JSON.parse(await fs.readFile(`${dir}/${name}`, "utf8")) }; } catch { return null; }
  }));
  return all.filter(Boolean);
}

// The reviews still waiting, oldest first. A dead server's file goes, and so does an older version of a plan (v2 of
// one comes with the same hostSession on the same port); the labels of the records it removed are taken off.
// Throws when the folder can't be read: then nothing is removed.
export async function pending() {
  await fs.mkdir(pendingDir(), { recursive: true }).catch(() => null);
  const labelled = terminals().filter((t) => t.labels?.[LABEL] && local(t.address));
  const all = await readAll();
  const started = await starts([...new Set(all.map((r) => r.pid).filter((pid) => Number.isInteger(pid) && pid > 0))]);
  const states = new Map(all.map((r) => [r, state(r, started)]));
  const seen = new Set(), kept = [], removed = all.filter((r) => states.get(r) === false);
  for (const r of all.filter((x) => states.get(x) !== false).sort((a, b) => (b.openedAt ?? 0) - (a.openedAt ?? 0))) {
    const key = r.hostSession && r.port ? `${r.hostSession}@${r.port}` : null;
    if (key && seen.has(key)) { if (states.get(r)) removed.push(r); continue; }
    if (key) seen.add(key);
    kept.push(r);
  }
  await Promise.all(removed.map((r) => fs.unlink(r.file).catch(() => null)));
  const keptIds = new Set(kept.map((r) => r.id)), gone = new Set(removed.map((r) => r.id).filter((id) => id && !keptIds.has(id)));
  await Promise.all(labelled.filter((t) => gone.has(t.labels[LABEL])).map((t) => unlabel(t.address)));
  return kept.sort((a, b) => (a.openedAt ?? 0) - (b.openedAt ?? 0)).map(({ file: _file, ...r }) => r);
}

export async function document(_id) {
  throw new Error("Reading a plan in Herdr comes in stage 2: open it in the browser");
}

export async function decide(_id, _decision, _feedback) {
  throw new Error("Deciding in Herdr comes in stage 2: decide in the browser");
}

export async function history() {
  return [];
}
