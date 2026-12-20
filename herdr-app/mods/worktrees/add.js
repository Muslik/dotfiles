import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState } from "gpui-base";
import { props, shared, spaces, panes, exec, closeOverlay, openOverlay } from "herdr";
import { readJson, updateJson, methodsOf, methodOf, defaultMethodId, nameError } from "./lib/config/workbench-config.js";
import { jira, readJiraToken, DEFAULT_JIRA } from "./lib/jira/jira.js";
import { AgentPicker } from "./lib/agents/agent-picker.js";
import { label, field, tabs, select, list, slug, mono } from "./lib/ui/widgets.js";
import { worktreeTab, move } from "./actions.js";
import { keyOf } from "./lib/worktrees/worktrees-git.js";

const inside = (path, root) => Boolean(path) && (path === root || path.startsWith(`${root}/`));

// Spaces whose terminals are in a git repository, with that repository's main checkout.
function spaceRepos() {
  const index = shared("worktrees.index") ?? {};
  return spaces().map((s) => {
    const cwd = panes().find((p) => p.cwd && s.tabs.some((tb) => tb.id === p.tab))?.cwd;
    const main = Object.keys(index).find((m) => index[m].some((w) => inside(cwd, w.path)));
    return main ? { space: s, main, repo: main.split("/").at(-1) } : null;
  }).filter(Boolean);
}

// Add worktree: where (space), how (method), from what (a Jira task, an existing branch, a new name),
// on which base (only a branch that exists), and what runs in the new tab.
export class AddWorktree {
  constructor(cx) {
    const p = props() ?? {};
    this.movePane = p.movePane ?? null;
    this.repos = spaceRepos();
    this.target = this.repos.find((r) => r.space.id === p.space) ?? this.repos.find((r) => r.main === p.main) ?? this.repos[0] ?? null;
    this.source = "jira";
    this.opened = null;            // which select is open: space | method | base | branch
    this.saved = {};
    this.method = "git";
    this.refs = null;              // base candidates: local and origin/* branches
    this.base = null;              // picked base (must come from refs)
    this.existing = null;          // picked existing branch
    this.tasks = null;
    this.taskError = null;
    this.error = null;
    this.creating = false;
    this.baseInput = InputState.new({ placeholder: "Search branches" });
    this.branchSearch = InputState.new({ placeholder: "Search branches" });
    this.taskSearch = InputState.new({ placeholder: "Search my Jira tasks" });
    this.nameInput = InputState.new({ placeholder: "branch name" });
    for (const [state, which] of [[this.baseInput, "base"], [this.branchSearch, "branch"], [this.taskSearch, "task"], [this.nameInput, null]]) {
      state.on("change", (_e, cx) => {
        if (which === "base" && this.baseInput.value() !== this.base) this.base = null;
        if (which === "branch" && this.branchSearch.value() !== this.existing) this.existing = null;
        if (which && which !== "task") this.opened = which;
        cx.notify();
      });
      if (which && which !== "task") state.on("focus", (_e, cx) => { this.opened = which; cx.notify(); });
    }
    this.picker = this.movePane ? null : new AgentPicker(cx);
    cx.spawn(async (cx) => {
      this.saved = (await readJson("worktrees.json")).data;
      this.method = this.saved.repos?.[this.target?.main]?.method ?? defaultMethodId(this.saved);
      await this.loadRefs();
      cx.notify();
      await this.loadTasks();
      cx.notify();
    });
  }

