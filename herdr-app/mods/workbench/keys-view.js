import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { keys as liveKeys } from "herdr";
import { HEIGHT, RADIUS, TEXT, mono, tint } from "./lib/ui/tokens.js";
import { button, field, iconButton, segments } from "./lib/ui/controls.js";
import { readJson, updateJson, writeJson } from "./lib/config/store.js";
import { PANELS } from "./lib/panels/panels.js";
import { DEFAULT_PREFIX, DIGITS, actionOf, actions, chord, norm, prefix, pretty } from "./lib/actions/registry.js";

// Workbench > Keys: the prefix and what follows it (workbench.json), and the direct keys (keys.json). Nothing is written
// before Save, except the section below while a key is being recorded.

const GROUPS = ["Panels", "Tabs", "Panes", "Spaces", "Agents", "Other", "My commands"];
// Keys terminal programs need: usable, but the person should know what they take.
const TERMINAL = {
  "ctrl-c": "stops programs",
  "ctrl-d": "ends input",
  "ctrl-l": "clears the screen",
  "ctrl-r": "searches history",
  "ctrl-w": "deletes a word",
  "ctrl-a": "goes to the start of the line",
  "ctrl-e": "goes to the end of the line",
  "ctrl-u": "deletes the line",
  "ctrl-k": "deletes to the end",
  "ctrl-z": "suspends programs",
  "ctrl-[": "is Escape",
};
// While this window has the keyboard, keys bound in keys.json would act instead of being recorded: this section sends
// them here for as long as a key is being recorded.
const RECORDING = "mod:workbench";
const BASELINE = "data/keys-baseline.json"; // keys.json before the first change made here: what "back" goes to

const words = (s) => s.replace(/[._:-]+/g, " ").trim();
const textOf = (action) => (typeof action === "string" ? action : `${action?.command ?? "?"} ${Object.values(action?.args ?? {}).join(" ")}`);

// A keys.json binding's name and group: its action's in the registry (lib/actions/registry.js), else from the command.
function labelOf(action, config) {
  const text = textOf(action),
    known = actionOf(text, config);
  if (known) return known.label;
  const m = /^(my-sheet-tabs|(?:tab|space)\.select)[.:](.+)$/.exec(text);
  if (m?.[1] === "my-sheet-tabs") return `Tab ${m[2].replace("tab-", "")}`;
  if (m?.[1] === "tab.select") return `Tab ${m[2]} (whole space)`;
  if (m?.[1] === "space.select") return `Space ${m[2]}`;
  return text.startsWith("send:") ? "Send keys to the program" : words(text).replace(/^./, (c) => c.toUpperCase());
}

const groupOf = (action, section, config) => {
  if (section === "terminal") return "Terminal";
  const a = textOf(action),
    known = actionOf(a, config);
  if (known) return known.group;
  return /^(tab\.|my-sheet-tabs)/.test(a)
    ? "Tabs"
    : a.startsWith("pane.")
      ? "Panes"
      : a.startsWith("space.")
        ? "Spaces"
        : a.startsWith("agent.")
          ? "Agents"
          : "Other";
};

export class KeysView {
  constructor(bench, file) {
    this.mode = "after";
    this.prefix = prefix(bench);
    this.keys = { ...(bench.keys ?? {}) };
    this.commands = (bench.commands ?? []).map((c) => this.command(c));
    this.file = file; // keys.json as it was read
    this.map = JSON.parse(JSON.stringify(file)); // and as it will be saved
    delete this.map[RECORDING];
    this.baseline = null;
    this.filter = InputState.new({ placeholder: "Find an action…" });
    this.filter.on("change", (_e, cx) => cx.notify());
    this.recording = null; // { kind: "after" | "prefix" | "direct", id, row? }
    this.conflict = null;
    this.taken = [];
  }

