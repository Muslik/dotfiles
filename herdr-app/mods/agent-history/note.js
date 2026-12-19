import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, TextView } from "gpui-base";
import { exec, shared, setShared, props, closeOverlay, openOverlay, home } from "herdr";
import * as fs from "fs/promises";

// The note popup under the pointer, as in Plannotator: the reader puts what was selected in shared "reader.ask" and
// opens this as a popup there. Comment: a field and Save. Markup: a small menu first (Comment, Delete, Label, Ask AI,
// Copy). Label: Plannotator's quick labels. Ask AI: a question about the selection to the review server's AI (its
// default, "Ask this session", is the agent itself); the answer can become the comment. A note is saved straight
// into the review's drafts (shared "inbox.drafts").

export const ASK = "reader.ask", DRAFTS = "inbox.drafts";
const ICONS = "mods/agent-history/icons";
const SIZE = { comment: [440, 214], markup: [470, 52], label: [300, 404], ask: [480, 440] };

// Plannotator's quick labels: the person's own from ~/.plannotator/config.json, else its defaults.
const FALLBACK = [["❓", "Clarify this"], ["🔍", "Verify this"], ["🔬", "Give me an example"], ["🔄", "Consider alternatives"], ["🚫", "Out of scope"], ["🧪", "Needs tests"], ["👍", "Looks good"]]
  .map(([emoji, text]) => ({ emoji, text }));
let labelsCache = null;
export async function quickLabels() {
  if (labelsCache) return labelsCache;
  const config = await fs.readFile(`${home()}/.plannotator/config.json`, "utf8").then(JSON.parse).catch(() => ({}));
  if (Array.isArray(config.quickLabels) && config.quickLabels.length) return (labelsCache = config.quickLabels);
  const src = await fs.readFile(`${home()}/.claude/plugins/marketplaces/plannotator/packages/ui/utils/quickLabels.ts`, "utf8").catch(() => "");
  const list = src.slice(src.indexOf("DEFAULT_QUICK_LABELS")).split("\n").map((l) => l.match(/emoji:\s*'([^']+)',\s*text:\s*'([^']+)'.*?(?:tip:\s*'((?:[^'\\]|\\.)*)')?\s*}/)).filter(Boolean)
    .map(([, emoji, text, tip]) => ({ emoji, text, ...(tip ? { tip } : {}) }));
  return (labelsCache = list.length ? list : FALLBACK);
}

export function addNote(review, note) {
  const all = { ...(shared(DRAFTS) ?? {}) };
  all[review] = [...(all[review] ?? []), note];
  setShared(DRAFTS, all);
}

// Open the popup for a selection { review, text, range } at a window point; mode picks what it shows.
export function openNote(ask, at, mode) {
  setShared(ASK, { ...ask, mode, at, when: Date.now() });
  const [width, height] = SIZE[mode];
  openOverlay({ kind: "popup", mod: "agent-history", props: { view: "note" }, at, width, height });
}

// Plannotator's own prompt for a question about selected text (useAIChat's buildDefaultPrompt).
const promptFor = (a, question) => `Re: selected text${a.source ? `\nSource: ${a.source}` : ""}\n\nSelected text:\n\`\`\`\n${a.text}\n\`\`\`\n\n${question}`;

