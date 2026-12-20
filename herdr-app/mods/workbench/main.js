import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, theme, settings, closeOverlay, openOverlay, knownAgents, checking, spaces, exec, appHome, notify, nextCommand, setShared, shared, window } from "herdr";
import { SPACE_ICONS, COLORS, iconPath, spaceIcon, setSpaceIcon, spaceTile, color } from "./lib/ui/space-icons.js";
import { ui, icon } from "./lib/ui/ui.js";
import { toggleOverlay, overlayClosed } from "./lib/ui/toggle.js";
import { readJson, updateJson, methodsOf, defaultMethodId, normalized, METHOD_FIELDS, EFFORTS, PERMISSIONS, REVIEWERS, agentPrefs, shellWords, shellLine, patternError } from "./lib/config/workbench-config.js";

import { panelList } from "./lib/panels/panels.js";
import { PanelsView } from "./panels-view.js";
import { loadKeys, clearRecording } from "./keys-view.js";

// What panels.js and keymap.js read in every mod.
const publish = (b) => setShared("workbench.config", { panels: b.panels ?? [], prefix: b.prefix ?? null, keys: b.keys ?? {}, commands: b.commands ?? [] });

const SECTIONS = [["worktrees", "Worktrees", "mods/workspace-chrome/git-branch.svg"], ["agents", "Agents", "mods/bitbucket-pr/icons/agent.svg"],
  ["spaces", "Spaces", "mods/workspace-chrome/layers.svg"], ["panels", "Panels", "mods/workspace-chrome/panel-right.svg"], ["keys", "Keys", "mods/workbench/keyboard.svg"],
  ["usage", "Usage", "mods/workspace-chrome/clock.svg"]];
const USAGE_AGENTS = [["claude", "Claude", "icons/claude.svg"], ["codex", "Codex", "icons/codex.svg"]];

