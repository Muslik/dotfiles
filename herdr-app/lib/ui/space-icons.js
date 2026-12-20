import { div, svg } from "gpui-kit";
import { shared, setShared } from "herdr";
import { legacyIcon } from "./legacy-icons.js";

// A space's mark: a monochrome icon (or the person's emoji) on a tile, with a fore and a back color.
// Stored in shared("space.icons") = { <space id>: { icon?, emoji?, fg, bg } }. Colors are theme names
// (ansi1, accent, …) or #hex. sync.py copies this file into my-sheet-side.

export const SPACE_ICONS = [
  "plane",
  "train",
  "bus",
  "hotel",
  "briefcase",
  "code",
  "globe",
  "box",
  "rocket",
  "star",
  "heart",
  "book",
  "home",
  "flask",
  "terminal",
  "card",
];
export const COLORS = ["ansi1", "ansi3", "ansi2", "ansi6", "ansi4", "ansi5", "accent", "foreground", "muted", "raised", "background"];
export const iconPath = (name) => legacyIcon("workbench/space-icons", name);

export const spaceIcon = (spaceId) => shared("space.icons")?.[spaceId] ?? null;

export function setSpaceIcon(spaceId, value) {
  const all = { ...(shared("space.icons") ?? {}) };
  if (value) all[spaceId] = value;
  else delete all[spaceId];
  setShared("space.icons", all);
}

export const color = (t, c) => (c?.startsWith("#") ? c : (t[c] ?? t.muted));

// The tile, or null when the space has no mark of its own.
export function spaceTile(t, mark, size = 18) {
  if (!mark || (!mark.icon && !mark.emoji)) return null;
  return div()
    .size(size)
    .flex_none()
    .rounded(Math.round(size * 0.28))
    .flex()
    .items_center()
    .justify_center()
    .bg(color(t, mark.bg ?? "raised"))
    .child(
      mark.emoji
        ? div()
            .text_size(size * 0.66)
            .child(mark.emoji)
        : svg(iconPath(mark.icon))
            .size(Math.round(size * 0.66))
            .text_color(color(t, mark.fg ?? "foreground")),
    );
}
