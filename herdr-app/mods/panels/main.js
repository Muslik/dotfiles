import { View, div } from "gpui-kit";
import { nextCommand, checking, exec, focused, notify, run, spaces, window } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import {
  PANELS,
  PANE_MODS,
  FLOATS,
  activeSpace,
  claimPanes,
  floatPane,
  gitSource,
  keepStacks,
  noteTerminal,
  openById,
  placeOf,
  stackStep,
  toggleStack,
} from "./lib/panels/panels.js";
import { git, parseStatus } from "./lib/clients/git.js";

/** @typedef {any} Cx */
/** @typedef {{ from: string, to: { space: string, tab: string, pane: string } }} ToAgent a selection to paste: its pane, the agent's pane */

// Headless, always in the layout: takes the panels' commands (panels.git, panels.stack, …), which the actions of
// lib/actions/registry.js run, and counts changed files for the tab row.
/** The headless panels copy: runs `panels.*` commands, keeps stacks and floats, counts changed files. */
export default class Panels extends View {
  /** @param {unknown} _props @param {Cx} cx */
  init(_props, cx) {
    if (checking()) return;
    cx.spawn(async () => {
      for (;;) {
        const command = await nextCommand();
        if (command === "git" || PANELS.some((p) => p.id === command)) openById(command);
        if (command === "stack") toggleStack();
        if (command === "stack-next" || command === "stack-prev") stackStep(command === "stack-next" ? 1 : -1);
        if (command === "unfloat") setShared(FLOATS, {});
        if (command === "float") {
          const pane = focused()?.pane;
          if (pane && (shared(PANE_MODS) ?? {})[pane]) floatPane(pane);
        }
      }
    });
    cx.timer.every(100, () => {
      if (window()?.visible) noteTerminal();
    });
    /** @type {Map<string, Set<string>>} */
    this.seen = new Map();
    /** @type {string | undefined} */
    this.place = undefined;
    this.countedAt = 0;
    this.counting = false;
    cx.timer.every(300, () => {
      claimPanes();
      keepStacks(this.seen);
    });
    cx.timer.every(250, (/** @type {Cx} */ cx) => {
      if (!window()?.visible) return;
      const asked = /** @type {ToAgent | null} */ (shared("panels.toAgent"));
      if (asked) {
        setShared("panels.toAgent", null);
        cx.spawn((/** @type {Cx} */ cx) => this.toAgent(asked, cx));
      }
      const place = `${activeSpace()?.id}|${gitSource()?.cwd}`;
      if (place === this.place && Date.now() - this.countedAt < 10000) return;
      this.place = place;
      this.countedAt = Date.now();
      cx.spawn(() => this.count());
    });
  }

  // A terminal's selection into an agent's prompt. Copy and paste follow the keyboard, which comes a moment after the
  // focus command, so each waits for it: text must never land in another terminal.
  /** @param {ToAgent} asked @param {Cx} cx */
  async toAgent({ from, to }, cx) {
    const there = async (/** @type {string} */ pane) => {
      for (let i = 0; i < 20; i++) {
        if (focused()?.pane === pane) return true;
        await cx.sleep(50);
      }
      return false;
    };
    run("pane.focus", { pane: from });
    if (await there(from)) {
      run("terminal.copy");
      await cx.sleep(100);
      run("space.select", { id: to.space });
      run("tab.select", { id: to.tab });
      run("pane.focus", { pane: to.pane });
      if (await there(to.pane)) return run("terminal.paste");
    }
    notify({ title: "Not pasted", body: "The agent's pane didn't get the keyboard.", level: "warning", timeout: 4000 });
  }

  /** Counts the shown checkout's changed files into shared `panels.places`, when they changed. */
  async count() {
    const space = activeSpace(),
      from = gitSource();
    if (!space || !from || this.counting) return;
    this.counting = true;
    try {
      const r = await git(["status", "--porcelain=v2", "-z", "--no-renames", "--untracked-files=all"], { cwd: from.cwd, on: space.machine });
      const next = { repo: r.code === 0, n: r.code === 0 ? parseStatus(r.stdout).files.length : 0 },
        was = placeOf(space),
        all = shared("panels.places") ?? {};
      if (all[space.id] && was.repo === next.repo && was.n === next.n) return;
      const known = new Set(spaces().map((s) => s.id));
      setShared("panels.places", { ...Object.fromEntries(Object.entries(all).filter(([id]) => known.has(id))), [space.id]: next });
    } catch {
    } finally {
      this.counting = false;
    }
  }

  render() {
    return div();
  }
}
