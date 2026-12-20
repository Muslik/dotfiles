// @ts-check
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { agents, appHome, exec, home, notify, readTextFile, run, window, checking } from "herdr";
import { setShared, shared } from "../config/state.js";
import { icon } from "../ui/icons.js";
import { tint } from "../ui/tokens.js";

// What each running agent is doing, from agent-live.py: model, effort, context, last reply, prompt cache, and the
// background work it started (subagents, shells, monitors, cron jobs, wakeups). One copy of the sidebar asks
// (pollLive), every copy reads shared "agents.live". Copied into my-sheet-side by sync.py.

/**
 * @typedef {Record<string, import("../ui/tokens.js").Color>} Theme
 * @typedef {import("herdr").AgentInfo} AgentInfo
 * @typedef {"subagent" | "shell" | "monitor" | "cron" | "wakeup"} TaskKind
 * @typedef {{ kind: TaskKind, id: string, title: string, started: number, status: "working" | "idle", type?: string | null,
 *   at?: number | null, schedule?: string | null, file?: string | null }} Task background work an agent started
 * @typedef {import("../config/state.js").SharedState["agents.live"][string]} Live what agent-live.py says of an agent
 *   (also window, replyAt, cacheUntil, pid, tasks)
 * @typedef {{ expArmed?: string | null, hoveredTask?: string | null }} Holder the view drawing the rows: their hover and armed state
 */

const KEY = "agents.live";
const SCRIPT = () => `${appHome()}/mods/workbench/agent-live.py`;
/** @type {Record<string, import("../ui/icons.js").IconName>} */
const KIND_ICON = { agent: "bot", subagent: "git-fork", shell: "terminal", monitor: "activity", cron: "calendar-clock", wakeup: "alarm-clock" };
/** @type {Record<string, string>} */
const KIND_NAME = { subagent: "Subagent", shell: "Background command", monitor: "Monitor", cron: "Scheduled prompt", wakeup: "Wakeup" };

/** What agent `address` is doing, or null. @param {string} address @returns {Live | null} */
export const liveOf = (address) => shared(KEY)?.[address] ?? null;
/** The background work agent `address` started. @param {string} address @returns {Task[]} */
export const liveTasks = (address) => liveOf(address)?.tasks ?? [];

