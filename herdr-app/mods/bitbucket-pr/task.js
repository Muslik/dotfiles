import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView, InputState, Input } from "gpui-base";
import { settings, setShared, shared, window, exec, notify } from "herdr";
import { LOOP_LINKS } from "./loop-watch.js";
import { ui, icon } from "./lib/ui/ui.js";
import { anchor, popoverOpen, togglePopover } from "./lib/ui/popover.js";
import { menuHeight, menuState, menuView } from "./lib/ui/menu.js";
import { MENU } from "./lib/ui/tokens.js";
import { findLinks, linkTitle, contextMessage, docsOf, chainOf } from "./links.js";
import { checkoutOf } from "./lib/worktrees/worktrees-git.js";
import { sendToAgent, sentNote } from "./agent-send.js";
import { readJson, updateJson } from "./lib/config/workbench-config.js";
import { jira, readJiraToken } from "./lib/jira/jira.js";
import { flagsOf, parseWhy } from "./lib/jira/task-data.js";
import { openSide } from "./lib/panels/panels.js";

// The Jira task of the PR on screen: its status (a button), the fields chosen in the panel's settings, and what
// holds it. In the code only what every Jira has; everything else is chosen there.

export const OPEN_TASK = "bitbucket-pr.open-task"; // { key, pr, at }: the board shows this task, opened from that PR
const SHOWN = ["summary", "status", "issuetype", "assignee", "issuelinks"]; // in the block already
const TASKS = "tasks.json"; // { tasks: { <key>: { links: [url] } } }: what Jira doesn't know about a task
const pages = new Map();    // confluence page id -> { title, ancestors } (null: unknown), once asked
const above = new Map();    // key -> { data, at }: the parents and epics, asked again after ten minutes

// A menu's onSelect runs in the popup's copy, without this copy's cx: chooser(cx)(run) makes an onSelect that runs
// run(cx) in a task of this copy.
export function chooser(cx) {
  /** @type {(run: (cx: any) => void) => void} */
  let wake = () => {};
  cx.spawn(async (cx) => {
    for (;;) {
      (await new Promise((r) => (wake = r)))(cx);
      cx.notify();
    }
  });
  return (run) => () => wake(run);
}

// The status menus open once Jira has answered: a press that has just closed one (as a click outside) only closes it.
const movesClosedAt = new Map();
export const movesToggled = (key) => {
  if (popoverOpen(key)) return !togglePopover(key, () => null, { width: 0, height: 0 });
  return Date.now() - (movesClosedAt.get(key) ?? 0) < 400;
};

// The transitions of a task as a menu hanging from status button `key`; pick(transition) is the item's onSelect.
export function openMoves(key, title, list, pick) {
  const items = list.map((tr) => ({ label: tr.to || tr.name, onSelect: pick(tr),
    hint: tr.required.length ? "in Jira ↗" : tr.to && tr.to !== tr.name ? tr.name : undefined }));
  const state = menuState(items, title);
  togglePopover(key, ({ close }) => menuView(key, state, close),
    { width: MENU.width, height: menuHeight(items, title), onClose: () => movesClosedAt.set(key, Date.now()) });
}

export class TaskBlock {
  // config()/save(): the panel's settings; current(): the task's key on screen or null; pr(): the PR's number; editing(): the settings are open;
  // why(key): the text saying why it was sent back, null when there is no script for it.
  // place(): { cwd, on, branch } of the terminal the panel is about.
  constructor(cx, { config, save, current, pr, editing, why, ago, changed, place }) {
    Object.assign(this, { config, save, current, pr, editing, why, ago, changed, place });
    this.linkInput = InputState.new({ placeholder: "Paste a Confluence, Figma or Loop link" });
    this.linkInput.on("submit", (_e, cx) => this.addLink(cx));
    this.entries = new Map(); // key -> { key, data, error, at, loading, returned, askedWhy, moveError, open, moves, busy }
    this.all = null;          // every field of this Jira, for the settings
    this.search = InputState.new({ placeholder: "Add a field: type its name" });
    this.search.on("change", (_e, cx) => changed(cx));
    this.choose = chooser(cx);
    cx.timer.every(1000, (cx) => this.tick(cx));
  }

