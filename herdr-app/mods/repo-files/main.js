// Files: the focused pane's folder as a lazy tree with its git state (branch, ahead/behind, what changed, +/−),
// file dates and a search over every file. As a pane (props.file) it is a read-only viewer of one file.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, settings, window, props, run, checking, home } from "herdr";
import { setShared, shared } from "./lib/config/state.js";
import { withKit } from "./lib/ui/popover.js";
import { openMenu } from "./lib/ui/menu.js";
import { dot, empty, failure, field, iconButton, loading, meter, row2 } from "./lib/ui/controls.js";
import { HEIGHT, ICON, RADIUS, TEXT, colors, mono, tone } from "./lib/ui/tokens.js";
import { icon } from "./lib/ui/icons.js";
import { git, parseStatus } from "./lib/clients/git.js";

/**
 * @typedef {import("gpui-kit").Context} Cx
 * @typedef {any} El a gpui element being built
 * @typedef {ReturnType<typeof colors>} Theme
 * @typedef {import("./lib/ui/tokens.js").Color} Color
 * @typedef {{ hidden: boolean, changed: boolean, collapseAt: number }} Options the view options; collapseAt: when Collapse all was chosen
 * @typedef {{ cwd: string | null | undefined, on: string | null, space: string | undefined }} Place the folder shown, its machine and space
 * @typedef {{ name: string, dir: boolean, mtime?: number, deleted?: boolean }} Entry a name in a folder; deleted: gone from disk, known from git
 * @typedef {"U" | "M" | "D" | "C"} St a change: new, modified, deleted, conflicted
 * @typedef {{ st: St, add: number | null, del: number | null }} FileState
 * @typedef {{ root: string, sub: string, name: string, branch: string | null, oid: string | null, upstream: string | null, ahead: number,
 *   behind: number, files: Map<string, FileState>, folders: Map<string, St>, count?: Record<"M" | "U" | "D", number>, add?: number,
 *   del?: number, gone?: Map<string, Map<string, boolean>> }} Repo
 *   the repository around the folder: files and folders by absolute path; gone: folder → (name → is a folder) of deleted files
 * @typedef {{ root: string, pending?: import("herdr").FolderWatch }} Watch
 * @typedef {{ key: string, cwd: string | null | undefined, on: string | null, space: string | undefined, dirtyAt: number, watchAt?: number,
 *   pollAt?: number, catchUp?: boolean, watch?: Watch | null }} Context the folder shown and when to look at it again
 * @typedef {{ path: string, slash: number, at: number, rank: number }} Hit a search result: where its name starts and the match is
 * @typedef {{ q: string, list: string[] | null, hidden: boolean, total: number, hits: Hit[] }} Found
 */

const OPTIONS = "repo-files.options";
/** The view options; the shared key is typed Record<string, boolean> in state.js, but collapseAt is a number. @returns {Options} */
const options = () => ({ hidden: true, changed: false, collapseAt: 0, .../** @type {Partial<Options>} */ (shared(OPTIONS) ?? {}) });
/** @param {Partial<Options>} patch */
const setOption = (patch) => setShared(OPTIONS, /** @type {any} */ ({ ...options(), ...patch }));

/**
 * The folder to show: the focused pane's; a mod pane keeps the last one of its space.
 * @param {Place | null} last
 * @returns {Place}
 */
