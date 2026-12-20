import { beforeEach, describe, expect, test } from "vitest";
import { world } from "herdr";
import { callsOf, texts, tree } from "gpui-kit";
import { TextareaState } from "gpui-base";
import { HEIGHT, MENU, mix, tint } from "../../lib/ui/tokens.js";
import {
  avatar,
  branchButton,
  button,
  callout,
  checkbox,
  copyButton,
  dot,
  fact,
  iconButton,
  meter,
  panelHeader,
  pill,
  radio,
  row2,
  skeleton,
  splitButton,
  tabs,
  tag,
  textarea,
} from "../../lib/ui/controls.js";
import { menuHeight, menuRow } from "../../lib/ui/menu.js";
import { popoverOpen, resetPopovers, withKit } from "../../lib/ui/popover.js";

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
  surface: "#1f1d2e",
  ansi1: "#eb6f92",
  ansi2: "#31748f",
  ansi3: "#f6c177",
  ansi4: "#9ccfd8",
  ansi5: "#c4a7e7",
  ansi6: "#ebbcba",
};

/** A context as a click hands it over; records what it was asked to do. */
function context() {
  const cx = {
    clipboard: [],
    timers: [],
    notified: 0,
    notify: () => cx.notified++,
    stop_propagation() {},
    focus_handle: () => ({ focus() {} }),
    write_to_clipboard: (text) => cx.clipboard.push(text),
    timer: { after: (ms, handler) => cx.timers.push([ms, handler]) },
  };
  return cx;
}

const Wrapped = withKit("controls-test", class {});

const clickable = (element) => tree(element).filter((node) => callsOf(node, "on_click").length);
const click = (node, cx = context()) => callsOf(node, "on_click")[0][0]({}, cx);
const usesSpinner = (element) => tree(element).some((node) => callsOf(node, "path").some(([p]) => p === "assets/icons/loader-circle.svg"));

beforeEach(() => {
  world.theme = THEME;
  world.settings = { zoom: 1 };
  world.overlays = [];
  world.closed = [];
  world.props = {};
  resetPopovers();
});

describe("busy", () => {
  test("a busy button can't be pressed and shows a turning ring", () => {
    const el = button("b", "Push", () => {}, { busy: true, icon: "arrow-up" });

    expect(clickable(el)).toEqual([]);
    expect(usesSpinner(el)).toBe(true);
  });

  test("a busy button without an icon keeps its label, so its width stays", () => {
    const el = button("b", "Push", () => {}, { busy: true });

    expect(texts(el)).toEqual(["Push"]);
    expect(usesSpinner(el)).toBe(true);
  });

  test("a busy icon button can't be pressed and turns", () => {
    const el = iconButton("ib", "refresh-cw", "Refresh", () => {}, { busy: true });

    expect(clickable(el)).toEqual([]);
    expect(callsOf(el, "on_mouse_down")).toEqual([]);
    expect(usesSpinner(el)).toBe(true);
  });
});

describe("row2", () => {
  test("shows its title over its subtitle, with what trails it", () => {
    const el = row2("r", { lead: "file-text", title: "Tech design", subtitle: "Confluence", trailing: pill("new", "accent") });

    expect(texts(el)).toEqual(["Tech design", "Confluence", "new"]);
  });

  test("leads somewhere when clicked", () => {
    let opened = false;
    const el = row2("r", { title: "Epic", onClick: () => (opened = true) });

    click(el);

    expect(opened).toBe(true);
  });
});

