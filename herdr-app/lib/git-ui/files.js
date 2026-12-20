// @ts-check
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { longList, plural } from "./widgets.js";
import { button, checkbox, dot, empty, section, splitButton, textarea } from "../ui/controls.js";
import { HEIGHT, RADIUS, TEXT } from "../ui/tokens.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof import("../ui/tokens.js").colors>} Theme
 * @typedef {import("./panel.js").GitPanel} GitPanel
 * @typedef {import("./panel.js").GitFile} GitFile
 */

/** @type {Record<string, [string, string]>} the letter and the theme color of a change type */
const MARK = { ADD: ["A", "ansi2"], DELETE: ["D", "ansi1"], MODIFY: ["M", "ansi3"], RENAME: ["R", "ansi4"], COPY: ["C", "ansi4"], CONFLICT: ["!", "ansi1"] };
const when = (/** @type {number} */ at) => {
  const d = new Date(at),
    two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** @param {GitPanel} p @param {Theme} t @param {GitFile} f @param {number} indent @param {string} [label] @returns {El} */
function fileRow(p, t, f, indent, label) {
  const [letter, tone] = MARK[f.type] ?? MARK.MODIFY,
    wip = p.sel.kind === "wip",
    solved = wip && !f.conflict && f.check === 1 && p.met.has(f.path);
  return h_flex()
    .id(`f-${f.path}`)
    .h(HEIGHT.row)
    .pl(indent)
    .pr(8)
    .gap(6)
    .items_center()
    .rounded(RADIUS.control)
    .cursor_pointer()
    .text_size(TEXT.body)
    .when(p.selected === f.path, (el) => el.bg(t.selected))
    .when(p.selected !== f.path, (el) => el.hover((s) => s.bg(t.hover)))
    .on_click((_e, cx) => {
      p.area = "files";
      p.handle.focus();
      p.pick(f.path, cx);
    })
    .on_mouse_down("right", (/** @type {any} */ e, /** @type {Cx} */ cx) => {
      cx.stop_propagation();
      p.fileMenu(f, e);
    })
    .when(wip && !f.conflict && !solved, (el) =>
      el.child(checkbox(`c-${f.path}`, /** @type {0 | 1 | 2} */ (f.check), (_e, cx) => p.toggleStage([f], cx), { tip: f.check === 1 ? "Unstage" : "Stage" })),
    )
    .child(
      div()
        .w(11)
        .flex_none()
        .text_size(TEXT.meta)
        .font_semibold()
        .text_color(solved ? t.ansi2 : t[/** @type {keyof Theme} */ (tone)])
        .child(solved ? "✓" : letter),
    )
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .when(Boolean(f.from), (el) => el.tooltip(`Was ${f.from}`))
        .child(label ?? f.path.split("/").at(-1)),
    )
    .when(Boolean(f.conflict), (el) => el.child(div().flex_none().text_size(TEXT.meta).text_color(t.dim).child(f.why)))
    .when(!f.conflict && f.added > 0, (el) => el.child(div().flex_none().text_size(TEXT.meta).text_color(t.ansi2).child(`+${f.added}`)))
    .when(!f.conflict && f.removed > 0, (el) => el.child(div().flex_none().text_size(TEXT.meta).text_color(t.ansi1).child(`−${f.removed}`)));
}

// Tree rows look their file up by path: the tree is kept while only the files' facts change.
/** @param {GitPanel} p @param {Theme} t @param {Set<string>} visible @returns {ListRow[]} */
function treeItems(p, t, visible) {
  return /** @type {import("../review/review-core.js").TreeRow<GitFile>[]} */ (p.treeRows(visible)).map((r) =>
    r.kind === "dir"
      ? { key: `d:${r.path}`, h: r.h, el: () => p.dirRow(t, r) }
      : { key: `f:${r.file.path}`, h: r.h, path: r.file.path, el: () => fileRow(p, t, p.byPath.get(r.file.path), 6 + r.depth * 12) },
  );
}

/** @typedef {{ key: string, h: number, path?: string, el: () => El }} ListRow */

/**
 * The file list: what is staged or in the selected commit, as a tree; conflicts first while resolving.
 * @param {GitPanel} p
 * @param {Theme} t
 * @returns {El}
 */
