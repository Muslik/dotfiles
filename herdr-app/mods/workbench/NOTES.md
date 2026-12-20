# Workbench: как устроена кастомизация Herdr (записка для следующих сессий)

Herdr app (~/.config/herdr-app) — GPUI-приложение; весь интерфейс вокруг терминалов — JS-моды и раскладка.
Документация Herdr: `AGENTS.md`, `herdr.d.ts`, `gpui-kit.d.ts` в корне ~/.config/herdr-app.

## Моды (свои)
- `workbench/` — окно настроек (палитра «Workbench settings»): способы worktree, агенты (→ `programs.json`), иконки пространств, лимиты; строка лимитов под рабочей областью (props `{usage:true}`); наблюдатель обновлений (`{watch:true}`).
  - `workbench-config.js` — общий модуль: readJson/updateJson (с expected-текстом), методы worktree, agentArgv (флаги Claude/Codex), shellWords/shellLine.
  - `space-icons.js` + `space-icons/*.svg` — иконки пространств (`shared("space.icons")`).
  - `usage.py` — лимиты Claude (из `data/usage-claude.json`, пишет `~/.claude/hooks/usage-writer.py` через обёртку статус-строки) и Codex (файлы сессий).
  - `sync.py` — **сборка клонов встроенных модов** патчами по якорям + копии общих файлов. Запускать после правки любого общего файла: `python3 ~/.config/herdr-app/mods/workbench/sync.py` (`--check` — нужна ли пересборка).
- `worktrees/` — меню, Add worktree (Jira/ветка/имя, база только из списка, AgentPicker), Remove, запуск агента с моделью (`launch`), перенос агента в worktree (`move`), дерево сайдбара (`sidebar-tree.js` → копируется в my-sheet-side как `worktrees-tree.js`), точки входа (`worktrees-entry.js`).
- `bitbucket-pr/` — панель PR, окно ревью PR (`review.js`), доска задач Jira (`board.js`, `jira.js`).
- `contexts/` — секции (Work/Personal/свои) и **пространства как проекты**: `contexts.json` → `spaces` (секция), `projects` (имя, папка, место). Закрытое пространство возвращается само (`keepProjects`), кроме второго на ту же папку; насовсем — «Remove project…» / `⌃a shift-d`. Запросы — `shared("contexts.ask")`. Таймеры мода не должны зависеть от видимости окна.
- `wt-review/` — ревью изменений worktree с отправкой агенту (данные в `data/reviews/`), общая оболочка окна — `bitbucket-pr/review-core.js`.
- `git-panel/` — Git вместо панели Changes: кнопка Git в ряду табов, `⌃a g`, палитра «Git»; вкладка бокового сайдбара. Подробности — раздел «Git panel».
- `prefix-keys/` — tmux-префикс ctrl+a.

## Клоны встроенных модов (собирает sync.py, руками не править)
`my-sheet-side` (сайдбар), `my-sheet-tabs` (ряд табов), `my-new-menu` («+»), `my-picker` (Go to, cmd-p). Раскладка `layouts/my-main.json` тоже генерируется (helpers в `work-bottom`).
Правки клонов — только новыми патчами в `sync.py` (якорь должен встречаться ровно один раз).

## Правила, на которых уже обжигались
- В `render` нельзя: `cx.notify`, `InputState.new`/`TextareaState.new`, вызовы хоста. Состояния — в init/обработчиках; асинхронщина — `cx.spawn`; таймеры — `cx.timer.every`. `cx` не хранить.
- `writeTextFile(path, text, expected)` — expected обязателен (прошлый текст или null) → используйте `updateJson`.
- В QuickJS нет `structuredClone`.
- Дети скроллящихся колонок — `.flex_shrink_0()`, иначе строки наезжают.
- Мод импортирует только свои файлы; общие раскладываются sync.py (`COPIES`, `extra`).
- `herdr-app check <mod>` после каждой правки; живые снимки — `herdr-app shot`; открыть вид мода для проверки — `herdr-app do tab.new '{"mod":…,"props":…}'` и закрыть `tab.close {id, confirmed:true}`.
- Herdr запускает табы с командой через `zsh -lic '"$@"…'`: dotfiles не должны читать `$1` (fzf-git.sh уже обёрнут в zshrc).

## Хуки Claude Code (~/.claude/hooks, подключены в ~/.claude/settings.json)
- `worktree-guard.py` — не даёт править worktree «со стороны», требует EnterWorktree.
- `worktree-create.py` — WorktreeCreate через способ из `worktrees.json` (по репозиторию → по умолчанию).
- `worktree-remove.sh` — ничего не удаляет.
- `statusline-usage.sh` — обёртка статус-строки (оригинал Orca в `statusline-original.sh`) → лимиты для строки.

## Данные
`worktrees.json` (способы, по репозиториям: способ/база), `workbench.json` (агенты, ревьюер, лимиты), `board.json` (доска), `contexts.json`, `data/` (лимиты, ревью worktree, отпечаток sync).

## Идеи / следующее
- Git-панель: генерация сообщения коммита агентом (отложено), interactive rebase.

## Rendering limits (measured 2026-12-16)

