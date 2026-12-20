// @ts-check
import * as http from "./http.js";
import { blockersOf, findJql, isLong, valueText } from "./jira-data.js";

// Jira Server/Data Center REST v2 + Agile, with a personal access token kept in the Keychain.

/**
 * @typedef {import("./jira-data.js").JiraField} JiraField
 * @typedef {import("./jira-data.js").JiraIssueRef} JiraIssueRef
 * @typedef {import("./jira-data.js").JiraLink} JiraLink
 * @typedef {import("./jira-data.js").JiraStatus} JiraStatus
 * @typedef {{ name?: string, displayName?: string, [more: string]: any }} JiraUser
 * @typedef {{ id: string, body?: string, created: string, author?: JiraUser, [more: string]: any }} JiraComment
 * @typedef {{ summary?: string, status?: JiraStatus, issuetype?: { name?: string, [more: string]: any }, assignee?: JiraUser,
 *   reporter?: JiraUser, parent?: JiraIssueRef, project?: { key?: string, [more: string]: any }, description?: string,
 *   comment?: { comments?: JiraComment[], [more: string]: any }, issuelinks?: JiraLink[], subtasks?: JiraIssueRef[],
 *   updated?: string, [more: string]: any }} JiraFields an issue's fields; custom fields by id
 * @typedef {{ key: string, fields?: JiraFields, renderedFields?: { description?: string,
 *   comment?: { comments?: { body?: string }[] }, [more: string]: any }, [more: string]: any }} JiraIssue
 * @typedef {{ issues?: JiraIssue[], total?: number, [more: string]: any }} JiraSearchPage
 * @typedef {{ reviewer: string | null, tester: string | null, sprint: string | null, epic: string | null }} FieldIds
 * @typedef {{ id: number | string, name: string, type: string, columns: { name: string, statusIds: string[] }[],
 *   quickFilters: { id: number, name: string, query: string }[], baseJql: string | null }} JiraBoard
 * @typedef {{ id: string, name: string, to?: { name?: string }, fields?: Record<string, { required?: boolean, name: string }>,
 *   [more: string]: any }} JiraTransition
 * @typedef {import("./jira-data.js").Blocker} Blocker
 * @typedef {{ key: string, summary: string, status: string, type: string, assignee: string | null, blockers: Blocker[],
 *   texts: string[], parent: string | null, epic: string | null, values: Record<string, { text: string | null, html: string | null }> }} JiraTask
 *   a task for the PR panel; values: the chosen fields by id
 * @typedef {{ key: string, summary: string, status: string, type: string, parent: string | null, epic: string | null,
 *   texts: string[] }} JiraAncestor a task above the one on screen and the text its links are in
 * @typedef {{ key: string, summary: string, status: string, statusId: string | null, category: string | null, type: string,
 *   project: string, parent: string | null, assignee: string | null, assigneeName: string | null, reviewerName: string | null,
 *   testerName: string | null, updated: number }} JiraCard an issue as a board card
 * @typedef {{ kind: string, key: string, summary: string, status: string }} JiraIssueLink a subtask or a linked issue
 * @typedef {{ key: string, summary: string, status: string, type: string, parent: { key: string, summary: string } | null,
 *   assignee: string | null, reporter: string | null, reviewer: string | null, tester: string | null, sprint: string | null,
 *   descriptionHtml: string, comments: { id: string, author: string, created: number, html: string }[],
 *   links: JiraIssueLink[] }} JiraIssueDetail an issue for the detail pane
 * @typedef {{ id: string, name: string, to: string, required: { id: string, name: string }[] }} JiraMove a status the issue can
 *   move to and the fields that move asks for
 * @typedef {{
 *   base: string,
 *   myself: () => Promise<JiraUser>,
 *   fields: () => Promise<FieldIds>,
 *   fieldList: () => Promise<{ id: string, name: string, long: boolean, type: string }[]>,
 *   task: (key: string, ids: string[]) => Promise<JiraTask>,
 *   ancestor: (key: string) => Promise<JiraAncestor>,
 *   remoteLinks: (key: string) => Promise<string[]>,
 *   cardFields: () => Promise<string>,
 *   search: (jql: string, limit?: number) => Promise<JiraCard[]>,
 *   find: (text: string, filters?: { mine?: boolean, open?: boolean }) => Promise<JiraCard[]>,
 *   count: (jql: string) => Promise<number>,
 *   card: (i: JiraIssue) => Promise<JiraCard>,
 *   boards: (name: string) => Promise<{ id: number, name: string, type: string, [more: string]: any }[]>,
 *   board: (id: number | string) => Promise<JiraBoard>,
 *   boardIssues: (board: JiraBoard, quickFilterId: number | null | undefined, limit?: number) => Promise<JiraCard[]>,
 *   issue: (key: string) => Promise<JiraIssueDetail>,
 *   transitions: (key: string) => Promise<JiraMove[]>,
 *   transition: (key: string, id: string) => Promise<unknown>,
 *   comment: (key: string, body: string) => Promise<unknown>,
 * }} JiraClient
 */

