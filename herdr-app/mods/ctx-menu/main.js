import { View, div } from "gpui-kit";
import { run, props, closeOverlay, terminals, spaces, panes, agents, exec, notify, checking } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { moveMenu, moveTabMenu, tabPlaces } from "./lib/worktrees/worktrees-entry.js";
import { config } from "./lib/panels/panels.js";
import { ACTIONS, hintOf, perform, runCommand } from "./lib/actions/registry.js";
import { menuState, menuView } from "./lib/ui/menu.js";
import { withKit } from "./lib/ui/popover.js";

// The right-click menus of a terminal (layout root "terminal_menu") and of a tab. Props: { tab: "pane" | "tab", target, overlay }.
// Items are the kit's menu items (lib/ui/menu.js).

/** @typedef {any} Cx */
/** @typedef {import("./lib/ui/menu.js").MenuItem} MenuItem */
/** @typedef {import("./lib/actions/registry.js").Action} Action */
/** @typedef {import("./lib/actions/registry.js").Ctx} Ctx */
/** @typedef {import("./lib/config/workbench.js").WorkbenchConfig} WorkbenchConfig */
/** @typedef {{ pane: string, terminal: string }} PaneTarget the right-clicked terminal: its pane (a layout block's id outside a tab) and address */

const EDITORS = ["Cursor", "Visual Studio Code", "Zed", "PhpStorm", "WebStorm", "IntelliJ IDEA", "Sublime Text"];
/** The theme colors a tab can be marked with, in menu order (shared "tabs.color" holds one per tab). */
export const TAB_COLORS = ["ansi4", "ansi5", "ansi1", "ansi3", "ansi2", "ansi6"];
/** @type {Record<string, string>} */
const COLOR_NAMES = { ansi4: "Blue", ansi5: "Magenta", ansi1: "Red", ansi3: "Yellow", ansi2: "Green", ansi6: "Cyan" };

// The registry's items of a menu ("pane" | "tab") for what was clicked, by group; those that don't apply here are left out.
/**
 * @param {"pane" | "tab"} menu
 * @param {Ctx} ctx
 * @returns {(pick: (a: Action) => boolean, separated?: boolean) => MenuItem[]}
 */
function items(menu, ctx) {
  const all = ACTIONS.filter((a) => a.menus?.includes(menu) && (!a.when || a.when(ctx))).map((a) => ({
    a,
    item: {
      label: a.label,
      icon: a.icon,
      hint: hintOf(a.id),
      disabled: a.enabled ? !a.enabled(ctx) : false,
      checked: a.checked?.(ctx),
      danger: a.danger,
      onSelect: () => {
        perform(a, ctx);
      },
    },
  }));
  return (pick, separated = false) => all.filter((x) => pick(x.a)).map((x, i) => ({ ...x.item, separated: separated && i === 0 }));
}

const hc = (/** @type {string[]} */ ...args) =>
  exec("hc", args)
    .then((r) => {
      if (r.code !== 0) throw new Error(r.stderr.trim());
    })
    .catch((e) => notify({ title: "Couldn't reach the terminal", body: String(e?.message ?? e), level: "error" }));

const colorOf = (/** @type {string} */ id) => (shared("tabs.color") ?? {})[id];

/** @param {string} id @param {string | null} color */
function setColor(id, color) {
  const now = shared("tabs.color") ?? {};
  const known = new Set(spaces().flatMap((s) => s.tabs.map((tb) => tb.id))),
    next = Object.fromEntries(Object.entries(now).filter(([k]) => known.has(k) && k !== id));
  setShared("tabs.color", color ? { ...next, [id]: color } : next);
}