describe("callout", () => {
  test.each([
    ["info", THEME.accent, "info"],
    ["warn", THEME.working, "triangle-alert"],
    ["bad", THEME.blocked, "circle-alert"],
    ["good", THEME.done, "circle-check"],
  ])("%s is drawn in its tone with its icon", (tone, color, iconName) => {
    const el = callout("c", { tone, title: "Merge blocked" });

    expect(callsOf(el, "bg")).toEqual([[tint(color, 0.1)]]);
    expect(tree(el).some((node) => callsOf(node, "path").some(([p]) => p === `assets/icons/${iconName}.svg`))).toBe(true);
  });

  test("its action is a button that runs", () => {
    let ran = false;
    const el = callout("c", { tone: "bad", title: "Build failed", body: "3 tests", action: { label: "Logs", onClick: () => (ran = true) } });

    expect(texts(el)).toEqual(["Build failed", "3 tests", "Logs"]);
    click(clickable(el)[0]);
    expect(ran).toBe(true);
  });
});

describe("splitButton", () => {
  test("its main part runs the main action", () => {
    let committed = false;
    const el = splitButton("commit", "Commit", () => (committed = true), [{ label: "Commit & push" }]);

    click(clickable(el)[0]);

    expect(committed).toBe(true);
    expect(world.overlays).toEqual([]);
  });

  test("its ▾ opens a menu of the items", () => {
    const el = splitButton("commit", "Commit", () => {}, [{ label: "Commit & push" }, { label: "Amend" }]);

    click(clickable(el)[1]);

    expect(popoverOpen("commit-menu")).toBe(true);
    world.props = { ...world.overlays[0].props, overlay: "o1" };
    const drawn = new Wrapped().render(context());
    world.props = {};
    expect(texts(drawn)).toEqual(["Commit & push", "Amend"]);
  });

  test("busy or disabled, neither part can be pressed", () => {
    expect(clickable(splitButton("s", "Commit", () => {}, [], { busy: true }))).toEqual([]);
    expect(clickable(splitButton("s", "Commit", () => {}, [], { disabled: true }))).toEqual([]);
  });
});

describe("textarea", () => {
  test("is at least a field high, in the field's frame", () => {
    const el = textarea("t", TextareaState.new({ value: "fix" }));
    const frame = tree(el).find((node) => callsOf(node, "min_h").length);

    expect(callsOf(frame, "min_h")).toEqual([[HEIGHT.field]]);
    expect(callsOf(frame, "border_color")).toEqual([[THEME.input]]);
  });

  test("says why it is invalid under it", () => {
    expect(texts(textarea("t", TextareaState.new(), { invalid: "a message, please" }))).toEqual(["a message, please"]);
  });
});

describe("radio", () => {
  const options = [
    { value: "board", label: "Board" },
    { value: "list", label: "List" },
    { value: "mine", label: "Mine", disabled: true },
  ];

  test("picking another option reports its value", () => {
    let picked = null;
    const el = radio("v", options, "board", (value) => (picked = value));

    click(clickable(el)[0]);

    expect(picked).toBe("list");
  });

  test("the chosen and the disabled options can't be picked", () => {
    const el = radio("v", options, "board", () => {});

    expect(clickable(el).map(texts)).toEqual([["List"]]);
  });
});

describe("branchButton", () => {
  test("shows the branch, how far ahead and behind", () => {
    const el = branchButton("b", "AVIA-13974-meal-select", () => {}, { popover: "branch", ahead: 2, behind: 1 });

    expect(texts(el)).toEqual(["AVIA-13974-meal-select", "↑2", "↓1"]);
  });

  test("leaves out counts of zero and cuts a long name at its max width", () => {
    const el = branchButton("b", "master", () => {}, { popover: "branch", maxWidth: 160 });

    expect(texts(el)).toEqual(["master"]);
    expect(tree(el).some((node) => callsOf(node, "max_w").some(([w]) => w === 160))).toBe(true);
  });

  test("its press anchors its popover before opening it", () => {
    const el = branchButton("b", "master", () => {}, { popover: "branch" });

    expect(callsOf(el, "on_mouse_down").map(([button]) => button)).toEqual(["left"]);
  });

  test("its tooltip is the branch's name unless a tip is given", () => {
    expect(
      callsOf(
        branchButton("b", "master", () => {}, { popover: "branch" }),
        "tooltip",
      ),
    ).toEqual([["master"]]);
    expect(
      callsOf(
        branchButton("b", "master", () => {}, { popover: "branch", tip: "2 to push, 0 to pull" }),
        "tooltip",
      ),
    ).toEqual([["2 to push, 0 to pull"]]);
  });
});

