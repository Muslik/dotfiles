import { div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { settings, run, agents, focused, checking, watchFolder, exec, appHome } from "herdr";
import { DiffReview, fileTree, hash, IMAGE } from "./lib/review/review-core.js";
import { checkoutOf, keyOf } from "./lib/worktrees/worktrees-git.js";
import { readJson, updateJson } from "./lib/config/store.js";
import { AgentPicker } from "./lib/agents/agent-picker.js";
import { worktreeTree, exists, revisions, changedFiles, fileDiff, wholeDiff, fileText, around, mapLine, revertFile, imageFile } from "./local-git.js";
import { codeReviewFor, answerCodeReview } from "./lib/clients/plannotator.js";
import {
  BUSY,
  message,
  lastReviewBlock,
  parseReview,
  readScreen,
  projectRules,
  pastSessions,
  reviewPrompt,
  runReviewer,
  askPrompt,
  runAsk,
} from "./agent-link.js";
import { agentsIn, appOf, send, takesMessages } from "./lib/agents/providers.js";
import { gitSource } from "./lib/panels/panels.js";
import { revertHunk, stagedCount } from "./lib/clients/git.js";
import { plural } from "./lib/git-ui/widgets.js";
import {
  button,
  checkbox,
  count,
  empty,
  iconButton,
  loading,
  pill,
  row as kitRow,
  section,
  segments,
  tag,
  textarea,
  textareaState,
} from "./lib/ui/controls.js";
import { HEIGHT, ICON, RADIUS, TEXT, mono, tint, colors } from "./lib/ui/tokens.js";
import { popoverOpen, togglePopover } from "./lib/ui/popover.js";
import { openMenu } from "./lib/ui/menu.js";
import { backToChanges, commitSide, composeArea, conflictSide, diffBox, gitBar, gitError, historyBar } from "./git-block.js";
import { icon } from "./lib/ui/icons.js";

// The review of a worktree's local changes, for the coding agent working in it: comments on diff lines
// pile up as drafts and go to the agent in one message; its REVIEW: line comes back under each comment.
// Everything (drafts, sent comments, snapshots, viewed files) is kept per worktree in
// data/reviews/<hash>-<folder>.json, so a review goes on where it was left. In the Changes pane `git` is the pane's
// GitPanel: staging in the tree, History and the GIT block under it (git-block.js); nothing above goes to git.

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof colors>} Theme
 * @typedef {import("./lib/review/review-core.js").DiffLine} DiffLine
 * @typedef {import("./lib/review/review-core.js").Hunk} Hunk
 * @typedef {import("./lib/review/review-core.js").Thread} Thread
 * @typedef {import("./lib/review/review-core.js").Diff<import("./lib/clients/git.js").Hunk>} Diff a local diff is git's (fileDiff):
 *   its hunks carry their own patch
 * @typedef {import("./lib/review/review-core.js").TreeRow<LocalFile>} TreeRow
 * @typedef {import("./lib/git-ui/panel.js").GitPanel} GitPanel
 * @typedef {import("./lib/clients/git.js").StatusFile} StatusFile
 * @typedef {import("./lib/config/state.js").InboxItem} Gate the code review an agent waits for
 * @typedef {import("./local-git.js").LocalFile} LocalFile
 * @typedef {import("./local-git.js").Revisions} Revisions
 * @typedef {import("./agent-link.js").Reply} Reply
 * @typedef {import("./agent-link.js").Suggestion} Suggestion
 * @typedef {ReturnType<typeof agentsIn>[number]} Agent
 * @typedef {ReturnType<typeof textareaState>} TextareaState
 * @typedef {"uncommitted" | "since" | "branch"} ScopeId what the review compares the working tree with
 * @typedef {{ from: string | null, files: LocalFile[] | null }} Scope from: the tree or commit compared with (null: none, files null)
 * @typedef {{ path: string | null, line: number | null, oldLine: number | null, snippet: string | null }} Anchor
 *   where a comment is: its new-side line, the old line of a removed one, the code around it (null path: general)
 * @typedef {{ id: string, question: string, state: "asking" | "done", at: number, who?: string, answer?: string, error?: string }} Question
 *   a question of an Ask and the reviewer's answer
 * @typedef {Anchor & { id: string, n: number | null, status: "draft" | "sent" | "asked" | "resolved", kind: "fix" | "ask", text: string,
 *   parent: number | null, created: number, sends: number, reply: (Reply & { at: number }) | null, ai?: Question[], sentAt?: number,
 *   snapshot?: string, terminal?: string | null, hash?: number | null }} Comment
 *   a comment for the agent; n: its number once sent; snapshot / hash: the tree sent against and the code around its line then
 * @typedef {Suggestion & { id: string }} StoredSuggestion
 * @typedef {{ terminal: string | null, before?: string | null, known?: string[], quiet?: boolean }} HandedOver
 *   who answers: the agent's terminal (null: just started, the one not in `known`) and its REVIEW: block before sending
 * @typedef {HandedOver & { at: number }} ReplyWatch
 * @typedef {{ root: string, scope: ScopeId | null, selected: string | null, viewed: Record<string, string>, nextN: number,
 *   comments: Comment[], suggestions: StoredSuggestion[], snapshots: { tree: string, at: number }[], collapsed: string[],
 *   replyWatch: ReplyWatch | null }} ReviewState what is kept per worktree in data/reviews; viewed: path -> blob viewed
 * @typedef {{ line: number | null, changed: boolean, gone: boolean, wt: string, sentAt: number }} Fate where a sent comment's line is now
 * @typedef {{ key: string, anchor: Anchor, state: TextareaState, kind: "fix" | "ask", parent: number | null, afterThread: string | null,
 *   empty: boolean }} Composer the comment being written
 * @typedef {{ anchor?: Anchor, kind?: "fix" | "ask", parent?: number | null, afterThread?: string | null, reply?: boolean }} ComposerOptions
 * @typedef {{ picker?: AgentPicker, error: string | null, running?: boolean, note?: string | null, who?: string }} AiReview
 * @typedef {Thread & { comment?: Comment, suggestion?: StoredSuggestion }} ReviewThread
 * @typedef {{ id: string, path: string, line: number | null, comment?: Comment, suggestion?: StoredSuggestion }} Elsewhere
 * @typedef {{ key: string, h?: number, el: () => El }} ListItem
 */

const GENERAL = "\u0000general";
const ELSEWHERE = "\u0000elsewhere";
/** @param {string | null} key */
const isPseudo = (key) => key === GENERAL || key === ELSEWHERE;
/** @type {Record<string, [string, import("./lib/ui/tokens.js").ThemeColor]>} */
const STATUS = { MODIFY: ["M", "ansi3"], ADD: ["A", "ansi6"], DELETE: ["D", "ansi1"], RENAME: ["R", "ansi4"], COPY: ["C", "ansi4"] };
/** @type {Record<string, "blocked" | "working" | "accent" | "idle">} */
const SEVERITY = { blocker: "blocked", major: "working", minor: "accent", nit: "idle" };
/** @param {string} p */
const newId = (p) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** @param {string} root */
const stateFile = (root) =>
  `data/reviews/${hash(root).toString(16)}-${root
    .split("/")
    .at(-1)
    .replace(/[^\w.-]+/g, "_")}.json`;
/** @param {string | null | undefined} text */
const firstLine = (text) => (text ?? "").trim().split("\n")[0];
/** @param {string | null | undefined} app */
const agentName = (app) => appOf(app)?.id ?? app ?? "agent";
const IGNORED = /\/(\.git|node_modules)(\/|$)/;

/**
 * How long ago a time was: "just now", "5m ago", "3h ago", "2d ago"; "" for none.
 * @param {number | null | undefined} ms
 */
