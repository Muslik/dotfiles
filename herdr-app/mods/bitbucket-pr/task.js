import { div } from "gpui-kit";
import { v_flex, h_flex, TextView, InputState, Input } from "gpui-base";
import { window, exec, notify } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { LOOP_LINKS } from "./loop-watch.js";
import { popoverOpen, togglePopover } from "./lib/ui/popover.js";
import { menuHeight, menuState, menuView, openMenu } from "./lib/ui/menu.js";
import { HEIGHT, ICON, MENU, RADIUS, TEXT } from "./lib/ui/tokens.js";
import { brand, icon } from "./lib/ui/icons.js";
import { button, callout, checkbox, copyButton, fact as factRow, field, iconButton, row2, skeleton, tag } from "./lib/ui/controls.js";
import { findLinks, linkTitle, contextMessage, docsOf, chainOf } from "./links.js";
import { checkoutOf } from "./lib/worktrees/worktrees-git.js";
import { sendToAgent, sentNote } from "./agent-send.js";
import { readJson, updateJson } from "./lib/config/store.js";
import { jira, readJiraToken } from "./lib/clients/jira.js";
import { flagsOf, parseWhy } from "./lib/clients/jira-data.js";
import { openSide } from "./lib/panels/panels.js";

// The Jira task of the PR on screen: its status (a button), the fields chosen in the panel's settings, and what
// holds it. In the code only what every Jira has; everything else is chosen there.

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {import("./lib/ui/tokens.js").Color} Color
 * @typedef {ReturnType<typeof import("./lib/ui/tokens.js").colors>} Theme
 * @typedef {{ ok: Color, bad: Color, warn: Color }} Tones the colors of a passed, a failed and a waiting thing
 * @typedef {import("./lib/config/workbench.js").Services} Services
 * @typedef {Services["taskFields"][number]} TaskField a field chosen in the settings
 * @typedef {ReturnType<typeof jira>} JiraApi
 * @typedef {Awaited<ReturnType<JiraApi["task"]>>} TaskData a task as the PR panel shows it
 * @typedef {Awaited<ReturnType<JiraApi["ancestor"]>>} Ancestor a task above it
 * @typedef {Awaited<ReturnType<JiraApi["transitions"]>>[number]} Move a status the task can move to
 * @typedef {Awaited<ReturnType<JiraApi["fieldList"]>>[number]} JiraFieldInfo a field of this Jira, to choose from
 * @typedef {Ancestor & { rel: "epic" | "parent" }} ChainLink
 * @typedef {import("./links.js").FoundLink} FoundLink
 * @typedef {import("./links.js").PageInfo} PageInfo
 * @typedef {{ links?: string[], [more: string]: any }} TaskNote a task in tasks.json (loop-watch.js keeps more there)
 * @typedef {{
 *   key: string, data: TaskData | null, error?: string | null, at: number, loading?: boolean,
 *   returned?: import("./lib/clients/jira-data.js").Returned | null, askedWhy?: string, moveError?: { to: string, text: string } | null,
 *   open: Set<string>, busy?: boolean, root?: string | null, branch?: string | null, chain?: ChainLink[], links?: FoundLink[],
 * }} TaskEntry a task as the block keeps it: its data, why it was sent back, a failed move, the long fields unfolded, its checkout
 * @typedef {{
 *   config: () => Services, save: (next: Partial<Services>) => unknown, current: () => string | null, pr: () => number | undefined,
 *   editing: () => boolean, why: (key: string) => Promise<string | null>, ago: (at: number) => string, changed: (cx: Cx) => void,
 *   place: () => { cwd?: string | null, on?: string | null, branch?: string | null } | null,
 * }} TaskHooks
 */

/** Shared key: a task to show on the board ({ key, pr, at }), opened from that PR. */
export const OPEN_TASK = "bitbucket-pr.open-task";
const SHOWN = ["summary", "status", "issuetype", "assignee", "issuelinks"]; // in the block already
const TASKS = "tasks.json"; // { tasks: { <key>: { links: [url] } } }: what Jira doesn't know about a task
/** @type {Map<string, PageInfo | null>} */
const pages = new Map(); // confluence page id -> { title, ancestors } (null: unknown), once asked
/** @type {Map<string, { data: Ancestor | null, at: number }>} */
const above = new Map(); // key -> { data, at }: the parents and epics, asked again after ten minutes

