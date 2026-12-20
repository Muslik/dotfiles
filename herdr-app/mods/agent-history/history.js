import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, ScrollHandle, Scrollbar } from "gpui-base";
import { settings, agents, run, notify, window, checking, nextCommand, exec, home } from "herdr";
import {
  NAMES,
  agentFor,
  archive,
  canFork,
  goTo,
  keyOf,
  loadDetail,
  loadSessions,
  openLog,
  paneOf,
  readable,
  remove,
  resume,
  resumeArgv,
  searchAll,
  toTrash,
} from "./sessions.js";
import { shellLine } from "./lib/config/workbench-config.js";
import { handoff, renameSession } from "./dialogs.js";
import { openMenu, contextMenu } from "./lib/ui/menu.js";
import { locate } from "./lib/worktrees/worktrees-entry.js";
import { gitSource, panelShown, takeFocus } from "./lib/panels/panels.js";
import { inboxWatched, showInbox } from "./inbox.js";
import { ICON, RADIUS, TEXT, mono, tint } from "./lib/ui/tokens.js";
import { icon, programIcon } from "./lib/ui/icons.js";
import { button, count, dot, empty, failure, field, iconButton, loading, segments, tag } from "./lib/ui/controls.js";

/**
 * @typedef {Record<import("./lib/ui/tokens.js").ThemeColor, import("./lib/ui/tokens.js").Color>} Theme
 * @typedef {import("./sessions.js").Session} Session
 * @typedef {import("./sessions.js").Detail} Detail
 * @typedef {import("./sessions.js").KnownAgent} KnownAgent
 * @typedef {{ key: string, label?: string, tip?: string, h?: number, n?: number, open?: number, folded?: boolean, session?: Session }} Row
 *   a group's header (label, tip, h: its height, n sessions, open: how many run, folded) or a session's row
 * @typedef {Omit<import("./lib/ui/menu.js").MenuItem, "onSelect"> & { run: (cx: any) => void }} Action a menu item, run as the panel's task
 * @typedef {any} El a gpui element
 */

const ROW = 120,
  HEAD = 34,
  DAY = 86400000,
  NARROW = 430,
  TURNS = 3;
const PROSE = "Geist"; // sessions are prose: the app's own proportional font, whatever the rest uses
/** @param {string | null | undefined} path @param {string | null} root */
const inside = (path, root) => Boolean(path) && (path === root || path.startsWith(`${root}/`));
/** @param {number} n @param {string} word */
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** How long ago: "now", "5m", "3h", "2d", "4mo". @param {number} at ms since the epoch */
export function ago(at) {
  const m = Math.floor((Date.now() - at) / 60000);
  return m < 1 ? "now" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : m < 43200 ? `${Math.floor(m / 1440)}d` : `${Math.floor(m / 43200)}mo`;
}

