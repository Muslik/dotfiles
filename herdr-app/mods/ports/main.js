import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, theme, settings, spaces, panes, terminals, home, run, exec, shared, setShared, closeOverlay, window, checking } from "herdr";
import { Scanner, address, url } from "./scan.js";
import { toggleOverlay, overlayClosed } from "./lib/ui/toggle.js";

const KEY = "ports.data";
const WIDTH = 440;
const icon = (name) => `mods/ports/icons/${name}.svg`;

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
    if (p.root) best = local.find((s) => s.active && [...dirs.get(s.id)].some((d) => roots[d] === p.root))
      ?? local.find((s) => [...dirs.get(s.id)].some((d) => roots[d] === p.root));
    if (!best && p.cwd) {
      let len = 0;
      for (const s of local) for (const d of dirs.get(s.id)) {
        if (d !== me && d.length > len && (p.cwd === d || p.cwd.startsWith(`${d}/`))) { best = s; len = d.length; }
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

export default class Ports extends View {
  init(_props, cx) {
    this.popup = props()?.view === "popup" || Boolean(props()?.overlay);
    this.scanner = new Scanner();
    this.data = shared(KEY) ?? null;
    this.hover = null;
    this.copied = null;
    this.confirm = null;
    this.showExternal = localStorage.getItem("ports.external") === "1";
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(this.popup ? 2000 : 4000, (cx) => {
      if (this.popup || window()?.visible !== false || (this.ticks = (this.ticks ?? 0) + 1) % 5 === 0) this.refresh(cx);
    });
  }

  async close() {
    if (this.popup) overlayClosed("ports");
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
        if (!this.popup && sig !== this.sig) {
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
    const t = theme();
    const view = this.data ? group(this.data.ports, this.data.roots) : null;
    return this.popup ? this.list(t, view) : this.button(t, view);
  }

  button(t, view) {
    const inSpaces = view ? view.groups.reduce((n, g) => n + g.ports.length, 0) : 0;
    const other = view?.external.length ?? 0;
    return h_flex().id("ports-root").size_full().items_center().pl(2).bg(t.background).border_t(1).border_color(t.border)
      .child(h_flex().id("ports-button").h(20).px(6).gap(5).items_center().rounded(5).cursor_pointer()
        .text_size(11.5).text_color(inSpaces ? t.muted : t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(view ? `Ports: ${inSpaces} in spaces · ${other} other` : "Ports")
        .on_mouse_down("left", (e, cx) => { this.anchor = e.bounds ?? null; cx.stop_propagation(); })
        .on_click((_e, cx) => { cx.stop_propagation(); this.open(view); })
        .child(svg(icon("plug")).size(13))
        .child(div().font_family(settings().font ?? "JetBrains Mono").child(String(inSpaces))));
  }

  open(view) {
    const rows = view ? view.groups.reduce((n, g) => n + 38 + g.ports.length * 46, 0) + 40 + (this.showExternal ? view.external.length * 46 : 0) : 200;
    const height = Math.max(180, Math.min(600, 52 + rows + 12));
    const a = this.anchor;
    const at = a ? { x: Math.max(8, a.x + a.width - WIDTH + 6), y: Math.max(8, a.y + a.height / 2 - 13 - height - 4) } : "pointer";
    toggleOverlay("ports", { mod: "ports", kind: "popup", width: WIDTH, height, at, props: { view: "popup", height } });
  }

  list(t, view) {
    const mono = settings().font ?? "JetBrains Mono";
    const inSpaces = view ? view.groups.reduce((n, g) => n + g.ports.length, 0) : 0;
    return v_flex().id("ports-popup").w_full().when(Boolean(props()?.height), (el) => el.h(props().height)).when(!props()?.height, (el) => el.size_full()).bg(t.popover).text_color(t.foreground).text_size(12.5)
      .child(h_flex().h(44).flex_none().px(14).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().size(24).flex().items_center().justify_center().rounded(6).bg(t.raised).text_color(t.accent).child(svg(icon("plug")).size(13)))
        .child(div().font_semibold().text_size(13).child("Ports"))
        .child(div().flex_1())
        .child(div().text_size(11).text_color(t.dim).child(view ? `${inSpaces} in spaces · ${view.external.length} other` : "Scanning…")))
      .child(v_flex().id("ports-scroll").flex_1().min_h(0).overflow_y_scrollbar().px(6).py(6)
        .when(Boolean(view) && !view.groups.length, (el) => el.child(this.empty(t)))
        .children(view ? view.groups.map((g) => this.section(t, mono, g)) : [])
        .when(Boolean(view?.external.length), (el) => el.child(this.externalSection(t, mono, view.external))));
  }

  empty(t) {
    return v_flex().py(22).gap(6).items_center().text_color(t.dim)
      .child(svg(icon("plug")).size(20))
      .child(div().text_size(12.5).text_color(t.muted).child("No servers running in your spaces"))
      .child(div().text_size(11).child("Start a dev server and it shows up here"));
  }

  section(t, mono, g) {
    const s = g.space;
    return v_flex().pb(4)
      .child(h_flex().h(34).px(8).gap(8).items_center()
        .child(div().size(7).flex_none().rounded(4).bg(s.active ? t.accent : t.dim))
        .child(div().min_w(0).truncate().font_semibold().child(s.name))
        .when(Boolean(s.branch) && s.branch !== s.name, (el) => el.child(div().min_w(0).truncate().font_family(mono).text_size(11).text_color(t.dim).child(s.branch)))
        .child(div().flex_1())
        .child(this.action(t, `go-${s.id}`, "folder-open", s.active ? "Current space" : "Go to space", (_e, cx) => {
          run("space.select", { id: s.id });
          closeOverlay(props()?.overlay);
        }))
        .child(div().min_w(18).h(18).px(5).flex().items_center().justify_center().rounded(9).bg(t.raised)
          .text_size(10.5).text_color(t.muted).font_family(mono).child(String(g.ports.length))))
      .children(g.ports.map((p) => this.row(t, mono, p)));
  }

  externalSection(t, mono, ports) {
    const open = this.showExternal;
    return v_flex().mt(4).pt(4).border_t(1).border_color(t.border)
      .child(h_flex().id("external-toggle").h(34).px(8).gap(8).items_center().rounded(7).cursor_pointer().text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          this.showExternal = !open;
          localStorage.setItem("ports.external", this.showExternal ? "1" : "0");
          cx.notify();
        })
        .child(svg(icon(open ? "chevron-down" : "chevron-right")).size(13))
        .child(div().child("Other processes"))
        .child(div().flex_1())
        .child(div().text_size(11).font_family(mono).text_color(t.dim).child(String(ports.length))))
      .when(open, (el) => el.children(ports.map((p) => this.row(t, mono, p, true))));
  }

  row(t, mono, p, external = false) {
    const hovered = this.hover === p.key;
    const confirming = this.confirm?.key === p.key && Date.now() - this.confirm.at < 4000;
    return h_flex().id(`row-${p.key}`).h(44).px(8).gap(12).items_center().rounded(8)
      .when(hovered, (el) => el.bg(t.hover))
      .on_hover((h, cx) => {
        if (h) this.hover = p.key;
        else if (this.hover === p.key) this.hover = null;
        cx.notify();
      })
      .child(div().w(52).flex_none().font_family(mono).font_semibold().text_size(13)
        .text_color(external ? t.muted : t.foreground).child(String(p.port)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(h_flex().gap(6).items_center().min_w(0)
          .child(div().min_w(0).truncate().text_color(external ? t.muted : t.foreground).child(p.name))
          .when(Boolean(p.via), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(p.via))))
        .child(div().min_w(0).truncate().font_family(mono).text_size(11).text_color(t.dim).child(address(p))))
      .when(hovered || confirming, (el) => el.child(h_flex().flex_none().gap(2).items_center()
        .child(this.action(t, `open-${p.key}`, "external-link", `Open ${url(p)}`, (_e, cx) => cx.open_url(url(p))))
        .child(this.action(t, `copy-${p.key}`, this.copied === p.key ? "check" : "copy", `Copy ${address(p)}`, (_e, cx) => {
          cx.write_to_clipboard(address(p));
          this.copied = p.key;
          cx.timer.after(1500, (cx) => { if (this.copied === p.key) this.copied = null; cx.notify(); });
          cx.notify();
        }, this.copied === p.key ? t.working ?? t.accent : null))
        .child(confirming
          ? h_flex().id(`kill-${p.key}`).h(24).px(8).gap(5).items_center().rounded(6).cursor_pointer()
            .bg(t.ansi1).text_color(t.background).text_size(11).font_medium()
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => this.kill(p, cx))
            .child(svg(icon("trash")).size(12)).child("Stop")
          : this.action(t, `ask-${p.key}`, "trash", `Stop ${p.name} (pid ${p.pid})`, (_e, cx) => {
            this.confirm = { key: p.key, at: Date.now() };
            cx.timer.after(4000, (cx) => cx.notify());
            cx.notify();
          }, null, t.ansi1))));
  }

  action(t, id, name, label, onClick, tone = null, hoverTone = null) {
    return div().id(id).size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(tone ?? t.muted).hover((s) => s.bg(t.raised).text_color(hoverTone ?? t.foreground))
      .tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
      .child(svg(icon(name)).size(13));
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
}
