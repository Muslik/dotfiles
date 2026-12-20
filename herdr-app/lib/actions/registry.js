// @ts-check
// Every action, once: what it is called, where it shows (the prefix popup, the palette, the terminal and tab menus,
// Workbench > Keys) and what it does. One record makes all of them; the headless prefix-keys copy runs any of them by id
// ("prefix-keys.<id>" in keys.json and the palette). tools/sync.py reads ACTIONS for the palette: keep each record's
// id, label, group, palette and words on its first line, as written here.
import { run, keys, spaces, panes, focused, terminals, exec, notify, openOverlay } from "herdr";
import { setShared, shared } from "../config/state.js";
import { workbench } from "../config/workbench.js";
import { panelList } from "../panels/list.js";

/**
 * What an action acts on: the focused pane by default, what was clicked in a menu.
 * @typedef {{ pane: string | null, terminal: string | null, tab: string | null, space: string | null }} Ctx
 * @typedef {"Panels" | "Panes" | "Tabs" | "Spaces" | "Agents" | "Terminal" | "Other" | "My commands"} Group
 * @typedef {{
 *   id: string,
 *   label: string,
 *   group: Group,
 *   icon?: import("../ui/icons.js").IconName,
 *   prefix?: string,
 *   palette?: boolean,
 *   words?: string,
 *   menus?: ("pane" | "tab")[],
 *   native?: string[],
 *   danger?: boolean,
 *   when?: (ctx: Ctx) => boolean,
 *   enabled?: (ctx: Ctx) => boolean,
 *   checked?: (ctx: Ctx) => boolean,
 *   command?: { id: string, name: string, command: string },
 *   run: (ctx: Ctx) => unknown,
 * }} Action
 *   prefix: the usual key after the prefix ("ctrl-shift-x", the key as printed on the keycap) · palette: in Herdr's
 *   command palette · menus: in the terminal's ("pane") or the tab's right-click menu · native: keys.json actions that do
 *   the same, for its direct key · when: false hides it (and the key does nothing) · enabled: false greys it in a menu.
 * @typedef {Action & { key: string | null, standard: string | null }} Bound
 *   key: the key after the prefix the person chose (workbench.json "keys"), standard: the usual one.
 * @typedef {Partial<import("../config/workbench.js").WorkbenchConfig>} Config
 */

export const DEFAULT_PREFIX = "ctrl-a";
/** @param {Config} [c] */
export const prefix = (c = workbench()) => c.prefix || DEFAULT_PREFIX;

/** The prefix popup: opened by the prefix, in resize mode by its action. */
const POPUP = { mod: "prefix-keys", kind: /** @type {"dialog"} */ ("dialog"), width: 900, height: 450 };

/** @returns {Ctx} */
export function current() {
  const space = spaces().find((s) => s.active),
    f = focused();
  return { space: space?.id ?? null, tab: space?.tabs.find((t) => t.active)?.id ?? null, pane: f?.pane ?? null, terminal: f?.terminal ?? null };
}

/** @param {Ctx} ctx */
const tabPanes = (ctx) => panes().filter((p) => p.tab === ctx.tab);
/** @param {Ctx} ctx */
const paneOf = (ctx) => panes().find((p) => p.pane === ctx.pane);
/** @param {Ctx} ctx */
const hasPane = (ctx) => Boolean(paneOf(ctx));
/** @param {Ctx} ctx */
const focusPane = (ctx) => {
  if (hasPane(ctx)) run("pane.focus", { pane: ctx.pane });
};

// In a stacked tab every direction steps through the stack (h/k back, l/j on): the panes behind the front one can't
// be reached by direction. The panels mod steps it.
/** @param {string} direction */
const go = (direction) => (/** @type {Ctx} */ ctx) =>
  shared("panes.stack")?.[ctx.tab]
    ? run(direction === "right" || direction === "down" ? "panels.stack-next" : "panels.stack-prev")
    : run("pane.go", { direction });
/** @param {string} direction */
const swap = (direction) => () => run("pane.swap", { direction });

