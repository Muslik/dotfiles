import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { spaces, panes, machines, home, notify, nextCommand, exec, run, readTextFile, writeTextFile, appHome, shared, setShared, props, closeOverlay, openOverlay, theme, checking, window } from "herdr";

// Work / Personal for every space, published for the sidebar and for any mod:
//   shared("contexts.of")     { <spaceId>: "work" | "personal" | … }
//   shared("contexts.why")    { <spaceId>: why it is that context, short }
//   shared("contexts.config") { order, contexts: { id: { label, color } }, fallback }
// A space keeps its section (contexts.json "spaces"): set when it appears — the section you created it
// in, else the one you were in; before anything is known, once by its folder (a folder mark, a git
// remote on a work host, else the fallback). After that only you move it (menu, drag onto a header).
// Sections are yours too: rename, add, delete (not the last), reorder — requests via shared("contexts.ask").

const DEFAULT = {
  contexts: { work: { label: "Work", color: "ansi4" }, personal: { label: "Personal", color: "ansi5" } },
  order: ["work", "personal"],
  work: "work",
  fallback: "personal",
  workHosts: ["bitbucket.twiket.com"],
  marks: {},
};
const RECHECK = 60_000;
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
  { id: "context", label: "Grouped by context", icon: "layers" },
];

