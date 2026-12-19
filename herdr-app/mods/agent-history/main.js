import { View, div } from "gpui-kit";
import { props, theme } from "herdr";
import { HistoryPanel } from "./history.js";
import { Handoff, Rename, menuView, owners } from "./dialogs.js";

// Past and running agent sessions (Claude Code, Codex, OpenCode, Cursor). Props: none, the panel (a tab of the sidebar) ·
// { view: "menu" | "rename" | "handoff", owner } what it opens; those reach the panel through owners.
export default class AgentHistory extends View {
  init(_props, cx) {
    const p = props() ?? {}, owner = owners.get(p.owner);
    if (p.view === "handoff") this.dialog = owner && new Handoff(cx, owner, p.session);
    else if (p.view === "rename") this.dialog = owner && new Rename(cx, owner, p.session);
    else if (!p.view) this.panel = new HistoryPanel(cx);
  }

  close() { this.panel?.close(); }

  render(cx) {
    const t = theme(), p = props() ?? {};
    if (this.panel) return this.panel.render(t, cx);
    if (this.dialog) return this.dialog.render(t, cx);
    return p.view === "menu" ? menuView(t, p, owners.get(p.owner)) : div();
  }
}
