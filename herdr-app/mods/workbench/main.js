import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, openOverlay, knownAgents, checking, spaces, exec, appHome, notify, nextCommand, window } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { SPACE_ICONS, COLORS, iconPath, spaceIcon, setSpaceIcon, spaceTile, color } from "./lib/ui/space-icons.js";
import { withKit, togglePopover, anchor } from "./lib/ui/popover.js";
import { HEIGHT, ICON, RADIUS, TEXT, mono, colors } from "./lib/ui/tokens.js";
import { icon, programIcon } from "./lib/ui/icons.js";
import { button, failure, field, iconButton, loading, meter, row, segments, tabs, tag } from "./lib/ui/controls.js";
import { readJson, updateJson } from "./lib/config/store.js";
import { migrateAndPublish, publish, pruneShared } from "./lib/config/workbench.js";
import { methodsOf, defaultMethodId, normalized, METHOD_FIELDS, shellWords, shellLine, patternError } from "./lib/config/workbench-config.js";
import { EFFORTS, PERMISSIONS, PROVIDERS, prefsOf, providerOf } from "./lib/agents/providers.js";

import { DYNAMIC, dynamicPalette } from "./lib/actions/registry.js";
import { PanelsView } from "./panels-view.js";
import { loadKeys, clearRecording } from "./keys-view.js";

/** @typedef {any} El */
/** @typedef {any} Cx */
/** @typedef {Record<string, import("./lib/ui/tokens.js").Color>} Theme */
/** @typedef {import("./lib/config/workbench-config.js").Method} Method */
/** @typedef {ReturnType<typeof normalized>} Saved worktrees.json as edited here */
/** @typedef {import("./lib/agents/providers.js").Prefs} Prefs */
/** @typedef {import("./lib/agents/providers.js").Effort} Effort */
/**
 * workbench.json as edited here.
 * @typedef {import("./lib/agents/providers.js").Bench & Partial<import("./lib/config/workbench.js").WorkbenchConfig> & { usage?: Record<string, boolean>, [more: string]: unknown }} Bench
 */
/** @typedef {import("herdr").Program & { run: string[], installed: boolean }} KnownAgent */
/** One plan window, as usage.py reports it: used percent, reset time (epoch seconds). @typedef {{ label: string, used: number, resets_at?: number | null }} UsageWindow */
/** An agent's plan limits, as usage.py reports them; `at`: when read (epoch seconds). @typedef {{ at?: number | null, windows: UsageWindow[] }} UsageReport */
/** @typedef {{ command: string, [more: string]: unknown }} PaletteEntry */

// The palette's panels and own commands, after the fixed actions tools/sync.py writes there (lib/actions/registry.js).
/** @param {import("./lib/actions/registry.js").Config} [config] */
async function writePalette(config) {
  const file = "mods/prefix-keys/mod.json",
    /** @type {PaletteEntry[]} */
    now = (await readJson(file)).data.palette ?? [];
  const palette = [...now.filter((e) => !DYNAMIC.test(e.command)), ...dynamicPalette(config)];
  if (JSON.stringify(now) !== JSON.stringify(palette)) await updateJson(file, (d) => ({ ...d, palette }));
}

// What panels.js and the registry read in every mod.

const SECTIONS = [
  ["worktrees", "Worktrees", "git-branch"],
  ["agents", "Agents", "bot"],
  ["spaces", "Spaces", "layers"],
  ["panels", "Panels", "panel-right"],
  ["keys", "Keys", "keyboard"],
  ["usage", "Usage", "clock"],
];
/** The agents that report usage: [id, name, program (as Herdr's table draws it)]. @type {[string, string, { icon: string }][]} */
const USAGE_AGENTS = PROVIDERS.filter((p) => p.usage).map((p) => [p.id, p.name, { icon: `icons/${p.id}.svg` }]);