const file = () => `${appHome()}/contexts.json`;
const hostOf = (url) => /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)/i.exec(url.trim())?.[1]?.toLowerCase() ?? null;
const within = (folder, root) => folder === root || folder.startsWith(root.endsWith("/") ? root : `${root}/`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// A space works where its terminals are: a terminal's folder in the shown tab first, then any tab.
function folderOf(space) {
  const tabs = [...space.tabs].sort((a, b) => Number(b.active) - Number(a.active)).map((tb) => tb.id);
  for (const tab of tabs) {
    const pane = panes().find((p) => p.tab === tab && p.cwd);
    if (pane) return pane.cwd;
  }
  return space.folder ?? null;
}

class Contexts {
  constructor(cx) {
    this.config = DEFAULT;
    this.text = null;
    this.cache = new Map(); // `${machine}|${folder}` -> { context, why, at }
    this.pending = new Set();
    this.askSeen = shared("contexts.ask")?.at ?? null;
    this.activeContext = null;
    this.activeId = null;
    this.missing = new Map();    // project id -> { at, wasActive }: gone, not brought back yet
    this.restoring = new Map();  // project id -> when space.new was asked for it
    this.restored = new Map();   // space id -> { at, quick }: when it came back, how often it died at once
    this.replaced = new Map();   // closed space's id -> the id that took over
    this.removed = new Set();    // removed for good, maybe still closing
    this.removeLater = null;     // removal confirmed while the space was being brought back
    this.unsaved = false;        // memory is ahead of the file
    this.moving = false;
    this.learning = new Set();   // space ids whose folder is being looked up
    cx.spawn(async (cx) => {
      for (;;) if (await nextCommand() === "remove-project") this.removeProject(cx);
    });
    cx.spawn(async (cx) => {
      await this.readConfig();
      this.adopt(cx);
      this.tick(cx);
    });
    // New spaces and requests are taken quickly, so a new space never shows in the wrong section.
    cx.timer.every(400, (cx) => {
      this.handleAsk(cx);
      this.adopt(cx);
    });
    cx.timer.every(5000, (cx) => {
      if (window()?.visible === false) return;
      this.tick(cx);
    });
    cx.timer.every(30_000, (cx) => cx.spawn(async (cx) => { if (!this.saving && await this.readConfig()) { if (this.unsaved) this.save(cx); else this.publish(); } }));
  }

  async readConfig() {
    const before = this.text;
    const text = await readTextFile(file()).catch(() => null);
    if (this.text !== before) return false;
    if (text === null) {
      const initial = JSON.stringify(DEFAULT, null, 2) + "\n";
      await writeTextFile(file(), initial, null).catch(() => {});
      this.text = initial;
      return false;
    }
    if (text === this.text) return false;
    try {
      const parsed = JSON.parse(text);
      const mine = this.unsaved && { spaces: this.config.spaces, projects: this.config.projects };
      this.config = { ...DEFAULT, ...parsed, contexts: parsed.contexts ?? DEFAULT.contexts, order: parsed.order ?? DEFAULT.order,
        marks: parsed.marks ?? {}, spaces: parsed.spaces ?? null, projects: parsed.projects ?? {}, ...(mine || {}) };
    } catch {
      return false; // half-written by hand: keep what's known until it reads again
    }
    this.text = text;
    return true;
  }

  save(cx) {
    this.dirty = this.unsaved = true;
    if (this.saving) return;
    this.saving = true;
    cx.spawn(async () => {
      while (this.dirty) {
        this.dirty = false;
        try {
          await this.writeConfig();
          this.unsaved = this.dirty;
        } catch {
          if (await this.readConfig()) this.dirty = true;
        }
      }
      this.saving = false;
      this.publish();
    });
  }

  async writeConfig() {
    const next = JSON.stringify(this.config, null, 2) + "\n";
    await writeTextFile(file(), next, this.text);
    this.text = next;
  }

  workHosts() {
    const bb = hostOf(shared("bitbucket-pr.config")?.server ?? "");
    return new Set([...(this.config.workHosts ?? []), ...(bb ? [bb] : [])].map((h) => h.toLowerCase()));
  }

  markFor(folder) {
    const keys = Object.keys(this.config.marks).filter((k) => within(folder, k)).sort((a, b) => b.length - a.length);
    return keys.length ? { key: keys[0], context: this.config.marks[keys[0]] } : null;
  }

  async classify(folder, machine) {
    const mark = this.markFor(folder);
    if (mark) return { context: mark.context, why: "marked" };
    const r = await exec("git", ["remote", "get-url", "origin"], { cwd: folder, on: machine }).catch(() => null);
    if (!r || r.code !== 0) {
      const inside = await exec("git", ["rev-parse", "--is-inside-work-tree"], { cwd: folder, on: machine }).catch(() => null);
      return { context: this.config.fallback, why: inside?.code === 0 ? "git, no remote" : "no git" };
    }
    const host = hostOf(r.stdout);
    return { context: host && this.workHosts().has(host) ? this.config.work : this.config.fallback, why: host ?? "remote" };
  }

  valid(context) {
    return this.config.order.includes(context) ? context : this.config.order[0];
  }

  // A space keeps the section it first got. The first run keeps today's sections; after that a new
  // space goes where it was asked for ("+" on a section), else where you were when it appeared.
  adopt(cx) {
    if (this.text === null) return;
    if (machines().find((m) => m.name === null)?.layout !== "ready") {
      this.missing.clear();
      this.restoring.clear();
      return;
    }
    const live = spaces();
    this.config.projects ??= {};
    if (!this.config.spaces) {
      const was = shared("contexts.of") ?? {};
      this.config.spaces = Object.fromEntries(live.filter((s) => was[s.id]).map((s) => [s.id, this.valid(was[s.id])]));
      this.save(cx);
    }
    const map = this.config.spaces;
    let changed = false;
    const create = shared("contexts.create");
    for (const s of live) {
      if (map[s.id] || this.removed.has(s.id)) continue;
      const back = this.recordOf(s, live);
      if (back) this.takeOver(back, s.id, cx);
      else if (create && Date.now() - create.at < 15_000) { map[s.id] = this.valid(create.context); setShared("contexts.create", null); }
      else if (this.activeContext) map[s.id] = this.activeContext;
      else continue; // no section known yet: the folder decides, once (tick)
      changed = true;
    }
    for (const id of Object.keys(map)) {
      if (live.some((s) => s.id === id) || this.config.projects[id] || id.includes("/")) continue;
      delete map[id];
      changed = true;
    }
    if (this.keepProjects(live)) changed = true;
    for (const s of live) this.learnFolder(s, cx);
    const active = live.find((s) => s.active);
    this.activeId = active?.id ?? null;
    if (active && map[active.id]) this.activeContext = map[active.id];
    if (changed) this.save(cx);
    this.publish();
  }

  // A space on this computer is a project: closing or moving away its last tab brings it back with one
  // terminal in its folder, under the same name, section, icon and place. "Remove project" ends it.
  keepProjects(live) {
    const now = Date.now(), projects = this.config.projects;
    let changed = false;
    live.filter((s) => !s.machine).forEach((s, i) => {
      const p = projects[s.id];
      if (p && (p.name !== s.name || p.index !== i + 1)) { Object.assign(p, { name: s.name, index: i + 1 }); changed = true; }
    });
    for (const [id, p] of Object.entries(projects)) {
      if (live.some((s) => s.id === id)) { this.missing.delete(id); continue; }
      const gone = this.missing.get(id);
      if (!gone) { this.missing.set(id, { at: now, wasActive: this.activeId === id && !this.moving }); continue; }
      if (now - gone.at < 800) continue;
      // A second space of a project that is still open was only a copy: closing it is meant.
      if (live.some((s) => !s.machine && projects[s.id]?.folder === p.folder)) { this.forget(id); this.moveLook(id, null); changed = true; continue; }
      const asked = this.restoring.get(id), last = this.restored.get(id);
      const quick = last && gone.at - last.at < 2000 ? last.quick + 1 : 0;
      if (asked ? now - asked > 15_000 : quick >= 3) {
        this.forget(id);
        changed = true;
        notify({ title: `Couldn't keep ${p.name} open`, body: `Its terminal doesn't start in ${p.folder}.`, level: "warning" });
      } else if (!asked) {
        this.restoring.set(id, now);
        this.restored.set(id, { at: 0, quick });
        run("space.new", { name: p.name, folder: p.folder, machine: "", focus: gone.wasActive });
      }
    }
    return changed;
  }

  forget(id) {
    delete this.config.projects[id];
    delete this.config.spaces[id];
    this.missing.delete(id);
    this.restoring.delete(id);
    this.restored.delete(id);
  }

  // The closed project a new space stands for. From the saved records, so a reload of this mod in the
  // middle of bringing one back doesn't make two.
  recordOf(space, live) {
    if (space.machine || !space.named) return null;
    return Object.entries(this.config.projects).find(([id, p]) =>
      p.name === space.name && p.folder === space.folder && !live.some((s) => s.id === id))?.[0] ?? null;
  }

  // What was kept under the closed space's id goes to the one that replaced it.
  takeOver(from, id, cx) {
    const project = this.config.projects[from], section = this.config.spaces[from];
    const quick = this.restored.get(from)?.quick ?? 0;
    this.forget(from);
    this.config.projects[id] = project;
    this.config.spaces[id] = this.valid(section);
    this.moveLook(from, id);
    this.restored.set(id, { at: Date.now(), quick });
    this.replaced.set(from, id);
    if (this.removeLater === from) return this.endProject(id, cx);
    run("space.move", { id, index: project.index });
  }

  // Icon, color and fold are kept by space id: hand them to another id, or drop them (to: null).
  moveLook(from, to) {
    for (const key of ["space.icons", "space.colors", "worktrees.folded"]) {
      const { [from]: value, ...rest } = shared(key) ?? {};
      if (value !== undefined) setShared(key, to ? { ...rest, [to]: value } : rest);
    }
  }

  removeProject(cx) {
    let id = shared("contexts.removing");
    setShared("contexts.removing", null);
    while (this.replaced.has(id)) id = this.replaced.get(id);
    if (!id) return;
    if (this.restoring.has(id)) this.removeLater = id;
    else this.endProject(id, cx);
  }

  endProject(id, cx) {
    this.removeLater = null;
    this.removed.add(id);
    this.forget(id);
    this.moveLook(id, null);
    this.save(cx);
    if (spaces().some((s) => s.id === id)) run("space.close", { id, confirmed: true });
  }

  // A project's folder: the repository its first terminal is in (its main checkout), else that folder.
  // Taken once; a space that started at home waits until it's somewhere.
  learnFolder(space, cx) {
    const known = this.config.projects?.[space.id];
    if (!this.config.spaces?.[space.id] || space.machine || (known && known.folder !== home())) return;
    const cwd = folderOf(space);
    if (!cwd || cwd === known?.folder || this.learning.has(space.id)) return;
    this.learning.add(space.id);
    cx.spawn(async (cx) => {
      const r = await exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd }).catch(() => null);
      const common = r?.code === 0 ? r.stdout.trim() : "";
      const folder = common.endsWith("/.git") ? common.slice(0, -5) : cwd;
      this.learning.delete(space.id);
      const index = spaces().filter((s) => !s.machine).findIndex((s) => s.id === space.id) + 1;
      if (!index || this.removed.has(space.id)) return;
      this.config.projects[space.id] = { name: space.name, folder, index };
      this.save(cx);
    });
  }

  moveTab({ tab, space }, cx) {
    const terms = panes().filter((p) => p.tab === tab && p.terminal).map((p) => p.terminal);
    if (!terms.length || !spaces().some((s) => s.id === space)) return;
    const pause = (s) => exec("sleep", [String(s)]).catch(() => {});
    this.moving = true;
    cx.spawn(async () => {
      for (const terminal of terms) run("terminal.park", { terminal });
      await pause(0.5);
      run("space.select", { id: space });
      await pause(0.2);
      for (const [i, terminal] of terms.entries()) {
        run("terminal.keep", { terminal, place: i ? "right" : "tab" });
        await pause(0.4);
      }
      this.moving = false;
    });
  }

  // Spaces with no section yet (before anything was open): decided once by their folder.
  tick(cx) {
    const map = this.config.spaces ?? {};
    for (const space of spaces()) {
      if (map[space.id] || this.removed.has(space.id)) continue;
      const folder = folderOf(space);
      if (!folder) continue;
      const key = `${space.machine ?? ""}|${folder}`;
      if (this.pending.has(key)) continue;
      this.pending.add(key);
      cx.spawn(async (cx) => {
        try {
          const hit = await this.classify(folder, space.machine ?? null);
          if (this.config.spaces && !this.config.spaces[space.id]) {
            this.config.spaces[space.id] = this.valid(hit.context);
            this.save(cx);
          }
        } catch {}
        this.pending.delete(key);
      });
    }
  }

  publish() {
    const map = this.config.spaces ?? {};
    const of = Object.fromEntries(spaces().filter((s) => map[s.id]).map((s) => [s.id, map[s.id]]));
    const why = Object.fromEntries(Object.keys(of).map((id) => [id, "set"]));
    const config = { order: this.config.order, contexts: this.config.contexts, fallback: this.config.fallback };
    if (!same(shared("contexts.of"), of)) setShared("contexts.of", of);
    if (!same(shared("contexts.why"), why)) setShared("contexts.why", why);
    if (!same(shared("contexts.config"), config)) setShared("contexts.config", config);
  }

  // Requests from the sidebar and menus: shared("contexts.ask") = { op, …, at }.
  //   move { space, context } · rename { context, label } · add { label } · delete { context } · shift { context, by }
  //   move-tab { tab, space }: the tab's terminals leave their panes and come back as a tab of that space
  handleAsk(cx) {
    const ask = shared("contexts.ask");
    if (!ask || ask.at === this.askSeen || this.text === null) return;
    this.askSeen = ask.at;
    if (ask.op === "move-tab") return this.moveTab(ask, cx);
    const c = this.config;
    c.spaces ??= {};
    if (ask.op === "move" && c.order.includes(ask.context)) c.spaces[ask.space] = ask.context;
    else if (ask.op === "rename" && c.contexts[ask.context] && ask.label?.trim()) c.contexts = { ...c.contexts, [ask.context]: { ...c.contexts[ask.context], label: ask.label.trim() } };
    else if (ask.op === "add" && ask.label?.trim()) {
      const id = `ctx-${Date.now().toString(36)}`;
      const colors = ["ansi2", "ansi3", "ansi6", "ansi1", "ansi4", "ansi5"];
      c.contexts = { ...c.contexts, [id]: { label: ask.label.trim(), color: colors[c.order.length % colors.length] } };
      c.order = [...c.order, id];
    } else if (ask.op === "delete" && c.order.length > 1 && c.order.includes(ask.context)) {
      c.order = c.order.filter((x) => x !== ask.context);
      const { [ask.context]: _gone, ...rest } = c.contexts;
      c.contexts = rest;
      for (const [id, ctx] of Object.entries(c.spaces)) if (ctx === ask.context) c.spaces[id] = c.order[0];
      if (c.fallback === ask.context) c.fallback = c.order[0];
      if (c.work === ask.context) c.work = c.order[0];
    } else if (ask.op === "shift" && c.order.includes(ask.context)) {
      const order = [...c.order], i = order.indexOf(ask.context), j = i + (ask.by ?? 0);
      if (j >= 0 && j < order.length) { [order[i], order[j]] = [order[j], order[i]]; c.order = order; }
    } else return;
    this.save(cx);
  }
}

