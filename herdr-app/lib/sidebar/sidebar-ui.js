// @ts-check
// Copied by sync.py into my-sheet-side as contexts-ui.js: the sidebar's context sections, the space
// menu's context items and the agents list's "by context" grouping. Reads what the contexts mod publishes.
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, closeOverlay, openOverlay, props, run } from "herdr";
import { setShared, shared } from "../config/state.js";
import { contextMenu } from "../ui/menu.js";
import { prompt } from "../ui/dialog.js";

const DEFAULTS = {
  order: ["work", "personal"],
  contexts: { work: { label: "Work", color: "ansi4" }, personal: { label: "Personal", color: "ansi5" } },
  fallback: "personal",
};
/** @typedef {{ order: string[], contexts: Record<string, { label: string, color?: string }>, fallback: string }} ContextsConfig */
/** @typedef {Record<string, import("../ui/tokens.js").Color>} Theme */
/**
 * The spaces list the sections are drawn into: where the active row is, the hovered header, the space row being dragged.
 * @typedef {{ activeAt: number, ctxHover?: string | null, pressed?: string | null, over?: unknown }} SectionStore
 * @typedef {{ w: import("herdr").SpaceInfo }} SpaceRow
 */
/** @returns {ContextsConfig} */
const config = () => /** @type {ContextsConfig} */ (shared("contexts.config") ?? DEFAULTS);

/** The context (section) of space `spaceId`. @param {string} spaceId @returns {string} */
export const contextOf = (spaceId) => shared("contexts.of")?.[spaceId] ?? config().fallback;
/** The name of space `spaceId`'s context. @param {string} spaceId @returns {string} */
export const contextLabel = (spaceId) => config().contexts[contextOf(spaceId)]?.label ?? contextOf(spaceId);
/** The place of space `spaceId`'s context in the order (unknown ones last). @param {string} spaceId @returns {number} */
export function contextRank(spaceId) {
  const i = config().order.indexOf(contextOf(spaceId));
  return i < 0 ? config().order.length : i;
}

// The space rows under one header per context. Every section shows, empty ones too ("No spaces").
// A header: click folds; "+" (on hover) makes a space in it; right click: rename, add, reorder,
// delete; dropping a dragged space row on it moves the space there. Keeps the store's activeAt
// pointing at the active row among the returned children, as the shipped list does for machine headers.
/**
 * The space rows under a header per context.
 * @template {SpaceRow} R
 * @param {SectionStore} store
 * @param {Theme} t
 * @param {boolean} collapsed the sidebar is a rail
 * @param {R[]} rows
 * @param {(row: R) => import("gpui-kit").Element} draw
 * @returns {import("gpui-kit").Element[]}
 */
export function contextSections(store, t, collapsed, rows, draw) {
  const cfg = config();
  const folded = new Set(shared("contexts.folded") ?? []);
  const ids = [...cfg.order, ...new Set(rows.map((r) => contextOf(r.w.id)).filter((c) => !cfg.order.includes(c)))];
  /** @type {import("gpui-kit").Element[]} */
  const out = [];
  store.activeAt = -1;
  /** @param {{ op: string, [more: string]: any }} op */
  const ask = (op) => setShared("contexts.ask", { ...op, at: Date.now() });
  for (const id of ids) {
    const mine = rows.filter((r) => contextOf(r.w.id) === id);
    const c = cfg.contexts[id] ?? { label: id, color: "accent" };
    const color = t[c.color] ?? /** @type {import("../ui/tokens.js").Color} */ (c.color) ?? t.accent;
    const isFolded = folded.has(id);
    const waiting = mine.some((r) => r.w.status === "blocked");
    const hovered = store.ctxHover === id,
      dropping = store.pressed && contextOf(store.pressed) !== id;
    /** @param {unknown} _e @param {any} cx */
    const toggle = (_e, cx) => {
      const next = new Set(folded);
      isFolded ? next.delete(id) : next.add(id);
      setShared("contexts.folded", [...next]);
      cx.notify();
    };
    /** @param {unknown} _e @param {any} cx */
    const drop = (_e, cx) => {
      if (!store.pressed) return;
      if (contextOf(store.pressed) !== id) ask({ op: "move", space: store.pressed, context: id });
      store.pressed = null;
      store.over = null;
      cx.notify();
    };
    /** @type {import("gpui-kit").Element} */
    const head = collapsed
      ? h_flex()
          .id(`ctx-${id}`)
          .h(14)
          .flex_none()
          .w_full()
          .justify_center()
          .items_center()
          .cursor_pointer()
          .tooltip(`${c.label} · ${mine.length}`)
          .on_click(toggle)
          .on_mouse_up("left", drop)
          .child(div().w(18).h(3).rounded(2).bg(color))
      : h_flex()
          .id(`ctx-${id}`)
          .h(24)
          .mt(out.length ? 8 : 2)
          .flex_none()
          .px(8)
          .gap(7)
          .items_center()
          .rounded(6)
          .cursor_pointer()
          .text_size(10.5)
          .font_semibold()
          .text_color(color)
          .hover((s) => s.bg(t.hover))
          .when(Boolean(dropping), (el) => el.border_1().border_color(color))
          .on_hover((h, cx) => {
            store.ctxHover = h ? id : store.ctxHover === id ? null : store.ctxHover;
            cx.notify();
          })
          .on_click(toggle)
          .on_mouse_up("left", drop)
          .on_mouse_down("right", (e) => contextMenu(`section-${id}`, e, sectionItems(id), { width: 220 }))
          .child(div().w(3).h(12).rounded(2).flex_none().bg(color))
          .child(c.label.toUpperCase())
          .child(div().text_color(t.dim).child(String(mine.length)))
          .child(div().flex_1())
          .when(isFolded && waiting, (el) => el.child(div().size(6).rounded(3).bg(t.blocked)))
          .when(hovered && !dropping, (el) =>
            el.child(
              div()
                .id(`ctx-new-${id}`)
                .size(18)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .rounded(4)
                .text_color(t.muted)
                .hover((s) => s.bg(t.raised).text_color(t.foreground))
                .tooltip(`New space in ${c.label}`)
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  setShared("contexts.create", { context: id, at: Date.now() });
                  run("space.new");
                })
                .child(svg("assets/icons/plus.svg").size(12)),
            ),
          )
          .child(
            svg(`assets/icons/chevron-${isFolded ? "right" : "down"}.svg`)
              .size(11)
              .flex_none()
              .text_color(t.dim),
          );
    const first = isFolded ? -1 : mine.findIndex((r) => r.w.active);
    if (first >= 0) store.activeAt = out.length + 1 + first;
    out.push(head);
    if (isFolded) continue;
    if (mine.length) out.push(...mine.map(draw));
    else if (!collapsed)
      out.push(
        h_flex()
          .id(`ctx-empty-${id}`)
          .h(26)
          .flex_none()
          .px(8)
          .pl(20)
          .items_center()
          .rounded(6)
          .text_size(11.5)
          .text_color(t.dim)
          .when(Boolean(dropping), (el) => el.bg(t.hover))
          .on_mouse_up("left", drop)
          .child("No spaces"),
      );
  }
  return out;
}