/** @param {number} ms */
function left(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

// A window as shown: what's left, and when it resets (a window past its reset is full again).
/** @param {UsageWindow} w */
function windowState(w) {
  const now = Date.now() / 1000;
  const reset = w.resets_at && w.resets_at <= now;
  return {
    label: w.label,
    left: reset ? 100 : Math.max(0, Math.round(100 - w.used)),
    resetIn: reset || !w.resets_at ? null : left((w.resets_at - now) * 1000),
  };
}
/** @param {Theme} t @param {string} text @param {import("./lib/ui/tokens.js").Color} [color] @returns {El} */
const note = (t, text, color) =>
  div()
    .text_size(TEXT.meta)
    .text_color(color ?? t.dim)
    .child(text);
/**
 * @template V
 * @param {string} id @param {[V, string][]} list value, label @param {V} current @param {(value: V) => void} onPick
 * @returns {El}
 */
const choose = (id, list, current, onPick) =>
  // segments() types its values as strings; these are also booleans and null, which it only compares.
  /** @type {(id: string, items: { value: V, label: string }[], value: V, onPick: (value: V, cx: Cx) => void) => El} */ (/** @type {unknown} */ (segments))(
    id,
    list.map(([value, label]) => ({ value, label })),
    current,
    (v, /** @type {Cx} */ cx) => {
      onPick(v);
      cx.notify();
    },
  );
const words = (/** @type {string} */ s) => shellWords(s);
const line = (/** @type {string[]} */ argv) => shellLine(argv);

// Workbench settings: how worktrees are made, and the agents people start. Herdr's own Settings
// can't host these (a mod adds only layout switches there), so they live in this window.
/** @type {string | null} */
let settingsDialog = null;
let settingsClosedAt = 0;

/** Opens Workbench settings (at `section`), or closes them when open. @param {string} [section] */
function toggleSettings(section) {
  if (settingsDialog) {
    closeOverlay(settingsDialog);
    settingsDialog = null;
    return;
  }
  if (Date.now() - settingsClosedAt < 400) return;
  settingsDialog = openOverlay({ mod: "workbench", kind: "dialog", width: 880, height: 620, props: section ? { section } : {} });
}

/**
 * Workbench: the settings window (props.section), the usage bar (props.usage), the gear (props.gear), the space icon
 * editor (props.view "space-icon") and the headless watcher that re-applies the clones after a Herdr update (props.watch).
 */
export default withKit(
  "workbench",
  class Workbench extends View {
    /** @param {unknown} _props @param {Cx} cx */
    init(_props, cx) {
      if (props()?.view === "space-icon") return this.initIcon();
      if (props()?.usage) return this.initUsage(cx);
      if (props()?.watch) return this.initWatch(cx);
      if (props()?.gear) return (this.gear = true);
      this.section = props()?.section ?? "worktrees";
      this.handle = cx.focus_handle();
      /** @type {Saved | null} */
      this.saved = null;
      /** @type {Bench | null} */
      this.bench = null;
      /** @type {KnownAgent[] | null} */
      this.agents = null;
      /** @type {string | null} */
      this.selected = null;
      /** @type {Record<string, InputState>} the selected method's fields */
      this.inputs = {};
      /** @type {Record<string, { run: InputState, models: InputState }>} */
      this.agentInputs = {};
      /** @type {string | null} the agent whose details are open */
      this.open = null;
      /** @type {{ text: string, error?: boolean } | null} */
      this.status = null;
      /** @type {PanelsView | undefined} */
      this.panels = undefined;
      /** @type {import("./keys-view.js").KeysView | undefined} */
      this.keys = undefined;
      /** @type {string | undefined} */
      this.keysError = undefined;
      if (checking()) return;
      this.handle.focus();
      cx.spawn(async (/** @type {Cx} */ cx) => {
        const [w, b, known] = await Promise.all([
          readJson("worktrees.json"),
          readJson("workbench.json"),
          knownAgents({}).catch(() => /** @type {KnownAgent[]} */ ([])),
        ]);
        this.saved = normalized(w.data);
        this.bench = { defaultAgent: null, agents: {}, ...b.data };
        this.agents = known;
        for (const a of known)
          this.agentInputs[a.key] = {
            run: InputState.new({ value: line(a.run) }),
            models: InputState.new({ value: prefsOf(this.bench, a.key).models.join(", ") }),
          };
        this.select(this.saved.default);
        this.panels = new PanelsView(this.bench);
        try {
          this.keys = await loadKeys(this.bench);
        } catch (e) {
          this.keysError = String(e instanceof Error ? e.message : e);
        }
        cx.notify();
      });
      cx.spawn(async (/** @type {Cx} */ cx) => {
        for (;;) {
          const command = await nextCommand();
          this.keys?.onCommand(command, this.panels.value(), cx);
        }
      });
    }

    /** Forgets the settings dialog and ends a key recording. */
    async close() {
      if (settingsDialog && props()?.overlay === settingsDialog) {
        settingsDialog = null;
        settingsClosedAt = Date.now();
      }
      if (this.keys?.recording) await clearRecording();
    }

    /** @param {string} id a method's */
    select(id) {
      this.selected = id;
      const m = methodsOf(this.saved).find((x) => x.id === id);
      this.inputs = { name: InputState.new({ value: m?.name ?? "", placeholder: "wt" }) };
      for (const [key, , hint] of METHOD_FIELDS) this.inputs[key] = InputState.new({ value: m?.[key] ?? "", placeholder: hint });
    }

    /** @param {Cx} cx */
    render(cx) {
      /** @type {Theme} */
      const t = colors();
      this.t = t;
      if (this.watching) return div();
      if (this.gear) return this.gearButton(t);
      if (this.iconState) return this.iconView(t);
      if (this.usageMode) return this.usageBar(t);
      return h_flex()
        .id("workbench")
        .size_full()
        .track_focus(this.handle)
        .bg(t.background)
        .text_color(t.foreground)
        .text_size(TEXT.body)
        .on_key_down((/** @type {any} */ e, /** @type {Cx} */ cx) => {
          if (this.keys?.onKey(e, this.panels.value(), cx)) return cx.stop_propagation();
          if (e.key === "escape") {
            cx.stop_propagation();
            closeOverlay(props()?.overlay);
          }
        })
        .child(
          v_flex()
            .w(190)
            .flex_none()
            .h_full()
            .p(10)
            .gap(2)
            .bg(t.chrome)
            .border_r(1)
            .border_color(t.border)
            .child(div().px(8).pt(4).pb(10).text_size(14).font_semibold().child("Workbench"))
            .children(
              SECTIONS.map(([id, label, ic]) =>
                row(`wb-nav-${id}`, {
                  icon: ic,
                  title: label,
                  selected: this.section === id,
                  onClick: (_e, cx) => {
                    this.section = id;
                    this.status = null;
                    cx.notify();
                  },
                }),
              ),
            ),
        )
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .h_full()
            .child(
              v_flex()
                .id("wb-body")
                .flex_1()
                .min_h(0)
                .overflow_y_scroll()
                .p(20)
                .gap(14)
                .child(
                  this.saved === null
                    ? loading("Loading…")
                    : this.section === "agents"
                      ? this.agentsView(t)
                      : this.section === "panels" || this.section === "keys"
                        ? this.keysView(t)
                        : this.section === "spaces"
                          ? this.spacesView(t)
                          : this.section === "usage"
                            ? this.usageSettings(t)
                            : this.worktreesView(t),
                ),
            )
            .child(
              h_flex()
                .px(20)
                .py(12)
                .gap(8)
                .items_center()
                .border_t(1)
                .border_color(t.border)
                .child(
                  div()
                    .flex_1()
                    .min_w(0)
                    .truncate()
                    .child(
                      this.status
                        ? div()
                            .text_size(TEXT.body)
                            .text_color(this.status.error ? t.ansi1 : t.muted)
                            .child(this.status.text)
                        : div(),
                    ),
                )
                .child(button("wb-close", "Close", () => closeOverlay(props()?.overlay), { kind: "ghost" }))
                .child(button("wb-save", "Save", (_e, cx) => this.save(cx), { kind: "primary", icon: "check" })),
            ),
        );
    }

    /** @param {Theme} t */
    keysView(t) {
      if (!this.keys) return this.keysError ? failure(this.keysError) : loading("Loading…");
      const heading = (/** @type {string} */ a, /** @type {string} */ b) => this.heading(a, b);
      return this.section === "panels" ? this.panels.render(t, this.keys, heading) : this.keys.render(t, this.panels.value(), heading);
    }

    /** @param {string} title @param {string} sub */
    heading(title, sub) {
      const t = this.t;
      return v_flex().gap(4).child(div().text_size(15).font_semibold().child(title)).child(div().text_size(TEXT.body).text_color(t.muted).child(sub));
    }

    // ---- worktrees

    /** @param {Theme} t */
    worktreesView(t) {
      const m0 = mono();
      const methods = methodsOf(this.saved),
        current = methods.find((m) => m.id === this.selected);
      const list = v_flex()
        .rounded(RADIUS.dialog)
        .border_1()
        .border_color(t.border)
        .bg(t.chrome)
        .children(
          methods.map((m, n) => {
            const on = m.id === this.selected,
              star = m.id === this.saved.default;
            return h_flex()
              .id(`wb-m-${m.id}`)
              .h(40)
              .px(12)
              .gap(10)
              .items_center()
              .cursor_pointer()
              .when(n > 0, (el) => el.border_t(1).border_color(t.border))
              .when(on, (el) => el.bg(t.selected))
              .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
              .on_click((_e, cx) => {
                this.readMethod();
                this.select(m.id);
                cx.notify();
              })
              .child(
                iconButton(
                  `wb-star-${m.id}`,
                  "star",
                  star ? "Default" : "Make default",
                  (_e, cx) => {
                    this.saved.default = m.id;
                    cx.notify();
                  },
                  { size: "sm", tone: star ? t.accent : t.dim },
                ),
              )
              .child(div().w(110).flex_none().font_semibold().truncate().child(m.name))
              .child(div().flex_1().min_w(0).truncate().font_family(m0).text_size(TEXT.meta).text_color(t.dim).child(m.create))
              .when(m.builtIn, (el) => el.child(tag("built-in")))
              .when(star, (el) => el.child(tag("default")));
          }),
        )
        .child(
          div()
            .px(8)
            .py(4)
            .border_t(1)
            .border_color(t.border)
            .child(button("wb-m-add", "Add method", (_e, cx) => this.addMethod(cx), { kind: "ghost", icon: "plus" })),
        );
      const fieldRow = (/** @type {readonly string[]} */ [key, label]) =>
        h_flex()
          .gap(12)
          .items_center()
          .child(div().w(170).flex_none().text_color(t.dim).text_size(TEXT.body).child(label))
          .child(
            current?.builtIn
              ? div()
                  .flex_1()
                  .min_h(HEIGHT.field)
                  .px(10)
                  .py(6)
                  .rounded(RADIUS.control)
                  .bg(t.raised)
                  .font_family(m0)
                  .text_size(TEXT.body)
                  .text_color(t.muted)
                  .child(current[key] || "—")
              : div()
                  .flex_1()
                  .min_w(0)
                  .child(field(`wb-f-${key}`, Input.new(this.inputs[key]).w_full().text_color(t.foreground), { monospace: true })),
          );
      return v_flex()
        .gap(14)
        .child(this.heading("Worktrees", "How worktrees are made and removed. The starred one is used unless you pick another in Add worktree."))
        .child(list)
        .when(Boolean(current), (el) =>
          el.child(
            v_flex()
              .p(14)
              .gap(8)
              .rounded(RADIUS.dialog)
              .border_1()
              .border_color(t.border)
              .child(
                h_flex()
                  .items_center()
                  .child(
                    div()
                      .flex_1()
                      .font_semibold()
                      .child(current.builtIn ? `${current.name} (built-in, read only)` : "Edit method"),
                  )
                  .when(!current.builtIn, (x) => x.child(button("wb-m-del", "Delete", (_e, cx) => this.deleteMethod(cx), { kind: "ghost", icon: "x" }))),
              )
              .child(fieldRow(["name", "Name"]))
              .children(METHOD_FIELDS.map(fieldRow))
              .child(note(t, "Placeholders: {branch} {base} {path} {repo} {main} {dir} — filled in shell-quoted.")),
          ),
        );
    }

    readMethod() {
      if (!this.selected || this.selected === "git") return;
      /** @type {Method} */
      const m = { id: this.selected, name: this.inputs.name.value().trim() || this.selected };
      for (const [key] of METHOD_FIELDS) {
        const v = this.inputs[key].value().trim();
        if (v) m[key] = v;
      }
      this.saved.methods = this.saved.methods.map((x) => (x.id === m.id ? m : x));
    }

    /** @param {Cx} cx */
    addMethod(cx) {
      this.readMethod();
      const id = `method-${Date.now().toString(36)}`;
      this.saved.methods.push({ id, name: "New method", create: "", attach: "", path: "", remove: "" });
      this.select(id);
      cx.notify();
    }

    /** @param {Cx} cx */
    deleteMethod(cx) {
      this.saved.methods = this.saved.methods.filter((m) => m.id !== this.selected);
      if (this.saved.default === this.selected) this.saved.default = "git";
      this.select(this.saved.default);
      cx.notify();
    }

    // ---- agents

    /** @param {Theme} t */
    agentsView(t) {
      const m0 = mono();
      const installed = (this.agents ?? []).filter((a) => a.installed);
      const pic = (/** @type {KnownAgent} */ a) =>
        a.icon ? (a.tint ? svg(a.icon).size(ICON.lg).text_color(t.foreground) : image(a.icon).size(ICON.lg)) : div().size(ICON.lg);
      const set = (/** @type {string} */ key, /** @type {Partial<Prefs>} */ patch) => {
        this.bench.agents[key] = { ...(this.bench.agents[key] ?? {}), ...patch };
      };
      const rows = installed.map((a, n) => {
        const prefs = prefsOf(this.bench, a.key),
          open = this.open === a.key,
          isDefault = this.bench.defaultAgent === a.key;
        return v_flex()
          .when(n > 0, (el) => el.border_t(1).border_color(t.border))
          .child(
            h_flex()
              .px(12)
              .py(10)
              .gap(10)
              .items_center()
              .child(pic(a))
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(4)
                  .child(div().font_semibold().child(a.name))
                  .child(field(`wb-run-${a.key}`, Input.new(this.agentInputs[a.key].run).w_full().text_color(t.foreground), { monospace: true })),
              )
              .child(
                choose(
                  `wb-en-${a.key}`,
                  [
                    [true, "Enabled"],
                    [false, "Off"],
                  ],
                  prefs.enabled,
                  (v) => set(a.key, { enabled: v }),
                ),
              )
              .child(
                button(
                  `wb-def-${a.key}`,
                  "Default",
                  (_e, cx) => {
                    this.bench.defaultAgent = a.key;
                    cx.notify();
                  },
                  { kind: isDefault ? "secondary" : "ghost", icon: isDefault ? "check" : undefined },
                ),
              )
              .child(
                iconButton(`wb-open-${a.key}`, open ? "chevron-up" : "chevron-down", "Models, effort, permissions", (_e, cx) => {
                  this.open = open ? null : a.key;
                  cx.notify();
                }),
              ),
          )
          .when(open, (el) =>
            el.child(
              v_flex()
                .px(12)
                .pb(12)
                .pl(38)
                .gap(8)
                .child(
                  h_flex()
                    .gap(12)
                    .items_center()
                    .child(div().w(110).text_color(t.dim).child("Models"))
                    .child(
                      div()
                        .flex_1()
                        .min_w(0)
                        .child(field(`wb-models-${a.key}`, Input.new(this.agentInputs[a.key].models).w_full().text_color(t.foreground), { monospace: true })),
                    ),
                )
                .child(
                  h_flex()
                    .gap(12)
                    .items_center()
                    .child(div().w(110).text_color(t.dim).child("Default effort"))
                    .child(
                      choose(
                        `wb-eff-${a.key}`,
                        [[null, "Agent's"], ...EFFORTS.map((e) => /** @type {[Effort, string]} */ ([e, e[0].toUpperCase() + e.slice(1)]))],
                        prefs.effort,
                        (v) => set(a.key, { effort: v }),
                      ),
                    ),
                )
                .child(
                  h_flex()
                    .gap(12)
                    .items_center()
                    .child(div().w(110).text_color(t.dim).child("Permissions"))
                    .child(choose(`wb-perm-${a.key}`, [[null, "Agent's"], ...PERMISSIONS], prefs.permission, (v) => set(a.key, { permission: v }))),
                ),
            ),
          );
      });
      return v_flex()
        .gap(14)
        .child(this.heading("Agents", "The command each agent starts with (Herdr's programs.json), which ones show in launch menus, and launch defaults."))
        .child(
          h_flex()
            .gap(10)
            .items_center()
            .child(div().w(110).text_color(t.dim).child("Default agent"))
            .child(
              choose(
                "wb-default",
                installed.map((a) => /** @type {[string, string]} */ ([a.key, a.name])),
                this.bench.defaultAgent ?? installed[0]?.key,
                (v) => {
                  this.bench.defaultAgent = v;
                },
              ),
            ),
        )
        .child(this.reviewerRow(t, installed))
        .child(
          this.agents === null ? loading("Looking for agents…") : v_flex().rounded(RADIUS.dialog).border_1().border_color(t.border).bg(t.chrome).children(rows),
        )
        .child(note(t, "Off hides an agent from Workbench menus (the + menu, Add worktree, the task board). Herdr's own Start an agent can't hide entries."));
    }

    // The AI reviewer of the worktree review window: which agent, model and effort it runs with by default.
    /** @param {Theme} t @param {KnownAgent[]} installed */
    reviewerRow(t, installed) {
      const reviewers = installed.filter((a) => providerOf(a.key)?.ask);
      if (!reviewers.length) return div();
      const r = this.bench.reviewer ?? {};
      const agent = reviewers.some((a) => a.key === r.agent) ? r.agent : reviewers[0].key;
      const models = prefsOf(this.bench, agent).models;
      const set = (/** @type {Bench["reviewer"]} */ patch) => {
        this.bench.reviewer = { agent, model: r.model ?? null, effort: r.effort ?? null, ...patch };
      };
      return v_flex()
        .gap(8)
        .child(
          h_flex()
            .gap(10)
            .items_center()
            .child(div().w(110).text_color(t.dim).child("Reviewer"))
            .child(
              choose(
                "wb-rev",
                reviewers.map((a) => /** @type {[string, string]} */ ([a.key, a.name])),
                agent,
                (v) => set({ agent: v, model: null, effort: null }),
              ),
            ),
        )
        .when(models.length > 0, (el) =>
          el.child(
            h_flex()
              .gap(10)
              .items_center()
              .child(div().w(110).text_color(t.dim).child("Reviewer model"))
              .child(
                choose(
                  "wb-rev-model",
                  [[null, "Agent's"], ...models.map((m) => /** @type {[string, string]} */ ([m, m]))],
                  r.agent === agent ? (r.model ?? null) : null,
                  (v) => set({ model: v }),
                ),
              ),
          ),
        )
        .child(
          h_flex()
            .gap(10)
            .items_center()
            .child(div().w(110).text_color(t.dim).child("Reviewer effort"))
            .child(
              choose(
                "wb-rev-effort",
                [[null, "Agent's"], ...EFFORTS.map((e) => /** @type {[Effort, string]} */ ([e, e[0].toUpperCase() + e.slice(1)]))],
                r.agent === agent ? (r.effort ?? null) : null,
                (v) => set({ effort: v }),
              ),
            ),
        )
        .child(note(t, "Runs read-only, without a UI, for \u201cAI review\u201d in the worktree review window."));
    }

    // ---- spaces: each one's icon and colors

    /** @param {Theme} t */
    spacesView(t) {
      const rows = spaces().map((sp, n) =>
        h_flex()
          .px(12)
          .py(8)
          .gap(10)
          .items_center()
          .when(n > 0, (el) => el.border_t(1).border_color(t.border))
          .child(spaceTile(t, spaceIcon(sp.id), 22) ?? div().size(22).rounded(6).border_1().border_color(t.input))
          .child(div().flex_1().min_w(0).truncate().child(sp.name))
          .child(button(`wb-sp-${sp.id}`, "Icon & colors…", () => this.openIconEditor(sp.id), { kind: "ghost", popover: `space-icon-${sp.id}` })),
      );
      return v_flex()
        .gap(14)
        .child(this.heading("Spaces", "An icon (or your emoji) on a colored tile for each space, shown in the sidebar."))
        .child(v_flex().rounded(RADIUS.dialog).border_1().border_color(t.border).bg(t.chrome).children(rows));
    }

    // ---- the icon editor (a popover from the space's button; Herdr's own callers open it with props { view: "space-icon", space })

    /** @param {string} spaceId */
    openIconEditor(spaceId) {
      togglePopover(`space-icon-${spaceId}`, ({ close, state }) => iconEditorView(colors(), state, close), {
        width: 380,
        height: 420,
        placement: "below-end",
        setup: () => iconEditorState(spaceId),
      });
    }

    initIcon() {
      this.iconState = iconEditorState(props().space);
    }

    /** @param {Theme} t */
    iconView(t) {
      return iconEditorView(t, this.iconState, () => closeOverlay(props()?.overlay));
    }

    // ---- after a Herdr update: rebuild the clones of its mods (sync.py), or say what didn't apply

    /** @param {Cx} cx */
    initWatch(cx) {
      this.watching = true;
      if (checking()) return;
      cx.spawn(async () =>
        migrateAndPublish()
          .then(pruneShared)
          .then(() => writePalette())
          .catch((e) => notify({ title: "Workbench settings not loaded", body: String(e instanceof Error ? e.message : e), level: "error" })),
      );
      const sync = `${appHome()}/tools/sync.py`;
      cx.spawn(async () => {
        const check = await exec("python3", [sync, "--check"]).catch(() => /** @type {import("herdr").ExecResult | null} */ (null));
        if (check?.code !== 3) return;
        const r = await exec("python3", [sync]).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
        if (r.code === 0) notify({ title: "Herdr updated its mods", body: "Workbench re-applied its changes to them.", level: "success" });
        else
          notify({
            title: "Workbench changes didn't apply after a Herdr update",
            body: `${(r.stderr || r.stdout || "").trim().slice(-300)}\nYour previous copies still work.`,
            level: "warning",
            timeout: 0,
          });
      });
    }

    // ---- usage: the bar under the work area (props { usage: true }) and its detail popover

    /** @param {Cx} cx */
    initUsage(cx) {
      this.usageMode = "bar";
      // The bar's last reading, so the popover shows it at once and only refreshes it (usage.py asks the CLIs: a second).
      const kept = shared("workbench.usage");
      /** @type {Record<string, UsageReport | null> | null} by agent */
      this.usage = kept?.usage ?? null;
      /** @type {Record<string, boolean>} false hides an agent */
      this.usagePrefs = kept?.prefs ?? {};
      /** @type {string | null | undefined} */
      this.usageError = undefined;
      this.usageRead = Boolean(kept);
      if (checking()) return;
      this.loadUsage(cx);
      cx.timer.every(120_000, (/** @type {Cx} */ cx) => {
        if (window()?.visible !== false) this.loadUsage(cx);
      });
    }

    /** @param {Cx} cx */
    loadUsage(cx) {
      cx.spawn(async (/** @type {Cx} */ cx) => {
        const [r, b] = await Promise.all([
          exec("python3", [`${appHome()}/mods/workbench/usage.py`]).catch((e) => ({ code: 1, stdout: "", stderr: String(e instanceof Error ? e.message : e) })),
          readJson("workbench.json"),
        ]);
        try {
          if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || `usage.py exited with ${r.code}`);
          this.usage = JSON.parse(r.stdout || "null");
          this.usageError = null;
        } catch (e) {
          this.usage = null;
          this.usageError = String(e instanceof Error ? e.message : e);
        }
        this.usagePrefs = b.data.usage ?? {};
        this.usageRead = true;
        if (this.usage) setShared("workbench.usage", { usage: this.usage, prefs: this.usagePrefs });
        cx.notify();
      });
    }

    shownUsage() {
      return USAGE_AGENTS.filter(([key]) => this.usagePrefs[key] !== false && this.usage?.[key]);
    }

    // How much is left of a usage window: red at 15 % or less, orange at 40 % or less.
    /** @param {number} leftPct @param {number} [width] */
    bar(leftPct, width = 46) {
      return meter(leftPct / 100, { tone: leftPct <= 15 ? "blocked" : leftPct <= 40 ? "warn" : "idle", width });
    }

    /** @param {Cx} cx */
    openUsage(cx) {
      this.loadUsage(cx);
      togglePopover("usage", ({ close }) => this.usageDetail(this.t, close), {
        width: 400,
        height: 90 + Math.max(1, this.shownUsage().length) * 64,
        placement: "above-start",
      });
    }

    /** @param {Theme} t */
    usageBar(t) {
      const shown = this.shownUsage();
      const quiet = (/** @type {string} */ text, /** @type {string} */ tip) => div().text_color(t.dim).tooltip(tip).child(text);
      return h_flex()
        .id("usage-bar")
        .size_full()
        .px(12)
        .items_center()
        .bg(t.background)
        .text_size(TEXT.meta)
        .text_color(t.muted)
        .border_t(1)
        .border_color(t.border)
        .child(
          anchor(
            h_flex()
              .id("usage-open")
              .h(HEIGHT.sm)
              .px(4)
              .mx(-4)
              .gap(10)
              .items_center()
              .rounded(RADIUS.control)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground)),
            "usage",
          )
            .on_click((_e, cx) => this.openUsage(cx))
            .when(Boolean(this.usageError), (el) => el.child(quiet("Usage unavailable", this.usageError)))
            .when(!this.usageError && !shown.length, (el) => el.child(quiet("—", this.usageRead ? "No usage yet" : "Reading usage…")))
            .children(
              this.usageError
                ? []
                : shown.map(([key, , program]) => {
                    const ws = this.usage[key].windows.map(windowState);
                    return h_flex()
                      .gap(6)
                      .items_center()
                      .flex_none()
                      .child(programIcon(program))
                      .child(this.bar(ws[0].left))
                      .child(div().child(ws.map((w) => `${w.left}%${w.resetIn ? ` ${w.resetIn}` : ""}`).join(" · ")));
                  }),
            ),
        );
    }

    /** @param {Theme} t */
    gearButton(t) {
      return h_flex()
        .id("workbench-gear")
        .size_full()
        .items_center()
        .justify_center()
        .bg(t.background)
        .border_t(1)
        .border_color(t.border)
        .child(iconButton("workbench-open", "settings", "Workbench settings", () => toggleSettings(), { size: "sm" }));
    }

    /** @param {Theme} t @param {() => void} close */
    usageDetail(t, close) {
      const shown = this.shownUsage();
      const ago = (/** @type {number | null | undefined} */ at) => (at ? left(Date.now() - at * 1000) : "?");
      return v_flex()
        .id("usage-detail")
        .size_full()
        .p(12)
        .gap(10)
        .bg(t.popover)
        .text_color(t.foreground)
        .text_size(TEXT.body)
        .child(
          h_flex()
            .items_center()
            .child(div().flex_1().font_semibold().child("Usage"))
            .child(
              iconButton("ud-settings", "settings", "Usage settings", () => {
                close();
                toggleSettings("usage");
              }),
            ),
        )
        .children(
          shown.length
            ? shown.map(([key, name, program]) => {
                const u = this.usage[key],
                  ws = u.windows.map(windowState);
                return v_flex()
                  .gap(6)
                  .p(8)
                  .rounded(RADIUS.menu)
                  .bg(t.raised)
                  .child(
                    h_flex()
                      .gap(8)
                      .items_center()
                      .child(programIcon(program))
                      .child(div().font_semibold().child(name))
                      .child(note(t, ws[0].resetIn ? `resets in ${ws[0].resetIn}` : "reset"))
                      .child(div().flex_1())
                      .child(note(t, `as of ${ago(u.at)} ago`)),
                  )
                  .child(
                    h_flex()
                      .gap(14)
                      .children(
                        ws.map((w) =>
                          h_flex()
                            .gap(6)
                            .items_center()
                            .text_size(TEXT.meta)
                            .child(div().text_color(t.dim).child(w.label))
                            .child(this.bar(w.left, 70))
                            .child(div().child(`${w.left}% left`)),
                        ),
                      ),
                  );
              })
            : [
                this.usageError
                  ? failure("Usage unavailable", { text: this.usageError, retry: (_e, cx) => this.loadUsage(cx) })
                  : this.usageRead
                    ? note(t, "No usage yet: Claude reports it while a session runs; Codex in its session files.")
                    : loading("Loading…"),
              ],
        );
    }

    /** @param {Theme} t */
    usageSettings(t) {
      const prefs = this.bench.usage ?? {};
      const set = (/** @type {string} */ key, /** @type {boolean} */ v) => {
        this.bench.usage = { ...(this.bench.usage ?? {}), [key]: v };
      };
      return v_flex()
        .gap(14)
        .child(this.heading("Usage", "Plan limits shown under the work area: what's left in the 5-hour and weekly windows, and when they reset."))
        .child(
          v_flex()
            .rounded(RADIUS.dialog)
            .border_1()
            .border_color(t.border)
            .bg(t.chrome)
            .children(
              USAGE_AGENTS.map(([key, name, program], n) =>
                h_flex()
                  .px(12)
                  .py(10)
                  .gap(10)
                  .items_center()
                  .when(n > 0, (el) => el.border_t(1).border_color(t.border))
                  .child(programIcon(program, ICON.lg))
                  .child(div().flex_1().child(name))
                  .child(
                    choose(
                      `us-${key}`,
                      [
                        [true, "Show"],
                        [false, "Hide"],
                      ],
                      prefs[key] !== false,
                      (v) => set(key, v),
                    ),
                  ),
              ),
            ),
        )
        .child(note(t, "Claude's numbers come from its status line while a session runs; Codex's from its newest session file."));
    }

    // ---- save

    /** Writes worktrees.json, workbench.json, keys.json, the palette and programs.json. @param {Cx} cx */
    save(cx) {
      this.readMethod();
      const saved = this.saved,
        bench = this.bench;
      const bad = saved.methods.map((m) => patternError(m.pattern) && `${m.name}: ${patternError(m.pattern)}`).find(Boolean);
      if (bad) {
        this.status = { text: bad, error: true };
        cx.notify();
        return;
      }
      for (const a of this.agents ?? []) {
        const models = this.agentInputs[a.key]?.models
          .value()
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        if (models) bench.agents[a.key] = { ...(bench.agents[a.key] ?? {}), models };
      }
      const runs = (this.agents ?? [])
        .map((a) => /** @type {[KnownAgent, string[]]} */ ([a, words(this.agentInputs[a.key]?.run.value() ?? "")]))
        .filter(([a, argv]) => argv.length && line(argv) !== line(a.run));
      const panels = this.panels?.value() ?? bench.panels ?? [],
        own = this.keys ? { panels, ...this.keys.saved(panels) } : { panels: bench.panels, prefix: bench.prefix, keys: bench.keys, commands: bench.commands };
      cx.spawn(async (/** @type {Cx} */ cx) => {
        try {
          await updateJson("worktrees.json", (d) => ({ ...d, tool: undefined, methods: saved.methods, default: saved.default }));
          publish(
            await updateJson("workbench.json", (d) => ({
              ...d,
              defaultAgent: bench.defaultAgent,
              agents: bench.agents,
              usage: bench.usage ?? d.usage,
              reviewer: bench.reviewer ?? d.reviewer,
              ...own,
            })),
          );
          if (this.keys) {
            await this.keys.write();
            await writePalette({ panels, commands: own.commands });
          }
          if (runs.length)
            await updateJson("programs.json", (d) => {
              d.programs ??= {};
              for (const [a, argv] of runs) d.programs[a.key] = { ...(d.programs[a.key] ?? {}), run: argv };
              return d;
            });
          for (const [a, argv] of runs) a.run = argv;
          this.status = { text: "Saved" };
        } catch (e) {
          this.status = { text: `Couldn't save: ${String(e instanceof Error ? e.message : e)}`, error: true };
        }
        cx.notify();
      });
    }
  },
);