export function filesView(p, t) {
  const files = p.files ?? [];
  /** @type {ListRow[]} */
  const rows = [];
  if (p.sel.kind === "wip" && p.conflictMode()) {
    const met = files.filter((f) => p.met.has(f.path)),
      rest = files.filter((f) => !p.met.has(f.path));
    if (met.length)
      rows.push(
        { key: "s:met", h: HEIGHT.sm, el: () => section("gf-s-met", "Conflicts", { count: met.length }).px(8) },
        ...met.map((f) => ({ key: `f:${f.path}`, h: HEIGHT.row, path: f.path, el: () => fileRow(p, t, f, 8) })),
      );
    if (rest.length)
      rows.push(
        { key: "s:rest", h: HEIGHT.sm, el: () => section("gf-s-rest", "Other changes", { count: rest.length }).px(8) },
        ...treeItems(p, t, new Set(rest.map((f) => f.path))),
      );
  } else rows.push(...treeItems(p, t, new Set(files.map((f) => f.path))));
  p.fileOrder = rows.filter((r) => r.path).map((r) => r.path);
  return v_flex()
    .size_full()
    .min_h(0)
    .child(p.sel.kind === "wip" ? stageHeader(p, t, files) : detail(p, t, files))
    .child(longList(p, "gf-list", p.treeScroll, "files", rows))
    .when(Boolean(p.files) && !files.length, (el) =>
      el.child(
        div()
          .absolute()
          .top(HEIGHT.header + 8)
          .left(0)
          .right(0)
          .child(empty({ icon: p.sel.kind === "wip" ? "circle-check" : "files", title: p.sel.kind === "wip" ? "No uncommitted changes" : "No files changed" })),
      ),
    );
}

/** @param {GitPanel} p @param {Theme} t @param {GitFile[]} files @returns {El} */
function stageHeader(p, t, files) {
  if (p.conflictMode()) return div();
  const full = files.filter((f) => f.check === 1).length,
    staged = p.staged();
  return h_flex()
    .h(HEIGHT.header)
    .pl(14)
    .pr(8)
    .gap(7)
    .items_center()
    .flex_none()
    .text_size(TEXT.small)
    .text_color(t.dim)
    .when(files.length > 0, (el) =>
      el
        .child(
          checkbox("gf-all", full === files.length ? 1 : staged ? 2 : 0, (_e, cx) => p.toggleStage(files, cx), {
            tip: full === files.length ? "Unstage all" : "Stage all",
          }),
        )
        .child(div().flex_1().child(`${staged} of ${files.length} staged`))
        .child(button("gf-revert", "Revert all…", (_e, cx) => p.askRevert(files, cx), { kind: "ghost", size: "sm" })),
    );
}

/** @param {GitPanel} p @param {Theme} t @param {GitFile[]} files @returns {El} */
function detail(p, t, files) {
  const c = p.commit,
    box = v_flex().flex_none().p(12).gap(7).border_b(1).border_color(t.border);
  if (p.sel.kind === "compare") {
    return box.child(div().font_semibold().whitespace_normal().child(`${p.sel.name} → working tree`)).child(
      div()
        .text_size(TEXT.small)
        .text_color(t.dim)
        .child(p.files ? `${plural(files.length, "file")} differ (new untracked files not shown)` : "Loading…"),
    );
  }
  if (!c) return box.child(div().text_color(t.dim).child("Loading…"));
  const [subject, ...rest] = c.message.split("\n"),
    body = rest.join("\n").trim();
  const add = files.reduce((n, f) => n + f.added, 0),
    del = files.reduce((n, f) => n + f.removed, 0);
  return box
    .child(
      div()
        .font_semibold()
        .whitespace_normal()
        .child(subject || "(no message)"),
    )
    .when(Boolean(body), (el) =>
      el.child(
        v_flex()
          .id("gc-body")
          .max_h(150)
          .overflow_y_scroll()
          .text_color(t.muted)
          .children(
            body.split("\n").map((l) =>
              div()
                .flex_shrink_0()
                .whitespace_normal()
                .child(l || " "),
            ),
          ),
      ),
    )
    .child(
      div()
        .text_size(TEXT.small)
        .text_color(t.dim)
        .tooltip(c.email)
        .child(`${c.author} · ${when(c.at)}`),
    )
    .child(
      h_flex()
        .gap(4)
        .items_center()
        .text_size(TEXT.small)
        .text_color(t.dim)
        .child(
          div()
            .id("gc-hash")
            .cursor_pointer()
            .font_family(p.mono)
            .tooltip("Copy the full hash")
            .hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => cx.write_to_clipboard(c.sha))
            .child(c.sha.slice(0, 10)),
        )
        .when(c.parents.length > 1, (el) => el.child("· merge, shown against its first parent")),
    )
    .child(
      h_flex()
        .gap(6)
        .items_center()
        .when(Boolean(c.url), (el) => el.child(button("gc-web", "Open on remote", (_e, cx) => cx.open_url(c.url))))
        .child(button("gc-more", "Actions", () => p.commitMenu({ ...c, subject }, `commit-${p.id}`), { icon: "chevron-down", popover: `commit-${p.id}` })),
    )
    .child(
      h_flex()
        .gap(8)
        .text_size(TEXT.small)
        .text_color(t.dim)
        .child(
          div()
            .flex_1()
            .child(p.files ? plural(files.length, "file") : "Loading…"),
        )
        .child(div().text_color(t.ansi2).child(`+${add}`))
        .child(div().text_color(t.ansi1).child(`−${del}`)),
    );
}