// My tab row shows one worktree's tabs at a time and has its own commands for them.
/** @param {string} name @param {string} native @param {Record<string, unknown>} [args] */
const tabs = (name, native, args) => (shared("layout") === "my-main" ? run(`my-sheet-tabs.${name}`) : run(native, args));

/** @param {Ctx} ctx @param {number} step */
function cyclePane(ctx, step) {
  const list = tabPanes(ctx);
  if (list.length < 2) return;
  const at = list.findIndex((p) => p.pane === ctx.pane);
  run("pane.focus", { pane: list[(at + step + list.length) % list.length].pane });
}

// The contexts mod brings a closed space back; this ends it for good, as the space menu's item does.
/** @param {Ctx} ctx */
function removeProject(ctx) {
  const space = spaces().find((s) => s.id === ctx.space);
  if (!space) return;
  setShared("contexts.removing", space.id);
  openOverlay({
    mod: "confirm",
    kind: "dialog",
    width: 420,
    height: 190,
    props: {
      title: `Remove ${space.name}?`,
      detail: "Its tabs will be closed and it leaves the sidebar. Files, branches and worktrees stay.",
      command: { name: "contexts.remove-project" },
    },
  });
}

/**
 * A saved command, typed into the terminal: the given pane's, else the focused one. Only where a shell waits.
 * @param {string} command
 * @param {string | null} [pane]
 */
export function runCommand(command, pane = null) {
  const space = spaces().find((s) => s.active),
    tab = space?.tabs.find((tb) => tb.active)?.id;
  const p = panes().find((x) => (pane ? x.pane === pane : x.tab === tab && x.focused));
  if (p?.terminal && p.program?.shell && !p.app)
    return exec("hc", ["send", p.terminal, command]).then((r) => {
      if (r.code !== 0) notify({ title: "The command didn't run", body: r.stderr.trim(), level: "error" });
    });
  const at = p?.cwd ?? panes().find((x) => x.tab === tab && x.cwd)?.cwd;
  notify({ title: "Runs in a new tab", body: "This pane is busy with a program.", timeout: 2000 });
  return run("tab.new", { folder: at, argv: ["sh", "-c", `${command}; exec "\${SHELL:-zsh}" -l`] });
}

