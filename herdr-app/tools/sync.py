#!/usr/bin/env python3
"""Build what the mods run but nobody edits: lib/ copies in every own mod that imports them
(mods/<mod>/lib/, see lib_needs), and my copies of Herdr's shipped mods and layout:

  mods/sheet-tabs  -> mods/my-sheet-tabs   (PR button next to Files / Changes)
  mods/sheet-side  -> mods/my-sheet-side   (Work / Personal sections, space menu, agents grouping)
  layouts/main.json -> layouts/my-main.json (uses both, plus the PR panel and the headless helpers)

Run after every Herdr update. Every anchor is checked before anything is written: if Herdr changed
a spot a patch relies on, it stops and the live copies stay as they were.
"""
import hashlib
import json
import os
import re
import sys
import tempfile
from pathlib import Path

HOME = Path(__file__).resolve().parent.parent
SRC_LAYOUT, DST_LAYOUT = HOME / "layouts/main.json", HOME / "layouts/my-main.json"
APP_WRITTEN = {"gpui-kit.d.ts", "jsconfig.json"}


def renames(src, dst):
    return [(f"mods/{src}/", f"mods/{dst}/"), (f'mod: "{src}"', f'mod: "{dst}"')]


CLONES = [
    {
        "src": "sheet-tabs", "dst": "my-sheet-tabs", "title": "Sheet tabs + PR + Git",
        "patches": {"main.js": [
            (
                '} from "./sidebar.js";',
                '} from "./sidebar.js";\nimport { GLOBAL, ROOM, closeSide, fitGlobal, inboxItems, isWide, openById, openInbox, panelList, panelShown, placeOf, reviewLabel, reviewOf, sideShown, sideWidth, toggleWide, waiting } from "./lib/panels/panels.js";\nimport { SideKeeper } from "./lib/panels/side-keeper.js";\nimport { hintOf } from "./lib/actions/registry.js";\nimport { placeTabs, stepTab, watchTabs } from "./lib/worktrees/worktree-tabs.js";',
            ),
            # The row shows the tabs of one worktree at a time; keys and the wheel stay among them.
            ('    this.pressed = null;\n    this.scroll = ScrollHandle.new();', '    if (!checking()) watchTabs(cx);\n    this.pressed = null;\n    this.scroll = ScrollHandle.new();'),
            ('      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");', '      if (e.delta_lines.y) stepTab(e.delta_lines.y > 0 ? -1 : 1);'),
            ('    run(e.delta.y > 0 ? "tab.prev" : "tab.next");', '    stepTab(e.delta.y > 0 ? -1 : 1);'),
            # A tab's color, picked in its menu.
            ('        .child(div().min_w(0).max_w(170).truncate().child(name))\n        .when(!squeeze && Boolean(c.zoomed)',
             '        .when(Boolean(t[shared("tabs.color")?.[c.id]]), el => el.child(div().size(7).rounded(4).flex_none().bg(t[shared("tabs.color")[c.id]])))\n'
             '        .child(div().min_w(0).max_w(170).truncate().child(name))\n        .when(!squeeze && Boolean(c.zoomed)'),
            ('const shown = space?.tabs ?? [];', 'const shown = placeTabs(space);'),
            ('        this.rowWidth = width;', '        this.rowWidth = width;\n        if (Math.abs((shared(ROOM) ?? 0) - width / settings().zoom) > 4) setShared(ROOM, width / settings().zoom);'),
            # A tab whose agent waits for a review: its pill instead of the spinner; a click opens the Inbox.
            ('        .when(!squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))',
             '        .when(!squeeze && Boolean(reviewOf({ tab: c.id })), el => el.child(h_flex().id(`review-${c.id}`).h(18).px(6).flex_none().items_center().rounded(5)\n'
             '          .bg(t.blocked + "26").text_color(t.blocked).text_size(10.5).font_semibold().cursor_pointer().tooltip(reviewOf({ tab: c.id }).title || "Waiting for your review")\n'
             '          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { cx.stop_propagation(); openInbox(reviewOf({ tab: c.id })); }).child(reviewLabel(reviewOf({ tab: c.id })))))\n'
             '        .when(!squeeze && !reviewOf({ tab: c.id }) && c.status === "working", el => el.child(svg("assets/icons/loader-circle.svg").size(12).flex_none().text_color(t.working).spin(900)))'),
            ('run("tab.move", { id: from, index: i + 1 });', 'run("tab.move", { id: from, index: space.tabs.findIndex(tab => tab.id === c.id) + 1 });'),
            (
                'openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })',
                'openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 543 })',
            ),
            (
                'const enabled = shared("workspace.panels") ?? ["files", "changes"];',
                '    const prSummary = space ? shared(`bitbucket-pr.${space.id}`) : null;\n'
                '    const workSpace = (shared("contexts.of")?.[space?.id] ?? "work") === "work";\n'
                '    const place = placeOf(space), changed = place.n;\n'
                '    // Agents: reviews and agents waiting for the person, with a dot when there are any.\n'
                '    const inbox = waiting(), urgent = inbox.length > 0;\n'
                '    // The buttons, as chosen in Workbench > Panels, with what each needs: Changes a repository here, Tasks and Task a Work space.\n'
                '    // Task: new replies in the task\'s Loop threads (bitbucket-pr\'s loop-watch.js).\n'
                '    const loopNew = shared("bitbucket-pr.loop")?.[prSummary?.task]?.unread ?? 0, prLabel = loopNew ? ` 💬${loopNew}` : "";\n'
                '    const can = { changes: place.repo && !space?.machine, tasks: workSpace, pr: workSpace && (prSummary?.bb || prSummary?.id) };\n'
                '    // The open panel always has its button, so it can be closed wherever you go with it.\n'
                '    const open = sideShown();\n'
                '    const buttons = panelList().filter(p => p.id === open || (!p.hidden && can[p.id] !== false && (p.id !== "pr" || can.pr)))\n'
                '      .map(p => ({ ...p, label: p.name + (p.id === "changes" && changed ? ` ${changed}` : p.id === "agents" && inbox.length ? ` ${inbox.length}` : p.id === "pr" ? prLabel : "") }));\n'
                '    // What has a use here; an open panel without one steps aside.\n'
                '    const enabled = ["files", "agents", ...(place.repo ? ["git"] : []), ...(can.changes ? ["changes"] : []), ...(workSpace ? ["tasks"] : []), ...(workSpace && (!prSummary || can.pr) ? ["pr"] : [])];',
            ),
            (
                'const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0);',
                'const panelWidths = buttons.reduce((n, p) => n + 36 + 7.6 * p.label.length + (p.id === "pr" && prSummary?.id ? 13 : 0) + (p.id === "agents" && urgent ? 13 : 0), 0);',
            ),
            (
                'const iconWidths = enabled.filter(panel => panel === "files" || panel === "changes").length * 32;',
                'const iconWidths = buttons.length * 35 + (prSummary?.id ? 13 : 0) + (urgent ? 13 : 0);',
            ),
            ('this.syncPanel(space, panel, body, enabled, cx);', 'this.keepPanel(space, enabled, cx);'),
            ('  syncPanel(space, panel, body, enabled, cx) {',
             '  // Every tab has its own sidebar: open or not, which panel, how wide (side-keeper.js).\n'
             '  keepPanel(space, enabled, cx) {\n'
             '    const keeper = this.keeper ??= new SideKeeper(shared("panels.tabs") ?? {}, GLOBAL);\n'
             '    const todo = keeper.step({ tab: space?.tabs.find(tab => tab.active)?.id, now: sideShown(), px: sideWidth(), enabled,\n'
             '      asked: shared("panels.focus"), time: Date.now(), known: new Set(spaces().flatMap(s => s.tabs.map(tab => tab.id))) });\n'
             '    if (keeper.changed) cx.timer.after(1, () => setShared("panels.tabs", keeper.sides));\n'
             '    // A narrow sheet has no room for a tab\'s panel and the Agents column both (panels.js).\n'
             '    const fit = fitGlobal();\n'
             '    if (fit?.run) cx.timer.after(1, () => fit.run());\n'
             '    else if (fit?.later && !this.fitLater) { this.fitLater = true; cx.timer.after(fit.later, cx => { this.fitLater = false; cx.notify(); }); }\n'
             '    if (!todo) return;\n'
             '    // Changes and Git are a pane of the tab now, not a panel of the sidebar.\n'
             '    if (todo.show && !panelList().find(p => p.id === todo.show)?.block) return;\n'
             '    cx.timer.after(700, cx => cx.notify());\n'
             '    if (todo.hide) {\n'
             '      run("layout.hide", { id: "panel" });\n'
             '      if (isWide()) toggleWide(0); // the next one opened starts at the usual width\n'
             '      return;\n'
             '    }\n'
             '    run("layout.select", { stack: "panel-body", child: panelList().find(p => p.id === todo.show).block });\n'
             '    run("layout.resize", { id: "panel", px: todo.px });\n'
             '    run("layout.show", { id: "panel" });\n'
             '  }\n\n'
             '  syncPanel(space, panel, body, enabled, cx) {'),
            ('const on = panel && !panel.hidden && body?.active === id;', 'const on = panelShown(id), key = hintOf(`panel-${id}`);'),
            ('.accessibility_label(label).when(!panelLabels, el => el.tooltip(label))', '.accessibility_label(label).tooltip([!panelLabels && label, key].filter(Boolean).join("  ") || label)'),
            ('.hover(s => s.bg(t.hover)).on_mouse_down("left", stop)\n        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx))',
             '.hover(s => s.bg(t.hover)).on_mouse_down("left", (_e, cx) => cx.stop_propagation())\n        .on_click(() => id === "agents" && urgent && !on ? openInbox() : openById(id))'),
            ('const panelButton = (id, label, icon) => {', 'const panelButton = (id, label, icon, extra) => {'),
            (
                ".child(svg(icon).size(14)).when(panelLabels, el => el.child(label));",
                ".child(svg(icon).size(14)).when(panelLabels, el => el.child(label)).when(Boolean(extra), el => el.child(extra));",
            ),
            (
                '.when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))\n'
                '        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))',
                '.gap(3).children(!panelIcons ? [] : buttons.map(p => panelButton(p.id, p.label, p.icon,\n'
                '          p.id === "agents" ? urgent && div().size(7).rounded(4).bg(t.blocked) : p.id === "pr" && prSummary?.id && div().size(7).rounded(4).bg({ ok: t.ansi2, warn: t.ansi3, bad: t.ansi1 }[prSummary.tone] ?? t.dim))))',
            ),
        ]},
        "renames": renames("sheet-tabs", "my-sheet-tabs") + [('mod: "new-menu"', 'mod: "my-new-menu"'), ('openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab"', 'openOverlay({ mod: "ctx-menu", kind: "popup", width: 270, height: 600, props: { tab: "tab"')],
    },
    {
        "src": "sheet-side", "dst": "my-sheet-side", "kit": True, "title": "Sheet side + contexts",
        "patches": {
            "spaces.js": [
                (
                    # A space is a project: a terminal going into a worktree must not move it under another space.
                    '    const nested = (r) => r.g?.linked && mains.has(r.g.repo);',
                    '    const nested = () => false;',
                ),
                (
                    'import { spaces, machines, panes, run, openOverlay, exec, hc, shared, setShared, watchFolder, window, checking, layoutOptions } from "herdr";',
                    'import { spaces, machines, panes, run, openOverlay, exec, hc, shared, setShared, watchFolder, window, checking, layoutOptions } from "herdr";\n'
                    'import { contextSections } from "./lib/sidebar/sidebar-ui.js";',
                ),
                (
                    '''      if (loading(null) && !rows.length) return [loadingRow(null)];
      this.activeAt = rows.findIndex(r => r.w.active);
      return rows.map(draw);''',
                    '''      if (loading(null) && !rows.length) return [loadingRow(null)];
      return contextSections(this, t, collapsed, rows, draw);''',
                ),
                (
                    '          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))\n'
                    '          .when(!tree && letters, el => el.child(letterMark(w.name, fill, 18, 10.5)))\n'
                    '          .when(!tree && !letters, el => el.child(h_flex().w(15).flex_none().items_center().justify_center()',
                    '          .when(!tree, el => el.child(this.worktreeTree?.chevron(t, w) ?? div().w(12)))\n'
                    '          .when(Boolean(tree), el => el.pl(22).child(svg("assets/icons/git-branch.svg").size(13).flex_none().text_color(t.dim)))\n'
                    '          .when(!tree && Boolean(spaceTile(t, spaceIcon(w.id))), el => el.child(spaceTile(t, spaceIcon(w.id), 18)))\n'
                    '          .when(!tree && !spaceTile(t, spaceIcon(w.id)) && letters, el => el.child(letterMark(w.name, fill, 18, 10.5)))\n'
                    '          .when(!tree && !spaceTile(t, spaceIcon(w.id)) && !letters, el => el.child(h_flex().w(15).flex_none().items_center().justify_center()',
                ),
                (
                    '          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1()),',
                    '          .child(g && (tree || !this.worktreeTree?.shows(w)) ? this.gitTail(g, tree, w.name, t) : div().flex_1())\n'
                    '          .child(tree ? div() : this.worktreeTree?.mark(t, w) ?? div()),',
                ),
                (
                    'import { contextSections } from "./lib/sidebar/sidebar-ui.js";',
                    'import { contextSections } from "./lib/sidebar/sidebar-ui.js";\nimport { WorktreeTree } from "./lib/worktrees/sidebar-tree.js";\nimport { spaceIcon, spaceTile } from "./lib/ui/space-icons.js";',
                ),
                (
                    # The rail: how many reviews and agents wait for the person in a space, over its status glyph.
                    'import { spaceIcon, spaceTile } from "./lib/ui/space-icons.js";',
                    'import { spaceIcon, spaceTile } from "./lib/ui/space-icons.js";\nimport { waiting } from "./lib/panels/panels.js";',
                ),
                (
                    '      .child(div().absolute().right(2).text_size(10).text_color(tone(t, w.status)).child(glyph(w.status))));',
                    '      .child(waiting().some(i => i.space === w.id)\n'
                    '        ? h_flex().absolute().right(0).top(0).min_w(13).h(13).px(3).rounded(7).justify_center().items_center().bg(t.blocked)\n'
                    '          .text_size(9).font_bold().text_color(t.background).child(String(waiting().filter(i => i.space === w.id).length))\n'
                    '        : div().absolute().right(2).text_size(10).text_color(tone(t, w.status)).child(glyph(w.status))));',
                ),
                (
                    'kind: "popup", width: 216, height: 260, props: { menu: "space", space: w.id }',
                    'kind: "popup", width: 236, height: 480, props: { menu: "space", space: w.id }',
                ),
                (
                    '    cx.timer.every(250, cx => { if (window()?.visible) this.checkNew(cx); });',
                    '    cx.timer.every(250, cx => { if (window()?.visible) this.checkNew(cx); });\n    this.worktreeTree = new WorktreeTree(cx);',
                ),
                (
                    '      return collapsed ? this.compact(r, t, fill) : this.row(r, t, fill, fromIndex, sp);',
                    '      if (collapsed) return this.compact(r, t, fill);\n'
                    '      const row = this.row(r, t, fill, fromIndex, sp);\n'
                    '      const tree = r.tree ? [] : this.worktreeTree.rows(t, r.w);\n'
                    '      return tree.length ? v_flex().id(`space-tree-${r.w.id}`).flex_none().child(row).children(tree) : row;',
                ),
            ],
            "menus.js": [
                (
                    '      ...(this.git ? [worktree("New worktree", "new"), worktree("Open worktree", "open")] : []),\n'
                    '      ...(this.git === "linked" ? [worktree("Remove worktree", "remove")] : []),\n',
                    '',
                ),
                (
                    'export function icon(name, size) {',
                    'import { contextItems, askRemoveProject } from "./lib/sidebar/sidebar-ui.js";\nimport { spaceMenuItems } from "./lib/worktrees/worktrees-entry.js";\n\nexport function icon(name, size) {',
                ),
                (
                    '      { label: "Color", icon: "circle-check", action: () => { this.colors = !this.colors; this.colorAt = -1; } },',
                    '      ...contextItems(id),\n'
                    '      ...spaceMenuItems(id, () => closeOverlay(props().overlay)),\n'
                    '      { label: "Color", icon: "circle-check", action: () => { this.colors = !this.colors; this.colorAt = -1; } },',
                ),
                (
                    '      { ...command("Close", "x", "space.close"), separated: true },',
                    '      { label: "Remove project\u2026", icon: "x", separated: true, action: () => { closeOverlay(props().overlay); const s = spaces().find(s => s.id === id); if (s) askRemoveProject(s); } },',
                ),
            ],
            "agents.js": [
                # Each agent's model, effort, context and last reply on a second line, its expired prompt cache, and the background
                # work it started under it (agent-live.js, fed by agent-live.py).
                ('import { h_flex } from "gpui-base";', 'import { h_flex, v_flex } from "gpui-base";'),
                (
                    '    if (persist) cx.timer.every(30000, cx => { if (window()?.visible && agents().length) cx.notify(); });',
                    '    if (persist) cx.timer.every(30000, cx => { if (window()?.visible && agents().length) cx.notify(); });\n'
                    '    if (persist) pollLive(cx);',
                ),
                (
                    '    return h_flex().id(`agent-${a.address}`).h(30).px(8).gap(7).rounded(7).flex_none().items_center()',
                    '    const live = liveOf(a.address);\n'
                    '    return h_flex().id(`agent-${a.address}`).h(38).px(8).gap(7).rounded(7).flex_none().items_center()',
                ),
                (
                    '      .child(h_flex().flex_1().min_w(0).items_center().gap(5)\n',
                    '      .child(v_flex().flex_1().min_w(0).gap(1).child(h_flex().min_w(0).items_center().gap(5)\n',
                ),
                (
                    '.child(`\u00b7 ${detail}`))))',
                    '.child(`\u00b7 ${detail}`)))).child(liveLine(t, a, live, duration)))',
                ),
                (
                    '.when(this.hovered !== a.address, el => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(duration)))',
                    '.when(expired(a, live), el => el.child(expPill(t, a, live, this)))',
                ),
                ('.when(folded, btn => btn.child(String(members.length)))', '.when(folded, btn => btn.children(foldParts(t, members)))'),
                (
                    '        const kids = helpers.get(a.address);\n',
                    '        const kids = helpers.get(a.address);\n'
                    '        const tasks = liveTasks(a.address);\n'
                    '        // Background work goes on below the helper terminals: their last line keeps going down to it.\n'
                    '        const rail = tasks.length ? kids.map(k => ({ ...k, lines: k.lines.map((l, i) => i ? l : l === "\\u2514" ? "\\u251c" : l === "" ? "\\u2502" : l) })) : kids;\n',
                ),
                (
                    'this.row(t, a, titles.get(a.address), kids, now, byPriority, folded, forced)',
                    'this.row(t, a, titles.get(a.address), [...kids, ...tasks], now, byPriority, folded, forced)',
                ),
                (
                    '...(folded ? [] : kids.map(k => this.subRow(t, a.address, k, shown, listed, byPriority)))];',
                    '...(folded ? [] : [...rail.map(k => this.subRow(t, a.address, k, shown, listed, byPriority)), ...taskRows(t, a, tasks, this)])];',
                ),
                (
                    'export const groupedBySpace = () => shared("agents.sort") === "grouped";',
                    'export const groupedBySpace = () => shared("agents.sort") === "grouped";\n'
                    'import { contextOf, contextRank, contextLabel } from "./lib/sidebar/sidebar-ui.js";\n'
                    'import { openInbox, reviewLabel, reviewOf } from "./lib/panels/panels.js";\n'
                    'import { liveOf, liveTasks, liveLine, expired, expPill, foldParts, taskRows, pollLive } from "./lib/agents/agent-live.js";',
                ),
                # An agent waiting for a review: its own pill, apart from "Needs you" and before working; a click opens the Inbox.
                (
                    'function mark(t, status, compact = false) {',
                    'function reviewPill(t, address, compact = false) {\n'
                    '  const item = reviewOf({ terminal: address });\n'
                    '  if (!item) return null;\n'
                    '  return h_flex().id(`review-${address}`).h(18).px(compact ? 4 : 6).flex_none().items_center().justify_center().rounded(5)\n'
                    '    .bg(t.blocked + "26").text_color(t.blocked).text_size(10.5).font_semibold().cursor_pointer().tooltip(item.title || "Waiting for your review")\n'
                    '    .on_click((_e, cx) => { cx.stop_propagation(); openInbox(item); }).child(compact ? "\\u25C6" : reviewLabel(item));\n'
                    '}\n\n'
                    'function mark(t, status, compact = false) {',
                ),
                (
                    '      .child(mark(t, a.status, byPriority && !a.pinned));',
                    '      .when(Boolean(reviewOf({ terminal: a.address })), el => el.child(reviewPill(t, a.address)))\n'
                    '      .when(!reviewOf({ terminal: a.address }) || a.status === "blocked", el => el.child(mark(t, a.status, byPriority && !a.pinned)));',
                ),
                (
                    '      .child(mark(t, a.status, true))));',
                    '      .child(reviewPill(t, a.address, true) ?? mark(t, a.status, true))));',
                ),
                # Agents that ask are in "Needs you" (needs-you.js) above the list, not in a section of their own.
                (
                    '    const rest = top.filter(item => !item.agent.pinned);',
                    '    const rest = top.filter(item => !item.agent.pinned && !(byPriority && item.state === "blocked"));',
                ),
                (
                    '    const byPriority = !groupedBySpace();\n    if (byPriority) top.sort(',
                    '    const byContext = shared("agents.sort") === "context";\n'
                    '    const byPriority = !groupedBySpace() && !byContext;\n'
                    '    if (byPriority || byContext) top.sort(',
                ),
                (
                    '      || b.agent.seq - a.agent.seq);',
                    '      || b.agent.seq - a.agent.seq);\n'
                    '    if (byContext) top.sort((a, b) => contextRank(a.agent.space) - contextRank(b.agent.space));',
                ),
                (
                    '      const id = byPriority ? `status-${section}` : `space-${agent.space}`;',
                    '      const id = byContext ? `ctx-${contextOf(agent.space)}` : byPriority ? `status-${section}` : `space-${agent.space}`;',
                ),
                (
                    'label: byPriority ? sections[section] : agent.space_name,',
                    'label: byContext ? contextLabel(agent.space) : byPriority ? sections[section] : agent.space_name,',
                ),
            ],
            "main.js": [
                (
                    'openOverlay({ mod: "agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } })',
                    'openOverlay({ mod: "contexts", kind: "popup", width: 220, height: 112, props: { sortMenu: true } })',
                ),
                # The Inbox and the past sessions live in the Agents block: "Needs you" on top, "History ›" at the bottom.
                (
                    'import { AgentList, groupedBySpace } from "./agents.js";',
                    'import { AgentList, groupedBySpace } from "./agents.js";\nimport { needsYou, historyRow } from "./lib/sidebar/needs-you.js";',
                ),
                (
                    '.overflow_y_scrollbar().mode("hover").children(this.agents.rows(t, narrow)))',
                    '.overflow_y_scrollbar().mode("hover").children([...needsYou(t, narrow), ...this.agents.rows(t, narrow), ...historyRow(t, narrow)]))',
                ),
            ],
        },
        "renames": renames("sheet-side", "my-sheet-side"),
    },
    {
        "src": "picker", "dst": "my-picker", "title": "Go to + agent names",
        "patches": {"main.js": [
            ('import { View, div, svg } from "gpui-kit";', 'import { View, div, svg, image } from "gpui-kit";\nimport { spaceIcon, spaceTile } from "./lib/ui/space-icons.js";'),
            (
                '.filter((c) => !f || [w.name, c.ctx.name, ...c.mine.map((a) => a.program?.name ?? "")].join(" ").toLowerCase().includes(f));',
                '.filter((c) => !f || [w.name, c.ctx.name, ...c.mine.map((a) => `${a.program?.name ?? ""} ${a.title ?? ""}`)].join(" ").toLowerCase().includes(f));',
            ),
            (
                '          .child(h_flex().size(18).rounded(5).bg(spaceColor(t, r.w)).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(spaceAvatar(r.w.name)))',
                '          .child(spaceTile(t, spaceIcon(r.w.id), 18) ?? h_flex().size(18).rounded(5).bg(spaceColor(t, r.w)).items_center().justify_center().text_size(10.5).font_bold().text_color("#ffffff").child(spaceAvatar(r.w.name)))',
            ),
            (
                '.when(here, (d) => d.font_semibold()).child(r.ctx.name))',
                '.when(here, (d) => d.font_semibold()).child(r.mine[0]?.title || r.ctx.name))',
            ),
            (
                '        .child(div().text_size(11).text_color(t.dim).child(who + (r.team ? `  +${r.team}` : "")));',
                '        .child(h_flex().gap(4).items_center().flex_none().children(r.mine.map((a) => (a.program?.icon ? (a.program.tint ? svg(a.program.icon).size(14).text_color(t.foreground) : image(a.program.icon).size(14)) : div().text_size(11).text_color(t.dim).child(a.program?.name ?? "agent"))))\n'
                '          .when(Boolean(r.team), (el) => el.child(div().text_size(11).text_color(t.dim).child(`+${r.team}`))));',
            ),
        ]},
        "renames": renames("picker", "my-picker"),
    },
    {
        "src": "new-menu", "dst": "my-new-menu", "kit": True, "title": "New menu + worktrees",
        "patches": {"main.js": [
            (
                'import { theme, spaces, panes, knownAgents, run, openOverlay, closeOverlay, props, window, keys, shared, setShared } from "herdr";',
                'import { theme, spaces, panes, knownAgents, run, openOverlay, closeOverlay, props, window, keys, shared, setShared } from "herdr";\n'
                'import { addWorktree, openWorktreeMenu, tabFolder } from "./lib/worktrees/worktrees-entry.js";\n'
                'import { readJson } from "./lib/config/store.js";\nimport { prefsOf, providerOf } from "./lib/agents/providers.js";',
            ),
            (
                'run("tab.new", { space: space?.id }), shortcut("tab.new")',
                'run("tab.new", { space: space?.id, folder: tabFolder(space) }), shortcut("tab.new")',
            ),
            (
                'h(Math.min(491, 167 +',
                'h(Math.min(522, 198 +',
            ),
            (
                '        this.agents = await knownAgents({ on: machine });',
                '        this.bench = (await readJson("workbench.json")).data;\n'
                '        this.agents = (await knownAgents({ on: machine })).filter(a => prefsOf(this.bench, a.key).enabled);',
            ),
            (
                '    const startAgent = agent => run("tab.new", { space: space?.id, argv: agent.run });',
                '    const startAgent = agent => { const pr = prefsOf(this.bench, agent.key), p = providerOf(agent.key); run("tab.new", { space: space?.id, folder: tabFolder(space), argv: p ? p.start({ effort: pr.effort, permission: pr.permission }, { run: agent.run }) : agent.run }); };\n'
                '    const options = (agent) => openOverlay({ mod: "worktrees", kind: "popup", width: 420, height: 330, props: { view: "launch", agent: agent.key, space: space?.id } });\n'
                '    const more = (a, i) => h_flex().gap(6).items_center().child(i < 9 ? String(i + 1) : "")\n'
                '      .child(div().id(`more-${a.key}`).size(20).rounded(5).flex().items_center().justify_center().text_color(t.muted).hover(s => s.bg(t.raised).text_color(t.foreground))\n'
                '        .tooltip("Model, effort, permissions, prompt").on_mouse_down("left", (_e, cx) => cx.stop_propagation())\n'
                '        .on_click((_e, cx) => { cx.stop_propagation(); closeOverlay(props().overlay); options(a); }).child("›"));',
            ),
            (
                '          () => startAgent(a), a.installed ? (i < 9 ? String(i + 1) : "") : "not installed", a.installed)))',
                '          () => startAgent(a), a.installed ? more(a, i) : "not installed", a.installed)))',
            ),
            (
                'openOverlay({ mod: "worktree", kind: "dialog", width: 460, height: 280, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "new" } })',
                'addWorktree(space?.id, panes().find(p => p.focused)?.cwd)',
            ),
            (
                'openOverlay({ mod: "worktree", kind: "dialog", width: 560, height: 480, props: { space: space?.id, folder: panes().find(p => p.focused)?.cwd, action: "open" } })',
                'openWorktreeMenu(space?.id, panes().find(p => p.focused)?.cwd)',
            ),
            (
                '"Open worktree\\u2026", () => openWorktreeMenu(space?.id, panes().find(p => p.focused)?.cwd), "", Boolean(space)));',
                '"Open worktree\\u2026", () => openWorktreeMenu(space?.id, panes().find(p => p.focused)?.cwd), "", Boolean(space)))\n'
                '      .child(this.row("agent-settings", svg("assets/icons/settings.svg").size(14), "Agent settings\\u2026", () => openOverlay({ mod: "workbench", kind: "dialog", width: 880, height: 620, props: { section: "agents" } })));',
            ),
        ]},
        "renames": renames("new-menu", "my-new-menu"),
    },
    {
        "src": "sheet-pane", "dst": "my-sheet-pane", "title": "Pane header + Stack",
        "patches": {"main.js": [
            ('import { panes, props, run, theme, home } from "herdr";',
             'import { panes, props, run, theme, home, shared } from "herdr";\nimport { stacked, showInStack, toggleStack, floatPane, PANE_MODS } from "./lib/panels/panels.js";'),
            ('export default class Pane extends View {',
             '// A pane\'s name as its header shows it; a mod pane goes by its mod.\n'
             'function paneName(p) {\n'
             '  const title = p.title && p.title !== p.terminal && !/^t\\d+$/.test(p.title) ? p.title : null;\n'
             '  return p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || title || p.program?.name || p.mod || "terminal";\n'
             '}\n\n'
             'export default class Pane extends View {'),
            ('    const st = p.status;',
             '    const st = p.status;\n'
             '    // Stack: the tab shows one pane at a time; its header lists them all, a click brings one to the front.\n'
             '    const inStack = p.zoomed && stacked(p.tab), others = inStack ? all.filter(o => o.tab === p.tab) : [];'),
            ('      .when(Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))\n'
             '      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name))\n'
             '      .when(p.zoomed, el =>',
             '      .when(inStack, el => el.child(h_flex().flex_shrink(1).min_w(0).gap(2).children(others.map(o => {\n'
             '        const on = o.pane === pane, ic = icon(o.program, 13, on ? t.foreground : t.dim);\n'
             '        return h_flex().id(`ph-st-${o.pane}`).h(22).px(8).gap(6).flex_shrink(1).min_w(0).items_center().rounded(6).cursor_pointer()\n'
             '          .when(on, x => x.bg(t.hover)).text_color(on ? t.foreground : t.muted).font_medium().hover(s => s.bg(t.hover).text_color(t.foreground))\n'
             '          .on_click((_e, cx) => { cx.stop_propagation(); showInStack(o.pane); })\n'
             '          .when(Boolean(ic), x => x.child(ic)).child(div().truncate().max_w(180).child(paneName(o)));\n'
             '      }))))\n'
             '      .when(!inStack && Boolean(pic), (el) => el.child(div().flex_none().opacity(p.focused || background ? 1 : 0.6).child(pic)))\n'
             '      .when(!inStack, el => el.child(div().flex_none().truncate().max_w(260).font_medium().text_color(p.focused ? t.foreground : t.muted).child(name)))\n'
             '      .when(p.zoomed && !inStack, el =>'),
            ('      .when(this.hovered, el => el\n',
             '      .when(inStack && !this.hovered, el => el.child(this.stackButton(t, p)))\n'
             '      .when(this.hovered, el => el\n'
             '        .when(all.filter(o => o.tab === p.tab).length > 1, x => x.child(this.stackButton(t, p)))\n'),
            ('  button(t, id, icon, command, args) {',
             '  stackButton(t, p) {\n'
             '    const on = stacked(p.tab);\n'
             '    return div().id(`ph-s-${p.pane}`).p(3).rounded(4).text_color(on ? t.foreground : t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))\n'
             '      .tooltip(on ? "Panes side by side" : "One pane at a time").on_click((_e, cx) => { cx.stop_propagation(); toggleStack(p.tab); })\n'
             '      .child(svg(`assets/icons/${on ? "columns-2" : "layers"}.svg`).size(14));\n'
             '  }\n\n'
             '  button(t, id, icon, command, args) {'),
            ('        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));',
             '        .when(Boolean((shared(PANE_MODS) ?? {})[pane]), x => x.child(div().id(`ph-f-${pane}`).p(3).rounded(4).text_color(t.dim)\n'
             '          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Float as a window")\n'
             '          .on_click((_e, cx) => { cx.stop_propagation(); floatPane(pane); }).child(svg("assets/icons/picture-in-picture-2.svg").size(14))))\n'
             '        .child(this.button(t, `ph-x-${pane}`, "close", "pane.close", { pane })));'),
            ('        .child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))',
             '        .when(!inStack, x => x.child(this.button(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane })))'),
        ]},
        "renames": renames("sheet-pane", "my-sheet-pane"),
    },
]


