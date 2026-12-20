import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, theme, settings, closeOverlay, openOverlay, exec, panes, spaces, run, checking } from "herdr";
import { ui, icon } from "./lib/ui/ui.js";
import { lossOf, inside } from "./lib/worktrees/worktrees-git.js";
import { performAndClose, loadSaved } from "./actions.js";
import { AddWorktree } from "./add.js";
import { Pick } from "./pick.js";
import { AgentPicker } from "./lib/agents/agent-picker.js";
import { methodOf, fill } from "./lib/config/workbench-config.js";


const OWN = new Set(["trash", "folder-open", "copy", "tab-plus"]);
const EDITORS = ["Cursor", "Visual Studio Code", "Zed", "PhpStorm", "WebStorm", "IntelliJ IDEA", "Sublime Text"];

// Worktrees as tabs of a project's space: the menus of the sidebar tree and the tab-row branch chip,
// and the Add / Remove worktree dialogs. Opened with openOverlay({ mod: "worktrees", props: { view } }).
export default class Worktrees extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.view = p.view ?? "menu";
    this.handle = cx.focus_handle();
    if (this.view === "add") this.add = new AddWorktree(cx);
    if (this.view === "launch") this.picker = new AgentPicker(cx, { allowCommand: false, fixed: p.agent });
    if (this.view === "remove") this.initRemove(p, cx);
    if (this.view === "pick") this.pick = new Pick();
    if (this.view === "menu") this.initMenu(cx);
    if (!checking()) (this.pick ?? this.handle).focus();
  }

  close() {
    closeOverlay(props()?.overlay);
  }

  render(cx) {
    const t = theme();
    this.k = ui(t, settings().font ?? "JetBrains Mono");
    const body = this.pick ? this.pick.render(t) : this.view === "add" ? this.add.render(t, this.k) : this.view === "launch" ? this.launchView(t) : this.view === "remove" ? this.removeView(t) : this.menuView(t);
    return v_flex().id("worktrees").map((el) => this.pick ? el.w_full() : el.size_full()).track_focus(this.handle).bg(this.view === "menu" || this.pick ? t.popover : t.background)
      .text_color(t.foreground).text_size(12.5)
      .on_key_down((e, cx) => {
        if (e.key === "escape") { cx.stop_propagation(); this.close(); } else if (this.view === "menu") this.menuKey(e, cx);
      })
      .child(body);
  }

  // ---- menu

  initMenu(cx) {
    this.at = -1;
    this.page = null;   // the open submenu
    this.apps = null;
    if (checking() || !(props()?.items ?? []).some((it) => it.openIn)) return;
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", 'for a in "$@"; do [ -d "/Applications/$a.app" ] && echo "$a"; done; exit 0', "sh", ...EDITORS]).catch(() => null);
      this.apps = (r?.stdout ?? "").split("\n").filter(Boolean);
      cx.notify();
    });
  }

  menuItems() {
    const items = props()?.items ?? [];
    if (!this.page) return items;
    return [{ label: "Finder", icon: "folder-open", action: { type: "open-in", path: this.page.openIn } },
      ...(this.apps ?? []).map((app) => ({ label: app, icon: "ext", action: { type: "open-in", app, path: this.page.openIn } }))];
  }

  pickItem(it, cx) {
    if (it.disabled) return;
    if (it.openIn) { this.page = it; this.at = -1; return cx.notify(); }
    performAndClose(it.action, cx, () => this.close());
  }

  menuKey(e, cx) {
    const items = this.menuItems(), step = e.key === "down" ? 1 : e.key === "up" ? -1 : 0;
    if (step) {
      for (let i = 0; i < items.length; i++) { this.at = (this.at + step + items.length) % items.length; if (!items[this.at].disabled) break; }
    } else if (e.key === "left" && this.page) { this.page = null; this.at = -1; }
    else if ((e.key === "enter" || (e.key === "right" && items[this.at]?.openIn)) && items[this.at]) this.pickItem(items[this.at], cx);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  menuView(t) {
    const p = props() ?? {}, title = this.page ? this.page.label : p.title;
    const glyph = (name) => OWN.has(name) ? `mods/worktrees/icons/${name}.svg` : name.includes("/") ? name : icon(name);
    return v_flex().id("wm").w_full().p(6).text_size(12.5)
      .when(Boolean(title), (el) => el.child(h_flex().id("wm-title").h(26).px(8).gap(5).items_center().text_size(11).font_semibold().text_color(t.dim)
        .when(Boolean(this.page), (x) => x.cursor_pointer().hover((h) => h.text_color(t.foreground)).on_click((_e, cx) => { this.page = null; this.at = -1; cx.notify(); })
          .child(svg("mods/workspace-chrome/chevron-left.svg").size(11).flex_none()))
        .child(div().min_w(0).truncate().child(title))))
      .children(this.menuItems().map((it, n) => v_flex()
        .when(Boolean(it.separated), (el) => el.child(div().mx(8).my(5).h(1).bg(t.border)))
        .child(h_flex().id(`wm-${this.page ? "in-" : ""}${n}`).h(28).px(8).gap(10).items_center().rounded(6)
          .text_color(it.disabled ? t.dim : it.danger ? t.ansi1 : t.foreground)
          .when(n === this.at, (el) => el.bg(t.selected))
          .when(!it.disabled, (el) => el.cursor_pointer().hover((s) => s.bg(it.danger ? `${t.ansi1}1f` : t.hover)).on_click((_e, cx) => this.pickItem(it, cx)))
          .child(it.icon ? svg(glyph(it.icon)).size(14).flex_none().text_color(it.danger ? t.ansi1 : t.muted) : div().w(14).flex_none())
          .child(div().flex_1().min_w(0).truncate().when(Boolean(it.mono), (el) => el.font_family(settings().font ?? "JetBrains Mono").text_size(12)).child(it.label))
          .when(Boolean(it.hint), (el) => el.child(div().flex_none().max_w(140).truncate().text_size(11).text_color(t.dim).child(it.hint)))
          .when(Boolean(it.openIn), (el) => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(12).flex_none().text_color(t.dim))))));
  }

  // ---- launch: an agent from the + menu, with model, effort, permissions and a first prompt

  launchView(t) {
    const p = props() ?? {};
    const go = () => {
      const argv = this.picker.argv();
      if (!argv || argv.error) return;
      run("tab.new", { space: p.space, argv, focus: true });
      this.close();
    };
    return v_flex().size_full().p(14).gap(12).bg(t.popover)
      .on_key_down((e, cx) => { if (e.keystroke === "enter" && !e.modifiers?.shift) { cx.stop_propagation(); go(); } })
      .child(this.picker.render(t, "la"))
      .child(div().flex_1())
      .child(h_flex().gap(8).justify_end()
        .child(this.k.button("la-settings", "Agent settings…", () => { this.close(); openOverlay({ mod: "workbench", kind: "dialog", width: 880, height: 620, props: { section: "agents" } }); }, { kind: "ghost" }))
        .child(this.k.button("la-go", "Launch  ↵", () => go(), { kind: "solid" })));
  }

  // ---- remove

  initRemove(p, cx) {
    this.rm = { loss: null, busy: false, error: null };
    if (checking()) return;
    cx.spawn(async (cx) => {
      this.rm.loss = await lossOf(p.path).catch(() => ({ changed: 0, unpushed: 0 }));
      cx.notify();
    });
  }

  tabsIn(path) {
    const tabs = new Set(panes().filter((x) => inside(x.cwd, path)).map((x) => x.tab));
    return spaces().flatMap((s) => s.tabs.filter((tb) => tabs.has(tb.id)));
  }

  removeView(t) {
    const p = props() ?? {}, r = this.rm, k = this.k;
    const tabs = this.tabsIn(p.path), loss = r.loss;
    const risky = loss && (loss.changed || loss.unpushed);
    const facts = !loss ? [k.text("meta", "Checking…", 12)] : [
      k.text(loss.changed ? "danger" : "secondary", loss.changed ? `${loss.changed} uncommitted file${loss.changed > 1 ? "s" : ""} will be lost` : "No uncommitted changes", 12),
      k.text(loss.unpushed ? "danger" : "secondary", loss.unpushed ? `${loss.unpushed} commit${loss.unpushed > 1 ? "s" : ""} on no remote (kept on the branch)` : "Everything is pushed", 12),
      k.text(tabs.length ? "danger" : "secondary", tabs.length ? `Open in ${tabs.length} tab${tabs.length > 1 ? "s" : ""}: ${tabs.map((tb) => tb.name).join(", ")} — they will be closed` : "No terminals in it", 12),
    ];
    return v_flex().size_full().p(18).gap(12)
      .child(v_flex().gap(4).child(div().text_size(14).font_semibold().child("Remove worktree"))
        .child(h_flex().gap(6).items_center().child(svg("mods/workspace-chrome/git-branch.svg").size(13).text_color(t.dim))
          .child(div().font_family(settings().font ?? "JetBrains Mono").text_size(12).child(p.branch)))
        .child(k.text("meta", p.path, 11)))
      .child(v_flex().gap(6).children(facts))
      .child(k.text("meta", "The branch stays.", 11.5))
      .child(div().flex_1())
      .when(Boolean(r.error), (el) => el.child(div().whitespace_normal().child(k.text("danger", r.error, 12))))
      .child(h_flex().gap(8).justify_end()
        .child(k.button("wr-cancel", "Cancel", () => this.close(), { kind: "ghost" }))
        .child(k.button("wr-go", r.busy ? "Removing…" : risky ? "Remove anyway" : "Remove", (_e, cx) => this.remove(Boolean(risky), tabs, cx),
          { kind: "solid", disabled: !loss || r.busy })));
  }

  remove(force, tabs, cx) {
    const p = props() ?? {}, r = this.rm;
    if (r.busy) return;
    r.busy = true;
    r.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      for (const tb of tabs) run("tab.close", { id: tb.id, confirmed: true });
      const saved = await loadSaved();
      const tool = methodOf(saved, saved.repos?.[p.main]?.method);
      const cmd = fill(force ? tool.forceRemove : tool.remove, { path: p.path, branch: p.branch, main: p.main, repo: p.main.split("/").at(-1), dir: tool.dir });
      const out = await exec("sh", ["-c", cmd], { cwd: p.main }).catch((e) => ({ code: 1, stderr: String(e) }));
      r.busy = false;
      if (out.code === 0) this.close();
      else r.error = (out.stderr || out.stdout || `${cmd} failed`).trim();
      cx.notify();
    });
  }
}

