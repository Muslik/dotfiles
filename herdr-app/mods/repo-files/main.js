// Files: the focused pane's folder as a lazy tree with its git state (branch, ahead/behind, what changed, +/−),
// file dates and a search over every file. As a pane (props.file) it is a read-only viewer of one file.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, run, openOverlay, closeOverlay, shared, setShared, checking, home } from "herdr";

const icon = (name) => `mods/repo-files/icons/${name}.svg`;
const OPTIONS = "repo-files.options";
const options = () => ({ hidden: true, changed: false, collapseAt: 0, ...(shared(OPTIONS) ?? {}) });
const setOption = (patch) => setShared(OPTIONS, { ...options(), ...patch });

function location(last) {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  if (pane && pane.terminal === null && last?.space === space?.id) return last;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const base = (path) => path.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000, RESULTS = 200, DATED_RESULTS = 60;
const RANK = { U: 1, M: 2, D: 3, C: 4 };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function when(ms) {
  if (!ms) return "";
  const d = new Date(ms), now = new Date(), two = (n) => String(n).padStart(2, "0");
  if (d.toDateString() === now.toDateString()) return `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (d.getFullYear() === now.getFullYear()) return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
  return String(d.getFullYear());
}

const localWindows = (on) => !on && window()?.platform === "windows" && !settings()?.wsl;

// Modification times (ms) of names in a folder, in one call.
async function mtimes(dir, names, on) {
  const out = new Map();
  if (!names.length || localWindows(on)) return out;
  const script = 'cd "$1" || exit 1; shift; if stat -f %m . >/dev/null 2>&1; then stat -f "%m %N" -- "$@"; else stat -c "%Y %n" -- "$@"; fi 2>/dev/null; exit 0';
  const r = await exec("sh", ["-c", script, "files", dir, ...names], { on }).catch(() => null);
  for (const line of r?.stdout.split("\n") ?? []) {
    const space = line.indexOf(" ");
    if (space > 0) out.set(line.slice(space + 1), Number(line.slice(0, space)) * 1000);
  }
  return out;
}

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; mtime=([DateTimeOffset]$_.LastWriteTimeUtc).ToUnixTimeMilliseconds(); dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (localWindows(on)) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  const times = await mtimes(path, out.map(e => e.name), on);
  for (const e of out) e.mtime = times.get(e.name) ?? 0;
  return out;
}

// The repository around cwd: branch, ahead/behind, each changed file (absolute path → { st, add, del }) and
// the strongest change under each folder. null outside git.
async function gitScan(cwd, on) {
  const top = await exec("git", ["rev-parse", "--show-toplevel", "--show-prefix"], { cwd, on }).catch(() => null);
  if (top?.code !== 0) return null;
  const [root, prefix = ""] = top.stdout.split("\n");
  // Paths are kept as cwd spells them: git's root may be the real path behind a link, or use other separators.
  const local = (rel) => rel.startsWith(prefix) ? under(cwd, rel.slice(prefix.length)) : null;
  const git = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
  const status = await exec("git", [...git, "status", "--porcelain=v2", "-z", "--branch", "--no-renames", "--untracked-files=all"], { cwd: root, on });
  if (status.code !== 0) throw new Error(status.stderr || "git status failed");
  const repo = { root, sub: prefix.replace(/\/$/, ""), name: base(root), branch: null, oid: null, upstream: null, ahead: 0, behind: 0, files: new Map(), folders: new Map() };
  const untracked = [];
  const all = new Map(); // relative to the repo root → state; the ones under cwd also go in repo.files
  const mark = (rel, st) => {
    const state = { st, add: null, del: null };
    all.set(rel, state);
    const path = local(rel);
    if (path) repo.files.set(path, state);
  };
  const fields = status.stdout.split("\0");
  for (let i = 0; i < fields.length; i++) {
    const e = fields[i];
    if (!e) continue;
    if (e.startsWith("# branch.head ")) repo.branch = e.slice(14);
    else if (e.startsWith("# branch.oid ")) repo.oid = e.slice(13) === "(initial)" ? null : e.slice(13);
    else if (e.startsWith("# branch.upstream ")) repo.upstream = e.slice(18);
    else if (e.startsWith("# branch.ab ")) {
      const [a, b] = e.slice(12).split(" ");
      repo.ahead = Math.abs(Number(a)) || 0; repo.behind = Math.abs(Number(b)) || 0;
    } else if (e[0] === "1") {
      const p = e.split(" "), xy = p[1];
      mark(p.slice(8).join(" "), xy.includes("D") ? "D" : xy.includes("A") ? "U" : "M");
    } else if (e[0] === "2") {
      mark(e.split(" ").slice(9).join(" "), "M");
      i++; // the original path
    } else if (e[0] === "u") mark(e.split(" ").slice(10).join(" "), "C");
    else if (e[0] === "?") { mark(e.slice(2), "U"); untracked.push(e.slice(2)); }
  }
  if (repo.files.size) {
    const [numstat, lines] = await Promise.all([
      exec("git", [...git, "diff", "--numstat", "-z", "--no-renames", "HEAD"], { cwd: root, on }).catch(() => null),
      untracked.length && untracked.length <= 200
        ? exec("wc", ["-l", "--", ...untracked], { cwd: root, on }).catch(() => null) : null,
    ]);
    for (const e of numstat?.stdout.split("\0") ?? []) {
      const m = /^(\S+)\t(\S+)\t([\s\S]+)$/.exec(e);
      const file = m && all.get(m[3]);
      if (file && m[1] !== "-") { file.add = Number(m[1]); file.del = Number(m[2]); }
    }
    const counted = lines?.stdout.split("\n").filter(Boolean) ?? [];
    for (const line of untracked.length > 1 ? counted.slice(0, -1) : counted) {
      const m = /^\s*(\d+) (.+)$/.exec(line);
      const file = m && all.get(m[2]);
      if (file && file.add === null) { file.add = Number(m[1]); file.del = 0; }
    }
  }
  repo.count = { M: 0, U: 0, D: 0 };
  repo.add = repo.del = 0;
  for (const file of all.values()) {
    repo.count[file.st === "C" ? "M" : file.st]++;
    repo.add += file.add ?? 0; repo.del += file.del ?? 0;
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

export default class Files extends View {
  init(p, cx) {
    if (p?.view === "menu") return;
    if (p?.file) return this.openFile(p.file, p.on ?? null, cx);
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set();
    this.query = ""; this.at = 0; this.dated = new Map();
    this.collapseSeen = options().collapseAt;
    this.input = InputState.new({ placeholder: "Search files" });
    this.input.on("change", (_e, cx) => { this.query = this.input.value().trim(); this.at = 0; cx.notify(); });
    this.input.on("submit", (_e, cx) => { const hit = this.hits?.[this.at]; if (hit) this.show(hit.path, cx); });
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  close() {
    this.context?.watch?.pending?.cancel();
    this.input?.release();
    this.code?.release();
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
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

  key() { return JSON.stringify(this.location()); }

  current(context) {
    return this.context === context && this.key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = this.location(), next = this.key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, space: this.location().space, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.repo = null; this.show(null); this.error = null; this.limited = false;
      this.allFiles = null; this.allStale = false; this.scanned = false; this.dated = new Map(); this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context, now = Date.now();
    if (!cwd) {
      context.catchUp = false; context.dirtyAt = 0; context.pollAt = now + 10000;
      return;
    }
    if (this.loading || (!visiting && window()?.active === false)) return;
    const dirtyAt = context.dirtyAt;
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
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
        const finished = Date.now(), took = finished - started, delay = took < 500 ? 0 : Math.min(60000, 5 * took);
        context.watchAt = finished + delay;
        context.pollAt = finished + Math.max(10000, delay);
        if (context.dirtyAt === dirtyAt) context.dirtyAt = 0;
        this.repo = repo; this.error = null;
        this.scanned = true;
        if (this.allFiles) this.allStale = true;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx, deleted) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (deleted) this.entries.set(path, []);
      else if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  preview(path, on, cx, still) {
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(path, { on });
        if (!still()) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), name = base(path), ext = name.includes(".") ? name.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (still()) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context;
    this.preview(under(this.root, path), this.on, cx, () => this.file === path && this.current(context));
  }

  // As a pane: one file, read once.
  openFile(path, on, cx) {
    this.pane = { path, on };
    this.preview(path, on, cx, () => true);
  }

  // Every file under cwd (relative paths), for search.
  loadAll(cx) {
    const context = this.context;
    if ((this.allFiles && !this.allStale) || this.allLoading || !context?.cwd || !this.scanned) return;
    this.allStale = false;
    this.allLoading = true;
    cx.spawn(async cx => {
      let list = [], error = null;
      try {
        if (this.repo) {
          const r = await exec("git", ["-c", "core.quotepath=false", "ls-files", "-co", "--exclude-standard", "-z"], { cwd: context.cwd, on: context.on });
          if (r.code !== 0) throw new Error(r.stderr);
          list = r.stdout.split("\0").filter(Boolean);
        } else {
          const r = await exec("sh", ["-c", "find . -maxdepth 8 -name .git -prune -o -type f -print0 2>/dev/null | head -c 2000000"], { cwd: context.cwd, on: context.on, timeout: 8000 });
          list = r.stdout.split("\0").slice(0, -1).map(p => p.replace(/^\.\//, ""));
        }
      } catch { error = "Search is unavailable in this folder"; }
      finally {
        this.allLoading = false;
        if (this.context === context) { this.allFiles = list; this.searchError = error; this.dated = new Map(); }
        cx.notify();
      }
    });
  }

  search(hidden) {
    const q = this.query.toLowerCase();
    if (this.found?.q === q && this.found.list === this.allFiles && this.found.hidden === hidden) return this.found;
    const hits = [];
    for (const path of this.allFiles ?? []) {
      if (!hidden && path.split("/").some(s => s.startsWith("."))) continue;
      const lower = path.toLowerCase(), slash = path.lastIndexOf("/") + 1, inName = lower.indexOf(q, slash);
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
  dateResults(hits, cx) {
    const want = hits.slice(0, DATED_RESULTS).map(h => h.path).filter(p => !this.dated.has(p));
    if (!want.length || this.dating) return;
    const context = this.context;
    this.dating = true;
    for (const p of want) this.dated.set(p, 0);
    cx.spawn(async cx => {
      try {
        const times = await mtimes(context.cwd, want, context.on);
        if (this.context === context) for (const [p, ms] of times) this.dated.set(p, ms);
      } finally { this.dating = false; cx.notify(); }
    });
  }

  openRight(abs) {
    run("pane.split", { direction: "right", mod: "repo-files", props: { file: abs, on: this.on } });
  }

  stateOf(abs) { return this.repo?.files.get(abs) ?? null; }

  // --- drawing ------------------------------------------------------------------------------------------------

  colors(t) {
    return { M: t.ansi3, U: t.ansi4, D: t.ansi1, C: t.ansi1, add: t.ansi4, del: t.ansi1 };
  }

  iconButton(t, id, name, label, onClick, size = 24) {
    return div().id(id).size(size).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((e, cx) => { cx.stop_propagation(); onClick(e, cx); })
      .child(svg(icon(name)).size(13));
  }

  diffstat(t, add, del) {
    const c = this.colors(t);
    return h_flex().flex_none().gap(5).text_size(10.5).font_family(settings().font_family)
      .when(add > 0, el => el.child(div().text_color(c.add).child(`+${add}`)))
      .when(del > 0, el => el.child(div().text_color(c.del).child(`−${del}`)));
  }

  statusMark(t, st) {
    const c = this.colors(t);
    return div().w(12).flex_none().flex().justify_center().text_size(11).font_semibold().font_family(settings().font_family)
      .when(Boolean(st), el => el.text_color(c[st]).child(st === "C" ? "!" : st));
  }

  // The right side of a file row: actions on hover, else +/− and the date; then the status letter.
  fileTail(t, id, abs, state, mtime, hovered) {
    const tail = h_flex().flex_none().gap(8).items_center();
    if (hovered && state?.st !== "D") {
      tail.child(h_flex().gap(2)
        .child(this.iconButton(t, `${id}-split`, "split", "Open on the right", () => this.openRight(abs), 22))
        .child(this.iconButton(t, `${id}-copy`, "copy", "Copy path", (_e, cx) => cx.write_to_clipboard(abs), 22)));
    } else {
      if (state && (state.add || state.del)) tail.child(this.diffstat(t, state.add, state.del));
      if (mtime) tail.child(div().min_w(38).text_right().text_size(11).text_color(t.dim).child(when(mtime)));
    }
    return tail.child(this.statusMark(t, state?.st));
  }

  hoverable(el, id) {
    return el.on_hover((on, cx) => {
      if (on) this.hover = id; else if (this.hover === id) this.hover = null;
      cx.notify();
    });
  }

  rows(prefix, depth, out, t, opts) {
    if (out.length >= TOTAL || depth > 40) return out;
    const c = this.colors(t), folderAbs = prefix ? under(this.root, prefix) : this.root;
    const entries = [...(this.entries.get(prefix) ?? [])];
    // Deleted files aren't on disk: they come from git.
    const gone = this.repo?.gone.get(folderAbs);
    if (gone) {
      const names = new Set(entries.map(e => e.name));
      for (const [name, dir] of gone) if (!names.has(name)) entries.push({ name, dir, deleted: true });
      entries.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    }
    for (const entry of entries) {
      if (out.length >= TOTAL) break;
      if (!opts.hidden && entry.name.startsWith(".")) continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, abs = under(this.root, path), id = `file-${path}`;
      const state = entry.dir ? null : this.stateOf(abs), folderSt = entry.dir ? this.repo?.folders.get(abs) : null;
      if (opts.changed && !(state || folderSt)) continue;
      const open = this.folders.has(path), hovered = this.hover === id, deleted = entry.deleted || state?.st === "D";
      const row = h_flex().id(id).h(26).flex_none().pl(6 + depth * 14).pr(6).gap(6).items_center().rounded(7).cursor_pointer()
        .when(hovered, el => el.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx, entry.deleted) : !deleted && this.show(path, cx))
        .child(entry.dir ? svg(icon(`chevron-${open ? "down" : "right"}`)).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(icon(entry.dir ? "folder" : "file")).size(14).flex_none().text_color(folderSt ? c[folderSt] : t.muted))
        .child(div().flex_1().min_w(0).truncate().when(deleted, el => el.text_color(t.dim).line_through()).child(entry.name))
        .child(entry.dir
          ? h_flex().flex_none().gap(8).items_center()
            .when(Boolean(entry.mtime) && !folderSt, el => el.child(div().min_w(38).text_right().text_size(11).text_color(t.dim).child(when(entry.mtime))))
            .child(div().w(12).flex_none().flex().justify_center().when(Boolean(folderSt), el => el.child(div().size(6).rounded(3).bg(c[folderSt]))))
          : this.fileTail(t, id, abs, state, entry.mtime, hovered));
      out.push(this.hoverable(row, id));
      if (entry.dir && open) this.rows(path, depth + 1, out, t, opts);
    }
    return out;
  }

  // A name with the matched part in bold.
  marked(t, text, from, length, color) {
    if (from < 0 || from >= text.length) return div().min_w(0).truncate().text_color(color).child(text);
    return h_flex().min_w(0).overflow_hidden().text_color(color)
      .child(div().flex_none().child(text.slice(0, from)))
      .child(div().flex_none().font_bold().text_color(t.foreground).child(text.slice(from, from + length)))
      .child(div().min_w(0).truncate().child(text.slice(from + length)));
  }

  resultRows(t, opts, cx) {
    this.loadAll(cx);
    if (!this.allFiles) {
      return [div().p(8).text_size(12).text_color(t.dim).child("Listing files…")];
    }
    const { hits, total } = this.search(opts.hidden), q = this.query.length;
    this.hits = hits;
    this.at = Math.min(this.at, Math.max(0, hits.length - 1));
    this.dateResults(hits, cx);
    if (!hits.length) return [div().p(8).text_size(12).text_color(t.dim).child(this.searchError ?? "No files match")];
    return hits.map((hit, n) => {
      const abs = under(this.root, hit.path), id = `hit-${hit.path}`, name = hit.path.slice(hit.slash), dir = hit.path.slice(0, Math.max(0, hit.slash - 1));
      const row = h_flex().id(id).h(38).flex_none().pl(8).pr(6).gap(7).items_center().rounded(7).cursor_pointer()
        .when(n === this.at || this.hover === id, el => el.bg(t.hover))
        .on_click((_e, cx) => this.show(hit.path, cx))
        .child(svg(icon("file")).size(14).flex_none().text_color(t.muted))
        .child(v_flex().flex_1().min_w(0)
          .child(this.marked(t, name, hit.rank < 2 && hit.at >= 0 ? hit.at - hit.slash : -1, q, t.foreground))
          .when(Boolean(dir), el => el.child(div().text_size(11).child(this.marked(t, dir, hit.rank === 2 ? hit.at : -1, q, t.dim)))))
        .child(this.fileTail(t, id, abs, this.stateOf(abs), this.dated.get(hit.path), this.hover === id));
      return this.hoverable(row, id);
    }).concat(total > hits.length ? [div().p(8).text_size(11).text_color(t.dim).child(`${total - hits.length} more · type more to narrow`)] : []);
  }

  repoBlock(t) {
    const r = this.repo, c = this.colors(t), mono = settings().font_family;
    if (!this.root) return null;
    if (!r) {
      const shown = this.root.startsWith(home()) ? "~" + this.root.slice(home().length) : this.root;
      return v_flex().px(14).pt(2).pb(10).gap(4)
        .child(h_flex().gap(7).items_center().child(svg(icon("folder")).size(14).flex_none().text_color(t.muted))
          .child(div().min_w(0).truncate().text_size(13).font_semibold().child(base(this.root) || this.root)))
        .child(div().text_size(11).text_color(t.dim).truncate().child(this.loading && !this.entries.size ? shown : `${shown} · not a git repository`));
    }
    const sub = r.sub;
    const branch = r.branch && r.branch !== "(detached)" ? r.branch : (r.oid ?? "").slice(0, 7) || "no commits";
    const changed = r.count.M + r.count.U + r.count.D;
    const legend = [["M", "modified"], ["U", "new"], ["D", "deleted"]].filter(([k]) => r.count[k]);
    return v_flex().px(14).pt(2).pb(10)
      .child(h_flex().gap(7).items_center().min_w(0)
        .child(svg(icon("folder-git")).size(14).flex_none().text_color(t.muted))
        .child(div().flex_none().text_size(13).font_semibold().child(r.name))
        .when(Boolean(sub), el => el.child(div().min_w(0).truncate().text_size(12).text_color(t.dim).child(`/ ${sub}`))))
      .child(h_flex().mt(4).gap(5).items_center().text_size(11).text_color(t.dim)
        .child(svg(icon("branch")).size(11).flex_none())
        .child(div().min_w(0).truncate().font_family(mono).text_color(t.muted).child(branch))
        .when(r.ahead > 0, el => el.child(h_flex().ml(4).flex_none().gap(2).items_center().text_color(t.muted).tooltip(`${r.ahead} to push`)
          .child(svg(icon("up")).size(11).text_color(c.add)).child(String(r.ahead))))
        .when(r.behind > 0, el => el.child(h_flex().ml(4).flex_none().gap(2).items_center().text_color(t.muted).tooltip(`${r.behind} to pull`)
          .child(svg(icon("down")).size(11).text_color(c.M)).child(String(r.behind)))))
      .when(changed > 0, el => el
        .child(h_flex().mt(10).h(3).gap(2).children(legend.map(([k]) => div().h_full().flex_basis(0).flex_grow(r.count[k]).rounded(2).bg(c[k]))))
        .child(h_flex().mt(7).gap(10).items_center().text_size(11).text_color(t.muted)
          .children(legend.map(([k, label]) => h_flex().flex_none().gap(5).items_center().child(div().size(6).rounded(3).bg(c[k])).child(`${r.count[k]} ${label}`)))
          .child(div().flex_1())
          .child(this.diffstat(t, r.add, r.del))));
  }

  searchRow(t) {
    return h_flex().pl(10).pr(8).pb(8).gap(4).items_center()
      .on_key_down((e, cx) => {
        if (!this.query && e.key !== "escape") return;
        const n = this.hits?.length ?? 0;
        if (e.key === "down" && n) this.at = (this.at + 1) % n;
        else if (e.key === "up" && n) this.at = (this.at + n - 1) % n;
        else if (e.key === "escape") { this.input.set_value(""); this.query = ""; this.input.blur(); }
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().flex_1().min_w(0).h(28).pl(8).pr(4).gap(7).items_center().rounded(7).border_1()
        .border_color(this.typing ? t.accent : t.input).bg(t.background)
        .child(svg(icon("search")).size(13).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().min_w(0).h_full().text_size(12.5).text_color(t.foreground))
        .when(Boolean(this.query), el => el.child(this.iconButton(t, "files-clear", "x", "Clear", (_e, cx) => {
          this.input.set_value(""); this.query = ""; cx.notify();
        }, 18))))
      .child(this.iconButton(t, "files-more", "more", "View options", () => {
        openOverlay({ mod: "repo-files", kind: "popup", width: 230, height: 112, at: "pointer", props: { view: "menu" } });
      }));
  }

  renderMenu(t) {
    const o = options(), overlay = props()?.overlay;
    const item = (id, name, label, checked, act, separated) => v_flex()
      .when(separated, el => el.child(div().mx(7).my(4).h(1).bg(t.border)))
      .child(h_flex().id(id).h(31).px(8).gap(9).items_center().rounded(7).cursor_pointer().text_color(t.foreground)
        .hover(s => s.bg(t.hover)).on_click(() => { act(); closeOverlay(overlay); })
        .child(svg(icon(name)).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(label))
        .when(checked, el => el.child(svg(icon("check")).size(13).flex_none().text_color(t.muted))));
    return v_flex().id("files-menu").w_full().p(5).bg(t.popover).text_size(12.8)
      .child(item("fm-hidden", "eye", "Show hidden files", o.hidden, () => setOption({ hidden: !o.hidden })))
      .child(item("fm-changed", "diff", "Changed files only", o.changed, () => setOption({ changed: !o.changed })))
      .child(item("fm-collapse", "collapse", "Collapse all", false, () => setOption({ collapseAt: Date.now() }), true));
  }

  renderPane(t) {
    const { path } = this.pane, font = settings(), slash = path.lastIndexOf("/");
    const dir = path.slice(0, slash), shown = dir.startsWith(home()) ? "~" + dir.slice(home().length) : dir;
    return v_flex().id("file-pane").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5)
      .child(h_flex().h(30).flex_none().px(12).gap(7).items_center().border_b(1).border_color(t.border)
        .child(svg(icon("file")).size(13).flex_none().text_color(t.muted))
        .child(div().flex_none().font_medium().child(path.slice(slash + 1)))
        .child(div().min_w(0).truncate().text_size(11).text_color(t.dim).child(shown)))
      .child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…"));
  }

  render(cx) {
    const t = theme();
    if (props()?.view === "menu") return this.renderMenu(t);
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
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    const searching = Boolean(this.query) && !this.file;
    const list = searching ? this.resultRows(t, opts, cx) : this.file ? [] : this.rows("", 0, [], t, opts);
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().pl(14).pr(8).gap(6).items_center()
        .when(Boolean(this.file), el => el.pl(8).child(this.iconButton(t, "files-back", "back", "Back to the files", (_e, cx) => { this.show(null); cx.notify(); })))
        .child(div().flex_none().font_medium().child(this.file ? base(this.file) : "Files"))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(this.file && this.file.includes("/") ? this.file.slice(0, this.file.lastIndexOf("/")) : ""))
        .when(!this.file, el => el.child(this.iconButton(t, "files-refresh", "refresh", "Refresh", (_e, cx) => {
          if (this.context) this.context.catchUp = true;
          this.refresh(cx);
        }))))
      .when(!this.file, el => el
        .child(this.repoBlock(t) ?? div())
        .child(this.searchRow(t))
        .when(searching, el => el.child(h_flex().px(14).pt(6).pb(4).justify_between().border_t(1).border_color(t.border).text_size(11).text_color(t.dim)
          .child(this.found && this.allFiles ? `${this.found.total} ${this.found.total === 1 ? "file" : "files"}` : "")
          .child("↑↓ ⏎ open · esc clear")))
        .child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().px(6).py(4)
          .when(!searching, el => el.border_t(1).border_color(t.border))
          .children(list)
          .when(!searching && (Boolean(this.error) || !list.length), el => el.child(div().p(8).text_size(12).text_color(t.dim)
            .child(this.error || (this.loading ? "Loading files…" : !this.root ? "No folder" : opts.changed ? "No changes here" : "No files"))))
          .when(!searching && this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(div().h(1).flex_none().bg(t.border)).child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || "Loading file…")));
  }
}
