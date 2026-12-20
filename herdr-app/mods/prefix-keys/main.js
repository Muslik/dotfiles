import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { run, props, closeOverlay, openOverlay, spaces, panes, focused, nextCommand } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { RADIUS, TEXT, mono, colors } from "./lib/ui/tokens.js";
import { button } from "./lib/ui/controls.js";

// The contexts mod brings a closed space back; this ends it for good, as the space menu's item does.
function removeProject() {
  const space = spaces().find((s) => s.active);
  if (!space) return;
  setShared("contexts.removing", space.id);
  openOverlay({ mod: "confirm", kind: "dialog", width: 420, height: 190, props: {
    title: `Remove ${space.name}?`, detail: "Its tabs will be closed and it leaves the sidebar. Files, branches and worktrees stay.",
    command: { name: "contexts.remove-project" } } });
}
import { openById, toggleStack, stacked, stackStep } from "./lib/panels/panels.js";
import { DIGITS, actions, chord, norm, prefix, pretty, runCommand } from "./lib/panels/keymap.js";

// tmux-style prefix, ported from ~/.config/herdr/config.toml ([keys], prefix = ctrl+a).
// ctrl-a opens this popup; the next key runs one action and closes it.

// In a stacked tab every direction steps through the stack (h/k back, l/j on): the panes behind the front one can't be
// reached by direction.
const go = (direction) => () => stacked() ? stackStep(direction === "right" || direction === "down" ? 1 : -1) : run("pane.go", { direction });
const swap = (direction) => () => run("pane.swap", { direction });

// My tab row shows one worktree's tabs at a time and has its own commands for them.
const tabs = (name, native, args) => shared("layout") === "my-main" ? run(`my-sheet-tabs.${name}`) : run(native, args);

function cyclePane(step) {
  const space = spaces().find((s) => s.active);
  const tab = space?.tabs.find((t) => t.active);
  const list = panes().filter((p) => p.tab === tab?.id);
  if (list.length < 2) return;
  const at = list.findIndex((p) => p.pane === focused()?.pane);
  run("pane.focus", { pane: list[(at + step + list.length) % list.length].pane });
}

function newWorktree() {
  const space = spaces().find((s) => s.active);
  openOverlay({ mod: "worktree", kind: "dialog", width: 440, height: 260, props: { space: space?.id, action: "new" } });
}

// What each action of keymap.js does.
const ACT = {
  "split-down": () => run("pane.split", { direction: "down" }), "split-right": () => run("pane.split", { direction: "right" }),
  "close-pane": () => run("pane.close"), zoom: () => run("pane.zoom"), stack: () => toggleStack(),
  "focus-left": go("left"), "focus-down": go("down"), "focus-up": go("up"), "focus-right": go("right"),
  "swap-left": swap("left"), "swap-down": swap("down"), "swap-up": swap("up"), "swap-right": swap("right"),
  "next-pane": () => cyclePane(1), "prev-pane": () => cyclePane(-1), "rename-pane": () => run("pane.rename"), resize: "resize",
  "new-tab": () => tabs("new", "tab.new"), "next-tab": () => tabs("next", "tab.next"), "prev-tab": () => tabs("prev", "tab.prev"),
  "rename-tab": () => run("tab.rename"), "close-tab": () => run("tab.close"),
  picker: () => run("mod.open", { name: "my-picker" }), find: () => run("mod.open", { name: "my-picker" }),
  "next-space": () => run("space.next"), "prev-space": () => run("space.prev"), "rename-space": () => run("space.rename"), "new-space": () => run("space.new"),
  "close-space": () => removeProject(), "new-worktree": newWorktree,
  "next-agent": () => run("agent.next"), "prev-agent": () => run("agent.prev"),
  "git-history": () => openById("git"), sidebar: () => run("layout.toggle", { id: "sidebar" }), settings: () => run("app.settings"), help: () => run("app.help"),
  workbench: () => openOverlay({ mod: "workbench", kind: "dialog", width: 880, height: 620, props: {} }),
};

function perform(a) {
  if (a.command) return () => runCommand(a.command.command);
  return a.id.startsWith("panel-") ? () => openById(a.id.slice(6)) : ACT[a.id];
}