/** The icon editor's draft for a space. @param {string} spaceId */
function iconEditorState(spaceId) {
  const mark = { icon: "code", fg: "background", bg: "ansi4", ...(spaceIcon(spaceId) ?? {}) };
  const st = {
    space: spaceId,
    mark,
    tab: mark.emoji ? "emoji" : "icon",
    emoji: InputState.new({ value: mark.emoji ?? "", placeholder: "Paste an emoji" }),
    hex: { fg: InputState.new({ placeholder: "#hex" }), bg: InputState.new({ placeholder: "#hex" }) },
  };
  for (const [which, state] of /** @type {["fg" | "bg", InputState][]} */ (Object.entries(st.hex)))
    state.on("change", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
      const v = state.value().trim();
      if (/^#[0-9a-fA-F]{6}$/.test(v)) {
        mark[which] = v;
        cx.notify();
      }
    });
  st.emoji.on("change", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => cx.notify());
  return st;
}

/** @param {Theme} t @param {ReturnType<typeof iconEditorState>} st @param {() => void} close @returns {El} */
function iconEditorView(t, st, close) {
  const sp = spaces().find((x) => x.id === st.space);
  const mark = { ...st.mark, ...(st.tab === "emoji" ? { emoji: st.emoji.value().trim(), icon: null } : { emoji: null }) };
  const swatches = (/** @type {"fg" | "bg"} */ which) =>
    h_flex()
      .gap(6)
      .items_center()
      .flex_wrap()
      .children(
        COLORS.map((c) =>
          div()
            .id(`ic-${which}-${c}`)
            .size(20)
            .rounded(RADIUS.control)
            .cursor_pointer()
            .bg(color(t, c))
            .border_2()
            .border_color(st.mark[which] === c ? t.foreground : t.border)
            .on_click((_e, cx) => {
              st.mark[which] = c;
              cx.notify();
            }),
        ),
      )
      .child(
        div()
          .w(96)
          .child(field(`ic-hex-${which}`, Input.new(st.hex[which]).w_full().text_color(t.foreground), { monospace: true })),
      );
  return v_flex()
    .id("space-icon")
    .size_full()
    .p(14)
    .gap(12)
    .bg(t.popover)
    .text_color(t.foreground)
    .text_size(TEXT.body)
    .child(
      h_flex()
        .gap(10)
        .items_center()
        .child(spaceTile(t, mark, 34) ?? div().size(34).rounded(RADIUS.menu).border_1().border_color(t.input))
        .child(
          v_flex()
            .child(
              div()
                .font_semibold()
                .child(sp?.name ?? "Space"),
            )
            .child(note(t, "Icon & colors")),
        ),
    )
    .child(
      tabs(
        "ic-tab",
        [
          { value: "icon", label: "Icon" },
          { value: "emoji", label: "Emoji" },
        ],
        st.tab,
        (v, cx) => {
          st.tab = v;
          cx.notify();
        },
      ),
    )
    .when(st.tab === "icon", (el) =>
      el
        .child(
          h_flex()
            .flex_wrap()
            .gap(6)
            .children(
              SPACE_ICONS.map((name) =>
                div()
                  .id(`ic-${name}`)
                  .size(30)
                  .rounded(RADIUS.control)
                  .flex()
                  .items_center()
                  .justify_center()
                  .cursor_pointer()
                  .when(st.mark.icon === name, (x) => x.bg(t.selected).border_1().border_color(t.muted))
                  .when(st.mark.icon !== name, (x) => x.hover((s) => s.bg(t.hover)))
                  .on_click((_e, cx) => {
                    st.mark.icon = name;
                    cx.notify();
                  })
                  .child(svg(iconPath(name)).size(ICON.lg).text_color(t.foreground)),
              ),
            ),
        )
        .child(v_flex().gap(6).child(note(t, "Icon color")).child(swatches("fg"))),
    )
    .when(st.tab === "emoji", (el) => el.child(field("ic-emoji", Input.new(st.emoji).w_full().text_color(t.foreground))))
    .child(v_flex().gap(6).child(note(t, "Tile color")).child(swatches("bg")))
    .child(div().flex_1())
    .child(
      h_flex()
        .gap(8)
        .justify_end()
        .child(
          button(
            "ic-reset",
            "Reset",
            () => {
              setSpaceIcon(st.space, null);
              close();
            },
            { kind: "ghost" },
          ),
        )
        .child(
          button(
            "ic-save",
            "Save",
            () => {
              if (st.tab === "emoji" && !mark.emoji) return;
              setSpaceIcon(st.space, { fg: st.mark.fg, bg: st.mark.bg, ...(mark.emoji ? { emoji: mark.emoji } : { icon: st.mark.icon }) });
              close();
            },
            { kind: "primary", icon: "check" },
          ),
        ),
    );
}