function left(ms) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`;
}

// A window as shown: what's left, and when it resets (a window past its reset is full again).
function windowState(w) {
  const now = Date.now() / 1000;
  const reset = w.resets_at && w.resets_at <= now;
  return { label: w.label, left: reset ? 100 : Math.max(0, Math.round(100 - w.used)), resetIn: reset || !w.resets_at ? null : left((w.resets_at - now) * 1000) };
}
const words = (s) => shellWords(s);
const line = (argv) => shellLine(argv);

// Workbench settings: how worktrees are made, and the agents people start. Herdr's own Settings
// can't host these (a mod adds only layout switches there), so they live in this window.
export default class Workbench extends View {
  init(_props, cx) {
    if (props()?.view === "space-icon") return this.initIcon(cx);
    if (props()?.usage || props()?.view === "usage") return this.initUsage(cx);
    if (props()?.watch) return this.initWatch(cx);
    if (props()?.gear) return (this.gear = true);
    this.section = props()?.section ?? "worktrees";
    this.handle = cx.focus_handle();
    this.saved = null;
    this.bench = null;
    this.agents = null;
    this.selected = null;
    this.inputs = {};
    this.agentInputs = {};
    this.open = null;
    this.status = null;
    if (checking()) return;
    this.handle.focus();
    cx.spawn(async (cx) => {
      const [w, b, known] = await Promise.all([readJson("worktrees.json"), readJson("workbench.json"), knownAgents({}).catch(() => [])]);
      this.saved = normalized(w.data);
      this.bench = { defaultAgent: null, agents: {}, ...b.data };
      this.agents = known;
      for (const a of known) this.agentInputs[a.key] = { run: InputState.new({ value: line(a.run) }), models: InputState.new({ value: agentPrefs(this.bench, a.key).models.join(", ") }) };
      this.select(this.saved.default);
      this.panels = new PanelsView(this.bench);
      try { this.keys = await loadKeys(this.bench); } catch (e) { this.keysError = String(e?.message ?? e); }
      cx.notify();
    });
    cx.spawn(async (cx) => { for (;;) { const command = await nextCommand(); this.keys?.onCommand(command, this.panels.value(), cx); } });
  }

  async close() {
    if (this.usageMode === "detail") overlayClosed("usage");
    else if (props()?.overlay && !this.iconSpace) overlayClosed("settings");
    if (this.keys?.recording) await clearRecording();
  }

  select(id) {
    this.selected = id;
    const m = methodsOf(this.saved).find((x) => x.id === id);
    this.inputs = { name: InputState.new({ value: m?.name ?? "", placeholder: "wt" }) };
    for (const [key, , hint] of METHOD_FIELDS) this.inputs[key] = InputState.new({ value: m?.[key] ?? "", placeholder: hint });
  }

  render(cx) {
    const t = theme();
    this.t = t;
    this.k = ui(t, settings().font ?? "JetBrains Mono");
    if (this.watching) return div();
    if (this.gear) return this.gearButton(t);
    if (this.iconSpace) return this.iconView(t);
    if (this.usageMode) return this.usageMode === "bar" ? this.usageBar(t) : this.usageDetail(t);
    return h_flex().id("workbench").size_full().track_focus(this.handle).bg(t.background).text_color(t.foreground).text_size(12.5)
      .on_key_down((e, cx) => {
        if (this.keys?.onKey(e, this.panels.value(), cx)) return cx.stop_propagation();
        if (e.key === "escape") { cx.stop_propagation(); closeOverlay(props()?.overlay); }
      })
      .child(v_flex().w(190).flex_none().h_full().p(10).gap(2).bg(t.chrome ?? t.background).border_r(1).border_color(t.border)
        .child(div().px(8).pt(4).pb(10).text_size(14).font_semibold().child("Workbench"))
        .children(SECTIONS.map(([id, label, ic]) => h_flex().id(`wb-nav-${id}`).h(30).px(10).gap(8).items_center().rounded(7).cursor_pointer()
          .when(this.section === id, (el) => el.bg(t.selected).text_color(t.foreground))
          .when(this.section !== id, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => { this.section = id; this.status = null; cx.notify(); })
          .child(svg(ic).size(14).text_color(t.dim)).child(label))))
      .child(v_flex().flex_1().min_w(0).h_full()
        .child(v_flex().id("wb-body").flex_1().min_h(0).overflow_y_scroll().p(20).gap(14)
          .child(this.saved === null ? this.k.text("meta", "Loading…") : this.section === "agents" ? this.agentsView(t) : this.section === "panels" || this.section === "keys" ? this.keysView(t) : this.section === "spaces" ? this.spacesView(t) : this.section === "usage" ? this.usageSettings(t) : this.worktreesView(t)))
        .child(h_flex().px(20).py(12).gap(8).items_center().border_t(1).border_color(t.border)
          .child(div().flex_1().min_w(0).truncate().child(this.status ? this.k.text(this.status.error ? "danger" : "secondary", this.status.text, 12) : div()))
          .child(this.k.button("wb-close", "Close", () => closeOverlay(props()?.overlay), { kind: "ghost" }))
          .child(this.k.button("wb-save", "Save", (_e, cx) => this.save(cx), { kind: "solid", name: "check" }))));
  }

  keysView(t) {
    if (!this.keys) return this.k.text(this.keysError ? "danger" : "meta", this.keysError ?? "Loading…");
    const heading = (a, b) => this.heading(a, b);
    return this.section === "panels" ? this.panels.render(t, this.k, this.keys, heading) : this.keys.render(t, this.k, this.panels.value(), heading);
  }

  heading(title, sub) {
    return v_flex().gap(4).child(div().text_size(15).font_semibold().child(title)).child(this.k.text("secondary", sub, 12));
  }

  // ---- worktrees

  worktreesView(t) {
    const k = this.k, mono = settings().font ?? "JetBrains Mono";
    const methods = methodsOf(this.saved), current = methods.find((m) => m.id === this.selected);
    const list = v_flex().rounded(10).border_1().border_color(t.border).bg(t.chrome ?? t.background).children(methods.map((m, n) => {
      const on = m.id === this.selected, star = m.id === this.saved.default;
      return h_flex().id(`wb-m-${m.id}`).h(40).px(12).gap(10).items_center().cursor_pointer().when(n > 0, (el) => el.border_t(1).border_color(t.border))
        .when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click((_e, cx) => { this.readMethod(); this.select(m.id); cx.notify(); })
        .child(div().id(`wb-star-${m.id}`).w(16).text_color(star ? t.accent : t.dim).cursor_pointer().tooltip("Default")
          .on_click((_e, cx) => { cx.stop_propagation(); this.saved.default = m.id; cx.notify(); }).child(star ? "★" : "☆"))
        .child(div().w(110).flex_none().font_semibold().truncate().child(m.name))
        .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(11.5).text_color(t.dim).child(m.create))
        .when(m.builtIn, (el) => el.child(k.tag("built-in")))
        .when(star, (el) => el.child(k.tag("default")));
    })).child(h_flex().id("wb-m-add").h(36).px(12).items_center().border_t(1).border_color(t.border).cursor_pointer().text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((_e, cx) => this.addMethod(cx)).child("+ Add method"));
    const field = ([key, label]) => h_flex().gap(12).items_center()
      .child(div().w(170).flex_none().text_color(t.dim).text_size(12).child(label))
      .child(current?.builtIn ? div().flex_1().min_h(30).px(10).py(6).rounded(7).bg(t.raised).font_family(mono).text_size(12).text_color(t.muted).child(current[key] || "—")
        : div().id(`wb-f-${key}`).flex_1().min_h(30).px(10).py(5).flex().items_center().rounded(7).border_1().border_color(t.input).bg(t.raised).cursor_text()
          .font_family(mono).text_size(12).child(Input.new(this.inputs[key]).w_full().text_color(t.foreground)));
    return v_flex().gap(14)
      .child(this.heading("Worktrees", "How worktrees are made and removed. The ★ one is used unless you pick another in Add worktree."))
      .child(list)
      .when(Boolean(current), (el) => el.child(v_flex().p(14).gap(8).rounded(10).border_1().border_color(t.border)
        .child(h_flex().items_center().child(div().flex_1().font_semibold().child(current.builtIn ? `${current.name} (built-in, read only)` : "Edit method"))
          .when(!current.builtIn, (x) => x.child(k.button("wb-m-del", "Delete", (_e, cx) => this.deleteMethod(cx), { kind: "ghost", name: "x" }))))
        .child(field(["name", "Name"]))
        .children(METHOD_FIELDS.map(field))
        .child(k.text("meta", "Placeholders: {branch} {base} {path} {repo} {main} {dir} — filled in shell-quoted.", 11.5))));
  }

  readMethod() {
    if (!this.selected || this.selected === "git") return;
    const m = { id: this.selected, name: this.inputs.name.value().trim() || this.selected };
    for (const [key] of METHOD_FIELDS) {
      const v = this.inputs[key].value().trim();
      if (v) m[key] = v;
    }
    this.saved.methods = this.saved.methods.map((x) => (x.id === m.id ? m : x));
  }

  addMethod(cx) {
    this.readMethod();
    const id = `method-${Date.now().toString(36)}`;
    this.saved.methods.push({ id, name: "New method", create: "", attach: "", path: "", remove: "" });
    this.select(id);
    cx.notify();
  }

  deleteMethod(cx) {
    this.saved.methods = this.saved.methods.filter((m) => m.id !== this.selected);
    if (this.saved.default === this.selected) this.saved.default = "git";
    this.select(this.saved.default);
    cx.notify();
  }

  // ---- agents

  agentsView(t) {
    const k = this.k, mono = settings().font ?? "JetBrains Mono";
    const installed = (this.agents ?? []).filter((a) => a.installed);
    const pic = (a) => (a.icon ? (a.tint ? svg(a.icon).size(16).text_color(t.foreground) : image(a.icon).size(16)) : div().size(16));
    const seg = (id, list, current, onPick) => h_flex().p(2).gap(2).rounded(7).border_1().border_color(t.input).children(list.map(([v, label]) =>
      div().id(`${id}-${v}`).px(9).py(3).rounded(5).cursor_pointer().text_size(11.5)
        .when(current === v, (el) => el.bg(t.raised).text_color(t.foreground)).when(current !== v, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
        .on_click((_e, cx) => { onPick(v); cx.notify(); }).child(label)));
    const set = (key, patch) => { this.bench.agents[key] = { ...(this.bench.agents[key] ?? {}), ...patch }; };
    const rows = installed.map((a, n) => {
      const prefs = agentPrefs(this.bench, a.key), open = this.open === a.key, isDefault = this.bench.defaultAgent === a.key;
      return v_flex().when(n > 0, (el) => el.border_t(1).border_color(t.border))
        .child(h_flex().px(12).py(10).gap(10).items_center()
          .child(pic(a))
          .child(v_flex().flex_1().min_w(0).gap(4).child(div().font_semibold().child(a.name))
            .child(div().id(`wb-run-${a.key}`).min_h(26).px(8).py(3).flex().items_center().rounded(6).border_1().border_color(t.input).bg(t.raised).cursor_text()
              .font_family(mono).text_size(11.5).child(Input.new(this.agentInputs[a.key].run).w_full().text_color(t.foreground))))
          .child(seg(`wb-en-${a.key}`, [[true, "Enabled"], [false, "Off"]], prefs.enabled, (v) => set(a.key, { enabled: v })))
          .child(k.button(`wb-def-${a.key}`, isDefault ? "✓ Default" : "Default", (_e, cx) => { this.bench.defaultAgent = a.key; cx.notify(); }, { kind: isDefault ? "secondary" : "ghost" }))
          .child(k.iconButton(`wb-open-${a.key}`, open ? "up" : "down", "Models, effort, permissions", (_e, cx) => { this.open = open ? null : a.key; cx.notify(); })))
        .when(open, (el) => el.child(v_flex().px(12).pb(12).pl(38).gap(8)
          .child(h_flex().gap(12).items_center().child(div().w(110).text_color(t.dim).child("Models"))
            .child(div().id(`wb-models-${a.key}`).flex_1().min_h(26).px(8).py(3).flex().items_center().rounded(6).border_1().border_color(t.input).bg(t.raised).cursor_text()
              .font_family(mono).text_size(11.5).child(Input.new(this.agentInputs[a.key].models).w_full().text_color(t.foreground))))
          .child(h_flex().gap(12).items_center().child(div().w(110).text_color(t.dim).child("Default effort"))
            .child(seg(`wb-eff-${a.key}`, [[null, "Agent's"], ...EFFORTS.map((e) => [e, e[0].toUpperCase() + e.slice(1)])], prefs.effort, (v) => set(a.key, { effort: v }))))
          .child(h_flex().gap(12).items_center().child(div().w(110).text_color(t.dim).child("Permissions"))
            .child(seg(`wb-perm-${a.key}`, [[null, "Agent's"], ...PERMISSIONS], prefs.permission, (v) => set(a.key, { permission: v }))))));
    });
    return v_flex().gap(14)
      .child(this.heading("Agents", "The command each agent starts with (Herdr's programs.json), which ones show in launch menus, and launch defaults."))
      .child(h_flex().gap(10).items_center().child(div().w(110).text_color(t.dim).child("Default agent"))
        .child(seg("wb-default", installed.map((a) => [a.key, a.name]), this.bench.defaultAgent ?? installed[0]?.key, (v) => { this.bench.defaultAgent = v; })))
      .child(this.reviewerRow(t, installed, seg))
      .child(this.agents === null ? k.text("meta", "Looking for agents…") : v_flex().rounded(10).border_1().border_color(t.border).bg(t.chrome ?? t.background).children(rows))
      .child(k.text("meta", "Off hides an agent from Workbench menus (the + menu, Add worktree, the task board). Herdr's own Start an agent can't hide entries.", 11.5));
  }

  // The AI reviewer of the worktree review window: which agent, model and effort it runs with by default.
  reviewerRow(t, installed, seg) {
    const reviewers = installed.filter((a) => REVIEWERS.includes(a.key));
    if (!reviewers.length) return div();
    const r = this.bench.reviewer ?? {};
    const agent = reviewers.some((a) => a.key === r.agent) ? r.agent : reviewers[0].key;
    const models = agentPrefs(this.bench, agent).models;
    const set = (patch) => { this.bench.reviewer = { agent, model: r.model ?? null, effort: r.effort ?? null, ...patch }; };
    return v_flex().gap(8)
      .child(h_flex().gap(10).items_center().child(div().w(110).text_color(t.dim).child("Reviewer"))
        .child(seg("wb-rev", reviewers.map((a) => [a.key, a.name]), agent, (v) => set({ agent: v, model: null, effort: null }))))
      .when(models.length > 0, (el) => el.child(h_flex().gap(10).items_center().child(div().w(110).text_color(t.dim).child("Reviewer model"))
        .child(seg("wb-rev-model", [[null, "Agent's"], ...models.map((m) => [m, m])], r.agent === agent ? r.model ?? null : null, (v) => set({ model: v })))))
      .child(h_flex().gap(10).items_center().child(div().w(110).text_color(t.dim).child("Reviewer effort"))
        .child(seg("wb-rev-effort", [[null, "Agent's"], ...EFFORTS.map((e) => [e, e[0].toUpperCase() + e.slice(1)])], r.agent === agent ? r.effort ?? null : null, (v) => set({ effort: v }))))
      .child(this.k.text("meta", "Runs read-only, without a UI, for \u201cAI review\u201d in the worktree review window.", 11.5));
  }

  // ---- spaces: each one's icon and colors

  spacesView(t) {
    const rows = spaces().map((sp, n) => h_flex().px(12).py(8).gap(10).items_center().when(n > 0, (el) => el.border_t(1).border_color(t.border))
      .child(spaceTile(t, spaceIcon(sp.id), 22) ?? div().size(22).rounded(6).border_1().border_color(t.input))
      .child(div().flex_1().min_w(0).truncate().child(sp.name))
      .child(this.k.button(`wb-sp-${sp.id}`, "Icon & colors…", () => openIconEditor(sp.id), { kind: "ghost" })));
    return v_flex().gap(14)
      .child(this.heading("Spaces", "An icon (or your emoji) on a colored tile for each space, shown in the sidebar."))
      .child(v_flex().rounded(10).border_1().border_color(t.border).bg(t.chrome ?? t.background).children(rows));
  }

  // ---- the icon editor (a popup of its own: props { view: "space-icon", space })

  initIcon(cx) {
    this.iconSpace = props().space;
    this.handle = cx.focus_handle();
    this.mark = { icon: "code", fg: "background", bg: "ansi4", ...(spaceIcon(this.iconSpace) ?? {}) };
    this.iconTab = this.mark.emoji ? "emoji" : "icon";
    this.emoji = InputState.new({ value: this.mark.emoji ?? "", placeholder: "Paste an emoji" });
    this.hex = { fg: InputState.new({ placeholder: "#hex" }), bg: InputState.new({ placeholder: "#hex" }) };
    for (const [which, state] of Object.entries(this.hex)) state.on("change", (_e, cx) => {
      const v = state.value().trim();
      if (/^#[0-9a-fA-F]{6}$/.test(v)) { this.mark[which] = v; cx.notify(); }
    });
    this.emoji.on("change", (_e, cx) => cx.notify());
    if (!checking()) this.handle.focus();
  }

  iconView(t) {
    const k = this.k, sp = spaces().find((x) => x.id === this.iconSpace);
    const mark = { ...this.mark, ...(this.iconTab === "emoji" ? { emoji: this.emoji.value().trim(), icon: null } : { emoji: null }) };
    const swatches = (which) => h_flex().gap(6).items_center().flex_wrap()
      .children(COLORS.map((c) => div().id(`ic-${which}-${c}`).size(20).rounded(5).cursor_pointer().bg(color(t, c)).border_2()
        .border_color(this.mark[which] === c ? t.foreground : t.border).on_click((_e, cx) => { this.mark[which] = c; cx.notify(); })))
      .child(div().id(`ic-hex-${which}`).w(84).h(24).px(6).flex().items_center().rounded(5).border_1().border_color(t.input).bg(t.raised).cursor_text()
        .text_size(11.5).child(Input.new(this.hex[which]).w_full().text_color(t.foreground)));
    return v_flex().id("space-icon").size_full().p(14).gap(12).bg(t.popover).text_color(t.foreground).text_size(12.5).track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); closeOverlay(props()?.overlay); } })
      .child(h_flex().gap(10).items_center().child(spaceTile(t, mark, 34) ?? div().size(34).rounded(9).border_1().border_color(t.input))
        .child(v_flex().child(div().font_semibold().child(sp?.name ?? "Space")).child(k.text("meta", "Icon & colors", 11.5))))
      .child(h_flex().gap(16).border_b(1).border_color(t.border).children([["icon", "Icon"], ["emoji", "Emoji"]].map(([v, label]) =>
        div().id(`ic-tab-${v}`).pb(6).cursor_pointer().border_b_2().border_color(this.iconTab === v ? t.foreground : t.popover)
          .text_color(this.iconTab === v ? t.foreground : t.muted).on_click((_e, cx) => { this.iconTab = v; cx.notify(); }).child(label))))
      .when(this.iconTab === "icon", (el) => el.child(h_flex().flex_wrap().gap(6).children(SPACE_ICONS.map((name) =>
        div().id(`ic-${name}`).size(30).rounded(7).flex().items_center().justify_center().cursor_pointer()
          .when(this.mark.icon === name, (x) => x.bg(t.selected).border_1().border_color(t.muted)).when(this.mark.icon !== name, (x) => x.hover((s) => s.bg(t.hover)))
          .on_click((_e, cx) => { this.mark.icon = name; cx.notify(); }).child(svg(iconPath(name)).size(16).text_color(t.foreground)))))
        .child(v_flex().gap(6).child(k.text("meta", "Icon color", 11.5)).child(swatches("fg"))))
      .when(this.iconTab === "emoji", (el) => el.child(div().id("ic-emoji").h(32).px(10).flex().items_center().rounded(7).border_1().border_color(t.input).bg(t.raised)
        .cursor_text().child(Input.new(this.emoji).w_full().text_color(t.foreground))))
      .child(v_flex().gap(6).child(k.text("meta", "Tile color", 11.5)).child(swatches("bg")))
      .child(div().flex_1())
      .child(h_flex().gap(8).justify_end()
        .child(k.button("ic-reset", "Reset", () => { setSpaceIcon(this.iconSpace, null); closeOverlay(props()?.overlay); }, { kind: "ghost" }))
        .child(k.button("ic-save", "Save", () => {
          if (this.iconTab === "emoji" && !mark.emoji) return;
          setSpaceIcon(this.iconSpace, { fg: this.mark.fg, bg: this.mark.bg, ...(mark.emoji ? { emoji: mark.emoji } : { icon: this.mark.icon }) });
          closeOverlay(props()?.overlay);
        }, { kind: "solid", name: "check" })));
  }

  // ---- after a Herdr update: rebuild the clones of its mods (sync.py), or say what didn't apply

  initWatch(cx) {
    this.watching = true;
    if (checking()) return;
    cx.spawn(async () => publish((await readJson("workbench.json")).data));
    const sync = `${appHome()}/tools/sync.py`;
    cx.spawn(async () => {
      const check = await exec("python3", [sync, "--check"]).catch(() => null);
      if (check?.code !== 3) return;
      const r = await exec("python3", [sync]).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code === 0) notify({ title: "Herdr updated its mods", body: "Workbench re-applied its changes to them.", level: "success" });
      else notify({ title: "Workbench changes didn't apply after a Herdr update", body: `${(r.stderr || r.stdout || "").trim().slice(-300)}\nYour previous copies still work.`, level: "warning", timeout: 0 });
    });
  }

  // ---- usage: the bar under the work area (props { usage: true }) and its detail popover

  initUsage(cx) {
    this.usageMode = props()?.usage ? "bar" : "detail";
    // The bar's last reading, so the popover shows it at once and only refreshes it (usage.py asks the CLIs: a second).
    const kept = shared("workbench.usage");
    this.usage = kept?.usage ?? null;
    this.usagePrefs = kept?.prefs ?? {};
    this.usageRead = Boolean(kept);
    if (checking()) return;
    const load = (cx) => cx.spawn(async (cx) => {
      const [r, b] = await Promise.all([
        exec("python3", [`${appHome()}/mods/workbench/usage.py`]).catch(() => null),
        readJson("workbench.json"),
      ]);
      try { this.usage = JSON.parse(r?.stdout ?? "null"); } catch { this.usage = null; }
      this.usagePrefs = b.data.usage ?? {};
      this.usageRead = true;
      if (this.usage) setShared("workbench.usage", { usage: this.usage, prefs: this.usagePrefs });
      cx.notify();
    });
    load(cx);
    cx.timer.every(120_000, (cx) => { if (window()?.visible !== false) load(cx); });
  }

  shownUsage() {
    return USAGE_AGENTS.filter(([key]) => this.usagePrefs[key] !== false && this.usage?.[key]);
  }

  bar(t, leftPct, width = 46) {
    const c = leftPct <= 15 ? t.ansi1 : leftPct <= 40 ? t.ansi3 : t.muted;
    return div().w(width).h(5).flex_none().rounded(3).bg(t.raised).child(div().h_full().rounded(3).bg(c).w(Math.round(width * leftPct / 100)));
  }

  usageBar(t) {
    const shown = this.shownUsage();
    return h_flex().id("usage-bar").size_full().px(12).items_center().bg(t.background).text_size(11.5).text_color(t.muted)
      .border_t(1).border_color(t.border)
      .when(shown.length > 0, (el) => el.child(h_flex().id("usage-open").h(20).px(4).mx(-4).gap(10).items_center().rounded(5).cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", (e) => { this.usageAnchor = e.bounds ?? null; })
        .on_click(() => {
          const height = 90 + shown.length * 64, a = this.usageAnchor;
          const at = a ? { x: Math.max(8, a.x - 4), y: Math.max(8, a.y + a.height / 2 - 13 - height - 4) } : "pointer";
          toggleOverlay("usage", { mod: "workbench", kind: "popup", width: 400, height, at, props: { view: "usage", height } });
        })
        .children(shown.map(([key, , iconFile]) => {
          const ws = this.usage[key].windows.map(windowState);
          return h_flex().gap(6).items_center().flex_none()
            .child(image(iconFile).size(13))
            .child(this.bar(t, ws[0].left))
            .child(div().child(ws.map((w) => `${w.left}%${w.resetIn ? ` ${w.resetIn}` : ""}`).join(" · ")));
        }))));
  }

  gearButton(t) {
    return h_flex().id("workbench-gear").size_full().items_center().justify_center().bg(t.background).border_t(1).border_color(t.border)
      .child(div().id("workbench-open").size(20).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
        .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Workbench settings")
        .on_click(() => toggleOverlay("settings", { mod: "workbench", kind: "dialog", width: 880, height: 620, props: {} }))
        .child(svg("mods/workspace-chrome/settings.svg").size(13)));
  }

  usageDetail(t) {
    const shown = this.shownUsage(), k = this.k;
    const ago = (at) => (at ? left(Date.now() - at * 1000) : "?");
    return v_flex().id("usage-detail").w_full().when(Boolean(props()?.height), (el) => el.h(props().height)).when(!props()?.height, (el) => el.size_full()).p(12).gap(10).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .child(h_flex().items_center().child(div().flex_1().font_semibold().child("Usage"))
        .child(k.iconButton("ud-settings", "gear", "Usage settings", () => { closeOverlay(props()?.overlay); openOverlay({ mod: "workbench", kind: "dialog", width: 880, height: 620, props: { section: "usage" } }); })))
      .children(shown.length ? shown.map(([key, name, iconFile]) => {
        const u = this.usage[key], ws = u.windows.map(windowState);
        return v_flex().gap(6).p(8).rounded(8).bg(t.raised)
          .child(h_flex().gap(8).items_center().child(image(iconFile).size(14)).child(div().font_semibold().child(name))
            .child(k.text("meta", ws[0].resetIn ? `resets in ${ws[0].resetIn}` : "reset", 11.5)).child(div().flex_1())
            .child(k.text("meta", `as of ${ago(u.at)} ago`, 11)))
          .child(h_flex().gap(14).children(ws.map((w) => h_flex().gap(6).items_center().text_size(11.5)
            .child(div().text_color(t.dim).child(w.label)).child(this.bar(t, w.left, 70)).child(div().child(`${w.left}% left`)))));
      }) : [k.text("meta", this.usageRead ? "No usage yet: Claude reports it while a session runs; Codex in its session files." : "Loading…", 12)]);
  }

  usageSettings(t) {
    const prefs = this.bench.usage ?? {};
    const set = (key, v) => { this.bench.usage = { ...(this.bench.usage ?? {}), [key]: v }; };
    return v_flex().gap(14)
      .child(this.heading("Usage", "Plan limits shown under the work area: what's left in the 5-hour and weekly windows, and when they reset."))
      .child(v_flex().rounded(10).border_1().border_color(t.border).bg(t.chrome ?? t.background).children(USAGE_AGENTS.map(([key, name, iconFile], n) =>
        h_flex().px(12).py(10).gap(10).items_center().when(n > 0, (el) => el.border_t(1).border_color(t.border))
          .child(image(iconFile).size(16)).child(div().flex_1().child(name))
          .child(h_flex().p(2).gap(2).rounded(7).border_1().border_color(t.input).children([[true, "Show"], [false, "Hide"]].map(([v, label]) =>
            div().id(`us-${key}-${v}`).px(9).py(3).rounded(5).cursor_pointer().text_size(11.5)
              .when((prefs[key] !== false) === v, (el) => el.bg(t.raised).text_color(t.foreground)).when((prefs[key] !== false) !== v, (el) => el.text_color(t.muted))
              .on_click((_e, cx) => { set(key, v); cx.notify(); }).child(label)))))))
      .child(this.k.text("meta", "Claude's numbers come from its status line while a session runs; Codex's from its newest session file.", 11.5));
  }

  // ---- save

  save(cx) {
    this.readMethod();
    const saved = this.saved, bench = this.bench;
    const bad = saved.methods.map((m) => patternError(m.pattern) && `${m.name}: ${patternError(m.pattern)}`).find(Boolean);
    if (bad) { this.status = { text: bad, error: true }; cx.notify(); return; }
    for (const a of this.agents ?? []) {
      const models = this.agentInputs[a.key]?.models.value().split(",").map((s) => s.trim()).filter(Boolean);
      if (models) bench.agents[a.key] = { ...(bench.agents[a.key] ?? {}), models };
    }
    const runs = (this.agents ?? []).map((a) => [a, words(this.agentInputs[a.key]?.run.value() ?? "")]).filter(([a, argv]) => argv.length && line(argv) !== line(a.run));
    const panels = this.panels?.value() ?? bench.panels ?? [], own = this.keys ? { panels, ...this.keys.saved(panels) } : { panels: bench.panels, prefix: bench.prefix, keys: bench.keys, commands: bench.commands };
    cx.spawn(async (cx) => {
      try {
        await updateJson("worktrees.json", (d) => ({ ...d, tool: undefined, methods: saved.methods, default: saved.default }));
        await updateJson("workbench.json", (d) => ({ ...d, defaultAgent: bench.defaultAgent, agents: bench.agents, usage: bench.usage ?? d.usage, reviewer: bench.reviewer ?? d.reviewer, ...own }));
        publish(own);
        if (this.keys) {
          await this.keys.write();
          const palette = panelList(panels).map((p) => ({ title: p.name, command: `panels.${p.id}`, words: `panel ${p.id}` }));
          if (JSON.stringify((await readJson("mods/panels/mod.json")).data.palette) !== JSON.stringify(palette)) await updateJson("mods/panels/mod.json", (d) => ({ ...d, palette }));
        }
        if (runs.length) await updateJson("programs.json", (d) => {
          d.programs ??= {};
          for (const [a, argv] of runs) d.programs[a.key] = { ...(d.programs[a.key] ?? {}), run: argv };
          return d;
        });
        for (const [a, argv] of runs) a.run = argv;
        this.status = { text: "Saved" };
      } catch (e) {
        this.status = { text: `Couldn't save: ${String(e?.message ?? e)}`, error: true };
      }
      cx.notify();
    });
  }
}

export function openIconEditor(spaceId) {
  openOverlay({ mod: "workbench", kind: "popup", width: 380, height: 420, props: { view: "space-icon", space: spaceId } });
}