/** @type {Action[]} */
export const ACTIONS = [
  {
    id: "split-down",
    label: "Split down",
    group: "Panes",
    icon: "panel-bottom",
    prefix: "'",
    palette: true,
    menus: ["pane"],
    native: ["pane.split:down"],
    when: hasPane,
    run: (ctx) => run("pane.split", { direction: "down", pane: ctx.pane }),
  },
  {
    id: "split-right",
    label: "Split right",
    group: "Panes",
    icon: "panel-right",
    prefix: "v",
    palette: true,
    menus: ["pane"],
    native: ["pane.split:right"],
    when: hasPane,
    run: (ctx) => run("pane.split", { direction: "right", pane: ctx.pane }),
  },
  {
    id: "close-pane",
    label: "Close pane",
    group: "Panes",
    icon: "x",
    prefix: "x",
    palette: true,
    menus: ["pane"],
    native: ["pane.close"],
    danger: true,
    when: hasPane,
    run: (ctx) => run("pane.close", { pane: ctx.pane }),
  },
  {
    id: "zoom",
    label: "Zoom",
    group: "Panes",
    icon: "zoom-in",
    prefix: "z",
    palette: true,
    menus: ["pane"],
    native: ["pane.zoom"],
    when: hasPane,
    enabled: (ctx) => tabPanes(ctx).length > 1,
    checked: (ctx) => Boolean(paneOf(ctx)?.zoomed),
    run: (ctx) => run("pane.zoom", { pane: ctx.pane }),
  },
  { id: "stack", label: "Stack / Split", group: "Panes", prefix: "e", palette: true, native: ["panels.stack"], run: () => run("panels.stack") },
  {
    id: "float",
    label: "Float pane",
    group: "Panes",
    prefix: "shift-f",
    palette: true,
    words: "window",
    native: ["panels.float"],
    when: (ctx) => Boolean(ctx.pane && shared("panes.mods")?.[ctx.pane]),
    run: () => run("panels.float"),
  },
  { id: "focus-left", label: "Focus ←", group: "Panes", prefix: "h", palette: true, native: ["pane.go:left"], run: go("left") },
  { id: "focus-down", label: "Focus ↓", group: "Panes", prefix: "j", palette: true, native: ["pane.go:down"], run: go("down") },
  { id: "focus-up", label: "Focus ↑", group: "Panes", prefix: "k", palette: true, native: ["pane.go:up"], run: go("up") },
  { id: "focus-right", label: "Focus →", group: "Panes", prefix: "l", palette: true, native: ["pane.go:right"], run: go("right") },
  { id: "swap-left", label: "Swap ←", group: "Panes", prefix: "shift-h", palette: true, native: ["pane.swap:left"], run: swap("left") },
  { id: "swap-down", label: "Swap ↓", group: "Panes", prefix: "shift-j", palette: true, native: ["pane.swap:down"], run: swap("down") },
  { id: "swap-up", label: "Swap ↑", group: "Panes", prefix: "shift-k", palette: true, native: ["pane.swap:up"], run: swap("up") },
  { id: "swap-right", label: "Swap →", group: "Panes", prefix: "shift-l", palette: true, native: ["pane.swap:right"], run: swap("right") },
  { id: "next-pane", label: "Next pane", group: "Panes", prefix: "o", palette: true, run: (ctx) => cyclePane(ctx, 1) },
  { id: "prev-pane", label: "Previous pane", group: "Panes", prefix: "shift-tab", palette: true, run: (ctx) => cyclePane(ctx, -1) },
  {
    id: "rename-pane",
    label: "Rename pane",
    group: "Panes",
    icon: "square-pen",
    prefix: "shift-p",
    palette: true,
    menus: ["pane"],
    native: ["pane.rename"],
    when: hasPane,
    run: (ctx) => run("pane.rename", { pane: ctx.pane }),
  },
  { id: "resize", label: "Resize mode", group: "Panes", prefix: "shift-r", palette: true, run: () => openOverlay({ ...POPUP, props: { mode: "resize" } }) },
  { id: "new-tab", label: "New tab", group: "Tabs", prefix: "c", palette: true, native: ["my-sheet-tabs.new", "tab.new"], run: () => tabs("new", "tab.new") },
  {
    id: "next-tab",
    label: "Next tab",
    group: "Tabs",
    prefix: "n",
    palette: true,
    native: ["my-sheet-tabs.next", "tab.next"],
    run: () => tabs("next", "tab.next"),
  },
  {
    id: "prev-tab",
    label: "Previous tab",
    group: "Tabs",
    prefix: "p",
    palette: true,
    native: ["my-sheet-tabs.prev", "tab.prev"],
    run: () => tabs("prev", "tab.prev"),
  },
  {
    id: "rename-tab",
    label: "Rename tab",
    group: "Tabs",
    icon: "square-pen",
    prefix: ",",
    palette: true,
    menus: ["tab"],
    native: ["tab.rename"],
    run: (ctx) => run("tab.rename", { id: ctx.tab }),
  },
  {
    id: "close-tab",
    label: "Close tab",
    group: "Tabs",
    icon: "x",
    prefix: "shift-7",
    palette: true,
    menus: ["tab"],
    native: ["tab.close"],
    danger: true,
    run: (ctx) => run("tab.close", { id: ctx.tab }),
  },
  {
    id: "picker",
    label: "Go to…",
    group: "Spaces",
    prefix: "s",
    palette: true,
    native: ["mod.open:my-picker"],
    run: () => run("mod.open", { name: "my-picker" }),
  },
  { id: "find", label: "Go to… (second key)", group: "Spaces", prefix: "f", run: () => run("mod.open", { name: "my-picker" }) },
  { id: "next-space", label: "Next space", group: "Spaces", prefix: "ctrl-n", palette: true, native: ["space.next"], run: () => run("space.next") },
  { id: "prev-space", label: "Previous space", group: "Spaces", prefix: "ctrl-p", palette: true, native: ["space.prev"], run: () => run("space.prev") },
  {
    id: "rename-space",
    label: "Rename space",
    group: "Spaces",
    prefix: "shift-w",
    palette: true,
    native: ["space.rename"],
    run: (ctx) => run("space.rename", { id: ctx.space }),
  },
  { id: "new-space", label: "New space", group: "Spaces", prefix: "shift-n", palette: true, native: ["space.new"], run: () => run("space.new") },
  { id: "close-space", label: "Close space", group: "Spaces", prefix: "shift-d", palette: true, run: removeProject },
  {
    id: "new-worktree",
    label: "New worktree",
    group: "Spaces",
    prefix: "shift-g",
    palette: true,
    run: (ctx) => openOverlay({ mod: "worktree", kind: "dialog", width: 440, height: 260, props: { space: ctx.space, action: "new" } }),
  },
  { id: "next-agent", label: "Next agent", group: "Agents", prefix: "a", palette: true, native: ["agent.next"], run: () => run("agent.next") },
  { id: "prev-agent", label: "Previous agent", group: "Agents", prefix: "shift-a", palette: true, native: ["agent.prev"], run: () => run("agent.prev") },
  { id: "git-history", label: "Git history", group: "Other", prefix: "g", palette: true, native: ["panels.git"], run: () => run("panels.git") },
  {
    id: "sidebar",
    label: "Toggle sidebar",
    group: "Other",
    prefix: "b",
    palette: true,
    native: ["layout.toggle:sidebar"],
    run: () => run("layout.toggle", { id: "sidebar" }),
  },
  { id: "settings", label: "Herdr settings", group: "Other", prefix: "shift-s", palette: true, native: ["app.settings"], run: () => run("app.settings") },
  {
    id: "workbench",
    label: "Workbench",
    group: "Other",
    prefix: "shift-o",
    palette: true,
    run: () => openOverlay({ mod: "workbench", kind: "dialog", width: 880, height: 620, props: {} }),
  },
  { id: "help", label: "Keys help", group: "Other", prefix: "shift-/", palette: true, native: ["app.help"], run: () => run("app.help") },
  // Herdr's own, here for their names and menu items: direct keys only.
  {
    id: "copy",
    label: "Copy",
    group: "Terminal",
    icon: "copy",
    menus: ["pane"],
    native: ["terminal.copy"],
    enabled: (ctx) => Boolean(terminals().find((x) => x.address === ctx.terminal)?.selection),
    run: (ctx) => {
      focusPane(ctx);
      run("terminal.copy");
    },
  },
  {
    id: "paste",
    label: "Paste",
    group: "Terminal",
    icon: "clipboard",
    menus: ["pane"],
    native: ["terminal.paste"],
    run: (ctx) => {
      focusPane(ctx);
      run("terminal.paste");
    },
  },
  {
    id: "select-all",
    label: "Select all",
    group: "Terminal",
    icon: "text-select",
    menus: ["pane"],
    native: ["terminal.select_all"],
    run: (ctx) => run("terminal.select_all", { terminal: ctx.terminal }),
  },
  {
    id: "find-in-terminal",
    label: "Find…",
    group: "Terminal",
    icon: "search",
    menus: ["pane"],
    native: ["terminal.search"],
    run: (ctx) => {
      focusPane(ctx);
      run("terminal.search");
    },
  },
  { id: "paste-image", label: "Paste image", group: "Terminal", native: ["terminal.paste_image"], run: () => run("terminal.paste_image") },
  { id: "open", label: "Prefix", group: "Other", run: () => openOverlay(POPUP) },
  { id: "literal", label: "The prefix to the program", group: "Terminal", run: () => run("terminal.send_key", { keys: prefix() }) },
  { id: "app-palette", label: "Command palette", group: "Other", native: ["app.palette"], run: () => run("app.palette") },
  { id: "layout-switch", label: "Next layout", group: "Other", native: ["layout.switch"], run: () => run("layout.switch") },
  { id: "zoom-in", label: "Bigger", group: "Other", native: ["app.zoom_in"], run: () => run("app.zoom_in") },
  { id: "zoom-out", label: "Smaller", group: "Other", native: ["app.zoom_out"], run: () => run("app.zoom_out") },
  { id: "zoom-reset", label: "Normal size", group: "Other", native: ["app.zoom_reset"], run: () => run("app.zoom_reset") },
  { id: "minimize", label: "Minimize window", group: "Other", native: ["window.minimize"], run: () => run("window.minimize") },
  { id: "hide", label: "Hide Herdr", group: "Other", native: ["app.hide"], run: () => run("app.hide") },
  { id: "hide-others", label: "Hide others", group: "Other", native: ["app.hide_others"], run: () => run("app.hide_others") },
  { id: "quit", label: "Quit", group: "Other", native: ["app.quit"], run: () => run("app.quit") },
];

