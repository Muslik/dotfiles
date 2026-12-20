import { View, div } from "gpui-kit";
import { props, theme, checking, shared, closeOverlay, run, focused, panes } from "herdr";
import { reviewPane } from "./lib/panels/panels.js";
import { HistoryPanel } from "./history.js";
import { Handoff, Rename, menuView, owners } from "./dialogs.js";
import { InboxPanel, InboxWatch, agentsPanel, listen, ITEMS, historyClosed } from "./inbox.js";
import { Reader } from "./reader.js";
import { NotePopup } from "./note.js";
import { pictureView } from "./images.js";

// The Agents panel: past and running agent sessions (Claude Code, Codex, OpenCode, Cursor) and the Inbox of what waits
// for you. Props: none, the panel · { watch: true } the headless Inbox keeper (inbox.js) ·
// { view: "menu" | "rename" | "handoff", owner } what it opens; those reach the panel through owners ·
// { view: "reader", id } a Plannotator review in a pane of its agent's tab or a window (reader.js) · { view: "note" } its popups (note.js) · { view: "picture", path, width, height } a picture at full size.
export default class AgentHistory extends View {
  init(_props, cx) {
    const p = props() ?? {}, owner = owners.get(p.owner);
    if ((p.watch || !p.view) && !checking()) listen(cx);
    if (p.watch) this.watch = new InboxWatch(cx);
    else if (p.view === "handoff") this.dialog = owner && new Handoff(cx, owner, p.session);
    else if (p.view === "rename") this.dialog = owner && new Rename(cx, owner, p.session);
    else if (p.view === "note") this.note = new NotePopup(cx);
    else if (p.view === "picture") this.picture = p;
    else if (p.view === "reader") {
      // In a window (⤢) or as a pane in its agent's tab (openReview); the pane closes itself once the review is done.
      const item = (shared(ITEMS) ?? []).find((i) => i.id === p.id), inPane = !props()?.overlay;
      // Its own pane: the one written down for this review, else the focused one if it is a reader pane (a click in it
      // got here). Never a pane it can't name: pane.close without one would close whatever has the keyboard.
      const ownPane = () => {
        const f = focused()?.pane, focusedReader = f && panes().some((x) => x.pane === f && x.mod === "agent-history") ? f : null;
        return reviewPane(p.id, item?.tab ?? focused()?.tab) ?? focusedReader;
      };
      const done = () => { if (!inPane) return closeOverlay(props()?.overlay); const pane = ownPane(); if (pane) run("pane.close", { pane }); };
      if (item) {
        this.reader = new Reader(item, cx, { wide: !inPane, pane: inPane, onBack: done, onDone: done });
        if (!checking()) cx.timer.every(250, (cx) => {
          const pane = inPane ? reviewPane(p.id, item.tab) : null;
          if (pane && this.named !== pane) { this.named = pane; run("pane.rename", { pane, name: item.title }); }
          if (this.reader?.closed) { this.goneFor = (this.goneFor ?? 0) + 1; if (this.goneFor > 12) { this.reader.release(); this.reader = null; done(); } }
          else { this.goneFor = 0; this.reader?.tick(cx); }
        });
      }
      else this.gone = done;
    }
    else if (!p.view) {
      this.panel = new HistoryPanel(cx);
      this.inbox = new InboxPanel();
    }
  }

  close() { if (props()?.history) historyClosed(); this.note?.close(); this.panel?.close(); this.inbox?.close(); this.reader?.release(); this.watch?.close(); }

  render(cx) {
    const t = theme(), p = props() ?? {};
    if (this.watch) return div();
    // The old History window (a kept or left-over window of the whole panel): History is a popover now.
    if (p.overlay && !p.view && !p.history && !this.retired) { this.retired = true; closeOverlay(p.overlay); return div(); }
    // The History popover: a popup shrinks to its content, and the list inside only fills a height it is given.
    if (this.panel && p.history) return div().id("history-pop").w_full().h(p.height ?? 560).child(agentsPanel(t, cx, this.panel, this.inbox));
    if (this.panel) return agentsPanel(t, cx, this.panel, this.inbox);
    // Floated as a window (panels.js floatPane): presses stay in the reader, only the bar above drags the window.
    if (this.reader) return p.floating ? div().id("rd-float").size_full().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(this.reader.render(t, cx)) : this.reader.render(t, cx);
    if (this.note) return this.note.render(t, cx);
    if (this.picture) return pictureView(t, this.picture, this.size, () => closeOverlay(props()?.overlay), (size, cx) => { this.size = size; cx.notify(); });
    if (this.gone) return div().id("rd-gone").size_full().p(20).bg(t.background).text_color(t.dim).text_size(12.5).cursor_pointer()
      .on_click(() => this.gone()).child("This review is closed. Click to close.");
    if (this.dialog) return this.dialog.render(t, cx);
    return p.view === "menu" ? menuView(t, p, owners.get(p.owner)) : div();
  }
}