// A menu's onSelect runs in the popup's copy, without this copy's cx: chooser(cx)(run) makes an onSelect that runs
// run(cx) in a task of this copy.
/**
 * @param {Cx} cx this copy's
 * @returns {(run: (cx: Cx) => unknown) => () => void} makes an onSelect that runs `run` with this copy's cx
 */
export function chooser(cx) {
  /** @type {(run: (cx: Cx) => unknown) => void} */
  let wake = () => {};
  cx.spawn(async (cx) => {
    for (;;) {
      (await new Promise((/** @type {(run: (cx: Cx) => unknown) => void} */ r) => (wake = r)))(cx);
      cx.notify();
    }
  });
  return (run) => () => wake(run);
}

// The status menus open once Jira has answered: a press that has just closed one (as a click outside) only closes it.
/** @type {Map<string, number>} */
const movesClosedAt = new Map();
/**
 * Whether a press on status button `key` only closed its menu (so nothing should open).
 * @param {string} key
 * @returns {boolean}
 */
export const movesToggled = (key) => {
  if (popoverOpen(key)) return !togglePopover(key, () => null, { width: 0, height: 0 });
  return Date.now() - (movesClosedAt.get(key) ?? 0) < 400;
};

/**
 * The transitions of a task as a menu hanging from status button `key`.
 * @template {{ name: string, to?: string, required: unknown[] }} T
 * @param {string} key
 * @param {string} title
 * @param {T[]} list
 * @param {(tr: T) => () => void} pick makes the item's onSelect
 */
export function openMoves(key, title, list, pick) {
  const items = list.map((tr) => ({
    label: tr.to || tr.name,
    onSelect: pick(tr),
    hint: tr.required.length ? "in Jira ↗" : tr.to && tr.to !== tr.name ? tr.name : undefined,
  }));
  const state = menuState(items, title);
  togglePopover(key, ({ close }) => menuView(key, state, close), {
    width: MENU.width,
    height: menuHeight(items, title),
    onClose: () => movesClosedAt.set(key, Date.now()),
  });
}

/** The Jira task of the PR on screen: the Task tab's head, chain, docs and fields, and the settings' field list. */
export class TaskBlock {
  // config()/save(): the panel's settings; current(): the task's key on screen or null; pr(): the PR's number; editing(): the settings are open;
  // why(key): the text saying why it was sent back, null when there is no script for it.
  // place(): { cwd, on, branch } of the terminal the panel is about.
  /** @param {Cx} cx @param {TaskHooks} hooks */
  constructor(cx, { config, save, current, pr, editing, why, ago, changed, place }) {
    this.config = config;
    this.save = save;
    this.current = current;
    this.pr = pr;
    this.editing = editing;
    this.why = why;
    this.ago = ago;
    this.changed = changed;
    this.place = place;
    this.linkInput = InputState.new({ placeholder: "Paste a Confluence, Figma or Loop link" });
    this.linkInput.on("submit", (_e, cx) => this.addLink(cx));
    /** @type {Map<string, TaskEntry>} */
    this.entries = new Map(); // key -> its entry
    /** @type {Set<string>} */
    this.openDocs = new Set(); // the Figma files whose frames are unfolded
    /** @type {JiraFieldInfo[] | null} */
    this.all = null; // every field of this Jira, for the settings
    /** @type {string | null} */
    this.allError = null;
    /** @type {boolean} */
    this.loadingAll = false;
    /** @type {string | undefined} */
    this.server = undefined;
    /** @type {string | null} */
    this.adding = null; // the task a link is being added to
    /** @type {string | null} */
    this.linkError = null;
    this.choose = chooser(cx);
    cx.timer.every(1000, (cx) => this.tick(cx));
  }

  /** The fields chosen in the settings. @returns {TaskField[]} */
  fields() {
    return this.config().taskFields ?? [];
  }

  /** A client of the configured Jira; rejects without a token. @returns {Promise<JiraApi>} */
  async api() {
    const server = this.config().jira;
    if (server !== this.server) {
      this.server = server;
      this.all = null;
    }
    const token = await readJiraToken(server);
    if (!token) throw new Error("Connect Jira on the task board to see its status here");
    return jira(server, token);
  }

  /** An error as text. @param {any} e @returns {string} */
  describe(e) {
    return e?.detail ?? String(e?.message ?? e);
  }