- Herdr interrupts a `render` after 50 ms, and each nested view (`cx.new`) has its own 50 ms. The review window (`bitbucket-pr/review-core.js`, `mount`) is split into shell, tree, diff and "+"; change state through `redraw(cx)`, never a bare `cx.notify()`.
- Long lists draw only rows near the viewport (`near`, `watchScroll`); rows of unknown height (cards, the composer) are always drawn. Lay data out on load (`setDiff`, `fileTree`), not in `render`.
- A nested view isn't redrawn by live data (agents, shared state): `liveKey()` names what the parts depend on.
- While the Herdr window is covered (`window().visible === false`) nothing renders; `herdr-app shot` forces one frame. Live checks need repeated shots.

- `closeOverlay` cancels the overlay's `cx.spawn` tasks: code after the next `await` never runs. Do the work first, close last (`create` in `worktrees/add.js`, `performAndClose` in `worktrees/actions.js`).

## Sending comments to a busy agent

- Claude counts as `working` while only a background shell runs, so "wait until idle" could wait for a whole CI run. `takesMessage` (`wt-review/agent-link.js`): Claude and Codex get the message at once and queue it; others wait for idle; a `blocked` one always waits, since typing could answer its dialog.
- Several messages can be on their way (`awaits`). While the agent works, its REVIEW: line counts after two equal reads.

## Starting an agent from the review

- No agent in the worktree: the Send button becomes "Start agent" (`startPanel`, `startAgent` in `wt-review/local-review.js`). Drafts go in the agent's arguments, not typed, because a new folder first asks for trust; the reply is matched to the first agent that appears there.
- "Session" lists past sessions of the repo (`wt-review/sessions.py`: Claude and Codex, those that last worked in this worktree first). A Claude session that is open somewhere, or last worked in another worktree, continues as a copy (`--fork-session`): an interactive plain `--resume` goes back to the worktree it had entered, a fork stays (headless `-p` hides this).
- Dropdown lists are part of the flow (`widgets.js` `list`), never absolute: later siblings are drawn over an absolute one. Floating panels stop the wheel, or the diff behind scrolls too.

## Git panel (`git-panel/`)

- `git.js` — all git reads and short edits, no UI; `repo` is `{root, on}`, so it works on another machine too. Tests (git layer and the real panel class, UI and `hc` stubbed, temporary repositories only): `cd ~/.config/herdr-app/tests/git-panel && node --preserve-symlinks --preserve-symlinks-main --test --test-force-exit *.test.js`.
- `run.js` — commit, push, pull, merge, rebase, checkout run in a background `hc` terminal through the login shell (`zsh -lic`): hooks get the PATH and the Node version of `.nvmrc`, no 10-minute `exec` limit, Cancel is Ctrl+C.
- `panel.js` — state, one 80 ms clock (`watchScroll`), actions, dialogs, layout by width (<700: one column). One column at the left, files and the commit form over the history; both borders are dragged (`divider`), sizes in `shared("git-panel.left")` and `"git-panel.rows"`. `history.js`, `files.js` (list + commit form), `diff.js`, `conflicts.js`, `graph.js` draw. `branches.js` and menus are popups: what they pick goes through `registry.js` and `panel.act()`, because a popup's tasks end with it.
- A conflict's sides go by branch name: in a rebase git's "ours" is the new base. The editor's text is the only truth; cards are parsed from its markers.
- It is opened by `panels/panels.js` (see below).
- `herdr-app check` doesn't run dialogs, popups or later states (`div().occlude()` doesn't exist, `paint_path` is on the global `window`, not `cx`): look at live shots. While the window is covered, the panel doesn't poll.
- A branch picked in the list is only looked at (`show`): its worktree is brought into the panel, or its history is shown (`view`) with the checkout untouched. Checkout, merge, rebase are behind `›`.
- The panel goes where its terminal goes (`gitSource()`, `goWithTerminal`). Anything offered earlier (menu, popup, dialog) is pinned to its repository by `still(repo)`; steps after an `await` run inside `hold()`, which keeps the panel from switching.
- sync.py turns off Herdr's nesting of worktree spaces in the sidebar: a space is a project, and `cd` into a worktree must not move it. The tree under it shows a row per checkout with a terminal in the space (branch only, the shown one marked; agents get a card) and always the main checkout (`primary`). A worktree is a place with its own tabs: `tabPlaces` (`worktrees-entry.js`) says where each tab belongs (its first terminal's checkout, sticky outside the project), `worktree-tabs.js` makes the tab row show one worktree's tabs and gives the keys (`layout:my-main` in keys.json, prefix keys) commands that stay among them. A click is `goToWorktree`: the tab last shown there, else a new one. Long worktree lists are the `pick` view (`worktrees/pick.js`): filter, every checkout, open ones are gone to.
- The worktree review (`wt-review`) is the Changes button of the tab row, beside Git (`openById` in `panels/panels.js`, also `⌃a r` / `⌃a g`); Changes shows only in a git repository, Git always (outside one it opens a drop-down with `git init`). Changes keeps one review per worktree looked at (`wt-review/main.js`). The worktree menu and the agent card open the Git panel of that checkout (`gitAt` in `panels/panels.js`). Popup menus of `worktrees` (`menuView`): arrows and Enter work, `openIn: path` is the submenu of installed editors.