def find(node, node_id):
    if node.get("id") == node_id:
        return node
    for child in node.get("children", []):
        if found := find(child, node_id):
            return found
    return None


def blocks(node):
    yield node
    for child in node.get("children", []):
        yield from blocks(child)


def helper(node_id, mod, props):
    return {"id": node_id, "type": "block", "size": {"px": 1}, "content": {"mod": mod, "props": props}}


def patch_layout(layout):
    body, bottom = find(layout, "panel-body"), find(layout, "work-bottom")
    if not body or not bottom:
        raise SystemExit("layout main changed: no 'panel-body' stack or 'work-bottom' row")
    seen = set()
    for b in blocks(layout):
        mod = (b.get("content") or {}).get("mod")
        if mod in ("sheet-tabs", "sheet-side"):
            b["content"]["mod"] = f"my-{mod}"
            seen.add(mod)
    if seen != {"sheet-tabs", "sheet-side"}:
        raise SystemExit(f"layout main changed: expected sheet-tabs and sheet-side blocks, found {sorted(seen)}")
    # Pane headers: my clone, with the Stack tabs.
    for b in blocks(layout):
        header = ((b.get("content") or {}).get("pane") or {}).get("header") or {}
        if (header.get("content") or {}).get("mod") == "sheet-pane":
            header["content"]["mod"] = "my-sheet-pane"
    # The sidebar: every panel of panels.js, its width up to almost the whole window.
    panel, terminals = find(layout, "panel"), find(layout, "main")
    if not panel or not terminals:
        raise SystemExit("layout main changed: no 'panel' column or 'main' block")
    panel["max"], terminals["min"] = 4000, 240
    files = find(body, "files")
    if (files or {}).get("content", {}).get("mod") != "files":
        raise SystemExit("layout main changed: no 'files' block with the files mod")
    files["content"]["mod"] = "repo-files"
    body["children"] = [c for c in body["children"] if c.get("id") == "files"] + [
        {"id": node_id, "type": "block", "content": {"mod": mod, "props": props}}
        for node_id, mod, props in (("side-tasks", "bitbucket-pr", {"view": "board"}),
                                    ("pr", "bitbucket-pr", {"bare": True}))]
    # No Agents column: the Inbox and the past sessions are in the sidebar's Agents block (needs-you.js), a review opens
    # as a pane in its agent's tab (panels.js openReview).
    # Headless helpers: always shown, so they start with the window, not when something is first opened.
    helpers = [helper("pr-poller", "bitbucket-pr", {"headless": True}), helper("prefix-launcher", "prefix-keys", {"launcher": True}),
               helper("contexts", "contexts", {"headless": True}), helper("panels", "panels", {"headless": True}),
               helper("inbox-watch", "agent-history", {"watch": True})]
    ids = {h["id"] for h in helpers} | {"usage", "workbench-watch", "ports", "settings"}
    bottom["size"] = {"px": 26}
    helpers.append(helper("workbench-watch", "workbench", {"watch": True}))
    helpers.insert(0, {"id": "usage", "type": "block", "size": {"weight": 1}, "content": {"mod": "workbench", "props": {"usage": True}}})
    # Right after usage: the open ports, then the settings gear at the far right.
    helpers[1:1] = [{"id": "ports", "type": "block", "size": {"px": 44}, "content": {"mod": "ports"}},
                    {"id": "settings", "type": "block", "size": {"px": 34}, "content": {"mod": "workbench", "props": {"gear": True}}}]
    bottom["children"] = [c for c in bottom.get("children", []) if c.get("id") not in ids] + helpers
    layout.get("options", {}).pop("worktree_tool", None)
    layout["terminal_menu"] = "ctx-menu"
    return layout


