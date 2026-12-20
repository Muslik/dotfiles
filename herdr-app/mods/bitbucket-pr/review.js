import { div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { props, settings, run, spaces, agents, checking, appHome, closeOverlay, nextCommand } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import {
  readToken,
  loadChanges,
  loadDiff,
  loadThreads,
  setResolved,
  countsAsOpen,
  downloadRaw,
  loadReview,
  pendingComments,
  createComment,
  editComment,
  deleteComment,
  loadPrState,
  mySlug,
  finishReview,
  discardReview,
  setStatus,
} from "./lib/clients/bitbucket.js";
import { DiffReview, fileTree, highlightDiff, plain, IMAGE } from "./lib/review/review-core.js";
import { HEIGHT, ICON, RADIUS, TEXT, colors, mono, tint } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { avatar, button, empty, failure, iconButton, loading, pill, radio, section, segments, textarea, textareaState } from "./lib/ui/controls.js";
import { confirm } from "./lib/ui/dialog.js";
import { openDialog } from "./lib/ui/popover.js";
import { chooser } from "./task.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof colors>} Theme
 * @typedef {import("./lib/clients/bitbucket.js").PrRef} PrRef
 * @typedef {import("./lib/clients/bitbucket.js").PrThread} PrThread
 * @typedef {import("./lib/clients/bitbucket.js").PrComment} PrComment
 * @typedef {import("./lib/clients/bitbucket.js").PrDiff} PrDiff
 * @typedef {import("./lib/clients/bitbucket.js").BbAnchor} BbAnchor
 * @typedef {import("./lib/review/review-core.js").DiffLine} DiffLine
 * @typedef {import("./lib/review/review-core.js").DirRow} DirRow
 * @typedef {import("./lib/review/review-core.js").TreeRow<PrFile>} TreeRow
 * @typedef {{ key: string, h?: number, el: () => El }} ListItem a row the file list adds: a heading, a placeholder
 * @typedef {import("./lib/review/review-core.js").Row<PrThread> | { kind: "header", h: number } | { kind: "composer", key: string }} DiffRow
 *   a row of the diff: the laid out diff's, the file's header and the comment being written
 * @typedef {import("./lib/config/workbench.js").Services} Services
 * @typedef {Awaited<ReturnType<typeof loadChanges>>[number]} PrFile a changed file of the PR
 * @typedef {Awaited<ReturnType<typeof loadPrState>>} PrState the head commit, the reviewers' statuses and the author
 * @typedef {ReturnType<typeof textareaState>} Textarea
 * @typedef {import("./lib/clients/bitbucket.js").ReviewMeta} ReviewMeta
 * @typedef {import("./lib/config/state.js").ReviewGoto} Goto
 * @typedef {{ goto: "bitbucket-pr.review-goto", token: "bitbucket-pr.token-version", ask: "bitbucket-pr.ask" }} ReviewKeys
 *   the shared keys the window reads and writes
 * @typedef {{ key: string, anchor: BbAnchor, state: Textarea }} Composer a line comment being written: its diff line's key
 * @typedef {{ state: Textarea | null, close: (() => void) | null, redraw: (() => void) | null, status: string }} Finishing
 *   the Finish review dialog: its summary, its close, a redraw of its copy and the verdict picked
 * @typedef {"APPROVED" | "NEEDS_WORK" | "UNAPPROVED"} Verdict
 */

const GENERAL = "\u0000general";
const OUTDATED = "\u0000outdated";
/** @param {string} key */
const isPseudo = (key) => key === GENERAL || key === OUTDATED;
/** @type {Record<string, [string, "ansi1" | "ansi2" | "ansi3" | "ansi4"]>} */
const STATUS = { ADD: ["A", "ansi2"], DELETE: ["D", "ansi1"], MODIFY: ["M", "ansi3"], RENAME: ["R", "ansi4"], MOVE: ["R", "ansi4"], COPY: ["C", "ansi4"] };
/** @param {PrComment} c @returns {PrComment[]} */
const flatten = (c) => [c, ...c.replies.flatMap(flatten)];
/** @param {PrRef | null | undefined} a @param {PrRef | null | undefined} b */
const sameRef = (a, b) => a && b && a.project === b.project && a.repo === b.repo && a.id === b.id;

const MOVED = new Set(["RENAME", "MOVE"]);

export { layoutRows } from "./lib/review/review-core.js";
export { fileTree, highlightDiff };

/**
 * The review window of a Bitbucket PR: changed files, diffs with their threads, replies, resolves and my review
 * (draft comments, a verdict).
 * @extends {DiffReview<PrFile, PrDiff>}
 */
export class ReviewView extends DiffReview {
  /**
   * @param {Cx} cx
   * @param {{ key: ReviewKeys, config: () => Services, ago: (ms: number) => string }} options
   * @param {ReviewMeta} [p] the PR to show: the window's props by default
   */
  constructor(cx, { key, config, ago }, p = /** @type {ReviewMeta} */ (props()?.pr) ?? {}) {
    super();
    this.watchScroll(cx);
    this.KEY = key;
    this.config = config;
    this.ago = ago;
    this.meta = p;
    this.ref = p.ref;
    // A goto names its tab: the panel points the review pane of the tab it was clicked in, not every one.
    /** @type {"bitbucket-pr.review-goto" | `bitbucket-pr.review-goto.${string}`} */
    this.gotoKey = p.tab ? `${key.goto}.${p.tab}` : key.goto;
    // My review: the draft threads Bitbucket keeps for me, and the line comment being written.
    /** @type {PrThread[]} */
    this.draft = [];
    this.reviewMode = false;
    /** @type {Composer | null} */
    this.composer = null;
    /** @type {Map<number, Textarea>} */
    this.editing = new Map(); // comment id -> its text being edited
    /** @type {Finishing | null} */
    this.finishing = null;
    /** @type {PrState | null} */
    this.prState = null;
    /** @type {string | null} */
    this.slug = null;
    /** @type {string | null} */
    this.writing = null; // the write running now ("Edit", "Publish review", …)
    this.loading = false;
    this.reload = false;
    this.placeOnLoad = false;
    /** @type {`bitbucket-pr.review-state.${string}`} */
    this.stateKey = `bitbucket-pr.review-state.${p.tab ?? "any"}`;
    this.handle = cx.focus_handle();
    this.born = Date.now();
    this.choose = chooser(cx);
    if (!checking()) {
      this.handle.focus();
      cx.spawn(async (cx) => {
        for (;;) {
          const command = await nextCommand();
          if (command === "minimize" && Date.now() - this.born > 1500) this.minimize();
          else if (command === "next") this.step(1, cx);
          else if (command === "prev") this.step(-1, cx);
        }
      });
    }
    /** @type {PrThread[] | null} */
    this.threads = null;
    /** @type {"all" | "threads"} */
    this.filter = "all";
    this.showResolved = true;
    /** @type {Map<number, Textarea>} */
    this.replying = new Map(); // thread id -> its reply being written
    /** @type {Set<number>} */
    this.busy = new Set(); // threads with a write running
    this.error = null;
    /** @type {number | null} */
    this.focusThread = null;
    this.pendingScroll = false;
    /** @type {number | null} */
    this.gotoSeen = null;
    // Reopened after a minimize: come back to the same file, with all files listed.
    const saved = shared(this.stateKey);
    if (saved && sameRef(saved.ref, this.ref)) {
      this.selected = saved.selected ?? null;
      this.showResolved = saved.showResolved ?? this.showResolved;
      this.collapsed = new Set(saved.collapsed ?? []);
    }
    this.applyGoto(shared(this.gotoKey), true);
    if (!checking()) this.load(cx);
  }

  /** The Bitbucket token; rejects without one. @returns {Promise<string>} */
  async token() {
    const token = await readToken(this.config().server);
    if (!token) throw new Error("No Bitbucket token: open the PR panel settings");
    return token;
  }

  /** Loads the files, threads, my draft, the PR state and who I am. @param {Cx} cx */
  load(cx) {
    this.loading = true;
    this.error = null;
    const gen = ++this.gen;
    cx.spawn(async (cx) => {
      try {
        const token = await this.token(),
          server = this.config().server;
        const [files, threads, draft, prState, slug] = await Promise.all([
          loadChanges(server, token, this.ref),
          loadThreads(server, token, this.ref),
          loadReview(server, token, this.ref).catch(() => /** @type {PrThread[]} */ ([])),
          loadPrState(server, token, this.ref).catch(() => /** @type {PrState | null} */ (null)),
          this.slug ? this.slug : mySlug(server, token).catch(() => /** @type {string | null} */ (null)),
        ]);
        if (gen !== this.gen) return;
        this.files = files;
        this.threads = threads;
        this.draft = draft;
        this.prState = prState;
        this.slug = slug;
        this.tree = fileTree(files);
        // A goto that arrived before the file list: its file may have left the PR since the comment.
        if (this.placeOnLoad && this.focusThread) {
          const th = threads.find((x) => x.id === this.focusThread);
          if (th) this.selected = this.placeOf(th);
          this.placeOnLoad = false;
        }
        if (this.selected && !isPseudo(this.selected) && !files.some((f) => f.path === this.selected)) {
          this.selected = this.outdatedThreads().some((th) => th.path === this.selected) ? OUTDATED : null;
        }
        if (!this.selected) this.selectFirst();
      } catch (e) {
        if (gen !== this.gen) return;
        this.error = this.describe(e);
      }
      this.loading = false;
      this.redraw(cx);
    });
  }

  /** An error as text: Bitbucket's detail, else its message. @param {any} e @returns {string} */
  describe(e) {
    return e?.detail ?? String(e?.message ?? e);
  }

  /**
   * Shows the thread the panel asked for, switching PRs when it is another one.
   * @param {Goto | null | undefined} goto
   * @param {boolean} initial on construction: the PR is the props' already
   */
  applyGoto(goto, initial) {
    if (!goto || goto.at === this.gotoSeen) return;
    this.gotoSeen = goto.at;
    if (!initial && goto.ref && !sameRef(goto.ref, this.ref)) {
      this.ref = goto.ref;
      if (goto.meta) this.meta = { ...goto.meta, tab: this.meta.tab };
      this.files = this.threads = this.tree = null;
      this.diffs.clear();
      this.images.clear();
      for (const state of this.replying.values()) state?.release();
      this.replying.clear();
      this.selected = null;
      this.gen++;
      this.reload = true;
    }
    if (goto.comment) {
      this.selected = this.files ? this.placeOf({ path: goto.path }) : (goto.path ?? GENERAL);
      this.placeOnLoad = !this.files;
      this.focusThread = goto.comment;
      this.pendingScroll = true;
    }
  }

  /** Selects the first file with an open thread, else the first file, else the PR comments. */
  selectFirst() {
    const open = (this.threads ?? []).filter(countsAsOpen);
    const withOpen = this.visibleFiles().find((f) => open.some((th) => th.path === f.path));
    this.selected = withOpen?.path ?? this.visibleFiles()[0]?.path ?? (this.generalThreads().length ? GENERAL : null);
  }

  /** @param {string} path @returns {PrThread[]} */
  threadsFor(path) {
    return (this.threads ?? []).filter((th) => th.path === path);
  }

  /** Where a thread is listed: its file, Outdated or General. @param {{ path?: string | null }} th @returns {string} */
  placeOf(th) {
    if (!th.path) return GENERAL;
    return (this.files ?? []).some((f) => f.path === th.path) ? th.path : OUTDATED;
  }

  /** Threads on files no longer in the PR. @returns {PrThread[]} */
  outdatedThreads() {
    const paths = new Set((this.files ?? []).map((f) => f.path));
    return (this.threads ?? []).filter((th) => th.path && !paths.has(th.path));
  }

  /** Threads on the PR, not on a file. @returns {PrThread[]} */
  generalThreads() {
    return (this.threads ?? []).filter((th) => !th.path);
  }

  /** The files the filter shows. @returns {PrFile[]} */
  visibleFiles() {
    const files = this.files ?? /** @type {PrFile[]} */ ([]);
    return this.filter === "threads" ? files.filter((f) => this.threadsFor(f.path).length) : files;
  }

  // Every open thread in file-tree order, then by line: what ↑/↓ walks through.
  /** @returns {PrThread[]} */
  openThreads() {
    const ordered = this.tree
      ? this.tree(new Set())
          .filter((r) => r.kind === "file")
          .map((r) => r.file)
      : (this.files ?? []);
    const order = new Map(ordered.map((f, i) => [f.path, i]));
    return (this.threads ?? []).filter(countsAsOpen).sort((a, b) => (order.get(a.path) ?? 1e9) - (order.get(b.path) ?? 1e9) || (a.line ?? 0) - (b.line ?? 0));
  }

  /** Shows the next (1) or previous (-1) open thread. @param {number} dir @param {Cx} cx */
  step(dir, cx) {
    const list = this.openThreads();
    if (!list.length) return;
    const at = list.findIndex((th) => th.id === this.focusThread);
    const next = at < 0 ? list[dir > 0 ? 0 : list.length - 1] : list[(at + dir + list.length) % list.length];
    this.selected = this.placeOf(next);
    this.focusThread = next.id;
    this.pendingScroll = true;
    this.redraw(cx);
  }

  /** @returns {string} */
  liveKey() {
    return JSON.stringify([shared(this.gotoKey), shared(this.KEY.token)]);
  }

  /** @param {string} path @returns {Promise<PrDiff>} */
  async fetchDiff(path) {
    return loadDiff(this.config().server, await this.token(), this.ref, path, this.srcPathOf(path));
  }

  /** @param {string} path @param {PrDiff} diff @param {Cx} cx */
  onDiff(path, diff, cx) {
    if (diff.binary && IMAGE.test(path)) this.loadImages(path, diff, cx);
  }

  /** A moved file's old path, else null. @param {string} path @returns {string | null} */
  srcPathOf(path) {
    const f = (this.files ?? []).find((x) => x.path === path);
    return f && MOVED.has(f.type) && f.from && f.from !== f.path ? f.from : null;
  }

  // Before/after of an image: each side downloaded once per commit into the app's data folder.
  /** @param {string} path @param {PrDiff} diff @param {Cx} cx */
  loadImages(path, diff, cx) {
    const type = (this.files ?? []).find((f) => f.path === path)?.type;
    /** @type {["before" | "after", string | false | null, string][]} */
    const sides = [
      ["before", type !== "ADD" && diff.fromHash, this.srcPathOf(path) ?? path],
      ["after", type !== "DELETE" && diff.toHash, path],
    ];
    /** @type {{ before?: string, after?: string, error?: string }} */
    const entry = { before: null, after: null, error: null };
    this.images.set(path, entry);
    for (const [side, hash, file] of sides) {
      if (!hash) continue;
      const rel = `data/bitbucket-pr/img/${hash.slice(0, 12)}/${file.replace(/[^A-Za-z0-9._-]+/g, "_")}`;
      cx.spawn(async (cx) => {
        try {
          await downloadRaw(this.config().server, this.ref, file, hash, `${appHome()}/${rel}`);
          entry[side] = rel;
        } catch (e) {
          entry.error = `Couldn’t load the ${side} image: ${this.describe(e)}`;
        }
        this.redraw(cx);
      });
    }
  }

  // After a reply or a resolve: refetch the threads and the open file's diff, and nudge the panel.
  /** @param {Cx} cx */
  refreshAfterChange(cx) {
    const path = this.selected;
    cx.spawn(async (cx) => {
      try {
        const token = await this.token(),
          server = this.config().server;
        [this.threads, this.draft, this.prState] = await Promise.all([
          loadThreads(server, token, this.ref),
          loadReview(server, token, this.ref).catch(() => this.draft),
          loadPrState(server, token, this.ref).catch(() => this.prState),
        ]);
        if (path && !isPseudo(path)) {
          const diff = await loadDiff(server, token, this.ref, path, this.srcPathOf(path));
          this.setDiff(path, diff, (await highlightDiff(diff, path)) ?? plain(diff));
        }
      } catch (e) {
        this.error = this.describe(e);
      }
      setShared(this.KEY.ask, Date.now());
      this.redraw(cx);
    });
  }

  /** Opens a reply field under the thread. @param {PrThread} th @param {Cx} cx */
  startReply(th, cx) {
    if (this.replying.has(th.id)) return;
    const state = textareaState({ placeholder: "Reply…  ⌘↵ to send", minRows: 2, maxRows: 10 });
    state.on("submit", (_e, cx) => this.sendReply(th, cx));
    this.replying.set(th.id, state);
    state.focus();
    this.redraw(cx);
  }

  /** @param {PrThread} th @param {Cx} cx */
  cancelReply(th, cx) {
    this.replying.get(th.id)?.release();
    this.replying.delete(th.id);
    this.redraw(cx);
  }

  /** Sends the thread's reply (pending while reviewing). @param {PrThread} th @param {Cx} cx */
  sendReply(th, cx) {
    const state = this.replying.get(th.id);
    const text = state?.value().trim();
    if (!text || this.busy.has(th.id)) return;
    this.busy.add(th.id);
    this.redraw(cx);
    cx.spawn(async (cx) => {
      try {
        await createComment(this.config().server, await this.token(), this.ref, { text, parentId: th.id, pending: this.reviewing() });
        this.cancelReply(th, cx);
        this.refreshAfterChange(cx);
      } catch (e) {
        this.error = `Reply failed: ${this.describe(e)}`;
      }
      this.busy.delete(th.id);
      this.redraw(cx);
    });
  }

  /** Resolves or reopens the thread. @param {PrThread} th @param {Cx} cx */
  toggleResolved(th, cx) {
    if (this.busy.has(th.id)) return;
    this.busy.add(th.id);
    this.redraw(cx);
    cx.spawn(async (cx) => {
      try {
        await setResolved(this.config().server, await this.token(), this.ref, th.id, !th.resolved);
        this.refreshAfterChange(cx);
      } catch (e) {
        this.error = `${th.resolved ? "Reopen" : "Resolve"} failed: ${this.describe(e)}`;
      }
      this.busy.delete(th.id);
      this.redraw(cx);
    });
  }

  /** My pending comments. @returns {number} */
  draftCount() {
    return pendingComments(this.draft).length;
  }

  /** A review is going on: started, or with pending comments. @returns {boolean} */
  reviewing() {
    return this.reviewMode || this.draftCount() > 0;
  }

  // Bitbucket refuses a verdict from the PR's author.
  /** @returns {boolean} */
  mine() {
    return Boolean(this.slug) && this.prState?.authorSlug === this.slug;
  }

  /** My verdict on the PR, or null. @returns {string | null} */
  myStatus() {
    return (this.slug && this.prState?.statuses?.[this.slug]) || null;
  }

  // Runs one write against Bitbucket, then refreshes the threads, the draft and the open diff.
  /**
   * @param {string} label what it is called in the buttons and the error
   * @param {(server: string, token: string) => Promise<unknown>} job
   * @param {Cx} cx
   * @param {() => void} [after] after it succeeded
   */
  write(label, job, cx, after) {
    if (this.writing) return;
    this.writing = label;
    this.finishing?.redraw?.();
    this.redraw(cx);
    cx.spawn(async (cx) => {
      try {
        await job(this.config().server, await this.token());
        after?.();
        this.refreshAfterChange(cx);
      } catch (e) {
        this.error = `${label} failed: ${this.describe(e)}`;
      }
      this.writing = null;
      this.finishing?.redraw?.();
      this.redraw(cx);
    });
  }

  // The anchor Bitbucket wants for a diff line: added and context lines on the new side, removed on the old.
  /** @param {DiffLine} line @returns {BbAnchor} */
  anchorFor(line) {
    const entry = this.diffs.get(this.selected);
    const removed = line.type === "REMOVED";
    /** @type {BbAnchor} */
    const anchor = {
      path: this.selected,
      line: removed ? line.source : line.destination,
      lineType: line.type,
      fileType: removed ? "FROM" : "TO",
      diffType: "EFFECTIVE",
      fromHash: entry?.diff?.fromHash,
      toHash: entry?.diff?.toHash,
    };
    const src = this.srcPathOf(this.selected);
    if (src) anchor.srcPath = src;
    return anchor;
  }

  /** Opens the line comment field under a diff line. @param {string} key @param {DiffLine} line @param {Cx} cx */
  openComposer(key, line, cx) {
    if (this.composer?.key === key && this.composer.anchor.path === this.selected) return;
    this.composer?.state.release();
    const state = textareaState({ placeholder: "Leave a comment…  ⌘↵ adds it", minRows: 3, maxRows: 12 });
    state.on("submit", (_e, cx) => this.submitComposer(this.reviewing(), cx));
    state.focus();
    this.composer = { key, anchor: this.anchorFor(line), state };
    this.redraw(cx);
  }

  /** @param {Cx} cx */
  closeComposer(cx) {
    this.composer?.state.release();
    this.composer = null;
    this.redraw(cx);
  }

  /** Posts the line comment, now or into my review. @param {boolean} pending @param {Cx} cx */
  submitComposer(pending, cx) {
    const c = this.composer;
    const text = c?.state.value().trim();
    if (!text) return;
    this.write(
      pending ? "Add to review" : "Comment",
      (server, token) => createComment(server, token, this.ref, { text, anchor: c.anchor, pending }),
      cx,
      () => {
        if (pending) this.reviewMode = true;
        this.closeComposer(cx);
      },
    );
  }

  /** Opens a pending comment's text for editing. @param {PrComment} c @param {Cx} cx */
  startEdit(c, cx) {
    if (this.editing.has(c.id)) return;
    const state = textareaState({ value: c.text, minRows: 2, maxRows: 12 });
    state.focus();
    this.editing.set(c.id, state);
    this.redraw(cx);
  }

  /** @param {PrComment} c @param {Cx} cx */
  cancelEdit(c, cx) {
    this.editing.get(c.id)?.release();
    this.editing.delete(c.id);
    this.redraw(cx);
  }

  /** @param {PrComment} c @param {Cx} cx */
  saveEdit(c, cx) {
    const text = this.editing.get(c.id)?.value().trim();
    if (!text) return;
    this.write(
      "Edit",
      (server, token) => editComment(server, token, this.ref, c.id, c.version, text),
      cx,
      () => this.cancelEdit(c, cx),
    );
  }

  /** @param {PrComment} c @param {Cx} cx */
  deletePending(c, cx) {
    this.write("Delete", (server, token) => deleteComment(server, token, this.ref, c.id, c.version), cx);
  }

  // A dialog over the window: its summary field is made in the dialog's copy (setup); the publish runs in this one.
  /** @param {string | null} status the verdict to start with (null: my current one) @param {Cx} cx */
  openFinish(status, cx) {
    if (this.finishing) return;
    const f = (this.finishing = /** @type {Finishing} */ ({
      state: null,
      close: null,
      redraw: null,
      status: status ?? (this.myStatus() === "APPROVED" ? "APPROVED" : "UNAPPROVED"),
    }));
    openDialog(
      "rv-finish",
      ({ close, state }) => {
        f.close = close;
        return this.finishDialog(colors(), f, state.summary);
      },
      {
        width: 560,
        height: 560,
        setup: (cx) => {
          const summary = textareaState({ placeholder: "Summary (optional)…", minRows: 3, maxRows: 8 });
          f.state = summary;
          f.redraw = chooser(cx)(() => {});
          return { summary };
        },
        onClose: () => {
          f.state?.release();
          if (this.finishing === f) this.finishing = null;
        },
      },
    );
    this.redraw(cx);
  }

  /** Closes the Finish review dialog. */
  closeFinish() {
    this.finishing?.close?.();
  }

  /** Publishes my review with the dialog's summary and verdict. @param {Cx} cx */
  publish(cx) {
    const f = this.finishing;
    if (!f?.state) return;
    const text = f.state.value().trim();
    this.write(
      "Publish review",
      (server, token) => finishReview(server, token, this.ref, this.mine() ? { text } : { text, status: f.status, commit: this.prState?.latestCommit }),
      cx,
      () => {
        this.reviewMode = false;
        this.closeFinish();
      },
    );
  }

  /** Discards my review, asking first when it has pending comments. @param {Cx} cx */
  discard(cx) {
    const drafts = this.draftCount();
    cx.spawn(async (cx) => {
      const yes =
        !drafts ||
        (await confirm({
          title: `Discard ${drafts} pending comment${drafts === 1 ? "" : "s"}?`,
          text: "They are deleted from your review; nobody has seen them.",
          ok: "Discard",
          danger: true,
        }));
      if (yes)
        this.write(
          "Discard review",
          (server, token) => discardReview(server, token, this.ref),
          cx,
          () => {
            this.reviewMode = false;
          },
        );
    });
  }

  // Approve / Needs work: with a draft, finishing the review carries the verdict; without one it is
  // set directly, and pressing the current verdict again withdraws it.
  /** @param {Verdict} status @param {Cx} cx */
  verdict(status, cx) {
    if (this.draftCount() > 0) return this.openFinish(status, cx);
    if (!this.slug) {
      this.error = "Couldn’t tell who you are in Bitbucket to set the status";
      this.redraw(cx);
      return;
    }
    const next = this.myStatus() === status ? "UNAPPROVED" : status;
    this.write(
      next === "APPROVED" ? "Approve" : next === "NEEDS_WORK" ? "Needs work" : "Withdraw status",
      (server, token) => setStatus(server, token, this.ref, this.slug, next, this.prState?.latestCommit),
      cx,
    );
  }

  /** Keeps the selection for the next open and closes the window. */
  minimize() {
    setShared(this.stateKey, { ref: this.ref, selected: this.selected, showResolved: this.showResolved, collapsed: [...this.collapsed] });
    closeOverlay(props()?.overlay);
  }

  /** The thread in Bitbucket, or null. @param {PrThread} th @returns {string | null} */
  threadUrl(th) {
    return this.meta.url ? `${this.meta.url}/overview?commentId=${th.id}` : null;
  }

  // Puts the thread into the agent's input without pressing Enter, so the person adds the ask.
  /** @param {PrThread} th @param {Cx} cx */
  addToAgent(th, cx) {
    const space = spaces().find((s) => s.active);
    const tab = space?.tabs.find((tb) => tb.active)?.id;
    const agent = agents().find((a) => a.tab === tab) ?? agents().find((a) => a.space === space?.id);
    if (!agent) {
      this.error = "No agent in this space to hand the thread to";
      this.redraw(cx);
      return;
    }
    const where = th.path ? `${th.path}${th.line ? `:${th.line}` : ""}` : "общий комментарий";
    const quote = flatten(th)
      .map((c) => `> ${c.author}: ${c.text.replace(/\n/g, "\n> ")}`)
      .join("\n>\n");
    const text = `Тред ревью PR #${this.ref.id} — ${where}\n${this.threadUrl(th) ?? ""}\n${quote}\n\n`;
    cx.write_to_clipboard(text);
    run("pane.focus", { terminal: agent.address });
    run("terminal.paste");
  }

  /** @param {Cx} cx @returns {El} */
  render(cx) {
    this.applyGoto(shared(this.gotoKey), false);
    if (this.reload) {
      this.reload = false;
      this.load(cx);
    }
    const t = colors();
    this.t = t;
    this.mono = mono();
    this.ensureDiff(this.selected, cx);
    // A window is dragged by any press the mod doesn't stop: only the top bar moves it.
    const stop = (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => cx.stop_propagation();
    return v_flex()
      .id("pr-review")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .bg(t.background)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        cx.stop_propagation();
        if (this.composer) this.closeComposer(cx);
        else if (!this.replying.size && !this.editing.size) this.minimize();
      })
      .child(this.topBar(t))
      .when(Boolean(this.error), (el) => el.child(this.errorBar(t)))
      .child(
        h_flex()
          .id("rv-body")
          .flex_1()
          .min_h(0)
          .on_mouse_down("left", stop)
          .child(this.treePart(t, 260))
          .child(div().w(1).h_full().bg(t.border))
          .child(this.diffPart(t, cx)),
      );
  }

  /** The title row and the tools row. @param {Theme} t @returns {El} */
  topBar(t) {
    const all = this.files?.length ?? 0;
    const withThreads = (this.files ?? []).filter((f) => this.threadsFor(f.path).length).length;
    const open = this.openThreads().length;
    // The title row drags the window; the tools row keeps its presses.
    return v_flex()
      .flex_none()
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .h(HEIGHT.header)
          .px(12)
          .gap(8)
          .items_center()
          .child(icon("git-pull-request", { color: t.muted }))
          .child(
            div()
              .font_medium()
              .child(`#${this.ref?.id ?? ""}`),
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_color(t.muted)
              .child(this.meta.title ?? ""),
          )
          .child(
            div()
              .font_family(this.mono)
              .text_size(TEXT.meta)
              .text_color(t.dim)
              .truncate()
              .max_w(360)
              .child(this.meta.from ? `${this.meta.from} → ${this.meta.to}` : ""),
          ),
      )
      .child(
        h_flex()
          .id("rv-tools")
          .h(HEIGHT.header)
          .px(10)
          .gap(8)
          .items_center()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(
            segments(
              "rv-filter",
              [
                { value: "all", label: "All files", count: all },
                { value: "threads", label: "With threads", count: withThreads },
              ],
              this.filter,
              (value, cx) => {
                this.filter = value;
                this.redraw(cx);
              },
            ),
          )
          .child(
            div()
              .ml(6)
              .text_color(open ? t.ansi3 : t.dim)
              .child(open ? `${open} unresolved` : "No open threads"),
          )
          .child(iconButton("rv-prev", "chevron-up", "Previous unresolved", (_e, cx) => this.step(-1, cx)))
          .child(iconButton("rv-next", "chevron-down", "Next unresolved", (_e, cx) => this.step(1, cx)))
          .child(div().flex_1())
          .children(this.reviewControls(t))
          .child(div().w(1).h(HEIGHT.badge).bg(t.border))
          .child(
            button(
              "rv-resolved",
              this.showResolved ? "Hide resolved" : "Show resolved",
              (_e, cx) => {
                this.showResolved = !this.showResolved;
                this.redraw(cx);
              },
              { kind: "ghost", icon: this.showResolved ? "check" : undefined },
            ),
          )
          .child(
            iconButton("rv-refresh", "refresh-cw", "Refresh", (_e, cx) => {
              this.diffs.clear();
              this.load(cx);
              this.redraw(cx);
            }),
          )
          .when(Boolean(this.meta.url), (el) => el.child(iconButton("rv-open", "external-link", "Open in Bitbucket", (_e, cx) => cx.open_url(this.meta.url))))
          .child(iconButton("rv-minimize", "minimize-2", "Minimize (Esc)", () => this.minimize())),
      );
  }

  /** The file tree, then Outdated and General. @param {Theme} t @returns {El} */
  fileList(t) {
    const files = this.visibleFiles();
    const general = this.generalThreads();
    /** @param {PrThread[]} threads */
    const badge = (threads) => {
      const open = threads.filter(countsAsOpen).length;
      if (!threads.length) return null;
      return h_flex()
        .gap(3)
        .items_center()
        .flex_none()
        .text_size(TEXT.meta)
        .text_color(open ? t.ansi3 : t.dim)
        .child(icon("message-square", { size: ICON.sm }))
        .child(String(open || threads.length));
    };
    /**
     * @param {string} id @param {string} key what selecting it selects @param {string} label @param {string} dir
     * @param {[string, "ansi1" | "ansi2" | "ansi3" | "ansi4"] | null} status @param {PrThread[]} threads
     */
    const row = (id, key, label, dir, status, threads) => {
      const b = badge(threads);
      return h_flex()
        .id(id)
        .h(HEIGHT.row)
        .px(8)
        .gap(7)
        .items_center()
        .rounded(RADIUS.control)
        .cursor_pointer()
        .text_size(TEXT.body)
        .when(this.selected === key, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          this.selected = key;
          this.focusThread = null;
          this.redraw(cx);
        })
        .child(
          div()
            .w(12)
            .flex_none()
            .text_size(TEXT.meta)
            .font_semibold()
            .text_color(status ? t[status[1]] : t.dim)
            .child(status?.[0] ?? ""),
        )
        .child(
          h_flex().flex_1().min_w(0).child(div().min_w(0).truncate().text_color(t.dim).child(dir)).child(div().flex_none().max_w(200).truncate().child(label)),
        )
        .when(Boolean(b), (el) => el.child(b));
    };
    // One pass: the threads under every folder and on every file.
    const visible = new Set(files.map((f) => f.path));
    /** @type {Map<string, PrThread[]>} */
    const threadsUnder = new Map(),
      /** @type {Map<string, PrThread[]>} */
      byPath = new Map();
    /** @param {string} path */
    const ancestors = (path) => {
      const parts = path.split("/");
      return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join("/"));
    };
    for (const th of this.threads ?? []) {
      if (!th.path) continue;
      if (!byPath.has(th.path)) byPath.set(th.path, []);
      byPath.get(th.path).push(th);
      for (const d of ancestors(th.path)) {
        if (!threadsUnder.has(d)) threadsUnder.set(d, []);
        threadsUnder.get(d).push(th);
      }
    }
    /** @type {(TreeRow | ListItem)[]} */
    const items = [...this.treeRows(visible)];
    /** @param {TreeRow | ListItem} r */
    const draw = (r) =>
      "el" in r
        ? r.el()
        : r.kind === "dir"
          ? this.dirRow(t, r, badge(threadsUnder.get(r.path) ?? []))
          : row(`rv-file-${r.i}`, r.file.path, r.file.path.split("/").pop(), "", STATUS[r.file.type], byPath.get(r.file.path) ?? []).pl(8 + r.depth * 12);
    const outdated = this.outdatedThreads();
    if (outdated.length) {
      items.push({ key: "x1", el: () => section("rv-sec-outdated", "Outdated").px(8).pt(6) });
      items.push({ key: "x2", el: () => row("rv-outdated", OUTDATED, "Files no longer in the PR", "", null, outdated) });
    }
    if (general.length) {
      items.push({ key: "x3", el: () => section("rv-sec-general", "General").px(8).pt(6) });
      items.push({ key: "x4", el: () => row("rv-general", GENERAL, "PR comments", "", null, general) });
    }
    if (!this.files) items.push({ key: "x5", el: () => (this.loading ? loading("Loading files…") : div()) });
    else if (!files.length) items.push({ key: "x6", el: () => empty({ icon: "message-square", title: "No files with threads" }) });
    return this.scrollBox("rv-files", this.near(this.treeScroll, items, draw), { p: 6, scroll: this.treeScroll })
      .w(260)
      .flex_none();
  }

  /** The selected file's diff with its threads, or the Outdated or General threads. @param {Theme} t @param {Cx} cx @returns {El} */
  diffView(t, cx) {
    this.drawn.delete(this.scroll); // only near() lists need a redraw on scroll
    this.tops = new Map();
    /** @param {El[]} children */
    const box = (children) => this.scrollBox("rv-diff", children, { scroll: this.scroll, pb: 40 });
    /** @param {string} text */
    const note = (text) => [div().p(16).text_color(t.dim).child(text)];
    if (!this.selected)
      return box([
        this.files ? empty({ icon: "file", title: "Pick a file" }) : this.loading ? loading("Loading…") : empty({ icon: "file", title: "Nothing loaded" }),
      ]);
    /** @param {PrThread} th */
    const showThread = (th) => this.showResolved || !th.resolved || th.id === this.focusThread;
    if (this.selected === OUTDATED) {
      const where = (/** @type {PrThread} */ th) =>
        div()
          .mx(12)
          .mt(10)
          .font_family(this.mono)
          .text_size(TEXT.meta)
          .text_color(t.muted)
          .child(`${th.path}${th.line ? `:${th.line}` : ""}`);
      return box([
        this.fileHeader(t, "Outdated threads", "their files are no longer changed by this PR", null),
        ...this.outdatedThreads()
          .filter(showThread)
          .flatMap((th) => [where(th), this.card(t, th)]),
      ]);
    }
    if (this.selected === GENERAL) {
      return box([
        this.fileHeader(t, "PR comments", "", null),
        ...this.generalThreads()
          .filter(showThread)
          .map((th) => this.card(t, th)),
      ]);
    }
    const entry = this.diffs.get(this.selected) ?? { loading: true };
    const loaded = entry.diff;
    const file = (this.files ?? []).find((f) => f.path === this.selected);
    const parts = this.selected.split("/");
    const header = this.fileHeader(t, parts.pop(), parts.join("/"), file);
    if (entry.loading) return box([header, loading("Loading diff…")]);
    if (entry.error) return box([header, failure("Couldn’t load the diff", { text: entry.error })]);
    // Threads the activity feed has for this file but the diff endpoint left out still get a card.
    const known = new Set(loaded.threads.map((th) => th.id));
    const missing = this.threadsFor(this.selected)
      .filter((th) => !known.has(th.id))
      .map((th) => ({ ...th, orphaned: true }));
    // My draft: a pending reply lives in an existing thread (take the draft's copy of it), a pending
    // root is a new thread on its line. Neither is in the diff endpoint's answer.
    const draftHere = this.draft.filter((th) => th.path === this.selected);
    const byId = new Map(draftHere.map((th) => [th.id, th]));
    const merged = [...loaded.threads, ...missing].map((th) => byId.get(th.id) ?? th);
    const seen = new Set(merged.map((th) => th.id));
    const diff = { ...loaded, threads: [...merged, ...draftHere.filter((th) => !seen.has(th.id))] };
    if (diff.binary) {
      const cards = diff.threads.filter(showThread).map((th) => this.card(t, th));
      if (IMAGE.test(this.selected)) return box([header, this.imagePreview(t, this.selected), ...cards]);
      return box([header, ...note("Binary file — open it in Bitbucket to see the change."), ...cards]);
    }
    if (!diff.hunks.length) {
      return box([
        header,
        ...note(file?.from && file.from !== file.path ? `Moved from ${file.from}, no content changes.` : "No content changes."),
        ...diff.threads.filter(showThread).map((th) => this.card(t, th)),
      ]);
    }
    /** @type {DiffRow[]} */
    const rows = [
      { h: HEIGHT.header, kind: "header" },
      ...this.rowsOf(
        entry,
        diff.threads.filter((th) => th.pending || showThread(th)),
      ),
    ];
    if (this.composer?.anchor.path === this.selected) {
      const at = rows.findIndex((r) => r.kind === "line" && r.key === this.composer.key);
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
              : this.card(t, threads.get(r.thread.id)),
    );
    if (this.pendingScroll && this.focusThread) {
      const at = this.children.get(`t${this.focusThread}`);
      if (at != null) this.scroll.scroll_to_item(at);
      this.pendingScroll = false;
    }
    return box([...drawn, this.plusPart(t)]);
  }

  /** @param {Theme} t @param {string} name @param {string} dir @param {PrFile | null | undefined} file @returns {El} */
  fileHeader(t, name, dir, file) {
    return h_flex()
      .h(HEIGHT.header)
      .px(12)
      .gap(8)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .bg(t.background)
      .child(div().font_medium().child(name))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(dir))
      .when(Boolean(file?.from && file.from !== file.path), (el) => el.child(div().text_color(t.dim).text_size(TEXT.meta).child(`from ${file.from}`)))
      .when(Boolean(this.meta.url && file), (el) =>
        el.child(
          iconButton("rv-file-open", "external-link", "Open file in Bitbucket", (_e, cx) =>
            cx.open_url(`${this.meta.url}/diff#${encodeURIComponent(file.path)}`),
          ),
        ),
      );
  }

  /** A thread: its comments, the reply field and its buttons. @param {Theme} t @param {PrThread} th @returns {El} */
  card(t, th) {
    const focused = th.id === this.focusThread;
    const busy = this.busy.has(th.id);
    const state = this.replying.get(th.id);
    const comments = flatten(th);
    const stop = (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => cx.stop_propagation();
    /** @param {PrComment} c @param {number} i */
    const entry = (c, i) =>
      v_flex()
        .px(12)
        .py(10)
        .gap(6)
        .when(i > 0, (el) => el.border_t(1).border_color(t.border))
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(avatar(c.author))
            .child(div().font_semibold().child(c.author))
            .child(
              div()
                .text_size(TEXT.meta)
                .text_color(t.dim)
                .child(i === 0 && th.line ? `Line ${th.line} · ${this.ago(c.created)}` : this.ago(c.created)),
            )
            .child(div().flex_1())
            .when(i === 0 && th.resolved, (el) => el.child(pill("Resolved", "done")))
            .when(i === 0 && Boolean(this.threadUrl(th)), (el) =>
              el.child(
                iconButton(`rv-open-${th.id}`, "external-link", "Open thread in Bitbucket", (_e, cx) => cx.open_url(this.threadUrl(th)), { size: "sm" }),
              ),
            ),
        )
        .when(c.pending, (el) => el.child(this.pendingBar(t, c)))
        .child(
          this.editing.has(c.id)
            ? v_flex()
                .gap(6)
                .child(textarea(`rv-edit-${c.id}`, this.editing.get(c.id), { focused: true }))
                .child(
                  h_flex()
                    .gap(6)
                    .justify_end()
                    .child(button(`rv-edit-cancel-${c.id}`, "Cancel", (_e, cx) => this.cancelEdit(c, cx), { kind: "ghost", size: "sm" }))
                    .child(
                      button(`rv-edit-save-${c.id}`, this.writing === "Edit" ? "Saving…" : "Save", (_e, cx) => this.saveEdit(c, cx), {
                        size: "sm",
                        icon: "check",
                      }),
                    ),
                )
            : TextView.markdown(`rv-md-${c.id}`, c.text).selectable(true),
        );
    const pendingRoot = th.pending;
    return v_flex()
      .id(`rv-card-${th.id}`)
      .mx(12)
      .ml(116)
      .my(8)
      .rounded(RADIUS.menu)
      .overflow_hidden()
      .font_family(String(settings().ui_font ?? "Inter"))
      .bg(t.surface)
      .border_1()
      .border_color(pendingRoot ? tint(t.ansi3, 0.45) : focused ? t.accent : t.input)
      .when(th.resolved && !focused, (el) => el.opacity(0.75))
      .children(comments.map(entry))
      .when(Boolean(state), (el) =>
        el.child(
          v_flex()
            .mx(10)
            .mb(8)
            .gap(8)
            .child(textarea(`rv-reply-${th.id}`, state, { focused: true }).on_mouse_down("left", stop))
            .child(
              h_flex()
                .gap(6)
                .justify_end()
                .child(button(`rv-cancel-${th.id}`, "Cancel", (_e, cx) => this.cancelReply(th, cx), { kind: "ghost", size: "sm" }))
                .child(
                  button(`rv-send-${th.id}`, busy ? "Sending…" : this.reviewing() ? "Add to review" : "Send", (_e, cx) => this.sendReply(th, cx), {
                    size: "sm",
                    icon: "reply",
                    disabled: busy,
                  }),
                ),
            ),
        ),
      )
      .when(!pendingRoot, (el) =>
        el.child(
          h_flex()
            .px(10)
            .py(8)
            .gap(4)
            .items_center()
            .border_t(1)
            .border_color(t.border)
            .when(!state, (el) =>
              el.child(button(`rv-reply-btn-${th.id}`, "Reply", (_e, cx) => this.startReply(th, cx), { kind: "ghost", size: "sm", icon: "reply" })),
            )
            .child(
              button(`rv-resolve-${th.id}`, busy && !state ? "…" : th.resolved ? "Reopen" : "Resolve", (_e, cx) => this.toggleResolved(th, cx), {
                kind: "ghost",
                size: "sm",
                icon: th.resolved ? "refresh-cw" : "check",
                disabled: busy,
              }),
            )
            .child(div().flex_1())
            .child(button(`rv-agent-${th.id}`, "Add to agent prompt", (_e, cx) => this.addToAgent(th, cx), { kind: "ghost", size: "sm", icon: "bot" })),
        ),
      );
  }

  /** A pending comment's mark with Edit and Delete. @param {Theme} t @param {PrComment} c @returns {El} */
  pendingBar(t, c) {
    return h_flex()
      .gap(4)
      .items_center()
      .child(pill("Pending", "working"))
      .child(div().flex_1())
      .when(!this.editing.has(c.id), (el) =>
        el
          .child(button(`rv-pe-${c.id}`, "Edit", (_e, cx) => this.startEdit(c, cx), { kind: "ghost", size: "sm" }))
          .child(button(`rv-pd-${c.id}`, "Delete", (_e, cx) => this.deletePending(c, cx), { kind: "ghost", size: "sm" })),
      )
      .child(div().text_size(TEXT.meta).text_color(t.dim).child("only you see it until you finish the review"));
  }

  /** The line comment being written. @param {Theme} t @returns {El} */
  composerCard(t) {
    const c = this.composer,
      reviewing = this.reviewing(),
      busy = Boolean(this.writing);
    return v_flex()
      .id("rv-composer")
      .mx(12)
      .ml(116)
      .my(8)
      .rounded(RADIUS.menu)
      .overflow_hidden()
      .font_family(String(settings().ui_font ?? "Inter"))
      .bg(t.surface)
      .border_1()
      .border_color(t.accent)
      .child(
        div()
          .m(10)
          .child(textarea("rv-composer-input", c.state, { focused: true })),
      )
      .child(
        h_flex()
          .px(10)
          .pb(10)
          .gap(6)
          .items_center()
          .child(
            div()
              .text_size(TEXT.meta)
              .text_color(t.dim)
              .child(`${c.anchor.fileType === "FROM" ? "old" : "new"} line ${c.anchor.line}`),
          )
          .child(div().flex_1())
          .child(button("rv-composer-cancel", "Cancel", (_e, cx) => this.closeComposer(cx), { kind: "ghost", size: "sm" }))
          .child(button("rv-composer-now", "Comment now", (_e, cx) => this.submitComposer(false, cx), { size: "sm", disabled: busy }))
          .child(
            button("rv-composer-draft", busy ? "Saving…" : reviewing ? "Add to review" : "Start review", (_e, cx) => this.submitComposer(true, cx), {
              size: "sm",
              icon: "message-square",
              disabled: busy,
            }),
          ),
      );
  }

  /** Start / Discard / Finish review and the verdict buttons. @param {Theme} t @returns {El[]} */
  reviewControls(t) {
    const drafts = this.draftCount(),
      status = this.myStatus();
    /** @param {string} id @param {string} label @param {string} done its label when it is my verdict @param {Verdict} value @param {import("./lib/ui/tokens.js").Color} color */
    const verdict = (id, label, done, value, color) =>
      button(id, status === value ? done : label, (_e, cx) => this.verdict(value, cx), {
        kind: status === value ? "secondary" : "ghost",
        icon: status === value ? "check" : undefined,
        disabled: Boolean(this.writing),
      }).when(status === value, (el) => el.text_color(color));
    const out = [];
    if (this.reviewing()) {
      out.push(pill(drafts ? `Reviewing · ${drafts} pending` : "Reviewing", "working"));
      out.push(button("rv-discard", "Discard", (_e, cx) => this.discard(cx), { kind: "ghost", disabled: Boolean(this.writing) }));
      out.push(button("rv-finish", "Finish review…", (_e, cx) => this.openFinish(null, cx)));
    } else {
      out.push(
        button(
          "rv-start",
          "Start review",
          (_e, cx) => {
            this.reviewMode = true;
            this.redraw(cx);
          },
          { icon: "message-square" },
        ),
      );
    }
    if (this.mine() || (this.loading && !this.prState)) return out; // not known yet whose PR it is
    out.push(verdict("rv-approve", "Approve", "Approved", "APPROVED", t.ansi2));
    out.push(verdict("rv-needs-work", "Needs work", "Needs work", "NEEDS_WORK", t.ansi3));
    return out;
  }

  /** @param {Theme} t @param {Finishing} f @param {Textarea} summary @returns {El} */
  finishDialog(t, f, summary) {
    const drafts = pendingComments(this.draft);
    /** @param {PrThread} root */
    const where = (root) => (root.path ? `${root.path.split("/").pop()}${root.line ? `:${root.line}` : ""}` : "general");
    return v_flex()
      .id("rv-finish")
      .size_full()
      .p(16)
      .gap(12)
      .rounded(RADIUS.dialog)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(TEXT.body)
      .child(div().text_size(TEXT.title).font_semibold().child(`Finish review · PR #${this.ref.id}`))
      .child(
        v_flex()
          .id("rv-finish-body")
          .flex_1()
          .min_h(0)
          .overflow_y_scroll()
          .gap(12)
          .child(
            div()
              .text_color(t.muted)
              .whitespace_normal()
              .child(
                drafts.length
                  ? `${drafts.length} pending comment${drafts.length === 1 ? "" : "s"} will be published together.`
                  : this.mine()
                    ? "No pending comments: only the summary is published."
                    : "No pending comments: only the verdict and the summary are published.",
              ),
          )
          .child(textarea("rv-finish-text", summary).flex_shrink_0())
          .when(!this.mine(), (el) =>
            el.child(
              radio(
                "rv-verdict",
                [
                  { value: "UNAPPROVED", label: "Comment", hint: "Publish without a verdict" },
                  { value: "APPROVED", label: "Approve", hint: "The PR can be merged" },
                  { value: "NEEDS_WORK", label: "Needs work", hint: "The author has to change something first" },
                ],
                f.status,
                (value, cx) => {
                  f.status = value;
                  cx.notify();
                },
              ).flex_shrink_0(),
            ),
          )
          .when(drafts.length > 0, (el) =>
            el.child(
              v_flex()
                .gap(4)
                .flex_shrink_0()
                .child(section("rv-finish-pending", "Pending"))
                .children(
                  drafts.slice(0, 6).map(({ comment, root }) =>
                    h_flex()
                      .gap(8)
                      .px(10)
                      .py(6)
                      .rounded(RADIUS.control)
                      .bg(t.background)
                      .child(div().flex_none().font_family(mono()).text_color(t.muted).child(where(root)))
                      .child(div().min_w(0).truncate().child(comment.text.split("\n")[0])),
                  ),
                )
                .when(drafts.length > 6, (el) =>
                  el.child(
                    div()
                      .text_size(TEXT.meta)
                      .text_color(t.dim)
                      .child(`+${drafts.length - 6} more`),
                  ),
                ),
            ),
          ),
      )
      .child(
        h_flex()
          .gap(8)
          .justify_end()
          .child(button("rv-finish-cancel", "Cancel", () => f.close?.(), { kind: "ghost" }))
          .child(
            button(
              "rv-finish-publish",
              this.writing ? "Publishing…" : "Publish review",
              this.choose((/** @type {Cx} */ cx) => this.publish(cx)),
              { kind: "primary", icon: "check", disabled: Boolean(this.writing) },
            ),
          ),
      );
  }
}
