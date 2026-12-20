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

/**
 * Heights: badge (counts, tags, pills), sm for dense controls and toolbars, row for tree rows (files, diff lines),
 * md for buttons and list rows, field for text inputs and selects, header for every panel's header
 * (36: an md control with 4 px above and below, an sm one with 6).
 */
export const HEIGHT = { badge: 18, sm: 24, row: 26, md: 28, field: 34, header: 36 };

/** Corner radii: badges (tags, pills, segment items), controls, a group of controls (segments), menus and popovers, dialogs. */
export const RADIUS = { badge: 5, control: 6, group: 7, menu: 8, dialog: 10 };

/**
 * Text sizes: badge (counts, tags, pills, section titles), meta (hints, timestamps), small (small buttons, segments),
 * body, code (diffs, code, paths in lists), title, prose (long text people read: descriptions, review bodies).
 */
export const TEXT = { badge: 10.5, meta: 11, small: 11.5, body: 12, code: 12.5, title: 13, prose: 14 };

/** Icon sizes: inside sm controls, md controls and rows, headings; empty states. */
export const ICON = { sm: 12, md: 14, lg: 16, xl: 20 };

/** Menu geometry, shared by the menu and the height it asks its popup for. rowSub: a row with a second line. */
export const MENU = { row: 28, rowSub: 42, title: 24, separator: 9, padding: 5, width: 248 };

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

/**
 * Two colors mixed: `mix(a, b, 0.25)` is a with a quarter of b. Alpha is dropped.
 * @param {Color} a
 * @param {Color} b
 * @param {number} share of b, 0..1
 * @returns {Color}
 */
export function mix(a, b, share) {
  const rgb = (/** @type {Color} */ c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const [x, y] = [rgb(a), rgb(b)];
  return `#${x
    .map((v, i) =>
      Math.round(v + (y[i] - v) * share)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/**
 * The tones every status shows in: an agent's state, a callout, a meter, a dot.
 * warn is orange, between working and blocked: it needs the person, but nothing broke.
 * @typedef {"accent" | "working" | "blocked" | "done" | "idle" | "warn"} Tone
 * @param {Tone} name
 * @returns {Color}
 */
export function tone(name) {
  const t = colors();
  return { accent: t.accent, working: t.working, blocked: t.blocked, done: t.done, idle: t.dim, warn: mix(t.working, t.blocked, 0.4) }[name];
}

/** The person's monospace font, for code, branches and paths. @returns {string} */
export const mono = () => String(settings()?.font ?? "JetBrains Mono");