/** @type {Record<string, string>} */
const PANEL_KEYS = { changes: "r", tasks: "t", agents: "i" };

// Rows that take any digit: shown, not editable. [key, label, group]
export const DIGITS = [
  ["1…9", "Tab N", "Tabs"],
  ["ctrl-1…9", "Space N", "Spaces"],
  ["shift-1…9", "Agent N", "Agents"],
];

/**
 * Every action with the person's keys: the panels (Workbench > Panels order), the fixed ones, the own commands.
 * @param {Config} [c]
 * @returns {Bound[]}
 */
export const actions = (c = workbench()) =>
  [
    ...panelList(c.panels ?? []).map(
      (p) =>
        /** @type {Action} */ ({
          id: `panel-${p.id}`,
          label: p.name,
          group: "Panels",
          prefix: PANEL_KEYS[p.id],
          palette: true,
          words: `panel ${p.id}`,
          native: [`panels.${p.id}`],
          run: () => run(`panels.${p.id}`),
        }),
    ),
    ...ACTIONS,
    ...(c.commands ?? []).map(
      (x) =>
        /** @type {Action} */ ({
          id: `command-${x.id}`,
          label: x.name || x.command,
          group: "My commands",
          palette: true,
          words: x.command,
          command: x,
          run: (ctx) => runCommand(x.command, ctx.pane),
        }),
    ),
  ].map((a) => ({ ...a, standard: a.prefix ?? null, key: c.keys && a.id in c.keys ? c.keys[a.id] : (a.prefix ?? null) }));