/** The Sessions part of the Agents panel: past and running agent sessions, grouped, searched and acted on. */
export class HistoryPanel {
  /** @param {any} cx */
  constructor(cx) {
    this.id = `h${Math.random().toString(36).slice(2)}`;
    /** "worktree" | "project" | "all" @type {string} */
    this.scope = "worktree";
    this.by = localStorage.getItem("by") ?? "project"; // what the list is grouped by: project | date
    /** @type {Set<string>} */
    this.folded = new Set(JSON.parse(localStorage.getItem("folded") ?? "[]"));
    this.archived = false;
    /** @type {string | null} */
    this.agent = null; // only this agent's
    /** @type {Session[] | null} */
    this.list = null;
    /** @type {string | null} */
    this.error = null;
    /** @type {string | null} */
    this.open = null; // key of the unfolded session
    /** @type {Map<string, { at: number, data?: Detail, error?: string }>} */
    this.details = new Map(); // key -> { data } | { error }, for the log as it was then
    /** @type {{ text: string, keys: Set<string> } | null} */
    this.matches = null; // what a search through whole sessions found: { text, keys }
    /** @type {Record<string, KnownAgent | null>} */
    this.icons = {};
    /** @type {Map<string, number>} */
    this.heights = new Map();
    /** @type {Map<string, number>} */
    this.at = new Map(); // row key -> its place among the drawn children
    /** @type {((cx: any) => void)[]} */
    this.todo = [];
    /** @type {Set<string>} */
    this.starting = new Set();
    this.loading = false;
    this.searching = false;
    this.typing = false;
    /** @type {string | null} */
    this.shownFor = null;
    /** @type {Row[]} */
    this.shownRows = [];
    /** @type {{ active: number, archived: number } | null} */
    this.counts = null;
    /** @type {string[] | null} */
    this.groups = null;
    /** @type {Session[] | null} */
    this.listed = null;
    /** @type {string | null} */
    this.progress = null;
    /** @type {number | null} */
    this.width = null;
    /** @type {string | null} */
    this.hover = null;
    /** @type {string | null} */
    this.drawn = null;
    /** @type {string | null} */
    this.drawnFor = null;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.filter = InputState.new({ placeholder: "Search sessions (↵ looks inside)" });
    this.filter.on("change", (_e, cx) => {
      this.matches = null;
      this.shownFor = null;
      cx.notify();
    });
    this.filter.on("submit", (_e, cx) => this.search(cx));
    this.filter.on("focus", () => {
      this.typing = true;
    });
    this.filter.on("blur", () => {
      this.typing = false;
    });
    if (checking()) return;
    for (const key of Object.keys(NAMES))
      cx.spawn(async (/** @type {any} */ cx) => {
        this.icons[key] = await agentFor(key).catch(() => /** @type {KnownAgent | null} */ (null));
        cx.notify();
      });
    this.load(cx);
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (command === "focus") this.handle.focus();
        else if (command === "inbox" && !inboxWatched()) showInbox();
      }
    });
    let beat = 0;
    cx.timer.every(100, (/** @type {any} */ cx) => {
      for (const fn of this.todo.splice(0)) fn(cx);
      if (window()?.visible === false || !panelShown("agents")) return;
      if (takeFocus("agents", this)) this.handle.focus();
      if (this.stretch().join("|") !== this.drawn || this.folder() !== this.drawnFor) cx.notify();
      if (++beat % 100 === 0) this.load(cx);
    });
  }

  close() {}

  // Menus and dialogs close with what they start: it runs as the panel's own task.
  /** @param {(cx: any) => void} fn */
  act(fn) {
    this.todo.push(fn);
  }

  /** @param {any} cx */
  load(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (/** @type {any} */ cx) => {
      try {
        Object.assign(this, await loadSessions(this.list ?? []));
      } catch (e) {
        this.error = String(e instanceof Error ? e.message : e);
      }
      this.loading = false;
      this.shownFor = null;
      const s = this.list?.find((x) => keyOf(x) === this.open);
      if (s && this.details.get(this.open)?.at !== s.at) this.unfold(s, cx);
      cx.notify();
    });
  }

  // Does something to sessions, then looks again. Errors stay in view.
  /** @param {(cx: any) => Promise<unknown>} job @param {any} cx */
  change(job, cx) {
    cx.spawn(async (/** @type {any} */ cx) => {
      /** @type {string | null} */
      let failed = null;
      try {
        await job(cx);
      } catch (e) {
        failed = String(e instanceof Error ? e.message : e);
      }
      while (this.loading) await cx.sleep(50);
      this.load(cx);
      while (this.loading) await cx.sleep(50);
      this.error = failed ?? this.error;
      cx.notify();
    });
  }

  /** Looks for the filter's text inside the sessions. @param {any} cx */
  search(cx) {
    const text = this.filter.value().trim();
    if (!text || this.searching) return;
    this.searching = true;
    cx.notify();
    cx.spawn(async (/** @type {any} */ cx) => {
      try {
        const found = await searchAll(text);
        if (this.filter.value().trim() === text) this.matches = { text, keys: new Set(found) };
      } catch (e) {
        this.error = String(e instanceof Error ? e.message : e);
      }
      this.searching = false;
      this.shownFor = null;
      cx.notify();
    });
  }

  /** @param {Session} s @param {any} cx */
  unfold(s, cx) {
    const key = keyOf(s);
    this.open = key;
    cx.notify();
    if (this.details.get(key)?.at === s.at) return;
    cx.spawn(async (/** @type {any} */ cx) => {
      try {
        this.details.set(key, { at: s.at, data: await loadDetail(s) });
      } catch (e) {
        this.details.set(key, { at: s.at, error: String(e instanceof Error ? e.message : e) });
      }
      cx.notify();
    });
  }

  /** @param {Session} s @param {any} cx */
  toggle(s, cx) {
    if (this.open === keyOf(s)) {
      this.open = null;
      cx.notify();
    } else this.unfold(s, cx);
  }

  // ---- what is listed

  /** The folder of the panel's worktree. @returns {string | null} */
  folder() {
    return gitSource()?.cwd ?? null;
  }

  /** @returns {(s: Session) => boolean} */
  inScope() {
    if (this.scope === "all") return () => true;
    const folder = this.folder(),
      place = folder && locate(folder);
    if (!place) return (s) => inside(s.cwd, folder);
    const at = (/** @type {string} */ cwd) => place.list.filter((w) => inside(cwd, w.path)).sort((a, b) => b.path.length - a.path.length)[0];
    return this.scope === "project" ? (s) => s.project === place.main || Boolean(at(s.cwd)) : (s) => at(s.cwd)?.path === place.current.path;
  }

  // Worked out when something changed, not in every render.
  /** The rows to draw. @returns {Row[]} */
  sessions() {
    const state = [
      this.by,
      [...this.folded].join(),
      this.scope,
      this.archived,
      this.agent,
      this.folder(),
      this.filter.value(),
      Math.floor(Date.now() / 60000),
    ].join("|");
    if (this.shownFor === state) return this.shownRows;
    this.shownFor = state;
    const here = (this.list ?? []).filter(this.inScope()).filter((s) => !this.agent || s.agent === this.agent);
    this.counts = { active: here.filter((s) => !s.archived).length, archived: here.filter((s) => s.archived).length };
    const words = this.filter.value().toLowerCase().split(/\s+/).filter(Boolean),
      today = new Date().setHours(0, 0, 0, 0);
    const list = here.filter(
      (s) =>
        s.archived === this.archived &&
        (this.matches
          ? this.matches.keys.has(keyOf(s))
          : words.every((w) => `${s.title} ${s.text} ${s.branch ?? ""} ${s.cwd} ${s.model ?? ""}`.toLowerCase().includes(w))),
    );
    const day = (/** @type {Session} */ s) =>
      s.at >= today ? "Today" : s.at >= today - 6 * DAY ? "This week" : s.at >= today - 29 * DAY ? "This month" : "Older";
    /** @type {Map<string, { key: string, label: string, tip: string, of: Session[] }>} */
    const groups = new Map(),
      finding = Boolean(words.length);
    for (const s of list) {
      // newest first, so the groups are too
      const key = this.by === "project" ? `p:${s.project}` : `d:${day(s)}`;
      if (!groups.has(key))
        groups.set(key, { key, label: this.by === "project" ? s.projectName : day(s), tip: this.by === "project" ? s.project : "", of: [] });
      groups.get(key).of.push(s);
    }
    /** @type {Row[]} */
    const rows = [];
    for (const { of, ...g } of groups.values()) {
      const folded = !finding && this.folded.has(g.key); // what was searched for is never hidden
      rows.push({ ...g, h: HEAD, n: of.length, open: of.filter((s) => s.live).length, folded });
      if (!folded) rows.push(...of.map((s) => ({ key: keyOf(s), session: s })));
    }
    this.groups = [...groups.keys()];
    this.listed = list;
    return (this.shownRows = rows);
  }

  // ---- actions

  // Once per click: the list shows it as running only a few seconds later.
  /** @param {Session} s @param {{ fork?: boolean, newTab?: boolean }} options @param {any} cx */
  resume(s, options, cx) {
    const key = keyOf(s);
    if (this.starting.has(key)) return;
    this.starting.add(key);
    this.change(async (/** @type {any} */ cx) => {
      try {
        await resume(s, { fallback: this.folder(), ...options });
        await cx.sleep(4000);
      } finally {
        this.starting.delete(key);
      }
    }, cx);
  }

  // Menu items run as the panel's own task (act): the menu's popup goes before they finish.
  /** @param {Action[]} list @returns {import("./lib/ui/menu.js").MenuItem[]} */
  items(list) {
    return list.map(({ run, ...it }) => ({ ...it, onSelect: () => this.act(run) }));
  }

  /** @param {Session} s */
  menuItems(s) {
    const here = Boolean(paneOf(s)),
      live = Boolean(s.live),
      copy = (/** @type {string} */ text) => (/** @type {any} */ cx) => cx.write_to_clipboard(text);
    /** @type {Action[]} */
    const list = [
      here
        ? { label: "Go to its tab", icon: "terminal", run: () => goTo(s) }
        : { label: "Resume", icon: "play", disabled: live, hint: live ? "running elsewhere" : "", run: (cx) => this.resume(s, {}, cx) },
      { label: "Resume in a new tab", icon: "plus", disabled: live, run: (cx) => this.resume(s, { newTab: true }, cx) },
      { label: "Fork as a new session", icon: "git-branch", disabled: !canFork(s), run: (cx) => this.resume(s, { fork: true, newTab: true }, cx) },
      { label: "Hand off to another agent…", icon: "bot", disabled: !readable(s), run: () => handoff(this, s) },
      { label: "Rename…", icon: "square-pen", separated: true, run: () => renameSession(this, s) },
      { label: "Copy resume command", icon: "copy", run: (cx) => cx.spawn(async (/** @type {any} */ cx) => cx.write_to_clipboard(await this.command(s))) },
      { label: "Copy session ID", icon: "copy", run: copy(s.id) },
      ...(s.log
        ? /** @type {Action[]} */ ([
            { label: "Open log", icon: "file-text", run: () => openLog(s.log) },
            { label: "Reveal log in Finder", icon: "folder-open", run: () => exec("open", ["-R", s.log]) },
          ])
        : []),
      {
        label: s.archived ? "Move out of the archive" : "Archive",
        icon: "archive",
        separated: true,
        disabled: live,
        run: (cx) => this.change(() => archive(s, !s.archived), cx),
      },
      {
        label: "Delete",
        icon: "trash-2",
        danger: true,
        disabled: live || !readable(s),
        confirm: toTrash(s) ? "Move to the Trash?" : "Delete for good?",
        run: (cx) => this.change(() => remove(s), cx),
      },
    ];
    return this.items(list);
  }

  /** The shell line that resumes it where it was. @param {Session} s @returns {Promise<string>} */
  async command(s) {
    return `cd ${shellLine([s.start || s.cwd || "."])} && ${shellLine(await resumeArgv(s))}`;
  }

  /** The filter button's menu: grouping, folding, which agent, tidying up. */
  filterMenu() {
    const old = (this.listed ?? []).filter((s) => !s.live && !s.archived && s.at < Date.now() - 30 * DAY),
      found = new Set((this.list ?? []).map((s) => s.agent));
    openMenu(
      "ah-filter",
      this.items([
        .../** @type {[string, string][]} */ ([
          ["project", "Group by project"],
          ["date", "Group by date"],
        ]).map(
          ([by, label]) =>
            /** @type {Action} */ ({
              label,
              checked: this.by === by,
              run: (cx) => {
                this.by = by;
                localStorage.setItem("by", by);
                cx.notify();
              },
            }),
        ),
        {
          label: "Fold all",
          icon: "chevron-right",
          run: (cx) => {
            for (const key of this.groups ?? []) this.folded.add(key);
            this.keepFolded();
            cx.notify();
          },
        },
        {
          label: "Unfold all",
          icon: "chevron-down",
          run: (cx) => {
            this.folded.clear();
            this.keepFolded();
            cx.notify();
          },
        },
        .../** @type {[string | null, string][]} */ ([[null, "All"], ...Object.entries(NAMES).filter(([k]) => found.has(k))]).map(
          ([key, label], i) =>
            /** @type {Action} */ ({
              label,
              lead: key ? programIcon(this.icons[key]) : undefined,
              separated: i === 0,
              checked: this.agent === key,
              hint: String((this.list ?? []).filter((s) => !key || s.agent === key).length),
              run: (cx) => {
                this.agent = key;
                cx.notify();
              },
            }),
        ),
        {
          label: "Archive older than 30 days",
          icon: "archive",
          separated: true,
          disabled: !old.length || this.archived,
          hint: old.length ? String(old.length) : "",
          confirm: `Archive ${plural(old.length, "session")}?`,
          run: (cx) =>
            this.change(async (/** @type {any} */ cx) => {
              let skipped = 0;
              for (const [i, s] of old.entries()) {
                this.progress = `Archiving ${i + 1} of ${old.length}…`;
                if (i % 5 === 0) cx.notify();
                try {
                  await archive(s, true);
                } catch {
                  skipped++;
                }
              }
              this.progress = null;
              if (skipped)
                notify({ title: `${plural(skipped, "session")} left as they are`, body: "They may be open in a running agent.", level: "info", timeout: 5000 });
            }, cx),
        },
      ]),
      { width: 270 },
    );
  }

  // ---- drawing

  /** The part of the list near the view, in px: [from, to]. @returns {number[]} */
  stretch() {
    const y = this.scroll.offset().y,
      seen = this.scroll.viewport_size().height || 900;
    return [Math.floor((y - 400) / 200) * 200, Math.ceil((y + seen + 400) / 200) * 200];
  }

  /** @param {Session} s */
  meta(s) {
    return [
      NAMES[s.agent],
      s.msgs != null && `${s.msgs} msgs`,
      s.subagents > 0 && plural(s.subagents, "subagent"),
      s.at > Date.now() - 60000 ? "just now" : `${ago(s.at)} ago`,
      s.model?.replace(/^claude-/, ""),
    ]
      .filter(Boolean)
      .join(" · ");
  }

  // At most so many lines, cut where they would end: about 6.3 px to a letter of this font at 12 px. taken: the paddings.
  /** @param {string} text @param {number} lines @param {number} taken @returns {El} */
  clamp(text, lines, taken) {
    const fits = Math.max(24, Math.floor(((this.width ?? NARROW) - taken) / 6.3)),
      /** @type {string[]} */
      out = [];
    let left = lines;
    for (const line of text.split("\n")) {
      const need = Math.max(1, Math.ceil(line.length / fits));
      if (need >= left) {
        const whole = need === left && line === text.split("\n").at(-1);
        out.push(whole ? line : `${line.slice(0, Math.max(0, left * fits - 3)).trimEnd()}…`);
        break;
      }
      out.push(line);
      left -= need;
    }
    return v_flex()
      .w_full()
      .children(
        out.map((l) =>
          div()
            .w_full()
            .whitespace_normal()
            .child(l || " "),
        ),
      );
  }

  /** @param {Theme} t @param {Row} r @returns {El} */
  header(t, r) {
    const open = !r.folded;
    return h_flex()
      .id(`ah-${r.key}`)
      .h(HEAD)
      .w_full()
      .px(12)
      .gap(7)
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .cursor_pointer()
      .hover((x) => x.bg(t.hover))
      .tooltip(r.tip)
      .on_click((_e, cx) => {
        if (open) this.folded.add(r.key);
        else this.folded.delete(r.key);
        this.keepFolded();
        cx.notify();
      })
      .child(icon(open ? "chevron-down" : "chevron-right", { size: ICON.sm, color: t.dim }))
      .child(div().flex_1().min_w(0).truncate().text_size(TEXT.title).font_medium().child(r.label))
      .when(r.open > 0, (el) =>
        el.child(
          h_flex()
            .gap(4)
            .flex_none()
            .items_center()
            .text_size(TEXT.meta)
            .text_color(t.dim)
            .child(dot("done", { size: 6 }))
            .child(String(r.open)),
        ),
      )
      .child(count(r.n));
  }

  keepFolded() {
    localStorage.setItem("folded", JSON.stringify([...this.folded]));
  }

  // The checkout a session worked in: { name, here }.
  /** @param {Session} s @returns {{ name: string, here: boolean }} */
  place(s) {
    const folder = this.folder(),
      at = s.cwd && locate(s.cwd),
      here = folder && locate(folder);
    return {
      name: at?.current.branch ?? s.branch ?? s.cwd?.split("/").at(-1) ?? "",
      here: Boolean(at ? here && at.current.path === here.current.path : s.cwd && inside(s.cwd, folder)),
    };
  }

  /** @param {Theme} t @param {Session} s @returns {El} */
  row(t, s) {
    const key = keyOf(s),
      open = this.open === key,
      hover = this.hover === key,
      status = agents().find((a) => a.address === s.live?.terminal)?.status ?? (s.live ? (s.live.status === "busy" ? "working" : "idle") : null);
    /** @type {(id: string, name: import("./lib/ui/icons.js").IconName, tip: string, act: (cx: any) => void, popover?: string) => El} */
    const small = (id, name, tip, act, popover) => iconButton(`${id}-${key}`, name, tip, (_e, cx) => act(cx), { size: "sm", popover });
    return v_flex()
      .id(`as-${key}`)
      .w_full()
      .border_b(1)
      .border_color(t.border)
      .when(open, (el) => el.bg(t.surface))
      .on_hover((h, cx) => {
        this.hover = h ? key : this.hover === key ? null : this.hover;
        cx.notify();
      })
      .child(
        v_flex()
          .id(`as-h-${key}`)
          .when(!open, (el) => el.h(ROW - 1).hover((x) => x.bg(t.hover)))
          .px(14)
          .py(10)
          .gap(4)
          .cursor_pointer()
          .on_click((_e, cx) => {
            this.handle.focus();
            this.toggle(s, cx);
          })
          .on_mouse_down("right", (e, cx) => {
            cx.stop_propagation();
            contextMenu(`as-ctx-${key}`, e, this.menuItems(s), { width: 270 });
          })
          .child(
            h_flex()
              .h(22)
              .gap(6)
              .items_center()
              .when(Boolean(status), (el) =>
                el.child(
                  dot(/** @type {import("./lib/ui/tokens.js").Tone} */ (["working", "blocked", "done"].includes(status) ? status : "done"), { size: 7 })
                    .id(`as-dot-${key}`)
                    .tooltip(`${status === "idle" ? "Open" : status[0].toUpperCase() + status.slice(1)}${paneOf(s) ? "" : " · in another app"}`),
                ),
              )
              .child(div().flex_1().min_w(0).truncate().text_size(TEXT.title).font_medium().child(s.title))
              .when((hover || open) && !s.live, (el) => el.child(small("as-r", "play", "Resume", (cx) => this.resume(s, {}, cx))))
              .when((hover || open) && readable(s), (el) => el.child(small("as-f", "bot-message-square", "Hand off to another agent", () => handoff(this, s))))
              .child(icon(open ? "chevron-down" : "chevron-right", { size: ICON.sm, color: t.dim }))
              .child(small("as-m", "ellipsis", "More", () => openMenu(`as-m-${key}`, this.menuItems(s), { width: 270 }), `as-m-${key}`)),
          )
          .when(!open, (el) =>
            el.child(
              h_flex()
                .h(34)
                .items_start()
                .text_size(TEXT.body)
                .text_color(t.muted)
                .child(this.clamp(s.text ? `${s.who === "you" ? "You" : "Agent"}: ${tidy(s.text)}` : "No messages", 2, 34)),
            ),
          )
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .text_size(TEXT.meta)
              .text_color(t.dim)
              .child(programIcon(this.icons[s.agent], ICON.sm))
              .child(div().flex_1().min_w(0).truncate().child(this.meta(s))),
          )
          .when(!open, (el) =>
            el.child(
              h_flex()
                .h(20)
                .items_center()
                .child(
                  tag(this.place(s).name || "no folder", { icon: s.branch ? "git-branch" : "folder-open" })
                    .flex_shrink()
                    .max_w("100%")
                    .overflow_hidden(),
                ),
            ),
          ),
      )
      .when(open, (el) => el.child(this.card(t, s)));
  }

  /** The unfolded session: its actions, first prompt, latest turns, subagents and worktree. @param {Theme} t @param {Session} s @returns {El} */
  card(t, s) {
    const d = this.details.get(keyOf(s)),
      live = Boolean(s.live),
      here = Boolean(paneOf(s)),
      place = this.place(s);
    /** @type {(name: import("./lib/ui/icons.js").IconName, label: string) => El} */
    const section = (name, label) =>
      h_flex()
        .pt(8)
        .gap(7)
        .items_center()
        .text_size(TEXT.meta)
        .font_medium()
        .text_color(t.dim)
        .child(icon(name, { size: ICON.sm }))
        .child(label);
    const box = (/** @type {string} */ id) =>
      v_flex().id(id).px(11).py(9).gap(5).rounded(RADIUS.menu).bg(tint(t.foreground, 0.03)).border_1().border_color(tint(t.foreground, 0.05));
    /** @type {(id: string, who: string, text: string, lines: number, aside?: El) => El} */
    const says = (id, who, text, lines, aside = null) =>
      box(id)
        .child(
          h_flex()
            .items_center()
            .text_size(TEXT.meta)
            .font_medium()
            .text_color(t.dim)
            .child(div().flex_1().child(who))
            .when(Boolean(aside), (el) => el.child(aside)),
        )
        .child(this.clamp(tidy(text), lines, 78).text_size(TEXT.body).text_color(t.muted));
    const data = d?.data,
      body = !d
        ? [loading("Loading…")]
        : d.error
          ? [failure(d.error)]
          : [
              ...(data.first
                ? [
                    section("square-terminal", "FIRST PROMPT"),
                    says(
                      "ac-first",
                      "YOU",
                      data.first,
                      8,
                      button("ac-copy", "Copy", (_e, cx) => cx.write_to_clipboard(data.first), {
                        kind: "ghost",
                        size: "sm",
                        icon: "copy",
                        tip: "Copy the whole prompt",
                      }),
                    ),
                  ]
                : []),
              ...(data.turns.length
                ? [
                    section("messages-square", "LATEST TURNS"),
                    ...data.turns.slice(-TURNS).map(([who, text], i) => says(`ac-t-${i}`, who === "you" ? "YOU" : "AGENT", text, 4)),
                  ]
                : []),
              ...(data.subagents.length
                ? [
                    section("bot", `SUBAGENTS (${data.subagents.length})`),
                    ...data.subagents.slice(0, 12).map((x, i) =>
                      box(`ac-s-${i}`)
                        .child(
                          h_flex()
                            .gap(7)
                            .items_center()
                            .text_size(TEXT.body)
                            .child(
                              x.done
                                ? icon("circle-check", { size: ICON.sm, color: t.ansi2 })
                                : div().size(8).mx(2).flex_none().rounded(4).border_2().border_color(t.ansi3),
                            )
                            .child(div().flex_1().min_w(0).truncate().child(x.title))
                            .when(Boolean(x.log), (el) =>
                              el.child(iconButton(`ac-sl-${i}`, "scroll-text", "Open its log", () => openLog(x.log), { size: "sm" })),
                            ),
                        )
                        .child(
                          h_flex()
                            .gap(7)
                            .items_center()
                            .child(tag(x.kind))
                            .when(x.msgs != null, (el) => el.child(div().text_size(TEXT.meta).text_color(t.dim).child(`${x.msgs} msgs`))),
                        ),
                    ),
                  ]
                : []),
              ...(data.subagents.length > 12
                ? [
                    div()
                      .px(2)
                      .text_size(TEXT.meta)
                      .text_color(t.dim)
                      .child(`and ${data.subagents.length - 12} more`),
                  ]
                : []),
              ...(!data.first && !data.turns.length
                ? [
                    empty({
                      icon: "messages-square",
                      title: "No messages to show",
                      text: !readable(s) ? `${NAMES[s.agent]} keeps its messages in a format of its own, so only Resume works here.` : undefined,
                    }),
                  ]
                : []),
            ];
    const path = s.cwd.startsWith(home()) ? `~${s.cwd.slice(home().length)}` : s.cwd;
    return v_flex()
      .id(`ac-${keyOf(s)}`)
      .mx(12)
      .mb(14)
      .px(11)
      .pt(10)
      .pb(12)
      .gap(7)
      .rounded(RADIUS.dialog)
      .border_1()
      .border_color(t.border)
      .child(
        h_flex()
          .flex_wrap()
          .gap(6)
          .child(
            here
              ? button("ac-go", "Go to its tab", () => goTo(s), { kind: "primary", icon: "terminal" })
              : button("ac-resume", live ? "Running elsewhere" : "Resume", (_e, cx) => this.resume(s, {}, cx), {
                  kind: "primary",
                  disabled: live,
                  icon: "play",
                  tip: live ? "Open in another app: fork it to go on here" : "In its own worktree",
                }),
          )
          .when(!live, (el) => el.child(button("ac-tab", "New tab", (_e, cx) => this.resume(s, { newTab: true }, cx), { icon: "plus" })))
          .when(canFork(s), (el) =>
            el.child(
              button("ac-fork", "Fork", (_e, cx) => this.resume(s, { fork: true, newTab: true }, cx), {
                icon: "git-branch",
                tip: "A copy with the same history",
              }),
            ),
          )
          .when(readable(s), (el) =>
            el.child(button("ac-hand", "Hand off", () => handoff(this, s), { icon: "bot-message-square", tip: "Another agent goes on from here" })),
          )
          .when(Boolean(s.log), (el) => el.child(button("ac-log", "View log", () => openLog(s.log), { kind: "ghost", icon: "scroll-text" }))),
      )
      .children(body)
      .when(Boolean(s.cwd), (el) =>
        el
          .child(section("folder-open", "WORKTREE"))
          .child(
            h_flex()
              .px(2)
              .gap(7)
              .items_center()
              .text_size(TEXT.body)
              .when(place.here, (x) => x.child(tag("current")))
              .child(div().min_w(0).truncate().text_color(t.muted).child(place.name)),
          )
          .child(div().px(2).truncate().font_family(mono()).text_size(TEXT.meta).text_color(t.dim).child(path)),
      );
  }

  /** @param {any} e @param {any} cx */
  key(e, cx) {
    if (e.key === "escape") {
      if (this.typing) {
        this.filter.set_value("");
        this.handle.focus();
      } else if (this.open) this.open = null;
      else return;
    } else if (this.typing || e.modifiers.control || e.modifiers.alt || e.modifiers.platform) return;
    else if (e.key === "/") this.filter.focus();
    else if (["j", "k", "up", "down"].includes(e.key)) {
      const list = this.sessions().filter((r) => r.session),
        at = list.findIndex((r) => r.key === this.open),
        next = list[Math.max(0, Math.min(list.length - 1, at + (e.key === "j" || e.key === "down" ? 1 : -1)))];
      if (next) this.unfold(next.session, cx);
      if (next && this.at.has(next.key)) this.scroll.scroll_to_item(this.at.get(next.key));
    } else return;
    cx.stop_propagation();
    cx.notify();
  }

  /** @param {Theme} t @returns {El} */
  render(t) {
    const rows = this.sessions(),
      c = this.counts ?? { active: 0, archived: 0 },
      [from, to] = this.stretch();
    this.drawn = `${from}|${to}`;
    this.drawnFor = this.folder();
    /** @type {El[]} */
    const drawn = [];
    this.at = new Map();
    let top = 0,
      gap = 0;
    const flush = () => {
      if (gap) drawn.push(div().h(gap).flex_shrink_0());
      gap = 0;
    };
    for (const r of rows) {
      const open = r.key === this.open,
        h = r.h ?? (open ? (this.heights.get(r.key) ?? ROW) : ROW);
      if (top + h > from && top < to) {
        flush();
        this.at.set(r.key, drawn.length);
        const el = r.label ? this.header(t, r) : this.row(t, r.session);
        drawn.push(
          (open
            ? div()
                .id(`am-${r.key}`)
                .w_full()
                .on_size_change((size, cx) => {
                  const real = size.height / Number(settings().zoom ?? 1);
                  if (Math.abs(real - (this.heights.get(r.key) ?? 0)) > 1) {
                    this.heights.set(r.key, real);
                    cx.notify();
                  }
                })
                .child(el)
            : el
          ).flex_shrink_0(),
        );
      } else gap += h;
      top += h;
    }
    flush();
    const note =
      this.list === null
        ? this.error
          ? null
          : loading("Reading the sessions…")
        : rows.length
          ? null
          : this.matches
            ? empty({ icon: "search", title: `No session says “${this.matches.text}”` })
            : this.filter.value().trim()
              ? empty({ icon: "search", title: "Nothing here. ↵ looks inside the sessions" })
              : this.archived
                ? empty({ icon: "archive", title: "The archive is empty" })
                : empty({ icon: "messages-square", title: `No sessions in this ${this.scope}` });
    return v_flex()
      .id("agent-history")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .font_family(PROSE)
      .text_size(TEXT.body)
      .track_focus(this.handle)
      .on_size_change((size, cx) => {
        const width = size.width / Number(settings().zoom ?? 1),
          changed = Math.abs(width - (this.width ?? 0)) > 8;
        this.width = width;
        if (changed) cx.notify();
      })
      .on_key_down((e, cx) => this.key(e, cx))
      .child(
        v_flex()
          .flex_none()
          .px(12)
          .pt(8)
          .pb(10)
          .gap(9)
          .border_b(1)
          .border_color(t.border)
          .child(
            h_flex()
              .gap(4)
              .items_center()
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(TEXT.body)
                  .text_color(t.dim)
                  .child(this.list ? `${(this.listed ?? []).length} of ${this.list.length} sessions` : ""),
              )
              .child(
                button(
                  "ah-arch",
                  this.archived ? "Archive" : String(c.archived),
                  (_e, cx) => {
                    this.archived = !this.archived;
                    this.shownFor = null;
                    cx.notify();
                  },
                  { kind: "ghost", size: "sm", icon: "archive", tip: this.archived ? "Back to the others" : "Show the archive" },
                ).when(this.archived, (/** @type {El} */ el) => el.text_color(t.accent)),
              )
              .child(
                iconButton("ah-filter", "filter", this.agent ? `Only ${NAMES[this.agent]}` : "Agents, tidy up", () => this.filterMenu(), {
                  popover: "ah-filter",
                  tone: this.agent ? t.accent : undefined,
                }),
              )
              .child(iconButton("ah-refresh", "refresh-cw", "Look again", (_e, cx) => this.load(cx))),
          )
          .child(
            segments(
              "ah-scope",
              [
                { value: "worktree", label: "Worktree" },
                { value: "project", label: "Project" },
                { value: "all", label: "All" },
              ],
              this.scope,
              (v, cx) => {
                this.scope = v;
                this.shownFor = null;
                cx.notify();
              },
            ),
          )
          .child(
            field("ah-search", Input.new(this.filter).w_full().text_color(t.foreground), { icon: "search" }).when(
              Boolean(this.searching || this.matches),
              (/** @type {El} */ el) =>
                el.child(
                  div()
                    .flex_none()
                    .text_size(TEXT.meta)
                    .text_color(t.dim)
                    .child(this.searching ? "Looking…" : "in whole sessions"),
                ),
            ),
          ),
      )
      .when(Boolean(this.error || this.progress), (el) =>
        el.child(
          h_flex()
            .flex_none()
            .px(14)
            .py(7)
            .gap(8)
            .items_center()
            .bg(tint(this.error ? t.blocked : t.accent, 0.09))
            .child(
              div()
                .flex_1()
                .min_w(0)
                .whitespace_normal()
                .child(this.error ?? this.progress),
            )
            .when(Boolean(this.error), (x) =>
              x.child(
                iconButton(
                  "ah-err",
                  "x",
                  "Dismiss",
                  (_e, cx) => {
                    this.error = null;
                    cx.notify();
                  },
                  { size: "sm" },
                ),
              ),
            ),
        ),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("ah-list")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .track_scroll(this.scroll)
              .pb(30)
              .children(drawn)
              .when(Boolean(note), (el) => el.child(note)),
          )
          .child(Scrollbar.vertical("ah-list").absolute().inset_0()),
      );
  }
}

// Markdown marks say nothing in a few clamped lines.
/** @param {string} text */
const tidy = (text) =>
  text
    .slice(0, 1500)
    .replace(/```[\w-]*\n?/g, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/^#{1,6} /gm, "")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
