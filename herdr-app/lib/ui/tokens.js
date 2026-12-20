// @ts-check
// The one scale every mod draws with. Sizes are px at zoom 1; colors come from theme() only.
import { settings, theme } from "herdr";

/** A color gpui takes: `#rrggbb` or `#rrggbbaa`. @typedef {`#${string}`} Color */

/**
 * The colors every theme names (light and dark alike).
 * @typedef {"background" | "canvas" | "chrome" | "surface" | "popover" | "raised" | "hover" | "selected" | "border" | "input"
 *   | "foreground" | "muted" | "dim" | "accent" | "accent_foreground" | "solid" | "solid_foreground" | "selection"
 *   | "working" | "blocked" | "done" | "idle" | "unknown"
 *   | "ansi0" | "ansi1" | "ansi2" | "ansi3" | "ansi4" | "ansi5" | "ansi6" | "ansi7"
 *   | "ansi8" | "ansi9" | "ansi10" | "ansi11" | "ansi12" | "ansi13" | "ansi14" | "ansi15"} ThemeColor
 */

/** The current theme's colors, typed. @returns {Record<ThemeColor, Color>} */
export const colors = () => /** @type {Record<ThemeColor, Color>} */ (theme());

/** Control heights: sm for dense rows and toolbars, md for buttons and rows, field for text inputs and selects. */
export const HEIGHT = { sm: 24, md: 28, field: 34 };

/** Corner radii: controls, menus and popovers, dialogs. */
export const RADIUS = { control: 6, menu: 8, dialog: 10 };

/** Text sizes: meta (hints, counts, timestamps), body, title. */
export const TEXT = { meta: 11, body: 12, title: 13 };

/** Icon sizes: inside sm controls, md controls and rows, headings; empty states. */
export const ICON = { sm: 12, md: 14, lg: 16, xl: 20 };

/** Menu geometry, shared by the menu and the height it asks its popup for. */
export const MENU = { row: 28, title: 24, separator: 9, padding: 5, width: 248 };

/**
 * A theme color with alpha, for washes behind text (`tint(t.blocked, 0.15)`).
 * Theme colors are `#rrggbb` or `#rrggbbaa`; anything else comes back as it is.
 * @param {Color} color
 * @param {number} alpha 0..1
 * @returns {Color}
 */
export function tint(color, alpha) {
  const hex = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color ?? "");
  if (!hex) return color;
  const base = hex[2] ? parseInt(hex[2], 16) / 255 : 1;
  const a = Math.round(Math.max(0, Math.min(1, alpha * base)) * 255);
  return `#${hex[1]}${a.toString(16).padStart(2, "0")}`;
}

/** The person's monospace font, for code, branches and paths. @returns {string} */
export const mono = () => String(settings()?.font ?? "JetBrains Mono");