/** The palette entries of the actions Workbench knows (panels, own commands); the fixed ones are written by sync.py. */
export const DYNAMIC = /^prefix-keys\.(panel|command)-/;
/** @param {Config} [c] */
export const dynamicPalette = (c = workbench()) =>
  actions(c)
    .filter((a) => a.palette && DYNAMIC.test(`prefix-keys.${a.id}`))
    .map((a) => ({ title: a.label, command: `prefix-keys.${a.id}`, group: a.group, ...(a.words ? { words: a.words } : {}) }));

/**
 * Runs an action by id, unless it doesn't apply here.
 * @param {string | Action} action
 * @param {Ctx} [ctx]
 */
export function perform(action, ctx = current()) {
  const a = typeof action === "string" ? actions().find((x) => x.id === action) : action;
  if (!a || (a.when && !a.when(ctx)) || (a.enabled && !a.enabled(ctx))) return false;
  a.run(ctx);
  return true;
}

/**
 * What a key after the prefix does: an action, a digit (tab, ⌃ space, ⇧ agent), the prefix again (to the program).
 * @param {string} key
 * @param {Config} [c]
 * @returns {Action | null}
 */
export function keyAction(key, c = workbench()) {
  const own = actions(c).find((a) => a.key && norm(a.key) === norm(key));
  if (own) return own;
  const digit = /^(?:(ctrl|shift)-)?([1-9])$/.exec(key),
    index = Number(digit?.[2]);
  if (!digit) return norm(key) === norm(prefix(c)) ? ACTIONS.find((a) => a.id === "literal") : null;
  if (!digit[1]) return { id: `tab-${index}`, label: `Tab ${index}`, group: "Tabs", run: () => tabs(`tab-${index}`, "tab.select", { index }) };
  return {
    id: `${digit[1]}-${index}`,
    label: `${digit[1] === "ctrl" ? "Space" : "Agent"} ${index}`,
    group: digit[1] === "ctrl" ? "Spaces" : "Agents",
    run: () => run(digit[1] === "ctrl" ? "space.select" : "agent.select", { index }),
  };
}

