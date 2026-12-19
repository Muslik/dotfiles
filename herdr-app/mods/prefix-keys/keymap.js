import { run, panes, spaces, exec, notify, keys } from "herdr";
import { config, panelList } from "./panels.js";

// The keys after the prefix: every action with its default, and what the person chose in Workbench > Keys
// (workbench.json "keys": { <action>: key | null }, "prefix", "commands"). What an action does is in prefix-keys/main.js.

export const DEFAULT_PREFIX = "ctrl-a";
export const prefix = (c = config()) => c.prefix || DEFAULT_PREFIX;

// [id, label, group, default key]; the key is "ctrl-shift-x" with the key as printed on the keycap.
const FIXED = [
  ["split-down", "Split down", "Panes", "'"], ["split-right", "Split right", "Panes", "v"], ["close-pane", "Close pane", "Panes", "x"], ["zoom", "Zoom", "Panes", "z"], ["stack", "Stack / Split", "Panes", "shift-z"],
  ["focus-left", "Focus ←", "Panes", "h"], ["focus-down", "Focus ↓", "Panes", "j"], ["focus-up", "Focus ↑", "Panes", "k"], ["focus-right", "Focus →", "Panes", "l"],
  ["swap-left", "Swap ←", "Panes", "shift-h"], ["swap-down", "Swap ↓", "Panes", "shift-j"], ["swap-up", "Swap ↑", "Panes", "shift-k"], ["swap-right", "Swap →", "Panes", "shift-l"],
  ["next-pane", "Next pane", "Panes", "o"], ["prev-pane", "Previous pane", "Panes", "shift-tab"], ["rename-pane", "Rename pane", "Panes", "shift-p"], ["resize", "Resize mode", "Panes", "shift-r"],
  ["new-tab", "New tab", "Tabs", "c"], ["next-tab", "Next tab", "Tabs", "n"], ["prev-tab", "Previous tab", "Tabs", "p"], ["rename-tab", "Rename tab", "Tabs", ","], ["close-tab", "Close tab", "Tabs", "shift-7"],
  ["picker", "Go to…", "Spaces", "s"], ["find", "Go to… (second key)", "Spaces", "f"], ["next-space", "Next space", "Spaces", "ctrl-n"], ["prev-space", "Previous space", "Spaces", "ctrl-p"],
  ["rename-space", "Rename space", "Spaces", "shift-w"], ["new-space", "New space", "Spaces", "shift-n"], ["close-space", "Close space", "Spaces", "shift-d"], ["new-worktree", "New worktree", "Spaces", "shift-g"],
  ["next-agent", "Next agent", "Agents", "a"], ["prev-agent", "Previous agent", "Agents", "shift-a"],
  ["git-history", "Git history", "Other", "g"], ["sidebar", "Toggle sidebar", "Other", "b"], ["settings", "Herdr settings", "Other", "shift-s"], ["workbench", "Workbench", "Other", "shift-o"], ["help", "Keys help", "Other", "shift-/"],
];
const PANEL_KEYS = { changes: "r", tasks: "t", agents: "i" };

// Rows that take any digit: shown, not editable.
export const DIGITS = [["1…9", "Tab N", "Tabs"], ["ctrl-1…9", "Space N", "Spaces"], ["shift-1…9", "Agent N", "Agents"]];

export const actions = (c = config()) => [
  ...panelList(c.panels ?? []).map((p) => ({ id: `panel-${p.id}`, label: p.name, group: "Panels", key: PANEL_KEYS[p.id] ?? null })),
  ...FIXED.map(([id, label, group, key]) => ({ id, label, group, key })),
  ...(c.commands ?? []).map((x) => ({ id: `command-${x.id}`, label: x.name || x.command, group: "My commands", key: null, command: x })),
].map((a) => ({ ...a, standard: a.key, key: c.keys && a.id in c.keys ? c.keys[a.id] : a.key }));

const MODS = ["ctrl", "alt", "cmd", "shift"];
// The same chord however it was written: modifiers in one order.
export function norm(key) {
  if (!key) return key;
  const parts = key.toLowerCase().split("-"), last = key.endsWith("-") ? "-" : parts.at(-1);
  return [...MODS.filter((m) => parts.slice(0, key.endsWith("-") ? undefined : -1).includes(m)), last].join("-");
}

const SHIFTED = { "!": "1", "@": "2", "#": "3", "$": "4", "%": "5", "^": "6", "&": "7", "*": "8", "(": "9", ")": "0", "?": "/", "{": "[", "}": "]", "<": ",", ">": ".", ":": ";", "|": "\\", "+": "=", "_": "-", "~": "`" };
// The chord of a key event; null while only modifiers are down.
export function chord(e) {
  const m = e.modifiers ?? {};
  let key = (e.key ?? "").toLowerCase();
  if (!key || ["shift", "control", "alt", "platform", "function", "cmd", "ctrl"].includes(key)) return null;
  if (m.shift && SHIFTED[key]) key = SHIFTED[key];
  if (key === "quote" || key === "apostrophe" || (m.shift && key === "\"")) key = "'";
  return [m.control && "ctrl", m.alt && "alt", m.platform && "cmd", m.shift && "shift", key].filter(Boolean).join("-");
}

const SIGNS = { ctrl: "⌃", alt: "⌥", shift: "⇧", cmd: "⌘" }, NAMES = { enter: "↵", escape: "Esc", tab: "⇥", left: "←", right: "→", up: "↑", down: "↓", space: "Space", backspace: "⌫", delete: "⌦" };
export function pretty(key) {
  if (!key) return "—";
  const parts = norm(key).split("-"), last = key.endsWith("-") ? "-" : parts.pop();
  return ["ctrl", "alt", "shift", "cmd"].filter((m) => parts.includes(m)).map((m) => SIGNS[m]).join("") + (NAMES[last] ?? (last.length === 1 ? last.toUpperCase() : last[0].toUpperCase() + last.slice(1)));
}

// "⌃A G", or the direct key of a panel when it has one; "" without any.
export function panelHint(id) {
  const direct = keys().find((k) => k.action === `panels.${id}`)?.keys, a = actions().find((x) => x.id === `panel-${id}`);
  return [a?.key && `${pretty(prefix())} ${pretty(a.key)}`, direct && pretty(direct)].filter(Boolean).join(" · ");
}

// A saved command, typed into the terminal: the given pane's, else the focused one. Only where a shell waits.
export function runCommand(command, pane = null) {
  const space = spaces().find((s) => s.active), tab = space?.tabs.find((tb) => tb.active)?.id;
  const p = panes().find((x) => (pane ? x.pane === pane : x.tab === tab && x.focused));
  if (p?.terminal && p.program?.shell && !p.app) return exec("hc", ["send", p.terminal, command]).then((r) => { if (r.code !== 0) notify({ title: "The command didn't run", body: r.stderr.trim(), level: "error" }); });
  const at = p?.cwd ?? panes().find((x) => x.tab === tab && x.cwd)?.cwd;
  notify({ title: "Runs in a new tab", body: "This pane is busy with a program.", timeout: 2000 });
  return run("tab.new", { folder: at, argv: ["sh", "-c", `${command}; exec "\${SHELL:-zsh}" -l`] });
}
