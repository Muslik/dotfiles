// @ts-check
// Popovers, menus and dialogs, one behaviour everywhere:
// - a popover hangs from the control that opened it (its bounds, at any zoom), on the side asked for;
// - pressing that control again closes it; a click beside it or Esc closes it (Herdr does);
// - its content is an ordinary function of this module: the popup is a copy of the same mod, which draws it.
//
// A mod opts in once, around its view class:
//   export default withKit("wt-review", class Changes extends View { … });
import { checking, closeOverlay, openOverlay, props, settings } from "herdr";
import { div } from "gpui-kit";

/**
 * @typedef {{ x: number, y: number, width: number, height: number }} Bounds
 * @typedef {"below-end" | "below-start" | "above-start" | "above-end" | "right-end" | "right-start" | "pointer"} Placement
 * @typedef {{ close: () => void, overlay: string, state: any, focus: any }} PopoverApi
 *   focus: the popup's focus handle, for keys (a menu's arrows); it has the keyboard when the popup opens
 * @typedef {(api: PopoverApi) => any} PopoverContent
 */

/**
 * The registry of this mod's open popovers, per mod. On globalThis: a popup's copy may run a newer load of this module
 * (after a save) than the copy that opened it, and both must see the same registry.
 * @typedef {{ open: Map<string, string>, closedAt: Map<string, number>, content: Map<string, PopoverContent>, setup: Map<string, (cx: any) => any>, state: Map<string, any>, onClose: Map<string, () => void>, anchor: { key: string, bounds: Bounds, at: number } | null }} Registry
 * @type {Record<string, Registry>}
 */
/** @type {{ __herdrKit?: Record<string, Registry> }} */
const shelf = /** @type {any} */ (globalThis);
const registries = (shelf.__herdrKit ??= {});

/** This mod's name, set by withKit(): every mod has its own copy of this module. @type {string | null} */
let mod = null;

/** @returns {Registry} */
function registry() {
  if (!mod) throw new Error("popover: wrap the mod's view in withKit(<mod>, View)");
  return (registries[mod] ??= {
    open: new Map(),
    closedAt: new Map(),
    content: new Map(),
    setup: new Map(),
    state: new Map(),
    onClose: new Map(),
    anchor: null,
  });
}

/** A press on the control that has just closed its popover (the press itself closed it, as a click outside) is not a new open. */
const REOPEN_GUARD_MS = 400;
const GAP = 4;
const EDGE = 8;

/** @returns {{ kit: string, key: string, overlay: string } | null} */
const kitProps = () => {
  const p = /** @type {any} */ (props());
  return p?.kit ? p : null;
};

/**
 * Wraps a mod's view class so the mod can open popovers and dialogs: its popup copies draw them instead of the view.
 * @template {new (...args: any[]) => any} T
 * @param {string} name the mod's folder name: popups open as copies of it
 * @param {T} View
 * @returns {T}
 */
export function withKit(name, View) {
  mod = name;
  return class extends View {
    /** @param {any[]} args */
    init(...args) {
      const own = kitProps();
      if (own) {
        this.kitKey = own.key;
        this.kitFocus = args[1]?.focus_handle?.();
        if (!checking()) this.kitFocus?.focus();
        const kit = registry(),
          setup = kit.setup.get(own.key);
        if (setup) kit.state.set(own.key, setup(args[1]));
        return;
      }
      return super.init?.(...args);
    }

    /** @param {any} cx */
    render(cx) {
      const own = kitProps();
      return own ? drawPopover(own, this.kitFocus) : super.render(cx);
    }

    /** @param {any[]} args */
    close(...args) {
      if (this.kitKey) return popoverClosed(this.kitKey);
      return super.close?.(...args);
    }
  };
}

/** @param {{ key: string, overlay: string }} own */
/** @param {{ key: string, overlay: string }} own @param {any} focus */
function drawPopover(own, focus) {
  const kit = registry();
  const content = kit.content.get(own.key);
  if (!content) {
    closeOverlay(own.overlay);
    return div();
  }
  return content({ close: () => closeOverlay(own.overlay), overlay: own.overlay, state: kit.state.get(own.key), focus });
}

/** Called by the popup's copy when it goes, however it went. @param {string} key */
function popoverClosed(key) {
  const kit = registry();
  if (!kit.open.has(key)) return;
  const onClose = kit.onClose.get(key);
  for (const map of [kit.open, kit.content, kit.setup, kit.state, kit.onClose]) map.delete(key);
  kit.closedAt.set(key, Date.now());
  onClose?.();
}

/**
 * Remembers a press on the control of popover `key`, for a control that handles its own press
 * (`.on_mouse_down("left", (e, cx) => { rememberAnchor(key, e); cx.stop_propagation(); })`).
 * @param {string} key
 * @param {{ bounds?: Bounds }} event
 */
export function rememberAnchor(key, event) {
  if (event.bounds) registry().anchor = { key, bounds: event.bounds, at: Date.now() };
}

