import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, spaces, panes, terminals, home, run, exec, closeOverlay, window, checking } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { Scanner, address, url } from "./scan.js";
import { withKit, togglePopover, anchor } from "./lib/ui/popover.js";
import { RADIUS, TEXT, mono as monoFont, colors } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { button, copyButton, count, dot, empty, failure, iconButton, loading, panelHeader, row2 } from "./lib/ui/controls.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof colors>} Theme
 * @typedef {import("herdr").SpaceInfo} SpaceInfo
 * @typedef {import("./scan.js").Port} Port
 * @typedef {{ ports: Port[], roots: Record<string, string | null> }} Data what a scan found, as shared under KEY
 * @typedef {{ space: SpaceInfo, ports: Port[] }} Group a space and the ports of its folders
 * @typedef {{ groups: Group[], external: Port[] }} Grouped
 */

const KEY = "ports.data";
const WIDTH = 440;

/** Each local space with the folders its panes and terminals are in. */
function spaceDirs() {
  const local = spaces().filter((s) => !s.machine);
  const spaceOfTab = new Map(local.flatMap((s) => s.tabs.map((t) => [t.id, s.id])));
  /** @type {Map<string, Set<string>>} */
  const dirs = new Map(local.map((s) => [s.id, new Set(s.folder ? [s.folder] : [])]));
  for (const p of panes()) {
    const id = spaceOfTab.get(p.tab);
    if (id && p.cwd) dirs.get(id).add(p.cwd);
  }
  for (const t of terminals()) {
    const id = t.labels?.["herdr.space"];
    if (dirs.has(id) && t.cwd && !String(t.address).includes("/")) dirs.get(id).add(t.cwd);
  }
  return { local, dirs };
}

/**
 * Puts each port in the space whose checkout or folder it runs in; the rest are external.
 * @param {Port[]} ports
 * @param {Record<string, string | null>} roots
 * @returns {Grouped}
 */
function group(ports, roots) {
  const { local, dirs } = spaceDirs();
  const me = home();
  /** @type {Map<string, Group>} */
  const groups = new Map(local.map((s) => [s.id, { space: s, ports: /** @type {Port[]} */ ([]) }]));
  /** @type {Port[]} */
  const external = [];
  for (const p of ports) {
    /** @type {SpaceInfo | null} */
    let best = null;
    if (p.root)
      best =
        local.find((s) => s.active && [...dirs.get(s.id)].some((d) => roots[d] === p.root)) ??
        local.find((s) => [...dirs.get(s.id)].some((d) => roots[d] === p.root));
    if (!best && p.cwd) {
      let len = 0;
      for (const s of local)
        for (const d of dirs.get(s.id)) {
          if (d !== me && d.length > len && (p.cwd === d || p.cwd.startsWith(`${d}/`))) {
            best = s;
            len = d.length;
          }
        }
    }
    if (best) groups.get(best.id).ports.push(p);
    else external.push(p);
  }
  return { groups: [...groups.values()].filter((g) => g.ports.length), external };
}

/** @param {Scanner} scanner */
function rootsOf(scanner) {
  return Object.fromEntries(scanner.roots);
}