export default class ContextsMod extends View {
  init(_props, cx) {
    this.sortMenu = props()?.sortMenu === true;
    this.sectionMenu = props()?.sectionMenu ?? null;
    if ("sectionEdit" in (props() ?? {})) {
      this.sectionEdit = props().sectionEdit;
      const label = this.sectionEdit ? shared("contexts.config")?.contexts?.[this.sectionEdit]?.label ?? "" : "";
      this.nameInput = InputState.new({ value: label, placeholder: "Section name" });
      this.nameInput.on("submit", () => this.saveName());
      this.handle = cx.focus_handle();
      if (!checking()) { this.handle.focus(); this.nameInput.focus(); }
    }
    if (props()?.headless && !checking()) this.contexts = new Contexts(cx);
  }

  ask(op) {
    setShared("contexts.ask", { ...op, at: Date.now() });
  }

  saveName() {
    const label = this.nameInput.value().trim();
    if (!label) return;
    this.ask(this.sectionEdit ? { op: "rename", context: this.sectionEdit, label } : { op: "add", label });
    closeOverlay(props()?.overlay);
  }

  render(cx) {
    const t = theme();
    if (this.sectionMenu) {
      const cfg = shared("contexts.config") ?? { order: [], contexts: {} };
      const id = this.sectionMenu, i = cfg.order.indexOf(id), close = () => closeOverlay(props()?.overlay);
      const edit = (value) => { close(); openOverlay({ mod: "contexts", kind: "dialog", width: 360, height: 150, props: { sectionEdit: value } }); };
      const items = [
        ["Rename…", "square-pen", () => edit(id), true],
        ["Add section…", "plus", () => edit(null), true],
        ["Move up", "chevron-left", () => { close(); this.ask({ op: "shift", context: id, by: -1 }); }, i > 0],
        ["Move down", "chevron-right", () => { close(); this.ask({ op: "shift", context: id, by: 1 }); }, i >= 0 && i < cfg.order.length - 1],
        ["Delete", "x", () => { close(); this.ask({ op: "delete", context: id }); }, cfg.order.length > 1],
      ];
      return v_flex().id("ctx-menu").w_full().p(5).bg(t.popover).text_size(12.8).children(items.map(([label, icon, act, on], n) =>
        h_flex().id(`ctx-mi-${n}`).h(31).px(8).gap(9).items_center().rounded(7)
          .text_color(on ? (label === "Delete" ? t.ansi1 : t.foreground) : t.dim)
          .when(on, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click(() => act()))
          .child(svg(`mods/workspace-chrome/${icon}.svg`).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().child(label === "Delete" && !on ? "Delete (the last section stays)" : label))));
    }
    if (this.nameInput) {
      return v_flex().id("ctx-edit").size_full().p(16).gap(12).bg(t.popover).text_color(t.foreground).text_size(12.5).track_focus(this.handle)
        .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); closeOverlay(props()?.overlay); } })
        .child(div().text_size(14).font_semibold().child(this.sectionEdit ? "Rename section" : "New section"))
        .child(div().id("ctx-name").h(32).px(10).flex().items_center().rounded(7).border_1().border_color(t.input).bg(t.raised).cursor_text()
          .child(Input.new(this.nameInput).w_full().text_color(t.foreground)))
        .child(h_flex().gap(8).justify_end()
          .child(div().id("ctx-cancel").px(11).h(28).flex().items_center().rounded(7).cursor_pointer().text_color(t.muted).hover((st) => st.text_color(t.foreground))
            .on_click(() => closeOverlay(props()?.overlay)).child("Cancel"))
          .child(div().id("ctx-save").px(11).h(28).flex().items_center().rounded(7).cursor_pointer().bg(t.solid).text_color(t.solid_foreground).font_medium()
            .on_click(() => this.saveName()).child(this.sectionEdit ? "Rename" : "Add")));
    }
    if (!this.sortMenu) return div();
    // The agents list's grouping menu, with "Grouped by context" next to the shipped two.
    const current = shared("agents.sort") ?? "priority";
    return v_flex().id("contexts-sort").w_full().p(5).bg(t.popover).text_size(12.8).children(SORTS.map((s) =>
      h_flex().id(`sort-${s.id}`).h(30).px(8).gap(9).items_center().rounded(7).cursor_pointer()
        .text_color(t.foreground).hover((st) => st.bg(t.hover))
        .on_click(() => { setShared("agents.sort", s.id); closeOverlay(props()?.overlay); })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(current === s.id, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(13).text_color(t.accent)))));
  }
}
