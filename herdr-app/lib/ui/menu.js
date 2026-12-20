// @ts-check
// Menus: a popover (popover.js) holding rows. One look and one behaviour for every menu in every mod.
import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { setShared } from "../config/state.js";
import { HEIGHT, ICON, MENU, RADIUS, TEXT, colors, tint } from "./tokens.js";
import { icon } from "./icons.js";
import { togglePopover } from "./popover.js";

/**
 * @typedef {import("./icons.js").IconName} IconName
 * @typedef {{
 *   label: string,
 *   sub?: string,
 *   icon?: IconName,
 *   hint?: string,
 *   checked?: boolean,
 *   disabled?: boolean,
 *   danger?: boolean,
 *   confirm?: string,
 *   separated?: boolean,
 *   items?: MenuItem[],
 *   pinned?: boolean,
 *   lead?: any,
 *   onSelect?: (cx: any) => void | Promise<unknown>,
 * }} MenuItem
 *   sub: a second line under the label, dim: what the choice does · hint: a key or a short note on the right · checked: a check on the right · confirm: a dangerous item asks
 *   "click again" with this text first · separated: a line above it · items: a submenu, opened as a page in the same popup ·
 *   pinned: stays when a filter hides the rest (an "Add…" at the end) · lead: an element in place of the icon (a program's icon) ·
 *   onSelect: gets the popup's cx (clipboard, open_url); when it returns a promise, the menu stays until it settles
 *   (closing a popup cancels what it started).
 * @typedef {import("./popover.js").Placement} Placement
 */

/**
 * The popup height a menu needs: its tallest page (a submenu replaces the title with a "back" row).
 * @param {MenuItem[]} items
 * @param {string} [title]
 * @returns {number}
 */
export function menuHeight(items, title) {
  const page = (/** @type {MenuItem[]} */ list, /** @type {boolean} */ head) =>
    MENU.padding * 2 + (head ? MENU.title : 0) + list.reduce((h, it) => h + (it.sub ? MENU.rowSub : MENU.row) + (it.separated ? MENU.separator : 0), 0);
  /** @type {(list: MenuItem[], head: boolean) => number[]} */
  const pages = (list, head) => [page(list, head), ...list.filter((it) => it.items).flatMap((it) => pages(/** @type {MenuItem[]} */ (it.items), true))];
  return Math.max(...pages(items, Boolean(title)));
}

/** A filtered menu is never taller than this; its rows scroll. */
const FILTERED_MAX = 460;

/**
 * Opens the menu of control `key` (or closes it when open). A choice runs its onSelect, then the menu closes and
 * the mods redraw.
 * @param {string} key the control's popover key (pass the same key to its button's `popover` option)
 * @param {MenuItem[]} items
 * @param {{ title?: string, placement?: Placement, width?: number, at?: { x: number, y: number }, bounds?: import("./popover.js").Bounds, filter?: string }} [options]
 *   at: a right-click's position, for a context menu · bounds: the control's, when the kit didn't anchor it ·
 *   filter: a search field on top with this placeholder (long lists: branches, worktrees); the rows scroll
 */
export function openMenu(key, items, { title, placement = "below-end", width = MENU.width, at, bounds, filter } = {}) {
  const state = menuState(items, title);
  const height = filter ? Math.min(FILTERED_MAX, menuHeight(items, title) + HEIGHT.field + 6) : menuHeight(items, title);
  return togglePopover(key, ({ close, state: popup, focus }) => menuView(key, state, close, popup?.filter, focus), {
    width,
    height,
    placement,
    at,
    bounds,
    setup: filter
      ? (/** @type {any} */ cx) => {
          const input = InputState.new({ placeholder: filter });
          input.on("change", (/** @type {any} */ _e, /** @type {any} */ c) => (c ?? cx)?.notify?.());
          input.focus();
          return { filter: input };
        }
      : undefined,
  });
}

/**
 * A menu drawn by a mod that is itself the popup (Herdr opened it: a terminal menu). Keep `state` on the view
 * (`this.menu ??= menuState(items)`) so pages and armed rows survive redraws.
 * @param {MenuItem[]} items
 * @param {string} [title]
 */
