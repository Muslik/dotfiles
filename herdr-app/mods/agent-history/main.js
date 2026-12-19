import { View, div } from "gpui-kit";
import { props, theme, checking } from "herdr";
import { HistoryPanel } from "./history.js";
import { Handoff, Rename, menuView, owners } from "./dialogs.js";
import { InboxPanel, InboxWatch, agentsPanel, listen } from "./inbox.js";

// The Agents panel: past and running agent sessions (Claude Code, Codex, OpenCode, Cursor) and the Inbox of what waits
// for you. Props: none, the panel · { watch: true } the headless Inbox keeper (inbox.js) ·
// { view: "menu" | "rename" | "handoff", owner } what it opens; those reach the panel through owners.
export default class AgentHistory extends View {
  init(_props, cx) {
    const p = props() ?? {}, owner = owners.get(p.owner);
    if ((p.watch || !p.view) && !checking()) listen(cx);
    if (p.watch) this.watch = new InboxWatch(cx);
    else if (p.view === "handoff") this.dialog = owner && new Handoff(cx, owner, p.session);
    else if (p.view === "rename") this.dialog = owner && new Rename(cx, owner, p.session);
    else if (!p.view) { this.panel = new HistoryPanel(cx); this.inbox = new InboxPanel(); }
  }

  close() { this.panel?.close(); this.inbox?.close(); this.watch?.close(); }

  render(cx) {
    const t = theme(), p = props() ?? {};
    if (this.watch) return div();
    if (this.panel) return agentsPanel(t, cx, this.panel, this.inbox);
    if (this.dialog) return this.dialog.render(t, cx);
    return p.view === "menu" ? menuView(t, p, owners.get(p.owner)) : div();
  }
}