def skipped(rel):
    parts = rel.split("/")
    return parts[-1] in APP_WRITTEN or "node_modules" in parts or any(p.startswith(".") for p in parts)


def apply(text, reps, name, exact=True):
    for old, new in reps:
        count = text.count(old)
        if count == 0 or (exact and count > 1):
            raise SystemExit(f"{name} changed: anchor found {count} times:\n  {old[:120]}")
        text = text.replace(old, new)
    return text


def build_clone(clone):
    src = HOME / "mods" / clone["src"]
    files = {}
    for f in src.rglob("*"):
        rel = f.relative_to(src).as_posix()
        if f.is_file() and not skipped(rel):
            files[rel] = f.read_bytes()
    for rel, reps in clone["patches"].items():
        if rel not in files:
            raise SystemExit(f"{clone['src']}/{rel} is gone")
        files[rel] = apply(files[rel].decode(), reps, f"{clone['src']}/{rel}").encode()
    # Self-references point at the copy, in every file (a menu opening its own mod, its assets).
    for rel in files:
        if rel.endswith(".js"):
            text = files[rel].decode()
            for old, new in clone.get("renames", []):
                text = text.replace(old, new)
            files[rel] = text.encode()
    if clone.get("kit"):
        # The clone opens the kit's popovers: its view is wrapped so its popup copies draw them (lib/ui/popover.js).
        main = files["main.js"].decode()
        name = re.search(r"^export default class (\w+)", main, re.M)
        if not name:
            raise SystemExit(f"{clone['src']}/main.js: no `export default class` to wrap with withKit")
        main = main.replace(name.group(0), f"class {name.group(1)}", 1)
        files["main.js"] = (f'import {{ withKit }} from "./lib/ui/popover.js";\n{main}\nexport default withKit("{clone["dst"]}", {name.group(1)});\n').encode()
    files.update(vendored(files))
    meta = json.loads(files["mod.json"])
    files["mod.json"] = (json.dumps({**meta, "place": "none", "title": clone["title"]}) + "\n").encode()
    return HOME / "mods" / clone["dst"], files


