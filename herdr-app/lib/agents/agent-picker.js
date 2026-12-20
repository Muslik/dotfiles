// @ts-check
import { div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, Input } from "gpui-base";
import { knownAgents } from "herdr";
import { readJson } from "../config/store.js";
import { EFFORTS, PERMISSIONS, prefsOf, providerOf } from "./providers.js";
import { field, segments, select } from "../ui/controls.js";
import { programIcon } from "../ui/icons.js";
import { openMenu } from "../ui/menu.js";
import { TEXT, colors } from "../ui/tokens.js";

/**
 * @typedef {Record<string, import("../ui/tokens.js").Color>} Theme
 * @typedef {import("herdr").Program & { run: string[], installed: boolean }} KnownAgent
 * @typedef {{ agent: string, id: string, title: string, at: number, here?: boolean, live?: boolean }} Session a past session
 * @typedef {{ allowCommand?: boolean, fixed?: string | null, reviewer?: boolean, agentsOnly?: boolean,
 *   sessions?: Promise<Session[]> | null, cwd?: string | null, placeholder?: string }} PickerOptions
 */

/** @param {string} text */
const caption = (text) => div().pb(6).text_size(TEXT.meta).text_color(colors().dim).child(text);
// Segments take strings: "default" stands for no choice (null).
/** @template {string} T @param {T | null | undefined} value @returns {T | "default"} */
const pickOf = (value) => value ?? "default";
/** @template {string} T @param {T | "default"} pick @returns {T | null} */
const valueOf = (pick) => (pick === "default" ? null : /** @type {T} */ (pick));