  /** Reads every task again on the next tick. */
  stale() {
    for (const e of this.entries.values()) e.at = 0;
  }

  /** Reads the task on screen when due, and this Jira's fields while the settings are open. @param {Cx} cx */
  tick(cx) {
    if (window()?.visible === false) return;
    if (this.editing() && !this.all && !this.loadingAll) this.loadFields(cx);
    const key = this.current();
    if (!key) return;
    if (!this.entries.has(key)) this.entries.set(key, { key, data: null, at: 0, open: new Set() });
    const e = this.entries.get(key);
    if (!e.loading && Date.now() - e.at >= this.config().interval * 1000) this.load(e, cx);
  }

  /** Reads a task, then its links and why it was sent back. @param {TaskEntry} e @param {Cx} cx */
  load(e, cx) {
    e.loading = true;
    cx.spawn(async (cx) => {
      try {
        e.data = await (
          await this.api()
        ).task(
          e.key,
          this.fields().map((f) => f.id),
        );
        e.error = null;
        // The title shows now; the links (epic, parent, notes, documents) follow in their own task.
        cx.spawn(async (cx) => {
          await this.loadLinks(e, cx).catch(() => {});
          this.changed(cx);
        });
      } catch (err) {
        e.error = this.describe(err);
      }
      e.at = Date.now();
      e.loading = false;
      this.changed(cx);
      // Asked once per status: it reads the whole history.
      const status = e.data?.status;
      if (!status || e.askedWhy === status) return;
      if (e.returned?.to !== status) e.returned = null;
      const text = await this.why(e.key).catch(() => "");
      if (text === null) return;
      e.askedWhy = status;
      e.returned = parseWhy(text, e.data.status);
      this.changed(cx);
    });
  }

  /** Reads every field of this Jira, for the settings. @param {Cx} cx */
  loadFields(cx) {
    this.loadingAll = true;
    cx.spawn(async (cx) => {
      try {
        this.all = (await (await this.api()).fieldList()).filter((f) => !SHOWN.includes(f.id));
        this.allError = null;
      } catch (err) {
        this.all = [];
        this.allError = this.describe(err);
      }
      this.loadingAll = false;
      this.changed(cx);
    });
  }

  /** The status button's menu of moves. @param {TaskEntry} e @param {Cx} cx */
  openMoves(e, cx) {
    if (e.busy || movesToggled("pt-status")) return;
    e.busy = true;
    this.changed(cx);
    cx.spawn(async (cx) => {
      try {
        const list = await (await this.api()).transitions(e.key);
        openMoves("pt-status", `Move ${e.key} to`, list, (tr) => this.choose((cx) => this.move(e.key, tr, cx)));
        e.moveError = null;
      } catch (err) {
        e.moveError = { to: "another status", text: this.describe(err) };
      }
      e.busy = false;
      this.changed(cx);
    });
  }

  /** Moves the task; a move that asks for fields opens Jira instead. @param {string} key @param {Move} tr @param {Cx} cx */
  move(key, tr, cx) {
    const e = this.entries.get(key);
    if (!e || e.busy) return;
    if (tr.required.length) return cx.open_url(this.url(e.key));
    e.busy = true;
    this.changed(cx);
    cx.spawn(async (cx) => {
      try {
        await (await this.api()).transition(e.key, tr.id);
        e.moveError = null;
        e.at = 0;
      } catch (err) {
        e.moveError = { to: tr.to || tr.name, text: this.describe(err) };
      }
      e.busy = false;
      this.changed(cx);
    });
  }

