# herdr-app: my Herdr setup

Herdr redraws itself from this folder (`~/.config/herdr-app` → `~/dotfiles/herdr-app`). Herdr's own reference is
`AGENTS.md` (rewritten by Herdr on every start); notes for agents working here are in `AGENTS.local.md`; where every
piece of state lives is in [storage.md](storage.md). The UI kit is browsable live: palette → **UI kit gallery**.

## Map

**Mods** (`mods/<name>/`, mine; Herdr's shipped mods are read-only and not listed):

| Mod | What it is |
|---|---|
| `bitbucket-pr` | the **Task** tab (Jira task, its chain to the epic, Docs, the PR, Jenkins builds, Loop threads), the **Tasks** board, the PR review window |
| `wt-review` | the **Changes** pane: local review of a worktree, Ask, the git bar, history (`lib/git-ui`) |
| `agent-history` | **Needs you** (Plannotator reviews and asks), the review reader, **History** of agent sessions |
| `repo-files` | the **Files** panel |
| `workbench` | **Workbench** settings (agents, worktrees, keys, panels, usage), the usage bar, live agent state |
| `worktrees` | worktree dialogs (add, remove, launch an agent) |
| `panels` | headless: panel routing, Stack / Split, mod panes, float; runs `panels.*` commands |
| `prefix-keys` | the tmux-like prefix (⌃A) and the executor of every action (`prefix-keys.<action id>`) |
| `ctx-menu` | the terminal and tab menus |
| `contexts` | sidebar sections (Work, Personal) and moving spaces between them |
| `ports` | listening ports in the bottom bar |
| `float` | the bar of a pane floating as a window |
| `kit-gallery` | every kit component, live |
| `my-*` | **generated** copies of Herdr's sidebar, tab row, pane header, + menu and picker with my patches (`tools/sync.py`) |

**Shared code** (`lib/`, copied into the mods that import it; Python runs from here directly):

| Folder | What |
|---|---|
| `lib/ui` | the kit: `tokens` (scale, `colors()`, `tint()`, `mono()`), `icons` (Lucide by name, `programIcon`, `brand`), `controls` (buttons, badges, segments, tabs, fields, rows, empty states), `popover` (`withKit`, `togglePopover`, `openDialog`), `menu`, `dialog` (`confirm`, `prompt`) |
| `lib/actions` | the registry of actions: prefix keys, palette, menus, Workbench › Keys |
| `lib/agents` | agent providers (start, resume, fork, read-only ask, send), the agent picker, live agent rows |
| `lib/config` | `store` (JSON files), `workbench` (workbench.json, services), `state` (typed shared keys), `secrets` (Keychain) |
| `lib/clients` | git, http (auth, errors, token cache), Jira, Bitbucket, Loop, Jenkins, Plannotator, and their pure data helpers |
| `lib/panels` | which panel shows where, Stack / Split, floats, the Changes pane |
| `lib/git-ui` | the Changes pane's git views (files, diff, history, branches, conflicts, background jobs) |
| `lib/review` | the diff review core shared by Changes and the PR window |
| `lib/worktrees` | worktree facts, the sidebar tree, worktree tabs, menu actions |
| `lib/sidebar` | Needs you rows and section headers for the sidebar clone |
| `lib/py` | `agents.py`: reading Claude and Codex sessions for the Python helpers |

**Assets**: `assets/icons` (Lucide only), `assets/brand` (brand marks). **Tools**: `tools/sync.py` (copies and clones),
`tools/check.mjs` (`npm run check`), `tools/typecheck.mjs` (type ratchet), `tools/icons.mjs` (icon set).

## How data flows

- **Preferences**: `workbench.json` → Workbench publishes it as shared `workbench.config` → every mod reads it
  synchronously (`workbench()`, `services()`). Saving writes the file and publishes again.
- **Live state between mods**: shared keys (`lib/config/state.js`), typed and listed with their owner.
- **Facts about a terminal** seen by every window: terminal labels (`hc label`), read through `terminals()`.
- **Shared code**: `lib/` → `python3 tools/sync.py` → `mods/<mod>/lib/` (only what each mod imports; generated, not in
  git; git hooks rebuild it after checkout and merge). The same run rebuilds the `my-*` clones from Herdr's mods.
- **Reload**: Herdr reloads a mod when its files change. The first edit after a quiet spell shows in seconds; the next
  ones to the same mod can take up to a minute. Not caused by `~/.config/herdr-app` being a symlink: through the
  symlink every edit still arrives, only late. If nothing shows after a minute, `herdr-app do app.restart`
  (terminals keep running).

## How to add…

- **An action or a key**: one record in `lib/actions/registry.js` (`id`, `label`, `group`, `prefix`, `palette`,
  `menus`, `run(ctx)`), then `python3 tools/sync.py`. It appears in the prefix popup, the palette, its menus (with
  the key hint) and Workbench › Keys. A direct key: bind `"prefix-keys.<id>"` in `keys.json` (or Workbench › Keys).
- **A panel**: add it to `lib/panels/list.js` `PANELS`; its block in the layout comes from the `my-main` patches in
  `tools/sync.py`. It gets a prefix key and a palette entry from the registry's panel rows.
- **An agent**: one entry in `lib/agents/providers.js` (how it starts, resumes, forks, asks read-only); the picker,
  History, the board and Workbench pick it up. Its sessions for History: `lib/py/agents.py` and
  `mods/agent-history/index.py`.
- **An icon**: `node tools/icons.mjs add <lucide-name>`, then `icon("<lucide-name>")`.
- **A kit component**: in `lib/ui/controls.js` (strictly typed), shown in `mods/kit-gallery`, tested in
  `tests/ui/kit.test.js`.
- **A shared key**: list it in `lib/config/state.js` (`KEYS` and `SharedState`); the test fails on an unlisted one.
- **A setting**: a field in `workbench.json`, typed in `lib/config/workbench.js`, read with `workbench()`.

## Checks

`npm run check` runs, in order: `sync.py --check` (copies match their sources), no hand copies (two tracked files with
the same code), eslint (no popups past the kit, no icon paths under `mods/`, no hex colors or alpha suffixes, no `../`
imports in mods), prettier, the type ratchet (no file may gain type errors; `npm run typecheck -- --update` after
fixing some), the strict kit typecheck, vitest, Python tests, `herdr-app check` of every own mod and clone,
`herdr-app status`. The dotfiles pre-commit hook runs the fast part for commits that touch `herdr-app/`.