export const menuState = (items, title) => ({ pages: [{ title, items }], armed: /** @type {number | null} */ (null), at: -1 });

/**
 * Draws a menu; `close` is called once a chosen item's onSelect is done.
 * @param {string} key unique ids for its rows
 * @param {{ pages: { title?: string, items: MenuItem[] }[], armed: number | null, at?: number }} state from menuState()
 * @param {() => void} close
 * @param {any} [filter] an InputState: a search field on top that hides rows whose label doesn't contain it
 * @param {any} [focus] a focus handle: ↑ ↓ move, Enter or → chooses (→ opens a submenu), ← goes back
 */
export function menuView(key, state, close, filter, focus) {
  const t = colors();
  const page = state.pages[state.pages.length - 1];
  const nested = state.pages.length > 1;
  const query = !nested && filter ? String(filter.value()).trim().toLowerCase() : "";
  const shown = query ? page.items.filter((it) => it.pinned || it.label.toLowerCase().includes(query)) : page.items;
  // Room for icons only when some row on this page has one: then every row keeps it, so labels line up.
  const iconColumn = shown.some((it) => it.icon || it.lead);
  const choose = (/** @type {MenuItem} */ it, /** @type {number} */ n, /** @type {any} */ cx) => {
    if (it.disabled) return;
    if (it.items) {
      state.pages.push({ title: it.label, items: it.items });
      state.armed = null;
      state.at = -1;
      return cx.notify();
    }
    if (it.confirm && state.armed !== n) {
      state.armed = n;
      return cx.notify();
    }
    const done = () => {
      close();
      setShared("kit.chosen", Date.now());
    };
    const result = it.onSelect?.(cx);
    if (result && typeof (/** @type {any} */ (result).then) === "function") /** @type {Promise<unknown>} */ (result).finally(done);
    else done();
  };
  const back = (/** @type {any} */ cx) => {
    state.pages.pop();
    state.armed = null;
    state.at = -1;
    cx.notify();
  };
  const onKey = (/** @type {any} */ e, /** @type {any} */ cx) => {
    const usable = shown.filter((it) => !it.disabled);
    const current = shown[state.at ?? -1];
    if (e.key === "down" || e.key === "up") {
      const from = current ? usable.indexOf(current) : -1;
      const next = usable[(from + (e.key === "down" ? 1 : usable.length - 1 + (from < 0 ? 1 : 0))) % usable.length];
      state.at = next ? shown.indexOf(next) : -1;
    } else if ((e.key === "enter" || (e.key === "right" && current?.items)) && current) {
      choose(current, page.items.indexOf(current), cx);
    } else if (e.key === "left" && nested) {
      back(cx);
    } else return;
    cx.stop_propagation();
    cx.notify();
  };
  return v_flex()
    .id(`menu-${key}`)
    .size_full()
    .when(Boolean(focus), (/** @type {any} */ el) => el.track_focus(focus).on_key_down(onKey))
    .p(MENU.padding)
    .bg(t.popover)
    .text_size(TEXT.body)
    .when(nested, (/** @type {any} */ el) =>
      el.child(
        h_flex()
          .id(`menu-${key}-back`)
          .h(MENU.row)
          .px(8)
          .gap(8)
          .items_center()
          .rounded(RADIUS.control)
          .text_color(t.muted)
          .cursor_pointer()
          .hover((/** @type {any} */ s) => s.bg(t.hover))
          .on_click((/** @type {any} */ _e, /** @type {any} */ cx) => back(cx))
          .child(icon("chevron-left"))
          .child(
            div()
              .flex_1()
              .truncate()
              .child(page.title ?? ""),
          ),
      ),
    )
    .when(!nested && Boolean(page.title), (/** @type {any} */ el) =>
      el.child(
        div()
          .h(MENU.title)
          .px(8)
          .flex()
          .items_center()
          .text_size(TEXT.badge)
          .text_color(t.dim)
          .truncate()
          .child(/** @type {string} */ (page.title).toUpperCase()),
      ),
    )
    .when(!nested && Boolean(filter), (/** @type {any} */ el) =>
      el.child(
        h_flex()
          .h(HEIGHT.field)
          .mb(6)
          .px(9)
          .gap(7)
          .items_center()
          .rounded(RADIUS.control)
          .border_1()
          .border_color(t.input)
          .bg(t.surface)
          .child(icon("search", { size: ICON.sm, color: t.dim }))
          .child(div().flex_1().min_w(0).child(Input.new(filter).w_full().text_color(t.foreground))),
      ),
    )
    .child(
      v_flex()
        .id(`menu-${key}-rows`)
        .flex_1()
        .min_h(0)
        .when(Boolean(filter), (/** @type {any} */ el) => el.overflow_y_scrollbar())
        .children(
          shown.map((it, i) => {
            const n = page.items.indexOf(it);
            return menuRow(`menu-${key}-${n}`, it, (cx) => choose(it, n, cx), { armed: state.armed === n, iconColumn, active: i === state.at });
          }),
        ),
    );
}