describe("checkbox", () => {
  test("a press toggles it, on its label too", () => {
    let pressed = 0;
    const el = checkbox("c", 1, () => pressed++, { label: "Amend" });

    expect(texts(el)).toEqual(["Amend"]);
    click(el);
    expect(pressed).toBe(1);
  });

  test("disabled, it is faded and can't be pressed", () => {
    const el = checkbox("c", 0, () => {}, { label: "Amend", disabled: true });

    expect(clickable(el)).toEqual([]);
    expect(callsOf(el, "on_mouse_down")).toEqual([]);
    expect(callsOf(el, "opacity")).toEqual([[0.45]]);
  });
});

describe("tag", () => {
  test("with a max width it shrinks and cuts its text with an ellipsis, the whole text in its tooltip", () => {
    const el = tag("AVIA-13974-meal-select", { maxWidth: 120 });

    expect(callsOf(el, "max_w")).toEqual([[120]]);
    expect(callsOf(el, "tooltip")).toEqual([["AVIA-13974-meal-select"]]);
    expect(tree(el).some((node) => callsOf(node, "truncate").length && texts(node).includes("AVIA-13974-meal-select"))).toBe(true);
  });

  test("without one it keeps its whole width", () => {
    expect(callsOf(tag("master"), "max_w")).toEqual([]);
  });
});

describe("fact", () => {
  const labelWidth = (el) => callsOf(tree(el)[1], "w");

  test("its label column is 88 wide, or as wide as asked", () => {
    expect(labelWidth(fact("f", "Status", "Open"))).toEqual([[88]]);
    expect(labelWidth(fact("f", "DEV Estimate (h)", "6", { labelWidth: 132 }))).toEqual([[132]]);
  });
});

describe("tabs", () => {
  test("a tab may carry a status dot after its label", () => {
    const el = tabs(
      "t",
      [
        { value: "task", label: "Task" },
        { value: "pr", label: "PR", dot: "blocked" },
      ],
      "task",
      () => {},
    );

    expect(texts(el)).toEqual(["Task", "PR"]);
    expect(
      tree(el)
        .filter((node) => callsOf(node, "rounded_full").length)
        .flatMap((node) => callsOf(node, "bg")),
    ).toEqual([[THEME.blocked]]);
  });
});

describe("meter", () => {
  const fill = (el) => tree(el)[1];

  test.each([
    [0.42, "42%"],
    [-0.5, "0%"],
    [1.7, "100%"],
    [Number.NaN, "0%"],
  ])("%s fills %s", (value, width) => {
    expect(callsOf(fill(meter(value)), "w")).toEqual([[width]]);
  });

  test("its tone follows the thresholds", () => {
    expect(callsOf(fill(meter(0.3)), "bg")).toEqual([[THEME.accent]]);
    expect(callsOf(fill(meter(0.8)), "bg")).toEqual([[mix(THEME.working, THEME.blocked, 0.4)]]);
    expect(callsOf(fill(meter(0.95)), "bg")).toEqual([[THEME.blocked]]);
  });

  test("an explicit tone wins", () => {
    expect(callsOf(fill(meter(0.95, { tone: "done" })), "bg")).toEqual([[THEME.done]]);
  });

  test("stacked, each segment is its share in its tone, empty ones left out", () => {
    const parts = tree(
      meter([
        { value: 0.5, tone: "working" },
        { value: 0, tone: "done" },
        { value: 0.25, tone: "blocked" },
      ]),
    ).slice(1);

    expect(parts.map((p) => [callsOf(p, "w")[0][0], callsOf(p, "bg")[0][0]])).toEqual([
      ["50%", THEME.working],
      ["25%", THEME.blocked],
    ]);
  });

  test("stacked shares past the whole are scaled to fit", () => {
    const widths = tree(
      meter([
        { value: 3, tone: "working" },
        { value: 1, tone: "done" },
      ]),
    )
      .slice(1)
      .map((p) => callsOf(p, "w")[0][0]);

    expect(widths).toEqual(["75%", "25%"]);
  });
});

