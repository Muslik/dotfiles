import { beforeEach, describe, expect, test } from "vitest";
import { world } from "herdr";
import { callsOf, texts, tree } from "gpui-kit";
import { MENU, tint } from "../../lib/ui/tokens.js";
import { icon } from "../../lib/ui/icons.js";
import { ICON_NAMES } from "../../lib/ui/icon-names.js";
import { button, iconButton, pill, segments } from "../../lib/ui/controls.js";
import { place, popoverOpen, resetPopovers, togglePopover, withKit } from "../../lib/ui/popover.js";
import { menuHeight, openMenu } from "../../lib/ui/menu.js";
import { confirm } from "../../lib/ui/dialog.js";

const THEME = {
  accent: "#c4a7e7",
  accent_foreground: "#191724",
  raised: "#26233a",
  input: "#403d52",
  hover: "#2a2740",
  selected: "#332f4a",
  foreground: "#e0def4",
  muted: "#908caa",
  dim: "#6e6a86",
  blocked: "#eb6f92",
  working: "#f6c177",
  done: "#9ccfd8",
  popover: "#211f30",
  border: "#2a2738",
};

const CX = { notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {} }) };

/** The view class a mod exports, as Herdr would make its copies. */
class Plain {
  init() {
    this.started = true;
  }
  render() {
    return "the mod's own view";
  }
}
const Wrapped = withKit("test-mod", Plain);

/** A press on the control, then its click: what a person does. */
function press(control) {
  const [, onMouseDown] = callsOf(control, "on_mouse_down").find(([button]) => button === "left") ?? [];
  onMouseDown?.({ bounds: { x: 300, y: 40, width: 28, height: 28 } }, CX);
  const [onClick] = callsOf(control, "on_click")[0];
  onClick({}, CX);
}

/** Herdr opens the popup as a copy of the mod with these props; returns what it draws. */
function popupCopy(overlayIndex = world.overlays.length - 1) {
  const overlay = world.overlays[overlayIndex];
  world.props = { ...overlay.props, overlay: `o${overlayIndex + 1}` };
  const copy = new Wrapped();
  copy.init({}, CX);
  const drawn = copy.render(CX);
  world.props = {};
  return { copy, drawn };
}

beforeEach(() => {
  world.theme = THEME;
  world.settings = { zoom: 1 };
  world.overlays = [];
  world.closed = [];
  world.props = {};
  resetPopovers();
});

describe("tint", () => {
  test("adds alpha to a theme color", () => {
    expect(tint("#c4a7e7", 0.15)).toBe("#c4a7e726");
  });

  test("multiplies an alpha the color already has", () => {
    expect(tint("#c4a7e780", 0.5)).toBe("#c4a7e740");
  });

  test("leaves anything that isn't #rrggbb(aa) as it is", () => {
    expect(tint("red", 0.5)).toBe("red");
  });
});

describe("icon", () => {
  test("draws a Lucide file from assets/icons", () => {
    expect(callsOf(icon("git-branch"), "path")).toEqual([["assets/icons/git-branch.svg"]]);
  });

  test("an unknown name fails loudly instead of drawing nothing", () => {
    expect(() => icon("no-such-icon")).toThrow(/tools\/icons.mjs add no-such-icon/);
  });

  test("every name in the list is a file in assets/icons", async () => {
    const { existsSync } = await import("node:fs");
    for (const name of ICON_NAMES) expect(existsSync(new URL(`../../assets/icons/${name}.svg`, import.meta.url)), name).toBe(true);
  });
});

describe("button", () => {
  test("primary is the accent color, 28 high with radius 6", () => {
    const el = button("b", "Commit", () => {}, { kind: "primary" });

    expect(callsOf(el, "bg")).toContainEqual([THEME.accent]);
    expect(callsOf(el, "h")).toEqual([[28]]);
    expect(callsOf(el, "rounded")).toEqual([[6]]);
  });

  test("small is 24 high", () => {
    expect(
      callsOf(
        button("b", "Send", () => {}, { size: "sm" }),
        "h",
      ),
    ).toEqual([[24]]);
  });

  test("disabled can't be clicked and looks faded", () => {
    const el = button("b", "Push", () => {}, { disabled: true });

    expect(callsOf(el, "on_click")).toEqual([]);
    expect(callsOf(el, "opacity")).toEqual([[0.45]]);
  });
});