  command(c = { id: `c${Date.now().toString(36)}`, name: "", command: "" }) {
    return {
      id: c.id,
      name: InputState.new({ value: c.name ?? "", placeholder: "Tests" }),
      command: InputState.new({ value: c.command ?? "", placeholder: "npm test" }),
    };
  }

  // What the list is made from: this window's unsaved state.
  draft(panels) {
    return {
      panels,
      prefix: this.prefix,
      keys: this.keys,
      commands: this.commands.map((c) => ({ id: c.id, name: c.name.value().trim(), command: c.command.value().trim() })),
    };
  }

  saved(panels) {
    const d = this.draft(panels),
      ids = new Set(actions(d).map((a) => a.id));
    return {
      prefix: d.prefix === DEFAULT_PREFIX ? undefined : d.prefix,
      commands: d.commands.filter((c) => c.command),
      keys: Object.fromEntries(Object.entries(this.keys).filter(([id]) => ids.has(id))),
    };
  }

  // ---- recording

  async record(what, cx) {
    this.conflict = null;
    this.recording = { ...what, ready: false };
    cx.notify();
    const bound = [
      ...new Set(
        Object.entries(this.file)
          .filter(([s]) => s === "global" || s.startsWith("layout:"))
          .flatMap(([, m]) => Object.keys(m)),
      ),
    ];
    this.taken = bound;
    const mine = this.recording;
    try {
      await updateJson("keys.json", (d) => ({ ...d, [RECORDING]: Object.fromEntries(bound.map((k, i) => [k, `workbench.rec-${i}`])) }));
      for (let i = 0; i < 40 && this.recording === mine && !liveKeys().some((k) => k.section === RECORDING); i++) await cx.sleep(50);
    } catch (e) {
      if (this.recording === mine) this.recording = null;
      this.note = `Can't record a key now: ${String(e?.message ?? e)}`;
    }
    if (this.recording === mine) mine.ready = true;
    else if (!this.recording) await clearRecording(); // cancelled while the section was being written
    cx.notify();
  }

  async stop(cx) {
    this.recording = null;
    cx?.notify();
    await clearRecording();
  }

  // A bound key arrives as a command, any other as a key event.
  onCommand(name, panels, cx) {
    const n = /^rec-(\d+)$/.exec(name)?.[1];
    if (n !== undefined && this.recording) this.take(norm(this.taken[Number(n)]), panels, cx);
  }

  onKey(e, panels, cx) {
    if (!this.recording) return false;
    const key = chord(e);
    if (!key) return true;
    if (key === "escape") cx.spawn((cx) => this.stop(cx));
    else if (key === "backspace") this.put(null, cx);
    else this.take(key, panels, cx);
    return true;
  }

  take(key, panels, cx) {
    const r = this.recording,
      refuse = (why) => {
        this.note = why;
        cx.notify();
      };
    if (r.kind === "after") {
      const direct = this.rows(panels).find((x) => x.key && x.section !== "terminal" && norm(x.key) === norm(key) && x.action !== "prefix-keys.open");
      if (norm(key) === norm(this.prefix)) return refuse(`${pretty(key)} is the prefix itself: twice, it goes to the program.`);
      if (direct) return refuse(`${pretty(key)} works at once as “${direct.label}”, so it can't follow the prefix.`);
      if (/^((ctrl|shift)-)?[1-9]$/.test(norm(key)) && actions({}).find((a) => a.id === r.id)?.key !== norm(key))
        return refuse("The digits go to tabs, spaces (⌃) and agents (⇧).");
    }
    const plain = !/^(ctrl|alt|cmd)-/.test(norm(key)) && !/^(shift-)?f\d+$/.test(key);
    if (r.kind !== "after" && plain) {
      this.note = "Add ⌘, ⌃ or ⌥: this key types a character.";
      return cx.notify();
    }
    if (r.kind === "direct" && norm(key) === norm(this.prefix)) return refuse(`${pretty(key)} is the prefix: change that one first.`);
    const other =
      r.kind === "after"
        ? actions(this.draft(panels)).find((a) => a.id !== r.id && a.key && norm(a.key) === norm(key))
        : (this.rows(panels).find(
            (x) => x.key && norm(x.key) === norm(key) && !(r.kind === "prefix" && x.action === "prefix-keys.open") && x !== r.row && x.id !== r.row?.id,
          ) ??
          actions(this.draft(panels))
            .filter((a) => a.key && norm(a.key) === norm(key))
            .map((a) => ({ ...a, after: true }))[0]); // a direct key acts first, so that one would stop working
    if (other) {
      this.conflict = { recording: r, key, other };
      cx.spawn((cx) => this.stop(cx));
      return;
    }
    this.put(key, cx);
  }

