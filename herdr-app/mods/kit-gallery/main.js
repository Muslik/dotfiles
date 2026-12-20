// The UI kit (lib/ui), every part in every state, live, in the current theme. Palette: "UI kit gallery".
import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { theme } from "herdr";
import { withKit } from "./lib/ui/popover.js";
import { HEIGHT, ICON, TEXT, mono, tint, colors } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { ICON_NAMES } from "./lib/ui/icon-names.js";
import {
  button,
  checkbox,
  count,
  empty,
  fact,
  failure,
  field,
  iconButton,
  loading,
  pill,
  row,
  section,
  segments,
  select,
  tabs,
  tag,
} from "./lib/ui/controls.js";
import { openMenu } from "./lib/ui/menu.js";
import { confirm, prompt } from "./lib/ui/dialog.js";

const BRANCHES = ["master", "RR-9481-skeleton-stabilization", "AVIA-13974-meal-select"];

class Gallery extends View {
  init(_props, cx) {
    this.mode = "local";
    this.tab = "task";
    this.branch = BRANCHES[0];
    this.hideMerged = true;
    this.folded = false;
    this.checks = { a: 1, b: 0, c: 2 };
    this.answer = "—";
    this.search = InputState.new({ placeholder: "Search tasks…" });
    this.name = InputState.new({ value: "feature/bad name" });
    this.name.on("change", (_e, c) => c?.notify());
    cx.notify();
  }

  render() {
    const t = colors();
    return v_flex()
      .id("gallery")
      .size_full()
      .bg(t.background)
      .text_color(t.foreground)
      .overflow_y_scrollbar()
      .child(
        v_flex()
          .p(20)
          .gap(22)
          .max_w(980)
          .child(
            div()
              .text_size(TEXT.title + 3)
              .font_semibold()
              .child("UI kit"),
          )
          .child(div().text_size(TEXT.body).text_color(t.muted).child("lib/ui — one scale, one popover, Lucide icons. Everything here is live."))
          .child(this.block(t, "Buttons", this.buttons()))
          .child(this.block(t, "Icon buttons · badges", this.badges(t)))
          .child(this.block(t, "Segments · tabs", this.switches()))
          .child(this.block(t, "Fields · select", this.fields(t)))
          .child(this.block(t, "Menus and popovers — a second press on the same control closes it", this.menus(t)))
          .child(this.block(t, "Dialogs", this.dialogs(t)))
          .child(this.block(t, "Checkbox · facts", this.checks_(t)))
          .child(this.block(t, "Section · rows", this.rows(t)))
          .child(this.block(t, "Empty · loading · failure", this.states(t)))
          .child(this.block(t, `Icons (${ICON_NAMES.length}) — assets/icons, node tools/icons.mjs add <name>`, this.icons(t))),
      );
  }

  block(t, title, content) {
    return v_flex()
      .gap(10)
      .child(div().text_size(TEXT.meta).text_color(t.dim).child(title.toUpperCase()))
      .child(v_flex().p(14).gap(12).rounded(10).border_1().border_color(t.border).bg(t.surface).child(content));
  }

