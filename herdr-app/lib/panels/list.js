// @ts-check
// My panels, as data: the tabs of the one sidebar at the right, in the order and with the names chosen in Workbench >
// Panels. What opens them is in panels.js. block: its child of the layout's "panel-body" stack (built by sync.py).
// global: not of a tab but of the whole window, in its own column of the layout (block), shown on every tab until
// closed; side-keeper.js leaves it alone.
import { workbench } from "../config/workbench.js";

/** @typedef {{ id: string, name: string, icon: string, block?: string, pane?: boolean, global?: boolean }} Panel */

/** @type {Panel[]} */
export const PANELS = [
  { id: "files", name: "Files", icon: "assets/icons/file.svg", block: "files" },
  { id: "changes", name: "Changes", icon: "assets/icons/git-compare.svg", pane: true },
  { id: "tasks", name: "Tasks", icon: "assets/icons/list.svg", block: "side-tasks" },
  { id: "pr", name: "Task", icon: "assets/icons/clipboard-check.svg", block: "pr" },
];

/**
 * The panels in the person's order, with their names; panels it doesn't know yet come last.
 * @param {{ id: string, name?: string, hidden?: boolean }[]} [saved]
 * @returns {(Panel & { hidden: boolean })[]}
 */
export function panelList(saved = workbench().panels) {
  const known = saved.filter((s) => PANELS.some((p) => p.id === s.id));
  /** @type {{ id: string, name?: string, hidden?: boolean }[]} */
  const all = [...known, ...PANELS.filter((p) => !known.some((s) => s.id === p.id))];
  return all.map((s) => {
    const p = PANELS.find((x) => x.id === s.id);
    return { ...p, name: s.name || p.name, hidden: Boolean(s.hidden) };
  });
}
