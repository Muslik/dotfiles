import { View, div } from "gpui-kit";
import { props, checking, closeOverlay, run, focused, panes } from "herdr";
import { shared } from "./lib/config/state.js";
import { reviewPane } from "./lib/panels/panels.js";
import { HistoryPanel } from "./history.js";
import { InboxPanel, InboxWatch, agentsPanel, listen, ITEMS } from "./inbox.js";
import { Reader } from "./reader.js";
import { pictureView } from "./images.js";
import { withKit } from "./lib/ui/popover.js";
import { TEXT, colors } from "./lib/ui/tokens.js";

// The Agents panel: past and running agent sessions (Claude Code, Codex, OpenCode, Cursor) and the Inbox of what waits
// for you. Props: none, the panel · { watch: true } the headless Inbox keeper (inbox.js) ·
// { view: "reader", id } a Plannotator review in a pane of its agent's tab or a window (reader.js) · { view: "picture", path, width, height } a picture at full size.
// Its menus, popovers and dialogs (History, Rename, Hand off, the reader's notes) are the kit's.
/**
 * @typedef {{ watch?: boolean, view?: "reader" | "picture", id?: string, overlay?: string, floating?: boolean,
 *   path?: string, width?: number, height?: number, alt?: string }} Props
 *   a reader: id (the review) · a picture: path, width, height, alt · overlay: set when opened as a window · floating: a floated pane
 */
/** The Agents panel, the headless Inbox keeper, a review reader or a picture, as its props say. */
export default withKit(
  "agent-history",
  class AgentHistory extends View {
    /** @param {unknown} _props @param {any} cx */
    init(_props, cx) {
      /** @type {Props} */
      const p = props() ?? {};
      /** @type {InboxWatch | null} */
      this.watch = null;
      /** @type {import("./images.js").Picture & { alt?: string } | null} */
      this.picture = null;
      /** @type {Reader | null} */
      this.reader = null;
      /** The pane the reader named. @type {string | null} */
      this.named = null;
      this.goneFor = 0;
      /** Closes a reader whose review is gone. @type {(() => void) | null} */
      this.gone = null;
      /** @type {HistoryPanel | null} */
      this.panel = null;
      /** @type {InboxPanel | null} */
      this.inbox = null;
      this.retired = false;
      /** @type {{ width: number, height: number } | undefined} */
      this.size = undefined;
      if ((p.watch || !p.view) && !checking()) listen(cx);
      if (p.watch) this.watch = new InboxWatch(cx);
      else if (p.view === "picture") this.picture = /** @type {import("./images.js").Picture & { alt?: string }} */ (p);
      else if (p.view === "reader") {
        // In a window (⤢) or as a pane in its agent's tab (openReview); the pane closes itself once the review is done.
        const item = /** @type {import("./inbox.js").Item[]} */ (shared(ITEMS) ?? []).find((i) => i.id === p.id),
          inPane = !props()?.overlay;
        // Its own pane: the one written down for this review, else the focused one if it is a reader pane (a click in it
        // got here). Never a pane it can't name: pane.close without one would close whatever has the keyboard.
        const ownPane = () => {
          const f = focused()?.pane,
            focusedReader = f && panes().some((x) => x.pane === f && x.mod === "agent-history") ? f : null;
          return reviewPane(p.id, item?.tab ?? focused()?.tab) ?? focusedReader;
        };
        const done = () => {
          if (!inPane) return closeOverlay(props()?.overlay);
          const pane = ownPane();
          if (pane) run("pane.close", { pane });
        };
        if (item) {
          this.reader = new Reader(item, cx, { wide: !inPane, pane: inPane, onBack: done, onDone: done });
          if (!checking())
            cx.timer.every(250, (/** @type {any} */ cx) => {
              const pane = inPane ? reviewPane(p.id, item.tab) : null;
              if (pane && this.named !== pane) {
                this.named = pane;
                run("pane.rename", { pane, name: item.title });
              }
              if (this.reader?.closed) {
                this.goneFor = (this.goneFor ?? 0) + 1;
                if (this.goneFor > 12) {
                  this.reader.release();
                  this.reader = null;
                  done();
                }
              } else {
                this.goneFor = 0;
                this.reader?.tick(cx);
              }
            });
        } else this.gone = done;
      } else if (!p.view) {
        this.panel = new HistoryPanel(cx);
        this.inbox = new InboxPanel();
      }
    }

    close() {
      this.panel?.close();
      this.inbox?.close();
      this.reader?.release();
      this.watch?.close();
    }

    /** @param {any} cx */
    render(cx) {
      const t = colors(),
        p = props() ?? {};
      if (this.watch) return div();
      // The old History window (a kept or left-over window of the whole panel): History is a popover now.
      if (p.overlay && !p.view && !this.retired) {
        this.retired = true;
        closeOverlay(p.overlay);
        return div();
      }
      if (this.panel) return agentsPanel(t, cx, this.panel, this.inbox);
      // Floated as a window (panels.js floatPane): presses stay in the reader, only the bar above drags the window.
      if (this.reader)
        return p.floating
          ? div()
              .id("rd-float")
              .size_full()
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .child(this.reader.render(t, cx))
          : this.reader.render(t, cx);
      if (this.picture)
        return pictureView(
          t,
          this.picture,
          this.size,
          () => closeOverlay(props()?.overlay),
          (size, /** @type {any} */ cx) => {
            this.size = size;
            cx.notify();
          },
        );
      if (this.gone)
        return div()
          .id("rd-gone")
          .size_full()
          .p(20)
          .bg(t.background)
          .text_color(t.dim)
          .text_size(TEXT.body)
          .cursor_pointer()
          .on_click(() => this.gone())
          .child("This review is closed. Click to close.");
      return div();
    }
  },
);
