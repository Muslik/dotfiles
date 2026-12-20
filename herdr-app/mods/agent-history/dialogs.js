import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { home } from "herdr";
import { AgentPicker } from "./lib/agents/agent-picker.js";
import { HEIGHT, RADIUS, TEXT, colors } from "./lib/ui/tokens.js";
import { button, segments } from "./lib/ui/controls.js";
import { openDialog } from "./lib/ui/popover.js";
import { prompt } from "./lib/ui/dialog.js";
import { NAMES, folderOf, handoffPrompt, rename, start } from "./sessions.js";

// What the panel opens over itself: Rename and Hand off. They act through the panel (owner.act), since their
// own tasks end when they close.

/**
 * @typedef {import("./history.js").HistoryPanel} Owner
 * @typedef {import("./sessions.js").Session} Session
 */

/** Asks for a new name of the session. @param {Owner} owner @param {Session} session */
export async function renameSession(owner, session) {
  const title = await prompt({ title: "Rename session", text: "Shown here only. Empty brings its own name back.", value: session.title, ok: "Rename" });
  if (title !== null) owner.act((/** @type {any} */ cx) => owner.change(() => rename(session, title.trim()), cx));
}

/** The Hand off dialog: a new session of another agent goes on from this one. @param {Owner} owner @param {Session} session */
export function handoff(owner, session) {
  openDialog("ad-handoff", ({ close, state }) => /** @type {Handoff} */ (state).render(close), {
    width: 560,
    height: 620,
    setup: (cx) => new Handoff(cx, owner, session),
  });
}

class Handoff {
  /** @param {any} cx @param {Owner} owner @param {Session} session */
  constructor(cx, owner, session) {
    this.owner = owner;
    this.session = session;
    /** "summary" | "full" @type {string} */
    this.how = "summary";
    /** @type {string | null} */
    this.folder = null;
    this.busy = false;
    /** @type {string | null} */
    this.error = null;
    this.picker = new AgentPicker(cx, { agentsOnly: true, allowCommand: false, placeholder: "What to do next (optional)" });
    cx.spawn(async (/** @type {any} */ cx) => {
      this.folder = await folderOf(session, owner.folder());
      cx.notify();
    });
  }

  /** @param {any} cx @param {() => void} close */
  go(cx, close) {
    if (this.busy || !this.picker.agent()) return;
    this.busy = true;
    this.error = null;
    cx.notify();
    cx.spawn(async (/** @type {any} */ cx) => {
      try {
        const argv = this.picker.argv(await handoffPrompt(this.session, this.how));
        if (!Array.isArray(argv)) throw new Error(argv?.error ?? "Choose an agent");
        start(this.folder ?? this.owner.folder(), argv);
        close();
      } catch (e) {
        this.busy = false;
        this.error = String(e instanceof Error ? e.message : e);
        cx.notify();
      }
    });
  }

  /** @param {() => void} close */
  render(close) {
    const t = colors(),
      s = this.session,
      label = (/** @type {string} */ text) => div().text_size(TEXT.meta).text_color(t.dim).child(text),
      folder = this.folder ?? "",
      at = folder.startsWith(home()) ? `~${folder.slice(home().length)}` : folder;
    return v_flex()
      .id("ad-handoff")
      .size_full()
      .p(16)
      .gap(12)
      .bg(t.popover)
      .rounded(RADIUS.dialog)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .child(
        v_flex()
          .gap(6)
          .child(
            div()
              .text_size(TEXT.title + 0.5)
              .font_semibold()
              .child("Hand off to another agent"),
          )
          .child(div().whitespace_normal().text_color(t.muted).child("A new session goes on from here. This one stays as it is.")),
      )
      .child(
        h_flex()
          .px(10)
          .h(HEIGHT.field)
          .gap(8)
          .items_center()
          .rounded(RADIUS.control)
          .border_1()
          .border_color(t.border)
          .bg(t.raised)
          .child(div().min_w(0).truncate().child(s.title))
          .child(div().flex_none().text_color(t.dim).child(NAMES[s.agent])),
      )
      .child(
        v_flex()
          .id("ad-body")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .gap(12)
          .child(this.picker.render(t, "ad"))
          .child(
            v_flex()
              .gap(6)
              .child(label("What it gets"))
              .child(
                h_flex().child(
                  segments(
                    "ad-how",
                    [{ value: "summary", label: "Short summary" }, ...(s.log ? [{ value: "full", label: "Full transcript" }] : [])],
                    this.how,
                    (v, cx) => {
                      this.how = v;
                      cx.notify();
                    },
                  ),
                ),
              )
              .child(
                div()
                  .whitespace_normal()
                  .text_size(TEXT.meta)
                  .text_color(this.how === "full" ? t.ansi3 : t.dim)
                  .child(
                    this.how === "full"
                      ? "It is asked to read the whole log first. That takes longer and uses more of your limits."
                      : "The first prompt, the latest turns, the files changed now and the path to the log.",
                  ),
              ),
          )
          .child(
            v_flex()
              .gap(4)
              .child(label("Starts in"))
              .child(
                div()
                  .truncate()
                  .text_color(t.muted)
                  .child(at || "…"),
              ),
          ),
      )
      .when(Boolean(this.error), (el) => el.child(div().whitespace_normal().text_color(t.blocked).child(this.error)))
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(button("ad-cancel", "Cancel", () => close(), { kind: "ghost" }))
          .child(button("ad-go", this.busy ? "Starting…" : "Start session", (_e, cx) => this.go(cx, close), { kind: "primary", disabled: Boolean(this.busy) })),
      );
  }
}