  /**
   * Links from the task's Jira text, the checkout's notes (.ai/workspace/<KEY>/*.md) and those added by hand.
   * @param {TaskEntry} e
   * @param {Cx} cx
   */
  async loadLinks(e, cx) {
    const where = this.place(),
      data = e.data;
    const [out, api, hand] = await Promise.all([
      where?.on ? null : checkoutOf(where?.cwd ?? "").catch(() => /** @type {Awaited<ReturnType<typeof checkoutOf>> | null} */ (null)),
      this.api(),
      readJson(TASKS).then((j) => /** @type {string[]} */ (j.data.tasks?.[e.key]?.links ?? [])),
    ]);
    e.root = out?.root ?? null;
    e.branch = out?.branch ?? where?.branch ?? null;
    const parentOf = data.parent ? this.ancestor(api, data.parent) : Promise.resolve(/** @type {Ancestor | null} */ (null));
    const [notes, remote, parent, epic] = await Promise.all([
      e.root
        ? exec("sh", ["-c", 'cat .ai/workspace/"$1"/*.md 2>/dev/null; true', "sh", e.key], { cwd: e.root })
            .then((r) => r.stdout)
            .catch(() => "")
        : "",
      api.remoteLinks(e.key),
      parentOf,
      data.epic ? this.ancestor(api, data.epic) : parentOf.then((p) => (p?.epic ? this.ancestor(api, p.epic) : null)),
    ]);
    e.chain = chainOf(data, parent, epic);
    e.links = findLinks([
      ...[...data.texts, ...remote].map((text) => ({ text, from: /** @type {const} */ ("jira"), of: e.key })),
      { text: notes, from: "notes" },
      { text: hand.join(" "), from: "hand" },
      ...e.chain.flatMap((a) => a.texts.map((text) => ({ text, from: /** @type {const} */ ("jira"), of: a.key }))),
    ]);
    const loops = e.links.filter((l) => l.kind === "loop" && l.of === e.key).map((l) => l.id),
      known = shared(LOOP_LINKS) ?? {};
    if (JSON.stringify(known[e.key] ?? []) !== JSON.stringify(loops)) setShared(LOOP_LINKS, { ...known, [e.key]: loops });
    const ask = e.links.filter((l) => l.kind === "confluence" && !pages.has(l.id) && /^\d+$/.test(l.id));
    if (ask.length)
      cx.spawn(async (cx) => {
        for (const l of ask) {
          const r = await exec("confluence", ["get", "--json", l.id], { timeout: 20000 }).catch(() => /** @type {import("herdr").ExecResult | null} */ (null));
          /** @type {PageInfo | null} */
          let page;
          try {
            const j = r?.code === 0 ? JSON.parse(r.stdout) : null;
            page = j ? { title: j.title ?? null, ancestors: (j.ancestors ?? []).map((/** @type {{ title?: string }} */ a) => a.title ?? "") } : null;
          } catch {
            page = null;
          }
          pages.set(l.id, page);
        }
        this.changed(cx);
      });
  }

  /**
   * A task above, kept for ten minutes; the kept one when Jira fails.
   * @param {JiraApi} api
   * @param {string} key
   * @returns {Promise<Ancestor | null>}
   */
  async ancestor(api, key) {
    const known = above.get(key);
    if (known && Date.now() - known.at < 600_000) return known.data;
    try {
      const data = await api.ancestor(key);
      above.set(key, { data, at: Date.now() });
      return data;
    } catch {
      return known?.data ?? null;
    }
  }

  /** The links Docs shows. @param {TaskEntry} e @returns {FoundLink[]} */
  docs(e) {
    return docsOf(e.links ?? [], e.key, pages);
  }