/**
 * A menu row, for a popover that draws its own content (a branch list with sections): the same look as a menu's rows.
 * @param {string} id unique in the popover
 * @param {MenuItem} it its label, sub, icon or lead, hint, checked, disabled, danger, separated and submenu chevron are drawn; onSelect is not called
 * @param {(cx: any) => void} onClick
 * @param {{ iconColumn?: boolean, active?: boolean, armed?: boolean }} [options]
 *   iconColumn: keep room for an icon even when this row has none (so labels line up) ·
 *   active: the row the keys are on · armed: a dangerous row asking to be clicked again (shows it.confirm)
 */
export function menuRow(id, it, onClick, { iconColumn = Boolean(it.icon || it.lead), active = false, armed = false } = {}) {
  const t = colors();
  const color = it.disabled ? t.dim : it.danger || armed ? t.blocked : t.foreground;
  return v_flex()
    .flex_none()
    .when(Boolean(it.separated), (/** @type {any} */ el) => el.child(div().mx(2).my(4).h(1).bg(t.border)))
    .child(
      h_flex()
        .id(id)
        .h(it.sub ? MENU.rowSub : MENU.row)
        .px(8)
        .gap(8)
        .items_center()
        .rounded(RADIUS.control)
        .text_color(color)
        .when(armed, (/** @type {any} */ el) => el.bg(tint(t.blocked, 0.15)))
        .when(active && !armed, (/** @type {any} */ el) => el.bg(t.hover))
        .when(!it.disabled, (/** @type {any} */ el) =>
          el
            .cursor_pointer()
            .when(!armed, (/** @type {any} */ c) => c.hover((/** @type {any} */ s) => s.bg(t.hover)))
            .on_click((/** @type {any} */ _e, /** @type {any} */ cx) => onClick(cx)),
        )
        .when(iconColumn, (/** @type {any} */ el) =>
          el.child(it.lead ?? (it.icon ? icon(it.icon, { color: it.danger || armed ? t.blocked : t.muted }) : div().w(ICON.md).flex_none())),
        )
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .gap(1)
            .child(
              div()
                .min_w(0)
                .truncate()
                .child(armed ? /** @type {string} */ (it.confirm) : it.label),
            )
            .when(Boolean(it.sub) && !armed, (/** @type {any} */ el) =>
              el.child(
                div()
                  .min_w(0)
                  .truncate()
                  .text_size(TEXT.meta)
                  .text_color(t.dim)
                  .child(/** @type {string} */ (it.sub)),
              ),
            ),
        )
        .when(Boolean(it.hint), (/** @type {any} */ el) =>
          el.child(div().flex_none().max_w(140).truncate().text_size(TEXT.meta).text_color(t.dim).child(it.hint)),
        )
        .when(Boolean(it.checked), (/** @type {any} */ el) => el.child(icon("check", { size: ICON.sm, color: t.accent })))
        .when(Boolean(it.items), (/** @type {any} */ el) => el.child(icon("chevron-right", { size: ICON.sm, color: t.dim }))),
    );
}

/**
 * A context menu at a right-click: `on_mouse_down("right", (e) => contextMenu("row-7", e, items))`.
 * @param {string} key
 * @param {{ position?: { x: number, y: number } }} event the right press
 * @param {MenuItem[]} items
 * @param {{ title?: string, width?: number }} [options]
 */
export const contextMenu = (key, event, items, options = {}) => openMenu(key, items, { ...options, at: event.position, placement: "pointer" });
