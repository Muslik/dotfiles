import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, theme, keys, terminals, spaces, panes, agents, exec, shared, setShared, notify, checking } from "herdr";
import { moveMenu, moveTabMenu, tabPlaces } from "./lib/worktrees/worktrees-entry.js";
import { config } from "./lib/panels/panels.js";
import { runCommand } from "./lib/panels/keymap.js";

// The right-click menus of a terminal (layout root "terminal_menu") and of a tab. Props: { tab: "pane" | "tab", target, overlay }.
// An item: { label, icon?, hint?, danger?, disabled?, separated?, items? (a page of its own), run(cx), twice? (asks by a second click) }.

const EDITORS = ["Cursor", "Visual Studio Code", "Zed", "PhpStorm", "WebStorm", "IntelliJ IDEA", "Sublime Text"];
export const TAB_COLORS = ["ansi4", "ansi5", "ansi1", "ansi3", "ansi2", "ansi6"];
const CHROME = new Set(["plus", "x", "layers", "git-branch", "square-pen", "terminal", "square", "panel-right", "panel-bottom", "chevron-right"]);
const glyph = (name) => `mods/${CHROME.has(name) ? "workspace-chrome" : "ctx-menu/icons"}/${name}.svg`;

// The key bound to an action, as macOS writes it.
function hint(action) {
  const found = ["layout:my-main", "terminal", "global"].flatMap((s) => keys().filter((k) => k.section === s)).find((k) => k.action === action)?.keys;
  if (!found) return "";
  const parts = found.split("-"), key = parts.pop() || "-";
  return ["ctrl", "alt", "shift", "cmd"].filter((m) => parts.includes(m)).map((m) => ({ ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘" })[m]).join("") + (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1));
}

const hc = (...args) => exec("hc", args).then((r) => { if (r.code !== 0) throw new Error(r.stderr.trim()); })
  .catch((e) => notify({ title: "Couldn't reach the terminal", body: String(e?.message ?? e), level: "error" }));

export default class CtxMenu extends View {
  init(_props, cx) {
    this.at = -1;
    this.page = null;
    this.armed = null;
    this.apps = [];
    this.handle = cx.focus_handle();
    if (checking()) return;
    this.handle.focus();
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", 'for a in "$@"; do [ -d "/Applications/$a.app" ] && echo "$a"; done; exit 0', "sh", ...EDITORS]).catch(() => null);
      this.apps = (r?.stdout ?? "").split("\n").filter(Boolean);
      cx.notify();
    });
  }

  openIn(path) {
    const go = (args) => () => exec("open", args).then((r) => { if (r.code !== 0) notify({ title: "Couldn't open it", body: r.stderr.trim(), level: "error" }); });
    return { label: "Open folder in", icon: "folder-open", items: [{ label: "Finder", icon: "folder-open", run: go([path]) }, ...this.apps.map((a) => ({ label: a, icon: "external", run: go(["-a", a, path]) }))] };
  }

  pane({ pane, terminal }) {
    const term = terminals().find((x) => x.address === terminal), p = panes().find((x) => x.pane === pane), local = terminal && !terminal.includes("/");
    const focus = () => p && run("pane.focus", { pane }), shell = p?.program?.shell && !p.app, space = spaces().find((s) => s.tabs.some((tb) => tb.id === p?.tab));
    const others = agents().filter((a) => a.space === space?.id && a.pane !== pane && a.status !== "blocked");
    const toProgram = term?.labels?.["herdr.right-click"] === "program", selected = Boolean(term?.selection);
    // Pasted into the agent's prompt, not sent: the question to go with it is the person's.
    // The always present `panels` mod does it: this menu's own tasks end with it.
    const toAgent = (a) => () => setShared("panels.toAgent", { from: pane, to: { space: a.space, tab: a.tab, pane: a.pane } });
    return [
      { label: "Copy", icon: "copy", hint: hint("terminal.copy"), disabled: !selected, run: () => { focus(); run("terminal.copy"); } },
      { label: "Paste", icon: "clipboard", hint: hint("terminal.paste"), run: () => { focus(); run("terminal.paste"); } },
      { label: "Select all", icon: "select-all", hint: hint("terminal.select_all"), run: () => run("terminal.select_all", { terminal }) },
      { label: "Find…", icon: "find", hint: hint("terminal.search"), run: () => { focus(); run("terminal.search"); } },
      ...(others.length ? [{ label: "Selection to agent", icon: "to-agent", disabled: !selected, ...(others.length === 1 ? { run: toAgent(others[0]) }
        : { items: others.map((a) => ({ label: a.title || a.program?.name || a.address, icon: "to-agent", run: toAgent(a) })) }) }] : []),
      ...(p && config().commands?.length ? [{ label: "Quick commands", icon: "play", items: config().commands.map((c) => ({ label: c.name || c.command, hint: c.name ? c.command : "", icon: "play", run: () => runCommand(c.command, pane) })) }] : []),
      ...(p ? [
        { label: "Split right", icon: "panel-right", hint: hint("pane.split:right"), separated: true, run: () => run("pane.split", { direction: "right", pane }) },
        { label: "Split down", icon: "panel-bottom", hint: hint("pane.split:down"), run: () => run("pane.split", { direction: "down", pane }) },
        { label: p.zoomed ? "Unzoom" : "Zoom", icon: "zoom", hint: hint("pane.zoom"), disabled: panes().filter((x) => x.tab === p.tab).length < 2, run: () => run("pane.zoom", { pane }) },
        { label: "Set title…", icon: "square-pen", separated: true, run: () => run("pane.rename", { pane }) },
      ] : []),
      ...(p?.cwd ? [{ label: "Copy path", icon: "copy", run: (cx) => cx.write_to_clipboard(p.cwd) }] : []),
      ...(p?.branch ? [{ label: "Copy branch name", icon: "copy", run: (cx) => cx.write_to_clipboard(p.branch) }] : []),
      { label: "Copy terminal ID", icon: "copy", run: (cx) => cx.write_to_clipboard(terminal) },
      ...(p?.cwd && local ? [this.openIn(p.cwd)] : []),
      ...(shell ? [{ label: "Clear screen", icon: "eraser", separated: true, hint: "⌃L", run: () => hc("keys", terminal, "ctrl+l") },
        { label: "Reset terminal", icon: "reset", run: () => hc("keys", terminal, "ctrl+u").then(() => hc("send", terminal, "reset")) }] : []),
      ...(term ? [{ label: toProgram ? "Right-click opens this menu" : "Right-click goes to the program", icon: "pointer", separated: !shell, run: () => run("terminal.right_click", { terminal, to: toProgram ? "menu" : "program" }) }] : []),
      ...(p ? [{ label: "Close pane", icon: "x", hint: hint("pane.close"), danger: true, separated: true, run: () => run("pane.close", { pane }) }] : []),
    ];
  }

  tab({ id }) {
    const space = spaces().find((s) => s.tabs.some((tb) => tb.id === id)), places = tabPlaces(space);
    // The tabs shown beside this one: those of its worktree.
    const row = (space?.tabs ?? []).filter((tb) => !places || places.home.get(tb.id) === places.home.get(id)), at = row.findIndex((tb) => tb.id === id);
    const all = panes(), here = all.filter((p) => p.tab === id && p.terminal), p = here.find((x) => x.focused) ?? here[0];
    const close = (label, list) => {
      const busy = agents().filter((a) => list.some((tb) => tb.id === a.tab)).length;
      return { label, disabled: !list.length, twice: `Close ${list.length} tab${list.length > 1 ? "s" : ""}${busy ? `, ${busy} agent${busy > 1 ? "s" : ""}` : ""}?`,
        run: () => { for (const tb of list) run("tab.close", { id: tb.id, confirmed: true }); } };
    };
    const order = (by) => space.tabs.findIndex((tb) => tb.id === row[at + by]?.id) + 1;
    return [
      { label: "Rename…", icon: "square-pen", hint: hint("tab.rename"), run: () => run("tab.rename", { id }) },
      ...(p ? [{ label: "Split", icon: "panel-right", items: [["right", "Right"], ["down", "Down"]].map(([direction, label]) =>
        ({ label, icon: direction === "down" ? "panel-bottom" : "panel-right", run: () => { run("tab.select", { id }); run("pane.split", { direction, pane: p.pane }); } })) }] : []),
      ...(p?.cwd ? [{ label: "Duplicate", icon: "copy", run: () => run("tab.new", { space: space.id, folder: p.cwd }) }] : []),
      { label: "Move left", icon: "left", separated: true, disabled: at <= 0, run: () => run("tab.move", { id, index: order(-1) }) },
      { label: "Move right", icon: "right", disabled: at < 0 || at >= row.length - 1, run: () => run("tab.move", { id, index: order(1) }) },
      ...(p?.branch ? [{ label: "Move to worktree…", icon: "git-branch", run: () => moveMenu(p.pane) }] : []),
      { label: "Move to space…", icon: "layers", run: () => moveTabMenu(id) },
      ...(p?.cwd ? [{ label: "Copy path", icon: "copy", separated: true, run: (cx) => cx.write_to_clipboard(p.cwd) }] : []),
      ...(p?.cwd && !space.machine ? [this.openIn(p.cwd)] : []),
      { colors: id, separated: true },
      { label: "Close", icon: "x", hint: hint("tab.close"), separated: true, run: () => run("tab.close", { id }) },
      close("Close others", row.filter((tb) => tb.id !== id)),
      close("Close to the right", row.slice(at + 1)),
    ];
  }

  items() {
    if (this.page) return this.page.items;
    const p = props() ?? {};
    return p.tab === "tab" ? this.tab(p.target ?? {}) : p.tab === "pane" ? this.pane(p.target ?? {}) : [];
  }

  choose(it, n, cx) {
    if (!it || it.disabled || it.colors) return;
    if (it.items) { this.page = it; this.at = 0; return cx.notify(); }
    if (it.twice && this.armed !== n) { this.armed = n; return cx.notify(); }
    closeOverlay(props()?.overlay);
    it.run(cx);
  }

  key(e, cx) {
    const items = this.items(), step = e.key === "down" ? 1 : e.key === "up" ? -1 : 0;
    if (step) for (let i = 0; i < items.length; i++) { this.at = (this.at + step + items.length) % items.length; if (!items[this.at].disabled && !items[this.at].colors) break; }
    else if (e.key === "left" && this.page) { this.page = null; this.at = -1; }
    else if (e.key === "escape") closeOverlay(props()?.overlay);
    else if (e.key === "enter" || (e.key === "right" && items[this.at]?.items)) this.choose(items[this.at], this.at, cx);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  colors(t, id) {
    const now = shared("tabs.color") ?? {};
    const pick = (color) => (_e, cx) => {
      const known = new Set(spaces().flatMap((s) => s.tabs.map((tb) => tb.id))), next = Object.fromEntries(Object.entries(now).filter(([k]) => known.has(k) && k !== id));
      setShared("tabs.color", color ? { ...next, [id]: color } : next);
      closeOverlay(props()?.overlay);
      cx.stop_propagation();
    };
    return h_flex().h(30).px(8).gap(9).items_center()
      .child(div().id("cm-c-none").size(15).rounded(8).border_1().border_color(now[id] ? t.dim : t.foreground).cursor_pointer().tooltip("No color").on_click(pick(null)))
      .children(TAB_COLORS.map((c) => div().id(`cm-c-${c}`).size(15).rounded(8).bg(t[c]).cursor_pointer().hover((s) => s.opacity(0.8))
        .when(now[id] === c, (el) => el.border_2().border_color(t.foreground)).on_click(pick(c))));
  }

  render() {
    const t = theme(), items = this.items();
    return v_flex().id("cm").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx)).w_full().p(6).bg(t.popover).text_size(12.5)
      .when(Boolean(this.page), (el) => el.child(h_flex().id("cm-back").h(26).px(8).gap(5).items_center().text_size(11).font_semibold().text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.page = null; this.at = -1; cx.notify(); }).child(svg("mods/workspace-chrome/chevron-left.svg").size(11)).child(this.page?.label ?? "")))
      .children(items.map((it, n) => v_flex()
        .when(Boolean(it.separated) && n > 0, (el) => el.child(div().mx(8).my(4).h(1).bg(t.border)))
        .child(it.colors ? this.colors(t, it.colors) : h_flex().id(`cm-${this.page ? "p" : ""}${n}`).h(27).px(8).gap(10).items_center().rounded(6)
          .text_color(it.disabled ? t.dim : it.danger || this.armed === n ? t.ansi1 : t.foreground).when(n === this.at, (el) => el.bg(t.selected))
          .when(!it.disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.choose(it, n, cx)))
          .child(it.icon ? svg(glyph(it.icon)).size(14).flex_none().text_color(it.danger ? t.ansi1 : it.disabled ? t.dim : t.muted) : div().w(14).flex_none())
          .child(div().flex_1().min_w(0).truncate().child(this.armed === n ? it.twice : it.label))
          .when(Boolean(it.hint), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(it.hint)))
          .when(Boolean(it.items), (el) => el.child(svg(glyph("chevron-right")).size(12).flex_none().text_color(t.dim))))));
  }
}
