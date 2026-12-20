# Where things are kept

Every piece of state of the own mods, by kind. Code reaches each kind through one module:

| Kind | What goes there | Module |
|---|---|---|
| Files in the app home | the person's preferences and data, kept in git (dotfiles) | `lib/config/store.js` (`readJson` / `writeJson` / `updateJson`) |
| Shared state (`shared.json`, Herdr's) | live UI state several mods see; not in git | `lib/config/state.js` (`shared` / `setShared`, typed) |
| Keychain | tokens | `lib/config/secrets.js` |
| Terminal labels (`hc label`) | facts about one terminal that every window sees | `hc label`, read through `terminals()` |
| localStorage (`data/<mod>/`) | one view's own state (folds, the last tab) | `localStorage` |

## Files

| File | Owner | Holds | Read by |
|---|---|---|---|
| `workbench.json` | Workbench | agents (default, enabled, model, effort, permission), reviewer, keys, prefix, own commands, panels, usage, **services** (Bitbucket / Jira / Loop / Jenkins addresses, poll interval, review bot, task fields), **board** (first message) | every mod, through shared `workbench.config` (`lib/config/workbench.js`: `workbench()`, `services()`) |
| `worktrees.json` | Workbench | how worktrees are made (methods, default, per repository) | worktree dialogs, `lib/worktrees/actions.js`, Claude's worktree hook |
| `programs.json` | Workbench | how to start each agent (`run`), on top of Herdr's table | Herdr (`knownAgents()`) |
| `keys.json` | Workbench › Keys | direct keys | Herdr |
| `tasks.json` | bitbucket-pr | per task: links, Loop threads, hidden | Task tab, Loop watch |
| `board.json` | bitbucket-pr | the board's views | Tasks board |
| `contexts.json` | contexts | sidebar sections and the spaces in them | contexts |
| `data/reviews/*.json` | wt-review | local review comments, by checkout | Changes |
| `data/sessions.json` | agent-history | renamed and archived sessions | History |
| `data/agent-history.json`, `data/agents-live/`, `data/usage-claude.json` | Python readers and Claude hooks | caches of transcripts, live state and limits | `lib/py/agents.py` users |
| `data/plans/pending/` | `herdr-plannotator-open` | Plannotator reviews waiting | Inbox |
| `data/generated.json`, `data/workbench-sync.json` | `tools/sync.py` | what it generated and the fingerprint of its sources | eslint, `sync.py --check` |

Moved once into `workbench.json` when Workbench starts (`migrateAndPublish`): shared `bitbucket-pr.config` → `services`, `board.json` `firstMessage` → `board.firstMessage`.

## Keychain

Service `herdr-<service>`, account = the service's host: `herdr-bitbucket`, `herdr-jira`, `herdr-loop`, `herdr-jenkins` (`user:token`).

## Shared state keys

Listed in `lib/config/state.js` (`KEYS`, with types in `SharedState`); `tests/config/state-keys.test.js` fails on a key the code uses but the list doesn't have. `*` is a tab, a space or a folder. When Workbench starts it clears leftovers in the own namespaces and the entries of tabs that are gone (`staleKeys`).

| Key | Owner | Holds |
|---|---|---|
| `workbench.config` | workbench | workbench.json as the mods read it (lib/config/workbench.js) |
| `workbench.usage` | workbench | the agents' plan limits for the usage bar |
| `kit.chosen` | lib/ui/menu.js | the time of the last menu choice, so every mod redraws |
| `agents.live` | lib/agents/agent-live.js | what each agent is doing (model, context, background work) |
| `agents.sort` | my-sheet-side | how the Agents list is sorted |
| `agents.segment` | agent-history | Sessions or Inbox in the Agents block |
| `repo-files.options` | repo-files | the Files view options (hidden files, …) |
| `bitbucket-pr.config` | old | the services' settings before workbench.json; read once by the move, then cleared |
| `agent-history.historyAt` | lib/sidebar/needs-you.js | where the History row is, for its popover |
| `inbox.items` | agent-history | Plannotator reviews and asks waiting for the person |
| `inbox.open` | agent-history | a review to open now |
| `inbox.drafts` | agent-history | notes being written, by review |
| `inbox.attachments` | agent-history | pictures attached, by review |
| `inbox.answers` | agent-history | answers to :::question blocks, by review |
| `inbox.edits` | agent-history | the person's edits of a document, by review |
| `inbox.panes` | lib/panels | the pane showing each review |
| `reader.modes` | agent-history | the reader's markup and input modes |
| `reader.ask` | agent-history | a note popup to open |
| `reader.cmd` | agent-history | a command for a review's reader (send, approve) |
| `reader.ai` | agent-history | Ask AI sessions, by review |
| `reader.thread` | agent-history | Ask AI threads, by note |
| `reader.side` | agent-history | the reader's side tab |
| `reader.view` | agent-history | the reader's width (wide, focus, edit) |
| `bitbucket-pr.ask` | bitbucket-pr | open the Task settings to ask for a token |
| `bitbucket-pr.token-version` | bitbucket-pr | bumped when a token changes, so copies read it again |
| `bitbucket-pr.open-settings` | bitbucket-pr | open the Task settings |
| `bitbucket-pr.view` | bitbucket-pr | the Task tab's checkout and PR lookup |
| `bitbucket-pr.board-state` | bitbucket-pr | the board's view and selected card |
| `bitbucket-pr.open-task` | bitbucket-pr | a task to show on the Task tab |
| `bitbucket-pr.loop` | bitbucket-pr | Loop threads of each task, with unread counts |
| `bitbucket-pr.loop-links` | bitbucket-pr | Loop threads linked to a task by hand |
| `bitbucket-pr.review-goto` | bitbucket-pr | a PR review to open |
| `bitbucket-pr.review-goto.*` | bitbucket-pr | a PR review to open, by tab |
| `bitbucket-pr.review-state.*` | bitbucket-pr | a PR review window's selection and filters, by tab |
| `bitbucket-pr.sp*` | bitbucket-pr | the PR summary of each space, for the tab row |
| `contexts.config` | contexts | the sidebar sections (Work, Personal, …) |
| `contexts.of` | contexts | the section of each space |
| `contexts.why` | contexts | why a space is in its section |
| `contexts.ask` | contexts | a change asked of the contexts mod |
| `contexts.create` | contexts | the section a new space goes to |
| `contexts.removing` | contexts | the space being removed |
| `contexts.folded` | contexts | folded sections |
| `worktrees.index` | worktrees | each repository's checkouts |
| `worktrees.folded` | worktrees | spaces whose worktree rows are hidden |
| `worktrees.homes` | worktrees | the checkout each tab works in |
| `worktrees.shown` | worktrees | the checkout each space shows |
| `worktrees.last` | worktrees | the tab used last in each checkout |
| `git-panel.split` | lib/git-ui | files and diff side by side |
| `git-panel.left` | lib/git-ui | the file list's width |
| `git-panel.rows` | lib/git-ui | the history's height |
| `git-panel.*:*` | lib/git-ui | a checkout's commit message and running job, by machine:folder |
| `panels.last` | lib/panels | the panel each tab showed last |
| `panels.focus` | lib/panels | a panel asking for the keyboard |
| `panels.wide` | lib/panels | the side panel is wide |
| `panels.git` | lib/panels | the checkout the Git view is about |
| `panels.room` | my-sheet-tabs | the tab row's width |
| `panels.aside` | lib/panels | global panels beside the sidebar |
| `panels.places` | panels | each space's repository and changed files |
| `panels.toAgent` | lib/panels | a review to hand to an agent |
| `panels.tabs` | lib/panels | the side panel and width of each tab |
| `panes.stack` | lib/panels | tabs shown one pane at a time |
| `panes.mods` | lib/panels | which mod and props each mod pane has |
| `panes.asked` | lib/panels | mod panes being opened |
| `panes.floats` | lib/panels | mod panes floating as windows |
| `panes.work` | lib/panels | the Changes pane of each tab |
| `ports.data` | ports | listening ports and their checkouts |
| `space.icons` | workbench | each space's mark |
| `tabs.color` | ctx-menu | each tab's color |
