// @ts-check
// Menus: a popover (popover.js) holding rows. One look and one behaviour for every menu in every mod.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { setShared } from "herdr";
import { ICON, MENU, RADIUS, TEXT, colors, tint } from "./tokens.js";
import { icon } from "./icons.js";
import { togglePopover } from "./popover.js";

/**
 * @typedef {import("./icons.js").IconName} IconName
 * @typedef {{
 *   label: string,
 *   icon?: IconName,
 *   hint?: string,
 *   checked?: boolean,
 *   disabled?: boolean,
 *   danger?: boolean,
 *   confirm?: string,
 *   separated?: boolean,
 *   items?: MenuItem[],
 *   onSelect?: () => void,
 * }} MenuItem
 *   hint: a key or a short note on the right · checked: a check on the right · confirm: a dangerous item asks
 *   "click again" with this text first · separated: a line above it · items: a submenu, opened as a page in the same popup.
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
    MENU.padding * 2 + (head ? MENU.title : 0) + list.reduce((h, it) => h + MENU.row + (it.separated ? MENU.separator : 0), 0);
  /** @type {(list: MenuItem[], head: boolean) => number[]} */
  const pages = (list, head) => [page(list, head), ...list.filter((it) => it.items).flatMap((it) => pages(/** @type {MenuItem[]} */ (it.items), true))];
  return Math.max(...pages(items, Boolean(title)));
}

/**
 * Opens the menu of control `key` (or closes it when open). Each item's onSelect runs after the menu closed;
 * the mods redraw after a choice.
 * @param {string} key the control's popover key (pass the same key to its button's `popover` option)
 * @param {MenuItem[]} items
 * @param {{ title?: string, placement?: Placement, width?: number, at?: { x: number, y: number } }} [options]
 *   at: a right-click's position, for a context menu
 */
export function openMenu(key, items, { title, placement = "below-end", width = MENU.width, at } = {}) {
  const state = menuState(items, title);
  return togglePopover(key, ({ close }) => menuView(key, state, close), { width, height: menuHeight(items, title), placement, at });
}

/**
 * A menu drawn by a mod that is itself the popup (Herdr opened it: a terminal menu). Keep `state` on the view
 * (`this.menu ??= menuState(items)`) so pages and armed rows survive redraws.
 * @param {MenuItem[]} items
 * @param {string} [title]
 */
export const menuState = (items, title) => ({ pages: [{ title, items }], armed: /** @type {number | null} */ (null) });

/**
 * Draws a menu; `close` is called before an item's onSelect runs.
 * @param {string} key unique ids for its rows
 * @param {{ pages: { title?: string, items: MenuItem[] }[], armed: number | null }} state from menuState()
 * @param {() => void} close
 */
export function menuView(key, state, close) {
  const t = colors();
  const page = state.pages[state.pages.length - 1];
  const nested = state.pages.length > 1;
  // Room for icons only when some row on this page has one: then every row keeps it, so labels line up.
  const iconColumn = page.items.some((it) => it.icon);
  const choose = (/** @type {MenuItem} */ it, /** @type {number} */ n, /** @type {any} */ cx) => {
    if (it.disabled) return;
    if (it.items) {
      state.pages.push({ title: it.label, items: it.items });
      state.armed = null;
      return cx.notify();
    }
    if (it.confirm && state.armed !== n) {
      state.armed = n;
      return cx.notify();
    }
    close();
    it.onSelect?.();
    setShared("kit.chosen", Date.now());
  };
  return v_flex()
    .id(`menu-${key}`)
    .size_full()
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
          .on_click((/** @type {any} */ _e, /** @type {any} */ cx) => {
            state.pages.pop();
            state.armed = null;
            cx.notify();
          })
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
          .text_size(TEXT.meta - 0.5)
          .text_color(t.dim)
          .truncate()
          .child(/** @type {string} */ (page.title).toUpperCase()),
      ),
    )
    .children(page.items.map((it, n) => menuRow(key, it, n, state.armed === n, iconColumn, choose)));
}

/**
 * @param {string} key
 * @param {MenuItem} it
 * @param {number} n
 * @param {boolean} armed
 * @param {boolean} iconColumn whether the page's rows keep a column for icons
 * @param {(it: MenuItem, n: number, cx: any) => void} choose
 */
function menuRow(key, it, n, armed, iconColumn, choose) {
  const t = colors();
  const color = it.disabled ? t.dim : it.danger || armed ? t.blocked : t.foreground;
  return v_flex()
    .flex_none()
    .when(Boolean(it.separated), (/** @type {any} */ el) => el.child(div().mx(2).my(4).h(1).bg(t.border)))
    .child(
      h_flex()
        .id(`menu-${key}-${n}`)
        .h(MENU.row)
        .px(8)
        .gap(8)
        .items_center()
        .rounded(RADIUS.control)
        .text_color(color)
        .when(armed, (/** @type {any} */ el) => el.bg(tint(t.blocked, 0.15)))
        .when(!it.disabled, (/** @type {any} */ el) =>
          el
            .cursor_pointer()
            .when(!armed, (/** @type {any} */ c) => c.hover((/** @type {any} */ s) => s.bg(t.hover)))
            .on_click((/** @type {any} */ _e, /** @type {any} */ cx) => choose(it, n, cx)),
        )
        .when(iconColumn, (/** @type {any} */ el) =>
          el.child(it.icon ? icon(it.icon, { color: it.danger || armed ? t.blocked : t.muted }) : div().w(ICON.md).flex_none()),
        )
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .child(armed ? /** @type {string} */ (it.confirm) : it.label),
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