  /** CHAIN: the epic and the parent, each with its status; a click shows it on the board, ↗ in Jira. @param {Theme} t @param {string} key @returns {El[]} */
  chainRows(t, key) {
    const e = this.entries.get(key);
    return (e?.chain ?? []).map((a, i) =>
      h_flex()
        .id(`pt-chain-${a.key}`)
        .min_h(HEIGHT.md)
        .px(8)
        .mx(-8)
        .gap(8)
        .items_center()
        .rounded(RADIUS.control)
        .cursor_pointer()
        .when(i > 0, (el) => el.pl(8 + ICON.sm + 8))
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.openCard(a.key))
        .child(icon(a.rel === "epic" ? "star" : "chevron-up", { size: ICON.sm, color: t.dim }))
        .child(div().flex_none().text_color(t.accent).child(a.key))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(a.summary))
        .child(div().flex_none().text_size(TEXT.meta).text_color(t.dim).child([a.type, a.status].filter(Boolean).join(" · ")))
        .child(iconButton(`pt-chain-${a.key}-jira`, "external-link", `Open ${a.key} in Jira`, (_e, cx) => cx.open_url(this.url(a.key)), { size: "sm" })),
    );
  }

  /** Keeps the pasted link in tasks.json. @param {Cx} cx */
  addLink(cx) {
    const key = this.adding,
      text = this.linkInput.value().trim();
    if (!key || !text) {
      this.adding = null;
      this.changed(cx);
      return;
    }
    if (!findLinks([{ text, from: "hand" }]).length) {
      this.linkError = "Not a Confluence, Figma or Loop link";
      this.changed(cx);
      return;
    }
    cx.spawn(async (cx) => {
      try {
        await updateJson(TASKS, (/** @type {{ tasks?: Record<string, TaskNote> }} */ d) => {
          const t = ((d.tasks ??= {})[key] ??= {});
          t.links = [...new Set([...(t.links ?? []), text])];
          return d;
        });
        this.adding = null;
        this.linkError = null;
        this.linkInput.set_value("");
        const e = this.entries.get(key);
        if (e) e.at = 0;
      } catch (err) {
        this.linkError = String(/** @type {Error} */ (err)?.message ?? err);
      }
      this.changed(cx);
    });
  }

  /**
   * The whole task in one message to the agent working in its checkout; without one it goes to the clipboard.
   * @param {TaskEntry} e
   * @param {Cx} cx
   */
  giveContext(e, cx) {
    const d = e.data,
      docs = this.docs(e);
    const text = contextMessage({
      key: d.key,
      url: this.url(d.key),
      summary: d.summary,
      status: d.status,
      type: d.type,
      branch: e.branch,
      links: docs,
      chain: e.chain ?? [],
    });
    cx.spawn(async (cx) => {
      try {
        const how = await sendToAgent(e.root, text, cx);
        notify({ ...sentNote(how, `${d.key}’s context`), ...(how === "sent" ? { body: `${docs.length} links` } : {}) });
      } catch (err) {
        notify({ title: "Couldn’t send to the agent", body: String(/** @type {Error} */ (err)?.message ?? err), level: "error" });
      }
    });
  }

  /** DOCS: the task's pages, a row each; frames of one Figma file folded into one row. @param {Theme} t @param {string} key @returns {El[]} */
  docsRows(t, key) {
    const e = this.entries.get(key);
    if (!e?.data) return [];
    const rel = new Map((e.chain ?? []).map((a) => [a.key, a.rel]));
    const from = (/** @type {FoundLink} */ l) =>
      l.from === "jira" ? `from ${rel.get(l.of) === "epic" ? "epic " : ""}${l.of}` : l.from === "notes" ? "from notes" : "added";
    const docs = this.docs(e);
    /** @type {Record<import("./links.js").LinkKind, string>} */
    const kind = { confluence: "Confluence", figma: "Figma", loop: "Loop" };
    const glyph = (/** @type {string} */ kind) =>
      kind === "figma" ? brand("figma") : icon(kind === "loop" ? "message-square" : "file-text", { color: t.muted });
    /** @param {string} id @param {FoundLink} l @param {string | El} title @param {string | null} sub @param {{ indent?: boolean, onClick?: (ev: any, cx: any) => void }} [options] */
    const row = (id, l, title, sub, { indent = false, onClick } = {}) =>
      row2(id, {
        lead: indent ? div().w(ICON.md) : glyph(l.kind),
        title,
        subtitle: sub ?? undefined,
        onClick: onClick ?? ((ev, cx) => (ev?.modifiers?.platform ? cx.write_to_clipboard(l.url) : cx.open_url(l.url))),
        trailing: l?.url && !onClick ? copyButton(`${id}-copy`, l.url, { tip: "Copy link" }) : null,
      }).mx(-8);
    /** @type {El[]} */
    const rows = [],
      /** @type {Map<string, FoundLink[]>} */
      files = new Map();
    for (const l of docs) {
      if (l.kind !== "figma") continue;
      const file = l.id.split("#")[0];
      files.set(file, [...(files.get(file) ?? []), l]);
    }
    /** @type {Set<string>} */
    const done = new Set();
    for (const l of docs) {
      if (l.kind !== "figma") {
        rows.push(row(`pt-doc-${l.kind}-${l.id}`, l, linkTitle(l), `${kind[l.kind]} · ${from(l)}`));
        continue;
      }
      const file = l.id.split("#")[0],
        frames = files.get(file);
      if (done.has(file)) continue;
      done.add(file);
      if (frames.length === 1) {
        rows.push(row(`pt-doc-f-${l.id}`, l, `Figma · ${linkTitle(l)}`, from(l)));
        continue;
      }
      const open = this.openDocs.has(file);
      rows.push(
        row(
          `pt-doc-f-${file}`,
          l,
          h_flex()
            .gap(6)
            .items_center()
            .child(`Figma · ${l.title ?? "file"}`)
            .child(div().text_size(TEXT.meta).text_color(t.dim).child(`${frames.length} frames`))
            .child(icon(open ? "chevron-down" : "chevron-right", { size: ICON.sm, color: t.dim })),
          `from ${[...new Set(frames.map(from))].map((x) => x.replace(/^from /, "")).join(", ")}`,
          {
            onClick: (_ev, cx) => {
              if (open) this.openDocs.delete(file);
              else this.openDocs.add(file);
              this.changed(cx);
            },
          },
        ),
      );
      if (open) for (const f of frames) rows.push(row(`pt-doc-ff-${f.id}`, f, `frame ${f.node ?? "—"}`, null, { indent: true }));
    }
    if (!rows.length) rows.push(div().py(4).text_color(t.dim).child("No Confluence, Figma or Loop links in the task"));
    rows.push(...this.addLinkRows(t, key, "+ Add a link"));
    return rows;
  }

  /**
   * "+ Add a link", then the field to paste it in (Confluence, Figma or a Loop thread).
   * @param {Theme} t
   * @param {string} key the task
   * @param {string} label
   * @returns {El[]}
   */
  addLinkRows(t, key, label) {
    const stop = (/** @type {any} */ _e, /** @type {Cx} */ cx) => cx.stop_propagation(),
      /** @type {El[]} */
      rows = [];
    if (this.adding === key) {
      rows.push(
        h_flex()
          .mt(6)
          .gap(6)
          .items_center()
          .child(
            field("pt-link-input", Input.new(this.linkInput).w_full().text_color(t.foreground), { focused: true })
              .flex_1()
              .cursor_text()
              .on_mouse_down("left", stop)
              .on_click(stop),
          )
          .child(
            iconButton("pt-link-cancel", "x", "Cancel", (_ev, cx) => {
              this.adding = null;
              this.linkError = null;
              this.changed(cx);
            }),
          ),
      );
      if (this.linkError) rows.push(div().mt(4).text_size(TEXT.meta).text_color(t.blocked).child(this.linkError));
    } else {
      rows.push(
        div()
          .mt(2)
          .self_start()
          .child(
            button(
              `pt-link-add-${label.length}`,
              label.replace(/^\+ /, ""),
              (_ev, cx) => {
                this.adding = key;
                this.linkError = null;
                this.linkInput.focus();
                this.changed(cx);
              },
              { kind: "ghost", size: "sm", icon: "plus" },
            ),
          ),
      );
    }
    return rows;
  }

  /** The task's page in Jira. @param {string} key @returns {string} */
  url(key) {
    return `${this.config().jira.replace(/\/+$/, "")}/browse/${key}`;
  }

  /** Shows the task on the board. @param {string} key */
  openCard(key) {
    setShared(OPEN_TASK, { key, pr: this.pr(), at: Date.now() });
    openSide("tasks");
  }

  // ---- the block

  // link: what stands for the task when Jira can't be asked. Until it answers the block is there at its size, so nothing jumps.
  /**
   * The top of the Task tab, always in view: key, type, status with its moves, context for the agent, Jira; the summary.
   * @param {Theme} t
   * @param {Tones} tones
   * @param {string} key
   * @returns {El}
   */
  head(t, tones, key) {
    /** @type {TaskEntry} */
    const e = this.entries.get(key) ?? { key, data: null, at: 0, open: new Set() },
      d = e.data;
    const top = h_flex().gap(8).items_center().child(div().flex_none().font_semibold().text_color(t.accent).child(key));
    if (!d)
      return v_flex()
        .gap(4)
        .child(
          top
            .child(div().flex_1())
            .when(!e.error, (el) => el.child(skeleton({ width: "25%" })))
            .child(iconButton("pt-jira", "external-link", `Open ${key} in Jira`, (_e, cx) => cx.open_url(this.url(key)))),
        )
        .child(
          e.error
            ? div().whitespace_normal().text_size(TEXT.meta).text_color(t.dim).child(e.error)
            : h_flex()
                .h(HEIGHT.badge)
                .items_center()
                .child(skeleton({ width: "80%" })),
        );
    const status = button("pt-status", d.status, (_e, cx) => this.openMoves(e, cx), { size: "sm", popover: "pt-status", busy: e.busy })
      .child(icon("chevron-down", { size: ICON.sm }))
      .when(Boolean(e.returned), (/** @type {El} */ el) => el.text_color(tones.bad));
    return v_flex()
      .gap(3)
      .child(
        top
          .child(tag(d.type))
          .child(div().flex_1())
          .child(iconButton("pt-context", "bot", "Give the task’s context to the agent", (_e, cx) => this.giveContext(e, cx)))
          .child(status)
          .child(iconButton("pt-jira", "external-link", `Open ${d.key} in Jira`, (_e, cx) => cx.open_url(this.url(d.key)))),
      )
      .child(div().id("pt-summary").truncate().text_color(t.muted).tooltip(d.summary).child(d.summary));
  }

  /**
   * The Task tab's own part: why it was sent back, what blocks it, its fields.
   * @param {Theme} t
   * @param {Tones} tones
   * @param {string} key
   * @returns {El[]}
   */
  fieldRows(t, tones, key) {
    /** @type {TaskEntry} */
    const e = this.entries.get(key) ?? { key, data: null, at: 0, open: new Set() },
      d = e.data,
      stop = (/** @type {any} */ _e, /** @type {Cx} */ cx) => cx.stop_propagation();
    // A field's value may run over lines: its row grows with it.
    /** @param {string} label @param {string | El} value @param {string} [id] */
    const fact = (label, value, id = label) => factRow(`pt-fact-${id}`, label, value, { labelWidth: 132 }).h_auto().min_h(HEIGHT.md);
    if (!d) return e.error ? [] : ["Assignee", ...this.fields().map((f) => f.name)].map((name) => fact(name, skeleton({ width: "50%" })));
    const back = e.returned;
    return [
      ...(back
        ? [
            callout("pt-returned", {
              tone: "bad",
              title: `${back.from} → ${back.to}`,
              body: v_flex()
                .gap(2)
                .child(`${this.ago(back.at)} · ${back.by}`)
                .children(
                  back.reasons.slice(0, 2).map((r, i) =>
                    h_flex()
                      .id(`pt-why-${i}`)
                      .gap(6)
                      .items_start()
                      .cursor_pointer()
                      .hover((s) => s.text_color(t.foreground))
                      .tooltip(`Open ${r.job}`)
                      .on_click((_e, cx) => cx.open_url(r.url))
                      .child(div().flex_1().min_w(0).whitespace_normal().child(r.text))
                      .child(icon("external-link", { size: ICON.sm })),
                  ),
                ),
            }).mb(6),
          ]
        : []),
      ...(e.moveError ? [callout("pt-move-error", { tone: "warn", title: `Jira didn’t move it to ${e.moveError.to}`, body: e.moveError.text }).mb(6)] : []),
      ...d.blockers.map((b) =>
        fact(
          "Blocked by",
          h_flex()
            .id(`pt-block-${b.key}`)
            .gap(7)
            .cursor_pointer()
            .tooltip(b.summary)
            .on_click(() => this.openCard(b.key))
            .child(div().text_color(t.accent).child(b.key))
            .child(div().text_color(tones.warn).child(b.status)),
          b.key,
        ),
      ),
      fact("Assignee", d.assignee ?? div().text_color(t.dim).child("nobody")),
      ...this.fields().map((f) => {
        const v = d.values[f.id],
          open = e.open.has(f.id);
        if (!v?.text)
          return fact(
            f.name,
            div()
              .text_color(f.warn ? tones.warn : t.dim)
              .child("empty"),
          );
        if (!f.long) return fact(f.name, div().whitespace_normal().child(v.text));
        return v_flex()
          .child(
            fact(
              f.name,
              h_flex()
                .id(`pt-long-${f.id}`)
                .gap(6)
                .items_center()
                .cursor_pointer()
                .on_click((_e, cx) => {
                  if (open) e.open.delete(f.id);
                  else e.open.add(f.id);
                  this.changed(cx);
                })
                .child(icon("check", { size: ICON.sm, color: tones.ok }))
                .child(div().text_color(tones.ok).child("filled"))
                .child(icon(open ? "chevron-down" : "chevron-right", { size: ICON.sm, color: t.dim })),
            ),
          )
          .when(open, (el) =>
            el.child(
              div()
                .id(`pt-text-${f.id}`)
                .mb(6)
                .p(10)
                .rounded(RADIUS.control)
                .bg(t.raised)
                .on_click(stop)
                .child(v.html ? TextView.html(`pt-html-${e.key}-${f.id}`, v.html).selectable(true) : div().whitespace_normal().child(v.text)),
            ),
          );
      }),
      ...(e.error ? [div().mt(4).whitespace_normal().text_size(TEXT.meta).text_color(t.dim).child(`Not updated: ${e.error}`)] : []),
    ];
  }

  // ---- the settings: which fields, in what order, and which of them must not stay empty

  /** The settings' list of fields, and Add a field. @param {Theme} t @returns {El[]} */
  settingsRows(t) {
    const fields = this.fields(),
      put = (/** @type {TaskField[]} */ next, /** @type {Cx} */ cx) => {
        this.save({ taskFields: next });
        this.stale();
        this.changed(cx);
      };
    /** @param {string} id @param {import("./lib/ui/icons.js").IconName} name @param {string} label @param {boolean} on @param {(cx: Cx) => void} act */
    const small = (id, name, label, on, act) => iconButton(id, name, label, (_e, cx) => act(cx), { size: "sm", disabled: !on });
    const swap = (/** @type {number} */ i, /** @type {number} */ j) => fields.map((f, n) => (n === i ? fields[j] : n === j ? fields[i] : f));
    const warn = (/** @type {TaskField} */ f, /** @type {Cx} */ cx) =>
      put(
        fields.map((x) => (x.id === f.id ? { ...x, warn: !x.warn } : x)),
        cx,
      );
    const rows = fields.map((f, i) =>
      h_flex()
        .h(HEIGHT.field)
        .pl(10)
        .pr(6)
        .gap(4)
        .items_center()
        .when(i > 0, (el) => el.border_t(1).border_color(t.border))
        .child(div().flex_1().min_w(0).truncate().child(f.name))
        .child(
          h_flex()
            .id(`pf-warn-${f.id}`)
            .gap(4)
            .items_center()
            .pr(6)
            .h(HEIGHT.sm)
            .rounded(RADIUS.control)
            .cursor_pointer()
            .text_size(TEXT.meta)
            .text_color(f.warn ? t.foreground : t.dim)
            .hover((s) => s.bg(t.hover))
            .tooltip("Mark it when it is empty")
            .on_click((_e, cx) => warn(f, cx))
            .child(checkbox(`pf-warn-box-${f.id}`, Boolean(f.warn), (_e, cx) => warn(f, cx)))
            .child("warn if empty"),
        )
        .child(small(`pf-up-${f.id}`, "chevron-up", "Move up", i > 0, (cx) => put(swap(i, i - 1), cx)))
        .child(small(`pf-down-${f.id}`, "chevron-down", "Move down", i < fields.length - 1, (cx) => put(swap(i, i + 1), cx)))
        .child(
          small(`pf-x-${f.id}`, "x", "Don’t show", true, (cx) =>
            put(
              fields.filter((x) => x.id !== f.id),
              cx,
            ),
          ),
        ),
    );
    const used = new Set(fields.map((f) => f.id));
    const say = (/** @type {string} */ text) => div().px(10).py(6).whitespace_normal().text_color(t.dim).child(text);
    const add = () =>
      openMenu(
        "pf-add",
        [...(this.all ?? [])]
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((f) => ({
            label: f.name,
            hint: used.has(f.id) ? "already shown" : f.type,
            disabled: used.has(f.id),
            onSelect: this.choose((cx) => put([...this.fields(), { id: f.id, name: f.name, long: f.long, warn: false }], cx)),
          })),
        { filter: "Type a field’s name", placement: "below-start" },
      );
    return [
      v_flex()
        .rounded(RADIUS.menu)
        .border_1()
        .border_color(t.border)
        .children(rows.length ? rows : [say("Only the status, the assignee and what blocks the task")]),
      h_flex()
        .mt(8)
        .gap(8)
        .items_center()
        .child(button("pf-add", this.all ? "Add a field" : "Asking Jira for its fields…", add, { icon: "plus", popover: "pf-add", busy: !this.all }))
        .when(Boolean(this.allError), (el) =>
          el.child(div().flex_1().min_w(0).whitespace_normal().text_size(TEXT.meta).text_color(t.dim).child(this.allError)),
        ),
    ];
  }
}
