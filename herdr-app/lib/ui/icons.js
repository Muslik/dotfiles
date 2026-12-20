// @ts-check
// Icons: Lucide, one folder (assets/icons), by name. Add one with `node tools/icons.mjs add <name>`.
import { div, image, svg } from "gpui-kit";
import { ICON_NAMES } from "./icon-names.js";
import { ICON, colors } from "./tokens.js";

/** @typedef {import("./icon-names.js").IconName} IconName */

const known = new Set(ICON_NAMES);

/**
 * A Lucide icon tinted with the text color (or `color`).
 * @param {IconName} name as on lucide.dev
 * @param {{ size?: number, color?: import("./tokens.js").Color }} [options] size: ICON.sm / md / lg / xl (default md)
 */
export function icon(name, { size = ICON.md, color } = {}) {
  if (!known.has(name)) throw new Error(`no icon "${name}": node tools/icons.mjs add ${name}`);
  const el = svg(`assets/icons/${name}.svg`).size(size).flex_none();
  return color ? el.text_color(color) : el;
}

/**
 * A brand mark in its own colors (assets/brand/<name>.svg): Claude, Codex, Jira, Bitbucket, Figma.
 * @param {string} name
 * @param {number} [size]
 */
export const brand = (name, size = ICON.md) => image(`assets/brand/${name}.svg`).size(size).flex_none();

/**
 * A program's icon as Herdr names it (`p.program` of a pane, agent or terminal; an entry of knownAgents()):
 * a one-color glyph tinted with the text color, or a picture in its own colors. Empty room when it has none.
 * @param {{ icon?: string, tint?: boolean } | null | undefined} program
 * @param {number} [size]
 */
export function programIcon(program, size = ICON.md) {
  if (!program?.icon) return div().size(size).flex_none();
  return program.tint ? svg(program.icon).size(size).flex_none().text_color(colors().foreground) : image(program.icon).size(size).flex_none();
}
