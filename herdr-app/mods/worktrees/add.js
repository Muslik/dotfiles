import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, spaces, panes, exec, closeOverlay, openOverlay } from "herdr";
import { shared } from "./lib/config/state.js";
import { methodsOf, methodOf, defaultMethodId, nameError } from "./lib/config/workbench-config.js";
import { readJson, updateJson } from "./lib/config/store.js";
import { jira, readJiraToken, DEFAULT_JIRA } from "./lib/clients/jira.js";
import { AgentPicker } from "./lib/agents/agent-picker.js";
import { RADIUS, TEXT, mono, colors } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { button, failure, field, iconButton, loading, row, select, tabs } from "./lib/ui/controls.js";
import { openMenu } from "./lib/ui/menu.js";
import { slug } from "./lib/worktrees/slug.js";
import { worktreeTab, move } from "./actions.js";
import { keyOf } from "./lib/worktrees/worktrees-git.js";
import { services } from "./lib/config/workbench.js";
import { git } from "./lib/clients/git.js";

/** @typedef {any} El */
/** @typedef {any} Cx */
/** @typedef {Record<string, import("./lib/ui/tokens.js").Color>} Theme */
/** @typedef {import("herdr").SpaceInfo} SpaceInfo */
/** @typedef {import("herdr").ExecResult} ExecResult */
/** @typedef {import("./lib/config/workbench-config.js").SavedMethods} SavedMethods */
/** @typedef {Awaited<ReturnType<ReturnType<typeof jira>["search"]>>[number]} Task a Jira task as a card */
/** @typedef {{ space: SpaceInfo, main: string, repo: string }} RepoSpace a space in a git repository, with its main checkout */
/** @typedef {{ id: string, label: string, mono?: boolean, hint?: string, icon?: El }} Suggestion */

/** @param {Theme} t @param {string} text @param {El} [aside] */
const caption = (t, text, aside) =>
  h_flex()
    .mb(6)
    .items_center()
    .child(div().flex_1().text_size(TEXT.meta).text_color(t.dim).child(text))
    .when(Boolean(aside), (el) => el.child(aside));

