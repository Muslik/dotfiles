import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { openOverlay, closeOverlay, props, home } from "herdr";
import { AgentPicker } from "./lib/agents/agent-picker.js";
import { segments } from "./lib/ui/widgets.js";
import { NAMES, folderOf, handoffPrompt, rename, start } from "./sessions.js";
import { button } from "./history.js";

// What the panel opens over itself: Rename and Hand off. They act through the panel (owner.act), since their
// own tasks end when they close.
export const owners = new Map();

export const openDialog = (owner, view, session) => openOverlay({ mod: "agent-history", kind: "dialog", width: view === "handoff" ? 560 : 420, height: view === "handoff" ? 620 : 170, props: { view, owner: owner.id, session } });

const frame = (t, title, sub) => v_flex().size_full().p(18).gap(12).bg(t.popover).text_color(t.foreground).text_size(12.5)
  .child(v_flex().gap(4).child(div().text_size(14).font_semibold().child(title)).when(Boolean(sub), (el) => el.child(div().whitespace_normal().text_size(12).text_color(t.muted).child(sub))));
const buttons = (t, label, go, disabled = false) => h_flex().gap(8).justify_end()
  .child(button(t, "ad-cancel", "Cancel", () => closeOverlay(props()?.overlay), { ghost: true })).child(button(t, "ad-go", label, (_e, cx) => go(cx), { solid: true, disabled }));

export class Rename {
  constructor(_cx, owner, session) {
    this.owner = owner;
    this.session = session;
    this.input = InputState.new({ value: session.title });
    this.input.on("submit", () => this.go());
    this.input.focus();
  }

  go() {
    const title = this.input.value().trim();
    closeOverlay(props()?.overlay);
    this.owner.act((cx) => this.owner.change(() => rename(this.session, title), cx));
  }

  render(t) {
    return frame(t, "Rename session", "Shown here only. Empty brings its own name back.")
      .child(div().h(32).px(10).flex().items_center().rounded(7).border_1().border_color(t.input).bg(t.raised).child(Input.new(this.input).w_full().text_color(t.foreground)))
      .child(div().flex_1()).child(buttons(t, "Rename", () => this.go()));
  }
}

export class Handoff {
  constructor(cx, owner, session) {
    this.owner = owner;
    this.session = session;
    this.how = "summary";
    this.picker = new AgentPicker(cx, { agentsOnly: true, allowCommand: false, placeholder: "What to do next (optional)" });
    cx.spawn(async (cx) => { this.folder = await folderOf(session, owner.folder()); cx.notify(); });
  }

  go(cx) {
    if (this.busy || !this.picker.agent()) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const argv = this.picker.argv(await handoffPrompt(this.session, this.how));
        if (!argv || argv.error) throw new Error(argv?.error ?? "Choose an agent");
        start(this.folder ?? this.owner.folder(), argv);
        closeOverlay(props()?.overlay);
      } catch (e) {
        this.busy = false;
        this.error = String(e?.message ?? e);
        cx.notify();
      }
    });
  }

  render(t) {
    const s = this.session, label = (text) => div().text_size(11).text_color(t.dim).child(text), folder = this.folder ?? "", at = folder.startsWith(home()) ? `~${folder.slice(home().length)}` : folder;
    return frame(t, "Hand off to another agent", "A new session goes on from here. This one stays as it is.")
      .child(h_flex().px(10).h(34).gap(8).items_center().rounded(7).border_1().border_color(t.border).bg(t.raised).child(div().min_w(0).truncate().child(s.title)).child(div().flex_none().text_color(t.dim).child(NAMES[s.agent])))
      .child(v_flex().id("ad-body").flex_1().min_h(0).overflow_y_scroll().gap(12)
        .child(this.picker.render(t, "ad"))
        .child(v_flex().gap(6).child(label("What it gets"))
          .child(h_flex().child(segments(t, "ad-how", [["summary", "Short summary"], ...(s.log ? [["full", "Full transcript"]] : [])], this.how, (v) => { this.how = v; })))
          .child(div().whitespace_normal().text_size(11.5).text_color(this.how === "full" ? t.ansi3 : t.dim).child(this.how === "full" ? "It is asked to read the whole log first. That takes longer and uses more of your limits."
            : "The first prompt, the latest turns, the files changed now and the path to the log.")))
        .child(v_flex().gap(4).child(label("Starts in")).child(div().truncate().text_size(12).text_color(t.muted).child(at || "…"))))
      .when(Boolean(this.error), (el) => el.child(div().whitespace_normal().text_color(t.ansi1).child(this.error)))
      .child(buttons(t, this.busy ? "Starting…" : "Start session", (cx) => this.go(cx), Boolean(this.busy)));
  }
}