/** @param {number} ms */
function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 60 ? `${Math.max(m, 1)}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
}

// What a new tab runs: an agent (with model, effort, permissions and a first prompt), a command, or
// a plain terminal. Defaults come from Workbench settings. Create it in init or an event handler.
// reviewer: picks the AI reviewer instead (an agent that can answer read-only: model and effort; no permissions; its
// prompt is read by the caller). agentsOnly: no plain terminal.
// sessions: a promise of past sessions to offer ({ agent, id, title, at, here, live }), continued in cwd; one open in
// another terminal or last in another folder continues as a fork where the agent can fork.
/** What a new tab runs, chosen in a form: an agent with its options, a command, or a terminal. */
export class AgentPicker {
  /**
   * @param {any} cx the view's; the picker asks Herdr for the installed agents in it
   * @param {PickerOptions} [options]
   */
  constructor(
    cx,
    { allowCommand = true, fixed = null, reviewer = false, agentsOnly = reviewer, sessions = null, cwd = null, placeholder = "Prompt (optional)" } = {},
  ) {
    this.allowCommand = allowCommand && !reviewer;
    this.reviewer = reviewer;
    this.agentsOnly = agentsOnly;
    this.cwd = cwd;
    /** @type {Session[]} */
    this.sessions = [];
    /** @type {Session | null} */
    this.session = null;
    if (sessions)
      cx.spawn(async (/** @type {any} */ cx) => {
        this.sessions = await sessions.catch(/** @returns {Session[]} */ () => []);
        cx.notify();
      });
    this.fixed = fixed;
    /** @type {KnownAgent[] | null} */
    this.agents = null;
    /** @type {import("./providers.js").Bench} */
    this.bench = {};
    /** @type {string | null} */
    this.key = null;
    /** @type {string | null} */
    this.model = null;
    /** @type {import("./providers.js").Effort | null} */
    this.effort = null;
    /** @type {import("./providers.js").Permission | null} */
    this.permission = null;
    this.prompt = TextareaState.new({ placeholder });
    this.prompt.set_auto_grow(2, 6);
    this.command = InputState.new({ placeholder: "pnpm dev" });
    cx.spawn(async (/** @type {any} */ cx) => {
      const [known, bench] = await Promise.all([knownAgents({}).catch(/** @returns {KnownAgent[]} */ () => []), readJson("workbench.json")]);
      this.bench = bench.data;
      this.agents = known.filter((a) => a.installed && prefsOf(this.bench, a.key).enabled);
      if (fixed) this.agents = known.filter((a) => a.key === fixed);
      if (reviewer) this.agents = known.filter((a) => a.installed && providerOf(a.key)?.ask);
      const preferred = reviewer ? this.bench.reviewer?.agent : this.bench.defaultAgent;
      this.pick(fixed ?? (preferred && this.agents.some((a) => a.key === preferred) ? preferred : (this.agents[0]?.key ?? (agentsOnly ? null : "terminal"))));
      cx.notify();
    });
  }

  /** Chooses what runs (an agent's key, "command" or "terminal") with its saved defaults. @param {string | null} key */
  pick(key) {
    this.key = key;
    this.session = null;
    const prefs = prefsOf(this.bench, key);
    const saved = this.reviewer && this.bench.reviewer?.agent === key ? this.bench.reviewer : null;
    this.model = saved?.model ?? null;
    this.effort = saved ? (saved.effort ?? null) : prefs.effort;
    this.permission = this.reviewer ? null : prefs.permission;
  }

  /** The chosen agent, or null for a command or a terminal. @returns {KnownAgent | null} */
  agent() {
    return this.agents?.find((a) => a.key === this.key) ?? null;
  }

  /** What is chosen, in a line: "Claude · opus · high". @returns {string} */
  summary() {
    const a = this.agent();
    if (!a) return this.key === "command" ? "Command" : "Terminal";
    return [a.name, this.model, this.effort, PERMISSIONS.find(([v]) => v === this.permission)?.[1]].filter(Boolean).join(" · ");
  }

  // The argv for the tab, or null for a plain terminal; { error } when something is missing.
  // after: text the first prompt ends with.
  /** @param {string} [after] @returns {string[] | { error: string } | null} */
  argv(after = "") {
    if (this.key === "command") {
      const cmd = this.command.value().trim();
      return cmd ? ["sh", "-c", `${cmd}; exec "\${SHELL:-zsh}" -l`] : { error: "Type the command" };
    }
    const a = this.agent();
    if (!a) return null;
    const p = providerOf(a.key),
      tune = { model: this.model, effort: this.effort, permission: this.permission };
    if (this.reviewer) return p?.ask?.(tune, { run: a.run }) ?? null;
    const prompt = [this.prompt.value().trim(), after].filter(Boolean).join("\n\n"),
      s = this.session;
    if (!p) return prompt ? [...a.run, prompt] : [...a.run];
    if (!s) return p.start(tune, { run: a.run, prompt });
    const opts = { run: a.run, prefs: tune, cwd: this.cwd, prompt };
    return (s.live || !s.here) && p.fork ? p.fork(s.id, opts) : p.resume(s.id, opts);
  }

  /** The Session select: a new one, or a past one to continue. @param {Theme} t @param {string} id @returns {import("gpui-kit").Element} */
  sessionSelect(t, id) {
    const list = this.sessions.filter((s) => s.agent === this.key),
      s = this.session;
    /** @param {Session} x */
    const about = (x) => [x.here && "here", x.live && "open", ago(x.at)].filter(Boolean).join(" · ");
    const key = `${id}-session`;
    const choose = () =>
      openMenu(
        key,
        [
          {
            label: "New session",
            checked: !s,
            onSelect: () => {
              this.session = null;
            },
          },
          ...list.map((x) => ({
            label: x.title,
            hint: about(x),
            checked: s?.id === x.id,
            onSelect: () => {
              this.session = x;
            },
          })),
        ],
        { placement: "below-start", width: 420, filter: list.length > 8 ? "Filter sessions…" : undefined },
      );
    return v_flex()
      .child(caption("Session"))
      .child(select(key, s ? s.title : "New session", choose, { popover: key }))
      .when(Boolean(s) && (s.live || !s.here) && Boolean(providerOf(this.key)?.fork), (el) =>
        el.child(
          div()
            .pt(6)
            .text_size(11.5)
            .text_color(t.muted)
            .whitespace_normal()
            .child(
              `${s.live ? "Open in another terminal" : "It worked in another folder"}, so it continues here as a copy with the same history. The original stays as it is.`,
            ),
        ),
      );
  }

  /** The form. @param {Theme} t @param {string} [id] prefix of its element ids @returns {import("gpui-kit").Element} */
  render(t, id = "ap") {
    if (this.agents === null) return div().text_size(12).text_color(t.dim).child("Looking for agents…");
    const a = this.agent(),
      flags = Boolean(a && providerOf(a.key)?.tunable),
      prefs = a ? prefsOf(this.bench, a.key) : null;
    if (this.agentsOnly && !this.agents.length)
      return div()
        .text_size(12)
        .text_color(t.dim)
        .child(this.reviewer ? "No agent that can review is installed" : "No agent is installed");
    const key = `${id}-agent`;
    const items = /** @type {(import("../ui/menu.js").MenuItem & { id: string })[]} */ ([
      ...(this.agentsOnly ? [] : [{ id: "terminal", label: "Terminal", icon: "terminal" }]),
      ...(this.allowCommand ? [{ id: "command", label: "Command…", icon: "square-terminal" }] : []),
      ...this.agents.map((x) => ({ id: x.key, label: x.name, lead: programIcon(x, 15), hint: x.key === this.bench.defaultAgent ? "default" : undefined })),
    ]);
    const choose = () =>
      openMenu(
        key,
        items.map(({ id: pick, ...it }) => ({ ...it, checked: pick === this.key, onSelect: () => this.pick(pick) })),
        { placement: "below-start", width: 380 },
      );
    /** @param {string} label @param {import("gpui-kit").Element} content */
    const row = (label, content) => h_flex().gap(10).items_center().child(div().w(84).text_size(TEXT.meta).text_color(t.dim).child(label)).child(content);
    return v_flex()
      .gap(10)
      .when(Boolean(this.fixed), (el) =>
        el.child(
          h_flex()
            .gap(8)
            .items_center()
            .child(a ? programIcon(a, 16) : div())
            .child(
              div()
                .text_size(14)
                .font_semibold()
                .child(a?.name ?? this.fixed),
            ),
        ),
      )
      .when(!this.fixed, (el) =>
        el.child(
          v_flex()
            .child(caption("Run in it"))
            .child(select(key, this.summary(), choose, { popover: key, lead: a ? programIcon(a, 15) : undefined })),
        ),
      )
      .when(
        this.sessions.some((s) => s.agent === this.key),
        (el) => el.child(this.sessionSelect(t, id)),
      )
      .when(flags && (prefs?.models?.length ?? 0) > 0, (el) =>
        el.child(
          row(
            "Model",
            segments(`${id}-model`, [{ value: "default", label: "Default" }, ...prefs.models.map((m) => ({ value: m, label: m }))], pickOf(this.model), (v) => {
              this.model = valueOf(v);
            }),
          ),
        ),
      )
      .when(flags, (el) =>
        el
          .child(
            row(
              "Effort",
              segments(
                `${id}-effort`,
                [{ value: "default", label: "Default" }, ...EFFORTS.map((e) => ({ value: e, label: e[0].toUpperCase() + e.slice(1) }))],
                pickOf(this.effort),
                (v) => {
                  this.effort = valueOf(v);
                },
              ),
            ),
          )
          .when(!this.reviewer, (el) =>
            el.child(
              row(
                "Permissions",
                segments(
                  `${id}-perm`,
                  [{ value: "default", label: "Default" }, ...PERMISSIONS.map(([value, label]) => ({ value, label }))],
                  pickOf(this.permission),
                  (v) => {
                    this.permission = valueOf(v);
                  },
                ),
              ),
            ),
          ),
      )
      .when(Boolean(a), (el) =>
        el.child(
          div()
            .id(`${id}-prompt`)
            .p(8)
            .rounded(6)
            .border_1()
            .border_color(t.input)
            .bg(t.surface)
            .cursor_text()
            .child(Textarea.new(this.prompt).w_full().text_size(12.5).text_color(t.foreground)),
        ),
      )
      .when(this.key === "command", (el) => el.child(field(`${id}-cmd`, Input.new(this.command).w_full().text_color(t.foreground), { monospace: true })));
  }
}
