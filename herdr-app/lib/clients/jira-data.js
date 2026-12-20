// What the Task block says, worked out of Jira's answers. No UI and no Herdr here (tests/clients/jira-data.test.js).

// A field's value as text, whatever its type; null when it is empty.
export function valueText(v) {
  if (v === null || v === undefined || v === "") return null;
  if (Array.isArray(v)) return v.map(valueText).filter(Boolean).join(", ") || null;
  if (typeof v === "object") {
    const own = v.displayName ?? v.name ?? v.value ?? v.key ?? null;
    return v.child ? [own, valueText(v.child)].filter(Boolean).join(" / ") : own === null ? null : String(own);
  }
  const text = String(v).trim();
  return (
    /\bname=([^,\]]+)/.exec(text.startsWith("com.atlassian") ? text : "")?.[1] ?? // a sprint, printed as a Java object
    (/^\d{4}-\d\d-\d\dT/.test(text) ? text.slice(0, 10) : text || null)
  );
}

export const isLong = (field) => field.schema?.system === "description" || /:textarea$/.test(field.schema?.custom ?? "");

// Links that still hold the task: "is blocked by" something not done.
export function blockersOf(links = []) {
  return links
    .filter((l) => l.inwardIssue && /blocked by/i.test(l.type?.inward ?? "") && l.inwardIssue.fields?.status?.statusCategory?.key !== "done")
    .map((l) => ({ key: l.inwardIssue.key, summary: l.inwardIssue.fields?.summary ?? "", status: l.inwardIssue.fields?.status?.name ?? "" }));
}

// `acr.py why KEY`: who sent the task back and what Jenkins said then. Null unless it is still in that status.
export function parseWhy(text, status) {
  const lines = String(text ?? "").split("\n");
  const m = /^\S+: (.+?) → (.+?)\s{2,}(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d)\s+· (.+)$/.exec(lines[0] ?? "");
  if (!m || m[2] !== status) return null;
  const reasons = [];
  lines.forEach((line, i) => {
    const job = /^(\S.*) · (.+) · (https?:\/\/\S+)$/.exec(line);
    if (job) reasons.push({ job: job[2], url: job[3], text: (lines[i + 1] ?? "").trim() || job[1] });
  });
  return { from: m[1], to: m[2], at: Date.parse(`${m[3]}T${m[4]}${m[5]}:${m[6]}`), by: m[7].trim(), reasons };
}

// What needs a look, the worst first: shown beside the key when the block is folded.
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

// What was typed in the search, as JQL: { jql: [by name, by text] }, { number, extra } for a number alone, or null.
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