  put(key, cx, r = this.recording) {
    this.note =
      key && r.kind !== "after" && TERMINAL[norm(key)] ? `${pretty(key)} ${TERMINAL[norm(key)]} in terminal programs: they won't get it any more.` : null;
    if (r.kind === "after") this.keys[r.id] = key;
    else if (r.kind === "prefix") {
      if (!key) return;
      const old = this.prefix;
      this.prefix = key;
      this.rebind("global", old, key, "prefix-keys.open");
      this.rebind("mod:prefix-keys", old, key, "prefix-keys.literal");
    } else this.rebind(r.row.section, r.row.key, key, r.row.action);
    cx.spawn((cx) => this.stop(cx));
    cx.notify();
  }

  rebind(section, old, key, action) {
    const m = { ...(this.map[section] ?? {}) };
    for (const k of Object.keys(m)) if (old && norm(k) === norm(old) && JSON.stringify(m[k]) === JSON.stringify(action)) delete m[k];
    if (key) m[key] = action;
    this.map[section] = m;
  }

  replace(cx) {
    const { recording, key, other } = /** @type {any} */ (this.conflict);
    this.conflict = null;
    if (recording.kind === "after" || other.after) this.keys[other.id] = null;
    else this.rebind(other.section, other.key, null, other.action);
    this.put(key, cx, recording);
  }

  // ---- direct keys

  rows(panels) {
    const out = [];
    for (const [section, m] of Object.entries(this.map)) {
      if (section.startsWith("mod:") || (section.startsWith("layout:") && section !== "layout:my-main")) continue;
      for (const [key, action] of Object.entries(m)) {
        // Covered by my layout's own key: pressing it never gets here.
        if (section === "global" && Object.keys(this.map["layout:my-main"] ?? {}).some((k) => norm(k) === norm(key))) continue;
        out.push({ id: `${section}|${key}`, section, key, action });
      }
    }
    for (const p of PANELS)
      if (!out.some((x) => x.action === `panels.${p.id}`)) out.push({ id: `panels.${p.id}`, section: "global", key: null, action: `panels.${p.id}` });
    // What had a key before and lost it here stays in the list, to get one again.
    for (const from of [this.baseline ?? {}, this.file]) {
      for (const [section, m] of Object.entries(from)) {
        if (section.startsWith("mod:") || (section.startsWith("layout:") && section !== "layout:my-main")) continue;
        for (const action of Object.values(m)) {
          const same = (x) => JSON.stringify(x.action) === JSON.stringify(action);
          const bound = Object.values(this.map[section] ?? {}).some((x) => same({ action: x }));
          if (!bound && action !== "prefix-keys.open" && !out.some((x) => x.section === section && same(x)))
            out.push({ id: `${section}|${JSON.stringify(action)}`, section, key: null, action });
        }
      }
    }
    const config = this.draft(panels);
    return out.map((x) => ({ ...x, label: labelOf(x.action, config), group: groupOf(x.action, x.section, config) }));
  }