  async loadRefs() {
    if (!this.target) return;
    const main = this.target.main;
    const [refs, head] = await Promise.all([
      exec("git", ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads", "refs/remotes/origin"], { cwd: main }),
      exec("git", ["symbolic-ref", "--short", "-q", "refs/remotes/origin/HEAD"], { cwd: main }),
    ]).catch(() => [null, null]);
    this.refs = (refs?.stdout ?? "").split("\n").map((s) => s.trim()).filter((s) => s && s !== "origin" && s !== "origin/HEAD");
    const remembered = this.saved.repos?.[main]?.base;
    const fallback = (head?.stdout ?? "").trim().replace(/^origin\//, "") || "master";
    this.setBase([remembered, fallback, `origin/${fallback}`].find((b) => b && this.refs.includes(b)) ?? null);
  }

  setBase(ref) {
    this.base = ref;
    this.baseInput.set_value(ref ?? "");
  }

  async loadTasks() {
    try {
      const server = shared("bitbucket-pr.config")?.jira ?? DEFAULT_JIRA;
      const token = await readJiraToken(server);
      if (!token) { this.taskError = "Connect Jira on the task board first"; return; }
      this.tasks = await jira(server, token).search("(assignee = currentUser() OR Reviewer = currentUser()) AND statusCategory != Done ORDER BY updated DESC", 100);
    } catch (e) {
      this.taskError = String(e?.message ?? e);
    }
  }

  close() {
    closeOverlay(props()?.overlay);
  }

  render(t, k) {
    const m = methodOf(this.saved, this.method), methods = methodsOf(this.saved), star = defaultMethodId(this.saved);
    const taken = new Set((shared("worktrees.index")?.[this.target?.main] ?? []).map((w) => w.branch));
    const filter = (q, names) => names.filter((n) => !q || n.toLowerCase().includes(q.toLowerCase())).slice(0, 8);
    const branchIcon = (c) => svg("mods/workspace-chrome/git-branch.svg").size(13).text_color(c);
    const name = this.nameInput.value().trim();
    const nameBad = this.source !== "branch" && name ? nameError(m, name) : null;

    const sourceBody = this.source === "branch"
      ? v_flex().relative().child(field(t, "wa-existing", this.branchSearch, { monospace: true }))
        .when(this.opened === "branch" && !this.existing, (el) => el.child(list(t, "wa-existing-list",
          filter(this.branchSearch.value().trim(), (this.refs ?? []).map((r) => r.replace(/^origin\//, "")).filter((r, i, all) => all.indexOf(r) === i && !taken.has(r)))
            .map((r) => ({ id: r, label: r, mono: true, icon: branchIcon(t.dim) })),
          (it, cx) => { this.existing = it.id; this.branchSearch.set_value(it.id); this.opened = null; cx.notify(); }).mt(4)))
      : v_flex().gap(8)
        .when(this.source === "jira", (el) => {
          const q = this.taskSearch.value().trim().toLowerCase();
          const shown = (this.tasks ?? []).filter((x) => !q || x.key.toLowerCase().includes(q) || x.summary.toLowerCase().includes(q)).slice(0, 6);
          return el.child(field(t, "wa-task", this.taskSearch))
            .child(this.taskError ? h_flex().gap(8).items_center().child(k.text("meta", this.taskError, 11.5))
                .child(k.button("wa-retry", "Retry", (_e, cx) => { this.taskError = null; this.tasks = null; cx.notify(); cx.spawn(async (cx) => { await this.loadTasks(); cx.notify(); }); }, { kind: "ghost" })) : this.tasks === null ? k.text("meta", "Loading your tasks…", 11.5)
              : list(t, "wa-tasks", shown.map((x) => ({ id: x.key, label: x.summary, hint: x.status,
                icon: div().w(84).flex_none().font_family(mono()).text_size(11.5).text_color(t.muted).child(x.key) })),
              (it, cx) => { const task = this.tasks.find((x) => x.key === it.id); this.nameInput.set_value(`${task.key}-${slug(task.summary)}`); cx.notify(); }));
        })
        .child(v_flex().child(label(t, "Branch name", m.pattern ? k.text("meta", m.patternHint || m.pattern, 11) : null))
          .child(field(t, "wa-name", this.nameInput, { monospace: true, invalid: Boolean(nameBad) }))
          .when(Boolean(nameBad), (el) => el.child(div().mt(4).child(k.text("danger", nameBad, 11.5)))));

    const baseRow = v_flex().relative()
      .child(label(t, "Base — an existing branch"))
      .child(field(t, "wa-base", this.baseInput, { monospace: true, invalid: !this.base && this.refs !== null }))
      .when(this.opened === "base" && !this.base, (el) => el.child(list(t, "wa-base-list",
        filter(this.baseInput.value().trim(), this.refs ?? []).map((r) => ({ id: r, label: r, mono: true, icon: branchIcon(t.dim) })),
        (it, cx) => { this.setBase(it.id); this.opened = null; cx.notify(); }).mt(4)));

    return v_flex().size_full().p(18).gap(14)
      .on_key_down((e, cx) => { if (e.keystroke === "cmd-enter") { cx.stop_propagation(); this.create(cx); } })
      .child(h_flex().flex_none().items_center().child(div().flex_1().text_size(15).font_semibold().child(this.movePane ? "Move to a new worktree" : "Add worktree"))
        .child(k.iconButton("wa-settings", "gear", "Workbench settings", () => this.openSettings())))
      .child(v_flex().id("wa-body").flex_1().min_h(0).overflow_y_scroll().gap(14).children([
        h_flex().gap(10).items_start()
          .child(v_flex().flex_1().child(label(t, "Space"))
            .child(select(t, "wa-space", { open: this.opened === "space", onToggle: () => { this.opened = this.opened === "space" ? null : "space"; },
              current: div().truncate().child(this.target ? this.target.space.name : "No git space"),
              items: this.repos.map((r) => ({ id: r.space.id, label: r.space.name, hint: r.repo })),
              onPick: (it, cx) => { this.target = this.repos.find((r) => r.space.id === it.id); this.refs = null; this.reload(cx); } })))
          .child(v_flex().w(200).child(label(t, "Method"))
            .child(select(t, "wa-method", { open: this.opened === "method", onToggle: () => { this.opened = this.opened === "method" ? null : "method"; },
              current: div().truncate().child(`${m.id === star ? "★ " : ""}${m.name}`),
              items: methods.map((x) => ({ id: x.id, label: `${x.id === star ? "★ " : ""}${x.name}`, hint: x.builtIn ? "built-in" : undefined })),
              onPick: (it) => { this.method = it.id; } }))),
        v_flex().gap(8).child(label(t, "Create from"))
          .child(tabs(t, "wa-src", [["jira", "Jira"], ["branch", "Existing branch"], ["name", "Name"]], this.source, (v) => { this.source = v; this.opened = null; }))
          .child(sourceBody),
        ...(this.source !== "branch" ? [baseRow] : []),
        ...(this.picker ? [this.picker.render(t, "wa-agent")] : []),
      ].map((el) => el.flex_shrink_0())))
      .when(Boolean(this.error), (el) => el.child(k.text("danger", this.error, 12).flex_none()))
      .child(h_flex().flex_none().gap(8).justify_end()
        .child(k.button("wa-cancel", "Cancel", () => this.close(), { kind: "ghost" }))
        .child(k.button("wa-create", this.creating ? "Creating…" : this.movePane ? "Create & move  ⌘↵" : "Create worktree  ⌘↵", (_e, cx) => this.create(cx), { kind: "solid" })));
  }

  openSettings() {
    openOverlay({ mod: "workbench", kind: "dialog", width: 880, height: 620, props: { section: "worktrees" } });
  }

  reload(cx) {
    this.base = null;
    this.existing = null;
    this.branchSearch.set_value("");
    cx.spawn(async (cx) => { await this.loadRefs(); cx.notify(); });
  }

  create(cx) {
    if (this.creating) return;
    const m = methodOf(this.saved, this.method), target = this.target;
    if (this.picker && this.picker.agents === null) { this.error = "Agents are still loading"; cx.notify(); return; }
    const fail = (text) => { this.error = text; cx.notify(); };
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
    if (argv?.error) return fail(argv.error);
    // Saved first: Claude's WorktreeCreate hook reads this repository's method and base from it.
    const remember = updateJson("worktrees.json", (d) => ({ ...d, repos: { ...(d.repos ?? {}), [target.main]: { ...(d.repos?.[target.main] ?? {}), method: m.id, ...(base ? { base } : {}) } } })).catch(() => {});
    const pane = this.movePane;
    this.creating = true;
    this.error = null;
    cx.notify();
    // Closing the dialog cancels its tasks, so it closes last.
    cx.spawn(async (cx) => {
      try {
        await remember;
        if (pane) await move({ pane, target: { create: !existing, attach: existing, branch, base, mainPath: target.main, method: m.id } });
        else worktreeTab({ tool: m, space: target.space.id, main: target.main, branch, create: !existing, base, name: keyOf(branch) || branch, argv });
        this.close();
      } catch (e) {
        this.creating = false;
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }
}
