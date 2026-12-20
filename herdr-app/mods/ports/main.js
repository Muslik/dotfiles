import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, spaces, panes, terminals, home, run, exec, closeOverlay, window, checking } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { Scanner, address, url } from "./scan.js";
import { withKit, togglePopover, anchor } from "./lib/ui/popover.js";
import { HEIGHT, RADIUS, TEXT, mono as monoFont, colors } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { button, count, empty, iconButton } from "./lib/ui/controls.js";

const KEY = "ports.data";
const WIDTH = 440;

function spaceDirs() {
  const local = spaces().filter((s) => !s.machine);
  const spaceOfTab = new Map(local.flatMap((s) => s.tabs.map((t) => [t.id, s.id])));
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

function group(ports, roots) {
  const { local, dirs } = spaceDirs();
  const me = home();
  const groups = new Map(local.map((s) => [s.id, { space: s, ports: [] }]));
  const external = [];
  for (const p of ports) {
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

function rootsOf(scanner) {
  return Object.fromEntries(scanner.roots);
}

export default withKit(
  "ports",
  class Ports extends View {
    init(_props, cx) {
      this.scanner = new Scanner();
      this.data = shared(KEY) ?? null;
      this.hover = null;
      this.copied = null;
      this.confirm = null;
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

    refresh(cx) {
      if (this.busy) return;
      this.busy = true;
      cx.spawn(async (cx) => {
        try {
          const { dirs } = spaceDirs();
          const ports = await this.scanner.scan([...dirs.values()].flatMap((s) => [...s]));
          this.data = { ports, roots: rootsOf(this.scanner) };
          const sig = ports.map((p) => `${p.key}@${p.root}`).join(",");
          if (sig !== this.sig) {
            this.sig = sig;
            setShared(KEY, this.data);
          }
        } catch (e) {
          console.log(`ports: ${e}`);
        } finally {
          this.busy = false;
        }
        cx.notify();
      });
    }

    render() {
      const t = colors();
      if (this.dialog) this.data = shared(KEY) ?? this.data;
      const view = this.data ? group(this.data.ports, this.data.roots) : null;
      return this.dialog ? this.list(t, view) : this.button(t, view);
    }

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

    open(view) {
      const rows = view ? view.groups.reduce((n, g) => n + 38 + g.ports.length * 46, 0) + 40 + (this.showExternal ? view.external.length * 46 : 0) : 200;
      const height = Math.max(180, Math.min(600, 52 + rows + 12));
      togglePopover("ports", () => this.list(colors(), this.data ? group(this.data.ports, this.data.roots) : null), {
        width: WIDTH,
        height,
        placement: "above-end",
      });
    }

    list(t, view) {
      const mono = monoFont();
      const inSpaces = view ? view.groups.reduce((n, g) => n + g.ports.length, 0) : 0;
      return v_flex()
        .id("ports-popup")
        .size_full()
        .bg(t.popover)
        .text_color(t.foreground)
        .text_size(TEXT.body)
        .child(
          h_flex()
            .h(44)
            .flex_none()
            .px(14)
            .gap(8)
            .items_center()
            .border_b(1)
            .border_color(t.border)
            .child(div().size(HEIGHT.sm).flex().items_center().justify_center().rounded(RADIUS.control).bg(t.raised).text_color(t.accent).child(icon("plug")))
            .child(div().font_semibold().text_size(TEXT.title).child("Ports"))
            .child(div().flex_1())
            .child(
              div()
                .text_size(TEXT.meta)
                .text_color(t.dim)
                .child(view ? `${inSpaces} in spaces · ${view.external.length} other` : "Scanning…"),
            ),
        )
        .child(
          v_flex()
            .id("ports-scroll")
            .flex_1()
            .min_h(0)
            .overflow_y_scrollbar()
            .px(6)
            .py(6)
            .when(Boolean(view) && !view.groups.length, (el) => el.child(this.empty()))
            .children(view ? view.groups.map((g) => this.section(t, mono, g)) : [])
            .when(Boolean(view?.external.length), (el) => el.child(this.externalSection(t, mono, view.external))),
        );
    }

    empty() {
      return empty({ icon: "plug", title: "No servers running in your spaces", text: "Start a dev server and it shows up here" });
    }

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
            .child(
              div()
                .size(7)
                .flex_none()
                .rounded(4)
                .bg(s.active ? t.accent : t.dim),
            )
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
                (_e, cx) => {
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
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => {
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

    row(t, mono, p, external = false) {
      const hovered = this.hover === p.key;
      const confirming = this.confirm?.key === p.key && Date.now() - this.confirm.at < 4000;
      return h_flex()
        .id(`row-${p.key}`)
        .h(44)
        .px(8)
        .gap(12)
        .items_center()
        .rounded(RADIUS.menu)
        .when(hovered, (el) => el.bg(t.hover))
        .on_hover((h, cx) => {
          if (h) this.hover = p.key;
          else if (this.hover === p.key) this.hover = null;
          cx.notify();
        })
        .child(
          div()
            .w(52)
            .flex_none()
            .font_family(mono)
            .font_semibold()
            .text_size(TEXT.title)
            .text_color(external ? t.muted : t.foreground)
            .child(String(p.port)),
        )
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .gap(1)
            .child(
              h_flex()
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
            )
            .child(div().min_w(0).truncate().font_family(mono).text_size(TEXT.meta).text_color(t.dim).child(address(p))),
        )
        .when(hovered || confirming, (el) =>
          el.child(
            h_flex()
              .flex_none()
              .gap(2)
              .items_center()
              .child(this.action(`open-${p.key}`, "external-link", `Open ${url(p)}`, (_e, cx) => cx.open_url(url(p))))
              .child(
                this.action(
                  `copy-${p.key}`,
                  this.copied === p.key ? "check" : "copy",
                  `Copy ${address(p)}`,
                  (_e, cx) => {
                    cx.write_to_clipboard(address(p));
                    this.copied = p.key;
                    cx.timer.after(1500, (cx) => {
                      if (this.copied === p.key) this.copied = null;
                      cx.notify();
                    });
                    cx.notify();
                  },
                  this.copied === p.key ? t.working : undefined,
                ),
              )
              .child(
                confirming
                  ? button(`kill-${p.key}`, "Stop", (_e, cx) => this.kill(p, cx), { kind: "danger", size: "sm", icon: "trash-2" })
                  : this.action(
                      `ask-${p.key}`,
                      "trash-2",
                      `Stop ${p.name} (pid ${p.pid})`,
                      (_e, cx) => {
                        this.confirm = { key: p.key, at: Date.now() };
                        cx.timer.after(4000, (cx) => cx.notify());
                        cx.notify();
                      },
                      undefined,
                    ),
              ),
          ),
        );
    }

    action(id, name, label, onClick, tone) {
      return iconButton(id, name, label, onClick, { size: "sm", tone });
    }

    kill(p, cx) {
      this.confirm = null;
      cx.spawn(async (cx) => {
        await exec("kill", ["-TERM", String(p.pid)]).catch(() => null);
        await cx.sleep(700);
        this.refresh(cx);
      });
      cx.notify();
    }
  },
);