export function ago(ms) {
  if (!ms) return "";
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m}m ago` : m < 1440 ? `${Math.floor(m / 60)}h ago` : `${Math.floor(m / 1440)}d ago`;
}

// Numbered lines of a file around one, the commented one marked: what the agent gets as context.
/**
 * @param {string | null} text
 * @param {number} line
 */
function numbered(text, line, radius = 3) {
  const lines = (text ?? "").split("\n");
  const from = Math.max(1, line - radius),
    to = Math.min(lines.length, line + radius);
  const out = [];
  for (let n = from; n <= to; n++) out.push(`${n === line ? ">" : " "}${String(n).padStart(5)}  ${lines[n - 1]}`);
  return out.join("\n");
}

/**
 * The local review of one worktree: its changes in three scopes, comments for its agent, the AI pre-review, Ask.
 * @extends {DiffReview<LocalFile, Diff>}
 */
export class LocalReview extends DiffReview {
  /**
   * @param {Cx} cx
   * @param {string | null} cwd a folder of the worktree
   */
  constructor(cx, cwd) {
    super();
    this.watchScroll(cx);
    this.cwd = cwd;
    this.shown = true; // the one in view, of the worktrees looked at
    /** @type {string | null} */
    this.root = null;
    /** @type {string | null} */
    this.branch = null;
    /** @type {string | null} */
    this.repo = null;
    /** @type {string} the state file, under the app home */
    this.file = undefined;
    /** @type {ReviewState | null} */
    this.state = null;
    /** @type {Partial<Record<ScopeId, Scope>>} */
    this.scopes = {};
    /** @type {string | null} the working tree's tree id */
    this.wt = null;
    /** @type {Revisions | null} */
    this.rev = null;
    /** @type {Map<string, Fate>} */
    this.fates = new Map();
    /** @type {Composer | null} */
    this.composer = null;
    /** @type {Map<string, TextareaState>} comment id -> its text being edited */
    this.editing = new Map();
    /** @type {string | null} */
    this.confirmRevert = null;
    /** @type {string | null} */
    this.confirmHunk = null;
    /** @type {GitPanel | null} */
    this.git = null;
    /** @type {number | undefined} the width the git side's diff was laid out for */
    this.gitDiffWidth = undefined;
    this.showResolved = false;
    /** @type {string | null} */
    this.focusThread = null;
    this.pendingScroll = false;
    /** @type {AiReview | null} */
    this.ai = null;
    /** @type {{ error: string | null, picker: AgentPicker } | null} */
    this.launch = null;
    this.keys = { agents: newId("wr-agents-"), ai: newId("wr-ai-"), start: newId("wr-start-") };
    /** @type {string | null} */
    this.agentPick = null;
    /** @type {{ ids: string[] } | null} drafts to send once the agent takes messages */
    this.waiting = null;
    this.sending = false;
    this.wide = true;
    /** @type {boolean | undefined} */
    this.narrow = undefined;
    this.loading = true;
    this.error = null;
    this.dirty = false;
    /** @type {Promise<unknown>} */
    this.saveChain = Promise.resolve();
    this.closed = false;
    /** @type {import("herdr").FolderWatch | undefined} */
    this.watching = undefined;
    this.unwatched = false;
    this.reloading = false;
    /** @type {number | undefined} */
    this.lastLoad = undefined;
    /** @type {number | undefined} */
    this.startedAt = undefined;
    this.polling = false;
    /** @type {number | undefined} */
    this.polledAt = undefined;
    /** @type {string | undefined} the last REVIEW: block read while the agent worked */
    this.lastBlock = undefined;
    /** @type {{ status: import("./lib/clients/git.js").Status, files: Map<string, StatusFile> } | undefined} */
    this.indexOf = undefined;
    /** @type {AgentPicker | undefined} */
    this.asker = undefined;
    /** @type {{ cancel(): void } | undefined} */
    this.clock = undefined;
    this.handle = cx.focus_handle();
    /** @type {Map<string, TextareaState>} */
    this.followUps = new Map(); // ask comment id -> its follow-up field
    /** @type {((cx: Cx) => void)[]} */
    this.todo = []; // what popovers asked for
    if (checking() || !this.cwd) {
      this.loading = false;
      return;
    }
    this.asker = new AgentPicker(cx, { reviewer: true }); // who answers an Ask: the AI reviewer as chosen in Workbench
    cx.spawn(async (/** @type {Cx} */ cx) => this.start(cx));
    this.clock = cx.timer.every(2000, (/** @type {Cx} */ cx) => this.tick(cx));
    // What a popover asked for runs here: closing the popover cancels its own tasks.
    cx.timer.every(80, (/** @type {Cx} */ cx) => {
      for (const fn of this.todo.splice(0)) fn(cx);
    });
  }

  /** @param {Cx} cx */
  async start(cx) {
    const co = await checkoutOf(this.cwd).catch(/** @returns {null} */ () => null);
    if (!co) {
      this.error = `${this.cwd} is not in a git repository`;
      this.loading = false;
      this.redraw(cx);
      return;
    }
    this.root = co.root;
    this.branch = co.detached ? `detached @${co.detached}` : co.branch;
    this.repo = co.repo;
    this.file = stateFile(this.root);
    await exec("mkdir", ["-p", `${appHome()}/data/reviews`]).catch(/** @returns {null} */ () => null);
    const { data } = await readJson(this.file);
    this.load(data);
    // Questions whose answer was being waited for when the review closed: the answer is lost.
    for (const q of this.state.comments.flatMap((c) => c.ai ?? []))
      if (q.state === "asking") Object.assign(q, { state: "done", error: "Not answered: the review was closed meanwhile. Ask again." });
    await this.reload(cx);
    this.watch(cx);
  }

  /** Something of it still goes on, or is being written: it stays, also out of view. */
  get busy() {
    return Boolean(
      this.asking() ||
      this.composer ||
      this.editing.size ||
      this.waiting ||
      this.sending ||
      this.state?.replyWatch ||
      this.ai?.running ||
      popoverOpen(this.keys.start),
    );
  }

  /** @param {Partial<ReviewState> | null} data */
  load(data) {
    this.state = {
      root: this.root,
      scope: null,
      selected: null,
      viewed: {},
      nextN: 1,
      comments: [],
      suggestions: [],
      snapshots: [],
      collapsed: [],
      replyWatch: null,
      ...data,
    };
    this.collapsed = new Set(this.state.collapsed);
    this.selected = this.state.selected;
  }

  save() {
    if (!this.state || this.closed) return this.saveChain; // another object may have the file by now
    this.state.selected = this.selected;
    this.state.collapsed = [...this.collapsed];
    const snapshot = JSON.parse(JSON.stringify(this.state));
    this.saveChain = this.saveChain
      .then(() => updateJson(this.file, () => snapshot))
      .catch((/** @type {any} */ e) => {
        this.error = `Couldn't save the review: ${String(e?.message ?? e)}`;
      });
    return this.saveChain;
  }

  /** @param {any} e */
  describe(e) {
    return String(e?.message ?? e);
  }

  // File changes mark the review stale; the timer reloads it (git's own writes don't count).
  /** @param {Cx} cx */
  watch(cx) {
    cx.spawn(async () => {
      while (!this.closed) {
        this.watching = watchFolder(this.root);
        const changed = await this.watching.catch(/** @returns {null} */ () => null);
        if (changed === null) {
          this.unwatched = true;
          return;
        }
        if (changed.some((p) => !IGNORED.test(p))) this.dirty = true;
      }
    });
  }

  /** @param {Cx} cx */
  tick(cx) {
    if (!this.state || (!this.shown && !this.waiting && !this.state.replyWatch)) return;
    const now = Date.now();
    if ((this.dirty || (this.unwatched && now - (this.lastLoad ?? 0) > 10000)) && !this.reloading && now - (this.lastLoad ?? 0) > 1500) {
      cx.spawn(async (/** @type {Cx} */ cx) => this.reload(cx));
    }
    if (this.waiting) {
      const a = this.agent();
      if (!a) this.waiting = null;
      else if (takesMessages(a)) {
        const list = this.state.comments.filter((c) => this.waiting.ids.includes(c.id));
        this.waiting = null;
        this.sendComments(list, cx);
      }
    }
    this.pollReplies(cx);
  }

  liveKey() {
    return (
      `${Date.now() - (this.startedAt ?? 0) < 20000} ` +
      this.agentList()
        .map((a) => `${a.address}:${a.status}:${a.title}:${a.pane_name}`)
        .join(" ")
    );
  }

  /** @param {ScopeId} id */
  scopeLabel(id) {
    if (id === "since") return "Since last review";
    if (id === "uncommitted") return "Uncommitted";
    return `Branch vs ${(this.rev?.base ?? "base").replace(/^origin\//, "")}`;
  }

  /** @param {Cx} cx */
  async reload(cx) {
    if (this.reloading) {
      this.dirty = true;
      return;
    }
    this.reloading = true;
    this.dirty = false;
    try {
      const [wt, rev] = await Promise.all([worktreeTree(this.root), revisions(this.root)]);
      const snap = this.state.snapshots[0]?.tree ?? null;
      /** @type {Record<ScopeId, string | null>} */
      const froms = { since: snap && (await exists(this.root, snap)) ? snap : null, uncommitted: rev.head, branch: rev.mergeBase };
      /** @type {Partial<Record<ScopeId, Scope>>} */
      const scopes = {};
      await Promise.all(
        Object.entries(froms).map(async ([id, from]) => {
          scopes[/** @type {ScopeId} */ (id)] = { from, files: !from ? null : from === wt ? [] : await changedFiles(this.root, from, wt) };
        }),
      );
      const changed = wt !== this.wt || scopes[this.state.scope]?.from !== this.scopes[this.state.scope]?.from;
      this.wt = wt;
      this.rev = rev;
      this.scopes = scopes;
      if (!this.state.scope || !scopes[this.state.scope]?.files) this.state.scope = this.defaultScope();
      this.applyScope(changed);
      this.ensureDiff(this.selected, cx);
      this.loading = false;
      this.redraw(cx);
      await this.updateFates();
    } catch (e) {
      this.error = this.describe(e);
    }
    this.loading = false;
    this.reloading = false;
    this.lastLoad = Date.now();
    this.redraw(cx);
  }

  /** @returns {ScopeId} */
  defaultScope() {
    const has = (/** @type {ScopeId} */ id) => this.scopes[id]?.files?.length;
    return has("since") ? "since" : has("uncommitted") ? "uncommitted" : this.scopes.branch?.files ? "branch" : "uncommitted";
  }

  /** @param {boolean} force a new diff for every file */
  applyScope(force) {
    if (force) {
      this.gen++;
      this.diffs.clear();
    }
    this.files = this.scopes[this.state.scope]?.files ?? [];
    this.tree = fileTree(this.files);
    this.treeCache = null;
    if (!isPseudo(this.selected) && !this.files.some((f) => f.path === this.selected)) this.selected = this.files[0]?.path ?? null;
  }

  /**
   * @param {ScopeId} id
   * @param {Cx} cx
   */
  setScope(id, cx) {
    if (!this.scopes[id]?.files || this.state.scope === id) return;
    this.state.scope = id;
    this.applyScope(true);
    this.ensureDiff(this.selected, cx);
    this.save();
    this.redraw(cx);
  }

  // For each sent comment: where its line is now, and whether the code around it changed since sending.
  async updateFates() {
    for (const c of this.state.comments) {
      if (c.status !== "sent" || !c.path || !c.line || !c.snapshot) continue;
      const known = this.fates.get(c.id);
      if (known?.wt === this.wt && known.sentAt === c.sentAt) continue;
      const m = await mapLine(this.root, c.snapshot, this.wt, c.path, c.line);
      let fate;
      if (!m) fate = { line: null, changed: true, gone: true };
      else if (m.gone) fate = { line: m.line, changed: true, gone: false };
      else fate = { line: m.line, changed: hash(around(await fileText(this.root, this.wt, c.path), m.line)) !== c.hash, gone: false };
      this.fates.set(c.id, { ...fate, wt: this.wt, sentAt: c.sentAt });
    }
  }

  /** @param {string} path */
  async fetchDiff(path) {
    const file = this.files.find((f) => f.path === path);
    return fileDiff(this.root, this.scopes[this.state.scope].from, this.wt, file);
  }

  /**
   * @param {string} path
   * @param {Diff} diff
   * @param {Cx} cx
   */
  onDiff(path, diff, cx) {
    if (!diff.binary || !IMAGE.test(path)) return;
    const file = this.files.find((f) => f.path === path),
      /** @type {{ before?: string, after?: string, error?: string }} */
      entry = { before: null, after: null, error: null };
    this.images.set(path, entry);
    /** @type {["before" | "after", string | false | null, string][]} */
    const sides = [
      ["before", file.type !== "ADD" && this.scopes[this.state.scope].from, file.from ?? path],
      ["after", file.type !== "DELETE" && this.wt, path],
    ];
    for (const [side, tree, name] of sides)
      if (tree)
        cx.spawn(async (/** @type {Cx} */ cx) => {
          try {
            entry[side] = await imageFile(this.root, tree, name);
          } catch (e) {
            entry.error = `Couldn’t read the ${side} image: ${this.describe(e)}`;
          }
          this.redraw(cx);
        });
  }

  // ---- comments

  comments() {
    return (this.state?.comments ?? []).filter((c) => this.showResolved || c.status !== "resolved");
  }

  drafts() {
    return (this.state?.comments ?? []).filter((c) => c.status === "draft");
  }

  /** @param {Comment} c */
  lineOf(c) {
    return c.status === "sent" ? (this.fates.get(c.id)?.line ?? c.line) : c.line;
  }

  /** @param {string} path */
  threadsFor(path) {
    /** @type {ReviewThread[]} */
    const list = this.comments()
      .filter((c) => c.path === path)
      .map((c) => {
        const old = c.status === "draft" && c.oldLine;
        const line = old ? c.oldLine : this.lineOf(c);
        return { id: c.id, line, fileType: old ? "FROM" : "TO", orphaned: line == null, comment: c };
      });
    for (const s of this.state.suggestions) if (s.path === path) list.push({ id: s.id, line: s.line, fileType: "TO", orphaned: s.line == null, suggestion: s });
    return list;
  }

  generalComments() {
    return this.comments().filter((c) => !c.path);
  }

  // Comments and suggestions on files this scope doesn't show (fixed back to the base, or another scope's).
  /** @returns {Elsewhere[]} */
  elsewhere() {
    const shown = new Set((this.files ?? []).map((f) => f.path));
    return [
      ...this.comments()
        .filter((c) => c.path && !shown.has(c.path))
        .map((c) => ({ id: c.id, path: c.path, line: this.lineOf(c), comment: c })),
      ...(this.state?.suggestions ?? []).filter((s) => s.path && !shown.has(s.path)).map((s) => ({ id: s.id, path: s.path, line: s.line, suggestion: s })),
    ];
  }

  // The anchor of a diff line: its new-side line (a removed line takes its neighbour's), the old line
  // when removed, and the diff rows around it as the agent's context.
  /**
   * @param {string} key
   * @param {DiffLine} l
   * @returns {Anchor}
   */
  anchorFor(key, l) {
    const m = /^h(\d+)l(\d+)$/.exec(key);
    const hi = Number(m?.[1]),
      li = Number(m?.[2]);
    const lines = this.diffs.get(this.selected)?.diff?.hunks[hi]?.lines ?? [];
    let line = l.destination;
    if (l.type === "REMOVED") {
      const next =
        lines.slice(li).find((x) => x.destination != null) ??
        lines
          .slice(0, li)
          .reverse()
          .find((x) => x.destination != null);
      line = next?.destination ?? null;
    }
    const from = Math.max(0, li - 3);
    const snippet = lines
      .slice(from, li + 4)
      .map(
        (x, i) =>
          `${from + i === li ? ">" : " "}${String(x.destination ?? x.source).padStart(5)} ${x.type === "ADDED" ? "+" : x.type === "REMOVED" ? "-" : " "} ${x.text}`,
      )
      .join("\n");
    return { path: this.selected, line, oldLine: l.type === "REMOVED" ? l.source : null, snippet };
  }

  /**
   * @param {string} key
   * @param {DiffLine | null} l
   * @param {Cx} cx
   * @param {ComposerOptions} [extra]
   */
  openComposer(key, l, cx, extra = {}) {
    if (this.composer?.key === key && this.composer.anchor.path === (l ? this.selected : null) && !extra.reply) return;
    this.composer?.state.release();
    const state = textareaState({ placeholder: "Comment for the agent…  ⌘↵ adds a draft · ⌥↵ asks the AI", minRows: 3, maxRows: 12 });
    state.on("submit", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => this.submitComposer(false, cx));
    // The buttons wake up with the first character typed and go quiet when the field is empty again.
    state.on("change", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
      const empty = !state.value().trim();
      if (empty !== this.composer?.empty) {
        this.composer.empty = empty;
        this.redraw(cx);
      }
    });
    state.focus();
    const anchor = extra.anchor ?? (l ? this.anchorFor(key, l) : { path: null, line: null, oldLine: null, snippet: null });
    this.composer = { key, anchor, state, kind: extra.kind ?? "fix", parent: extra.parent ?? null, afterThread: extra.afterThread ?? null, empty: true };
    this.redraw(cx);
  }

  /** @param {Cx} cx */
  closeComposer(cx) {
    this.composer?.state.release();
    this.composer = null;
    this.redraw(cx);
  }

  // ask: to the AI reviewer at once (askNow); else a draft for the agent, or sent now.
  /**
   * @param {boolean} sendNow
   * @param {Cx} cx
   */
  submitComposer(sendNow, cx, ask = false) {
    const c = this.composer;
    const text = c?.state.value().trim();
    if (!text) return;
    if (ask) return this.askNow(text, cx);
    /** @type {Comment} */
    const comment = { id: newId("c"), n: null, status: "draft", kind: c.kind, ...c.anchor, text, parent: c.parent, created: Date.now(), sends: 0, reply: null };
    this.state.comments.push(comment);
    this.closeComposer(cx);
    this.save();
    if (sendNow) this.sendComments([comment], cx);
  }

  // ---- Ask, as Plannotator's Ask AI: asked at once, the answer comes back into the thread under the line

  asking() {
    return (this.state?.comments ?? []).some((c) => c.ai?.some((q) => q.state === "asking"));
  }

  /**
   * @param {string} text
   * @param {Cx} cx
   */
  askNow(text, cx) {
    const c = this.composer,
      /** @type {Question} */
      q = { id: newId("q"), question: text, state: "asking", at: Date.now() };
    /** @type {Comment} */
    const comment = {
      id: newId("c"),
      n: null,
      status: "asked",
      kind: "ask",
      ...c.anchor,
      text,
      parent: c.parent,
      created: Date.now(),
      sends: 0,
      reply: null,
      ai: [q],
    };
    this.state.comments.push(comment);
    this.closeComposer(cx);
    this.focusThread = comment.id;
    this.save();
    this.runQuestion(comment, q, cx);
  }

  /**
   * @param {Comment} c
   * @param {Cx} cx
   */
  followUp(c, cx) {
    const field = this.followUps.get(c.id),
      text = field?.value().trim();
    if (!text) return;
    field.set_value("");
    /** @type {Question} */
    const q = { id: newId("q"), question: text, state: "asking", at: Date.now() };
    c.ai.push(q);
    if (c.status === "resolved") c.status = "asked";
    this.save();
    this.runQuestion(c, q, cx);
  }

  // Made on the first click into it, as Plannotator's AI field: a text state isn't made while drawing.
  /**
   * @param {Comment} c
   * @param {Cx} cx
   */
  followUpField(c, cx) {
    let field = this.followUps.get(c.id);
    if (!field) {
      field = textareaState({ placeholder: "Ask a follow-up…  ⌘↵ asks", minRows: 1, maxRows: 6 });
      field.on("submit", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => this.followUp(c, cx));
      this.followUps.set(c.id, field);
      this.redraw(cx);
    }
    field.focus();
  }

  /**
   * @param {Comment} c
   * @param {Question} q
   * @param {Cx} cx
   */
  runQuestion(c, q, cx) {
    const argv = (this.ai?.picker ?? this.asker)?.argv();
    if (!argv || "error" in argv) {
      Object.assign(q, { state: "done", error: "Neither Claude nor Codex is installed to answer: pick one in AI review." });
      this.save();
      return this.redraw(cx);
    }
    q.who = (this.ai?.picker ?? this.asker).summary();
    this.redraw(cx);
    const prompt = askPrompt({ root: this.root, c, thread: c.ai.slice(0, c.ai.indexOf(q) + 1) });
    cx.spawn(async (/** @type {Cx} */ cx) => {
      try {
        Object.assign(q, { state: "done", answer: await runAsk(this.root, argv, prompt) });
      } catch (e) {
        Object.assign(q, { state: "done", error: this.describe(e) });
      }
      this.save();
      this.redraw(cx);
    });
  }

  /**
   * @param {Comment} c
   * @param {Cx} cx
   */
  startEdit(c, cx) {
    if (this.editing.has(c.id)) return;
    const state = textareaState({ value: c.text, minRows: 2, maxRows: 12 });
    state.on("submit", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => this.saveEdit(c, cx));
    state.focus();
    this.editing.set(c.id, state);
    this.redraw(cx);
  }

  /**
   * @param {Comment} c
   * @param {Cx} cx
   */
  cancelEdit(c, cx) {
    this.editing.get(c.id)?.release();
    this.editing.delete(c.id);
    this.redraw(cx);
  }

  /**
   * @param {Comment} c
   * @param {Cx} cx
   */
  saveEdit(c, cx) {
    const text = this.editing.get(c.id)?.value().trim();
    if (!text) return;
    c.text = text;
    this.cancelEdit(c, cx);
    this.save();
  }

  /**
   * @param {Comment} c
   * @param {Partial<Comment>} patch
   * @param {Cx} cx
   */
  change(c, patch, cx) {
    Object.assign(c, patch);
    this.save();
    this.redraw(cx);
  }

  /**
   * @param {Comment} c
   * @param {Cx} cx
   */
  remove(c, cx) {
    this.state.comments = this.state.comments.filter((x) => x !== c);
    this.save();
    this.redraw(cx);
  }

  // An answered question goes on: another question on the same line, or the same thing as a fix.
  /**
   * @param {Comment} c
   * @param {Cx} cx
   */
  replyTo(c, cx) {
    this.openComposer(`reply-${c.id}`, null, cx, {
      reply: true,
      kind: "ask",
      parent: c.n,
      afterThread: c.id,
      anchor: { path: c.path, line: this.lineOf(c), oldLine: null, snippet: c.snippet },
    });
  }

  /**
   * @param {Comment} c
   * @param {Cx} cx
   */
  turnIntoFix(c, cx) {
    this.state.comments.push({
      id: newId("c"),
      n: null,
      status: "draft",
      kind: "fix",
      path: c.path,
      line: this.lineOf(c),
      oldLine: null,
      snippet: c.snippet,
      text: c.text,
      parent: c.n,
      created: Date.now(),
      sends: 0,
      reply: null,
    });
    c.status = "resolved";
    this.save();
    this.redraw(cx);
  }

  // ---- the agent

  agentList() {
    return agentsIn(this.root, { source: gitSource()?.pane });
  }

  agent() {
    const list = this.agentList();
    return list.find((a) => a.address === this.agentPick) ?? list[0] ?? null;
  }

  // One message with these comments; they become "sent" with the tree they were sent against.
  /**
   * @param {Comment[]} list
   * @param {Cx} cx
   */
  sendComments(list, cx) {
    if (!list.length || this.sending) return;
    const gate = codeReviewFor(this.root);
    if (gate)
      return this.deliver(list, cx, async () => {
        await answerCodeReview(gate, list);
        return { terminal: gate.terminal, quiet: true };
      });
    const agent = this.agent();
    if (!agent) {
      this.error = "No agent works in this worktree";
      this.redraw(cx);
      return;
    }
    if (!takesMessages(agent)) {
      this.waiting = { ids: [...new Set([...(this.waiting?.ids ?? []), ...list.map((c) => c.id)])] };
      this.redraw(cx);
      return;
    }
    this.deliver(list, cx, async () => {
      // Still waiting for an earlier answer: one that is on the screen but not read yet stays new.
      const w = this.state.replyWatch;
      const before = w?.terminal === agent.address ? w.before : lastReviewBlock((await readScreen(agent.address)) ?? "");
      await send(agent.address, message(list, this.branch));
      return { terminal: agent.address, before };
    });
  }

  // The agent asked for this review through Plannotator: "looks good" goes back the same way.
  /**
   * @param {Gate} gate
   * @param {Cx} cx
   */
  approveGate(gate, cx) {
    if (this.sending) return;
    this.sending = true;
    this.redraw(cx);
    cx.spawn(async (/** @type {Cx} */ cx) => {
      try {
        await answerCodeReview(gate, []);
      } catch (e) {
        this.error = `Couldn't approve: ${this.describe(e)}`;
      }
      this.sending = false;
      this.redraw(cx);
    });
  }

  /**
   * @param {Theme} t
   * @param {Gate} gate
   * @returns {El}
   */
  gateBar(t, gate) {
    const drafts = this.drafts().length;
    return h_flex()
      .px(12)
      .py(6)
      .gap(8)
      .items_center()
      .bg(tint(t.accent, 0.09))
      .border_b(1)
      .border_color(t.border)
      .child(icon("message-square", { color: t.accent }))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .whitespace_normal()
          .text_color(t.foreground)
          .child(
            drafts
              ? `The agent waits for this review in Plannotator: Send gives it your ${drafts} comment${drafts > 1 ? "s" : ""}.`
              : "The agent waits for this review in Plannotator.",
          ),
      )
      .child(
        button("wr-gate-approve", this.sending ? "Sending…" : "Looks good", (_e, cx) => this.approveGate(gate, cx), {
          kind: "primary",
          size: "sm",
          disabled: Boolean(this.sending),
        }),
      );
  }

  // Numbers the comments, refreshes the lines of resent ones, hands them over and marks them sent.
  // handOver returns who answers: { terminal, before } or, for an agent just started, { terminal: null, known }.
  /**
   * @param {Comment[]} list
   * @param {Cx} cx
   * @param {() => Promise<HandedOver>} handOver
   */
  deliver(list, cx, handOver) {
    this.sending = true;
    this.waiting = null;
    this.redraw(cx);
    cx.spawn(async (/** @type {Cx} */ cx) => {
      try {
        const tree = await worktreeTree(this.root);
        for (const c of list) {
          if (c.n == null) c.n = this.state.nextN++;
          if (c.status === "sent" && c.path) {
            const fate = this.fates.get(c.id);
            if (fate?.line) {
              c.line = fate.line;
              c.snippet = numbered(await fileText(this.root, tree, c.path), c.line);
            }
          }
        }
        const to = await handOver();
        const at = Date.now();
        for (const c of list) {
          c.hash = c.path && c.line ? hash(around(await fileText(this.root, tree, c.path), c.line)) : null;
          Object.assign(c, { status: "sent", sentAt: at, snapshot: tree, sends: (c.sends ?? 0) + 1, terminal: to.terminal, reply: null });
        }
        this.state.snapshots = [{ tree, at }, ...this.state.snapshots].slice(0, 20);
        // Sent through Plannotator: no REVIEW: line comes back, so nothing is awaited.
        if (!to.quiet) this.state.replyWatch = { ...to, at };
        await this.save();
      } catch (e) {
        this.error = `Couldn't send: ${this.describe(e)}`;
      }
      this.sending = false;
      this.redraw(cx);
      await this.reload(cx);
    });
  }

  // ---- starting an agent here, with the drafts as its first message

  toggleStart() {
    togglePopover(this.keys.start, ({ close }) => this.startPanel(colors(), close), {
      width: 500,
      height: 460,
      setup: (/** @type {Cx} */ cx) => {
        this.launch = {
          error: null,
          picker: new AgentPicker(cx, { allowCommand: false, agentsOnly: true, sessions: pastSessions(this.root), cwd: this.root }),
        };
      },
    });
  }

  // Whether it starts (as this review's task): else launch.error says why.
  startAgent() {
    const list = this.drafts(),
      picker = this.launch.picker;
    if (!picker.agent()) {
      this.launch.error = "Pick an agent";
      return false;
    }
    this.todo.push((/** @type {Cx} */ cx) => this.launchAgent(list, picker, cx));
    return true;
  }

  /**
   * @param {Comment[]} list
   * @param {AgentPicker} picker
   * @param {Cx} cx
   */
  launchAgent(list, picker, cx) {
    const open = (/** @type {ReturnType<AgentPicker["argv"]>} */ argv) =>
      run("tab.new", { space: focused()?.space, name: keyOf(this.branch) || this.branch, folder: this.root, argv, focus: !list.length });
    this.startedAt = Date.now();
    if (!list.length) {
      open(picker.argv());
      this.redraw(cx);
      return;
    }
    const known = agents().map((a) => a.address);
    // A continued session may remember paths of another checkout.
    const here = picker.session ? `Работай в этой папке, в истории сессии могла быть другая: ${this.root}\n\n` : "";
    // In its arguments, not typed: a new folder's first screen may be the agent's trust question.
    this.deliver(list, cx, async () => {
      open(picker.argv(here + message(list, this.branch)));
      return { terminal: null, known, before: null };
    });
  }

  // Sent, not answered yet, and the watched agent has it (several messages can be on their way).
  /** @param {Comment} c */
  awaits(c) {
    const w = this.state.replyWatch;
    return Boolean(w) && !c.reply && (c.sentAt === w.at || (Boolean(w.terminal) && c.terminal === w.terminal && Date.now() - c.sentAt < 6 * 3600 * 1000));
  }

  // The agent's REVIEW: line, read from its screen. While it works the line may still be being
  // written: then it counts once two reads agree.
  /** @param {Cx} cx */
  pollReplies(cx) {
    const w = this.state.replyWatch;
    if (!w || this.polling) return;
    const awaiting = this.state.comments.filter((c) => this.awaits(c));
    if (!awaiting.length || Date.now() - w.at > 6 * 3600 * 1000) {
      this.state.replyWatch = null;
      this.save();
      return;
    }
    if (!w.terminal) {
      w.terminal = this.agentList().find((x) => !w.known.includes(x.address))?.address ?? null;
      if (!w.terminal) return;
      for (const c of awaiting) c.terminal = w.terminal;
      this.save();
    }
    const a = this.agentList().find((x) => x.address === w.terminal);
    const busy = a && BUSY.has(a.status);
    if (!a || a.status === "blocked" || (busy && Date.now() - (this.polledAt ?? 0) < 3000)) return;
    this.polledAt = Date.now();
    this.polling = true;
    cx.spawn(async (/** @type {Cx} */ cx) => {
      const block = lastReviewBlock((await readScreen(w.terminal)) ?? "");
      this.polling = false;
      if (!block || block === w.before) return;
      const settled = !busy || block === this.lastBlock;
      this.lastBlock = block;
      if (!settled) return;
      const replies = parseReview(block);
      let got = false;
      for (const c of awaiting) {
        const r = replies[String(c.n)];
        if (!r) continue;
        c.reply = { ...r, at: Date.now() };
        got = true;
      }
      w.before = block;
      if (got) {
        this.save();
        this.redraw(cx);
      }
    });
  }

  // ---- files

  /** @param {LocalFile} f */
  isViewed(f) {
    return this.state.viewed[f.path] === f.blob;
  }

  /**
   * @param {LocalFile} f
   * @param {Cx} cx
   */
  toggleViewed(f, cx) {
    if (this.isViewed(f)) delete this.state.viewed[f.path];
    else this.state.viewed[f.path] = f.blob;
    this.save();
    this.redraw(cx);
  }

  /**
   * @param {LocalFile} f
   * @param {Cx} cx
   */
  revert(f, cx) {
    if (this.confirmRevert !== f.path) {
      this.confirmRevert = f.path;
      this.redraw(cx);
      return;
    }
    this.confirmRevert = null;
    const base = this.scopes[this.state.scope]?.from;
    cx.spawn(async (/** @type {Cx} */ cx) => {
      try {
        await revertFile(this.root, base, f);
        delete this.state.viewed[f.path];
        await this.reload(cx);
      } catch (e) {
        this.error = `Revert failed: ${this.describe(e)}`;
        this.redraw(cx);
      }
    });
  }

  /**
   * @param {import("./lib/clients/git.js").Hunk} h
   * @param {string} key
   * @param {Cx} cx
   */
  revertHunk(h, key, cx) {
    if (this.confirmHunk !== key) {
      this.confirmHunk = key;
      this.redrawDiff(cx);
      return;
    }
    this.confirmHunk = null;
    cx.spawn(async (/** @type {Cx} */ cx) => {
      try {
        await revertHunk({ root: this.root, on: null }, h);
        await this.reload(cx);
      } catch (e) {
        this.error = `Revert failed: ${this.describe(e)}`;
        this.redraw(cx);
      }
    });
  }

  // The pane's git, when it is on this checkout: its index decides the tree's checkboxes.
  gitHere() {
    const g = this.git;
    return g?.status && !g.on && g.repo?.root === this.root ? g : null;
  }

  /** @returns {Map<string, StatusFile> | null} */
  gitFiles() {
    const g = this.gitHere();
    if (!g) return null;
    if (this.indexOf?.status !== g.status) this.indexOf = { status: g.status, files: new Map(g.status.files.map((f) => [f.path, f])) };
    return this.indexOf.files;
  }

  /**
   * @param {string} path
   * @param {Cx} cx
   */
  pickFile(path, cx) {
    this.selected = path;
    this.focusThread = null;
    this.confirmRevert = null;
    this.ensureDiff(path, cx);
    const g = this.gitHere();
    if (g && g.sel.kind !== "wip") backToChanges(g, cx);
    if (this.gitFiles()?.get(path)?.conflict) g.pick(path, cx);
    this.redraw(cx);
  }

  /**
   * @param {string | null} path
   * @param {string} id
   * @param {Cx} cx
   */
  jump(path, id, cx) {
    this.selected = !path ? GENERAL : (this.files ?? []).some((f) => f.path === path) ? path : ELSEWHERE;
    this.ensureDiff(this.selected, cx);
    this.focusThread = id;
    this.pendingScroll = true;
    this.redraw(cx);
  }

  // ---- AI pre-review

  // The picker is made once and kept: its choices and prompt stay for the next review.
  toggleAi() {
    togglePopover(this.keys.ai, ({ close }) => this.aiPanel(colors(), close), {
      width: 440,
      height: 400,
      setup: (/** @type {Cx} */ cx) => {
        this.ai = { ...(this.ai ?? {}), error: null };
        this.ai.picker ??= new AgentPicker(cx, { reviewer: true, placeholder: "What to look at (optional)" });
      },
    });
  }

  // Whether it starts (as this review's task): else ai.error says why.
  runAi() {
    const argv = this.ai.picker.argv();
    if (!argv || "error" in argv) {
      this.ai.error = "Pick Claude or Codex";
      return false;
    }
    const scope = this.scopes[this.state.scope];
    if (!scope?.from || !scope.files?.length) {
      this.ai.error = "Nothing to review in this scope";
      return false;
    }
    Object.assign(this.ai, { running: true, error: null, note: null, who: this.ai.picker.summary() });
    const label = this.scopeLabel(this.state.scope),
      wt = this.wt,
      focus = this.ai.picker.prompt.value().trim();
    this.todo.push((/** @type {Cx} */ cx) => this.reviewWithAi(argv, scope, label, wt, focus, cx));
    return true;
  }

  /**
   * @param {string[]} argv
   * @param {Scope} scope
   * @param {string} label
   * @param {string} wt
   * @param {string} focus
   * @param {Cx} cx
   */
  reviewWithAi(argv, scope, label, wt, focus, cx) {
    this.redraw(cx);
    cx.spawn(async (/** @type {Cx} */ cx) => {
      try {
        const [rules, diff] = await Promise.all([projectRules(this.root), wholeDiff(this.root, scope.from, wt)]);
        const list = await runReviewer(this.root, argv, reviewPrompt({ root: this.root, scope: label.toLowerCase(), rules, diff, focus }));
        const known = new Set(scope.files.map((f) => f.path));
        this.state.suggestions.push(
          ...list.map((s) =>
            s.path && known.has(s.path)
              ? { ...s, id: newId("s") }
              : { ...s, id: newId("s"), path: null, line: null, text: s.path ? `${s.path}${s.line ? `:${s.line}` : ""} — ${s.text}` : s.text },
          ),
        );
        this.ai.note = list.length ? `${list.length} suggestion${list.length > 1 ? "s" : ""}` : "Nothing found";
        this.save();
      } catch (e) {
        this.ai.error = `AI review failed: ${this.describe(e)}`;
      }
      this.ai.running = false;
      this.redraw(cx);
    });
  }

  /**
   * @param {StoredSuggestion} s
   * @param {Cx} cx
   */
  accept(s, cx) {
    this.state.suggestions = this.state.suggestions.filter((x) => x !== s);
    /** @type {Comment} */
    const comment = {
      id: newId("c"),
      n: null,
      status: "draft",
      kind: s.kind,
      path: s.path,
      line: s.line,
      oldLine: null,
      snippet: null,
      text: s.text,
      parent: null,
      created: Date.now(),
      sends: 0,
      reply: null,
    };
    this.state.comments.push(comment);
    this.redraw(cx);
    cx.spawn(async (/** @type {Cx} */ cx) => {
      if (s.path && s.line) comment.snippet = numbered(await fileText(this.root, this.wt, s.path), s.line);
      this.save();
      this.redraw(cx);
    });
  }

  /**
   * @param {StoredSuggestion} s
   * @param {Cx} cx
   */
  dismiss(s, cx) {
    this.state.suggestions = this.state.suggestions.filter((x) => x !== s);
    this.save();
    this.redraw(cx);
  }

  async close() {
    const saved = this.save();
    this.closed = true;
    for (const task of [this.clock, this.drawClock, this.watching]) task?.cancel();
    await saved;
  }

  // ---- render

  /** @param {Cx} cx */
  render(cx) {
    const t = colors();
    this.t = t;
    this.mono = mono();
    if (this.state) this.ensureDiff(this.selected, cx);
    const stop = (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => cx.stop_propagation(),
      gate = this.root ? codeReviewFor(this.root) : null,
      g = this.git;
    if (g) Object.assign(g, { t, mono: this.mono });
    const left = this.leftColumn(t);
    return v_flex()
      .id("wt-review")
      .size_full()
      .min_h(0)
      .relative()
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(TEXT.code)
      .on_size_change((size, cx) => {
        const width = size.width / Number(settings().zoom ?? 1),
          wide = width >= 1100,
          narrow = width < 700;
        if (g && Math.abs(width - g.width) >= 1) {
          g.width = width;
          g.relayDiff();
        }
        if (wide !== this.wide || narrow !== this.narrow) {
          this.wide = wide;
          this.narrow = narrow;
          this.redraw(cx);
        }
      })
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        if (g?.dialog) g.closeDialog(cx);
        else if (g?.composing) {
          g.composing = false;
          g.amend = false;
          this.redraw(cx);
        } else if (this.composer) this.closeComposer(cx);
        else return;
        cx.stop_propagation();
      })
      .child(this.topBar(t))
      .when(Boolean(gate), (el) => el.child(this.gateBar(t, gate)))
      .when(Boolean(this.error), (el) => el.child(this.errorBar(t)))
      .child(
        !this.state
          ? this.loading
            ? loading("Loading…")
            : this.cwd
              ? div()
              : empty({ icon: "folder", title: "No folder to review" })
          : h_flex()
              .id("wr-body")
              .flex_1()
              .min_h(0)
              .on_mouse_down("left", stop)
              .when(Boolean(this.narrow), (el) =>
                el.child(
                  v_flex()
                    .size_full()
                    .min_w(0)
                    .child(
                      h_flex()
                        .w_full()
                        .h(g ? "50%" : "32%")
                        .flex_none()
                        .overflow_hidden()
                        .child(left.w_full()),
                    )
                    .child(div().h(1).w_full().flex_none().bg(t.border))
                    .child(h_flex().w_full().flex_1().min_h(0).child(this.rightSide(t))),
                ),
              )
              .when(!this.narrow, (el) =>
                el
                  .child(left.w(this.wide ? 280 : 240).flex_none())
                  .child(div().w(1).h_full().bg(t.border))
                  .child(h_flex().flex_1().min_w(0).h_full().child(this.rightSide(t))),
              )
              .when(this.wide, (el) => el.child(div().w(1).h_full().bg(t.border)).child(this.sidePanel(t))),
      )
      .when(Boolean(g?.job), (el) => el.child(g.jobBar(t).border_t(1)))
      .when(Boolean(g?.error), (el) => el.child(gitError(g, t)))
      .when(Boolean(this.state && g?.parts && g.composing), (el) => el.child(composeArea(this, g, t)))
      .when(Boolean(this.state && g?.parts), (el) => el.child(gitBar(this, g, t)));
  }

  // The files, and in the pane the History under them.
  /**
   * @param {Theme} t
   * @returns {El}
   */
  leftColumn(t) {
    const g = this.git,
      tree = this.parts ? this.parts.tree : this.fileList(t);
    return v_flex()
      .h_full()
      .min_h(0)
      .child(div().flex_1().min_h(0).w_full().child(tree))
      .when(Boolean(g?.parts), (el) => el.child(historyBar(this, g, t)));
  }

  // The diff of the file picked, or what git shows instead: a commit of the History, a conflict being resolved.
  /**
   * @param {Theme} t
   * @returns {El}
   */
  rightSide(t) {
    const g = this.gitHere(),
      own = div()
        .flex_1()
        .min_w(0)
        .min_h(0)
        .h_full()
        .flex()
        .child(this.parts ? this.parts.diff : this.diffView(t));
    if (!g?.parts) return own;
    if (g.sel.kind !== "wip") return commitSide(this, g, t);
    if (!g.conflictMode()) return own;
    return conflictSide(this, g, t, g.openConflict()?.path === this.selected ? diffBox(this, g) : own);
  }

  /**
   * @param {Theme} t
   * @returns {El}
   */
  sendButton(t) {
    const agent = this.agent(),
      list = this.agentList(),
      drafts = this.drafts().length;
    const who = agent ? `${agentName(agent.app)}${keyOf(this.branch) ? ` · ${keyOf(this.branch)}` : ""}` : "";
    const mark = agent?.program?.icon ? (agent.program.tint ? svg(agent.program.icon).size(ICON.md) : image(agent.program.icon).size(ICON.md)) : null;
    // The agent's own icon before the text: the kit button takes a Lucide name, so the label carries it.
    const marked = (/** @type {string} */ text) => /** @type {any} */ (mark ? h_flex().gap(6).items_center().child(mark).child(text) : text);
    let el;
    const starting = !agent && Date.now() - (this.startedAt ?? 0) < 20000;
    if (!agent && !this.sending) {
      el = starting
        ? button("wr-send", "Starting the agent…", () => {}, { disabled: true })
        : button("wr-send", drafts ? `Start agent with ${drafts} comment${drafts > 1 ? "s" : ""}` : "Start agent", () => this.toggleStart(), {
            kind: drafts ? "primary" : "secondary",
            icon: "play",
            tip: "No agent works in this worktree",
            popover: this.keys.start,
          });
    } else if (this.sending) el = button("wr-send", "Sending…", () => {}, { disabled: true });
    else if (this.waiting) {
      el = button(
        "wr-send",
        agent.status === "blocked" ? `${agentName(agent.app)} needs your answer first` : `Waiting for ${agentName(agent.app)}…`,
        (_e, cx) => {
          this.waiting = null;
          this.redraw(cx);
        },
        {
          icon: "clock",
          tip:
            agent.status === "blocked"
              ? "The agent asks you something in its terminal: sends once you answer. Click to cancel."
              : "Sends when the agent is free. Click to cancel.",
        },
      );
    } else if (!drafts) el = button("wr-send", marked(`Send to ${who}`), () => {}, { disabled: true });
    else {
      el = button("wr-send", marked(`Send to ${who} · ${drafts}`), (_e, cx) => this.sendComments(this.drafts(), cx), {
        kind: "primary",
        tip: !takesMessages(agent)
          ? "Sends when the agent is free"
          : agent.status === "working"
            ? "One message with every draft. The agent works now and takes it as its next message"
            : "One message with every draft",
      });
    }
    return h_flex()
      .gap(2)
      .items_center()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(el)
      .when(list.length > 1, (el) => el.child(this.agentChooser()));
  }

  // The agent the comments go to: a menu hanging under its chevron, right edges aligned.
  agentChooser() {
    const key = this.keys.agents;
    return iconButton(
      "wr-agents-button",
      "chevron-down",
      "Choose the agent",
      () =>
        openMenu(
          key,
          this.agentList().map((a) => ({
            label: a.pane_name || a.title || agentName(a.app),
            hint: `${a.address} · ${a.status}`,
            checked: this.agent()?.address === a.address,
            onSelect: (cx) => {
              this.agentPick = a.address;
              this.redraw(cx);
            },
          })),
          { width: 300 },
        ),
      { popover: key },
    );
  }

  // Only the review, nothing here goes to git: what is looked at, the AI pre-review, the comments for the agent.
  /**
   * @param {Theme} t
   * @returns {El}
   */
  topBar(t) {
    const scope = this.state?.scope;
    /** @type {Record<ScopeId, string>} */
    const label = { uncommitted: "Uncommitted", since: "Since review", branch: `vs ${(this.rev?.base ?? "base").replace(/^origin\//, "")}` };
    const scopes = /** @type {ScopeId[]} */ (["uncommitted", "since", "branch"]).map((id) => ({
      value: id,
      label: label[id],
      count: this.scopes[id]?.files?.length,
    }));
    const files = this.files ?? /** @type {LocalFile[]} */ ([]);
    const viewed = this.state ? files.filter((f) => this.isViewed(f)).length : 0;
    const drafts = this.drafts().length;
    const ai = this.ai;
    // One row that never wraps: when narrow, the scope side scrolls and the AI status is cut, the actions stay whole.
    return h_flex()
      .h(HEIGHT.header)
      .px(10)
      .gap(8)
      .items_center()
      .flex_none()
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .id("wr-top-scope")
          .flex_1()
          .min_w(0)
          .h_full()
          .gap(8)
          .items_center()
          .overflow_x_scroll()
          .child(div().flex_none().text_size(TEXT.badge).text_color(t.dim).tooltip("Nothing here goes to git").child("REVIEW · LOCAL"))
          .when(Boolean(this.state), (el) =>
            el
              .child(
                div()
                  .flex_none()
                  .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                  .child(
                    segments("wr-scope", scopes, scope, (id, cx) => {
                      if (this.scopes[id]?.files) this.setScope(id, cx);
                    }),
                  ),
              )
              .child(
                div()
                  .id("wr-top-viewed")
                  .min_w(0)
                  .truncate()
                  .text_size(TEXT.meta)
                  .text_color(t.dim)
                  .tooltip(`${viewed} of ${files.length} files viewed`)
                  .child(`${viewed}/${files.length} viewed`),
              ),
          ),
      )
      .when(drafts > 0, (el) => el.child(pill(`${drafts} draft${drafts > 1 ? "s" : ""}`, "working")))
      .when(Boolean(ai?.running), (el) =>
        el.child(
          h_flex()
            .min_w(0)
            .max_w(220)
            .gap(6)
            .items_center()
            .text_size(TEXT.meta)
            .text_color(t.muted)
            .child(icon("sparkles").loop("opacity", { from: 0.3, to: 1, period: 1200 }))
            .child(div().min_w(0).truncate().child(`AI reviewing · ${ai.who}`)),
        ),
      )
      .when(Boolean(ai?.note) && !ai?.running, (el) =>
        el.child(div().min_w(0).max_w(220).truncate().text_size(TEXT.meta).text_color(t.dim).child(`AI: ${ai.note}`)),
      )
      .when(Boolean(this.state), (el) =>
        el.child(
          button("wr-ai", "AI review", () => this.toggleAi(), { kind: "ghost", icon: "sparkles", disabled: Boolean(ai?.running), popover: this.keys.ai }),
        ),
      )
      .child(iconButton("wr-refresh", "refresh-cw", "Refresh", (_e, cx) => cx.spawn(async (/** @type {Cx} */ cx) => this.reload(cx))))
      .when(Boolean(this.state), (el) => el.child(this.sendButton(t)));
  }

  /**
   * @param {Theme} t
   * @returns {El}
   */
  fileList(t) {
    if (!this.state) return div();
    const files = this.files ?? /** @type {LocalFile[]} */ ([]);
    /** @type {Map<string, number>} */
    const counts = new Map();
    for (const c of this.comments()) if (c.path) counts.set(c.path, (counts.get(c.path) ?? 0) + 1);
    for (const s of this.state.suggestions) if (s.path) counts.set(s.path, (counts.get(s.path) ?? 0) + 1);
    const badge = (/** @type {number} */ n) => (n ? count(n) : null);
    const index = this.gitFiles(),
      g = this.gitHere();
    /** @type {(f: LocalFile, i: number, indent: number) => El} */
    const row = (f, i, indent) => {
      const viewed = this.isViewed(f),
        b = badge(counts.get(f.path) ?? 0),
        at = index?.get(f.path),
        st = at?.conflict ? /** @type {[string, "ansi1"]} */ (["!", "ansi1"]) : STATUS[f.type],
        gone = f.type === "DELETE";
      return h_flex()
        .id(`wr-file-${i}`)
        .h(HEIGHT.row)
        .pl(indent)
        .pr(8)
        .gap(6)
        .items_center()
        .rounded(RADIUS.control)
        .cursor_pointer()
        .text_size(TEXT.body)
        .when(this.selected === f.path, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.pickFile(f.path, cx))
        .when(Boolean(index), (el) =>
          el.child(
            at && !at.conflict && g.canToggle(at)
              ? checkbox(`wr-stage-${i}`, at.check, (_e, cx) => g.toggleStage([at], cx), {
                  tip: at.check === 1 ? "Staged: uncheck to unstage" : "Stage for the commit",
                })
              : div().w(HEIGHT.badge).flex_none(),
          ),
        )
        .when(Boolean(st), (el) => el.child(div().w(10).flex_none().text_size(TEXT.meta).font_semibold().text_color(t[st[1]]).child(st[0])))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_color(gone || viewed ? t.muted : t.foreground)
            .when(gone, (el) => el.line_through())
            .child(f.path.split("/").pop()),
        )
        .when(Boolean(b), (el) => el.child(b))
        .child(
          h_flex()
            .flex_none()
            .gap(4)
            .font_family(this.mono)
            .text_size(TEXT.meta)
            .when(f.binary, (el) => el.child(div().text_color(t.dim).child("bin")))
            .when(f.added > 0, (el) => el.child(div().text_color(t.ansi2).child(`+${f.added}`)))
            .when(f.removed > 0, (el) => el.child(div().text_color(t.ansi1).child(`−${f.removed}`))),
        )
        .child(
          iconButton(`wr-viewed-${i}`, "check", viewed ? "Viewed" : "Mark as viewed", (_e, cx) => this.toggleViewed(f, cx), {
            size: "sm",
            tone: viewed ? t.accent : t.input,
          }),
        );
    };
    /** @type {(TreeRow | ListItem)[]} */
    const items = [...this.treeRows(new Set(files.map((f) => f.path)))];
    const draw = (/** @type {TreeRow | ListItem} */ r) =>
      "el" in r ? r.el() : r.kind === "dir" ? this.dirRow(t, r, null) : row(r.file, r.i, 8 + r.depth * 12);
    // Everything uncommitted at once: stage all, or unstage all.
    const all = index && !g.conflictMode() ? [...index.values()].filter((f) => !f.conflict) : [];
    if (all.length) {
      const staged = stagedCount(all),
        full = all.filter((f) => f.check === 1).length;
      items.unshift({
        key: "x0",
        el: () =>
          h_flex()
            .h(HEIGHT.md)
            .pl(8)
            .pr(8)
            .gap(6)
            .items_center()
            .text_size(TEXT.meta)
            .text_color(t.dim)
            .child(
              checkbox("wr-stage-all", full === all.length ? 1 : staged ? 2 : 0, (_e, cx) => g.toggleStage(all, cx), {
                tip: full === all.length ? "Unstage all" : "Stage all",
              }),
            )
            .child(
              div()
                .flex_1()
                .child(`${staged} of ${plural(all.length, "file")} staged`),
            ),
      });
    }
    if (!files.length)
      items.push({
        key: "x1",
        el: () =>
          this.loading
            ? loading("Loading…")
            : empty({ icon: "circle-check", title: this.state.scope === "since" ? "Nothing changed since the last review" : "No changes" }),
      });
    const general = this.generalComments().length,
      elsewhere = this.elsewhere().length;
    if (elsewhere) {
      items.push({ key: "x2", el: () => div().px(8).pt(8).child(section("wr-s-elsewhere", "Not in this scope")) });
      items.push({
        key: "x3",
        el: () =>
          kitRow("wr-elsewhere", {
            title: "Comments on other files",
            selected: this.selected === ELSEWHERE,
            onClick: (_e, cx) => {
              this.selected = ELSEWHERE;
              this.redraw(cx);
            },
            trailing: badge(elsewhere),
          }),
      });
    }
    items.push({ key: "x4", el: () => div().px(8).pt(8).child(section("wr-s-general", "General")) });
    items.push({
      key: "x5",
      el: () =>
        kitRow("wr-general", {
          title: "General comments",
          selected: this.selected === GENERAL,
          onClick: (_e, cx) => {
            this.selected = GENERAL;
            this.redraw(cx);
          },
          trailing: badge(general),
        }),
    });
    return this.scrollBox("wr-files", this.near(this.treeScroll, items, draw), { p: 6, scroll: this.treeScroll }).w_full();
  }

  /**
   * @param {Theme} t
   * @param {LocalFile} file
   * @returns {El}
   */
  fileHeader(t, file) {
    const parts = file.path.split("/"),
      name = parts.pop();
    const confirm = this.confirmRevert === file.path;
    const base =
      this.state.scope === "uncommitted" ? "HEAD" : this.state.scope === "since" ? "the last review" : (this.rev?.base ?? "base").replace(/^origin\//, "");
    return h_flex()
      .h(HEIGHT.header)
      .px(12)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .bg(t.background)
      .child(div().font_medium().flex_none().child(name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(parts.join("/")))
      .when(Boolean(file.from && file.from !== file.path), (el) => el.child(div().text_color(t.dim).text_size(TEXT.meta).truncate().child(`from ${file.from}`)))
      .child(
        button("wr-viewed", this.isViewed(file) ? "Viewed" : "Mark viewed", (_e, cx) => this.toggleViewed(file, cx), {
          kind: "ghost",
          size: "sm",
          icon: this.isViewed(file) ? "check" : undefined,
        }),
      )
      .when(confirm, (el) =>
        el.child(
          button(
            "wr-revert-no",
            "Cancel",
            (_e, cx) => {
              this.confirmRevert = null;
              this.redraw(cx);
            },
            { kind: "ghost", size: "sm" },
          ),
        ),
      )
      .child(
        button("wr-revert", confirm ? `Revert to ${base}?` : "Revert file", (_e, cx) => this.revert(file, cx), {
          kind: confirm ? "danger" : "ghost",
          size: "sm",
          icon: "undo-2",
        }),
      )
      .when(file.type !== "DELETE", (el) =>
        el.child(button("wr-open", "Open", () => this.openFile(file.path), { kind: "ghost", size: "sm", icon: "external-link" })),
      );
  }

  // In git's own editor, as a terminal below.
  /** @param {string} path */
  openFile(path) {
    run("pane.split", { direction: "down", argv: ["sh", "-c", 'cd "$1" && eval "$(git var GIT_EDITOR) \\"\\$2\\""', "sh", this.root, path] });
  }

  // Uncommitted hunks can be reverted one by one (two clicks), the way the Git panel does.
  /**
   * @param {Theme} t
   * @param {{ key: string, text: string }} r
   * @returns {El}
   */
  hunkRow(t, r) {
    const row = super.hunkRow(t, r),
      hi = Number(r.key.slice(1)),
      key = `${this.selected}\0${hi}`;
    const file = this.files?.find((f) => f.path === this.selected),
      h = this.diffs.get(this.selected)?.diff?.hunks[hi];
    if (this.state?.scope !== "uncommitted" || !h?.patch || (file?.from && file.from !== file.path)) return row;
    const confirm = this.confirmHunk === key;
    return row
      .child(div().flex_1())
      .when(confirm, (/** @type {El} */ el) =>
        el.child(
          button(
            `wr-hunk-no-${hi}`,
            "Cancel",
            (_e, cx) => {
              this.confirmHunk = null;
              this.redrawDiff(cx);
            },
            { kind: "ghost", size: "sm" },
          ),
        ),
      )
      .child(
        button(`wr-hunk-revert-${hi}`, confirm ? "Revert this hunk?" : "Revert hunk", (_e, cx) => this.revertHunk(h, key, cx), {
          kind: confirm ? "danger" : "ghost",
          size: "sm",
          tip: "Its changes are removed from the file",
        }),
      );
  }

  /**
   * @param {Theme} t
   * @returns {El}
   */
  diffView(t) {
    this.drawn.delete(this.scroll); // only near() lists need a redraw on scroll
    this.tops = new Map();
    if (!this.state) return div();
    const box = (/** @type {El[]} */ children) => this.scrollBox("wr-diff", children, { scroll: this.scroll, pb: 40 });
    const note = (/** @type {string} */ text) => div().p(16).text_color(t.dim).whitespace_normal().child(text);
    if (this.selected === GENERAL) {
      const cards = this.generalComments().map((c) => this.commentCard(t, c));
      const composer = this.composer && !this.composer.anchor.path ? [this.composerCard(t)] : [];
      return box([
        h_flex().h(HEIGHT.header).px(12).items_center().border_b(1).border_color(t.border).child(div().font_medium().child("General comments")),
        ...cards,
        ...composer,
        ...(composer.length
          ? []
          : [
              h_flex()
                .mx(12)
                .ml(116)
                .my(8)
                .child(
                  button("wr-general-add", "General comment", (_e, cx) => this.openComposer("general", null, cx), {
                    kind: "ghost",
                    size: "sm",
                    icon: "message-square",
                  }),
                ),
            ]),
      ]);
    }
    if (this.selected === ELSEWHERE) {
      const where = (/** @type {Elsewhere} */ x) =>
        div()
          .mx(12)
          .ml(116)
          .mt(10)
          .font_family(this.mono)
          .text_size(TEXT.meta)
          .text_color(t.muted)
          .child(`${x.path}${x.line ? `:${x.line}` : ""}`);
      return box([
        h_flex()
          .h(HEIGHT.header)
          .px(12)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(div().font_medium().child("Comments on other files"))
          .child(div().text_color(t.dim).child("their files have no changes in this scope")),
        ...this.elsewhere().flatMap((x) => [where(x), x.suggestion ? this.suggestionCard(t, x.suggestion) : this.commentCard(t, x.comment)]),
      ]);
    }
    if (!this.selected) return box([this.loading ? loading("Loading…") : empty({ icon: "file", title: "Pick a file" })]);
    const file = this.files.find((f) => f.path === this.selected);
    if (!file) return box([empty({ icon: "file", title: "Pick a file" })]);
    const header = this.fileHeader(t, file);
    const entry = this.diffs.get(this.selected) ?? { loading: true };
    if (entry.loading) return box([header, loading("Loading diff…")]);
    if (entry.error) return box([header, note(entry.error)]);
    const diff = { ...entry.diff, threads: this.threadsFor(this.selected) };
    const card = (/** @type {ReviewThread} */ th) => (th.suggestion ? this.suggestionCard(t, th.suggestion) : this.commentCard(t, th.comment));
    if (diff.binary && IMAGE.test(file.path)) return box([header, this.imagePreview(t, file.path), ...diff.threads.map(card)]);
    if (diff.binary || !diff.hunks.length) {
      return box([
        header,
        note(diff.binary ? "Binary file." : file.from && file.from !== file.path ? `Moved from ${file.from}, no content changes.` : "No content changes."),
        ...diff.threads.map(card),
      ]);
    }
    /** @type {(import("./lib/review/review-core.js").Row<ReviewThread> | { kind: "header", h: number } | { kind: "composer", key: string })[]} the
     *  diff's rows with the header and the composer mixed in */
    const rows = [{ h: HEIGHT.header, kind: "header" }, ...this.rowsOf(entry, diff.threads)];
    if (this.composer) {
      const at = this.composer.afterThread
        ? rows.findIndex((r) => r.kind === "thread" && r.thread.id === this.composer.afterThread)
        : this.composer.anchor.path === this.selected
          ? rows.findIndex((r) => r.kind === "line" && r.key === this.composer.key)
          : -1;
      if (at >= 0) rows.splice(at + 1, 0, { kind: "composer", key: "composer" });
    }
    const threads = new Map(diff.threads.map((th) => [th.id, th]));
    const drawn = this.near(this.scroll, rows, (r) =>
      r.kind === "line"
        ? this.lineRow(t, r)
        : r.kind === "hunk"
          ? this.hunkRow(t, r)
          : r.kind === "header"
            ? header
            : r.kind === "composer"
              ? this.composerCard(t)
              : card(threads.get(r.thread.id)),
    );
    if (this.pendingScroll && this.focusThread) {
      const at = this.children.get(`t${this.focusThread}`);
      if (at != null) this.scroll.scroll_to_item(at);
      this.pendingScroll = false;
    }
    return box([...drawn, this.plusPart(t)]);
  }

  /**
   * @param {Theme} t
   * @param {string} id
   * @param {import("./lib/ui/tokens.js").Color} border
   */
  cardFrame(t, id, border) {
    return v_flex()
      .id(id)
      .mx(12)
      .ml(116)
      .my(8)
      .rounded(RADIUS.menu)
      .overflow_hidden()
      .font_family(String(settings().ui_font ?? "Inter"))
      .bg(t.surface)
      .border_1()
      .border_color(border);
  }

  /**
   * @param {Theme} t
   * @param {Comment} c
   * @returns {El}
   */
  askCard(t, c) {
    const resolved = c.status === "resolved",
      focused = this.focusThread === c.id,
      field = this.followUps.get(c.id),
      busy = c.ai.some((q) => q.state === "asking");
    /** @type {(id: string, label: string, onClick: import("./lib/ui/controls.js").Handler) => El} */
    const link = (id, label, onClick) => button(`wr-${id}-${c.id}`, label, onClick, { kind: "ghost", size: "sm" });
    return this.cardFrame(t, `wr-card-${c.id}`, focused ? t.accent : t.input)
      .when(resolved && !focused, (el) => el.opacity(0.7))
      .child(
        h_flex()
          .px(12)
          .pt(10)
          .gap(6)
          .items_center()
          .child(icon("sparkles", { color: t.accent }))
          .child(div().font_semibold().child("Ask"))
          .child(
            div()
              .text_size(TEXT.meta)
              .text_color(t.dim)
              .truncate()
              .child(c.ai.at(-1)?.who ?? this.asker?.summary() ?? ""),
          )
          .child(div().flex_1())
          .child(link("tofix", "Make it a fix", (_e, cx) => this.turnIntoFix(c, cx)))
          .child(link("resolve", resolved ? "Reopen" : "Resolve", (_e, cx) => this.change(c, { status: resolved ? "asked" : "resolved" }, cx)))
          .child(
            link("del", "Delete", (_e, cx) => {
              this.followUps.get(c.id)?.release();
              this.followUps.delete(c.id);
              this.remove(c, cx);
            }),
          ),
      )
      .child(
        v_flex()
          .px(12)
          .py(8)
          .gap(10)
          .children(
            c.ai.map((q) =>
              v_flex()
                .gap(5)
                .child(div().whitespace_normal().font_medium().child(q.question))
                .child(
                  q.state === "asking"
                    ? h_flex()
                        .gap(6)
                        .items_center()
                        .text_color(t.dim)
                        .child(icon("sparkles", { size: ICON.sm }).loop("opacity", { from: 0.3, to: 1, period: 1200 }))
                        .child("Thinking…")
                    : q.error
                      ? div().p(8).rounded(RADIUS.menu).border_1().border_color(t.border).whitespace_normal().text_color(t.ansi1).child(q.error)
                      : TextView.markdown(`wr-ans-${q.id}`, q.answer ?? "").selectable(true),
                ),
            ),
          ),
      )
      .when(!resolved, (el) =>
        el.child(
          div()
            .id(`wr-follow-${c.id}`)
            .mx(10)
            .mb(10)
            .when(busy, (x) => x.opacity(0.6))
            .on_mouse_down("left", (_e, cx) => {
              cx.stop_propagation();
              this.followUpField(c, cx);
            })
            .child(
              field
                ? textarea(`wr-follow-field-${c.id}`, field)
                : div()
                    .h(HEIGHT.field)
                    .px(10)
                    .flex()
                    .items_center()
                    .cursor_text()
                    .rounded(RADIUS.control)
                    .border_1()
                    .border_color(t.input)
                    .bg(t.surface)
                    .text_size(TEXT.title)
                    .text_color(t.dim)
                    .child("Ask a follow-up…"),
            ),
        ),
      );
  }

  /**
   * @param {Theme} t
   * @param {Comment} c
   * @returns {El}
   */
  commentCard(t, c) {
    if (c.ai) return this.askCard(t, c);
    const draft = c.status === "draft",
      sent = c.status === "sent",
      resolved = c.status === "resolved";
    const fate = sent ? this.fates.get(c.id) : null;
    const focused = this.focusThread === c.id;
    const editing = this.editing.get(c.id);
    /** @type {(id: string, label: string, onClick: import("./lib/ui/controls.js").Handler) => El} */
    const link = (id, label, onClick) => button(`wr-${id}-${c.id}`, label, onClick, { kind: "ghost", size: "sm" });
    /** @type {El[]} */
    const actions = [];
    if (draft) {
      actions.push(
        link("kind", c.kind === "ask" ? "Make it a fix" : "Make it a question", (_e, cx) => this.change(c, { kind: c.kind === "ask" ? "fix" : "ask" }, cx)),
      );
      actions.push(link("edit", "Edit", (_e, cx) => this.startEdit(c, cx)));
      actions.push(link("del", "Delete", (_e, cx) => this.remove(c, cx)));
      if (this.waiting?.ids.includes(c.id))
        actions.push(
          link("unqueue", "Don’t send", (_e, cx) => {
            const ids = this.waiting.ids.filter((id) => id !== c.id);
            this.waiting = ids.length ? { ids } : null;
            this.redraw(cx);
          }),
        );
      else actions.push(link("now", "Send now", (_e, cx) => this.sendComments([c], cx)));
    } else if (sent) {
      if (c.kind === "ask" && c.reply) {
        actions.push(link("reply", "Reply", (_e, cx) => this.replyTo(c, cx)));
        actions.push(link("tofix", "Turn into fix", (_e, cx) => this.turnIntoFix(c, cx)));
      }
      actions.push(link("resolve", "Resolve", (_e, cx) => this.change(c, { status: "resolved" }, cx)));
      if (c.kind !== "ask") actions.push(link("again", "Send again", (_e, cx) => this.sendComments([c], cx)));
    } else actions.push(link("reopen", "Reopen", (_e, cx) => this.change(c, { status: c.sentAt ? "sent" : "draft" }, cx)));
    const reply = c.reply;
    const verdict =
      reply &&
      /** @type {Record<string, [string, "done" | "blocked" | "accent"]>} */ ({
        fixed: ["fixed", "done"],
        "not fixed": ["not fixed", "blocked"],
        answer: ["answer", "accent"],
      })[reply.verdict];
    return this.cardFrame(t, `wr-card-${c.id}`, focused ? t.accent : draft ? tint(t.ansi3, 0.45) : t.input)
      .when(resolved && !focused, (el) => el.opacity(0.7))
      .child(
        v_flex()
          .px(12)
          .py(10)
          .gap(6)
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .flex_wrap()
              .child(div().font_semibold().child("you"))
              .when(c.n != null, (el) => el.child(div().font_family(this.mono).text_size(TEXT.meta).text_color(t.dim).child(`#${c.n}`)))
              .child(tag(c.kind === "ask" ? "ask" : "fix"))
              .when(draft, (el) => el.child(pill(this.waiting?.ids.includes(c.id) ? "waiting to send" : "draft", "working")))
              .when(sent || resolved, (el) => el.child(resolved ? pill("resolved", "done") : tag(`sent ${ago(c.sentAt)}`)))
              .when(Boolean(fate) && c.kind !== "ask", (el) =>
                el.child(
                  pill(fate.gone ? "file gone" : fate.changed ? "code changed since" : "unchanged", fate.changed ? "done" : "working")
                    .id(`wr-fate-${c.id}`)
                    .tooltip(fate.changed ? "Probably fixed: check it and resolve" : "Probably not fixed: send it again"),
                ),
              )
              .when(c.sends > 1, (el) => el.child(div().text_size(TEXT.meta).text_color(t.dim).child(`sent ${c.sends}×`)))
              .child(div().flex_1())
              .when(!editing, (el) => el.children(actions)),
          )
          .child(
            editing
              ? v_flex()
                  .gap(6)
                  .child(textarea(`wr-edit-${c.id}`, editing, { focused: true }))
                  .child(
                    h_flex()
                      .gap(6)
                      .justify_end()
                      .child(link("edit-cancel", "Cancel", (_e, cx) => this.cancelEdit(c, cx)))
                      .child(button(`wr-edit-save-${c.id}`, "Save", (_e, cx) => this.saveEdit(c, cx), { kind: "primary", size: "sm", icon: "check" })),
                  )
              : TextView.markdown(`wr-md-${c.id}`, c.text).selectable(true),
          ),
      )
      .when(Boolean(reply), (el) =>
        el.child(
          v_flex()
            .px(12)
            .py(8)
            .gap(4)
            .border_t(1)
            .border_color(t.border)
            .bg(tint(t.background, 0.5))
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .child(icon("bot", { color: t.muted }))
                .child(div().font_semibold().text_color(t.muted).child("agent"))
                .child(pill(verdict[0], verdict[1]))
                .child(div().text_size(TEXT.meta).text_color(t.dim).child(ago(reply.at))),
            )
            .when(Boolean(reply.text), (el) => el.child(TextView.markdown(`wr-reply-${c.id}`, reply.text).selectable(true))),
        ),
      )
      .when(sent && this.awaits(c), (el) => el.child(div().px(12).pb(8).text_size(TEXT.meta).text_color(t.dim).child("Waiting for the agent's REVIEW: line…")));
  }

  /**
   * @param {Theme} t
   * @param {StoredSuggestion} s
   * @returns {El}
   */
  suggestionCard(t, s) {
    return this.cardFrame(t, `wr-sug-${s.id}`, tint(t.accent, 0.4)).child(
      v_flex()
        .px(12)
        .py(10)
        .gap(6)
        .child(
          h_flex()
            .gap(6)
            .items_center()
            .child(h_flex().gap(5).items_center().font_semibold().text_color(t.muted).child(icon("sparkles")).child("AI"))
            .child(pill(s.severity, SEVERITY[s.severity] ?? "idle"))
            .child(tag(s.kind === "ask" ? "ask" : "fix"))
            .child(div().flex_1())
            .child(button(`wr-dismiss-${s.id}`, "Dismiss", (_e, cx) => this.dismiss(s, cx), { kind: "ghost", size: "sm" }))
            .child(button(`wr-accept-${s.id}`, "Accept", (_e, cx) => this.accept(s, cx), { kind: "primary", size: "sm", icon: "check" })),
        )
        .child(TextView.markdown(`wr-sug-md-${s.id}`, s.text).selectable(true)),
    );
  }

  /**
   * @param {Theme} t
   * @returns {El}
   */
  composerCard(t) {
    const c = this.composer,
      busy = this.sending;
    const where = c.anchor.path ? `${c.anchor.oldLine ? `removed line ${c.anchor.oldLine}` : `line ${c.anchor.line}`}` : "general";
    return this.cardFrame(t, "wr-composer", t.accent)
      .child(
        div()
          .id("wr-composer-input")
          .m(10)
          .on_key_down((e, cx) => {
            if (e.key !== "enter" || !e.modifiers.alt || e.modifiers.platform || e.modifiers.control) return;
            cx.stop_propagation();
            this.submitComposer(false, cx, true);
          })
          .child(textarea("wr-composer-field", c.state, { focused: true })),
      )
      .child(
        h_flex()
          .px(10)
          .pb(10)
          .gap(6)
          .items_center()
          .child(div().text_size(TEXT.meta).text_color(t.dim).child(where))
          .child(div().flex_1())
          .child(button("wr-composer-cancel", "Cancel", (_e, cx) => this.closeComposer(cx), { kind: "ghost", size: "sm" }))
          .child(
            button("wr-composer-now", "Send now", (_e, cx) => this.submitComposer(true, cx), {
              kind: "ghost",
              size: "sm",
              disabled: busy || !this.agent() || c.empty,
            }),
          )
          .child(
            button("wr-composer-draft", "Add draft", (_e, cx) => this.submitComposer(false, cx), {
              kind: "primary",
              size: "sm",
              icon: "message-square",
              disabled: c.empty,
              tip: "⌘↵",
            }),
          )
          .child(
            button("wr-composer-ask", "Ask", (_e, cx) => this.submitComposer(false, cx, true), {
              kind: "ghost",
              size: "sm",
              icon: "sparkles",
              disabled: c.empty,
              tip: "Ask the AI reviewer now: the answer comes under the line  ⌥↵",
            }),
          ),
      );
  }

  /**
   * @param {Theme} t
   * @returns {El}
   */
  sidePanel(t) {
    const list = (this.state?.comments ?? []).filter((c) => c.status !== "resolved");
    const resolved = (this.state?.comments ?? []).length - list.length;
    /** @type {Record<string, number>} */
    const order = { draft: 0, asked: 1, sent: 1 };
    const items = [
      h_flex()
        .px(4)
        .pb(8)
        .items_center()
        .child(div().flex_1().font_semibold().child("Comments"))
        .child(
          button(
            "wr-side-general",
            "General",
            (_e, cx) => {
              this.selected = GENERAL;
              this.openComposer("general", null, cx);
            },
            { kind: "ghost", size: "sm", icon: "message-square" },
          ),
        ),
    ];
    for (const c of [...list].sort((a, b) => order[a.status] - order[b.status] || a.created - b.created)) {
      const fate = c.status === "sent" ? this.fates.get(c.id) : null;
      const status = c.ai
        ? c.ai.some((q) => q.state === "asking")
          ? "thinking…"
          : "answered"
        : c.status === "draft"
          ? "draft"
          : `sent${c.reply ? ` · agent: ${c.reply.verdict}` : fate ? ` · ${fate.changed ? "changed since" : "unchanged"}` : ""}`;
      const line = this.lineOf(c);
      items.push(
        v_flex()
          .id(`wr-side-${c.id}`)
          .p(8)
          .mb(6)
          .gap(3)
          .rounded(RADIUS.control)
          .border_1()
          .border_color(t.border)
          .cursor_pointer()
          .when(c.status !== "draft", (el) => el.opacity(0.75))
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.jump(c.path, c.id, cx))
          .child(
            div()
              .text_size(TEXT.meta)
              .text_color(t.dim)
              .truncate()
              .child(`${c.path ? `${c.path.split("/").pop()}${line ? `:${line}` : ""}` : "General"} · ${c.kind === "ask" ? "ask · " : ""}${status}`),
          )
          .child(div().text_size(TEXT.body).truncate().child(firstLine(c.text))),
      );
    }
    const sugg = this.state?.suggestions ?? [];
    if (sugg.length) {
      items.push(
        div()
          .px(4)
          .pt(4)
          .child(section("wr-s-sugg", "AI suggestions", { count: sugg.length })),
      );
      for (const s of sugg)
        items.push(
          v_flex()
            .id(`wr-side-${s.id}`)
            .p(8)
            .mb(6)
            .gap(3)
            .rounded(RADIUS.control)
            .border_1()
            .border_color(tint(t.accent, 0.33))
            .cursor_pointer()
            .hover((x) => x.bg(t.hover))
            .on_click((_e, cx) => this.jump(s.path, s.id, cx))
            .child(
              div()
                .text_size(TEXT.meta)
                .text_color(t.dim)
                .truncate()
                .child(`${s.path ? `${s.path.split("/").pop()}${s.line ? `:${s.line}` : ""}` : "General"} · ${s.severity}`),
            )
            .child(div().text_size(TEXT.body).truncate().child(firstLine(s.text))),
        );
    }
    if (!list.length && !sugg.length) items.push(div().px(4).py(6).text_color(t.dim).whitespace_normal().child("Hover a diff line and press + to comment."));
    if (resolved)
      items.push(
        button(
          "wr-show-resolved",
          this.showResolved ? `Hide resolved (${resolved})` : `Show resolved (${resolved})`,
          (_e, cx) => {
            this.showResolved = !this.showResolved;
            this.redraw(cx);
          },
          { kind: "ghost", size: "sm" },
        ),
      );
    items.push(
      div()
        .px(4)
        .pt(8)
        .text_size(TEXT.meta)
        .text_color(t.dim)
        .whitespace_normal()
        .child("The agent gets one message: path:line, the code around it and each comment; questions are marked “answer, don't change code”."),
    );
    return this.scrollBox("wr-side", items, { p: 10 }).w(280).flex_none();
  }

  // Over the review as a popover under its button; Esc and a click beside it close it.
  /**
   * @param {Theme} t
   * @param {() => void} close
   * @returns {El}
   */
  aiPanel(t, close) {
    const ai = this.ai;
    return v_flex()
      .id("wr-ai-layer")
      .size_full()
      .p(14)
      .gap(12)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .overflow_y_scrollbar()
      .child(div().text_size(TEXT.title).font_semibold().child("AI review"))
      .child(
        div()
          .text_size(TEXT.meta)
          .text_color(t.muted)
          .whitespace_normal()
          .child(
            `A second agent reads ${this.scopeLabel(this.state.scope).toLowerCase()} with the project's AGENTS.md / CLAUDE.md, read-only and without a UI. Its remarks come back as suggestions to accept or dismiss.`,
          ),
      )
      .child(ai.picker.render(t, "wr-ai"))
      .when(Boolean(ai.error), (el) => el.child(div().text_color(t.ansi1).whitespace_normal().child(ai.error)))
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(button("wr-ai-cancel", "Cancel", () => close(), { kind: "ghost" }))
          .child(
            button(
              "wr-ai-run",
              "Run review",
              (_e, cx) => {
                if (this.runAi()) close();
                else cx.notify();
              },
              { kind: "primary", icon: "play" },
            ),
          ),
      );
  }

  /**
   * @param {Theme} t
   * @param {() => void} close
   * @returns {El}
   */
  startPanel(t, close) {
    const n = this.drafts().length,
      launch = this.launch;
    return v_flex()
      .id("wr-start-layer")
      .size_full()
      .p(14)
      .gap(12)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .overflow_y_scrollbar()
      .child(div().text_size(TEXT.title).font_semibold().child("Start an agent in this worktree"))
      .child(
        div()
          .text_size(TEXT.meta)
          .text_color(t.muted)
          .whitespace_normal()
          .child(
            n
              ? `It opens in a new tab and gets your ${n} comment${n > 1 ? "s" : ""} as its first message.`
              : "It opens in a new tab. The review finds it by itself.",
          ),
      )
      .child(launch.picker.render(t, "wr-start"))
      .when(Boolean(launch.error), (el) => el.child(div().text_color(t.ansi1).child(launch.error)))
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(button("wr-start-cancel", "Cancel", () => close(), { kind: "ghost" }))
          .child(
            button(
              "wr-start-go",
              n ? `Start with ${n} comment${n > 1 ? "s" : ""}` : "Start",
              (_e, cx) => {
                if (this.startAgent()) close();
                else cx.notify();
              },
              { kind: "primary", icon: "play" },
            ),
          ),
      );
  }
}