function location(last) {
  const space = spaces().find((s) => s.active),
    f = focused();
  const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
  if (pane && pane.terminal === null && last?.space === space?.id) return last;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : (space?.machine ?? null);
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
/** @param {string} root @param {string} path */
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
/** @param {string} path */
const base = (path) =>
  path
    .replace(/[\\/]+$/, "")
    .split(/[\\/]/)
    .pop();
/** @type {Record<string, string>} */
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500,
  TOTAL = 5000,
  RESULTS = 200,
  DATED_RESULTS = 60;
/** @type {Record<string, number>} */
const RANK = { U: 1, M: 2, D: 3, C: 4 };
/** @type {Record<string, import("./lib/ui/tokens.js").Tone>} */
const TONES = { M: "working", U: "done", D: "blocked", C: "blocked", add: "done", del: "blocked" };
const BINARY = "Binary file";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** @param {number | undefined} ms */
function when(ms) {
  if (!ms) return "";
  const d = new Date(ms),
    now = new Date(),
    two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  if (d.toDateString() === now.toDateString()) return `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear()) return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return String(d.getFullYear());
}

/** @param {string | null} on */
const localWindows = (on) => !on && window()?.platform === "windows" && !settings()?.wsl;

// Modification times (ms) of names in a folder, in one call.
/**
 * @param {string} dir
 * @param {string[]} names
 * @param {string | null} on
 */
async function mtimes(dir, names, on) {
  /** @type {Map<string, number>} */
  const out = new Map();
  if (!names.length || localWindows(on)) return out;
  const script =
    'cd "$1" || exit 1; shift; if stat -f %m . >/dev/null 2>&1; then stat -f "%m %N" -- "$@"; else stat -c "%Y %n" -- "$@"; fi 2>/dev/null; exit 0';
  const r = await exec("sh", ["-c", script, "files", dir, ...names], { on }).catch(/** @returns {null} */ () => null);
  for (const line of r?.stdout.split("\n") ?? []) {
    const space = line.indexOf(" ");
    if (space > 0) out.set(line.slice(space + 1), Number(line.slice(0, space)) * 1000);
  }
  return out;
}

/**
 * A folder's entries (at most 501, .git left out), with their modification times.
 * @param {string} path
 * @param {string | null} on
 * @returns {Promise<Entry[]>}
 */
async function directory(path, on) {
  /** @returns {Promise<Entry[]>} */
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec(
      "powershell",
      [
        "-NoProfile",
        "-Command",
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; mtime=([DateTimeOffset]$_.LastWriteTimeUtc).ToUnixTimeMilliseconds(); dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" +
          path.replace(/['‘’‚‛]/g, "$&$&") +
          "'",
      ],
      { on },
    );
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (localWindows(on)) return windowsDirectory();
  const script =
    'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try {
    r = await exec("sh", ["-c", script, "files", path], { on });
  } catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"),
    /** @type {Entry[]} */
    out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d", mtime: 0 });
  const times = await mtimes(
    path,
    out.map((e) => e.name),
    on,
  );
  for (const e of out) e.mtime = times.get(e.name) ?? 0;
  return out;
}

// The repository around cwd: branch, ahead/behind, each changed file (absolute path → { st, add, del }) and
// the strongest change under each folder. null outside git.
/**
 * @param {string} cwd
 * @param {string | null} on
 * @returns {Promise<Repo | null>}
 */
async function gitScan(cwd, on) {
  const top = await git(["rev-parse", "--show-toplevel", "--show-prefix"], { cwd, on }).catch(/** @returns {null} */ () => null);
  if (top?.code !== 0) return null;
  const [root, prefix = ""] = top.stdout.split("\n");
  // Paths are kept as cwd spells them: git's root may be the real path behind a link, or use other separators.
  const local = (/** @type {string} */ rel) => (rel.startsWith(prefix) ? under(cwd, rel.slice(prefix.length)) : null);
  const status = await git(["status", "--porcelain=v2", "-z", "--branch", "--no-renames", "--untracked-files=all"], { cwd: root, on });
  if (status.code !== 0) throw new Error(status.stderr || "git status failed");
  /** @type {Repo} */
  const repo = {
    root,
    sub: prefix.replace(/\/$/, ""),
    name: base(root),
    branch: null,
    oid: null,
    upstream: null,
    ahead: 0,
    behind: 0,
    files: new Map(),
    folders: new Map(),
  };
  /** @type {string[]} */
  const untracked = [];
  /** @type {Map<string, FileState>} */
  const all = new Map(); // relative to the repo root → state; the ones under cwd also go in repo.files
  /** @type {(rel: string, st: St) => void} */
  const mark = (rel, st) => {
    /** @type {FileState} */
    const state = { st, add: null, del: null };
    all.set(rel, state);
    const path = local(rel);
    if (path) repo.files.set(path, state);
  };
  const parsed = parseStatus(status.stdout);
  Object.assign(repo, { branch: parsed.branch, oid: parsed.oid, upstream: parsed.upstream, ahead: parsed.ahead, behind: parsed.behind });
  for (const f of parsed.files) {
    mark(f.path, f.untracked || f.type === "ADD" ? "U" : f.type === "CONFLICT" ? "C" : f.type === "DELETE" ? "D" : "M");
    if (f.untracked) untracked.push(f.path);
  }
  if (repo.files.size) {
    const [numstat, lines] = await Promise.all([
      git(["diff", "--numstat", "-z", "--no-renames", "HEAD"], { cwd: root, on }).catch(/** @returns {null} */ () => null),
      untracked.length && untracked.length <= 200 ? exec("wc", ["-l", "--", ...untracked], { cwd: root, on }).catch(/** @returns {null} */ () => null) : null,
    ]);
    for (const e of numstat?.stdout.split("\0") ?? []) {
      const m = /^(\S+)\t(\S+)\t([\s\S]+)$/.exec(e);
      const file = m && all.get(m[3]);
      if (file && m[1] !== "-") {
        file.add = Number(m[1]);
        file.del = Number(m[2]);
      }
    }
    const counted = lines?.stdout.split("\n").filter(Boolean) ?? [];
    for (const line of untracked.length > 1 ? counted.slice(0, -1) : counted) {
      const m = /^\s*(\d+) (.+)$/.exec(line);
      const file = m && all.get(m[2]);
      if (file && file.add === null) {
        file.add = Number(m[1]);
        file.del = 0;
      }
    }
  }
  repo.count = { M: 0, U: 0, D: 0 };
  repo.add = repo.del = 0;
  for (const file of all.values()) {
    repo.count[file.st === "C" ? "M" : file.st]++;
    repo.add += file.add ?? 0;
    repo.del += file.del ?? 0;
  }
  // gone: folder → (name → is a folder) for deleted files and the folders that went with them.
  repo.gone = new Map();
  const start = under(cwd, "");
  for (const [path, file] of repo.files) {
    const parts = path.slice(start.length).split("/");
    for (let i = 0, dir = cwd; i < parts.length; dir = under(dir, parts[i]), i++) {
      if (i < parts.length - 1) {
        const folder = under(dir, parts[i]);
        if ((RANK[repo.folders.get(folder)] ?? 0) < RANK[file.st]) repo.folders.set(folder, file.st);
      }
      if (file.st !== "D") continue;
      if (!repo.gone.has(dir)) repo.gone.set(dir, new Map());
      repo.gone.get(dir).set(parts[i], i < parts.length - 1);
    }
  }
  return repo;
}

/** The Files panel: the focused pane's folder as a tree with its git state and a search; as a pane, one file read-only. */
export default withKit(
  "repo-files",
  class Files extends View {
    /**
     * @param {{ file?: string, on?: string | null } | null} p file: a pane showing that file
     * @param {Cx} cx
     */
    init(p, cx) {
      /** @type {{ path: string, on: string | null } | undefined} */
      this.pane = undefined;
      /** @type {import("gpui-base").EditorState | null | undefined} */
      this.code = undefined;
      /** @type {string | null} */
      this.fileError = null;
      if (p?.file) return this.openFile(p.file, p.on ?? null, cx);
      /** @type {Map<string, { folders: Set<string>, file: string | null }>} what each place had open, to go back to */
      this.saved = new Map();
      /** @type {Map<string, Entry[]>} folder (relative, "" the top) -> its entries */
      this.entries = new Map();
      /** @type {Set<string>} the open folders */
      this.folders = new Set();
      /** @type {Set<string>} folders being listed */
      this.pending = new Set();
      this.query = "";
      this.at = 0;
      /** @type {Map<string, number>} search result -> its modification time */
      this.dated = new Map();
      /** @type {Context | undefined} */
      this.context = undefined;
      /** @type {string | null | undefined} */
      this.root = undefined;
      /** @type {string | null} */
      this.on = null;
      /** @type {Repo | null} */
      this.repo = null;
      /** @type {string | null} the file open in the panel, relative */
      this.file = null;
      /** @type {string | null} */
      this.error = null;
      this.limited = false;
      this.loading = false;
      this.scanned = false;
      /** @type {string[] | null} */
      this.allFiles = null;
      this.allStale = false;
      this.allLoading = false;
      /** @type {string | null} */
      this.searchError = null;
      /** @type {Found | undefined} */
      this.found = undefined;
      /** @type {Hit[] | undefined} */
      this.hits = undefined;
      this.dating = false;
      /** @type {string | null} the row under the pointer */
      this.hover = null;
      this.typing = false;
      /** @type {boolean | undefined} */
      this.windowActive = undefined;
      this.collapseSeen = options().collapseAt;
      this.input = InputState.new({ placeholder: "Search files" });
      this.input.on("change", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
        this.query = this.input.value().trim();
        this.at = 0;
        cx.notify();
      });
      this.input.on("submit", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
        const hit = this.hits?.[this.at];
        if (hit) this.show(hit.path, cx);
      });
      this.input.on("focus", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
        this.typing = true;
        cx.notify();
      });
      this.input.on("blur", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => {
        this.typing = false;
        cx.notify();
      });
      if (checking()) return;
      this.refresh(cx);
      cx.timer.every(500, (/** @type {Cx} */ cx) => this.refreshIfDue(cx));
    }

    close() {
      this.context?.watch?.pending?.cancel();
      this.input?.release();
      this.code?.release();
    }

    /**
     * @param {Cx} cx
     */
    refreshIfDue(cx) {
      const active = window()?.active !== false,
        context = this.context;
      const refocused = active && this.windowActive === false;
      this.windowActive = active;
      if (!context) return;
      if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
      if (!active || this.loading) return;
      const now = Date.now();
      if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
    }

    /**
     * @param {string} root
     * @param {Context} context
     * @param {Cx} cx
     */
    watch(root, context, cx) {
      if (context.on || context.watch?.root === root) return;
      context.watch?.pending?.cancel();
      /** @type {Watch} */
      const watch = { root };
      context.watch = watch;
      cx.spawn(async (/** @type {Cx} */ cx) => {
        try {
          while (this.context === context && context.watch === watch) {
            watch.pending = watchFolder(root);
            const paths = await watch.pending;
            if (paths.length && context.watch === watch && this.current(context)) {
              context.dirtyAt = Date.now() + 1;
              this.refreshIfDue(cx);
            }
          }
        } catch {
          if (context.watch === watch) context.watch = null;
        }
      });
    }

    location() {
      const c = this.context;
      return location(c ? { cwd: c.cwd, on: c.on, space: c.space } : null);
    }

    key() {
      return JSON.stringify(this.location());
    }

    /**
     * @param {Context} context
     */
    current(context) {
      return this.context === context && this.key() === context.key;
    }

    /**
     * @param {string} path relative; "" the top
     * @param {Context} context
     */
    async loadFolder(path, context) {
      const { on, cwd: root } = context;
      const entries = await directory(path ? under(root, path) : root, on);
      if (!this.current(context) || (path && !this.folders.has(path))) return;
      const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
      this.entries.set(
        path,
        entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)),
      );
      if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
    }

    /**
     * @param {Cx} cx
     */
    refresh(cx) {
      const { cwd, on } = this.location(),
        next = this.key();
      const visiting = next !== this.context?.key;
      if (visiting) {
        if (this.context) {
          this.saved.set(this.context.key, { folders: this.folders, file: this.file });
          this.context.watch?.pending?.cancel();
        }
        const saved = this.saved.get(next);
        this.context = { key: next, cwd, on, space: this.location().space, dirtyAt: 0 };
        this.root = cwd;
        this.on = on;
        this.entries = new Map();
        this.folders = new Set(saved?.folders);
        this.pending = new Set();
        this.repo = null;
        this.show(null);
        this.error = null;
        this.limited = false;
        this.allFiles = null;
        this.allStale = false;
        this.scanned = false;
        this.dated = new Map();
        this.loading = false;
        if (saved?.file) this.show(saved.file, cx);
      }
      const context = this.context,
        now = Date.now();
      if (!cwd) {
        context.catchUp = false;
        context.dirtyAt = 0;
        context.pollAt = now + 10000;
        return;
      }
      if (this.loading || (!visiting && window()?.active === false)) return;
      const dirtyAt = context.dirtyAt;
      context.catchUp = false;
      context.pollAt = context.watchAt = now + 10000;
      this.loading = true;
      this.limited = false;
      cx.spawn(async (/** @type {Cx} */ cx) => {
        try {
          this.watch(cwd, context, cx);
          for (const path of ["", ...this.folders]) {
            if (!this.current(context)) return;
            if (!path) await this.loadFolder(path, context);
            else await this.loadFolder(path, context).catch(() => this.entries.set(path, []));
          }
          const started = Date.now();
          const repo = await gitScan(cwd, on);
          if (!this.current(context)) return;
          const finished = Date.now(),
            took = finished - started,
            delay = took < 500 ? 0 : Math.min(60000, 5 * took);
          context.watchAt = finished + delay;
          context.pollAt = finished + Math.max(10000, delay);
          if (context.dirtyAt === dirtyAt) context.dirtyAt = 0;
          this.repo = repo;
          this.error = null;
          this.scanned = true;
          if (this.allFiles) this.allStale = true;
        } catch (e) {
          if (this.current(context)) this.error = String(e);
        } finally {
          if (this.context === context) this.loading = false;
          cx.notify();
        }
      });
    }

    /**
     * @param {string} path
     * @param {Cx} cx
     * @param {boolean} [deleted]
     */
    toggle(path, cx, deleted) {
      if (this.folders.has(path)) {
        for (const folder of [...this.folders])
          if (folder === path || folder.startsWith(path + "/")) {
            this.folders.delete(folder);
            this.entries.delete(folder);
          }
      } else {
        this.folders.add(path);
        if (deleted) this.entries.set(path, []);
        else if (!this.entries.has(path) && !this.pending.has(path)) {
          const context = this.context;
          this.pending.add(path);
          cx.spawn(async (/** @type {Cx} */ cx) => {
            try {
              await this.loadFolder(path, context);
            } catch (e) {
              if (this.current(context)) this.error = String(e);
            } finally {
              if (this.context === context) this.pending.delete(path);
              cx.notify();
            }
          });
        }
      }
      cx.notify();
    }

    /**
     * @param {string} path
     * @param {string | null} on
     * @param {Cx} cx
     * @param {() => boolean} still whether the file is still wanted
     */
    preview(path, on, cx, still) {
      cx.spawn(async (/** @type {Cx} */ cx) => {
        try {
          const text = await readTextFile(path, { on });
          if (!still()) return;
          if (text === null) {
            this.fileError = "This file is no longer available";
            return;
          }
          if (text.includes("\0")) {
            this.fileError = BINARY;
            return;
          }
          const t = colors(),
            name = base(path),
            ext = name.includes(".") ? name.split(".").pop() : "txt";
          this.code = EditorState.new({
            language: LANG[ext] ?? ext,
            readonly: true,
            value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
            syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 },
          });
        } catch {
          if (still()) this.fileError = "Cannot preview this file (binary, too large, or unreadable)";
        } finally {
          cx.notify();
        }
      });
    }

    /**
     * @param {string | null} path
     * @param {Cx} [cx]
     */
    show(path, cx) {
      this.code?.release();
      this.code = null;
      this.file = path;
      this.fileError = null;
      if (!path || !cx) return;
      const context = this.context;
      this.preview(under(this.root, path), this.on, cx, () => this.file === path && this.current(context));
    }

    // As a pane: one file, read once.
    /**
     * @param {string} path
     * @param {string | null} on
     * @param {Cx} cx
     */
    openFile(path, on, cx) {
      this.pane = { path, on };
      this.preview(path, on, cx, () => true);
    }

    // Every file under cwd (relative paths), for search.
    /**
     * @param {Cx} cx
     */
    loadAll(cx) {
      const context = this.context;
      if ((this.allFiles && !this.allStale) || this.allLoading || !context?.cwd || !this.scanned) return;
      this.allStale = false;
      this.allLoading = true;
      cx.spawn(async (/** @type {Cx} */ cx) => {
        /** @type {string[]} */
        let list = [],
          /** @type {string | null} */
          error = null;
        try {
          if (this.repo) {
            const r = await git(["ls-files", "-co", "--exclude-standard", "-z"], { cwd: context.cwd, on: context.on });
            if (r.code !== 0) throw new Error(r.stderr);
            list = r.stdout.split("\0").filter(Boolean);
          } else {
            const r = await exec("sh", ["-c", "find . -maxdepth 8 -name .git -prune -o -type f -print0 2>/dev/null | head -c 2000000"], {
              cwd: context.cwd,
              on: context.on,
              timeout: 8000,
            });
            list = r.stdout
              .split("\0")
              .slice(0, -1)
              .map((p) => p.replace(/^\.\//, ""));
          }
        } catch {
          error = "Search is unavailable in this folder";
        } finally {
          this.allLoading = false;
          if (this.context === context) {
            this.allFiles = list;
            this.searchError = error;
            this.dated = new Map();
          }
          cx.notify();
        }
      });
    }

    /**
     * @param {boolean} hidden
     * @returns {Found}
     */
    search(hidden) {
      const q = this.query.toLowerCase();
      if (this.found?.q === q && this.found.list === this.allFiles && this.found.hidden === hidden) return this.found;
      /** @type {Hit[]} */
      const hits = [];
      for (const path of this.allFiles ?? []) {
        if (!hidden && path.split("/").some((s) => s.startsWith("."))) continue;
        const lower = path.toLowerCase(),
          slash = path.lastIndexOf("/") + 1,
          inName = lower.indexOf(q, slash);
        // Lowercasing can change the length (İ): then there's no bold part to point at.
        const exact = lower.length === path.length;
        if (inName >= 0) hits.push({ path, slash, at: exact ? inName : -1, rank: inName === slash ? 0 : 1 });
        else {
          const at = lower.indexOf(q);
          if (at >= 0) hits.push({ path, slash, at: exact ? at : -1, rank: 2 });
        }
      }
      hits.sort((a, b) => a.rank - b.rank || a.path.length - b.path.length || a.path.localeCompare(b.path));
      this.found = { q, list: this.allFiles, hidden, total: hits.length, hits: hits.slice(0, RESULTS) };
      return this.found;
    }

    // Dates for the top results, fetched once per set of results.
    /**
     * @param {Hit[]} hits
     * @param {Cx} cx
     */
    dateResults(hits, cx) {
      const want = hits
        .slice(0, DATED_RESULTS)
        .map((h) => h.path)
        .filter((p) => !this.dated.has(p));
      if (!want.length || this.dating) return;
      const context = this.context;
      this.dating = true;
      for (const p of want) this.dated.set(p, 0);
      cx.spawn(async (/** @type {Cx} */ cx) => {
        try {
          const times = await mtimes(context.cwd, want, context.on);
          if (this.context === context) for (const [p, ms] of times) this.dated.set(p, ms);
        } finally {
          this.dating = false;
          cx.notify();
        }
      });
    }

    /**
     * @param {string} abs
     */
    openRight(abs) {
      run("pane.split", { direction: "right", mod: "repo-files", props: { file: abs, on: this.on } });
    }

    /**
     * @param {string} abs
     */
    stateOf(abs) {
      return this.repo?.files.get(abs) ?? null;
    }

    // --- drawing ------------------------------------------------------------------------------------------------

    /**
     * @param {Theme} _t
     * @returns {Record<string, Color>} the color of each change and of +/−
     */
    colors(_t) {
      return Object.fromEntries(Object.entries(TONES).map(([k, name]) => [k, tone(name)]));
    }

    /**
     * @param {Theme} t
     * @param {number} add
     * @param {number} del
     */
    diffstat(t, add, del) {
      const c = this.colors(t);
      return h_flex()
        .flex_none()
        .gap(5)
        .text_size(TEXT.meta)
        .font_family(mono())
        .when(add > 0, (el) => el.child(div().text_color(c.add).child(`+${add}`)))
        .when(del > 0, (el) => el.child(div().text_color(c.del).child(`−${del}`)));
    }

    /**
     * @param {Theme} t
     * @param {St | undefined} st
     */
    statusMark(t, st) {
      const c = this.colors(t);
      return div()
        .w(12)
        .flex_none()
        .flex()
        .justify_center()
        .text_size(TEXT.meta)
        .font_semibold()
        .font_family(mono())
        .when(Boolean(st), (el) => el.text_color(c[st]).child(st === "C" ? "!" : st));
    }

    // The right side of a file row: actions on hover, else +/− and the date; then the status letter.
    /**
     * @param {Theme} t
     * @param {string} id
     * @param {string} abs
     * @param {FileState | null} state
     * @param {number | undefined} mtime
     * @param {boolean} hovered
     */
    fileTail(t, id, abs, state, mtime, hovered) {
      const tail = h_flex().flex_none().gap(8).items_center();
      if (hovered && state?.st !== "D") {
        tail.child(
          h_flex()
            .gap(2)
            .child(iconButton(`${id}-split`, "columns-2", "Open on the right", () => this.openRight(abs), { size: "sm" }))
            .child(
              iconButton(`${id}-copy`, "copy", "Copy path", (/** @type {unknown} */ _e, /** @type {Cx} */ cx) => cx.write_to_clipboard(abs), { size: "sm" }),
            ),
        );
      } else {
        if (state && (state.add || state.del)) tail.child(this.diffstat(t, state.add, state.del));
        if (mtime) tail.child(div().min_w(38).text_right().text_size(TEXT.meta).text_color(t.dim).child(when(mtime)));
      }
      return tail.child(this.statusMark(t, state?.st));
    }

    // Only a file row's tail changes under the pointer (its actions); the background is the row's own hover look.
    /**
     * @param {El} el
     * @param {string} id
     * @returns {El}
     */
    hoverable(el, id) {
      return el.on_hover((/** @type {boolean} */ on, /** @type {Cx} */ cx) => {
        if (on) this.hover = id;
        else if (this.hover === id) this.hover = null;
        cx.notify();
      });
    }

    /**
     * The tree's rows under folder `prefix`, its open folders' rows after each.
     * @param {string} prefix
     * @param {number} depth
     * @param {El[]} out
     * @param {Theme} t
     * @param {Options} opts
     * @returns {El[]}
     */
    rows(prefix, depth, out, t, opts) {
      if (out.length >= TOTAL || depth > 40) return out;
      const c = this.colors(t),
        folderAbs = prefix ? under(this.root, prefix) : this.root;
      const entries = [...(this.entries.get(prefix) ?? [])];
      // Deleted files aren't on disk: they come from git.
      const gone = this.repo?.gone.get(folderAbs);
      if (gone) {
        const names = new Set(entries.map((e) => e.name));
        for (const [name, dir] of gone) if (!names.has(name)) entries.push({ name, dir, deleted: true });
        entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      }
      for (const entry of entries) {
        if (out.length >= TOTAL) break;
        if (!opts.hidden && entry.name.startsWith(".")) continue;
        const path = prefix ? `${prefix}/${entry.name}` : entry.name,
          abs = under(this.root, path),
          id = `file-${path}`;
        const state = entry.dir ? null : this.stateOf(abs),
          folderSt = entry.dir ? this.repo?.folders.get(abs) : null;
        if (opts.changed && !(state || folderSt)) continue;
        const open = this.folders.has(path),
          hovered = this.hover === id,
          deleted = entry.deleted || state?.st === "D";
        const row = h_flex()
          .id(id)
          .h(HEIGHT.row)
          .flex_none()
          .pl(6 + depth * 14)
          .pr(6)
          .gap(6)
          .items_center()
          .rounded(RADIUS.control)
          .cursor_pointer()
          .hover((/** @type {El} */ s) => s.bg(t.hover))
          .on_click((/** @type {unknown} */ _e, /** @type {Cx} */ cx) => (entry.dir ? this.toggle(path, cx, entry.deleted) : !deleted && this.show(path, cx)))
          .child(entry.dir ? icon(`chevron-${open ? "down" : "right"}`, { size: ICON.sm, color: t.dim }) : div().w(12).flex_none())
          .child(icon(entry.dir ? "folder" : "file", { color: folderSt ? c[folderSt] : t.muted }))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .when(deleted, (el) => el.text_color(t.dim).line_through())
              .child(entry.name),
          )
          .child(
            entry.dir
              ? h_flex()
                  .flex_none()
                  .gap(8)
                  .items_center()
                  .when(Boolean(entry.mtime) && !folderSt, (el) =>
                    el.child(div().min_w(38).text_right().text_size(TEXT.meta).text_color(t.dim).child(when(entry.mtime))),
                  )
                  .child(
                    div()
                      .w(12)
                      .flex_none()
                      .flex()
                      .justify_center()
                      .when(Boolean(folderSt), (el) => el.child(dot(TONES[folderSt], { size: 6 }))),
                  )
              : this.fileTail(t, id, abs, state, entry.mtime, hovered),
          );
        out.push(entry.dir || deleted ? row : this.hoverable(row, id));
        if (entry.dir && open) this.rows(path, depth + 1, out, t, opts);
      }
      return out;
    }

    // A name with the matched part in bold.
    /**
     * @param {Theme} t
     * @param {string} text
     * @param {number} from where the match starts (-1: none)
     * @param {number} length
     * @param {Color} color
     * @returns {El}
     */
    marked(t, text, from, length, color) {
      if (from < 0 || from >= text.length) return div().min_w(0).truncate().text_color(color).child(text);
      return h_flex()
        .min_w(0)
        .overflow_hidden()
        .text_color(color)
        .child(div().flex_none().child(text.slice(0, from)))
        .child(
          div()
            .flex_none()
            .font_bold()
            .text_color(t.foreground)
            .child(text.slice(from, from + length)),
        )
        .child(
          div()
            .min_w(0)
            .truncate()
            .child(text.slice(from + length)),
        );
    }

    /**
     * @param {Theme} t
     * @param {Options} opts
     * @param {Cx} cx
     * @returns {El[]}
     */
    resultRows(t, opts, cx) {
      this.loadAll(cx);
      if (!this.allFiles) {
        return [loading("Listing files…")];
      }
      const { hits, total } = this.search(opts.hidden),
        q = this.query.length;
      this.hits = hits;
      this.at = Math.min(this.at, Math.max(0, hits.length - 1));
      this.dateResults(hits, cx);
      if (!hits.length) return [empty({ icon: "search", title: this.searchError ?? "No files match" })];
      return hits
        .map((hit, n) => {
          const abs = under(this.root, hit.path),
            id = `hit-${hit.path}`,
            name = hit.path.slice(hit.slash),
            dir = hit.path.slice(0, Math.max(0, hit.slash - 1));
          const row = row2(id, {
            lead: "file",
            title: this.marked(t, name, hit.rank < 2 && hit.at >= 0 ? hit.at - hit.slash : -1, q, t.foreground),
            subtitle: dir ? this.marked(t, dir, hit.rank === 2 ? hit.at : -1, q, t.dim) : undefined,
            trailing: this.fileTail(t, id, abs, this.stateOf(abs), this.dated.get(hit.path), this.hover === id),
            selected: n === this.at,
            onClick: (_e, cx) => this.show(hit.path, cx),
          }).flex_none();
          return this.hoverable(row, id);
        })
        .concat(
          total > hits.length
            ? [
                div()
                  .p(8)
                  .text_size(TEXT.meta)
                  .text_color(t.dim)
                  .child(`${total - hits.length} more · type more to narrow`),
              ]
            : [],
        );
    }

    /**
     * @param {Theme} t
     * @returns {El | null}
     */
    repoBlock(t) {
      const r = this.repo,
        c = this.colors(t);
      if (!this.root) return null;
      if (!r) {
        const shown = this.root.startsWith(home()) ? "~" + this.root.slice(home().length) : this.root;
        return v_flex()
          .px(14)
          .pt(2)
          .pb(10)
          .gap(4)
          .child(
            h_flex()
              .gap(7)
              .items_center()
              .child(icon("folder", { color: t.muted }))
              .child(
                div()
                  .min_w(0)
                  .truncate()
                  .text_size(TEXT.title)
                  .font_semibold()
                  .child(base(this.root) || this.root),
              ),
          )
          .child(
            div()
              .text_size(TEXT.meta)
              .text_color(t.dim)
              .truncate()
              .child(this.loading && !this.entries.size ? shown : `${shown} · not a git repository`),
          );
      }
      const sub = r.sub;
      const branch = r.branch && r.branch !== "(detached)" ? r.branch : (r.oid ?? "").slice(0, 7) || "no commits";
      const changed = r.count.M + r.count.U + r.count.D;
      const legend = /** @type {["M" | "U" | "D", string][]} */ ([
        ["M", "modified"],
        ["U", "new"],
        ["D", "deleted"],
      ]).filter(([k]) => r.count[k]);
      // A worktree's folder is usually named after its branch: then one line says both.
      const same = branch === r.name;
      /** @type {{ n: number, name: import("./lib/ui/icons.js").IconName, color: any, tip: string }[]} */
      const moves = [
        { n: r.ahead, name: "arrow-up", color: c.add, tip: `${r.ahead} to push` },
        { n: r.behind, name: "arrow-down", color: c.M, tip: `${r.behind} to pull` },
      ];
      const counts = moves
        .filter(({ n }) => n > 0)
        .map(({ n, name, color, tip }) =>
          h_flex()
            .ml(4)
            .flex_none()
            .gap(2)
            .items_center()
            .text_size(TEXT.meta)
            .text_color(t.muted)
            .tooltip(tip)
            .child(icon(name, { size: ICON.sm, color }))
            .child(String(n)),
        );
      return v_flex()
        .px(14)
        .pt(2)
        .pb(10)
        .child(
          h_flex()
            .gap(7)
            .items_center()
            .min_w(0)
            .child(icon(same ? "git-branch" : "folder-git-2", { color: t.muted }))
            .child(
              div()
                .flex_none()
                .text_size(TEXT.title)
                .font_semibold()
                .when(same, (el) => el.tooltip(`Folder and branch ${branch}`))
                .child(r.name),
            )
            .when(Boolean(sub), (el) => el.child(div().min_w(0).truncate().text_size(TEXT.body).text_color(t.dim).child(`/ ${sub}`)))
            .when(same, (el) => el.children(counts)),
        )
        .when(!same, (el) =>
          el.child(
            h_flex()
              .mt(4)
              .gap(5)
              .items_center()
              .text_size(TEXT.meta)
              .text_color(t.dim)
              .child(icon("git-branch", { size: ICON.sm }))
              .child(div().min_w(0).truncate().font_family(mono()).text_color(t.muted).child(branch))
              .children(counts),
          ),
        )
        .when(changed > 0, (el) =>
          el
            .child(
              div()
                .mt(10)
                .child(meter(legend.map(([k]) => ({ value: r.count[k] / changed, tone: TONES[k] })))),
            )
            .child(
              h_flex()
                .mt(7)
                .gap(10)
                .items_center()
                .text_size(TEXT.meta)
                .text_color(t.muted)
                .children(
                  legend.map(([k, label]) =>
                    h_flex()
                      .flex_none()
                      .gap(5)
                      .items_center()
                      .child(dot(TONES[k], { size: 6 }))
                      .child(`${r.count[k]} ${label}`),
                  ),
                )
                .child(div().flex_1())
                .child(this.diffstat(t, r.add, r.del)),
            ),
        );
    }

    /**
     * @param {Theme} t
     * @returns {El}
     */
    searchRow(t) {
      return h_flex()
        .pl(10)
        .pr(8)
        .pb(8)
        .gap(4)
        .items_center()
        .on_key_down((/** @type {any} */ e, /** @type {Cx} */ cx) => {
          if (!this.query && e.key !== "escape") return;
          const n = this.hits?.length ?? 0;
          if (e.key === "down" && n) this.at = (this.at + 1) % n;
          else if (e.key === "up" && n) this.at = (this.at + n - 1) % n;
          else if (e.key === "escape") {
            this.input.set_value("");
            this.query = "";
            this.input.blur();
          } else return;
          cx.stop_propagation();
          cx.notify();
        })
        .child(
          div()
            .flex_1()
            .min_w(0)
            .child(field("files-search", Input.new(this.input).w_full().text_color(t.foreground), { icon: "search", focused: Boolean(this.typing) })),
        )
        .when(Boolean(this.query), (el) =>
          el.child(
            iconButton(
              "files-clear",
              "x",
              "Clear",
              (_e, cx) => {
                this.input.set_value("");
                this.query = "";
                cx.notify();
              },
              { size: "sm" },
            ),
          ),
        )
        .child(iconButton("files-more", "ellipsis", "View options", () => this.viewOptions(), { popover: "files-options" }));
    }

    viewOptions() {
      const o = options();
      openMenu(
        "files-options",
        [
          { label: "Show hidden files", icon: "eye", checked: o.hidden, onSelect: () => setOption({ hidden: !o.hidden }) },
          { label: "Changed files only", icon: "file-diff", checked: o.changed, onSelect: () => setOption({ changed: !o.changed }) },
          { label: "Collapse all", icon: "chevrons-down-up", separated: true, onSelect: () => setOption({ collapseAt: Date.now() }) },
        ],
        { placement: "below-end" },
      );
    }

    // The file's text, or why there is none yet.
    fileBody() {
      if (this.code) {
        const font = settings();
        return Editor.new(this.code).font_family(String(font.font_family)).text_size(Number(font.font_size)).flex_1().min_h(0);
      }
      if (this.fileError === BINARY) return empty({ icon: "file", title: BINARY, text: "No text preview" });
      if (this.fileError) return failure("Cannot open this file", { text: this.fileError });
      return loading("Loading file…");
    }

    /**
     * @param {Theme} t
     * @returns {El}
     */
    renderPane(t) {
      const { path } = this.pane,
        slash = path.lastIndexOf("/");
      const dir = path.slice(0, slash),
        shown = dir.startsWith(home()) ? "~" + dir.slice(home().length) : dir;
      return v_flex()
        .id("file-pane")
        .size_full()
        .min_h(0)
        .bg(t.background)
        .text_color(t.foreground)
        .text_size(TEXT.body)
        .child(
          h_flex()
            .h(HEIGHT.header)
            .flex_none()
            .px(12)
            .gap(7)
            .items_center()
            .border_b(1)
            .border_color(t.border)
            .child(icon("file", { color: t.muted }))
            .child(
              div()
                .flex_none()
                .font_medium()
                .child(path.slice(slash + 1)),
            )
            .child(div().min_w(0).truncate().text_size(TEXT.meta).text_color(t.dim).child(shown)),
        )
        .child(this.fileBody());
    }

    /**
     * @param {Cx} cx
     */
    render(cx) {
      const t = colors();
      if (this.pane) return this.renderPane(t);
      if (!checking()) {
        if (this.key() !== this.context?.key) this.refresh(cx);
        else this.refreshIfDue(cx);
      }
      const opts = options();
      if (opts.collapseAt > this.collapseSeen) {
        this.collapseSeen = opts.collapseAt;
        for (const folder of this.folders) this.entries.delete(folder);
        this.folders.clear();
      }
      const bare = props()?.bare === true;
      const searching = Boolean(this.query) && !this.file;
      const list = searching ? this.resultRows(t, opts, cx) : this.file ? [] : this.rows("", 0, [], t, opts);
      return v_flex()
        .id("files")
        .size_full()
        .min_h(0)
        .overflow_hidden()
        .text_color(t.foreground)
        .text_size(TEXT.body)
        .when(!bare, (el) => el.rounded(RADIUS.dialog).bg(t.background).border_1().border_color(t.border))
        .child(
          h_flex()
            .h(HEIGHT.header)
            .flex_none()
            .pl(14)
            .pr(8)
            .gap(6)
            .items_center()
            .when(Boolean(this.file), (el) =>
              el.pl(8).child(
                iconButton(
                  "files-back",
                  "chevron-left",
                  "Back to the files",
                  (_e, cx) => {
                    this.show(null);
                    cx.notify();
                  },
                  { size: "sm" },
                ),
              ),
            )
            .child(
              div()
                .flex_none()
                .font_medium()
                .child(this.file ? base(this.file) : "Files"),
            )
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(TEXT.meta)
                .text_color(t.dim)
                .child(this.file && this.file.includes("/") ? this.file.slice(0, this.file.lastIndexOf("/")) : ""),
            )
            .when(!this.file, (el) =>
              el.child(
                iconButton(
                  "files-refresh",
                  "refresh-cw",
                  "Refresh",
                  (_e, cx) => {
                    if (this.context) this.context.catchUp = true;
                    this.refresh(cx);
                  },
                  { size: "sm" },
                ),
              ),
            ),
        )
        .when(!this.file, (el) =>
          el
            .child(this.repoBlock(t) ?? div())
            .child(this.searchRow(t))
            .when(searching, (el) =>
              el.child(
                h_flex()
                  .px(14)
                  .pt(6)
                  .pb(4)
                  .justify_between()
                  .border_t(1)
                  .border_color(t.border)
                  .text_size(TEXT.meta)
                  .text_color(t.dim)
                  .child(this.found && this.allFiles ? `${this.found.total} ${this.found.total === 1 ? "file" : "files"}` : "")
                  .child("↑↓ ⏎ open · esc clear"),
              ),
            )
            .child(
              v_flex()
                .id("files-tree")
                .flex_1()
                .min_h(0)
                .overflow_y_scrollbar()
                .px(6)
                .py(4)
                .when(!searching, (el) => el.border_t(1).border_color(t.border))
                .children(list)
                .when(!searching && (Boolean(this.error) || !list.length), (el) =>
                  el.child(
                    this.loading && !this.error
                      ? loading("Loading files…")
                      : empty({
                          icon: this.error ? "circle-alert" : "folder",
                          title: this.error || (!this.root ? "No folder" : opts.changed ? "No changes here" : "No files"),
                        }),
                  ),
                )
                .when(!searching && this.limited, (el) =>
                  el.child(div().p(8).text_size(TEXT.meta).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")),
                ),
            ),
        )
        .when(Boolean(this.file), (el) => el.child(div().h(1).flex_none().bg(t.border)).child(this.fileBody()));
    }
  },
);
