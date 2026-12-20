// @ts-check
// Dialogs: centered, one frame, Enter for the main button and Esc for Cancel. They answer as promises.
import { div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { HEIGHT, RADIUS, TEXT, colors } from "./tokens.js";
import { button, field } from "./controls.js";
import { openDialog } from "./popover.js";

const WIDTH = 420;
const CHARS_PER_LINE = 50;

/** Room Herdr's dialog frame takes from the height asked for. */
const FRAME = 16;
const PADDING = 16;
const GAP = 16;

/**
 * Height for a dialog: padding, the title, `text` wrapped at its width (lines of 18), `extra` (a field and its gap),
 * the gap above the buttons and the buttons, and Herdr's frame.
 * @param {string} [text] @param {number} [extra]
 */
const dialogHeight = (text = "", extra = 0) => {
  const lines = Math.ceil(text.length / CHARS_PER_LINE);
  return FRAME + PADDING * 2 + 20 + (lines ? 6 + lines * 18 : 0) + extra + GAP + 28;
};

/** @param {any} t @param {string} title @param {string} [text] */
const heading = (t, title, text) =>
  v_flex()
    .gap(6)
    .child(
      div()
        .text_size(TEXT.title + 0.5)
        .font_semibold()
        .text_color(t.foreground)
        .child(title),
    )
    .when(Boolean(text), (/** @type {any} */ el) => el.child(div().text_size(TEXT.body).text_color(t.muted).whitespace_normal().line_height(1.5).child(text)));

let seq = 0;

/**
 * Asks to confirm. Resolves true for the main button, false for Cancel, Esc or a click beside it.
 * @param {{ title: string, text?: string, ok?: string, danger?: boolean }} options
 * @returns {Promise<boolean>}
 */
export function confirm({ title, text, ok = "OK", danger = false }) {
  return new Promise((resolve) => {
    let answer = false;
    openDialog(
      `confirm-${++seq}`,
      ({ close }) => {
        const t = colors();
        const answerWith = (/** @type {boolean} */ value) => {
          answer = value;
          close();
        };
        return v_flex()
          .id("kit-confirm")
          .size_full()
          .p(PADDING)
          .justify_between()
          .bg(t.popover)
          .rounded(RADIUS.dialog)
          .on_key_down((/** @type {any} */ e) => e.key === "enter" && answerWith(true))
          .child(heading(t, title, text))
          .child(
            h_flex()
              .gap(8)
              .justify_end()
              .child(button("kit-confirm-cancel", "Cancel", () => answerWith(false), { kind: "ghost" }))
              .child(button("kit-confirm-ok", ok, () => answerWith(true), { kind: danger ? "danger" : "primary" })),
          );
      },
      { width: WIDTH, height: dialogHeight(text), onClose: () => resolve(answer) },
    );
  });
}

/**
 * Asks for a line of text. Resolves the text for the main button or Enter, null for Cancel or Esc.
 * @param {{ title: string, text?: string, value?: string, placeholder?: string, ok?: string, validate?: (value: string) => string | null }} options
 *   validate: the reason a value can't be used (shown under the field, the main button waits), or null
 * @returns {Promise<string | null>}
 */
export function prompt({ title, text, value = "", placeholder = "", ok = "OK", validate }) {
  return new Promise((resolve) => {
    /** @type {string | null} */
    let answer = null;
    openDialog(
      `prompt-${++seq}`,
      ({ close, state }) => {
        const t = colors();
        const current = state.input.value();
        const problem = validate?.(current) ?? null;
        const submit = () => {
          if (problem) return;
          answer = current;
          close();
        };
        state.submit = submit;
        return v_flex()
          .id("kit-prompt")
          .size_full()
          .p(PADDING)
          .justify_between()
          .bg(t.popover)
          .rounded(RADIUS.dialog)
          .child(
            v_flex()
              .gap(12)
              .child(heading(t, title, text))
              .child(field("kit-prompt-field", Input.new(state.input).w_full(), { focused: true, invalid: current ? problem : null })),
          )
          .child(
            h_flex()
              .gap(8)
              .justify_end()
              .child(button("kit-prompt-cancel", "Cancel", () => close(), { kind: "ghost" }))
              .child(button("kit-prompt-ok", ok, () => submit(), { kind: "primary", disabled: Boolean(problem) })),
          );
      },
      {
        width: WIDTH,
        height: dialogHeight(text, HEIGHT.field + 12),
        setup: (/** @type {any} */ cx) => {
          const state = { input: InputState.new({ value, placeholder }), submit: () => {} };
          state.input.on("submit", () => state.submit());
          state.input.on("change", (/** @type {any} */ _e, /** @type {any} */ c) => c?.notify());
          state.input.focus();
          cx?.notify?.();
          return state;
        },
        onClose: () => resolve(answer),
      },
    );
  });
}
