import { View, div } from "gpui-kit";
import { run, props, closeOverlay, keys, terminals, spaces, panes, agents, exec, notify, checking } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { moveMenu, moveTabMenu, tabPlaces } from "./lib/worktrees/worktrees-entry.js";
import { config } from "./lib/panels/panels.js";
import { runCommand } from "./lib/panels/keymap.js";
import { menuState, menuView } from "./lib/ui/menu.js";
import { withKit } from "./lib/ui/popover.js";

// The right-click menus of a terminal (layout root "terminal_menu") and of a tab. Props: { tab: "pane" | "tab", target, overlay }.
// Items are the kit's menu items (lib/ui/menu.js).

const EDITORS = ["Cursor", "Visual Studio Code", "Zed", "PhpStorm", "WebStorm", "IntelliJ IDEA", "Sublime Text"];
export const TAB_COLORS = ["ansi4", "ansi5", "ansi1", "ansi3", "ansi2", "ansi6"];
const COLOR_NAMES = { ansi4: "Blue", ansi5: "Magenta", ansi1: "Red", ansi3: "Yellow", ansi2: "Green", ansi6: "Cyan" };

// The key bound to an action, as macOS writes it.
function hint(action) {
  const found = ["layout:my-main", "terminal", "global"].flatMap((s) => keys().filter((k) => k.section === s)).find((k) => k.action === action)?.keys;
  if (!found) return "";
  const parts = found.split("-"), key = parts.pop() || "-";
  return ["ctrl", "alt", "shift", "cmd"].filter((m) => parts.includes(m)).map((m) => ({ ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘" })[m]).join("") + (key.length === 1 ? key.toUpperCase() : key[0].toUpperCase() + key.slice(1));
}

const hc = (...args) => exec("hc", args).then((r) => { if (r.code !== 0) throw new Error(r.stderr.trim()); })
  .catch((e) => notify({ title: "Couldn't reach the terminal", body: String(e?.message ?? e), level: "error" }));

const colorOf = (id) => (shared("tabs.color") ?? {})[id];

function setColor(id, color) {
  const now = shared("tabs.color") ?? {};
  const known = new Set(spaces().flatMap((s) => s.tabs.map((tb) => tb.id))), next = Object.fromEntries(Object.entries(now).filter(([k]) => known.has(k) && k !== id));
  setShared("tabs.color", color ? { ...next, [id]: color } : next);
}

export default withKit("ctx-menu", class CtxMenu extends View {
  init(_props, cx) {
    this.apps = [];
    this.focus = cx.focus_handle();
    if (checking()) return;
    this.focus.focus();
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", 'for a in "$@"; do [ -d "/Applications/$a.app" ] && echo "$a"; done; exit 0', "sh", ...EDITORS]).catch(() => null);
      this.apps = (r?.stdout ?? "").split("\n").filter(Boolean);
      cx.notify();
    });
  }

  openIn(path) {
    const go = (args) => () => exec("open", args).then((r) => { if (r.code !== 0) notify({ title: "Couldn't open it", body: r.stderr.trim(), level: "error" }); });
    return { label: "Open folder in", icon: "folder-open", items: [{ label: "Finder", icon: "folder-open", onSelect: go([path]) }, ...this.apps.map((a) => ({ label: a, icon: "external-link", onSelect: go(["-a", a, path]) }))] };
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
      { label: "Copy", icon: "copy", hint: hint("terminal.copy"), disabled: !selected, onSelect: () => { focus(); run("terminal.copy"); } },
      { label: "Paste", icon: "clipboard", hint: hint("terminal.paste"), onSelect: () => { focus(); run("terminal.paste"); } },
      { label: "Select all", icon: "text-select", hint: hint("terminal.select_all"), onSelect: () => run("terminal.select_all", { terminal }) },
      { label: "Find…", icon: "search", hint: hint("terminal.search"), onSelect: () => { focus(); run("terminal.search"); } },
      ...(others.length ? [{ label: "Selection to agent", icon: "send", disabled: !selected, ...(others.length === 1 ? { onSelect: toAgent(others[0]) }
        : { items: others.map((a) => ({ label: a.title || a.program?.name || a.address, icon: "send", onSelect: toAgent(a) })) }) }] : []),
      ...(p && config().commands?.length ? [{ label: "Quick commands", icon: "play", items: config().commands.map((c) => ({ label: c.name || c.command, hint: c.name ? c.command : "", icon: "play", onSelect: () => runCommand(c.command, pane) })) }] : []),
      ...(p ? [
        { label: "Split right", icon: "panel-right", hint: hint("pane.split:right"), separated: true, onSelect: () => run("pane.split", { direction: "right", pane }) },
        { label: "Split down", icon: "panel-bottom", hint: hint("pane.split:down"), onSelect: () => run("pane.split", { direction: "down", pane }) },
        { label: p.zoomed ? "Unzoom" : "Zoom", icon: "zoom-in", hint: hint("pane.zoom"), disabled: panes().filter((x) => x.tab === p.tab).length < 2, onSelect: () => run("pane.zoom", { pane }) },
        { label: "Set title…", icon: "square-pen", separated: true, onSelect: () => run("pane.rename", { pane }) },
      ] : []),
      ...(p?.cwd ? [{ label: "Copy path", icon: "copy", onSelect: (cx) => cx.write_to_clipboard(p.cwd) }] : []),
      ...(p?.branch ? [{ label: "Copy branch name", icon: "copy", onSelect: (cx) => cx.write_to_clipboard(p.branch) }] : []),
      { label: "Copy terminal ID", icon: "copy", onSelect: (cx) => cx.write_to_clipboard(terminal) },
      ...(p?.cwd && local ? [this.openIn(p.cwd)] : []),
      ...(shell ? [{ label: "Clear screen", icon: "eraser", separated: true, hint: "⌃L", onSelect: () => hc("keys", terminal, "ctrl+l") },
        { label: "Reset terminal", icon: "rotate-ccw", onSelect: () => hc("keys", terminal, "ctrl+u").then(() => hc("send", terminal, "reset")) }] : []),
      ...(term ? [{ label: toProgram ? "Right-click opens this menu" : "Right-click goes to the program", icon: "mouse-pointer-2", separated: !shell, onSelect: () => run("terminal.right_click", { terminal, to: toProgram ? "menu" : "program" }) }] : []),
      ...(p ? [{ label: "Close pane", icon: "x", hint: hint("pane.close"), danger: true, separated: true, onSelect: () => run("pane.close", { pane }) }] : []),
    ];
  }

  tab({ id }) {
    const space = spaces().find((s) => s.tabs.some((tb) => tb.id === id)), places = tabPlaces(space);
    // The tabs shown beside this one: those of its worktree.
    const row = (space?.tabs ?? []).filter((tb) => !places || places.home.get(tb.id) === places.home.get(id)), at = row.findIndex((tb) => tb.id === id);
    const all = panes(), here = all.filter((p) => p.tab === id && p.terminal), p = here.find((x) => x.focused) ?? here[0];
    const close = (label, list) => {
      const busy = agents().filter((a) => list.some((tb) => tb.id === a.tab)).length;
      return { label, disabled: !list.length, confirm: `Close ${list.length} tab${list.length > 1 ? "s" : ""}${busy ? `, ${busy} agent${busy > 1 ? "s" : ""}` : ""}?`,
        onSelect: () => { for (const tb of list) run("tab.close", { id: tb.id, confirmed: true }); } };
    };
    const order = (by) => space.tabs.findIndex((tb) => tb.id === row[at + by]?.id) + 1;
    return [
      { label: "Rename…", icon: "square-pen", hint: hint("tab.rename"), onSelect: () => run("tab.rename", { id }) },
      ...(p ? [{ label: "Split", icon: "panel-right", items: [["right", "Right"], ["down", "Down"]].map(([direction, label]) =>
        ({ label, icon: direction === "down" ? "panel-bottom" : "panel-right", onSelect: () => { run("tab.select", { id }); run("pane.split", { direction, pane: p.pane }); } })) }] : []),
      ...(p?.cwd ? [{ label: "Duplicate", icon: "copy", onSelect: () => run("tab.new", { space: space.id, folder: p.cwd }) }] : []),
      { label: "Move left", icon: "arrow-left", separated: true, disabled: at <= 0, onSelect: () => run("tab.move", { id, index: order(-1) }) },
      { label: "Move right", icon: "arrow-right", disabled: at < 0 || at >= row.length - 1, onSelect: () => run("tab.move", { id, index: order(1) }) },
      ...(p?.branch ? [{ label: "Move to worktree…", icon: "git-branch", onSelect: () => moveMenu(p.pane) }] : []),
      { label: "Move to space…", icon: "layers", onSelect: () => moveTabMenu(id) },
      ...(p?.cwd ? [{ label: "Copy path", icon: "copy", separated: true, onSelect: (cx) => cx.write_to_clipboard(p.cwd) }] : []),
      ...(p?.cwd && !space.machine ? [this.openIn(p.cwd)] : []),
      { label: "Color", icon: "layers", separated: true, items: [
        { label: "No color", checked: !colorOf(id), onSelect: () => setColor(id, null) },
        ...TAB_COLORS.map((c) => ({ label: COLOR_NAMES[c], checked: colorOf(id) === c, onSelect: () => setColor(id, c) })),
      ] },
      { label: "Close", icon: "x", hint: hint("tab.close"), separated: true, onSelect: () => run("tab.close", { id }) },
      close("Close others", row.filter((tb) => tb.id !== id)),
      close("Close to the right", row.slice(at + 1)),
    ];
  }

  items() {
    const p = props() ?? {};
    return p.tab === "tab" ? this.tab(p.target ?? {}) : p.tab === "pane" ? this.pane(p.target ?? {}) : [];
  }

  render() {
    const items = this.items();
    this.menu ??= menuState(items);
    this.menu.pages[0].items = items;
    return div().w_full().child(menuView("cm", this.menu, () => closeOverlay(props()?.overlay), undefined, this.focus));
  }
});
