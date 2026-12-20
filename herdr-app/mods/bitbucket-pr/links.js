import { URL } from "url";
// The links of a task, found in its Jira text, its workspace notes and those added by hand. No UI and no Herdr
// here (tests/panels/links.test.js).

/**
 * @typedef {"confluence" | "figma" | "loop"} LinkKind
 * @typedef {{ kind: LinkKind, id: string, url: string, title: string | null, node?: string | null }} Link a page worth showing
 * @typedef {"jira" | "notes" | "hand"} LinkFrom where a link was found
 * @typedef {Link & { from: LinkFrom, of: string | null }} FoundLink a link and the task whose text it is in (null: the task itself)
 * @typedef {{ text: string | null | undefined, from: LinkFrom, of?: string | null }} LinkText a text to look for links in
 * @typedef {{ key: string, summary?: string, rel: "epic" | "parent", [more: string]: any }} ChainTask a task above, nearest last
 * @typedef {{ title?: string, ancestors?: string[] }} PageInfo a Confluence page's title and the titles above it
 */

/** The kinds of link shown, in order. @type {{ kind: LinkKind, label: string }[]} */
export const KINDS = [
  { kind: "confluence", label: "Confluence" },
  { kind: "figma", label: "Figma" },
  { kind: "loop", label: "Loop" },
];

const URL_RE = /https?:\/\/[^\s<>"'()[\]{}|\\^`]+/g;
/** @param {string} url */
const trim = (url) => url.replace(/[.,;:!?*_~]+$/, "");

/** @param {string} s */
const decode = (s) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
};

/**
 * A link worth showing, or null.
 * @param {string} raw
 * @returns {Link | null}
 */
export function classify(raw) {
  const url = trim(raw);
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase(),
    path = u.pathname;
  if (host.startsWith("confluence.")) {
    const id = u.searchParams.get("pageId") ?? /\/pages\/(\d+)/.exec(path)?.[1];
    const display = /^\/display\/([^/]+)\/([^/]+)/.exec(path);
    if (id) return { kind: "confluence", id, url, title: null };
    if (display) return { kind: "confluence", id: `${display[1]}/${display[2]}`, url, title: decode(display[2]) };
    return null;
  }
  if (host === "figma.com" || host.endsWith(".figma.com")) {
    const m = /^\/(?:file|design|proto|board|make|slides)\/([A-Za-z0-9]+)(?:\/(?:branch\/[A-Za-z0-9]+\/)?([^/?#]+))?/.exec(path);
    if (!m) return null;
    const node = u.searchParams.get("node-id");
    return { kind: "figma", id: `${m[1]}${node ? `#${node}` : ""}`, url, title: m[2] ? decode(m[2]).replace(/-/g, " ") : null, node };
  }
  if (host.startsWith("loop.") || host.endsWith(".loop.ru")) {
    const m = /\/pl\/([a-z0-9]{26})\b/.exec(path);
    return m ? { kind: "loop", id: m[1], url, title: null } : null;
  }
  return null;
}

/**
 * The links in the texts: one entry per page, the first source kept.
 * @param {LinkText[]} texts
 * @returns {FoundLink[]}
 */
export function findLinks(texts) {
  /** @type {Map<string, FoundLink>} */
  const seen = new Map();
  for (const { text, from, of = null } of texts) {
    for (const m of String(text ?? "").matchAll(URL_RE)) {
      const link = classify(m[0]);
      if (!link) continue;
      const id = `${link.kind}:${link.id}`;
      if (!seen.has(id)) seen.set(id, { ...link, from, of });
      else if (!seen.get(id).title && link.title) seen.get(id).title = link.title;
    }
  }
  return [...seen.values()];
}

/**
 * The links by kind, in KINDS order, empty kinds left out.
 * @template {Link} L
 * @param {L[]} links
 */
export const groupLinks = (links) => KINDS.map((k) => ({ ...k, links: links.filter((l) => l.kind === k.kind) })).filter((g) => g.links.length);

/**
 * What a link is called: its title, else its kind and id.
 * @param {Link} l
 * @returns {string}
 */
export const linkTitle = (l) => {
  /** @type {Record<LinkKind, string>} */
  const named = { confluence: `Page ${l.id}`, figma: "Figma file", loop: `Thread ${l.id.slice(0, 8)}` };
  const base = l.title ?? named[l.kind] ?? l.url;
  return l.node ? `${base} · frame ${l.node}` : base;
};

/**
 * One message for the worktree's agent: what the task is and where everything about it is.
 * @param {{ key: string, url: string, summary: string, status?: string, type?: string, branch?: string | null, links: Link[],
 *   chain?: ChainTask[] }} task
 * @returns {string}
 */
export function contextMessage({ key, url, summary, status, type, branch, links, chain = [] }) {
  const lines = [
    `Контекст задачи ${key}${branch ? ` (ветка ${branch})` : ""}.`,
    `${key}: ${summary}`,
    `Тип: ${type || "—"} · статус: ${status || "—"}`,
    `Jira: ${url}`,
    ...chain.map((a) => `${a.rel === "epic" ? "Эпик" : "Родитель"}: ${a.key} — ${a.summary}`),
  ];
  for (const g of groupLinks(links)) {
    lines.push("", `${g.label}:`);
    for (const l of g.links) lines.push(`- ${l.title ? `${l.title} — ` : ""}${l.url}`);
  }
  lines.push("", "Прочитай то, что нужно для текущей работы; ничего не меняй и не отвечай в треды, пока не попрошу.");
  return lines.join("\n");
}

/**
 * A system analysis page: under "Системная Аналитика", or named "[FE] …" / "[BE] …" / "SA …".
 * @param {PageInfo | null | undefined} page
 * @returns {boolean}
 */
export function isAnalysis(page) {
  if (!page) return false;
  if ((page.ancestors ?? []).some((a) => /системн\S*\s+аналит|system\s+analys/i.test(a))) return true;
  return /^\s*\[(FE|BE)\]|\bSA\b|\bСА\b/.test(page.title ?? "");
}

/**
 * What Docs shows: everything of the task itself; of the tasks above it only Figma and system analysis.
 * @param {FoundLink[]} links
 * @param {string} key the task
 * @param {Map<string, PageInfo>} pages confluence id -> its title and ancestors, once known
 * @returns {FoundLink[]}
 */
export function docsOf(links, key, pages) {
  return links
    .filter((l) => l.of === key || l.of === null || l.kind === "figma" || (l.kind === "confluence" && isAnalysis(pages.get(l.id))))
    .map((l) => (l.kind === "confluence" && pages.get(l.id)?.title ? { ...l, title: pages.get(l.id).title } : l));
}

/**
 * The tasks above: the parent (a sub-task's story), then the epic (its own, else the parent's). Epic first.
 * @template {{ key?: string }} T
 * @param {{ key: string }} task
 * @param {T | null | undefined} parent
 * @param {T | null | undefined} epic
 * @returns {(T & { rel: "epic" | "parent" })[]}
 */
export function chainOf(task, parent, epic) {
  return [...(epic ? [{ ...epic, rel: /** @type {const} */ ("epic") }] : []), ...(parent ? [{ ...parent, rel: /** @type {const} */ ("parent") }] : [])].filter(
    (x) => x.key && x.key !== task.key,
  );
}
