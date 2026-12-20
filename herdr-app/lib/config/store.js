// @ts-check
// The person's JSON files in the app home (workbench.json, worktrees.json, tasks.json, board.json):
// read with the text they came from, written only over that text (a change made meanwhile is not lost).
import { appHome, readTextFile, writeTextFile } from "herdr";

/** @param {string} name */
const file = (name) => `${appHome()}/${name}`;

/**
 * A JSON file's content and the text it was read from; an absent file reads as {}.
 * @param {string} name the file in the app home, e.g. "workbench.json"
 * @returns {Promise<{ data: any, text: string | null, broken?: boolean }>} broken: the file isn't valid JSON (data is {})
 */
export async function readJson(name) {
  const text = await readTextFile(file(name)).catch(() => /** @type {string | null} */ (null));
  try {
    return { data: text ? JSON.parse(text) : {}, text };
  } catch {
    return { data: {}, text, broken: true };
  }
}

/**
 * Writes `data` over `text`, the content it was read from; fails when the file changed meanwhile.
 * @param {string} name
 * @param {any} data
 * @param {string | null} [text]
 * @returns {Promise<string>} the text written
 */
export async function writeJson(name, data, text) {
  const next = JSON.stringify(data, null, 2) + "\n";
  await writeTextFile(file(name), next, text ?? null);
  return next;
}

/**
 * Reads, changes and writes a JSON file; tried again once when another writer got there first.
 * @param {string} name
 * @param {(data: any) => any} change gets a copy; returns the new content (or changes the copy and returns nothing)
 * @returns {Promise<any>} the content written
 */
export async function updateJson(name, change) {
  for (let attempt = 0; ; attempt++) {
    const { data, text, broken } = await readJson(name);
    if (broken) throw new Error(`${name} is not valid JSON`);
    const next = change(JSON.parse(JSON.stringify(data))) ?? data;
    try {
      await writeJson(name, next, text);
      return next;
    } catch (e) {
      if (attempt) throw e;
    }
  }
}
