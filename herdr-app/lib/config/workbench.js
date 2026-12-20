// @ts-check
// workbench.json — the person's preferences — and the copy every mod reads synchronously: Workbench publishes the
// file into shared "workbench.config" when it starts and after every change, so render() never waits on a file.
import { appHome, readTextFile, spaces } from "herdr";
import { setShared, shared, staleKeys } from "./state.js";
import { readJson, updateJson } from "./store.js";

/**
 * The work services: addresses and polling (tokens are in Keychain, lib/config/secrets.js).
 * @typedef {{ server: string, jira: string, interval: number, reviewBot: string, taskFields: { id: string, name: string, long?: boolean, warn?: boolean }[], taskFolded?: boolean }} Services
 */

/**
 * What mods read of workbench.json.
 * @typedef {{
 *   panels: { id: string, name?: string, hidden?: boolean }[],
 *   prefix: string | null,
 *   keys: Record<string, string | null>,
 *   commands: { id: string, name: string, command: string }[],
 *   services: Partial<Services>,
 *   board: { firstMessage?: string },
 * }} WorkbenchConfig
 * @typedef {import("../agents/providers.js").Bench & Partial<WorkbenchConfig> & { [more: string]: unknown }} WorkbenchFile
 *   workbench.json: the agents' part and what mods read of it
 */

export const CONFIG_KEY = "workbench.config";

/** @type {Services} */
export const SERVICE_DEFAULTS = {
  server: "https://bitbucket.twiket.com",
  jira: "https://jira.twiket.com",
  interval: 60,
  reviewBot: "~/Projects/harness/work/skills/auto-code-review/scripts/acr.py",
  taskFields: [],
};

/** The published preferences (empty until Workbench has started). @returns {WorkbenchConfig} */
export const workbench = () =>
  /** @type {WorkbenchConfig} */ ({
    panels: [],
    prefix: null,
    keys: {},
    commands: [],
    services: {},
    board: {},
    ...(shared(CONFIG_KEY) ?? {}),
  });

/** The work services with their defaults. @returns {Services} */
export const services = () => ({ ...SERVICE_DEFAULTS, ...workbench().services });

/**
 * Publishes workbench.json for the mods.
 * @param {WorkbenchFile} bench the file's content
 */
export function publish(bench) {
  setShared(CONFIG_KEY, {
    panels: bench.panels ?? [],
    prefix: bench.prefix ?? null,
    keys: bench.keys ?? {},
    commands: bench.commands ?? [],
    services: bench.services ?? {},
    board: bench.board ?? {},
  });
}

/**
 * Saves some of the services' settings into workbench.json and publishes it.
 * @param {Partial<Services>} next
 */
export async function saveServices(next) {
  publish(await updateJson("workbench.json", (/** @type {WorkbenchFile} */ bench) => ({ ...bench, services: { ...(bench.services ?? {}), ...next } })));
}

/**
 * Moves what used to live elsewhere into workbench.json, once: the services from shared "bitbucket-pr.config"
 * (they had no file) and the board's first message from board.json. Then publishes the file.
 */
export async function migrateAndPublish() {
  const { data: board } = await readJson("board.json");
  const old = shared("bitbucket-pr.config");
  const bench = await updateJson("workbench.json", (/** @type {WorkbenchFile} */ b) => {
    if (old && !b.services) b.services = old;
    if (board.firstMessage && !b.board?.firstMessage) b.board = { ...(b.board ?? {}), firstMessage: board.firstMessage };
    return b;
  });
  if (old) setShared("bitbucket-pr.config", null);
  publish(bench);
}

/**
 * Clears what shared state keeps for nothing (lib/config/state.js staleKeys): run once when Workbench starts.
 * shared.json is Herdr's file; it is only read here, the keys are cleared through setShared.
 */
export async function pruneShared() {
  const text = await readTextFile(`${appHome()}/shared.json`).catch(() => /** @type {string | null} */ (null));
  if (!text) return;
  /** @type {Record<string, unknown>} */
  let all;
  try {
    all = JSON.parse(text);
  } catch {
    return;
  }
  const tabs = new Set(spaces().flatMap((/** @type {{ tabs: { id: string }[] }} */ space) => space.tabs.map((tab) => tab.id)));
  for (const name of staleKeys(Object.keys(all), tabs)) if (all[name] !== null) setShared(name, null);
}
