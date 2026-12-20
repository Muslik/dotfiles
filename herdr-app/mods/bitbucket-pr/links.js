import { URL } from "url";
// The links of a task, found in its Jira text, its workspace notes and those added by hand. No UI and no Herdr
// here (tests/panels/links.test.js).

export const KINDS = [
  { kind: "confluence", label: "Confluence" },
  { kind: "figma", label: "Figma" },
  { kind: "loop", label: "Loop" },
];

const URL_RE = /https?:\/\/[^\s<>"'()[\]{}|\\^`]+/g;
const trim = (url) => url.replace(/[.,;:!?*_~]+$/, "");

const decode = (s) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
};

// { kind, id, url, title } for a link worth showing, or null.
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

// texts: [{ text, from, of }] (from: "jira" | "notes" | "hand"; of: the task whose text it is). One entry per page, the first source kept.
export function findLinks(texts) {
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

export const groupLinks = (links) => KINDS.map((k) => ({ ...k, links: links.filter((l) => l.kind === k.kind) })).filter((g) => g.links.length);

export const linkTitle = (l) => {
  const base = l.title ?? { confluence: `Page ${l.id}`, figma: "Figma file", loop: `Thread ${l.id.slice(0, 8)}` }[l.kind] ?? l.url;
  return l.node ? `${base} · frame ${l.node}` : base;
};

// One message for the worktree's agent: what the task is and where everything about it is.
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

// A system analysis page: under "Системная Аналитика", or named "[FE] …" / "[BE] …" / "SA …".
export function isAnalysis(page) {
  if (!page) return false;
  if ((page.ancestors ?? []).some((a) => /системн\S*\s+аналит|system\s+analys/i.test(a))) return true;
  return /^\s*\[(FE|BE)\]|\bSA\b|\bСА\b/.test(page.title ?? "");
}

// What Docs shows: everything of the task itself; of the tasks above it only Figma and system analysis.
// pages: confluence id -> { title, ancestors } once known.
export function docsOf(links, key, pages) {
  return links
    .filter((l) => l.of === key || l.of === null || l.kind === "figma" || (l.kind === "confluence" && isAnalysis(pages.get(l.id))))
    .map((l) => (l.kind === "confluence" && pages.get(l.id)?.title ? { ...l, title: pages.get(l.id).title } : l));
}

// The tasks above: the parent (a sub-task's story), then the epic (its own, else the parent's). Epic first.
export function chainOf(task, parent, epic) {
  return [...(epic ? [{ ...epic, rel: "epic" }] : []), ...(parent ? [{ ...parent, rel: "parent" }] : [])].filter((x) => x.key && x.key !== task.key);
}