/**
 * Marks an element as the control of popover `key`: a popover opened for that key hangs from it.
 * Use on the trigger before its on_click (the press comes first).
 * @template E
 * @param {E} el
 * @param {string} key
 * @returns {E}
 */
export function anchor(el, key) {
  return /** @type {any} */ (el).on_mouse_down("left", (/** @type {{ bounds?: Bounds }} */ e) => {
    if (e.bounds) registry().anchor = { key, bounds: e.bounds, at: Date.now() };
  });
}

/**
 * Where a popup of this size goes for `placement`, in window pixels at zoom 1.
 * @param {Placement} placement
 * @param {Bounds | null} bounds the control's bounds in window pixels (as events report them), or null
 * @param {{ width: number, height: number }} size
 * @param {number} zoom
 * @returns {"pointer" | { x: number, y: number }}
 */
export function place(placement, bounds, { width, height }, zoom) {
  if (!bounds || placement === "pointer") return "pointer";
  const b = { x: bounds.x / zoom, y: bounds.y / zoom, w: bounds.width / zoom, h: bounds.height / zoom };
  const spots = {
    "below-end": [b.x + b.w - width, b.y + b.h + GAP],
    "below-start": [b.x, b.y + b.h + GAP],
    "above-start": [b.x, b.y - height - GAP],
    "above-end": [b.x + b.w - width, b.y - height - GAP],
    "right-end": [b.x + b.w + GAP, b.y + b.h - height],
    "right-start": [b.x + b.w + GAP, b.y],
  };
  const [x, y] = spots[placement];
  return { x: Math.max(EDGE, Math.round(x)), y: Math.max(EDGE, Math.round(y)) };
}

/**
 * Opens popover `key` from its control, or closes it when it is open: the control's press toggles it.
 * @param {string} key one per control (a row's menu: include the row's id)
 * @param {PopoverContent} content draws the popover; `close()` closes it
 * @param {{ width: number, height: number, placement?: Placement, at?: { x: number, y: number }, point?: { x: number, y: number }, bounds?: Bounds, setup?: (cx: any) => any, onClose?: () => void }} options
 *   at: a mouse event's position (window pixels, as events report them) instead of a control ·
 *   point: a position already in overlay units (a TextView selection's `position`) ·
 *   bounds: the control's bounds in window pixels when it isn't a kit-anchored control (a row another mod draws) ·
 *   setup: runs in the popup's copy before it draws (input states are made here, not in render); its result is `api.state` ·
 *   onClose: after it closed, however it closed
 * @returns {boolean} whether it opened
 */
export function togglePopover(key, content, { width, height, placement = "below-end", at, point, bounds, setup, onClose }) {
  const kit = registry();
  if (kit.open.has(key)) {
    closeOverlay(/** @type {string} */ (kit.open.get(key)));
    popoverClosed(key);
    return false;
  }
  if (Date.now() - (kit.closedAt.get(key) ?? 0) < REOPEN_GUARD_MS) return false;
  const zoom = Number(settings()?.zoom ?? 1);
  const fresh = bounds ?? (kit.anchor && kit.anchor.key === key && Date.now() - kit.anchor.at < 2000 ? kit.anchor.bounds : null);
  const spot = point
    ? { x: Math.round(point.x), y: Math.round(point.y) }
    : at
      ? { x: Math.round(at.x / zoom), y: Math.round(at.y / zoom) }
      : place(placement, fresh, { width, height }, zoom);
  kit.content.set(key, content);
  if (setup) kit.setup.set(key, setup);
  if (onClose) kit.onClose.set(key, onClose);
  kit.open.set(key, openOverlay({ mod: /** @type {string} */ (mod), kind: "popup", width, height, at: spot, props: { kit: "popover", key } }));
  return true;
}

/** Whether popover `key` is open now, for its control's "on" look. @param {string} key */
export const popoverOpen = (key) => registry().open.has(key);

/**
 * Opens a centered dialog drawn by `content`; Esc and a click beside it close it unless modal.
 * @param {string} key
 * @param {PopoverContent} content
 * @param {{ width: number, height: number, modal?: boolean, setup?: (cx: any) => any, onClose?: () => void }} options
 *   setup: runs in the dialog's copy before it draws (input states are made here, not in render); its result is `api.state`.
 *   onClose: after it closed, however (its buttons, Esc, a click beside it).
 */
export function openDialog(key, content, { width, height, modal = false, setup, onClose }) {
  const kit = registry();
  if (kit.open.has(key)) return;
  kit.content.set(key, content);
  if (setup) kit.setup.set(key, setup);
  if (onClose) kit.onClose.set(key, onClose);
  kit.open.set(key, openOverlay({ mod: /** @type {string} */ (mod), kind: "dialog", width, height, modal, props: { kit: "dialog", key } }));
}

/** For tests: forget every popover. */
export function resetPopovers() {
  for (const name of Object.keys(registries)) delete registries[name];
}