/**
 * The commit form under the file list: the message, Amend, Commit and Commit & push; or Ask an agent while resolving.
 * @param {GitPanel} p
 * @param {Theme} t
 * @returns {El}
 */
export function formView(p, t) {
  const box = v_flex().w_full().flex_none().border_t(1).border_color(t.border).p(8).gap(7),
    busy = p.workers().find((a) => a.status === "working");
  if (p.conflictMode()) {
    const left = (p.status?.files ?? []).some((f) => f.conflict);
    return left
      ? box.child(
          button("gm-agent", "Ask an agent to resolve", (_e, cx) => p.askAgent(cx), {
            disabled: !p.workers().length,
            tip: p.workers().length ? "Sends the list of files; you continue yourself" : "No agent works in this folder",
          }),
        )
      : div();
  }
  const n = p.staged(),
    can = p.canCommit(),
    pushed = p.amend && p.status?.own && !p.status.ahead;
  return box
    .when(Boolean(busy), (el) =>
      el.child(
        h_flex()
          .px(4)
          .gap(6)
          .items_center()
          .text_size(TEXT.meta)
          .text_color(t.working)
          .tooltip("Its next commit may take your changes, or change what is staged")
          .child(dot("working", { size: 6 }))
          .child(`${busy.program?.name ?? "An agent"} is working in this folder`),
      ),
    )
    .when(Boolean(pushed), (el) =>
      el.child(
        div()
          .px(4)
          .text_size(TEXT.meta)
          .text_color(t.working)
          .whitespace_normal()
          .child("The last commit is already pushed: pushing the new one will need a force push"),
      ),
    )
    .child(
      textarea("gm-message", p.message).on_mouse_down("left", (/** @type {any} */ _e, /** @type {Cx} */ cx) => {
        cx.stop_propagation();
        p.message.focus();
      }),
    )
    .child(
      h_flex()
        .gap(5)
        .items_center()
        .child(
          h_flex()
            .id("gm-amend")
            .gap(3)
            .px(2)
            .items_center()
            .cursor_pointer()
            .text_size(TEXT.body)
            .text_color(p.amend ? t.foreground : t.muted)
            .tooltip("Replace the last commit")
            .when(Boolean(p.status?.oid), (el) => el.on_click((_e, cx) => p.toggleAmend(cx)))
            .child(
              checkbox("gm-amend-box", Boolean(p.amend), (_e, cx) => {
                if (p.status?.oid) p.toggleAmend(cx);
              }),
            )
            .child("Amend"),
        )
        .child(div().flex_1())
        .child(
          splitButton(
            "gm-commit",
            p.amend ? "Amend" : n ? `Commit ${n}` : "Commit",
            (_e, cx) => p.commitStaged(cx, false),
            p.menuItems([{ label: p.amend ? "Amend & push" : "Commit & push", disabled: !can, run: (cx) => p.commitStaged(cx, true) }]),
            { kind: "primary", disabled: !can, tip: can ? "⌘↵" : n || p.amend ? "Write a message" : "Stage something first" },
          ),
        ),
    );
}
