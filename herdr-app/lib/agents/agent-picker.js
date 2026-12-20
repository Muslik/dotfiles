import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState } from "gpui-base";
import { knownAgents } from "herdr";
import { readJson, agentPrefs, agentArgv, reviewerArgv, AGENT_FLAGS, EFFORTS, PERMISSIONS, REVIEWERS } from "../config/workbench-config.js";
import { programIcon, label, field, segments, select } from "../ui/widgets.js";

function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 60 ? `${Math.max(m, 1)}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
}

// What a new tab runs: an agent (with model, effort, permissions and a first prompt), a command, or
// a plain terminal. Defaults come from Workbench settings. Create it in init or an event handler.
// reviewer: picks the AI reviewer instead (Claude or Codex, model and effort; no permissions; its prompt is
// read by the caller). agentsOnly: no plain terminal.
// sessions: a promise of past sessions to offer ({ agent, id, title, at, here, live }), continued in cwd.
export class AgentPicker {
  constructor(cx, { allowCommand = true, fixed = null, reviewer = false, agentsOnly = reviewer, sessions = null, cwd = null, placeholder = "Prompt (optional)" } = {}) {
    this.allowCommand = allowCommand && !reviewer;
    this.reviewer = reviewer;
    this.agentsOnly = agentsOnly;
    this.cwd = cwd;
    this.sessions = [];
    this.session = null;
    this.sessionsOpen = false;
    if (sessions) cx.spawn(async (cx) => {
      this.sessions = await sessions.catch(() => []);
      cx.notify();
    });
    this.fixed = fixed;
    this.agents = null;
    this.bench = {};
    this.key = null;
    this.open = false;
    this.prompt = TextareaState.new({ placeholder });
    this.prompt.set_auto_grow(2, 6);
    this.command = InputState.new({ placeholder: "pnpm dev" });
    cx.spawn(async (cx) => {
      const [known, bench] = await Promise.all([knownAgents({}).catch(() => []), readJson("workbench.json")]);
      this.bench = bench.data;
      this.agents = known.filter((a) => a.installed && agentPrefs(this.bench, a.key).enabled);
      if (fixed) this.agents = known.filter((a) => a.key === fixed);
      if (reviewer) this.agents = known.filter((a) => a.installed && REVIEWERS.includes(a.key));
      const preferred = reviewer ? this.bench.reviewer?.agent : this.bench.defaultAgent;
      this.pick(fixed ?? (preferred && this.agents.some((a) => a.key === preferred) ? preferred : this.agents[0]?.key ?? (agentsOnly ? null : "terminal")));
      cx.notify();
    });
  }

  pick(key) {
    this.key = key;
    this.session = null;
    const prefs = agentPrefs(this.bench, key);
    const saved = this.reviewer && this.bench.reviewer?.agent === key ? this.bench.reviewer : null;
    this.model = saved?.model ?? null;
    this.effort = saved ? saved.effort ?? null : prefs.effort;
    this.permission = this.reviewer ? null : prefs.permission;
  }

  agent() {
    return this.agents?.find((a) => a.key === this.key) ?? null;
  }

  summary() {
    const a = this.agent();
    if (!a) return this.key === "command" ? "Command" : "Terminal";
    return [a.name, this.model, this.effort, PERMISSIONS.find(([v]) => v === this.permission)?.[1]].filter(Boolean).join(" · ");
  }

  // The argv for the tab, or null for a plain terminal; { error } when something is missing.
  // after: text the first prompt ends with.
  argv(after = "") {
    if (this.key === "command") {
      const cmd = this.command.value().trim();
      return cmd ? ["sh", "-c", `${cmd}; exec "\${SHELL:-zsh}" -l`] : { error: "Type the command" };
    }
    const a = this.agent();
    if (!a) return null;
    if (this.reviewer) return reviewerArgv(a, { model: this.model, effort: this.effort });
    return agentArgv(a, { model: this.model, effort: this.effort, permission: this.permission, session: this.session, cwd: this.cwd, prompt: [this.prompt.value().trim(), after].filter(Boolean).join("\n\n") });
  }

  sessionSelect(t, id) {
    const list = this.sessions.filter((s) => s.agent === this.key), s = this.session;
    const about = (x) => [x.here && "here", x.live && "open", ago(x.at)].filter(Boolean).join(" · ");
    return v_flex().child(label(t, "Session"))
      .child(select(t, `${id}-session`, { open: this.sessionsOpen, onToggle: () => { this.sessionsOpen = !this.sessionsOpen; },
        current: div().min_w(0).truncate().child(s ? s.title : "New session"),
        items: [{ id: null, label: "New session" }, ...list.map((x) => ({ id: x.id, label: x.title, hint: about(x) }))],
        onPick: (it) => { this.session = list.find((x) => x.id === it.id) ?? null; } }))
      .when(Boolean(s) && (s.live || !s.here), (el) => el.child(div().pt(6).text_size(11.5).text_color(t.muted).whitespace_normal()
        .child(`${s.live ? "Open in another terminal" : "It worked in another folder"}, so it continues here as a copy with the same history. The original stays as it is.`)));
  }

  render(t, id = "ap") {
    if (this.agents === null) return div().text_size(12).text_color(t.dim).child("Looking for agents…");
    const a = this.agent(), flags = a && AGENT_FLAGS[a.key], prefs = a ? agentPrefs(this.bench, a.key) : null;
    if (this.agentsOnly && !this.agents.length) return div().text_size(12).text_color(t.dim).child(this.reviewer ? "Neither Claude nor Codex is installed" : "No agent is installed");
    const items = [
      ...(this.agentsOnly ? [] : [{ id: "terminal", label: "Terminal", icon: svg("mods/bitbucket-pr/icons/right.svg").size(14).text_color(t.muted) }]),
      ...(this.allowCommand ? [{ id: "command", label: "Command…", icon: svg("mods/bitbucket-pr/icons/diff.svg").size(14).text_color(t.muted) }] : []),
      ...this.agents.map((x) => ({ id: x.key, label: x.name, icon: programIcon(x, 15, t), hint: x.key === this.bench.defaultAgent ? "default" : undefined })),
    ];
    return v_flex().gap(10)
      .when(Boolean(this.fixed), (el) => el.child(h_flex().gap(8).items_center().child(a ? programIcon(a, 16, t) : div())
        .child(div().text_size(14).font_semibold().child(a?.name ?? this.fixed))))
      .when(!this.fixed, (el) => el.child(v_flex().child(label(t, "Run in it"))
        .child(select(t, `${id}-agent`, { open: this.open, onToggle: () => { this.open = !this.open; },
          current: h_flex().gap(8).items_center().min_w(0).child(a ? programIcon(a, 15, t) : div()).child(div().min_w(0).truncate().child(this.summary())),
          items, onPick: (it) => this.pick(it.id) }))))
      .when(!this.open && this.sessions.some((s) => s.agent === this.key), (el) => el.child(this.sessionSelect(t, id)))
      .when(!this.open && Boolean(flags) && (prefs?.models?.length ?? 0) > 0, (el) => el.child(h_flex().gap(10).items_center()
        .child(div().w(84).text_size(11.5).text_color(t.dim).child("Model"))
        .child(segments(t, `${id}-model`, [[null, "Default"], ...prefs.models.map((m) => [m, m])], this.model, (v) => { this.model = v; }))))
      .when(!this.open && Boolean(flags), (el) => el
        .child(h_flex().gap(10).items_center().child(div().w(84).text_size(11.5).text_color(t.dim).child("Effort"))
          .child(segments(t, `${id}-effort`, [[null, "Default"], ...EFFORTS.map((e) => [e, e[0].toUpperCase() + e.slice(1)])], this.effort, (v) => { this.effort = v; })))
        .when(!this.reviewer, (el) => el.child(h_flex().gap(10).items_center().child(div().w(84).text_size(11.5).text_color(t.dim).child("Permissions"))
          .child(segments(t, `${id}-perm`, [[null, "Default"], ...PERMISSIONS], this.permission, (v) => { this.permission = v; })))))
      .when(!this.open && Boolean(a), (el) => el.child(div().id(`${id}-prompt`).p(8).rounded(7).border_1().border_color(t.input).bg(t.raised).cursor_text()
        .child(Textarea.new(this.prompt).w_full().text_size(12.5).text_color(t.foreground))))
      .when(!this.open && this.key === "command", (el) => el.child(field(t, `${id}-cmd`, this.command, { monospace: true })));
  }
}