def write_in_place(path, data):
    """Mod files are written in place: Herdr reloads a mod on a write to its file, but misses a rename from a hidden temp file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def write_atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=f".{path.name}.", dir=path.parent)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(data)
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise


# Shared code: one source in lib/, copied into each mod that imports it (Herdr lets a mod import only its own files).
# A mod imports `./lib/<path>`; the copy keeps lib's folders, so lib files import each other by their usual relative paths.
LIB = HOME / "lib"
IMPORT = re.compile(r"""(?:\bfrom\s*|\bimport\s*\(\s*|^import\s*)["'](\.{1,2}/[^"']+)["']""", re.M)
HEADER = "// GENERATED from lib/{} by tools/sync.py — edit the source, not this copy.\n"


def lib_needs(texts, lib=LIB):
    """The lib files (paths relative to lib/) that these mod sources import, with everything those import in turn."""
    need, todo = set(), []
    for text in texts:
        todo += [spec[len("./lib/"):] for spec in IMPORT.findall(text) if spec.startswith("./lib/")]
    while todo:
        rel = todo.pop()
        if rel in need:
            continue
        path = lib / rel
        if not path.is_file():
            raise SystemExit(f"lib/{rel} is imported but doesn't exist")
        need.add(rel)
        base = path.parent
        for spec in IMPORT.findall(path.read_text()):
            target = (base / spec).resolve()
            if lib.resolve() not in target.parents:
                raise SystemExit(f"lib/{rel} imports {spec}, outside lib/")
            todo.append(target.relative_to(lib.resolve()).as_posix())
    return need


def vendored(files, lib=LIB):
    """{"lib/<path>": copy} for a mod whose own files are `files` ({relative path: bytes})."""
    texts = [data.decode() for rel, data in files.items() if rel.endswith(".js") and not rel.startswith("lib/")]
    return {f"lib/{rel}": (HEADER.format(rel) + (lib / rel).read_text()).encode() for rel in sorted(lib_needs(texts, lib))}


def ready_clones():
    """The clones whose shipped mod is here: a fresh checkout has none until Herdr's first start."""
    return [c for c in CLONES if (HOME / "mods" / c["src"] / "main.js").exists()]


def own_mods():
    """My own mods: folders in mods/ that Herdr doesn't ship and sync doesn't clone."""
    installed = HOME / "installed.json"
    shipped = set(json.loads(installed.read_text())) if installed.exists() else set()
    clones = {c["dst"] for c in CLONES}
    return sorted(d for d in (HOME / "mods").iterdir() if d.is_dir() and d.name not in shipped and d.name not in clones and not d.name.startswith("."))


def mod_sources(mod):
    return {f.relative_to(mod).as_posix(): f.read_bytes() for f in mod.rglob("*.js")
            if not skipped(f.relative_to(mod).as_posix()) and not f.relative_to(mod).as_posix().startswith("lib/")}


STAMP = HOME / "data/workbench-sync.json"


# Everything the clones and copies are built from: Herdr's shipped mods and layout (an update changes them),
# lib/, which lib files each mod imports, and this script's patches. Any change means a rebuild.
def fingerprint():
    h = hashlib.sha256()
    files = []
    for clone in ready_clones():
        src = HOME / "mods" / clone["src"]
        files += sorted(p for p in src.rglob("*") if p.is_file() and not skipped(p.relative_to(src).as_posix()))
    files += sorted(p for p in LIB.rglob("*") if p.is_file() and not skipped(p.relative_to(LIB).as_posix()))
    files += [f for f in (SRC_LAYOUT, Path(__file__).resolve()) if f.exists()]
    for f in files:
        h.update(str(f).encode())
        h.update(f.read_bytes())
    for mod in own_mods():
        texts = [d.decode() for r, d in mod_sources(mod).items()]
        h.update(f"{mod.name}:{sorted(lib_needs(texts))}".encode())
    return h.hexdigest()


def expected():
    """Every file the build writes, as {path: bytes}, plus the folders it owns (files there outside the build are removed)."""
    out, folders = {}, []
    for clone in ready_clones():
        dst, files = build_clone(clone)
        folders.append(dst)
        out.update({dst / rel: data for rel, data in files.items()})
    if SRC_LAYOUT.exists():
        out[DST_LAYOUT] = (json.dumps(patch_layout(json.loads(SRC_LAYOUT.read_text())), indent=2, ensure_ascii=False) + "\n").encode()
    for mod in own_mods():
        folders.append(mod / "lib")
        out.update({mod / rel: data for rel, data in vendored(mod_sources(mod)).items()})
    out[PALETTE_MOD] = palette_mod()
    return out, folders


# The palette: every action of lib/actions/registry.js with `palette: true`, run by the headless prefix-keys copy. Read
# from the source, without node: each record's id, label, group, palette and words are on its first line (a test holds
# the registry to that). The panels and own commands after them are Workbench's (it appends them on Save): kept as they are.
REGISTRY = LIB / "actions/registry.js"
PALETTE_MOD = HOME / "mods/prefix-keys/mod.json"
STRING = r'("(?:[^"\\]|\\.)*")'
FIELD = {name: re.compile(rf"\b{name}: {STRING}") for name in ("id", "label", "group", "words")}
PALETTE_ON = re.compile(r"\bpalette: true\b")
DYNAMIC = re.compile(r"^prefix-keys\.(panel|command)-")


def records(body):
    """The text of each top-level `{ … }` in an array literal's body, however prettier wrapped it."""
    out, depth, start, quote, i = [], 0, 0, None, 0
    while i < len(body):
        c = body[i]
        if quote:
            if c == "\\":
                i += 1
            elif c == quote:
                quote = None
        elif c in "\"'`":
            quote = c
        elif c == "/" and body[i + 1:i + 2] == "/":
            i = body.find("\n", i)
            if i < 0:
                break
        elif c == "/" and body[i + 1:i + 2] == "*":
            i = body.find("*/", i) + 1
        elif c == "{":
            depth += 1
            if depth == 1:
                start = i
        elif c == "}":
            depth -= 1
            if depth == 0:
                out.append(body[start:i + 1])
        i += 1
    return out


def registry_actions(text):
    """[{id, label, group, palette, words?}] of the registry's ACTIONS, in order."""
    start = text.find("export const ACTIONS = [")
    end = text.find("\n];", start)
    if start < 0 or end < 0:
        raise SystemExit(f"{REGISTRY.relative_to(HOME)}: no `export const ACTIONS = [ … ];`")
    out = []
    for record in records(text[start + len("export const ACTIONS = ["):end]):
        found = {name: m.group(1) for name, m in ((n, r.search(record)) for n, r in FIELD.items()) if m}
        if not {"id", "label", "group"} <= found.keys():
            raise SystemExit(f"{REGISTRY.relative_to(HOME)}: an action without id, label or group: {record[:80]}")
        out.append({"id": json.loads(found["id"]), "label": json.loads(found["label"]), "group": json.loads(found["group"]),
                    "palette": bool(PALETTE_ON.search(record)), **({"words": json.loads(found["words"])} if "words" in found else {})})
    if not out:
        raise SystemExit(f"{REGISTRY.relative_to(HOME)}: no actions found in ACTIONS")
    return out


def palette(text, existing=()):
    """The palette for prefix-keys/mod.json: the registry's, then Workbench's own entries from `existing`."""
    fixed = [{"title": a["label"], "command": f"prefix-keys.{a['id']}", "group": a["group"], **({"words": a["words"]} if "words" in a else {})}
             for a in registry_actions(text) if a["palette"]]
    return fixed + [e for e in existing if DYNAMIC.match(e.get("command", ""))]


def palette_mod():
    meta = json.loads(PALETTE_MOD.read_text()) if PALETTE_MOD.exists() else {"place": "none", "title": "Prefix keys"}
    meta["palette"] = palette(REGISTRY.read_text(), meta.get("palette", []))
    return (json.dumps(meta, indent=2, ensure_ascii=False) + "\n").encode()


def strays(folders, files):
    return [f for d in folders if d.exists() for f in d.rglob("*") if f.is_file() and not skipped(f.relative_to(d).as_posix()) and f not in files]


GENERATED = HOME / "data/generated.json"


# Exit 0: every copy is what the build makes. 3: Herdr's mods or the sources changed since the last build (run sync.py).
# 4: a copy differs from what the build would write (edited by hand: edit its source and run sync.py).
def check():
    try:
        stamp = json.loads(STAMP.read_text()).get("fingerprint")
    except (OSError, ValueError):
        stamp = None
    if stamp != fingerprint():
        print("Herdr's mods or the shared sources changed since the last build: run tools/sync.py")
        sys.exit(3)
    try:
        files, folders = expected()
    except (OSError, KeyError, ValueError) as e:
        raise SystemExit(f"cannot read the shipped files: {e}")
    differ = [p for p, data in files.items() if not p.exists() or p.read_bytes() != data] + strays(folders, files)
    if differ:
        print("edited by hand (change the source and run tools/sync.py):")
        print("\n".join(f"  {p.relative_to(HOME)}" for p in sorted(differ)))
        sys.exit(4)
    print("up to date")
    sys.exit(0)


def main():
    if "--check" in sys.argv:
        check()
    try:
        files, folders = expected()
    except (OSError, KeyError, ValueError) as e:
        raise SystemExit(f"cannot read the shipped files: {e}")
    try:
        # Each file is replaced atomically; a clone's entry main.js goes last.
        for path in sorted(files, key=lambda p: (p.name == "main.js", str(p))):
            if not path.exists() or path.read_bytes() != files[path]:
                (write_in_place if path.relative_to(HOME).parts[0] == "mods" else write_atomic)(path, files[path])
        for f in strays(folders, files):
            f.unlink()
        write_atomic(GENERATED, (json.dumps(sorted(str(p.relative_to(HOME)) for p in files), indent=1) + "\n").encode())
    except OSError as e:
        print(f"sync failed while writing (each file is all-or-nothing, run again): {e}", file=sys.stderr)
        sys.exit(1)
    write_atomic(STAMP, json.dumps({"fingerprint": fingerprint()}).encode())
    clones = ready_clones()
    print(f"rebuilt the lib/ copies of {len(folders) - len(clones)} mods" + (f", {', '.join(c['dst'] for c in clones)} and {DST_LAYOUT.name}" if clones else
          " (no clones: Herdr's own mods aren't here yet; run again after Herdr's first start)"))


if __name__ == "__main__":
    try:
        main()
    except SystemExit as e:
        if e.code not in (None, 0, 1, 3, 4):
            print(f"sync failed, live copies untouched: {e}", file=sys.stderr)
            sys.exit(1)
        raise
