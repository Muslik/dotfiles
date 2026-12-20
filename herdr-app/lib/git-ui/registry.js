// @ts-check
// Open panels by id. Popups are copies of the same mod, so they reach the panel that opened them here. On globalThis:
// a save anywhere in the mod loads its modules again, and a popup opened after that must still find a panel made before.
// What a popup picks runs as the panel's own task: the popup's tasks end when it closes.
/** @type {{ gitPanels?: Map<string, import("./panel.js").GitPanel>, gitPanelIds?: number }} */
const global = /** @type {any} */ (globalThis);

/** The open git panels by id. */
export const panels = (global.gitPanels ??= new Map());

/**
 * A new panel id, unique while the app runs.
 * @returns {string}
 */
export const newId = () => `g${(global.gitPanelIds = (global.gitPanelIds ?? 0) + 1)}`;
