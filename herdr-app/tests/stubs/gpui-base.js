import { el } from "gpui-kit";
const state = (o = {}) => {
  let v = o.value ?? "",
    h = {},
    sel;
  return {
    value: () => v,
    set_value(x) {
      v = x;
      h.change?.({}, globalThis.CX);
    },
    on(k, f) {
      h[k] = f;
    },
    fire(k) {
      h[k]?.({}, globalThis.CX);
    },
    focus() {
      h.focus?.({}, globalThis.CX);
    },
    blur() {
      h.blur?.({}, globalThis.CX);
    },
    release() {},
    set_selected_range(r) {
      sel = r;
    },
    replace(t) {
      v = v.slice(0, sel.start) + t + v.slice(sel.end);
      h.change?.({}, globalThis.CX);
    },
  };
};
export const InputState = { new: state },
  TextareaState = { new: state },
  EditorState = { new: state };
export const ScrollHandle = {
  new: () => ({ offset: () => ({ y: 0 }), viewport_size: () => ({ height: 800 }), content_size: () => ({ height: 800 }), release() {}, scroll_to_item() {} }),
};
export const h_flex = el,
  v_flex = el,
  Scrollbar = { vertical: el, horizontal: el },
  Input = { new: el },
  Textarea = { new: el },
  Editor = { new: el },
  Button = { new: el };
