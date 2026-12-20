import { exec, run, spaces, panes, notify, openOverlay, readTextFile, appHome, setShared } from "herdr";
import { keyOf } from "./worktrees-git.js";
import { methodOf, fill } from "../config/workbench-config.js";
import { gitAt } from "../panels/panels.js";
import { goToWorktree } from "./worktrees-entry.js";

const q = (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;
const BUSY = new Set(["working", "blocked"]);
const SHELL = ["sh", "-c", 'exec "${SHELL:-zsh}" -l'];

export const appName = (app) => (app === "claude-code" ? "claude" : app ?? "shell");

export const loadSaved = () => readTextFile(`${appHome()}/worktrees.json`).then((s) => JSON.parse(s)).catch(() => ({}));

// A tab in a project's space that makes (or attaches) the worktree with the configured tool, then
// runs argv in it. When the worktree isn't there after it, a
// shell stays with the error on screen; when only its setup (installing packages) failed, argv still runs.
/**
 * @param {{ tool: any, space?: string, main: string, branch: string, create?: boolean, base?: string, name?: string, argv?: string[] }} options
 */
export function worktreeTab({ tool, space, main, branch, create, base, name, argv }) {
  const vars = { branch, base: base || tool.base, repo: main.split("/").at(-1), main, dir: tool.dir };
  const script = [
    'make="$1"; where="$2"; shift 2',
    'd=$(sh -c "$where" 2>/dev/null)',
    'if [ ! -d "$d" ]; then',
    '  sh -c "$make"; code=$?; d=$(sh -c "$where" 2>/dev/null)',
    '  [ $code -eq 0 ] || [ ! -d "$d" ] || { echo; echo "The worktree is there, but its setup failed (see above): $make"; echo; }',
    'fi',
    '[ -d "$d" ] || { echo; echo "Worktree not created: $make"; exec "${SHELL:-zsh}" -l; }',
    'cd "$d" && exec "$@"',
  ].join("\n");
  run("tab.new", { space, name: name || keyOf(branch) || branch, folder: main,
    argv: ["sh", "-c", script, "sh", fill(create ? tool.create : tool.attach, vars), fill(tool.path, vars), ...(argv?.length ? argv : SHELL)], focus: true });
}

export function openTab({ space, path, branch }) {
  run("tab.new", { space, name: keyOf(branch) || branch, folder: path, argv: SHELL, focus: true });
}

// Moves what runs in a pane to another checkout, the way that program can:
// Claude moves its own session (EnterWorktree / ExitWorktree), a shell cd's, anything else restarts there.
export async function move({ pane, target }) {
  const p = panes().find((x) => x.pane === pane);
  if (!p?.terminal) return notify({ title: "Nothing to move", body: "The pane has no terminal.", level: "warning" });
  const app = p.app;
  if (app === "claude-code") {
    if (BUSY.has(p.status)) return notify({ title: "Claude is busy", body: "Move it when it waits for you.", level: "warning" });
    const text = target.main ? "Вернись в основной чек-аут: вызови ExitWorktree (action: keep) и продолжай там."
      : target.create ? `Создай worktree и перейди в него: вызови EnterWorktree с name=${target.branch} и продолжай там.`
        : target.attach ? `Подключи ветку ${target.branch} как worktree (EnterWorktree с name=${target.branch} — хук подключит существующую ветку) и продолжай там.`
          : `Перейди в worktree: вызови EnterWorktree с path=${target.path} и продолжай там.`;
    return send(p.terminal, text);
  }
  const tool = methodOf(await loadSaved(), target.method);
  const vars = target.mainPath && { branch: target.branch, base: target.base || tool.base, repo: target.mainPath.split("/").at(-1), main: target.mainPath, dir: tool.dir };
  if (!app) {
    const text = target.create || target.attach
      ? `${fill(target.create ? tool.create : tool.attach, vars)} && cd "$(${fill(tool.path, vars)})"` : `cd ${q(target.path)}`;
    return send(p.terminal, text);
  }
  const space = spaces().find((s) => s.tabs.some((tb) => tb.id === p.tab));
  const argv = await foregroundArgv(p.terminal) ?? [app];
  if (target.create || target.attach) worktreeTab({ tool, space: space?.id, main: target.mainPath, branch: target.branch, create: Boolean(target.create), base: target.base, argv });
  else run("tab.new", { space: space?.id, name: keyOf(target.branch) || target.branch, folder: target.path, argv, focus: true });
  notify({ title: `${appName(app)} started in ${target.branch}`, body: "A new session: this program can't carry the conversation over.", level: "info" });
}

async function send(terminal, text) {
  const r = await exec("hc", ["send", terminal, text]).catch((e) => ({ code: 1, stderr: String(e) }));
  if (r.code !== 0) notify({ title: "Couldn't send to the terminal", body: r.stderr.trim(), level: "error" });
}

async function foregroundArgv(terminal) {
  const r = await exec("hc", ["get", terminal, "--json"]).catch(() => null);
  try { return JSON.parse(r.stdout).foreground?.argv ?? null; } catch { return null; }
}

export function openDialog(view, props, height) {
  openOverlay({ mod: "worktrees", kind: "dialog", width: 560, height, props: { view, ...props } });
}

// Menu items carry plain data (lib/worktrees menus build them; kitItems turns them into the kit's items); this runs one.
export function perform(action, cx) {
  if (action.type === "run") run(action.name, action.args ?? {});
  else if (action.type === "copy") cx.write_to_clipboard(action.text);
  else if (action.type === "ask") setShared(action.key, { ...action.value, at: Date.now() });
  else if (action.type === "url") cx.open_url(action.url);
  else if (action.type === "go") goToWorktree(action.space, action);
  else if (action.type === "open-tab") openTab(action);
  else if (action.type === "move") return move(action);
  else if (action.type === "git") gitAt(action.path);
  else if (action.type === "open-in") return exec("open", action.app ? ["-a", action.app, action.path] : [action.path])
    .then((r) => { if (r.code !== 0) notify({ title: `Couldn't open ${action.app ?? "Finder"}`, body: r.stderr.trim(), level: "error" }); });
  else if (action.type === "add") openDialog("add", action, 760);
  else if (action.type === "remove") openDialog("remove", action, 330);
  else if (action.type === "focus") {
    if (action.space) run("space.select", { id: action.space });
    if (action.tab) run("tab.select", { id: action.tab });
    run("pane.focus", { pane: action.pane });
  }
}

// Editors "Open in" offers, those installed; asked once, then known for the next menus.
const EDITORS = ["Cursor", "Visual Studio Code", "Zed", "PhpStorm", "WebStorm", "IntelliJ IDEA", "Sublime Text"];
let editors = null;
function installedEditors() {
  if (!editors) {
    editors = [];
    exec("sh", ["-c", 'for a in "$@"; do [ -d "/Applications/$a.app" ] && echo "$a"; done; exit 0', "sh", ...EDITORS])
      .then((r) => (editors = (r?.stdout ?? "").split("\n").filter(Boolean)))
      .catch(() => {});
  }
  return editors;
}

// The old icon names these items carry, as Lucide names.
const ICONS = { "tab-plus": "plus", trash: "trash-2", ext: "external-link", "mods/workspace-chrome/git-branch.svg": "git-branch" };
const iconOf = (name) => (name ? (ICONS[name] ?? name) : undefined);

/** Runs an action from a menu: what takes time keeps the menu (the kit closes it when the promise settles). */
const runAction = (action, cx) =>
  Promise.resolve(perform(action, cx)).catch((e) => notify({ title: "Couldn't do that", body: String(e?.message ?? e), level: "error" }));

/**
 * Menu items that carry data ({ label, icon, hint, action, openIn, … }) as the kit's items: each runs its action,
 * `openIn: path` becomes an "Open in" submenu (Finder and the installed editors).
 * @param {any[]} items
 * @returns {import("../ui/menu.js").MenuItem[]}
 */
export function kitItems(items) {
  return items.map((it) => ({
    label: it.label,
    icon: iconOf(it.icon),
    hint: it.hint || undefined,
    danger: it.danger,
    disabled: it.disabled,
    separated: it.separated,
    pinned: it.pinned,
    ...(it.openIn
      ? {
          items: [
            { label: "Finder", icon: "folder-open", onSelect: (cx) => runAction({ type: "open-in", path: it.openIn }, cx) },
            ...installedEditors().map((app) => ({ label: app, icon: "external-link", onSelect: (cx) => runAction({ type: "open-in", app, path: it.openIn }, cx) })),
          ],
        }
      : it.action
        ? { onSelect: (cx) => runAction(it.action, cx) }
        : {}),
  }));
}
