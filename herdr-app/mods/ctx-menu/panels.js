import { run, panes, agents, spaces, openOverlay, notify, shared, setShared, exec, layout } from "herdr";

// My panels: the tabs of the one sidebar at the right, in the order and with the names chosen in Workbench > Panels.
// Everything that opens or names one goes through here. Copied by workbench/sync.py into the mods that import it.
// block: its child of the layout's "panel-body" stack (built by sync.py).

export const PANELS = [
  { id: "files", name: "Files", icon: "mods/files/file.svg", block: "files" },
  { id: "changes", name: "Changes", icon: "mods/workspace-chrome/git-compare.svg", block: "side-changes" },
  { id: "git", name: "Git", icon: "mods/workspace-chrome/git-branch.svg", block: "side-git" },
  { id: "tasks", name: "Tasks", icon: "mods/bitbucket-pr/icons/list.svg", block: "side-tasks" },
  { id: "agents", name: "Agents", icon: "mods/workspace-chrome/clock.svg", block: "side-agents" },
  { id: "pr", name: "PR", icon: "mods/bitbucket-pr/icons/pr.svg", block: "pr" },
];

// What the Workbench saved, published by its headless copy: { panels, prefix, keys, commands }.
export const config = () => shared("workbench.config") ?? {};

// saved: [{ id, name?, hidden? }] in the person's order; panels it doesn't know yet come last.
export function panelList(saved = config().panels ?? []) {
  const known = saved.filter((s) => PANELS.some((p) => p.id === s.id));
  return [...known, ...PANELS.filter((p) => !known.some((s) => s.id === p.id))].map((s) => {
    const p = PANELS.find((x) => x.id === s.id);
    return { ...p, name: s.name || p.name, hidden: Boolean(s.hidden) };
  });
}

export const activeSpace = () => spaces().find((s) => s.active);

// The terminal the sidebar is about: the focused one of the shown tab, the last focused while the sidebar has the
// keyboard, else an agent's, else any.
const LAST = "panels.last"; // { tab: pane }, one for every mod: each has its own copy of this file
const inTab = () => { const tab = activeSpace()?.tabs.find((tb) => tb.active)?.id; return { tab, here: panes().filter((p) => p.tab === tab && p.terminal && p.cwd) }; };
const remember = (tab, pane) => { if (shared(LAST)?.[tab] !== pane) setShared(LAST, { ...shared(LAST), [tab]: pane }); };

// Called all the time by the headless copy of `panels`, and before the sidebar takes the keyboard.
export function noteTerminal() {
  const { tab, here } = inTab(), focused = here.find((p) => p.focused);
  if (focused) remember(tab, focused.pane);
}

export function gitSource() {
  const { tab, here } = inTab(), withAgent = new Set(agents().map((a) => a.pane));
  return here.find((p) => p.focused) ?? here.find((p) => p.pane === shared(LAST)?.[tab]) ?? here.find((p) => withAgent.has(p.pane)) ?? here[0];
}

// ---- the sidebar

const node = (n, id) => !n ? null : n.id === id ? n : (n.children ?? []).reduce((found, c) => found ?? node(c, id), null);

// The id of the panel in view, or null.
export function sideShown() {
  const root = layout(), panel = node(root, "panel");
  return panel && !panel.hidden ? PANELS.find((p) => p.block === node(root, "panel-body")?.active)?.id ?? null : null;
}

const FOCUS = "panels.focus";

// Every tab has its own sidebar (side-keeper.js): an opening says for which tab it is.
const askFocus = (id, tab = inTab().tab) => setShared(FOCUS, { id, tab, at: Date.now() });

export function openSide(id, tab) {
  noteTerminal();
  run("layout.select", { stack: "panel-body", child: PANELS.find((p) => p.id === id).block });
  run("layout.show", { id: "panel" });
  askFocus(id, tab);
}

export function closeSide() {
  run("layout.hide", { id: "panel" });
  const back = gitSource();
  if (back) run("pane.focus", { pane: back.pane });
}

// Asked by a panel's own clock: was it opened just now, so that it takes the keyboard? Once per opening.
export function takeFocus(id, panel) {
  const asked = shared(FOCUS);
  if (asked?.id !== id || asked.at === panel.focusedAt) return false;
  panel.focusedAt = asked.at;
  return Date.now() - asked.at < 2000;
}

// Almost the whole width, a strip of the terminal left, and back to the width it had. room: the width of both.
const STRIP = 300, USUAL = 460;
export const sideWidth = () => node(layout(), "panel")?.size?.px ?? USUAL;
const WIDE = "panels.wide"; // { px: widened to, back: the width before }
export const isWide = () => Math.abs(sideWidth() - (shared(WIDE)?.px ?? -100)) < 2; // dragged since: its width is the person's again
export function toggleWide(room) {
  if (isWide()) return run("layout.resize", { id: "panel", px: shared(WIDE).back });
  const px = Math.max(USUAL, Math.round(room - STRIP));
  setShared(WIDE, { px, back: sideWidth() < px - 40 ? sideWidth() : USUAL });
  run("layout.resize", { id: "panel", px });
}

// Opens a panel, or closes the sidebar when it is the one in view. A folder that isn't a repository gets a small
// drop-down offering to make one, not an empty panel: `under` the pressed button (its box in window points), in the
// middle when it came from a key.
export async function openById(id, under = null) {
  if (sideShown() === id) return closeSide();
  if ((id === "tasks" || id === "pr") && shared("contexts.of")?.[activeSpace()?.id] === "personal")
    return notify({ title: `${panelList().find((p) => p.id === id).name} is for Work spaces`, body: "Switch to a Work space to open it.", timeout: 4000 });
  const from = id === "git" ? gitSource() : null, on = activeSpace()?.machine ?? null;
  if (from) {
    const r = await exec("git", ["rev-parse", "--git-dir"], { cwd: from.cwd, on }).catch(() => null);
    if (r && r.code !== 0 && /not a git repository/i.test(r.stderr))
      return openOverlay({ mod: "git-panel", width: 300, height: 190, ...(under ? { kind: "popup", at: { x: under.x + under.width - 300, y: under.y + under.height + 6 } } : { kind: "dialog" }), props: { view: "init", cwd: from.cwd, on } });
  }
  openSide(id);
}

// The Git panel on a checkout, in the tab of a terminal standing in it if there is one. It stays there until the
// person goes to another terminal or folder.
export const GIT_AT = "panels.git";
export function gitAt(path) {
  // A worktree can lie inside another checkout: a terminal belongs to the innermost one.
  const all = [path, ...Object.values(shared("worktrees.index") ?? {}).flat().map((w) => w.path)];
  const home = (cwd) => all.filter((w) => cwd === w || cwd.startsWith(`${w}/`)).sort((a, b) => b.length - a.length)[0];
  const p = panes().find((x) => x.terminal && x.cwd && home(x.cwd) === path), space = p && spaces().find((s) => s.tabs.some((tb) => tb.id === p.tab));
  if (space) {
    askFocus("git", p.tab); // before the switch, so that the tab doesn't first get what it had
    run("space.select", { id: space.id });
    run("tab.select", { id: p.tab });
    run("pane.focus", { pane: p.pane });
    remember(p.tab, p.pane);
  }
  setShared(GIT_AT, { path, on: null, at: Date.now() });
  openSide("git", p?.tab);
}

// What the tab row knows of a space's folder (a repository until found otherwise, so nothing pops in late):
// { repo, n } (n: changed files), counted by the headless copy of this mod.
export const placeOf = (space) => shared("panels.places")?.[space?.id] ?? { repo: true, n: 0 };