// A section header's menu. The contexts mod does the changes (contexts.ask).
/** @param {string} id @returns {import("../ui/menu.js").MenuItem[]} */
function sectionItems(id) {
  const cfg = config(),
    i = cfg.order.indexOf(id),
    last = cfg.order.length <= 1;
  /** @param {{ op: string, [more: string]: any }} op */
  const ask = (op) => setShared("contexts.ask", { ...op, at: Date.now() });
  /** A section's name: renames `value`, or adds a section when null. @param {string | null} value */
  const edit = async (value) => {
    const label = (
      await prompt({
        title: value ? "Rename section" : "New section",
        value: value ? (cfg.contexts[value]?.label ?? "") : "",
        placeholder: "Section name",
        ok: value ? "Rename" : "Add",
        validate: (v) => (v.trim() ? null : "A section needs a name"),
      })
    )?.trim();
    if (label) ask(value ? { op: "rename", context: value, label } : { op: "add", label });
  };
  return [
    {
      label: "Rename…",
      icon: "square-pen",
      onSelect: () => {
        edit(id);
      },
    },
    {
      label: "Add section…",
      icon: "plus",
      onSelect: () => {
        edit(null);
      },
    },
    { label: "Move up", icon: "chevron-up", disabled: i <= 0, onSelect: () => ask({ op: "shift", context: id, by: -1 }) },
    { label: "Move down", icon: "chevron-down", disabled: !(i >= 0 && i < cfg.order.length - 1), onSelect: () => ask({ op: "shift", context: id, by: 1 }) },
    {
      label: last ? "Delete (the last section stays)" : "Delete",
      icon: "trash-2",
      danger: true,
      disabled: last,
      separated: true,
      confirm: "Click again to delete",
      onSelect: () => ask({ op: "delete", context: id }),
    },
  ];
}

/**
 * Ends a project for good (a closed one comes back, see the contexts mod). Asks first.
 * @param {import("herdr").SpaceInfo} space
 */
export function askRemoveProject(space) {
  const busy = agents().filter((a) => a.space === space.id).length;
  setShared("contexts.removing", space.id);
  openOverlay({
    mod: "confirm",
    kind: "dialog",
    width: 420,
    height: 190,
    props: {
      title: `Remove ${space.name}?`,
      detail: `Its ${space.tabs.length} tab${space.tabs.length > 1 ? "s" : ""}${busy ? ` and ${busy} agent${busy > 1 ? "s" : ""}` : ""} will be closed and it leaves the sidebar. Files, branches and worktrees stay.`,
      command: { name: "contexts.remove-project" },
    },
  });
}

/**
 * Space menu items: move the space to another section.
 * @param {string} spaceId
 * @returns {{ label: string, icon: string, action: () => void }[]}
 */
export function contextItems(spaceId) {
  const cfg = config(),
    current = contextOf(spaceId);
  const close = () => closeOverlay(props()?.overlay);
  return cfg.order
    .filter((c) => c !== current)
    .map((c) => ({
      label: `Move to ${cfg.contexts[c]?.label ?? c}`,
      icon: "folder",
      action: () => {
        close();
        setShared("contexts.ask", { op: "move", space: spaceId, context: c, at: Date.now() });
      },
    }));
}