  fields() { return this.config().taskFields ?? []; }

  async api() {
    const server = this.config().jira;
    if (server !== this.server) { this.server = server; this.token = null; this.all = null; }
    this.token ??= await readJiraToken(server);
    if (!this.token) throw new Error("Connect Jira on the task board to see its status here");
    return jira(server, this.token);
  }

  describe(e) {
    if (e?.status === 401) this.token = null;
    return e?.detail ?? String(e?.message ?? e);
  }

  stale() { for (const e of this.entries.values()) e.at = 0; }

  tick(cx) {
    if (window()?.visible === false) return;
    if (this.editing() && !this.all && !this.loadingAll) this.loadFields(cx);
    const key = this.current();
    if (!key) return;
    if (!this.entries.has(key)) this.entries.set(key, { key, data: null, at: 0, open: new Set() });
    const e = this.entries.get(key);
    if (!e.loading && Date.now() - e.at >= this.config().interval * 1000) this.load(e, cx);
  }

  load(e, cx) {
    e.loading = true;
    cx.spawn(async (cx) => {
      try {
        e.data = await (await this.api()).task(e.key, this.fields().map((f) => f.id));
        e.error = null;
        await this.loadLinks(e, cx);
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

  // The status button's menu of moves.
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

  // Links from the task's Jira text, the checkout's notes (.ai/workspace/<KEY>/*.md) and those added by hand.
  async loadLinks(e, cx) {
    const where = this.place(), out = where?.on ? null : await checkoutOf(where?.cwd ?? "").catch(() => null);
    e.root = out?.root ?? null;
    e.branch = out?.branch ?? where?.branch ?? null;
    const api = await this.api();
    const notes = e.root ? await exec("sh", ["-c", 'cat .ai/workspace/"$1"/*.md 2>/dev/null; true', "sh", e.key], { cwd: e.root }).then((r) => r.stdout).catch(() => "") : "";
    const hand = (await readJson(TASKS)).data.tasks?.[e.key]?.links ?? [];
    const remote = await api.remoteLinks(e.key);
    const parent = e.data.parent ? await this.ancestor(api, e.data.parent) : null;
    const epicKey = e.data.epic ?? parent?.epic ?? null;
    const epic = epicKey ? await this.ancestor(api, epicKey) : null;
    e.chain = chainOf(e.data, parent, epic);
    e.links = findLinks([
      ...[...e.data.texts, ...remote].map((text) => ({ text, from: "jira", of: e.key })),
      { text: notes, from: "notes" }, { text: hand.join(" "), from: "hand" },
      ...e.chain.flatMap((a) => a.texts.map((text) => ({ text, from: "jira", of: a.key }))),
    ]);
    const loops = e.links.filter((l) => l.kind === "loop" && l.of === e.key).map((l) => l.id), known = shared(LOOP_LINKS) ?? {};
    if (JSON.stringify(known[e.key] ?? []) !== JSON.stringify(loops)) setShared(LOOP_LINKS, { ...known, [e.key]: loops });
    const ask = e.links.filter((l) => l.kind === "confluence" && !pages.has(l.id) && /^\d+$/.test(l.id));
    if (ask.length) cx.spawn(async (cx) => {
      for (const l of ask) {
        const r = await exec("confluence", ["get", "--json", l.id], { timeout: 20000 }).catch(() => null);
        let page;
        try {
          const j = r?.code === 0 ? JSON.parse(r.stdout) : null;
          page = j ? { title: j.title ?? null, ancestors: (j.ancestors ?? []).map((a) => a.title ?? "") } : null;
        } catch { page = null; }
        pages.set(l.id, page);
      }
      this.changed(cx);
    });
  }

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

  docs(e) { return docsOf(e.links ?? [], e.key, pages); }

  // CHAIN: the epic and the parent, each with its status; a click shows it on the board, ↗ in Jira.
  chainRows(t, key) {
    const e = this.entries.get(key), k = ui(t, settings().font ?? "JetBrains Mono");
    return (e?.chain ?? []).map((a, i) => h_flex().id(`pt-chain-${a.key}`).min_h(28).px(8).mx(-8).gap(8).items_center().rounded(7).cursor_pointer()
      .when(i > 0, (el) => el.pl(26)).hover((s) => s.bg(t.hover)).on_click(() => this.openCard(a.key))
      .child(svg(icon(a.rel === "epic" ? "star" : "up")).size(12).flex_none().text_color(t.dim))
      .child(div().flex_none().text_color(t.accent).child(a.key))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(a.summary))
      .child(div().flex_none().text_size(11).text_color(t.dim).child([a.type, a.status].filter(Boolean).join(" · ")))
      .child(k.iconButton(`pt-chain-${a.key}-jira`, "ext", `Open ${a.key} in Jira`, (_e, cx) => { cx.stop_propagation(); cx.open_url(this.url(a.key)); })));
  }

  addLink(cx) {
    const key = this.adding, text = this.linkInput.value().trim();
    if (!key || !text) { this.adding = null; this.changed(cx); return; }
    if (!findLinks([{ text, from: "hand" }]).length) { this.linkError = "Not a Confluence, Figma or Loop link"; this.changed(cx); return; }
    cx.spawn(async (cx) => {
      try {
        await updateJson(TASKS, (d) => {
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
        this.linkError = String(err?.message ?? err);
      }
      this.changed(cx);
    });
  }

  // The whole task in one message to the agent working in its checkout; without one it goes to the clipboard.
  giveContext(e, cx) {
    const d = e.data, docs = this.docs(e);
    const text = contextMessage({ key: d.key, url: this.url(d.key), summary: d.summary, status: d.status, type: d.type, branch: e.branch, links: docs, chain: e.chain ?? [] });
    cx.spawn(async (cx) => {
      try {
        const how = await sendToAgent(e.root, text, cx);
        notify({ ...sentNote(how, `${d.key}’s context`), ...(how === "sent" ? { body: `${docs.length} links` } : {}) });
      } catch (err) {
        notify({ title: "Couldn’t send to the agent", body: String(err?.message ?? err), level: "error" });
      }
    });
  }

  // DOCS: the task's pages, a row each; frames of one Figma file folded into one row.
  docsRows(t, key) {
    const e = this.entries.get(key), k = ui(t, settings().font ?? "JetBrains Mono"), stop = (_e, cx) => cx.stop_propagation();
    if (!e?.data) return [];
    this.openDocs ??= new Set();
    const rel = new Map((e.chain ?? []).map((a) => [a.key, a.rel]));
    const from = (l) => l.from === "jira" ? `from ${rel.get(l.of) === "epic" ? "epic " : ""}${l.of}` : l.from === "notes" ? "from notes" : "added";
    const docs = this.docs(e);
    const kind = { confluence: "Confluence", figma: "Figma", loop: "Loop" };
    const glyph = { confluence: "details", figma: "figma", loop: "comment" };
    const row = (id, l, title, sub, { indent = false, onClick } = {}) => h_flex().id(id).min_h(34).px(8).mx(-8).gap(10).items_center().rounded(7).cursor_pointer()
      .when(indent, (el) => el.pl(36)).hover((s) => s.bg(t.hover))
      .on_click(onClick ?? ((ev, cx) => ev?.modifiers?.platform ? cx.write_to_clipboard(l.url) : cx.open_url(l.url)))
      .child(indent ? div().w(0) : svg(icon(glyph[l.kind])).size(14).flex_none().text_color(t.muted))
      .child(v_flex().flex_1().min_w(0).child(div().truncate().child(title)).when(Boolean(sub), (el) => el.child(div().truncate().text_size(11).text_color(t.dim).child(sub))))
      .when(Boolean(l?.url) && !onClick, (el) => el.child(k.iconButton(`${id}-copy`, "copy", "Copy link", (_ev, cx) => { cx.stop_propagation(); cx.write_to_clipboard(l.url); })));
    const rows = [], files = new Map();
    for (const l of docs) {
      if (l.kind !== "figma") continue;
      const file = l.id.split("#")[0];
      files.set(file, [...(files.get(file) ?? []), l]);
    }
    const done = new Set();
    for (const l of docs) {
      if (l.kind !== "figma") { rows.push(row(`pt-doc-${l.kind}-${l.id}`, l, linkTitle(l), `${kind[l.kind]} · ${from(l)}`)); continue; }
      const file = l.id.split("#")[0], frames = files.get(file);
      if (done.has(file)) continue;
      done.add(file);
      if (frames.length === 1) { rows.push(row(`pt-doc-f-${l.id}`, l, `Figma · ${linkTitle(l)}`, from(l))); continue; }
      const open = this.openDocs.has(file);
      rows.push(row(`pt-doc-f-${file}`, l, h_flex().gap(6).items_center().child(`Figma · ${l.title ?? "file"}`).child(div().text_size(11).text_color(t.dim).child(`${frames.length} frames`))
        .child(svg(icon(open ? "down" : "right")).size(11).text_color(t.dim)), `from ${[...new Set(frames.map(from))].map((x) => x.replace(/^from /, "")).join(", ")}`,
        { onClick: (_ev, cx) => { if (open) this.openDocs.delete(file); else this.openDocs.add(file); this.changed(cx); } }));
      if (open) for (const f of frames) rows.push(row(`pt-doc-ff-${f.id}`, f, `frame ${f.node ?? "—"}`, null, { indent: true }));
    }
    if (!rows.length) rows.push(div().py(4).text_color(t.dim).child("No Confluence, Figma or Loop links in the task"));
    rows.push(...this.addLinkRows(t, key, "+ Add a link"));
    return rows;
  }

  // "+ Add a link", then the field to paste it in (Confluence, Figma or a Loop thread).
  addLinkRows(t, key, label) {
    const k = ui(t, settings().font ?? "JetBrains Mono"), stop = (_e, cx) => cx.stop_propagation(), rows = [];
    if (this.adding === key) {
      rows.push(h_flex().id("pt-link-input").mt(6).h(30).px(10).gap(8).items_center().rounded(7).bg(t.raised).border_1().border_color(t.input).cursor_text()
        .on_mouse_down("left", stop).on_click(stop)
        .child(Input.new(this.linkInput).h_full().flex_1().text_color(t.foreground))
        .child(k.iconButton("pt-link-cancel", "x", "Cancel", (_ev, cx) => { this.adding = null; this.linkError = null; this.changed(cx); })));
      if (this.linkError) rows.push(div().mt(4).text_size(11.5).text_color(t.ansi1).child(this.linkError));
    } else {
      rows.push(div().id(`pt-link-add-${label.length}`).mt(2).py(4).self_start().cursor_pointer().text_color(t.dim).hover((s) => s.text_color(t.foreground))
        .on_click((_ev, cx) => { this.adding = key; this.linkError = null; this.linkInput.focus(); this.changed(cx); }).child(label));
    }
    return rows;
  }

  url(key) { return `${this.config().jira.replace(/\/+$/, "")}/browse/${key}`; }

  openCard(key) {
    setShared(OPEN_TASK, { key, pr: this.pr(), at: Date.now() });
    openSide("tasks");
  }

  // ---- the block

  // link: what stands for the task when Jira can't be asked. Until it answers the block is there at its size, so nothing jumps.
  // The top of the Task tab, always in view: key, type, status with its moves, context for the agent, Jira; the summary.
  head(t, tones, key) {
    const e = this.entries.get(key) ?? { key, open: new Set() }, d = e.data, k = ui(t, settings().font ?? "JetBrains Mono");
    const bar = (w) => div().w(w).h(10).rounded(5).bg(t.raised);
    const top = h_flex().gap(8).items_center().child(div().flex_none().font_semibold().text_color(t.accent).child(key));
    if (!d) return v_flex().gap(4)
      .child(top.child(div().flex_1()).when(!e.error, (el) => el.child(bar(90))).child(k.iconButton("pt-jira", "ext", `Open ${key} in Jira`, (_e, cx) => cx.open_url(this.url(key)))))
      .child(e.error ? div().whitespace_normal().text_size(11.5).text_color(t.dim).child(e.error) : h_flex().h(17).items_center().child(bar(320)));
    const status = anchor(k.button("pt-status", h_flex().gap(5).items_center().child(d.status).child(svg(icon(e.busy ? "spin" : "down")).size(11).when(Boolean(e.busy), (el) => el.spin(900))),
      (_e, cx) => this.openMoves(e, cx)), "pt-status").h(26).px(9).when(Boolean(e.returned), (el) => el.text_color(tones.bad));
    return v_flex().gap(3)
      .child(top.child(k.tag(d.type)).child(div().flex_1())
        .child(k.iconButton("pt-context", "agent", "Give the task’s context to the agent", (_e, cx) => this.giveContext(e, cx)))
        .child(status).child(k.iconButton("pt-jira", "ext", `Open ${d.key} in Jira`, (_e, cx) => cx.open_url(this.url(d.key)))))
      .child(div().truncate().text_color(t.muted).tooltip(d.summary).child(d.summary));
  }

  // The Task tab's own part: why it was sent back, what blocks it, its fields.
  fieldRows(t, tones, key) {
    const e = this.entries.get(key) ?? { key, open: new Set() }, d = e.data, stop = (_e, cx) => cx.stop_propagation();
    const bar = (w) => div().w(w).h(10).rounded(5).bg(t.raised);
    const fact = (label, value) => h_flex().min_h(26).gap(10).items_start().py(4).child(div().w(132).flex_none().truncate().tooltip(label).text_color(t.muted).child(label)).child(div().flex_1().min_w(0).child(value));
    if (!d) return e.error ? [] : ["Assignee", ...this.fields().map((f) => f.name)].map((name) => fact(name, bar(130)));
    const note = (tone, body) => v_flex().mb(6).px(10).py(8).gap(2).rounded(8).bg(`${tones[tone]}17`).border_1().border_color(`${tones[tone]}47`).line_height("17px").children(body);
    const back = e.returned;
    return [
      ...(back ? [note("bad", [
        h_flex().gap(6).flex_wrap().child(div().font_semibold().child(`${back.from} → ${back.to}`)).child(div().text_color(t.muted).child(`${this.ago(back.at)} · ${back.by}`)),
        ...back.reasons.slice(0, 2).map((r, i) => h_flex().id(`pt-why-${i}`).gap(6).items_start().cursor_pointer().text_color(t.muted).hover((s) => s.text_color(t.foreground)).tooltip(`Open ${r.job}`)
          .on_click((_e, cx) => cx.open_url(r.url))
          .child(div().flex_1().min_w(0).whitespace_normal().child(r.text)).child(svg(icon("ext")).size(12).mt(3).flex_none())),
      ])] : []),
      ...(e.moveError ? [note("warn", [div().font_semibold().child(`Jira didn’t move it to ${e.moveError.to}`), div().whitespace_normal().text_color(t.muted).child(e.moveError.text)])] : []),
      ...d.blockers.map((b) => fact("Blocked by", h_flex().id(`pt-block-${b.key}`).gap(7).cursor_pointer().tooltip(b.summary).on_click(() => this.openCard(b.key))
        .child(div().text_color(t.accent).child(b.key)).child(div().text_color(tones.warn).child(b.status)))),
      fact("Assignee", d.assignee ?? div().text_color(t.dim).child("nobody")),
      ...this.fields().map((f) => {
        const v = d.values[f.id], open = e.open.has(f.id);
        if (!v?.text) return fact(f.name, div().text_color(f.warn ? tones.warn : t.dim).child("empty"));
        if (!f.long) return fact(f.name, div().whitespace_normal().child(v.text));
        return v_flex().child(fact(f.name, h_flex().id(`pt-long-${f.id}`).gap(6).items_center().cursor_pointer()
          .on_click((_e, cx) => { if (open) e.open.delete(f.id); else e.open.add(f.id); this.changed(cx); })
          .child(svg(icon("check")).size(12).text_color(tones.ok)).child(div().text_color(tones.ok).child("filled")).child(svg(icon(open ? "down" : "right")).size(11).text_color(t.dim))))
          .when(open, (el) => el.child(div().id(`pt-text-${f.id}`).mb(6).p(10).rounded(7).bg(t.raised).on_click(stop)
            .child(v.html ? TextView.html(`pt-html-${e.key}-${f.id}`, v.html).selectable(true) : div().whitespace_normal().child(v.text))));
      }),
      ...(e.error ? [div().mt(4).whitespace_normal().text_size(11.5).text_color(t.dim).child(`Not updated: ${e.error}`)] : []),
    ];
  }

  // ---- the settings: which fields, in what order, and which of them must not stay empty

  settingsRows(t) {
    const fields = this.fields(), put = (next, cx) => { this.save({ taskFields: next }); this.stale(); this.changed(cx); };
    const small = (id, name, label, on, act) => div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(5).text_color(on ? t.muted : t.border)
      .when(on, (el) => el.cursor_pointer().tooltip(label).hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => act(cx))).child(svg(icon(name)).size(12));
    const swap = (i, j) => fields.map((f, n) => n === i ? fields[j] : n === j ? fields[i] : f);
    const rows = fields.map((f, i) => h_flex().h(34).pl(10).pr(6).gap(4).items_center().when(i > 0, (el) => el.border_t(1).border_color(t.border))
      .child(div().flex_1().min_w(0).truncate().child(f.name))
      .child(h_flex().id(`pf-warn-${f.id}`).gap(6).items_center().px(6).h(24).rounded(6).cursor_pointer().text_size(11.5).text_color(f.warn ? t.foreground : t.dim).hover((s) => s.bg(t.hover))
        .tooltip("Mark it when it is empty").on_click((_e, cx) => put(fields.map((x) => x.id === f.id ? { ...x, warn: !x.warn } : x), cx))
        .child(div().size(13).flex_none().flex().items_center().justify_center().rounded(3).border_1().border_color(f.warn ? t.accent : t.dim)
          .when(Boolean(f.warn), (el) => el.bg(t.accent).text_color(t.accent_foreground ?? t.background).child(svg(icon("check")).size(10)))).child("warn if empty"))
      .child(small(`pf-up-${f.id}`, "up", "Move up", i > 0, (cx) => put(swap(i, i - 1), cx)))
      .child(small(`pf-down-${f.id}`, "down", "Move down", i < fields.length - 1, (cx) => put(swap(i, i + 1), cx)))
      .child(small(`pf-x-${f.id}`, "x", "Don’t show", true, (cx) => put(fields.filter((x) => x.id !== f.id), cx))));
    const q = this.search.value().trim().toLowerCase(), used = new Set(fields.map((f) => f.id));
    const found = q ? (this.all ?? []).filter((f) => f.name.toLowerCase().includes(q)).sort((a, b) => a.name.toLowerCase().indexOf(q) - b.name.toLowerCase().indexOf(q) || a.name.localeCompare(b.name)).slice(0, 8) : [];
    const say = (text) => div().px(10).py(6).whitespace_normal().text_color(t.dim).child(text);
    return [
      v_flex().rounded(8).border_1().border_color(t.border).children(rows.length ? rows : [say("Only the status, the assignee and what blocks the task")]),
      div().id("pf-search").mt(8).h(32).px(10).flex().items_center().rounded(7).bg(t.raised).border_1().border_color(t.input).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.search).h_full().w_full().text_color(t.foreground)),
      ...(!q ? [] : [v_flex().mt(4).p(4).rounded(8).border_1().border_color(t.input).bg(t.popover).children(
        !this.all ? [say("Asking Jira for its fields…")] : this.allError ? [say(this.allError)] : !found.length ? [say("No such field in this Jira")]
          : found.map((f) => h_flex().id(`pf-add-${f.id}`).h(28).px(8).gap(8).items_center().rounded(6).text_color(used.has(f.id) ? t.dim : t.foreground)
            .when(!used.has(f.id), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { put([...fields, { id: f.id, name: f.name, long: f.long, warn: false }], cx); this.search.set_value(""); }))
            .child(div().min_w(0).truncate().child(f.name)).child(div().flex_none().text_size(11).text_color(t.dim).child(used.has(f.id) ? "already shown" : f.type))))]),
    ];
  }
}