/** Jira's address. */
export const DEFAULT_JIRA = "https://jira.twiket.com";
const KEYCHAIN_SERVICE = "herdr-jira";
/**
 * The Jira token saved in Keychain for `server`, or null.
 * @param {string} server
 * @returns {Promise<string | null>}
 */
export const readJiraToken = (server) => http.token(KEYCHAIN_SERVICE, server);
/**
 * Saves the Jira token in Keychain.
 * @param {string} server
 * @param {string} token
 * @returns {Promise<void>}
 */
export const saveJiraToken = (server, token) => http.saveToken(KEYCHAIN_SERVICE, server, token, "Herdr Jira token");

/**
 * A client for one Jira: every call rejects with an http.ServiceError when Jira says no; a 401 drops the kept token.
 * @param {string} server
 * @param {string} token
 * @returns {JiraClient}
 */
export function jira(server, token) {
  const base = server.replace(/\/+$/, "");
  /** @param {string} path @param {string} [method] @param {unknown} [body] @returns {Promise<any>} */
  async function request(path, method = "GET", body) {
    try {
      return await http.request(`${base}${path}`, { auth: { bearer: token }, method, body });
    } catch (e) {
      if (e instanceof http.ServiceError && e.status === 401) http.forgetToken(KEYCHAIN_SERVICE, server);
      throw e;
    }
  }
  /** @param {Record<string, any>} params */
  const q = (params) =>
    Object.entries(params)
      .filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
  /** @type {FieldIds | null} */
  let fieldIds = null;

  /** @type {JiraClient} */
  const api = {
    base,
    /** @returns {Promise<JiraUser>} */
    myself: () => request("/rest/api/2/myself"),

    /**
     * Custom field ids by name (Reviewer, Test Engineer, Sprint, Epic Link), looked up once.
     * @returns {Promise<FieldIds>}
     */
    async fields() {
      if (fieldIds) return fieldIds;
      /** @type {JiraField[]} */
      const all = await request("/rest/api/2/field");
      /** @param {string} name */
      const byName = (name) => all.find((f) => f.name === name)?.id ?? null;
      fieldIds = { reviewer: byName("Reviewer"), tester: byName("Test Engineer"), sprint: byName("Sprint"), epic: byName("Epic Link") };
      return fieldIds;
    },

    /**
     * Every field of this Jira, to choose from.
     * @returns {Promise<{ id: string, name: string, long: boolean, type: string }[]>}
     */
    fieldList: async () =>
      (await request("/rest/api/2/field")).map((/** @type {JiraField} */ f) => ({
        id: f.id,
        name: f.name,
        long: isLong(f),
        type: isLong(f) ? "text" : (f.schema?.items ?? f.schema?.type ?? ""),
      })),

    /**
     * One task for the PR panel: what every Jira has, and the chosen fields by id.
     * @param {string} key
     * @param {string[]} ids the chosen fields
     * @returns {Promise<JiraTask>}
     */
    async task(key, ids) {
      const epic = (await api.fields()).epic;
      const fields = ["summary", "status", "issuetype", "assignee", "issuelinks", "description", "comment", "parent", epic, ...ids].filter(Boolean).join(",");
      /** @type {JiraIssue} */
      const i = await request(`/rest/api/2/issue/${encodeURIComponent(key)}?${q({ fields, expand: "renderedFields" })}`),
        x = i.fields ?? {};
      return {
        key: i.key,
        summary: x.summary ?? "",
        status: x.status?.name ?? "",
        type: x.issuetype?.name ?? "",
        assignee: x.assignee?.displayName ?? null,
        blockers: blockersOf(x.issuelinks),
        texts: [x.description, ...(x.comment?.comments ?? []).map((c) => c.body)].filter(Boolean),
        parent: x.parent?.key ?? null,
        epic: (epic && x[epic]) || null,
        values: Object.fromEntries(
          ids.map((id) => [id, { text: valueText(x[id]), html: typeof i.renderedFields?.[id] === "string" ? i.renderedFields[id] : null }]),
        ),
      };
    },

    /**
     * A task above the one on screen (its parent, its epic): what it is and the text its links are in.
     * @param {string} key
     * @returns {Promise<JiraAncestor>}
     */
    async ancestor(key) {
      const epic = (await api.fields()).epic;
      /** @type {[JiraIssue, string[]]} */
      const [i, remote] = await Promise.all([
        request(
          `/rest/api/2/issue/${encodeURIComponent(key)}?${q({ fields: ["summary", "status", "issuetype", "description", "comment", "parent", epic].filter(Boolean).join(",") })}`,
        ),
        api.remoteLinks(key),
      ]);
      const x = i.fields ?? {};
      return {
        key: i.key,
        summary: x.summary ?? "",
        status: x.status?.name ?? "",
        type: x.issuetype?.name ?? "",
        parent: x.parent?.key ?? null,
        epic: (epic && x[epic]) || null,
        texts: [x.description, ...(x.comment?.comments ?? []).map((c) => c.body), ...remote].filter(Boolean),
      };
    },

    /**
     * Pages linked to the task outside its text: Confluence puts the pages that mention it here.
     * @param {string} key
     * @returns {Promise<string[]>}
     */
    remoteLinks: async (key) =>
      ((await request(`/rest/api/2/issue/${encodeURIComponent(key)}/remotelink`).catch(() => /** @type {any[]} */ ([]))) ?? [])
        .map((/** @type {{ object?: { url?: string } }} */ r) => r.object?.url)
        .filter(Boolean),

    /**
     * The fields a card shows, as Jira's `fields` parameter.
     * @returns {Promise<string>}
     */
    async cardFields() {
      const f = await api.fields();
      return ["summary", "status", "issuetype", "priority", "assignee", "parent", "updated", "project", f.reviewer, f.tester].filter(Boolean).join(",");
    },

    /**
     * Every issue a JQL matches (pages of 100), as cards.
     * @param {string} jql
     * @param {number} [limit]
     * @returns {Promise<JiraCard[]>}
     */
    async search(jql, limit = 300) {
      const fields = await api.cardFields();
      /** @type {JiraIssue[]} */
      const out = [];
      for (let startAt = 0; out.length < limit;) {
        /** @type {JiraSearchPage} */
        const page = await request(`/rest/api/2/search?${q({ jql, fields, startAt, maxResults: Math.min(100, limit) })}`);
        out.push(...(page.issues ?? []));
        if (!page.issues?.length || out.length >= page.total) break;
        startAt = out.length;
      }
      return Promise.all(out.map((i) => api.card(i)));
    },

    /**
     * Tasks by words of the name first, then of the whole text; by a key or a link; by a number alone in any project.
     * @param {string} text
     * @param {{ mine?: boolean, open?: boolean }} [filters]
     * @returns {Promise<JiraCard[]>}
     */
    async find(text, filters) {
      const s = findJql(text, filters);
      if (!s) return [];
      if (s.number) {
        /** @type {{ sections?: { issues?: { key: string }[] }[] }} */
        const found = await request(`/rest/api/2/issue/picker?${q({ query: s.number, currentJQL: "" })}`);
        const keys = [...new Set((found.sections ?? []).flatMap((x) => x.issues ?? []).map((x) => x.key))].filter((k) => k.split("-")[1].startsWith(s.number));
        return keys.length ? api.search([`key in (${keys.join(", ")})`, ...s.extra].join(" AND ") + " ORDER BY updated DESC", 30) : [];
      }
      const lists = await Promise.all(s.jql.map((jql) => api.search(jql, 30))),
        seen = new Set();
      return lists.flat().filter((c) => !seen.has(c.key) && seen.add(c.key));
    },

    /**
     * How many issues a JQL matches.
     * @param {string} jql
     * @returns {Promise<number>}
     */
    async count(jql) {
      const page = await request(`/rest/api/2/search?${q({ jql, maxResults: 0 })}`);
      return page.total ?? 0;
    },

    /**
     * An issue as a board card.
     * @param {JiraIssue} i
     * @returns {Promise<JiraCard>}
     */
    async card(i) {
      const f = await api.fields(),
        x = i.fields ?? {};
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
        reviewerName: f.reviewer ? (x[f.reviewer]?.name ?? null) : null,
        testerName: f.tester ? (x[f.tester]?.name ?? null) : null,
        updated: x.updated ? Date.parse(x.updated) : 0,
      };
    },

    /**
     * Agile boards whose name has `name`.
     * @param {string} name
     * @returns {Promise<{ id: number, name: string, type: string, [more: string]: any }[]>}
     */
    boards: async (name) => (await request(`/rest/agile/1.0/board?${q({ name, maxResults: 50 })}`)).values ?? [],

    /**
     * A board's columns (status ids per column), type, base JQL and quick filters.
     * @param {number | string} id
     * @returns {Promise<JiraBoard>}
     */
    async board(id) {
      const [info, config, model] = await Promise.all([
        request(`/rest/agile/1.0/board/${id}`),
        request(`/rest/agile/1.0/board/${id}/configuration`),
        request(`/rest/greenhopper/1.0/rapidviewconfig/editmodel.json?${q({ rapidViewId: id })}`).catch(() => ({})),
      ]);
      return {
        id,
        name: info.name,
        type: info.type,
        columns: (config.columnConfig?.columns ?? []).map((/** @type {{ name: string, statuses: { id: string }[] }} */ c) => ({
          name: c.name,
          statusIds: c.statuses.map((s) => s.id),
        })),
        quickFilters: (model.quickFilterConfig?.quickFilters ?? []).map((/** @type {{ id: number, name: string, query: string }} */ f) => ({
          id: f.id,
          name: f.name,
          query: f.query,
        })),
        baseJql: info.type === "scrum" ? "sprint in openSprints()" : (config.subQuery?.query ?? null),
      };
    },

    /**
     * A board's issues as cards, narrowed by one of its quick filters.
     * @param {JiraBoard} board
     * @param {number | null | undefined} quickFilterId
     * @param {number} [limit]
     * @returns {Promise<JiraCard[]>}
     */
    async boardIssues(board, quickFilterId, limit = 500) {
      const filter = board.quickFilters.find((f) => f.id === quickFilterId)?.query;
      const jql = [board.baseJql, filter]
        .filter(Boolean)
        .map((x) => `(${x})`)
        .join(" AND ");
      const fields = await api.cardFields();
      /** @type {JiraIssue[]} */
      const out = [];
      for (let startAt = 0; ;) {
        /** @type {JiraSearchPage} */
        const page = await request(`/rest/agile/1.0/board/${board.id}/issue?${q({ jql, fields, startAt, maxResults: 100 })}`);
        out.push(...(page.issues ?? []));
        if (!page.issues?.length || out.length >= page.total || out.length >= limit) break;
        startAt = out.length;
      }
      return Promise.all(out.map((i) => api.card(i)));
    },

    /**
     * One issue for the detail pane: rendered description and comments, links, subtasks.
     * @param {string} key
     * @returns {Promise<JiraIssueDetail>}
     */
    async issue(key) {
      const f = await api.fields();
      const fields = [
        "summary",
        "status",
        "issuetype",
        "assignee",
        "reporter",
        "parent",
        "description",
        "comment",
        "issuelinks",
        "subtasks",
        "updated",
        f.reviewer,
        f.tester,
        f.sprint,
      ]
        .filter(Boolean)
        .join(",");
      /** @type {JiraIssue} */
      const i = await request(`/rest/api/2/issue/${encodeURIComponent(key)}?${q({ fields, expand: "renderedFields" })}`);
      const x = i.fields ?? {},
        rf = i.renderedFields ?? {};
      const sprints = f.sprint ? (x[f.sprint] ?? []).map((/** @type {any} */ s) => /name=([^,\]]+)/.exec(String(s))?.[1] ?? s?.name).filter(Boolean) : [];
      return {
        key: i.key,
        summary: x.summary ?? "",
        status: x.status?.name ?? "",
        type: x.issuetype?.name ?? "",
        parent: x.parent ? { key: x.parent.key, summary: x.parent.fields?.summary ?? "" } : null,
        assignee: x.assignee?.displayName ?? null,
        reporter: x.reporter?.displayName ?? null,
        reviewer: f.reviewer ? (x[f.reviewer]?.displayName ?? null) : null,
        tester: f.tester ? (x[f.tester]?.displayName ?? null) : null,
        sprint: sprints.at(-1) ?? null,
        descriptionHtml: rf.description ?? "",
        comments: (x.comment?.comments ?? []).map((c, n) => ({
          id: c.id,
          author: c.author?.displayName ?? "?",
          created: Date.parse(c.created),
          html: rf.comment?.comments?.[n]?.body ?? c.body ?? "",
        })),
        links: [
          ...(x.subtasks ?? []).map((s) => ({ kind: "subtask", key: s.key, summary: s.fields?.summary ?? "", status: s.fields?.status?.name ?? "" })),
          ...(x.issuelinks ?? [])
            .map((l) => {
              const other = l.outwardIssue ?? l.inwardIssue;
              return {
                kind: l.outwardIssue ? l.type?.outward : l.type?.inward,
                key: other?.key,
                summary: other?.fields?.summary ?? "",
                status: other?.fields?.status?.name ?? "",
              };
            })
            .filter((l) => l.key),
        ],
      };
    },

    /**
     * Where the issue can move now, and the fields each move asks for.
     * @param {string} key
     * @returns {Promise<JiraMove[]>}
     */
    transitions: async (key) =>
      ((await request(`/rest/api/2/issue/${encodeURIComponent(key)}/transitions?expand=transitions.fields`)).transitions ?? []).map(
        (/** @type {JiraTransition} */ t) => ({
          id: t.id,
          name: t.name,
          to: t.to?.name ?? "",
          required: Object.entries(t.fields ?? {})
            .filter(([, v]) => v.required)
            .map(([id, v]) => ({ id, name: v.name })),
        }),
      ),
    /**
     * Moves the issue.
     * @param {string} key
     * @param {string} id the transition's
     * @returns {Promise<unknown>}
     */
    transition: (key, id) => request(`/rest/api/2/issue/${encodeURIComponent(key)}/transitions`, "POST", { transition: { id } }),
    /**
     * Comments on the issue.
     * @param {string} key
     * @param {string} body
     * @returns {Promise<unknown>}
     */
    comment: (key, body) => request(`/rest/api/2/issue/${encodeURIComponent(key)}/comment`, "POST", { body }),
  };
  return api;
}
