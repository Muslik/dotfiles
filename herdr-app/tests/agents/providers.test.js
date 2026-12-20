import { beforeEach, describe, expect, test } from "vitest";
import { world } from "herdr";
import { PROVIDERS, agentIn, agentsIn, appOf, prefsOf, providerOf, takesMessages } from "../../lib/agents/providers.js";

const of = (id) => providerOf(id);

describe("start", () => {
  test("Claude takes model, effort and permissions", () => {
    expect(of("claude").start()).toEqual(["claude"]);
    expect(of("claude").start({ model: "opus", effort: "high", permission: "edits" }, { prompt: "fix it" })).toEqual([
      "claude",
      "--model",
      "opus",
      "--effort",
      "high",
      "--permission-mode",
      "acceptEdits",
      "fix it",
    ]);
  });

  test("a chosen permission replaces the run's own", () => {
    expect(of("claude").start({ permission: "ask" }, { run: ["claude", "--dangerously-skip-permissions", "--permission-mode", "plan", "--verbose"] })).toEqual([
      "claude",
      "--verbose",
      "--permission-mode",
      "default",
    ]);
    expect(of("claude").start({}, { run: ["claude", "--dangerously-skip-permissions"] })).toEqual(["claude", "--dangerously-skip-permissions"]);
  });

  test("Codex maps max effort to xhigh and permissions to its sandbox", () => {
    expect(of("codex").start({ effort: "max", permission: "full" }, { run: ["codex", "--no-daemon", "-s", "read-only"] })).toEqual([
      "codex",
      "--no-daemon",
      "-c",
      'model_reasoning_effort="xhigh"',
      "--dangerously-bypass-approvals-and-sandbox",
    ]);
    expect(of("codex").start({ model: "gpt-5", permission: "ask" })).toEqual(["codex", "-m", "gpt-5", "-s", "read-only", "-a", "on-request"]);
  });

  test("agents without flags get only their run and prompt", () => {
    expect(of("cursor").start({ model: "x", effort: "high", permission: "full" }, { run: ["agent"], prompt: "hi" })).toEqual(["agent", "hi"]);
  });

  test("OpenCode and Antigravity take the prompt by flag", () => {
    expect(of("opencode").start({}, { prompt: "hi" })).toEqual(["opencode", "--prompt", "hi"]);
    expect(of("antigravity").start({}, { prompt: "hi" })).toEqual(["antigravity", "--prompt-interactive", "hi"]);
    expect(of("opencode").start()).toEqual(["opencode"]);
  });
});

describe("resume and fork", () => {
  test.each([
    ["claude", ["claude", "--resume", "S"], ["claude", "--resume", "S", "--fork-session"]],
    ["codex", ["codex", "resume", "S"], ["codex", "fork", "S"]],
    ["opencode", ["opencode", "--session", "S"], ["opencode", "--session", "S", "--fork"]],
    ["pi", ["pi", "--session", "S"], ["pi", "--fork", "S"]],
    ["cursor", ["cursor", "--resume", "S"], null],
    ["gemini", ["gemini", "--resume", "S"], null],
    ["antigravity", ["antigravity", "--conversation", "S"], null],
  ])("%s", (id, resumed, forked) => {
    expect(of(id).resume("S")).toEqual(resumed);
    expect(of(id).fork?.("S") ?? null).toEqual(forked);
  });

  test("keeps the person's flags, the folder and a prompt", () => {
    expect(of("codex").resume("S", { run: ["codex", "--no-daemon"], prefs: { effort: "low" }, cwd: "/w" })).toEqual([
      "codex",
      "resume",
      "--no-daemon",
      "-c",
      'model_reasoning_effort="low"',
      "-C",
      "/w",
      "S",
    ]);
    expect(of("claude").fork("S", { prefs: { permission: "full" }, prompt: "go on" })).toEqual([
      "claude",
      "--permission-mode",
      "bypassPermissions",
      "--resume",
      "S",
      "--fork-session",
      "go on",
    ]);
    expect(of("opencode").resume("S", { prompt: "go on" })).toEqual(["opencode", "--session", "S", "--prompt", "go on"]);
  });
});

describe("ask", () => {
  test("Claude plans, Codex runs read-only from stdin", () => {
    expect(of("claude").ask({ model: "sonnet", effort: "low" }, { run: ["claude", "--dangerously-skip-permissions"] })).toEqual([
      "claude",
      "-p",
      "--permission-mode",
      "plan",
      "--model",
      "sonnet",
      "--effort",
      "low",
    ]);
    expect(of("codex").ask({}, { run: ["codex", "--no-daemon", "--full-auto"] })).toEqual(["codex", "exec", "--no-daemon", "-s", "read-only", "-"]);
  });

  test("only Claude and Codex review", () => {
    expect(PROVIDERS.filter((p) => p.ask).map((p) => p.id)).toEqual(["claude", "codex"]);
  });
});

test("appOf maps what an agent reports to its provider", () => {
  expect(appOf("claude-code")?.id).toBe("claude");
  expect(appOf("codex")?.id).toBe("codex");
  expect(appOf("pi")?.id).toBe("pi");
  expect(appOf("vim")).toBeNull();
  expect(appOf(null)).toBeNull();
});

test("prefsOf fills what workbench.json leaves out", () => {
  expect(prefsOf({}, "claude")).toEqual({ enabled: true, models: ["opus", "fable", "sonnet", "haiku"], effort: null, permission: null });
  expect(prefsOf({ agents: { codex: { enabled: false, effort: "high" } } }, "codex")).toEqual({ enabled: false, models: [], effort: "high", permission: null });
});

test("takesMessages: idle always, working only when it queues, blocked never", () => {
  expect(takesMessages({ status: "idle", app: "opencode" })).toBe(true);
  expect(takesMessages({ status: "working", app: "claude-code" })).toBe(true);
  expect(takesMessages({ status: "working", app: "codex" })).toBe(true);
  expect(takesMessages({ status: "working", app: "opencode" })).toBe(false);
  expect(takesMessages({ status: "blocked", app: "claude-code" })).toBe(false);
});

describe("agentsIn", () => {
  const agent = (address, pane, focused = false) => ({ address, pane, focused, status: "idle", app: "claude-code" });
  beforeEach(() => {
    world.panes = [
      { pane: "p1", cwd: "/repo" },
      { pane: "p2", cwd: "/repo/src" },
      { pane: "p3", cwd: "/repo/src" },
      { pane: "p4", cwd: "/other" },
      { pane: "p5", cwd: "/repo" },
    ];
    world.agents = [agent("t1", "p1"), agent("t2", "p2"), agent("t3", "p3"), agent("t4", "p4"), agent("vps/t5", "p5")];
  });

  test("the focused one first, then the git source, then pane order, on this machine", () => {
    world.agents[2].focused = true;
    expect(agentsIn("/repo", { source: "p2" }).map((a) => a.address)).toEqual(["t3", "t2", "t1"]);
    expect(agentIn("/repo", { source: "p2" })?.address).toBe("t3");
    world.agents[2].focused = false;
    expect(agentIn("/repo", { source: "p2" })?.address).toBe("t2");
    expect(agentIn("/repo")?.address).toBe("t1");
    expect(agentsIn("/repo", { on: "vps" }).map((a) => a.address)).toEqual(["vps/t5"]);
    expect(agentIn(null)).toBeNull();
  });
});
