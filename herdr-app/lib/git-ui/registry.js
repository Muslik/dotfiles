// Open panels by id. Popups are copies of the same mod, so they reach the panel that opened them here. On globalThis:
// a save anywhere in the mod loads its modules again, and a popup opened after that must still find a panel made before.
// What a popup picks runs as the panel's own task: the popup's tasks end when it closes.
export const panels = (globalThis.gitPanels ??= new Map());
export const newId = () => `g${(globalThis.gitPanelIds = (globalThis.gitPanelIds ?? 0) + 1)}`;
