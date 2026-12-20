// @ts-check
// What the Task block says, worked out of Jira's answers. No UI and no Herdr here (tests/clients/jira-data.test.js).

/**
 * @typedef {{ name?: string, id?: string, statusCategory?: { key?: string, [more: string]: any }, [more: string]: any }} JiraStatus
 * @typedef {{ key: string, fields?: { summary?: string, status?: JiraStatus, [more: string]: any }, [more: string]: any }} JiraIssueRef
 *   a linked issue, a subtask or a parent, with the few fields Jira sends along
 * @typedef {{ type?: { inward?: string, outward?: string, [more: string]: any }, inwardIssue?: JiraIssueRef,
 *   outwardIssue?: JiraIssueRef, [more: string]: any }} JiraLink an entry of an issue's issuelinks
 * @typedef {{ id: string, name: string, schema?: { type?: string, items?: string, system?: string, custom?: string,
 *   [more: string]: any }, [more: string]: any }} JiraField an entry of /rest/api/2/field
 * @typedef {{ key: string, summary: string, status: string }} Blocker
 * @typedef {{ job: string, url: string, text: string }} WhyReason
 * @typedef {{ from: string, to: string, at: number, by: string, reasons: WhyReason[] }} Returned
 * @typedef {{ tone: string, text: string }} Flag tone: "bad" or "warn"
 */

/**
 * A field's value as text, whatever its type; null when it is empty.
 * @param {unknown} v
 * @returns {string | null}
 */
export function valueText(v) {
  if (v === null || v === undefined || v === "") return null;
  if (Array.isArray(v)) return v.map(valueText).filter(Boolean).join(", ") || null;
  if (typeof v === "object") {
    /** @type {any} */
    const o = v;
    const own = o.displayName ?? o.name ?? o.value ?? o.key ?? null;
    return o.child ? [own, valueText(o.child)].filter(Boolean).join(" / ") : own === null ? null : String(own);
  }
  const text = String(v).trim();
  return (
    /\bname=([^,\]]+)/.exec(text.startsWith("com.atlassian") ? text : "")?.[1] ?? // a sprint, printed as a Java object
    (/^\d{4}-\d\d-\d\dT/.test(text) ? text.slice(0, 10) : text || null)
  );
}

/**
 * Whether a field holds long text (the description, a textarea), shown as a block and not a line.
 * @param {JiraField} field
 * @returns {boolean}
 */
export const isLong = (field) => field.schema?.system === "description" || /:textarea$/.test(field.schema?.custom ?? "");

/**
 * Links that still hold the task: "is blocked by" something not done.
 * @param {JiraLink[]} [links]
 * @returns {Blocker[]}
 */
export function blockersOf(links = []) {
  return links
    .filter((l) => l.inwardIssue && /blocked by/i.test(l.type?.inward ?? "") && l.inwardIssue.fields?.status?.statusCategory?.key !== "done")
    .map((l) => ({ key: l.inwardIssue.key, summary: l.inwardIssue.fields?.summary ?? "", status: l.inwardIssue.fields?.status?.name ?? "" }));
}

/**
 * `acr.py why KEY`: who sent the task back and what Jenkins said then. Null unless it is still in that status.
 * @param {string | null | undefined} text
 * @param {string} status the task's status now
 * @returns {Returned | null}
 */
export function parseWhy(text, status) {
  const lines = String(text ?? "").split("\n");
  const m = /^\S+: (.+?) → (.+?)\s{2,}(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)\s+· (.+)$/.exec(lines[0] ?? "");
  if (!m || m[2] !== status) return null;
  /** @type {WhyReason[]} */
  const reasons = [];
  lines.forEach((line, i) => {
    const job = /^(\S.*) · (.+) · (https?:\/\/\S+)$/.exec(line);
    if (job) reasons.push({ job: job[2], url: job[3], text: (lines[i + 1] ?? "").trim() || job[1] });
  });
  return { from: m[1], to: m[2], at: Date.parse(`${m[3]}T${m[4]}${m[5]}:${m[6]}`), by: m[7].trim(), reasons };
}

/**
 * What needs a look, the worst first: shown beside the key when the block is folded.
 * @param {{ data?: { values: Record<string, { text?: string | null }>, blockers: Blocker[] } | null, returned?: Returned | null,
 *   moveError?: { to: string } | null }} entry the task as the Task block keeps it
 * @param {{ id: string, name: string, warn?: boolean }[]} fields the fields shown
 * @param {(at: number) => string} ago
 * @returns {Flag[]}
 */
export function flagsOf({ data, returned, moveError }, fields, ago) {
  if (!data) return [];
  const empty = fields.filter((f) => f.warn && !data.values[f.id]?.text);
  return [
    ...(returned ? [{ tone: "bad", text: `sent back ${ago(returned.at)}` }] : []),
    ...data.blockers.map((b) => ({ tone: "bad", text: `blocked by ${b.key}` })),
    ...(moveError ? [{ tone: "warn", text: `not moved to ${moveError.to}` }] : []),
    ...empty.map((f) => ({ tone: "warn", text: `${f.name} empty` })),
  ];
}

/**
 * What was typed in the search, as JQL: { jql: [by name, by text] }, { number, extra } for a number alone, or null.
 * @param {string} text
 * @param {{ mine?: boolean, open?: boolean }} [filters] mine: assigned to or reported by me; open: not done
 * @returns {{ jql: string[], number?: undefined, extra?: undefined } | { number: string, extra: string[], jql?: undefined } | null}
 */
export function findJql(text, { mine = false, open = false } = {}) {
  const typed = text.trim(),
    key = /^(?:\S*\/browse\/)?([a-z][a-z0-9]+-\d+)(?:[?#]\S*)?$/i.exec(typed)?.[1]?.toUpperCase();
  if (key) return { jql: [`key = "${key}"`] };
  const extra = [...(mine ? ["(assignee = currentUser() OR reporter = currentUser())"] : []), ...(open ? ["statusCategory != Done"] : [])];
  if (/^\d+$/.test(typed)) return { number: typed, extra };
  const words = typed
    .replace(/[^\p{L}\p{N}_]+/gu, " ")
    .split(" ")
    .filter((w) => w.length > 1);
  if (!words.length) return null;
  return { jql: ["summary", "text"].map((field) => [...words.map((w) => `${field} ~ "${w}*"`), ...extra].join(" AND ") + " ORDER BY updated DESC") };
}
