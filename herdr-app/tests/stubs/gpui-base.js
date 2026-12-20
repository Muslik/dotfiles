// Stand-in for gpui-base in tests: layout helpers are inert elements; text states keep a value and fire their handlers.
import { el } from "gpui-kit";

/** A text field's state: holds its value and calls the handlers registered with `on(event, fn)`. */
function textState(options = {}) {
  let value = options.value ?? "";
  let selection = null;
  const handlers = {};
  const fire = (event) => handlers[event]?.({}, globalThis.CX);

  return {
    value: () => value,
    set_value(next) {
      value = next;
      fire("change");
    },
    on(event, handler) {
      handlers[event] = handler;
    },
    fire,
    focus: () => fire("focus"),
    blur: () => fire("blur"),
    release() {},
    set_auto_grow() {},
    set_selected_range(range) {
      selection = range;
    },
    replace(text) {
      value = value.slice(0, selection.start) + text + value.slice(selection.end);
      fire("change");
    },
  };
}

export const InputState = { new: textState };
export const TextareaState = { new: textState };
export const EditorState = { new: textState };

export const ScrollHandle = {
  new: () => ({
    offset: () => ({ y: 0 }),
    viewport_size: () => ({ height: 800 }),
    content_size: () => ({ height: 800 }),
    scroll_to_item() {},
    release() {},
  }),
};

export const h_flex = el;
export const v_flex = el;
export const Scrollbar = { vertical: el, horizontal: el };
export const Input = { new: el };
export const Textarea = { new: el };
export const Editor = { new: el };
export const Button = { new: el };
