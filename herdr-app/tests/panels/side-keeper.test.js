import { beforeEach, describe, expect, test } from "vitest";
import { SideKeeper } from "../../mods/panels/side-keeper.js";

const ALL_PANELS = ["files", "agents", "git", "changes", "tasks", "pr"];
const BARE_PANELS = ["files", "agents"];

class TabRow {
  constructor(sides) {
    this.keeper = new SideKeeper(sides);
    this.tab = "a";
    this.now = null;
    this.px = 460;
    this.enabled = ALL_PANELS;
    this.asked = null;
    this.time = 0;
    this.known = new Set(["a", "b", "c"]);
    this.settle();
  }

  step() {
    const result = this.keeper.step(this);
    if (result?.hide) this.now = null;
    if (result?.show) {
      this.now = result.show;
      this.px = result.px;
    }
    this.time += 50;
    return result;
  }

  settle() {
    for (let i = 0; i < 4; i++) this.step();
  }

  open(panel) {
    this.now = panel;
    this.asked = { id: panel, tab: this.tab, at: ++this.time };
    this.settle();
  }

  goTo(tab, enabled = ALL_PANELS) {
    this.tab = tab;
    this.enabled = enabled;
    this.settle();
  }
}

describe("SideKeeper", () => {
  let row;

  beforeEach(() => {
    row = new TabRow();
  });

  test("a panel is open in one tab, closed in the others, and back with its width", () => {
    row.open("git");
    row.px = 900;
    row.settle();

    row.goTo("b");
    expect(row.now).toBeNull();

    row.goTo("a");
    expect(row.now).toBe("git");
    expect(row.px).toBe(900);
  });

  test("a panel closed by the person stays closed", () => {
    row.open("git");
    row.goTo("b");
    row.goTo("a");
    row.now = null;
    row.settle();

    row.goTo("b");
    row.goTo("a");

    expect(row.now).toBeNull();
  });

  test("each tab has its own panel and width", () => {
    row.open("git");
    row.goTo("b");
    row.open("changes");
    row.px = 700;
    row.settle();

    row.goTo("a");
    expect([row.now, row.px]).toEqual(["git", 460]);

    row.goTo("b");
    expect([row.now, row.px]).toEqual(["changes", 700]);
  });

  test("switching and opening at once (a worktree's Git button): the opening wins, the tab left keeps its own", () => {
    row.open("files");
    row.asked = { id: "git", tab: "b", at: 999 };
    row.step();
    row.tab = "b";
    row.step();
    row.now = "git";
    row.settle();

    expect(row.now).toBe("git");

    row.goTo("a");
    expect(row.now).toBe("files");

    row.goTo("b");
    expect(row.now).toBe("git");
  });

  describe("a folder without a repository", () => {
    test("Git steps aside and comes back with the repository", () => {
      row.open("git");

      row.enabled = BARE_PANELS;
      row.settle();
      expect(row.now).toBeNull();

      row.enabled = ALL_PANELS;
      row.settle();
      expect(row.now).toBe("git");
    });

    test("a panel opened meanwhile is the one kept when the repository comes", () => {
      row.open("git");
      row.enabled = BARE_PANELS;
      row.settle();

      row.open("files");
      row.enabled = ALL_PANELS;
      row.settle();

      expect(row.now).toBe("files");
    });

    test("what is known of the folder comes late: the tab's panel still comes back", () => {
      row.open("git");
      row.goTo("b", BARE_PANELS);
      row.goTo("a", BARE_PANELS);
      expect(row.now).toBeNull();

      row.enabled = ALL_PANELS;
      row.settle();

      expect(row.now).toBe("git");
    });

    test("a panel opened where it has no use yet (a repository just made) stays", () => {
      row.goTo("b", BARE_PANELS);
      row.open("git");
      row.settle();
      expect(row.now).toBe("git");

      row.enabled = ALL_PANELS;
      row.settle();

      expect(row.now).toBe("git");
    });
  });

  test("a slow layout isn't taken for the person's choice", () => {
    row.open("git");
    row.tab = "b";

    expect(row.keeper.step(row)).toEqual({ hide: true });

    row.time += 50;
    expect(row.keeper.step(row)).toBeNull();

    row.now = null;
    row.time += 50;
    row.settle();
    row.tab = "a";
    row.settle();
    row.goTo("b");

    expect(row.now).toBeNull();
  });

  test("after a restart the tab in view keeps what the layout shows; closed tabs are forgotten", () => {
    row = new TabRow({ b: { id: "pr", px: 500 }, gone: { id: "git", px: 1 } });

    row.open("git");
    row.goTo("b");

    expect(row.now).toBe("pr");
    expect(Object.keys(row.keeper.sides).sort()).toEqual(["a", "b"]);
  });

  describe("global panels (Agents)", () => {
    beforeEach(() => {
      row = new TabRow({ b: { id: "agents", px: 340 } });
      row.keeper = new SideKeeper({ b: { id: "agents", px: 340 } }, ["agents"]);
      row.settle();
      row.open("git");
      row.asked = { id: "agents", tab: "a", at: ++row.time };
      row.settle();
    });

    test("are not opened per tab", () => {
      row.goTo("b");
      expect(row.now).toBeNull();

      row.goTo("a");
      expect(row.now).toBe("git");
    });

    test("are not remembered", () => {
      expect(Object.values(row.keeper.sides).every((side) => side.id !== "agents")).toBe(true);
    });
  });
});