  buttons() {
    const kinds = ["primary", "secondary", "ghost", "danger"];
    return v_flex()
      .gap(10)
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .children(
            kinds.map((kind) =>
              button(`b-${kind}`, kind[0].toUpperCase() + kind.slice(1), () => {}, {
                kind,
                icon: kind === "danger" ? "trash-2" : kind === "primary" ? "git-commit-horizontal" : undefined,
              }),
            ),
          ),
      )
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .children(kinds.map((kind) => button(`bs-${kind}`, `Small ${kind}`, () => {}, { kind, size: "sm" }))),
      )
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .child(button("b-off", "Disabled", () => {}, { disabled: true }))
          .child(button("b-off-p", "Disabled primary", () => {}, { kind: "primary", disabled: true })),
      );
  }

  badges(t) {
    return v_flex()
      .gap(12)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(iconButton("ib-more", "ellipsis", "More", () => {}))
          .child(iconButton("ib-refresh", "refresh-cw", "Refresh", () => {}))
          .child(iconButton("ib-on", "layers", "Stack (on)", () => {}, { on: true }))
          .child(iconButton("ib-x", "x", "Close", () => {}))
          .child(iconButton("ib-sm", "plus", "Small", () => {}, { size: "sm" }))
          .child(iconButton("ib-off", "settings", "Disabled", () => {}, { disabled: true })),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(count(7))
          .child(count(3, { hot: true }))
          .child(tag("master", { icon: "git-branch", mono: true }))
          .child(tag("primary"))
          .child(pill("working", "working"))
          .child(pill("needs you", "blocked"))
          .child(pill("done", "done"))
          .child(pill("review", "accent"))
          .child(pill("idle", "idle")),
      )
      .child(
        div()
          .text_size(TEXT.meta)
          .text_color(t.dim)
          .child(`tint(accent, 0.15) = ${tint(t.accent, 0.15)}`),
      );
  }

  switches() {
    return v_flex()
      .gap(14)
      .child(
        h_flex()
          .gap(12)
          .child(
            segments(
              "seg-mode",
              [
                { value: "local", label: "Local" },
                { value: "review", label: "Review", count: 2 },
                { value: "history", label: "History" },
              ],
              this.mode,
              (value, cx) => {
                this.mode = value;
                cx.notify();
              },
            ),
          )
          .child(
            segments(
              "seg-split",
              [
                { value: "split", label: "Split", icon: "columns-2" },
                { value: "stack", label: "Stack", icon: "layers" },
              ],
              "split",
              () => {},
            ),
          ),
      )
      .child(
        tabs(
          "tabs",
          [
            { value: "task", label: "Task" },
            { value: "pr", label: "PR", count: 2 },
            { value: "loop", label: "Loop", count: 5 },
            { value: "docs", label: "Docs" },
          ],
          this.tab,
          (value, cx) => {
            this.tab = value;
            cx.notify();
          },
        ),
      );
  }

  fields(t) {
    const name = this.name.value();
    return v_flex()
      .gap(10)
      .max_w(420)
      .child(field("f-search", Input.new(this.search).w_full().text_color(t.foreground), { icon: "search" }))
      .child(
        field("f-name", Input.new(this.name).w_full().text_color(t.foreground), { monospace: true, invalid: /\s/.test(name) ? "spaces not allowed" : null }),
      )
      .child(
        select(
          "f-branch",
          this.branch,
          () =>
            openMenu(
              "gallery-select",
              BRANCHES.map((b) => ({ label: b, checked: b === this.branch, onSelect: () => (this.branch = b) })),
              { placement: "below-start", width: 420 },
            ),
          { popover: "gallery-select" },
        ),
      );
  }

  menus(t) {
    const items = () => [
      { label: "Open in browser", icon: "external-link", hint: "⌘O", onSelect: () => {} },
      { label: "Copy link", icon: "copy", onSelect: () => {} },
      { label: "Hide merged", icon: "filter", checked: this.hideMerged, onSelect: () => (this.hideMerged = !this.hideMerged) },
      {
        label: "Merge / rebase",
        icon: "git-merge",
        items: [
          { label: "Merge master into this", onSelect: () => {} },
          { label: "Rebase on master", onSelect: () => {} },
        ],
      },
      { label: "Zoom", icon: "maximize-2", hint: "one pane", disabled: true },
      { label: "Remove task", icon: "trash-2", danger: true, separated: true, confirm: "Click again to remove", onSelect: () => {} },
    ];
    return v_flex()
      .gap(10)
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .child(iconButton("m-end", "ellipsis", "below-end (default)", () => openMenu("gallery-end", items()), { popover: "gallery-end" }))
          .child(
            button("m-start", "Branch", () => openMenu("gallery-start", items(), { placement: "below-start", title: "Branch" }), {
              icon: "git-branch",
              popover: "gallery-start",
            }),
          )
          .child(button("m-above", "Above", () => openMenu("gallery-above", items(), { placement: "above-start" }), { size: "sm", popover: "gallery-above" }))
          .child(button("m-right", "Beside", () => openMenu("gallery-right", items(), { placement: "right-start" }), { size: "sm", popover: "gallery-right" })),
      )
      .child(
        div()
          .id("m-context")
          .h(HEIGHT.md * 2)
          .rounded(8)
          .border_1()
          .border_color(t.border)
          .flex()
          .items_center()
          .justify_center()
          .text_size(TEXT.body)
          .text_color(t.dim)
          .on_mouse_down("right", (e) => openMenu("gallery-context", items(), { at: e.position }))
          .child("Right-click here: a context menu at the pointer"),
      );
  }

  dialogs(t) {
    return h_flex()
      .gap(10)
      .items_center()
      .child(
        button(
          "d-confirm",
          "Discard changes…",
          (_e, cx) =>
            cx.spawn(async (cx) => {
              const yes = await confirm({
                title: "Discard changes in 3 files?",
                text: "The files go back to the last commit. This can't be undone.",
                ok: "Discard",
                danger: true,
              });
              this.answer = yes ? "discarded" : "kept";
              cx.notify();
            }),
          { kind: "danger", icon: "undo-2" },
        ),
      )
      .child(
        button(
          "d-prompt",
          "Rename…",
          (_e, cx) =>
            cx.spawn(async (cx) => {
              const name = await prompt({
                title: "Rename session",
                value: "Порядок herdr-app",
                ok: "Rename",
                validate: (v) => (v.trim() ? null : "a name, please"),
              });
              this.answer = name === null ? "cancelled" : `"${name}"`;
              cx.notify();
            }),
          { icon: "pencil" },
        ),
      )
      .child(div().text_size(TEXT.body).text_color(t.muted).child(`answer: ${this.answer}`));
  }

  checks_(t) {
    const toggle = (key) => (_e, cx) => {
      this.checks[key] = this.checks[key] === 1 ? 0 : 1;
      cx.notify();
    };
    return v_flex()
      .gap(12)
      .max_w(420)
      .child(
        h_flex()
          .gap(14)
          .items_center()
          .child(checkbox("cb-a", this.checks.a, toggle("a"), { tip: "On" }))
          .child(checkbox("cb-b", this.checks.b, toggle("b"), { tip: "Off" }))
          .child(checkbox("cb-c", this.checks.c, toggle("c"), { tip: "Partly" }))
          .child(div().text_size(TEXT.body).text_color(t.muted).child("on · off · partly (some of a group)")),
      )
      .child(
        v_flex()
          .child(fact("fa-status", "Status", pill("In review", "accent")))
          .child(fact("fa-branch", "Branch", tag("master", { icon: "git-branch", mono: true })))
          .child(fact("fa-open", "Pull request", "RR-9481 skeleton stabilization", { onClick: () => {}, go: "Review" })),
      );
  }

  rows(t) {
    return v_flex()
      .gap(2)
      .max_w(420)
      .child(
        section("s-needs", "Needs you", {
          count: 2,
          hot: true,
          folded: this.folded,
          onFold: (_e, cx) => {
            this.folded = !this.folded;
            cx.notify();
          },
          action: iconButton("s-add", "plus", "Add", () => {}, { size: "sm" }),
        }),
      )
      .when(!this.folded, (el) =>
        el
          .child(row("r-1", { icon: "file-text", title: "Plan: Changes pane git bar", meta: "4m", onClick: () => {} }))
          .child(
            row("r-2", { icon: "git-pull-request", title: "Code review · front-avia", meta: "12m", onClick: () => {}, trailing: pill("review", "accent") }),
          )
          .child(row("r-3", { icon: "message-square", title: "Asks: which base branch?", meta: "now", selected: true, onClick: () => {} }))
          .child(
            row("r-4", {
              icon: div().size(7).rounded(4).bg(t.working).flex_none(),
              title: div().font_family(mono()).child("AVIA-13974-meal-select"),
              meta: "idle",
              dim: true,
            }),
          ),
      );
  }

  states(t) {
    const cell = (content) => div().flex_1().rounded(8).border_1().border_color(t.border).child(content);
    return h_flex()
      .gap(10)
      .items_start()
      .child(cell(empty({ icon: "inbox", title: "Nothing waits for you", text: "Plans, reviews and asks land here" })))
      .child(cell(loading("Loading PR…")))
      .child(cell(failure("Jira answered 401", { text: "The token was refused", retry: () => {}, retryLabel: "Set token" })));
  }

  icons(t) {
    return h_flex()
      .flex_wrap()
      .gap(6)
      .children(
        ICON_NAMES.map((name) =>
          v_flex()
            .w(112)
            .py(10)
            .gap(6)
            .items_center()
            .rounded(8)
            .bg(t.background)
            .child(icon(name, { size: ICON.lg }))
            .child(
              div()
                .text_size(TEXT.meta - 1)
                .text_color(t.dim)
                .child(name),
            ),
        ),
      );
  }
}

export default withKit("kit-gallery", Gallery);