/** A duration, short: "<1m", "5m", "3h", "2d". @param {number} ms @returns {string} */
export function ago(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

/** @param {number} ms */
const clock = (ms) => new Date(ms).toTimeString().slice(0, 5);
/** The color of a context use: green, yellow from 50%, red from 80%. @param {Theme} t @param {number} pct @returns {import("../ui/tokens.js").Color} */
export const ctxColor = (t, pct) => (pct >= 80 ? t.ansi1 : pct >= 50 ? t.ansi3 : t.ansi2);
/** @param {number} n */
const short = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/**
 * Keeps shared "agents.live" current: asked when an agent's status changes (a turn ended, one started), else every 15 s,
 * only while the window shows.
 * @param {any} cx the asking view's
 */
export function pollLive(cx) {
  if (checking()) return;
  let sig = "",
    last = 0,
    busy = false;
  /** @param {any} cx */
  const ask = (cx) => {
    busy = true;
    cx.spawn(async () => {
      try {
        const r = await exec("python3", [SCRIPT()], { timeout: 20000 });
        if (r.code !== 0) return;
        const found = JSON.parse(r.stdout).terminals ?? {};
        if (JSON.stringify(found) !== JSON.stringify(shared(KEY) ?? {})) setShared(KEY, found);
      } catch {
      } finally {
        busy = false;
        last = Date.now();
      }
    });
  };
  ask(cx);
  cx.timer.every(3000, (/** @type {any} */ cx) => {
    if (busy || window()?.visible === false) return;
    const now = agents()
      .map((a) => `${a.address}:${a.status}`)
      .join(",");
    if (now !== sig || Date.now() - last > 15000) {
      sig = now;
      ask(cx);
    }
  });
}

/**
 * The agent's second line: "Opus 5.5 · high · 42% · 3m", the % in its color; others: program · time.
 * @param {Theme} t
 * @param {AgentInfo} a
 * @param {Live | null} live
 * @param {string | null | undefined} duration shown when the agent hasn't replied yet
 * @returns {import("gpui-kit").Element}
 */
export function liveLine(t, a, live, duration) {
  const bits = live ? [live.model, live.effort].filter(Boolean) : [a.program?.name].filter(Boolean);
  const when = live?.replyAt ? ago(Date.now() - live.replyAt) : duration;
  const tip = live
    ? [
        live.model,
        live.effort && `effort ${live.effort}`,
        live.ctx != null && `context ${live.ctx}%${live.tokens ? ` (${short(live.tokens)} of ${short(live.window ?? 0)})` : ""}`,
        live.replyAt && `replied ${ago(Date.now() - live.replyAt)} ago`,
        live.cacheUntil && `cache ${live.cacheUntil > Date.now() ? "until" : "expired at"} ${clock(live.cacheUntil)}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;
  return h_flex()
    .id(`live-${a.address}`)
    .min_w(0)
    .gap(4)
    .items_center()
    .text_size(10.5)
    .text_color(t.dim)
    .when(Boolean(tip), (el) => el.tooltip(tip))
    .child(div().min_w(0).truncate().child(bits.join(" \u00b7 ")))
    .when(live?.ctx != null, (el) =>
      el.child(div().flex_none().child("\u00b7")).child(div().flex_none().text_color(ctxColor(t, live.ctx)).child(`${live.ctx}%`)),
    )
    .when(Boolean(when), (el) => el.child(div().flex_none().child(`\u00b7 ${when}`)));
}

/** Whether a waiting Claude agent's prompt cache is gone. @param {AgentInfo} a @param {Live | null} live @returns {boolean} */
export const expired = (a, live) => live?.agent === "claude" && live.cacheUntil && live.cacheUntil < Date.now() && (a.status === "idle" || a.status === "done");

/**
 * "exp." once the prompt cache is gone; a click arms "clear + recap", a second one runs it.
 * @param {Theme} t
 * @param {AgentInfo} a
 * @param {Live | null} live
 * @param {Holder} holder
 * @returns {import("gpui-kit").Element | null}
 */
export function expPill(t, a, live, holder) {
  if (!expired(a, live)) return null;
  const armed = holder.expArmed === a.address;
  return h_flex()
    .id(`exp-${a.address}`)
    .h(18)
    .px(5)
    .flex_none()
    .items_center()
    .rounded(4)
    .text_size(10.5)
    .text_color(t.ansi1)
    .cursor_pointer()
    .when(armed, (el) => el.bg(tint(t.ansi1, 0.15)).font_semibold())
    .hover((s) => s.bg(tint(t.ansi1, 0.1)))
    .tooltip(
      armed
        ? "Click again: the agent writes a recap, then /clear and it goes on from the recap"
        : "Prompt cache expired: the next prompt re-reads the whole chat. Click for clear + recap",
    )
    .on_click((_e, cx) => {
      cx.stop_propagation();
      if (!armed) {
        holder.expArmed = a.address;
        cx.timer.after(4000, (/** @type {any} */ cx) => {
          if (holder.expArmed === a.address) {
            holder.expArmed = null;
            cx.notify();
          }
        });
      } else {
        holder.expArmed = null;
        recap(a, live, cx);
      }
      cx.notify();
    })
    .child(armed ? "clear + recap" : "exp.");
}

/** @param {number} s */
const pause = (s) => exec("sleep", [String(s)]);
// hc through exec, for its timeout: a recap turn takes longer than exec's default 30 s.
/** @param {string[]} args @param {number} [timeout] ms */
const hc = (args, timeout = 30000) => exec("hc", args, { timeout });
/** @param {string} address */
const statusOf = (address) => agents().find((x) => x.address === address)?.status ?? null;
/** @param {string | null} status */
const between = (status) => status === "idle" || status === "done";
/** @param {number} pid @returns {Promise<string | null>} */
const sessionOf = async (pid) => {
  try {
    return JSON.parse(await readTextFile(`${home()}/.claude/sessions/${pid}.json`)).sessionId ?? null;
  } catch {
    return null;
  }
};

// The agent answers with a recap (in its reply: no file to ask permission for), then /clear, then the recap goes back in
// as the first message of the new conversation.
/** @param {AgentInfo} a @param {Live} live @param {any} cx */
function recap(a, live, cx) {
  cx.spawn(async () => {
    try {
      if (!between(statusOf(a.address))) throw new Error("the agent is busy: try once its turn ends");
      const asked = await hc(
        [
          "send",
          "--wait",
          "--timeout",
          "600",
          a.address,
          "Reply with a recap of this whole conversation, to go on from it after /clear: the goal, decisions made, the current state, files touched, open questions and the next step. Don't use tools: answer only with the recap.",
        ],
        610000,
      );
      if (asked.code !== 0) throw new Error((asked.stderr || asked.stdout || "the agent didn't answer").trim().split("\n").at(-1));
      if (!between(statusOf(a.address))) throw new Error("the agent didn't finish its recap");
      const reply = await exec("python3", [SCRIPT(), "reply", live.session]);
      const text = reply.code === 0 ? reply.stdout.trim() : "";
      if (text.length < 40) throw new Error("the agent's reply isn't a recap");
      const before = await sessionOf(live.pid);
      // Typed, not pasted: a pasted "/clear" is only a message to the agent. Its menu picks /clear, Enter runs it.
      const typed = await hc(["keys", a.address, "/", "c", "l", "e", "a", "r"]);
      if (typed.code !== 0) throw new Error((typed.stderr || "/clear wasn't typed").trim().split("\n").at(-1));
      await pause(0.7);
      await hc(["keys", a.address, "enter"]);
      // Until Claude Code starts the new conversation (its session file names it), and its start hooks have run.
      let moved = false;
      for (let i = 0; i < 30 && !moved; i++) {
        await pause(0.5);
        moved = (await sessionOf(live.pid)) !== before;
      }
      if (!moved) throw new Error("/clear didn't start a new conversation: the recap is the agent's last reply");
      for (let i = 0; i < 30 && !between(statusOf(a.address)); i++) await pause(0.5);
      await pause(1);
      const sent = await hc([
        "send",
        a.address,
        `Here is the recap of our previous conversation, cleared to save tokens. Read it and wait for my next message.\n\n${text}`,
      ]);
      if (sent.code !== 0) throw new Error((sent.stderr || "the recap wasn't sent").trim().split("\n").at(-1));
    } catch (e) {
      notify({ title: "Clear + recap failed", body: String(/** @type {Error} */ (e)?.message ?? e), level: "error" });
    }
  });
}

/**
 * The chip on an agent row while its helpers are folded: a count per kind ("bot 2 · terminal 1").
 * @param {Theme} t
 * @param {{ kind?: string }[]} members the helpers and tasks
 * @returns {import("gpui-kit").Element[]}
 */
export function foldParts(t, members) {
  /** @type {Map<string, number>} */
  const counts = new Map();
  for (const m of members) counts.set(m.kind ?? "agent", (counts.get(m.kind ?? "agent") ?? 0) + 1);
  return [...counts].map(([kind, n]) =>
    h_flex()
      .gap(1)
      .items_center()
      .child(icon(KIND_ICON[kind] ?? "terminal", { size: 10 }))
      .child(String(n)),
  );
}

/** @param {Task} task */
async function peek(task) {
  try {
    const r = await hc(["run", "--json", "--bg", "--no-parent", "--rm", "--", "python3", SCRIPT(), "follow", task.file]);
    const address = r.code === 0 ? JSON.parse(r.stdout).address : null;
    if (!address) throw new Error((r.stderr || "hc run failed").trim());
    run("terminal.peek", { terminal: address });
  } catch (e) {
    notify({ title: "Can't show it", body: String(/** @type {Error} */ (e)?.message ?? e), level: "error" });
  }
}

// Claude Code takes a message while it works (it reads it at its next step); one that asks the person something doesn't.
/** @param {AgentInfo} a @param {Task} task */
function stop(a, task) {
  if (statusOf(a.address) === "blocked")
    return notify({ title: "The agent is asking you something", body: "Answer it first, then stop the task.", level: "warning" });
  const ask = task.kind === "cron" ? `Delete the scheduled job ${task.id} with CronDelete.` : `Stop background task ${task.id} with TaskStop.`;
  hc(["send", a.address, ask]).then(
    (r) => {
      if (r.code !== 0) notify({ title: "Couldn't ask the agent", body: (r.stderr || r.stdout || "").trim().split("\n").at(-1), level: "error" });
    },
    (e) => notify({ title: "Couldn't ask the agent", body: String(e?.message ?? e), level: "error" }),
  );
}

// The agent's background work, under its helper terminals, on the same rail. `lead`: true when helper rows
// come before these (their last one then keeps its line going down).
/**
 * The agent's background work, a row each, under its helper terminals.
 * @param {Theme} t
 * @param {AgentInfo} a
 * @param {Task[]} tasks
 * @param {Holder} holder
 * @returns {import("gpui-kit").Element[]}
 */
export function taskRows(t, a, tasks, holder) {
  const now = Date.now();
  return tasks.map((task, i) => {
    const last = i === tasks.length - 1;
    const canPeek = Boolean(task.file);
    const canStop = task.kind !== "wakeup";
    const id = `task-${a.address}-${task.id}`;
    const when = task.kind === "wakeup" && task.at ? `at ${clock(task.at)}` : task.kind === "cron" ? (task.schedule ?? "") : ago(now - task.started);
    return h_flex()
      .id(id)
      .h(24)
      .pl(28)
      .pr(8)
      .rounded(7)
      .flex_none()
      .items_center()
      .text_size(12)
      .hover((s) => s.bg(t.hover))
      .when(canPeek, (el) => el.cursor_pointer().on_click(() => peek(task)))
      .tooltip(`${KIND_NAME[task.kind]}${task.type ? ` (${task.type})` : ""}: ${task.title}${canPeek ? " \u00b7 click to watch it" : ""}`)
      .on_hover((over, cx) => {
        holder.hoveredTask = over ? id : holder.hoveredTask === id ? null : holder.hoveredTask;
        cx.notify();
      })
      .child(
        div()
          .self_start()
          .mt(-4)
          .w(9)
          .h(16)
          .mr(4)
          .flex_none()
          .border_l(1.5)
          .border_color(t.input)
          .when(last, (el) => el.border_b(1.5).rounded_bl(6)),
      )
      .child(icon(KIND_ICON[task.kind], { size: 13, color: task.status === "working" ? t.working : t.dim }).mr(7))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_color(t.muted)
          .child(task.title || KIND_NAME[task.kind]),
      )
      .child(div().flex_none().ml(6).text_size(10.5).text_color(t.dim).child(when))
      .when(canStop && holder.hoveredTask === id, (el) =>
        el.child(
          div()
            .id(`${id}-stop`)
            .ml(4)
            .p(2)
            .rounded(4)
            .flex_none()
            .text_color(t.dim)
            .cursor_pointer()
            .hover((s) => s.bg(t.raised).text_color(t.foreground))
            .tooltip("Ask the agent to stop it")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              stop(a, task);
            })
            .child(icon("x", { size: 11 })),
        ),
      );
  });
}