## Panels, keys, agent history

- The sidebar at the right (layout column `panel`, stack `panel-body`, built by `patch_layout`) holds every panel as a tab: Files, Changes, Git, Tasks, PR; there are no panes or windows of them. Every tab has its own: open or not, which panel, how wide (`panels/side-keeper.js`, asked by `keepPanel` on each render of my-sheet-tabs, kept in `shared("panels.tabs")`, tests in `tests/panels`). A panel without a use in the folder (Git and Changes without a repository, Tasks, PR) steps aside and comes back; one opened on purpose stays. Each follows the terminal in use by its own clock through `gitSource()`, only while it is in view (`sideShown()`), and takes the keyboard when opened (`takeFocus`). `gitAt(path)` shows a named checkout until the terminal changes. The button after the tabs widens it (`toggleWide`). The × after it closes it, and the open panel keeps its button even where the space has no use for it.
- Agents is `global` in `PANELS`: its own column `agents-dock` right of `panel`, the same on every tab (SideKeeper ignores it); `openById("agents")` toggles it, `panelShown(id)` says what is in view for both kinds. Below 1100 px of sheet (`shared("panels.room")`, from my-sheet-tabs) a tab's panel puts it aside and closing brings it back (`fitGlobal`). `shared("inbox.items")` (agent-history's `inbox-watch`) gives the Agents count and dot, the «◆ Review/Diff» pills on agents and tabs (click: `openInbox`) and the count on a space in the rail. A hot reload doesn't refresh the sidebar and tab-row clones; `layout.switch` away and back does.
- `panels/panels.js` is the one list of the buttons at the right of the tab row (order, names) and the only code that opens or closes them; `panels/keymap.js` is every action after the prefix with its default key. sync.py copies both into the mods that use them. `panels/main.js` is headless: commands `panels.<id>` for keys and the palette, and the count of changed files (`shared("panels.places")`).
- Choices live in `workbench.json` (`panels`, `prefix`, `keys`, `commands`) and reach the mods as `shared("workbench.config")`, published by the Workbench on Save and by its headless copy at start.
- Recording a key (`workbench/keys-view.js`): keys bound in keys.json would act instead of reaching the window, so for that moment a `mod:workbench` section sends them to it as `workbench.rec-N`. It is removed after, on close, and when the Keys section loads. Save writes only the changed keys onto the file as it is then; `data/keys-baseline.json` keeps the keys from before the first change.
- `agent-history/index.py` reads every agent's own storage (Claude's logs with a cache in `data/agent-history.json`, Codex's and OpenCode's databases, packed Codex logs through `zstd`, search through `rg -z`; Pi's, Gemini's and Antigravity's files). A session is grouped under the main checkout of the folder it is in now (`add_projects`; removed worktrees by their path). Names given here and the archive of agents without one are in `data/sessions.json`.
- `ctx-menu/` draws the right-click menus of terminals (layout root `terminal_menu`) and tabs.
- Tests: `tests/workbench` (node, as in `tests/git-panel`), `tests/agent-history/test_index.py` (python3, a made-up HOME).

## AI review bot in the PR panel

- `bitbucket-pr/review-bot.js` runs the script from the panel's settings (`reviewBot`, default `acr.py` of the harness skill auto-code-review; no file, no row): `status KEY --pr URL --json`, `run KEY --post`. Polled while the PR panel is in view (2 min, 20 s while the bot works); a run started here is followed to its verdict and ends in a notification. `botState` is tested in `tests/panels`.
- A run is seen by colleagues and a rejection reopens the Jira task: never start one for a test.

## Jira task in the PR panel

- `bitbucket-pr/task.js` (block and its settings), `lib/clients/jira-data.js` (pure, tested in `tests/clients/jira-data.test.js`). In the code only what every Jira has; other fields are chosen in the panel's settings from `/rest/api/2/field` and kept by id in `shared("bitbucket-pr.config").taskFields` (`{ id, name, long, warn }`).
- Why a task was sent back comes from `acr.py why KEY`, asked once per status. Fields a transition needs but Jira doesn't announce are known only from its refusal, shown as it is.
- A click opens the task on the board (`shared("bitbucket-pr.open-task")`): alone, with a way back to the PR (`from`, `solo` in `board.js`); the Tasks button brings the whole board.

## Tasks: search and settings

- `board.json` holds the person's views, boards and first message; `DEFAULT_BOARD` in `board.js` has only what any Jira can show. Tasks open with `defaultView`; a view picked by hand lasts until the app or the mod restarts.
- A view of a Jira board takes that board's own columns (`entry.columns`), JQL views those of `columnsBoard` (or group by status). At most 500 tasks of a board are loaded.
- Search: `findJql` (`lib/clients/jira-data.js`, tested) and `find` (`lib/clients/jira.js`): a key or link, a number alone (Jira's issue picker), or words, the name before the whole text. What is loaded already shows at once. `/` goes to the search, arrows and Enter pick, Esc clears.