  // Back to how keys.json had this action before anything was changed here.
  restore(row, cx) {
    const was = Object.entries((this.baseline ?? this.file)[row.section] ?? {})
      .filter(([, a]) => JSON.stringify(a) === JSON.stringify(row.action))
      .map(([k]) => k);
    const taken = /** @type {[string, [string, any]][]} */ (
      was.map((k) => [k, Object.entries(this.map[row.section] ?? {}).find(([x, a]) => norm(x) === norm(k) && JSON.stringify(a) !== JSON.stringify(row.action))])
    ).find(([, x]) => x);
    if (taken) {
      this.note = `${pretty(taken[0])} is “${labelOf(taken[1][1])}” now: change that one first.`;
      return cx.notify();
    }
    this.rebind(row.section, row.key, null, row.action);
    for (const k of was) this.rebind(row.section, null, k, row.action);
    cx.notify();
  }

  // An action after the prefix back to its usual key, unless another has that now.
  usual(a, panels, cx) {
    const other = a.standard && actions(this.draft(panels)).find((x) => x.id !== a.id && x.key && norm(x.key) === norm(a.standard));
    if (other) this.note = `${pretty(a.standard)} is “${other.label}” now: change that one first.`;
    else delete this.keys[a.id];
    cx.notify();
  }

  // Only what was changed here is written, onto the file as it is now.
  async write() {
    if (!this.baselineText) {
      this.baselineText = await writeJson(BASELINE, this.file, null).catch(() => null);
      this.baseline = JSON.parse(JSON.stringify(this.file));
    }
    const before = this.file,
      after = this.map;
    const next = await updateJson("keys.json", (d) => {
      delete d[RECORDING];
      for (const section of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (section === RECORDING) continue;
        const a = before[section] ?? {},
          b = after[section] ?? {},
          m = { ...(d[section] ?? {}) };
        for (const k of Object.keys(a)) if (!(k in b)) delete m[k];
        for (const k of Object.keys(b)) if (JSON.stringify(a[k]) !== JSON.stringify(b[k])) m[k] = b[k];
        if (Object.keys(m).length || section in d) d[section] = m;
      }
      return d;
    });
    this.file = JSON.parse(JSON.stringify(next));
    this.map = JSON.parse(JSON.stringify(next));
  }

  // ---- drawing

  cap(t, id, key, recording, onClick) {
    const on = recording && this.recording;
    return div()
      .id(id)
      .min_w(46)
      .h(HEIGHT.sm)
      .px(8)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .rounded(RADIUS.control)
      .border_1()
      .cursor_pointer()
      .border_color(on ? t.accent : t.input)
      .bg(t.raised)
      .text_color(on ? t.accent : key ? t.foreground : t.dim)
      .font_family(mono())
      .text_size(TEXT.meta)
      .hover((s) => s.border_color(t.accent))
      .tooltip(on ? "Esc cancels, ⌫ removes the key" : "Click, then press the new key")
      .on_click(onClick)
      .child(on ? (this.recording.ready ? "press keys…" : "…") : pretty(key));
  }

  // The key of an action after the prefix; Panels shows it too.
  afterCap(t, id, key, withPrefix = false) {
    const on = this.recording?.kind === "after" && this.recording.id === id;
    return h_flex()
      .gap(5)
      .items_center()
      .flex_none()
      .when(withPrefix, (el) => el.child(div().text_size(TEXT.meta).text_color(t.dim).child(pretty(this.prefix))))
      .child(this.cap(t, `wk-after-${id}`, key, on, (_e, cx) => cx.spawn((cx) => this.record({ kind: "after", id }, cx))));
  }