describe("dot, avatar, skeleton, panelHeader, pill", () => {
  test("a dot is its tone's color", () => {
    expect(callsOf(dot("blocked"), "bg")).toEqual([[THEME.blocked]]);
  });

  test("a running dot breathes natively", () => {
    expect(callsOf(dot("working", { pulse: true }), "loop")).toHaveLength(1);
  });

  test("an avatar without a picture shows initials, the same color for the same name", () => {
    const a = avatar("Anna Petrova");

    expect(texts(a)).toEqual(["AP"]);
    expect(callsOf(a, "bg")).toEqual(callsOf(avatar("Anna Petrova", { size: "md" }), "bg"));
  });

  test("an avatar with a picture draws it", () => {
    expect(callsOf(avatar("Anna", { image: "data/avatars/anna.png" }), "path")).toEqual([["data/avatars/anna.png"]]);
  });

  test("a skeleton breathes natively", () => {
    expect(callsOf(skeleton({ width: 120 }), "loop")).toHaveLength(1);
  });

  test("a panel header is one height, with its title and actions", () => {
    const el = panelHeader("h", { title: "Changes", icon: "git-compare", actions: [iconButton("r", "refresh-cw", "Refresh", () => {})] });

    expect(callsOf(el, "h")).toEqual([[HEIGHT.header]]);
    expect(texts(el)).toEqual(["Changes"]);
    expect(clickable(el)).toHaveLength(1);
  });

  test("a warn pill is orange: between working and blocked", () => {
    expect(callsOf(pill("page", "warn"), "text_color")).toEqual([[mix(THEME.working, THEME.blocked, 0.4)]]);
  });
});

describe("copyButton", () => {
  test("copies its text, then shows a check until its timer redraws it", () => {
    const cx = context();

    click(copyButton("copy-a", "AVIA-13974"), cx);

    expect(cx.clipboard).toEqual(["AVIA-13974"]);
    expect(cx.timers.map(([ms]) => ms)).toEqual([1500]);
    const after = copyButton("copy-a", "AVIA-13974");
    expect(callsOf(after, "tooltip")).toEqual([["Copied"]]);
    expect(tree(after).some((node) => callsOf(node, "path").some(([p]) => p === "assets/icons/check.svg"))).toBe(true);
  });

  test("another copy button keeps its own look", () => {
    click(copyButton("copy-b", "x"));

    expect(callsOf(copyButton("copy-c", "y"), "tooltip")).toEqual([["Copy"]]);
  });
});

describe("menuRow", () => {
  test("draws an item as a menu does and calls back on click", () => {
    let clicked = false;
    const el = menuRow("row", { label: "master", hint: "↑2", checked: true }, () => (clicked = true));

    expect(texts(el)).toEqual(["master", "↑2"]);
    click(clickable(el)[0]);
    expect(clicked).toBe(true);
  });

  test("a disabled item can't be clicked", () => {
    expect(clickable(menuRow("row", { label: "Zoom", disabled: true }, () => {}))).toEqual([]);
  });

  test("an item's sub is a second line under its label, and its row is taller", () => {
    const it = { label: "Approve with notes", sub: "Your notes ride along" };

    expect(texts(menuRow("row", it, () => {}))).toEqual(["Approve with notes", "Your notes ride along"]);
    expect(menuHeight([it, { label: "Send" }])).toBe(MENU.padding * 2 + MENU.rowSub + MENU.row);
  });
});