/**
 * The action a keys.json binding runs: "prefix-keys.<id>", or one of an action's native ones.
 * @param {string} binding
 * @param {Config} [c]
 */
export const actionOf = (binding, c = workbench()) => {
  const all = actions(c);
  return all.find((a) => binding === `prefix-keys.${a.id}`) ?? all.find((a) => a.native?.includes(binding)) ?? null;
};

const SECTIONS = ["layout:my-main", "terminal", "global"];

/**
 * The key shown beside an action: its direct key when keys.json binds one, else the prefix and the key after it
 * ("⌃A V"); "" without either.
 * @param {string} id
 * @param {{ bound?: { section: string, keys: string, action: string }[], config?: Config }} [from]
 */
export function hintOf(id, { bound = keys(), config = workbench() } = {}) {
  const a = actions(config).find((x) => x.id === id),
    names = [`prefix-keys.${id}`, ...(a?.native ?? [])];
  const direct = SECTIONS.flatMap((s) => bound.filter((k) => k.section === s)).find((k) => names.includes(k.action))?.keys;
  if (direct) return pretty(direct);
  return a?.key ? `${pretty(prefix(config))} ${pretty(a.key)}` : "";
}

const MODS = ["ctrl", "alt", "cmd", "shift"];
/**
 * The same chord however it was written: modifiers in one order.
 * @param {string} key
 */
export function norm(key) {
  if (!key) return key;
  const parts = key.toLowerCase().split("-"),
    last = key.endsWith("-") ? "-" : parts.at(-1);
  return [...MODS.filter((m) => parts.slice(0, key.endsWith("-") ? undefined : -1).includes(m)), last].join("-");
}

/** @type {Record<string, string>} */
const SHIFTED = {
  "!": "1",
  "@": "2",
  "#": "3",
  $: "4",
  "%": "5",
  "^": "6",
  "&": "7",
  "*": "8",
  "(": "9",
  ")": "0",
  "?": "/",
  "{": "[",
  "}": "]",
  "<": ",",
  ">": ".",
  ":": ";",
  "|": "\\",
  "+": "=",
  _: "-",
  "~": "`",
};
/**
 * The chord of a key event; null while only modifiers are down.
 * @param {{ key?: string, modifiers?: { control?: boolean, alt?: boolean, platform?: boolean, shift?: boolean } }} e
 */
export function chord(e) {
  const m = e.modifiers ?? {};
  let key = (e.key ?? "").toLowerCase();
  if (!key || ["shift", "control", "alt", "platform", "function", "cmd", "ctrl"].includes(key)) return null;
  if (m.shift && SHIFTED[key]) key = SHIFTED[key];
  if (key === "quote" || key === "apostrophe" || (m.shift && key === '"')) key = "'";
  return [m.control && "ctrl", m.alt && "alt", m.platform && "cmd", m.shift && "shift", key].filter(Boolean).join("-");
}

/** @type {Record<string, string>} */
const SIGNS = { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘" };
/** @type {Record<string, string>} */
const NAMES = { enter: "↵", escape: "Esc", tab: "⇥", left: "←", right: "→", up: "↑", down: "↓", space: "Space", backspace: "⌫", delete: "⌦" };
/**
 * A key as macOS writes it: "⇧⌘D"; "—" for none.
 * @param {string | null | undefined} key
 */
export function pretty(key) {
  if (!key) return "—";
  const parts = norm(key).split("-"),
    last = key.endsWith("-") ? "-" : parts.pop();
  return (
    ["ctrl", "alt", "shift", "cmd"]
      .filter((m) => parts.includes(m))
      .map((m) => SIGNS[m])
      .join("") + (NAMES[last] ?? (last.length === 1 ? last.toUpperCase() : last[0].toUpperCase() + last.slice(1)))
  );
}