/** The right-click menu of a terminal (props.tab "pane") or of a tab (props.tab "tab"), from the registry's actions and its own items. */
export default withKit(
  "ctx-menu",
  class CtxMenu extends View {
    /** @param {unknown} _props @param {Cx} cx */
    init(_props, cx) {
      /** @type {string[]} the editors installed in /Applications */
      this.apps = [];
      /** @type {ReturnType<typeof menuState> | undefined} */
      this.menu = undefined;
      this.focus = cx.focus_handle();
      if (checking()) return;
      this.focus.focus();
      cx.spawn(async (/** @type {Cx} */ cx) => {
        const r = await exec("sh", ["-c", 'for a in "$@"; do [ -d "/Applications/$a.app" ] && echo "$a"; done; exit 0', "sh", ...EDITORS]).catch(
          () => /** @type {import("herdr").ExecResult | null} */ (null),
        );
        this.apps = (r?.stdout ?? "").split("\n").filter(Boolean);
        cx.notify();
      });
    }

    /** @param {string} path @returns {MenuItem} */
    openIn(path) {
      const go = (/** @type {string[]} */ args) => () =>
        exec("open", args).then((r) => {
          if (r.code !== 0) notify({ title: "Couldn't open it", body: r.stderr.trim(), level: "error" });
        });
      return {
        label: "Open folder in",
        icon: "folder-open",
        items: [
          { label: "Finder", icon: "folder-open", onSelect: go([path]) },
          ...this.apps.map((a) => /** @type {MenuItem} */ ({ label: a, icon: "external-link", onSelect: go(["-a", a, path]) })),
        ],
      };
    }

    /** @param {PaneTarget} target @returns {MenuItem[]} */
    pane({ pane, terminal }) {
      const term = terminals().find((x) => x.address === terminal),
        p = panes().find((x) => x.pane === pane),
        local = terminal && !terminal.includes("/");
      const shell = p?.program?.shell && !p.app,
        space = spaces().find((s) => s.tabs.some((tb) => tb.id === p?.tab));
      const others = agents().filter((a) => a.space === space?.id && a.pane !== pane && a.status !== "blocked");
      const toProgram = term?.labels?.["herdr.right-click"] === "program",
        selected = Boolean(term?.selection);
      // Pasted into the agent's prompt, not sent: the question to go with it is the person's.
      // The always present `panels` mod does it: this menu's own tasks end with it.
      const toAgent = (/** @type {import("herdr").AgentInfo} */ a) => () =>
        setShared("panels.toAgent", { from: pane, to: { space: a.space, tab: a.tab, pane: a.pane } });
      const commands = /** @type {Partial<WorkbenchConfig>} */ (config()).commands;
      const std = items("pane", { pane: p ? pane : null, terminal, tab: p?.tab ?? null, space: space?.id ?? null });
      return [
        ...std((a) => a.group === "Terminal"),
        ...(others.length
          ? /** @type {MenuItem[]} */ ([
              {
                label: "Selection to agent",
                icon: "send",
                disabled: !selected,
                ...(others.length === 1
                  ? { onSelect: toAgent(others[0]) }
                  : {
                      items: others.map(
                        (a) => /** @type {MenuItem} */ ({ label: a.title || a.program?.name || a.address, icon: "send", onSelect: toAgent(a) }),
                      ),
                    }),
              },
            ])
          : []),
        ...(p && commands?.length
          ? /** @type {MenuItem[]} */ ([
              {
                label: "Quick commands",
                icon: "play",
                items: commands.map(
                  (c) =>
                    /** @type {MenuItem} */ ({
                      label: c.name || c.command,
                      hint: c.name ? c.command : "",
                      icon: "play",
                      onSelect: () => runCommand(c.command, pane),
                    }),
                ),
              },
            ])
          : []),
        ...std((a) => a.group !== "Terminal" && !a.danger, true),
        ...(p?.cwd ? /** @type {MenuItem[]} */ ([{ label: "Copy path", icon: "copy", onSelect: (/** @type {Cx} */ cx) => cx.write_to_clipboard(p.cwd) }]) : []),
        ...(p?.branch
          ? /** @type {MenuItem[]} */ ([{ label: "Copy branch name", icon: "copy", onSelect: (/** @type {Cx} */ cx) => cx.write_to_clipboard(p.branch) }])
          : []),
        { label: "Copy terminal ID", icon: "copy", onSelect: (/** @type {Cx} */ cx) => cx.write_to_clipboard(terminal) },
        ...(p?.cwd && local ? [this.openIn(p.cwd)] : []),
        ...(shell
          ? /** @type {MenuItem[]} */ ([
              { label: "Clear screen", icon: "eraser", separated: true, hint: "⌃L", onSelect: () => hc("keys", terminal, "ctrl+l") },
              { label: "Reset terminal", icon: "rotate-ccw", onSelect: () => hc("keys", terminal, "ctrl+u").then(() => hc("send", terminal, "reset")) },
            ])
          : []),
        ...(term
          ? /** @type {MenuItem[]} */ ([
              {
                label: toProgram ? "Right-click opens this menu" : "Right-click goes to the program",
                icon: "mouse-pointer-2",
                separated: !shell,
                onSelect: () => run("terminal.right_click", { terminal, to: toProgram ? "menu" : "program" }),
              },
            ])
          : []),
        ...std((a) => a.group !== "Terminal" && a.danger, true),
      ];
    }

    /** @param {{ id: string }} target @returns {MenuItem[]} */
    tab({ id }) {
      const space = spaces().find((s) => s.tabs.some((tb) => tb.id === id)),
        places = tabPlaces(space);
      // The tabs shown beside this one: those of its worktree.
      const row = (space?.tabs ?? []).filter((tb) => !places || places.home.get(tb.id) === places.home.get(id)),
        at = row.findIndex((tb) => tb.id === id);
      const all = panes(),
        here = all.filter((p) => p.tab === id && p.terminal),
        p = here.find((x) => x.focused) ?? here[0];
      /** @param {string} label @param {import("herdr").TabInfo[]} list @returns {MenuItem} */
      const close = (label, list) => {
        const busy = agents().filter((a) => list.some((tb) => tb.id === a.tab)).length;
        return {
          label,
          disabled: !list.length,
          confirm: `Close ${list.length} tab${list.length > 1 ? "s" : ""}${busy ? `, ${busy} agent${busy > 1 ? "s" : ""}` : ""}?`,
          onSelect: () => {
            for (const tb of list) run("tab.close", { id: tb.id, confirmed: true });
          },
        };
      };
      const order = (/** @type {number} */ by) => space.tabs.findIndex((tb) => tb.id === row[at + by]?.id) + 1;
      const std = items("tab", { tab: id, pane: p?.pane ?? null, terminal: p?.terminal ?? null, space: space?.id ?? null });
      return [
        ...std((a) => !a.danger),
        ...(p
          ? /** @type {MenuItem[]} */ ([
              {
                label: "Split",
                icon: "panel-right",
                items: [
                  ["right", "Right"],
                  ["down", "Down"],
                ].map(
                  ([direction, label]) =>
                    /** @type {MenuItem} */ ({
                      label,
                      icon: direction === "down" ? "panel-bottom" : "panel-right",
                      onSelect: () => {
                        run("tab.select", { id });
                        run("pane.split", { direction, pane: p.pane });
                      },
                    }),
                ),
              },
            ])
          : []),
        ...(p?.cwd
          ? /** @type {MenuItem[]} */ ([{ label: "Duplicate", icon: "copy", onSelect: () => run("tab.new", { space: space.id, folder: p.cwd }) }])
          : []),
        { label: "Move left", icon: "arrow-left", separated: true, disabled: at <= 0, onSelect: () => run("tab.move", { id, index: order(-1) }) },
        { label: "Move right", icon: "arrow-right", disabled: at < 0 || at >= row.length - 1, onSelect: () => run("tab.move", { id, index: order(1) }) },
        ...(p?.branch ? /** @type {MenuItem[]} */ ([{ label: "Move to worktree…", icon: "git-branch", onSelect: () => void moveMenu(p.pane) }]) : []),
        { label: "Move to space…", icon: "layers", onSelect: () => moveTabMenu(id) },
        ...(p?.cwd
          ? /** @type {MenuItem[]} */ ([
              { label: "Copy path", icon: "copy", separated: true, onSelect: (/** @type {Cx} */ cx) => cx.write_to_clipboard(p.cwd) },
            ])
          : []),
        ...(p?.cwd && !space.machine ? [this.openIn(p.cwd)] : []),
        {
          label: "Color",
          icon: "layers",
          separated: true,
          items: [
            { label: "No color", checked: !colorOf(id), onSelect: () => setColor(id, null) },
            ...TAB_COLORS.map((c) => /** @type {MenuItem} */ ({ label: COLOR_NAMES[c], checked: colorOf(id) === c, onSelect: () => setColor(id, c) })),
          ],
        },
        ...std((a) => a.danger, true),
        close(
          "Close others",
          row.filter((tb) => tb.id !== id),
        ),
        close("Close to the right", row.slice(at + 1)),
      ];
    }

    /** @returns {MenuItem[]} */
    items() {
      const p = props() ?? {};
      return p.tab === "tab" ? this.tab(p.target ?? {}) : p.tab === "pane" ? this.pane(p.target ?? {}) : [];
    }

    render() {
      const items = this.items();
      this.menu ??= menuState(items);
      this.menu.pages[0].items = items;
      return div()
        .w_full()
        .child(menuView("cm", this.menu, () => closeOverlay(props()?.overlay), undefined, this.focus));
    }
  },
);