function actionFor(key) {
  const own = actions().find((a) => a.key && norm(a.key) === norm(key));
  if (own) return perform(own);
  const digit = /^(?:(ctrl|shift)-)?([1-9])$/.exec(key), index = Number(digit?.[2]);
  if (!digit) return norm(key) === norm(prefix()) ? () => run("terminal.send_key", { keys: prefix() }) : null;
  if (!digit[1]) return () => tabs(`tab-${index}`, "tab.select", { index });
  return () => run(digit[1] === "ctrl" ? "space.select" : "agent.select", { index });
}

const RESIZE = { h: "left", j: "down", k: "up", l: "right" };

// The headless copy (props.launcher, always in the layout) opens the popup with an explicit spec:
// mod.open would reuse the overlay spec Herdr read from mod.json the first time.
const SPEC = { mod: "prefix-keys", kind: "dialog", width: 900, height: 430 };

export default class PrefixKeys extends View {
  init(_props, cx) {
    this.launcher = props()?.launcher === true;
    if (this.launcher) {
      cx.spawn(async () => {
        for (;;) {
          const command = await nextCommand();
          if (command === "open") openOverlay(SPEC);
        }
      });
      return;
    }
    this.mode = "prefix";
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.spawn(async (cx) => {
      for (;;) {
        if ((await nextCommand()) === "literal") this.fire(() => run("terminal.send_key", { keys: prefix() }));
        cx.notify();
      }
    });
  }

  fire(action) {
    closeOverlay(props()?.overlay);
    action();
  }

  key(e, cx) {
    const key = chord(e);
    if (!key) return;
    if (this.mode === "resize") {
      const base = key.replace(/^shift-/, "");
      if (RESIZE[base]) run("pane.resize", { direction: RESIZE[base], px: key.startsWith("shift-") ? 120 : 40 });
      else if (["escape", "enter", "q"].includes(key)) closeOverlay(props()?.overlay);
      return;
    }
    const action = actionFor(key);
    if (action === "resize") {
      this.mode = "resize";
      cx.notify();
    } else if (action) {
      this.fire(action);
    } else {
      closeOverlay(props()?.overlay);
    }
  }

  render() {
    if (this.launcher) return div();
    const t = colors();
    const keycap = (k) => div().px(5).h(18).min_w(18).flex().items_center().justify_center().rounded(RADIUS.control).bg(t.raised)
      .font_family(mono()).text_size(TEXT.meta).text_color(t.foreground).child(pretty(k));
    const root = v_flex().id("prefix-keys").size_full().p(12).gap(10).bg(t.popover).text_size(TEXT.body)
      .track_focus(this.handle).on_key_down((e, cx) => { cx.stop_propagation(); this.key(e, cx); });
    if (this.mode === "resize") {
      return root.child(h_flex().gap(8).items_center().child(div().font_semibold().text_color(t.accent).child("RESIZE"))
        .child(div().text_color(t.muted).child("h j k l by 40px, ⇧ for 120px · Esc to finish")));
    }
    const all = actions().filter((a) => a.key && !a.id.startsWith("find")).map((a) => [a.key, a.label, a.group]), rows = [...all, ...DIGITS];
    const block = (g) => v_flex().gap(3).child(div().text_size(TEXT.meta).text_color(t.dim).mb(2).child(g.toUpperCase()))
      .children(rows.filter((x) => x[2] === g).map(([k, label]) => h_flex().gap(7).items_center().child(keycap(k)).child(div().min_w(0).truncate().text_color(t.muted).child(label))));
    const columns = [["Panes"], ["Tabs", "Agents"], ["Spaces"], ["Panels", "Other"], ["My commands"]].map((c) => c.filter((g) => rows.some((x) => x[2] === g))).filter((c) => c.length);
    return root
      .child(h_flex().gap(8).items_center()
        .child(div().font_semibold().text_color(t.accent).child("PREFIX"))
        .child(div().flex_1().text_color(t.dim).child(`${pretty(prefix())} · any other key cancels`))
        .child(button("pk-edit", "Change keys…", () => { closeOverlay(props()?.overlay); openOverlay({ mod: "workbench", kind: "dialog", width: 880, height: 620, props: { section: "keys" } }); }, { kind: "ghost", size: "sm" })))
      .child(h_flex().gap(14).items_start().children(columns.map((c) => v_flex().gap(14).w(158).flex_none().children(c.map(block)))));
  }
}
