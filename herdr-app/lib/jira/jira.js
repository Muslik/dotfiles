import { exec } from "herdr";
import { blockersOf, findJql, isLong, valueText } from "./task-data.js";

// Jira Server/Data Center REST v2 + Agile, with a personal access token kept in the Keychain.
export const DEFAULT_JIRA = "https://jira.twiket.com";
const KEYCHAIN_SERVICE = "herdr-jira";
const hostOf = (server) => /^https?:\/\/([^/:]+)/i.exec(server.trim())?.[1]?.toLowerCase() ?? null;

export async function readJiraToken(server) {
  const host = hostOf(server);
  if (!host) return null;
  const r = await exec("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", host, "-w"]);
  return r.code === 0 ? r.stdout.trim() || null : null;
}

export async function saveJiraToken(server, token) {
  const r = await exec("security", ["add-generic-password", "-U", "-s", KEYCHAIN_SERVICE, "-a", hostOf(server), "-l", "Herdr Jira token", "-w", token]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Keychain refused the token");
}

export class JiraError extends Error {
  constructor(status, url, detail) {
    super(detail ? `HTTP ${status}: ${detail}`
      : status === 403 ? "Jira refuses connections from this network (403). Is the VPN on?" : `HTTP ${status} on ${url}`);
    this.status = status;
    this.detail = detail;
  }
}

export function jira(server, token) {
  const base = server.replace(/\/+$/, "");
  async function request(path, method = "GET", body) {
    const headers = { Accept: "application/json", Authorization: `Bearer ${token}` };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const r = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    if (!r.ok) {
      let detail = null;
      try {
        const j = JSON.parse(text);
        detail = [...(j.errorMessages ?? []), ...Object.values(j.errors ?? {})].join("; ") || null;
      } catch {}
      throw new JiraError(r.status, path, detail);
    }
    return text ? JSON.parse(text) : {};
  }
  const q = (params) => Object.entries(params).filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
  let fieldIds = null;

  const api = {
    base,
    myself: () => request("/rest/api/2/myself"),

    // Custom field ids by name (Reviewer, Test Engineer, Sprint, Epic Link), looked up once.
    async fields() {
      if (fieldIds) return fieldIds;
      const all = await request("/rest/api/2/field");
      const byName = (name) => all.find((f) => f.name === name)?.id ?? null;
      fieldIds = { reviewer: byName("Reviewer"), tester: byName("Test Engineer"), sprint: byName("Sprint"), epic: byName("Epic Link") };
      return fieldIds;
    },

    // Every field of this Jira, to choose from.
    fieldList: async () => (await request("/rest/api/2/field")).map((f) => ({ id: f.id, name: f.name, long: isLong(f), type: isLong(f) ? "text" : f.schema?.items ?? f.schema?.type ?? "" })),

    // One task for the PR panel: what every Jira has, and the chosen fields by id.
    async task(key, ids) {
      const epic = (await api.fields()).epic;
      const fields = ["summary", "status", "issuetype", "assignee", "issuelinks", "description", "comment", "parent", epic, ...ids].filter(Boolean).join(",");
      const i = await request(`/rest/api/2/issue/${encodeURIComponent(key)}?${q({ fields, expand: "renderedFields" })}`), x = i.fields ?? {};
      return {
        key: i.key, summary: x.summary ?? "", status: x.status?.name ?? "", type: x.issuetype?.name ?? "", assignee: x.assignee?.displayName ?? null,
        blockers: blockersOf(x.issuelinks),
        texts: [x.description, ...(x.comment?.comments ?? []).map((c) => c.body)].filter(Boolean),
        parent: x.parent?.key ?? null, epic: (epic && x[epic]) || null,
        values: Object.fromEntries(ids.map((id) => [id, { text: valueText(x[id]), html: typeof i.renderedFields?.[id] === "string" ? i.renderedFields[id] : null }])),
      };
    },

    // A task above the one on screen (its parent, its epic): what it is and the text its links are in.
    async ancestor(key) {
      const epic = (await api.fields()).epic;
      const [i, remote] = await Promise.all([
        request(`/rest/api/2/issue/${encodeURIComponent(key)}?${q({ fields: ["summary", "status", "issuetype", "description", "comment", "parent", epic].filter(Boolean).join(",") })}`),
        api.remoteLinks(key),
      ]);
      const x = i.fields ?? {};
      return { key: i.key, summary: x.summary ?? "", status: x.status?.name ?? "", type: x.issuetype?.name ?? "",
        parent: x.parent?.key ?? null, epic: (epic && x[epic]) || null,
        texts: [x.description, ...(x.comment?.comments ?? []).map((c) => c.body), ...remote].filter(Boolean) };
    },

    // Pages linked to the task outside its text: Confluence puts the pages that mention it here.
    remoteLinks: async (key) => ((await request(`/rest/api/2/issue/${encodeURIComponent(key)}/remotelink`).catch(() => [])) ?? []).map((r) => r.object?.url).filter(Boolean),

    async cardFields() {
      const f = await api.fields();
      return ["summary", "status", "issuetype", "priority", "assignee", "parent", "updated", "project", f.reviewer, f.tester].filter(Boolean).join(",");
    },

    // Every issue a JQL matches (pages of 100), as cards.
    async search(jql, limit = 300) {
      const fields = await api.cardFields();
      const out = [];
      for (let startAt = 0; out.length < limit;) {
        const page = await request(`/rest/api/2/search?${q({ jql, fields, startAt, maxResults: Math.min(100, limit) })}`);
        out.push(...(page.issues ?? []));
        if (!page.issues?.length || out.length >= page.total) break;
        startAt = out.length;
      }
      return Promise.all(out.map((i) => api.card(i)));
    },

    // Tasks by words of the name first, then of the whole text; by a key or a link; by a number alone in any project.
    async find(text, filters) {
      const s = findJql(text, filters);
      if (!s) return [];
      if (s.number) {
        const found = await request(`/rest/api/2/issue/picker?${q({ query: s.number, currentJQL: "" })}`);
        const keys = [...new Set((found.sections ?? []).flatMap((x) => x.issues ?? []).map((x) => x.key))].filter((k) => k.split("-")[1].startsWith(s.number));
        return keys.length ? api.search([`key in (${keys.join(", ")})`, ...s.extra].join(" AND ") + " ORDER BY updated DESC", 30) : [];
      }
      const lists = await Promise.all(s.jql.map((jql) => api.search(jql, 30))), seen = new Set();
      return lists.flat().filter((c) => !seen.has(c.key) && seen.add(c.key));
    },

    async count(jql) {
      const page = await request(`/rest/api/2/search?${q({ jql, maxResults: 0 })}`);
      return page.total ?? 0;
    },

    async card(i) {
      const f = await api.fields(), x = i.fields ?? {};
      return {
        key: i.key,
        summary: x.summary ?? "",
        status: x.status?.name ?? "",
        statusId: x.status?.id ?? null,
        category: x.status?.statusCategory?.key ?? null,
        type: x.issuetype?.name ?? "",
        project: x.project?.key ?? i.key.split("-")[0],
        parent: x.parent?.key ?? null,
        assignee: x.assignee?.displayName ?? null,
        assigneeName: x.assignee?.name ?? null,
        reviewerName: f.reviewer ? x[f.reviewer]?.name ?? null : null,
        testerName: f.tester ? x[f.tester]?.name ?? null : null,
        updated: x.updated ? Date.parse(x.updated) : 0,
      };
    },

    boards: async (name) => (await request(`/rest/agile/1.0/board?${q({ name, maxResults: 50 })}`)).values ?? [],

    // A board's columns (status ids per column), type, base JQL and quick filters.
    async board(id) {
      const [info, config, model] = await Promise.all([
        request(`/rest/agile/1.0/board/${id}`),
        request(`/rest/agile/1.0/board/${id}/configuration`),
        request(`/rest/greenhopper/1.0/rapidviewconfig/editmodel.json?${q({ rapidViewId: id })}`).catch(() => ({})),
      ]);
      return {
        id, name: info.name, type: info.type,
        columns: (config.columnConfig?.columns ?? []).map((c) => ({ name: c.name, statusIds: c.statuses.map((s) => s.id) })),
        quickFilters: (model.quickFilterConfig?.quickFilters ?? []).map((f) => ({ id: f.id, name: f.name, query: f.query })),
        baseJql: info.type === "scrum" ? "sprint in openSprints()" : config.subQuery?.query ?? null,
      };
    },

    async boardIssues(board, quickFilterId, limit = 500) {
      const filter = board.quickFilters.find((f) => f.id === quickFilterId)?.query;
      const jql = [board.baseJql, filter].filter(Boolean).map((x) => `(${x})`).join(" AND ");
      const fields = await api.cardFields();
      const out = [];
      for (let startAt = 0; ;) {
        const page = await request(`/rest/agile/1.0/board/${board.id}/issue?${q({ jql, fields, startAt, maxResults: 100 })}`);
        out.push(...(page.issues ?? []));
        if (!page.issues?.length || out.length >= page.total || out.length >= limit) break;
        startAt = out.length;
      }
      return Promise.all(out.map((i) => api.card(i)));
    },

    // One issue for the detail pane: rendered description and comments, links, subtasks.
    async issue(key) {
      const f = await api.fields();
      const fields = ["summary", "status", "issuetype", "assignee", "reporter", "parent", "description", "comment", "issuelinks", "subtasks", "updated", f.reviewer, f.tester, f.sprint].filter(Boolean).join(",");
      const i = await request(`/rest/api/2/issue/${encodeURIComponent(key)}?${q({ fields, expand: "renderedFields" })}`);
      const x = i.fields ?? {}, rf = i.renderedFields ?? {};
      const sprints = f.sprint ? (x[f.sprint] ?? []).map((s) => /name=([^,\]]+)/.exec(String(s))?.[1] ?? s?.name).filter(Boolean) : [];
      return {
        key: i.key, summary: x.summary ?? "", status: x.status?.name ?? "", type: x.issuetype?.name ?? "",
        parent: x.parent ? { key: x.parent.key, summary: x.parent.fields?.summary ?? "" } : null,
        assignee: x.assignee?.displayName ?? null, reporter: x.reporter?.displayName ?? null,
        reviewer: f.reviewer ? x[f.reviewer]?.displayName ?? null : null,
        tester: f.tester ? x[f.tester]?.displayName ?? null : null,
        sprint: sprints.at(-1) ?? null,
        descriptionHtml: rf.description ?? "",
        comments: (x.comment?.comments ?? []).map((c, n) => ({
          id: c.id, author: c.author?.displayName ?? "?", created: Date.parse(c.created), html: rf.comment?.comments?.[n]?.body ?? c.body ?? "",
        })),
        links: [
          ...(x.subtasks ?? []).map((s) => ({ kind: "subtask", key: s.key, summary: s.fields?.summary ?? "", status: s.fields?.status?.name ?? "" })),
          ...(x.issuelinks ?? []).map((l) => {
            const other = l.outwardIssue ?? l.inwardIssue;
            return { kind: l.outwardIssue ? l.type?.outward : l.type?.inward, key: other?.key, summary: other?.fields?.summary ?? "", status: other?.fields?.status?.name ?? "" };
          }).filter((l) => l.key),
        ],
      };
    },

    transitions: async (key) => ((await request(`/rest/api/2/issue/${encodeURIComponent(key)}/transitions?expand=transitions.fields`)).transitions ?? [])
      .map((t) => ({ id: t.id, name: t.name, to: t.to?.name ?? "", required: Object.entries(t.fields ?? {}).filter(([, v]) => v.required).map(([id, v]) => ({ id, name: v.name })) })),
    transition: (key, id) => request(`/rest/api/2/issue/${encodeURIComponent(key)}/transitions`, "POST", { transition: { id } }),
    comment: (key, body) => request(`/rest/api/2/issue/${encodeURIComponent(key)}/comment`, "POST", { body }),
  };
  return api;
}