// One question to the review server's AI, in one AI session per review (shared "reader.ai"), the query's event stream
// read to its end. Resolves the answer's text; throws with the server's own words.
const SESSIONS = "reader.ai";
const errorOf = (body, status) => { try { return JSON.parse(body).error ?? `HTTP ${status}`; } catch { return body.trim().slice(0, 200) || `HTTP ${status}`; } };
async function askAI(a, question) {
  const api = (path) => `http://127.0.0.1:${a.port}${path}`, post = (path, body) => fetch(api(path), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const caps = await fetch(api("/api/ai/capabilities")).then((r) => r.ok ? r.json() : null).catch(() => null);
  if (!caps?.available) throw new Error("Plannotator's AI isn't available for this review");
  const session = async () => {
    const plan = await fetch(api("/api/plan"));
    if (!plan.ok) throw new Error(`The review answered ${plan.status}`);
    const doc = await plan.json();
    const context = a.mode === "plan" ? { mode: "plan-review", plan: { plan: doc.plan } } : { mode: "annotate", annotate: { content: doc.plan, filePath: a.target ?? "" } };
    const made = await post("/api/ai/session", { context, ...(caps.defaultProvider ? { providerId: caps.defaultProvider } : {}) });
    const body = await made.text();
    const id = made.ok ? (() => { try { return JSON.parse(body).sessionId; } catch { return null; } })() : null;
    if (!id) throw new Error(`AI session: ${errorOf(body, made.status)}`);
    setShared(SESSIONS, { ...(shared(SESSIONS) ?? {}), [a.review]: id });
    return id;
  };
  let id = (shared(SESSIONS) ?? {})[a.review] ?? await session();
  let res = await post("/api/ai/query", { sessionId: id, prompt: promptFor(a, question) });
  if (res.status === 404) { id = await session(); res = await post("/api/ai/query", { sessionId: id, prompt: promptFor(a, question) }); }
  const body = await res.text();
  if (!res.ok) throw new Error(errorOf(body, res.status));
  let text = "", error = null;
  for (const line of body.split("\n")) {
    if (!line.startsWith("data: ")) continue;
    const m = (() => { try { return JSON.parse(line.slice(6)); } catch { return null; } })();
    if (m?.type === "text_delta") text += m.delta ?? m.text ?? "";
    else if (m?.type === "text" && typeof m.text === "string") text = m.text;
    else if (m?.type === "error") error = m.error ?? m.message ?? "AI error";
  }
  if (error && !text) throw new Error(error);
  return error ? `${text.trim()}\n\n_(cut short: ${error})_` : text.trim();
}

export class NotePopup {
  constructor(cx) {
    this.ask = shared(ASK);
    this.labels = null;
    if (this.ask?.mode === "comment") {
      this.state = TextareaState.new({ placeholder: "Add a comment…" });
      this.state.set_auto_grow(3, 8);
      this.state.on("submit", (_e, cx) => this.save(cx));
      this.state.focus();
    }
    if (this.ask?.mode === "ask") {
      this.state = TextareaState.new({ placeholder: "Ask about this…  ⌘↵ asks" });
      this.state.set_auto_grow(2, 4);
      if (this.ask.question) this.state.set_value(this.ask.question);
      this.state.on("submit", (_e, cx) => this.query(cx));
      this.state.focus();
    }
    if (this.ask?.mode === "label") cx.spawn(async (cx) => { this.labels = await quickLabels(); cx.notify(); });
  }

  close() { this.gone = true; this.state?.release(); this.state = null; }
  done() { closeOverlay(props()?.overlay); }
  note(extra) { const a = this.ask; return { originalText: a.text, source: a.src, start: a.range.start, end: a.range.end, ...extra }; }

  save() {
    const text = this.state?.value().trim();
    if (!text) return;
    addNote(this.ask.review, this.note({ type: "COMMENT", text }));
    this.done();
  }

  // Markup's menu leads to another popup at the same spot; what was typed goes along as the question.
  switchTo(mode) { const question = this.state?.value().trim(); this.done(); openNote({ ...this.ask, question }, this.ask.at, mode); }

  query(cx) {
    const question = this.state?.value().trim();
    if (!question || this.asking) return;
    this.asking = true;
    this.answer = null;
    this.error = null;
    cx.notify();
    const q = this.q = (this.q ?? 0) + 1;
    cx.spawn(async (cx) => { await cx.sleep(180000); if (this.q === q && this.asking) { this.asking = false; this.error = "No answer in 3 minutes. Ask again, or ask in the browser."; cx.notify(); } });
    cx.spawn(async (cx) => {
      let answer = null, error = null;
      try { answer = await askAI(this.ask, question); } catch (e) { error = String(e?.message ?? e); }
      if (this.gone || this.q !== q || !this.asking) return;
      Object.assign(this, { answer, error, asking: false });
      cx.notify();
    });
  }

  item(t, id, icon, text, onClick) {
    return h_flex().id(id).h(36).px(10).gap(7).flex_none().items_center().rounded(7).cursor_pointer().text_size(13).text_color(t.foreground)
      .hover((s) => s.bg(t.hover)).on_click(onClick)
      .when(Boolean(icon), (el) => el.child(svg(`${ICONS}/${icon}.svg`).size(15).flex_none().text_color(t.muted))).child(text);
  }

  render(t, _cx) {
    const a = this.ask;
    if (!a?.range) return div();
    const shell = v_flex().id("note").size_full().bg(t.popover ?? t.raised).text_color(t.foreground).font_family("Geist");
    if (a.mode === "markup") return shell.child(h_flex().p(4).gap(2).items_center()
      .child(this.item(t, "nt-comment", "comment", "Comment", () => this.switchTo("comment")))
      .child(this.item(t, "nt-delete", "redline", "Delete", () => { addNote(a.review, this.note({ type: "DELETION" })); this.done(); }))
      .child(this.item(t, "nt-label", "label", "Label", () => this.switchTo("label")))
      .child(this.item(t, "nt-ai", "sparkles", "Ask AI", () => this.switchTo("ask")))
      .child(this.item(t, "nt-copy", "copy", "Copy", () => { exec("sh", ["-c", "printf %s \"$1\" | pbcopy", "sh", a.text]).catch(() => null); this.done(); })));
    if (a.mode === "label") return shell.p(4).gap(1).id("nt-labels").overflow_y_scroll()
      .children((this.labels ?? []).map((l, i) => this.item(t, `nt-l-${i}`, null, `${l.emoji}  ${l.text}`, () => {
        addNote(a.review, this.note({ type: "COMMENT", text: `${l.emoji} ${l.text}`, isQuickLabel: true, ...(l.tip ? { quickLabelTip: l.tip } : {}) }));
        this.done();
      })));
    const head = h_flex().flex_none().h(40).pl(12).pr(4).gap(6).items_center().border_b(1).border_color(t.border)
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(`“${a.text.replace(/\s+/g, " ").trim()}”`))
      .child(h_flex().id("nt-x").w(30).h(30).justify_center().items_center().rounded(7).cursor_pointer().text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.done()).child(svg(`${ICONS}/close.svg`).size(15)));
    const button = (id, text, primary, onClick) => h_flex().id(id).h(30).px(12).items_center().rounded(7).cursor_pointer().text_size(13).font_medium()
      .when(primary, (el) => el.bg(t.accent).text_color(t.accent_foreground)).when(!primary, (el) => el.border_1().border_color(t.input).text_color(t.foreground))
      .hover((s) => s.opacity(0.88)).on_click(onClick).child(text);
    if (a.mode === "ask") return shell.child(head)
      .child(div().id("nt-field").flex_none().m(10).mb(0).px(10).py(8).rounded(8).border_1().border_color(t.accent).bg(t.background).cursor_text()
        .child(Textarea.new(this.state).w_full().text_size(13.5).text_color(t.foreground)))
      .child(div().flex_1().min_h(0).m(10).relative().child(div().id("nt-answer").absolute().inset_0().overflow_y_scroll().px(2).text_size(13.5)
        .child(this.asking ? div().text_color(t.dim).child("Thinking…")
          : this.error ? div().whitespace_normal().text_color(t.blocked).child(this.error)
          : this.answer ? TextView.markdown("nt-answer-md", this.answer).selectable(true)
          : div().whitespace_normal().text_color(t.dim).child("The question goes to this review's AI — by default the agent that wrote it."))))
      .child(h_flex().flex_none().px(10).pb(10).gap(8).items_center().justify_end()
        .child(div().flex_1())
        .when(Boolean(this.answer), (el) => el.child(button("nt-use", "Use as comment", false, () => { addNote(a.review, this.note({ type: "COMMENT", text: this.answer })); this.done(); })))
        .child(button("nt-ask", this.asking ? "Asking…" : "Ask", true, (_e, cx) => this.query(cx))));
    return shell
      .child(h_flex().flex_none().h(40).pl(12).pr(4).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.muted).child(`“${a.text.replace(/\s+/g, " ").trim()}”`))
        .child(h_flex().id("nt-x").w(30).h(30).justify_center().items_center().rounded(7).cursor_pointer().text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.done()).child(svg(`${ICONS}/close.svg`).size(15))))
      .child(div().id("nt-field").flex_1().m(10).px(10).py(8).rounded(8).border_1().border_color(t.accent).bg(t.background).cursor_text()
        .child(Textarea.new(this.state).w_full().text_size(13.5).text_color(t.foreground)))
      .child(h_flex().flex_none().px(10).pb(10).gap(8).items_center().justify_end()
        .child(div().flex_1().text_size(11.5).text_color(t.dim).child("⌘↵ saves"))
        .child(h_flex().id("nt-to-ai").h(30).px(8).gap(5).items_center().rounded(7).cursor_pointer().text_size(13).text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click(() => this.switchTo("ask"))
          .child(svg(`${ICONS}/sparkles.svg`).size(14)).child("Ask AI"))
        .child(h_flex().id("nt-save").h(30).px(14).items_center().rounded(7).cursor_pointer().bg(t.accent).text_color(t.accent_foreground).text_size(13).font_medium()
          .hover((s) => s.opacity(0.88)).on_click((_e, cx) => this.save(cx)).child("Save")));
  }
}