describe("iconButton", () => {
  test("names itself with its tip", () => {
    expect(
      callsOf(
        iconButton("ib", "x", "Close", () => {}),
        "tooltip",
      ),
    ).toEqual([["Close"]]);
  });

  test("looks pressed while on", () => {
    expect(
      callsOf(
        iconButton("ib", "layers", "Stack", () => {}, { on: true }),
        "bg",
      ),
    ).toEqual([[THEME.selected]]);
  });
});

describe("pill and segments", () => {
  test("a status pill is its color over a wash of it", () => {
    const el = pill("needs you", "blocked");

    expect(callsOf(el, "text_color")).toEqual([[THEME.blocked]]);
    expect(callsOf(el, "bg")).toEqual([[tint(THEME.blocked, 0.15)]]);
  });

  test("the chosen segment is highlighted, picking another reports it", () => {
    let picked = null;
    const el = segments(
      "s",
      [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
      "a",
      (value) => (picked = value),
    );
    const [chosen, other] = tree(el).filter((node) => callsOf(node, "on_click").length);

    expect(callsOf(chosen, "bg")).toEqual([[THEME.selected]]);
    callsOf(other, "on_click")[0][0]({}, CX);
    expect(picked).toBe("b");
  });
});

describe("place", () => {
  const control = { x: 300, y: 40, width: 28, height: 28 };
  const size = { width: 200, height: 100 };

  test.each([
    ["below-end", { x: 128, y: 72 }],
    ["below-start", { x: 300, y: 72 }],
    ["above-start", { x: 300, y: 8 }],
    ["right-start", { x: 332, y: 40 }],
  ])("%s", (placement, spot) => {
    expect(place(placement, control, size, 1)).toEqual(spot);
  });

  test("control bounds come in window pixels: divided by the zoom", () => {
    expect(place("below-start", { x: 600, y: 80, width: 56, height: 56 }, size, 2)).toEqual({ x: 300, y: 72 });
  });

  test("never past the window's top-left edge", () => {
    expect(place("below-end", { x: 20, y: 0, width: 28, height: 28 }, size, 1)).toEqual({ x: 8, y: 32 });
  });

  test("without a control: at the pointer", () => {
    expect(place("below-end", null, size, 1)).toBe("pointer");
  });
});

describe("popover", () => {
  const openBranches = () => togglePopover("branches", () => "branch list", { width: 200, height: 100 });

  test("opens as a popup copy of the mod, hanging from its control", () => {
    const control = button("branch", "master", () => openBranches(), { popover: "branches" });

    press(control);

    expect(world.overlays).toEqual([
      { mod: "test-mod", kind: "popup", width: 200, height: 100, at: { x: 128, y: 72 }, props: { kit: "popover", key: "branches" } },
    ]);
    expect(popoverOpen("branches")).toBe(true);
  });

  test("the popup copy draws the content, not the mod's view, and doesn't start the mod", () => {
    openBranches();

    const { copy, drawn } = popupCopy();

    expect(drawn).toBe("branch list");
    expect(copy.started).toBeUndefined();
  });

  test("a second press on its control closes it", () => {
    openBranches();

    expect(openBranches()).toBe(false);
    expect(world.closed).toEqual(["o1"]);
    expect(popoverOpen("branches")).toBe(false);
  });

  test("the press that closed it as a click outside doesn't open it again", () => {
    openBranches();
    const { copy } = popupCopy();
    copy.close();

    expect(openBranches()).toBe(false);
    expect(world.overlays).toHaveLength(1);
  });

  test("the mod's own copy still draws its view", () => {
    expect(new Wrapped().render(CX)).toBe("the mod's own view");
  });
});

describe("menu", () => {
  test("its height comes from its rows, separators and title", () => {
    expect(menuHeight([{ label: "a" }, { label: "b", separated: true }], "Title")).toBe(MENU.padding * 2 + MENU.title + 2 * MENU.row + MENU.separator);
  });

  test("a submenu page may make it taller", () => {
    const sub = Array.from({ length: 5 }, (_, i) => ({ label: `s${i}` }));

    expect(menuHeight([{ label: "more", items: sub }])).toBe(MENU.padding * 2 + MENU.title + 5 * MENU.row);
  });

  test.each([
    ["no row has an icon: no room for one", [{ label: "master" }, { label: "dev" }], 0],
    ["one row has an icon: every row keeps the room", [{ label: "Copy", icon: "copy" }, { label: "Rename" }], 2],
  ])("%s", (_name, items, slots) => {
    openMenu("m", items);
    const { drawn } = popupCopy();
    const rows = tree(drawn).filter((node) => callsOf(node, "on_click").length);
    const iconSlot = (rowEl) => tree(rowEl).some((node) => node.kind === "svg" || callsOf(node, "w").some(([w]) => w === 14));

    expect(rows.filter(iconSlot)).toHaveLength(slots);
  });

  test("a choice runs, then closes the menu", () => {
    const order = [];
    openMenu("m", [{ label: "Copy", onSelect: () => order.push("ran") }]);
    const { drawn } = popupCopy();
    const rowEl = tree(drawn).find((node) => texts(node).includes("Copy") && callsOf(node, "on_click").length);

    callsOf(rowEl, "on_click")[0][0]({}, CX);

    expect(world.closed).toEqual(["o1"]);
    expect(order).toEqual(["ran"]);
  });

  test("a choice that returns a promise keeps the menu until it settles", async () => {
    let finish;
    openMenu("m", [{ label: "Open in Zed", onSelect: () => new Promise((resolve) => (finish = resolve)) }]);
    const { drawn } = popupCopy();
    const rowEl = tree(drawn).find((node) => texts(node).includes("Open in Zed") && callsOf(node, "on_click").length);

    callsOf(rowEl, "on_click")[0][0]({}, CX);
    expect(world.closed).toEqual([]);
    finish();
    await Promise.resolve();
    await Promise.resolve();

    expect(world.closed).toEqual(["o1"]);
  });

  test("a filter hides the rows that don't match, but not pinned ones", () => {
    openMenu("m", [{ label: "master" }, { label: "AVIA-13974" }, { label: "Add worktree…", pinned: true }], { filter: "Filter…" });
    const { copy } = popupCopy();
    globalThis.__herdrKit["test-mod"].state.get("m").filter.set_value("avia");

    world.props = { ...world.overlays.at(-1).props, overlay: "o1" };
    const shown = texts(copy.render(CX));
    world.props = {};

    expect(shown).toContain("AVIA-13974");
    expect(shown).toContain("Add worktree…");
    expect(shown).not.toContain("master");
  });

  test("the keys move over enabled rows and Enter chooses", () => {
    const chosen = [];
    openMenu("m", [
      { label: "Copy", onSelect: () => chosen.push("copy") },
      { label: "Zoom", disabled: true },
      { label: "Rename", onSelect: () => chosen.push("rename") },
    ]);
    const { copy, drawn } = popupCopy();
    const press = (key) => {
      world.props = { ...world.overlays.at(-1).props, overlay: "o1" };
      const root = tree(copy.render(CX)).find((node) => callsOf(node, "on_key_down").length) ?? drawn;
      callsOf(root, "on_key_down")[0][0]({ key }, CX);
      world.props = {};
    };

    press("down");
    press("down");
    press("enter");

    expect(chosen).toEqual(["rename"]);
  });

  test("a dangerous item asks to be clicked again before it runs", () => {
    let removed = false;
    openMenu("m", [{ label: "Remove", danger: true, confirm: "Click again to remove", onSelect: () => (removed = true) }]);
    const click = () => {
      const { drawn } = popupCopy();
      const rowEl = tree(drawn).find(
        (node) => callsOf(node, "on_click").length && (texts(node).includes("Remove") || texts(node).includes("Click again to remove")),
      );
      callsOf(rowEl, "on_click")[0][0]({}, CX);
      return texts(popupCopy().drawn);
    };

    expect(click()).toContain("Click again to remove");
    expect(removed).toBe(false);
    click();
    expect(removed).toBe(true);
  });
});

describe("confirm", () => {
  test("Esc or a click beside it answers false", async () => {
    const answer = confirm({ title: "Discard?" });
    const { copy } = popupCopy();

    copy.close();

    await expect(answer).resolves.toBe(false);
  });

  test("the main button answers true", async () => {
    const answer = confirm({ title: "Discard?", ok: "Discard", danger: true });
    const { copy, drawn } = popupCopy();
    const ok = tree(drawn).find((node) => texts(node).at(-1) === "Discard" && callsOf(node, "on_click").length);

    callsOf(ok, "on_click")[0][0]({}, CX);
    copy.close();

    await expect(answer).resolves.toBe(true);
  });
});