/** The Ports button in the bottom bar, its popover, and the same list as a dialog when opened from the palette. */
export default withKit(
  "ports",
  class Ports extends View {
    /**
     * @param {unknown} _props
     * @param {Cx} cx
     */
    init(_props, cx) {
      this.scanner = new Scanner();
      /** @type {Data | null} */
      this.data = /** @type {Data | undefined} */ (shared(KEY)) ?? null;
      /** @type {string | null} the row under the pointer */
      this.hover = null;
      /** @type {string | null} */
      this.error = null;
      /** @type {{ key: string, at: number } | null} a Stop pressed once, waiting for the second press */
      this.confirm = null;
      /** @type {boolean} */
      this.busy = false;
      /** @type {string | undefined} */
      this.sig = undefined;
      /** @type {number | undefined} */
      this.ticks = undefined;
      /** @type {boolean} */
      this.showExternal = localStorage.getItem("ports.external") === "1";
      // Opened from the palette (mod.open): a dialog that draws the list from what the bar's copy scans.
      this.dialog = Boolean(props()?.overlay);
      if (checking()) return;
      if (this.dialog) {
        if (!this.data) this.refresh(cx);
        return;
      }
      this.refresh(cx);
      cx.timer.every(4000, (cx) => {
        if (window()?.visible !== false || (this.ticks = (this.ticks ?? 0) + 1) % 5 === 0) this.refresh(cx);
      });
    }

    /** @param {Cx} cx */
    refresh(cx) {
      if (this.busy) return;
      this.busy = true;
      cx.spawn(async (cx) => {
        try {
          const { dirs } = spaceDirs();
          const ports = await this.scanner.scan([...dirs.values()].flatMap((s) => [...s]));
          this.data = { ports, roots: rootsOf(this.scanner) };
          this.error = null;
          const sig = ports.map((p) => `${p.key}@${p.root}`).join(",");
          if (sig !== this.sig) {
            this.sig = sig;
            setShared(KEY, this.data);
          }
        } catch (e) {
          this.error = String(e instanceof Error ? e.message : e);
        } finally {
          this.busy = false;
        }
        cx.notify();
      });
    }

    render() {
      const t = colors();
      if (this.dialog) this.data = /** @type {Data | undefined} */ (shared(KEY)) ?? this.data;
      const view = this.data ? group(this.data.ports, this.data.roots) : null;
      return this.dialog ? this.list(t, view) : this.button(t, view);
    }

    /**
     * @param {Theme} t
     * @param {Grouped | null} view
     * @returns {El}
     */
    button(t, view) {
      const inSpaces = view ? view.groups.reduce((n, g) => n + g.ports.length, 0) : 0;
      const other = view?.external.length ?? 0;
      return h_flex()
        .id("ports-root")
        .size_full()
        .items_center()
        .pl(2)
        .bg(t.background)
        .border_t(1)
        .border_color(t.border)
        .child(
          button(
            "ports-button",
            String(inSpaces),
            (_e, cx) => {
              cx.stop_propagation();
              this.open(view);
            },
            { kind: "ghost", size: "sm", icon: "plug", tip: view ? `Ports: ${inSpaces} in spaces · ${other} other` : "Ports", popover: "ports" },
          ),
        );
    }

    /** @param {Grouped | null} view */
    open(view) {
      const rows = view ? view.groups.reduce((n, g) => n + 38 + g.ports.length * 46, 0) + 40 + (this.showExternal ? view.external.length * 46 : 0) : 200;
      const height = Math.max(180, Math.min(600, 52 + rows + 12));
      togglePopover("ports", () => this.list(colors(), this.data ? group(this.data.ports, this.data.roots) : null), {
        width: WIDTH,
        height,
        placement: "above-end",
      });
    }

    /**
     * @param {Theme} t
     * @param {Grouped | null} view
     * @returns {El}
     */
    list(t, view) {
      const mono = monoFont();
      const inSpaces = view ? view.groups.reduce((n, g) => n + g.ports.length, 0) : 0;
      const failed = this.error
        ? failure("Couldn't scan the ports", { text: this.error, retry: (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => this.refresh(cx) })
        : null;
      return v_flex()
        .id("ports-popup")
        .size_full()
        .bg(t.popover)
        .text_color(t.foreground)
        .text_size(TEXT.body)
        .child(
          panelHeader("ports-head", {
            title: "Ports",
            icon: "plug",
            actions: [
              div()
                .text_size(TEXT.meta)
                .text_color(t.dim)
                .child(view ? `${inSpaces} in spaces · ${view.external.length} other` : "Scanning…"),
            ],
          }),
        )
        .child(
          v_flex()
            .id("ports-scroll")
            .flex_1()
            .min_h(0)
            .overflow_y_scrollbar()
            .px(6)
            .py(6)
            .when(Boolean(failed), (el) => el.child(failed))
            .when(!failed && !view, (el) => el.child(loading("Scanning ports…")))
            .when(!failed && Boolean(view) && !view.groups.length, (el) => el.child(this.empty()))
            .when(!failed, (el) => el.children(view ? view.groups.map((g) => this.section(t, mono, g)) : []))
            .when(!failed && Boolean(view?.external.length), (el) => el.child(this.externalSection(t, mono, view.external))),
        );
    }

    empty() {
      return empty({ icon: "plug", title: "No servers running in your spaces", text: "Start a dev server and it shows up here" });
    }

    /**
     * @param {Theme} t
     * @param {string} mono
     * @param {Group} g
     * @returns {El}
     */
    section(t, mono, g) {
      const s = g.space;
      return v_flex()
        .pb(4)
        .child(
          h_flex()
            .h(34)
            .px(8)
            .gap(8)
            .items_center()
            .child(dot(s.active ? "accent" : "idle", { size: 7 }))
            .child(div().min_w(0).truncate().font_semibold().child(s.name))
            .when(Boolean(s.branch) && s.branch !== s.name, (el) =>
              el.child(div().min_w(0).truncate().font_family(mono).text_size(TEXT.meta).text_color(t.dim).child(s.branch)),
            )
            .child(div().flex_1())
            .child(
              this.action(
                `go-${s.id}`,
                "folder-open",
                s.active ? "Current space" : "Go to space",
                () => {
                  run("space.select", { id: s.id });
                  closeOverlay(props()?.overlay);
                },
                undefined,
              ),
            )
            .child(count(g.ports.length)),
        )
        .children(g.ports.map((p) => this.row(t, mono, p)));
    }

    /**
     * @param {Theme} t
     * @param {string} mono
     * @param {Port[]} ports
     * @returns {El}
     */
    externalSection(t, mono, ports) {
      const open = this.showExternal;
      return v_flex()
        .mt(4)
        .pt(4)
        .border_t(1)
        .border_color(t.border)
        .child(
          h_flex()
            .id("external-toggle")
            .h(34)
            .px(8)
            .gap(8)
            .items_center()
            .rounded(RADIUS.control)
            .cursor_pointer()
            .text_color(t.muted)
            .hover((/** @type {El} */ s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
              this.showExternal = !open;
              localStorage.setItem("ports.external", this.showExternal ? "1" : "0");
              cx.notify();
            })
            .child(icon(open ? "chevron-down" : "chevron-right"))
            .child(div().child("Other processes"))
            .child(div().flex_1())
            .child(count(ports.length)),
        )
        .when(open, (el) => el.children(ports.map((p) => this.row(t, mono, p, true))));
    }

    /**
     * @param {Theme} t
     * @param {string} mono
     * @param {Port} p
     * @returns {El}
     */
    row(t, mono, p, external = false) {
      const hovered = this.hover === p.key;
      const confirming = this.confirm?.key === p.key && Date.now() - this.confirm.at < 4000;
      return (
        row2(`row-${p.key}`, {
          lead: div()
            .w(52)
            .flex_none()
            .font_family(mono)
            .font_semibold()
            .text_size(TEXT.title)
            .text_color(external ? t.muted : t.foreground)
            .child(String(p.port)),
          title: h_flex()
            .gap(6)
            .items_center()
            .min_w(0)
            .child(
              div()
                .min_w(0)
                .truncate()
                .text_color(external ? t.muted : t.foreground)
                .child(p.name),
            )
            .when(Boolean(p.via), (el) => el.child(div().flex_none().text_size(TEXT.meta).text_color(t.dim).child(p.via))),
          subtitle: div().font_family(mono).child(address(p)),
          trailing:
            hovered || confirming
              ? h_flex()
                  .gap(2)
                  .children([
                    this.action(`open-${p.key}`, "external-link", `Open ${url(p)}`, (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => cx.open_url(url(p))),
                    copyButton(`copy-${p.key}`, address(p), { tip: `Copy ${address(p)}` }),
                    confirming
                      ? button(`kill-${p.key}`, "Stop", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => this.kill(p, cx), {
                          kind: "danger",
                          size: "sm",
                          icon: "trash-2",
                        })
                      : this.action(`ask-${p.key}`, "trash-2", `Stop ${p.name} (pid ${p.pid})`, (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
                          this.confirm = { key: p.key, at: Date.now() };
                          cx.timer.after(4000, (/** @type {Cx} */ cx) => cx.notify());
                          cx.notify();
                        }),
                  ])
              : null,
        })
          .gap(12)
          .hover((/** @type {El} */ s) => s.bg(t.hover))
          // Only the actions follow the pointer; the background is the row's own hover look.
          .on_hover((/** @type {boolean} */ h, /** @type {Cx} */ cx) => {
            if (h) this.hover = p.key;
            else if (this.hover === p.key) this.hover = null;
            cx.notify();
          })
      );
    }

    /**
     * @param {string} id
     * @param {import("./lib/ui/icons.js").IconName} name
     * @param {string} label
     * @param {import("./lib/ui/controls.js").Handler} onClick
     * @param {import("./lib/ui/tokens.js").Color} [tone]
     * @returns {El}
     */
    action(id, name, label, onClick, tone) {
      return iconButton(id, name, label, onClick, { size: "sm", tone });
    }

    /**
     * @param {Port} p
     * @param {Cx} cx
     */
    kill(p, cx) {
      this.confirm = null;
      cx.spawn(async (cx) => {
        await exec("kill", ["-TERM", String(p.pid)]).catch(() => {});
        await cx.sleep(700);
        this.refresh(cx);
      });
      cx.notify();
    }
  },
);