  conflictBar(t) {
    const c = this.conflict;
    if (!c) return div();
    return h_flex()
      .px(12)
      .py(8)
      .gap(8)
      .items_center()
      .rounded(RADIUS.menu)
      .bg(tint(t.ansi3, 0.1))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .whitespace_normal()
          .text_size(TEXT.body)
          .child(`${pretty(c.key)} is already “${c.other.label}”. Replace it? That one is left without a key.`),
      )
      .child(
        button(
          "wk-keep",
          "Keep",
          (_e, cx) => {
            this.conflict = null;
            cx.notify();
          },
          { kind: "ghost" },
        ),
      )
      .child(button("wk-replace", "Replace", (_e, cx) => this.replace(cx), { kind: "primary" }));
  }

  render(t, panels, heading) {
    const q = this.filter.value().trim().toLowerCase(),
      hit = (label, key) => !q || label.toLowerCase().includes(q) || pretty(key).toLowerCase().includes(q);
    const seg = segments(
      "wk-mode",
      [
        { value: "after", label: "After prefix" },
        { value: "direct", label: "Direct" },
      ],
      this.mode,
      (v, cx) => {
        this.mode = v;
        this.conflict = null;
        cx.notify();
      },
    );
    const back = (id, onClick) => iconButton(id, "rotate-ccw", "Back to the usual key", onClick);
    const line = (id, label, aside, cap, reset) =>
      h_flex()
        .id(id)
        .h(38)
        .px(12)
        .gap(10)
        .items_center()
        .border_t(1)
        .border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().child(label))
        .when(Boolean(aside), (el) => el.child(div().flex_none().text_size(TEXT.meta).text_color(t.dim).child(aside)))
        .child(cap)
        .child(reset ?? div().w(26).flex_none());
    const box = (title, rows) =>
      v_flex()
        .rounded(RADIUS.dialog)
        .border_1()
        .border_color(t.border)
        .bg(t.chrome)
        .overflow_hidden()
        .child(div().px(12).py(7).text_size(TEXT.meta).text_color(t.dim).child(title.toUpperCase()))
        .children(rows);

    let boxes;
    if (this.mode === "after") {
      // What can go after the prefix: what has a key there or is in the palette; Herdr's own (Copy, Quit…) have direct keys only.
      const all = actions(this.draft(panels)).filter((a) => !a.command && (a.standard || a.key || a.palette) && hit(a.label, a.key));
      const digits = DIGITS.filter(([key, label]) => hit(label, key));
      boxes = GROUPS.filter((g) => g !== "My commands")
        .map((g) => [
          g,
          [
            ...all
              .filter((a) => a.group === g)
              .map((a) =>
                line(
                  `wk-${a.id}`,
                  a.label,
                  null,
                  this.afterCap(t, a.id, a.key),
                  a.key === a.standard ? null : back(`wk-back-${a.id}`, (_e, cx) => this.usual(a, panels, cx)),
                ),
              ),
            ...digits
              .filter((d) => d[2] === g)
              .map(([key, label]) =>
                line(
                  `wk-d-${key}`,
                  label,
                  "always",
                  div().min_w(46).flex_none().text_center().text_size(TEXT.meta).text_color(t.dim).child(key.replace("ctrl-", "⌃").replace("shift-", "⇧")),
                ),
              ),
          ],
        ])
        .filter(([, rows]) => rows.length)
        .map(([g, rows]) => box(g, rows));
      boxes.push(this.commandsBox(t, panels, box));
    } else {
      const all = this.rows(panels).filter((x) => hit(x.label, x.key));
      boxes = ["Panels", "Tabs", "Panes", "Spaces", "Agents", "Terminal", "Other", "My commands"]
        .map((g) => /** @type {[string, any[]]} */ ([g, all.filter((x) => x.group === g && x.action !== "prefix-keys.open")]))
        .filter(([, rows]) => rows.length)
        .map(([g, rows]) =>
          box(
            g,
            rows.map((x) => {
              const on = this.recording?.kind === "direct" && this.recording.row.id === x.id;
              const was = (this.baseline ?? this.file)[x.section] ?? {},
                changed = x.key
                  ? JSON.stringify(was[x.key]) !== JSON.stringify(x.action)
                  : Object.values(was).some((a) => JSON.stringify(a) === JSON.stringify(x.action));
              return line(
                `wk-${x.id}`,
                x.label,
                null,
                this.cap(t, `wk-cap-${x.id}`, x.key, on, (_e, cx) => cx.spawn((cx) => this.record({ kind: "direct", id: x.id, row: x }, cx))),
                changed ? back(`wk-back-${x.id}`, (_e, cx) => this.restore(x, cx)) : null,
              );
            }),
          ),
        );
    }
    return v_flex()
      .gap(14)
      .child(
        h_flex()
          .items_start()
          .gap(12)
          .child(
            div()
              .flex_1()
              .min_w(0)
              .child(
                heading(
                  "Keys",
                  this.mode === "after"
                    ? "Press the prefix, then one of these. Click a key to change it."
                    : "Work at once, without the prefix (Herdr's keys.json).",
                ),
              ),
          )
          .child(
            h_flex()
              .gap(8)
              .items_center()
              .flex_none()
              .child(div().text_color(t.muted).child("Prefix"))
              .child(
                this.cap(t, "wk-prefix", this.prefix, this.recording?.kind === "prefix", (_e, cx) => cx.spawn((cx) => this.record({ kind: "prefix" }, cx))),
              ),
          ),
      )
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(seg)
          .child(
            div()
              .flex_1()
              .min_w(0)
              .child(field("wk-filter", Input.new(this.filter).w_full().text_color(t.foreground), { icon: "search" })),
          ),
      )
      .child(this.conflictBar(t))
      .when(Boolean(this.note), (el) => el.child(div().text_size(TEXT.body).text_color(t.ansi3).whitespace_normal().child(this.note)))
      .children(boxes);
  }

  // Own commands: typed into the terminal, by a key after the prefix or from the terminal's right-click menu.
  commandsBox(t, panels, box) {
    const all = actions(this.draft(panels));
    return box("My commands", [
      ...this.commands.map((c) =>
        h_flex()
          .id(`wk-c-${c.id}`)
          .h(46)
          .px(12)
          .gap(8)
          .items_center()
          .border_t(1)
          .border_color(t.border)
          .child(
            div()
              .w(130)
              .flex_none()
              .child(field(`wk-cn-${c.id}`, Input.new(c.name).w_full().text_color(t.foreground), { monospace: true })),
          )
          .child(
            div()
              .flex_1()
              .min_w(0)
              .child(field(`wk-cc-${c.id}`, Input.new(c.command).w_full().text_color(t.foreground), { monospace: true })),
          )
          .child(this.afterCap(t, `command-${c.id}`, all.find((a) => a.id === `command-${c.id}`)?.key ?? null))
          .child(
            iconButton(`wk-cx-${c.id}`, "x", "Remove", (_e, cx) => {
              this.commands = this.commands.filter((x) => x !== c);
              delete this.keys[`command-${c.id}`];
              cx.notify();
            }),
          ),
      ),
      div()
        .px(8)
        .py(6)
        .border_t(1)
        .border_color(t.border)
        .child(
          button(
            "wk-c-add",
            "Add a command (also in the terminal's right-click menu)",
            (_e, cx) => {
              this.commands.push(this.command());
              cx.notify();
            },
            { kind: "ghost", icon: "plus" },
          ),
        ),
    ]);
  }
}

export async function loadKeys(bench) {
  await clearRecording();
  const [file, base] = await Promise.all([readJson("keys.json"), readJson(BASELINE)]);
  if (file.broken) throw new Error("keys.json is not valid JSON: fix it first (keys.error says where)");
  const view = new KeysView(bench, file.data);
  view.baselineText = base.text;
  view.baseline = base.text ? base.data : null;
  return view;
}

export async function clearRecording() {
  const { data } = await readJson("keys.json");
  if (RECORDING in data)
    await updateJson("keys.json", (d) => {
      delete d[RECORDING];
      return d;
    });
}
