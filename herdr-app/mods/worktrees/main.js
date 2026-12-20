import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, openOverlay, exec, panes, spaces, run, checking } from "herdr";
import { withKit } from "./lib/ui/popover.js";
import { TEXT, mono, colors } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { button } from "./lib/ui/controls.js";
import { lossOf, inside } from "./lib/worktrees/worktrees-git.js";
import { loadSaved } from "./actions.js";
import { AddWorktree } from "./add.js";
import { AgentPicker } from "./lib/agents/agent-picker.js";
import { methodOf, fill } from "./lib/config/workbench-config.js";

// Worktrees as tabs of a project's space: the Add / Remove worktree dialogs and the agent launch dialog, opened with
// openOverlay({ mod: "worktrees", props: { view } }). Their menus are the kit's, opened from lib/worktrees.

/** @typedef {any} El */
/** @typedef {any} Cx */
/** @typedef {Record<string, import("./lib/ui/tokens.js").Color>} Theme */
/** @typedef {import("herdr").TabInfo} TabInfo */
/** @typedef {{ path: string, branch: string, main: string }} RemoveProps the worktree to remove and its repository's main checkout */

/** The worktrees dialogs: props.view "add" (Add / Move to worktree), "remove" (Remove worktree) or "launch" (an agent from the + menu). */
export default withKit(
  "worktrees",
  class Worktrees extends View {
    /** @param {unknown} _props @param {Cx} cx */
    init(_props, cx) {
      /** @type {AddWorktree | undefined} */
      this.add = undefined;
      /** @type {AgentPicker | undefined} */
      this.picker = undefined;
      /** @type {{ loss: { changed: number, unpushed: number } | null, busy: boolean, error: string | null }} */
      this.rm = { loss: null, busy: false, error: null };
      const p = props() ?? {};
      this.view = p.view ?? "add";
      this.handle = cx.focus_handle();
      if (this.view === "add") this.add = new AddWorktree(cx);
      if (this.view === "launch") this.picker = new AgentPicker(cx, { allowCommand: false, fixed: p.agent });
      if (this.view === "remove") this.initRemove(p, cx);
      if (!checking()) this.handle.focus();
    }

    close() {
      closeOverlay(props()?.overlay);
    }

    /** @param {Cx} cx */
    render(cx) {
      const t = colors();
      const body = this.view === "launch" ? this.launchView(t) : this.view === "remove" ? this.removeView(t) : this.add.render(t, cx);
      return v_flex()
        .id("worktrees")
        .size_full()
        .track_focus(this.handle)
        .bg(t.background)
        .text_color(t.foreground)
        .text_size(TEXT.body)
        .on_key_down((/** @type {any} */ e, /** @type {Cx} */ cx) => {
          if (e.key === "escape") {
            cx.stop_propagation();
            this.close();
          }
        })
        .child(body);
    }

    // ---- launch: an agent from the + menu, with model, effort, permissions and a first prompt

    /** @param {Theme} t @returns {El} */
    launchView(t) {
      const p = props() ?? {};
      const go = () => {
        const argv = this.picker.argv();
        if (!argv || ("error" in argv && argv.error)) return;
        run("tab.new", { space: p.space, argv, focus: true });
        this.close();
      };
      return v_flex()
        .size_full()
        .p(14)
        .gap(12)
        .bg(t.popover)
        .on_key_down((/** @type {any} */ e, /** @type {Cx} */ cx) => {
          if (e.keystroke === "enter" && !e.modifiers?.shift) {
            cx.stop_propagation();
            go();
          }
        })
        .child(this.picker.render(t, "la"))
        .child(div().flex_1())
        .child(
          h_flex()
            .gap(8)
            .justify_end()
            .child(
              button(
                "la-settings",
                "Agent settings…",
                () => {
                  this.close();
                  openOverlay({ mod: "workbench", kind: "dialog", width: 880, height: 620, props: { section: "agents" } });
                },
                { kind: "ghost" },
              ),
            )
            .child(button("la-go", "Launch  ↵", () => go(), { kind: "primary" })),
        );
    }

    // ---- remove

    /** @param {RemoveProps} p @param {Cx} cx */
    initRemove(p, cx) {
      this.rm = { loss: null, busy: false, error: null };
      if (checking()) return;
      cx.spawn(async (/** @type {Cx} */ cx) => {
        this.rm.loss = await lossOf(p.path).catch(() => ({ changed: 0, unpushed: 0 }));
        cx.notify();
      });
    }

    /** The tabs with a terminal inside the worktree. @param {string} path @returns {TabInfo[]} */
    tabsIn(path) {
      const tabs = new Set(
        panes()
          .filter((x) => inside(x.cwd, path))
          .map((x) => x.tab),
      );
      return spaces().flatMap((s) => s.tabs.filter((tb) => tabs.has(tb.id)));
    }

    /** @param {Theme} t @returns {El} */
    removeView(t) {
      const p = props() ?? {},
        r = this.rm;
      const tabs = this.tabsIn(p.path),
        loss = r.loss;
      const risky = loss && (loss.changed || loss.unpushed);
      const fact = (/** @type {unknown} */ bad, /** @type {string} */ text) =>
        div()
          .text_size(TEXT.body)
          .text_color(bad ? t.blocked : t.muted)
          .child(text);
      const facts = !loss
        ? [div().text_size(TEXT.body).text_color(t.dim).child("Checking…")]
        : [
            fact(loss.changed, loss.changed ? `${loss.changed} uncommitted file${loss.changed > 1 ? "s" : ""} will be lost` : "No uncommitted changes"),
            fact(
              loss.unpushed,
              loss.unpushed ? `${loss.unpushed} commit${loss.unpushed > 1 ? "s" : ""} on no remote (kept on the branch)` : "Everything is pushed",
            ),
            fact(
              tabs.length,
              tabs.length
                ? `Open in ${tabs.length} tab${tabs.length > 1 ? "s" : ""}: ${tabs.map((tb) => tb.name).join(", ")} — they will be closed`
                : "No terminals in it",
            ),
          ];
      return v_flex()
        .size_full()
        .p(18)
        .gap(12)
        .child(
          v_flex()
            .gap(4)
            .child(div().text_size(14).font_semibold().child("Remove worktree"))
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .child(icon("git-branch", { color: t.dim }))
                .child(div().font_family(mono()).text_size(TEXT.body).child(p.branch)),
            )
            .child(div().text_size(TEXT.meta).text_color(t.dim).child(p.path)),
        )
        .child(v_flex().gap(6).children(facts))
        .child(div().text_size(TEXT.meta).text_color(t.dim).child("The branch stays."))
        .child(div().flex_1())
        .when(Boolean(r.error), (el) => el.child(div().whitespace_normal().text_size(TEXT.body).text_color(t.blocked).child(r.error)))
        .child(
          h_flex()
            .gap(8)
            .justify_end()
            .child(button("wr-cancel", "Cancel", () => this.close(), { kind: "ghost" }))
            .child(
              button("wr-go", r.busy ? "Removing…" : risky ? "Remove anyway" : "Remove", (_e, cx) => this.remove(Boolean(risky), tabs, cx), {
                kind: risky ? "danger" : "primary",
                disabled: !loss || r.busy,
              }),
            ),
        );
    }

    /** @param {boolean} force @param {TabInfo[]} tabs closed first @param {Cx} cx */
    remove(force, tabs, cx) {
      const p = props() ?? {},
        r = this.rm;
      if (r.busy) return;
      r.busy = true;
      r.error = null;
      cx.notify();
      cx.spawn(async (/** @type {Cx} */ cx) => {
        for (const tb of tabs) run("tab.close", { id: tb.id, confirmed: true });
        const saved = await loadSaved();
        const tool = methodOf(saved, saved.repos?.[p.main]?.method);
        const cmd = fill(force ? tool.forceRemove : tool.remove, {
          path: p.path,
          branch: p.branch,
          main: p.main,
          repo: p.main.split("/").at(-1),
          dir: tool.dir,
        });
        const out = await exec("sh", ["-c", cmd], { cwd: p.main }).catch((e) => ({ code: 1, stdout: "", stderr: String(e) }));
        r.busy = false;
        if (out.code === 0) this.close();
        else r.error = (out.stderr || out.stdout || `${cmd} failed`).trim();
        cx.notify();
      });
    }
  },
);