/** @param {Theme} t @param {string} id @param {Suggestion[]} items @param {(it: Suggestion, cx: Cx) => void} onPick */
const suggestions = (t, id, items, onPick) =>
  v_flex()
    .id(`${id}-wheel`)
    .on_scroll_wheel((/** @type {unknown} */ _e, /** @type {Cx} */ cx) => cx.stop_propagation())
    .child(
      v_flex()
        .id(id)
        .max_h(260)
        .overflow_y_scroll()
        .p(4)
        .rounded(RADIUS.menu)
        .border_1()
        .border_color(t.input)
        .bg(t.popover)
        .shadow_lg()
        .children(
          items.length
            ? items.map((it, n) =>
                row(`${id}-${n}`, {
                  icon: it.icon,
                  title: it.mono ? div().font_family(mono()).child(it.label) : it.label,
                  meta: it.hint,
                  onClick: (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => onPick(it, cx),
                }).flex_shrink_0(),
              )
            : [div().px(8).py(6).text_size(TEXT.body).text_color(t.dim).child("Nothing matches")],
        ),
    );

const inside = (/** @type {string | undefined} */ path, /** @type {string} */ root) => Boolean(path) && (path === root || path.startsWith(`${root}/`));

// Spaces whose terminals are in a git repository, with that repository's main checkout.
/** @returns {RepoSpace[]} */
function spaceRepos() {
  const index = shared("worktrees.index") ?? {};
  return spaces()
    .map((s) => {
      const cwd = panes().find((p) => p.cwd && s.tabs.some((tb) => tb.id === p.tab))?.cwd;
      const main = Object.keys(index).find((m) => index[m].some((w) => inside(cwd, w.path)));
      return main ? { space: s, main, repo: main.split("/").at(-1) } : null;
    })
    .filter(Boolean);
}

// Add worktree: where (space), how (method), from what (a Jira task, an existing branch, a new name),
// on which base (only a branch that exists), and what runs in the new tab.
/** The Add worktree dialog (or, with props.movePane, Move to a new worktree): its form state and view. */
export class AddWorktree {
  /** @param {Cx} cx the dialog view's */
  constructor(cx) {
    const p = props() ?? {};
    this.movePane = p.movePane ?? null;
    this.repos = spaceRepos();
    this.target = this.repos.find((r) => r.space.id === p.space) ?? this.repos.find((r) => r.main === p.main) ?? this.repos[0] ?? null;
    /** @type {string} */
    this.source = "jira";
    /** @type {"base" | "branch" | null} */
    this.opened = null; // which suggestion list is open: base | branch
    /** @type {SavedMethods} */
    this.saved = {};
    /** @type {string} */
    this.method = "git";
    /** @type {string[] | null} */
    this.refs = null; // base candidates: local and origin/* branches
    /** @type {string | null} */
    this.base = null; // picked base (must come from refs)
    /** @type {string | null} */
    this.existing = null; // picked existing branch
    /** @type {Task[] | null} */
    this.tasks = null;
    /** @type {string | null} */
    this.taskError = null;
    /** @type {string | null} */
    this.error = null;
    this.creating = false;
    this.pendingReload = false;
    this.baseInput = InputState.new({ placeholder: "Search branches" });
    this.branchSearch = InputState.new({ placeholder: "Search branches" });
    this.taskSearch = InputState.new({ placeholder: "Search my Jira tasks" });
    this.nameInput = InputState.new({ placeholder: "branch name" });
    for (const [state, which] of /** @type {[InputState, "base" | "branch" | "task" | null][]} */ ([
      [this.baseInput, "base"],
      [this.branchSearch, "branch"],
      [this.taskSearch, "task"],
      [this.nameInput, null],
    ])) {
      state.on("change", (_e, cx) => {
        if (which === "base" && this.baseInput.value() !== this.base) this.base = null;
        if (which === "branch" && this.branchSearch.value() !== this.existing) this.existing = null;
        if (which && which !== "task") this.opened = which;
        cx.notify();
      });
      if (which && which !== "task")
        state.on("focus", (_e, cx) => {
          this.opened = which;
          cx.notify();
        });
    }
    this.picker = this.movePane ? null : new AgentPicker(cx);
    cx.spawn(async (/** @type {Cx} */ cx) => {
      this.saved = /** @type {SavedMethods} */ ((await readJson("worktrees.json")).data);
      this.method = this.saved.repos?.[this.target?.main]?.method ?? defaultMethodId(this.saved);
      await this.loadRefs();
      cx.notify();
      await this.loadTasks();
      cx.notify();
    });
  }

  /** Base candidates of the target's repository, and the base picked from them. */
  async loadRefs() {
    if (!this.target) return;
    const main = this.target.main;
    const [refs, head] = await Promise.all([
      git(["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads", "refs/remotes/origin"], { cwd: main }),
      git(["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"], { cwd: main }),
    ]).catch(() => /** @type {(ExecResult | null)[]} */ ([null, null]));
    this.refs = (refs?.stdout ?? "")
      .split("\n")
      .map((s) => s.trim())
      .filter((s) => s && s !== "origin" && s !== "origin/HEAD");
    const remembered = this.saved.repos?.[main]?.base;
    const fallback = (head?.stdout ?? "").trim().replace(/^origin\//, "") || "master";
    this.setBase([remembered, fallback, `origin/${fallback}`].find((b) => b && this.refs.includes(b)) ?? null);
  }

  /** @param {string | null} ref */
  setBase(ref) {
    this.base = ref;
    this.baseInput.set_value(ref ?? "");
  }

  /** The person's open Jira tasks, or why they can't be read. */
  async loadTasks() {
    try {
      const server = services().jira;
      const token = await readJiraToken(server);
      if (!token) {
        this.taskError = "Connect Jira on the task board first";
        return;
      }
      this.tasks = await jira(server, token).search(
        "(assignee = currentUser() OR Reviewer = currentUser()) AND statusCategory != Done ORDER BY updated DESC",
        100,
      );
    } catch (e) {
      this.taskError = String(/** @type {Error} */ (e)?.message ?? e);
    }
  }

  close() {
    closeOverlay(props()?.overlay);
  }

  /** @param {Theme} t @param {Cx} cx @returns {El} */
  render(t, cx) {
    const c = colors();
    if (this.pendingReload) {
      this.pendingReload = false;
      this.reload(cx);
    }
    const m = methodOf(this.saved, this.method),
      methods = methodsOf(this.saved),
      star = defaultMethodId(this.saved);
    const taken = new Set((shared("worktrees.index")?.[this.target?.main] ?? []).map((w) => w.branch));
    const filter = (/** @type {string} */ q, /** @type {string[]} */ names) => names.filter((n) => !q || n.toLowerCase().includes(q.toLowerCase())).slice(0, 8);
    const branchIcon = () => icon("git-branch", { color: t.dim });
    const name = this.nameInput.value().trim();
    const nameBad = this.source !== "branch" && name ? nameError(m, name) : null;
    const input = (/** @type {InputState} */ state) => Input.new(state).w_full().text_color(t.foreground);

    const sourceBody =
      this.source === "branch"
        ? v_flex()
            .relative()
            .child(field("wa-existing", input(this.branchSearch), { monospace: true }))
            .when(this.opened === "branch" && !this.existing, (el) =>
              el.child(
                suggestions(
                  t,
                  "wa-existing-list",
                  filter(
                    this.branchSearch.value().trim(),
                    (this.refs ?? []).map((r) => r.replace(/^origin\//, "")).filter((r, i, all) => all.indexOf(r) === i && !taken.has(r)),
                  ).map((r) => ({ id: r, label: r, mono: true, icon: branchIcon() })),
                  (it, cx) => {
                    this.existing = it.id;
                    this.branchSearch.set_value(it.id);
                    this.opened = null;
                    cx.notify();
                  },
                ).mt(4),
              ),
            )
        : v_flex()
            .gap(8)
            .when(this.source === "jira", (el) => {
              const q = this.taskSearch.value().trim().toLowerCase();
              const shown = (this.tasks ?? []).filter((x) => !q || x.key.toLowerCase().includes(q) || x.summary.toLowerCase().includes(q)).slice(0, 6);
              return el.child(field("wa-task", input(this.taskSearch), { icon: "search" })).child(
                this.taskError
                  ? failure(this.taskError, {
                      retryLabel: "Retry",
                      retry: (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
                        this.taskError = null;
                        this.tasks = null;
                        cx.notify();
                        cx.spawn(async (/** @type {Cx} */ cx) => {
                          await this.loadTasks();
                          cx.notify();
                        });
                      },
                    })
                  : this.tasks === null
                    ? loading("Loading your tasks…")
                    : suggestions(
                        t,
                        "wa-tasks",
                        shown.map((x) => ({
                          id: x.key,
                          label: x.summary,
                          hint: x.status,
                          icon: div().w(84).flex_none().font_family(mono()).text_size(TEXT.meta).text_color(t.muted).child(x.key),
                        })),
                        (it, cx) => {
                          const task = this.tasks.find((x) => x.key === it.id);
                          this.nameInput.set_value(`${task.key}-${slug(task.summary)}`);
                          cx.notify();
                        },
                      ),
              );
            })
            .child(
              v_flex()
                .child(
                  caption(
                    t,
                    "Branch name",
                    m.pattern
                      ? div()
                          .text_size(TEXT.meta)
                          .text_color(t.dim)
                          .child(m.patternHint || m.pattern)
                      : null,
                  ),
                )
                .child(field("wa-name", input(this.nameInput), { monospace: true, invalid: nameBad })),
            );

    const baseRow = v_flex()
      .relative()
      .child(caption(t, "Base — an existing branch"))
      .child(field("wa-base", input(this.baseInput), { monospace: true, invalid: !this.base && this.refs !== null ? "pick one" : null }))
      .when(this.opened === "base" && !this.base, (el) =>
        el.child(
          suggestions(
            t,
            "wa-base-list",
            filter(this.baseInput.value().trim(), this.refs ?? []).map((r) => ({ id: r, label: r, mono: true, icon: branchIcon() })),
            (it, cx) => {
              this.setBase(it.id);
              this.opened = null;
              cx.notify();
            },
          ).mt(4),
        ),
      );

    return v_flex()
      .size_full()
      .p(18)
      .gap(14)
      .on_key_down((/** @type {any} */ e, /** @type {Cx} */ cx) => {
        if (e.keystroke === "cmd-enter") {
          cx.stop_propagation();
          this.create(cx);
        }
      })
      .child(
        h_flex()
          .flex_none()
          .items_center()
          .child(
            div()
              .flex_1()
              .text_size(15)
              .font_semibold()
              .child(this.movePane ? "Move to a new worktree" : "Add worktree"),
          )
          .child(iconButton("wa-settings", "settings", "Workbench settings", () => this.openSettings())),
      )
      .child(
        v_flex()
          .id("wa-body")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .gap(14)
          .children(
            [
              h_flex()
                .gap(10)
                .items_start()
                .child(
                  v_flex()
                    .flex_1()
                    .child(caption(t, "Space"))
                    .child(
                      select(
                        "wa-space",
                        this.target ? this.target.space.name : "No git space",
                        () =>
                          openMenu(
                            "wa-space-menu",
                            this.repos.map((r) => ({
                              label: r.space.name,
                              hint: r.repo,
                              checked: r.space.id === this.target?.space.id,
                              onSelect: () => {
                                this.target = r;
                                this.pendingReload = true;
                              },
                            })),
                            { placement: "below-start", width: 360 },
                          ),
                        { popover: "wa-space-menu", placeholder: !this.target },
                      ),
                    ),
                )
                .child(
                  v_flex()
                    .w(200)
                    .child(caption(t, "Method"))
                    .child(
                      select(
                        "wa-method",
                        m.name,
                        () =>
                          openMenu(
                            "wa-method-menu",
                            methods.map((x) => ({
                              label: x.name,
                              checked: x.id === this.method,
                              hint: [x.id === star && "default", x.builtIn && "built-in"].filter(Boolean).join(" · ") || undefined,
                              onSelect: () => {
                                this.method = x.id;
                              },
                            })),
                            { placement: "below-start", width: 240 },
                          ),
                        { popover: "wa-method-menu" },
                      ),
                    ),
                ),
              v_flex()
                .gap(8)
                .child(caption(t, "Create from"))
                .child(
                  tabs(
                    "wa-src",
                    [
                      { value: "jira", label: "Jira" },
                      { value: "branch", label: "Existing branch" },
                      { value: "name", label: "Name" },
                    ],
                    this.source,
                    (v, cx) => {
                      this.source = v;
                      this.opened = null;
                      cx.notify();
                    },
                  ),
                )
                .child(sourceBody),
              ...(this.source !== "branch" ? [baseRow] : []),
              ...(this.picker ? [this.picker.render(t, "wa-agent")] : []),
            ].map((el) => el.flex_shrink_0()),
          ),
      )
      .when(Boolean(this.error), (el) => el.child(div().flex_none().text_size(TEXT.body).text_color(c.blocked).child(this.error)))
      .child(
        h_flex()
          .flex_none()
          .gap(8)
          .justify_end()
          .child(button("wa-cancel", "Cancel", () => this.close(), { kind: "ghost" }))
          .child(
            button("wa-create", this.creating ? "Creating…" : this.movePane ? "Create & move  ⌘↵" : "Create worktree  ⌘↵", (_e, cx) => this.create(cx), {
              kind: "primary",
            }),
          ),
      );
  }

  openSettings() {
    openOverlay({ mod: "workbench", kind: "dialog", width: 880, height: 620, props: { section: "worktrees" } });
  }

  /** @param {Cx} cx */
  reload(cx) {
    this.base = null;
    this.existing = null;
    this.branchSearch.set_value("");
    cx.spawn(async (/** @type {Cx} */ cx) => {
      await this.loadRefs();
      cx.notify();
    });
  }

  /** Creates the worktree (and moves the pane, or opens its tab), then closes the dialog. @param {Cx} cx */
  create(cx) {
    if (this.creating) return;
    const m = methodOf(this.saved, this.method),
      target = this.target;
    if (this.picker && this.picker.agents === null) {
      this.error = "Agents are still loading";
      cx.notify();
      return;
    }
    const fail = (/** @type {string} */ text) => {
      this.error = text;
      cx.notify();
    };
    if (!target) return fail("Pick a space in a git repository");
    const existing = this.source === "branch";
    const branch = existing ? this.existing : this.nameInput.value().trim();
    if (!branch) return fail(existing ? "Pick a branch from the list" : "Name the branch");
    if (!existing) {
      const bad = nameError(m, branch);
      if (bad) return fail(bad);
      if (!this.base) return fail("Pick the base from the list");
    }
    const base = existing ? "" : this.base;
    const argv = this.movePane ? null : this.picker.argv();
    if (argv && "error" in argv && argv.error) return fail(argv.error);
    // Saved first: Claude's WorktreeCreate hook reads this repository's method and base from it.
    const remember = updateJson("worktrees.json", (d) => ({
      ...d,
      repos: { ...(d.repos ?? {}), [target.main]: { ...(d.repos?.[target.main] ?? {}), method: m.id, ...(base ? { base } : {}) } },
    })).catch(() => {});
    const pane = this.movePane;
    this.creating = true;
    this.error = null;
    cx.notify();
    // Closing the dialog cancels its tasks, so it closes last.
    cx.spawn(async (/** @type {Cx} */ cx) => {
      try {
        await remember;
        if (pane) await move({ pane, target: { create: !existing, attach: existing, branch, base, mainPath: target.main, method: m.id } });
        else
          worktreeTab({
            tool: m,
            space: target.space.id,
            main: target.main,
            branch,
            create: !existing,
            base,
            name: keyOf(branch) || branch,
            argv: /** @type {string[] | null} */ (argv),
          });
        this.close();
      } catch (e) {
        this.creating = false;
        this.error = String(/** @type {Error} */ (e)?.message ?? e);
        cx.notify();
      }
    });
  }
}
