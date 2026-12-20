import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { world } from "herdr";
import { answerCodeReview, decide, dismiss, pending, settle } from "../../lib/clients/plannotator.js";

const LIB = new URL("../../lib", import.meta.url).pathname;
const DEAD = spawnSync("true").pid;
const pendingDir = () => `${world.home}/data/plans/pending`;
const writePending = (name, record) => writeFileSync(`${pendingDir()}/${name}`, JSON.stringify(record));
const pendingFiles = () => readdirSync(pendingDir()).sort();
const labelled = () => world.hc.filter(([sub]) => sub === "label");

let calls, reply;

beforeEach(() => {
  world.home = mkdtempSync(`${tmpdir()}/plannotator-`);
  symlinkSync(LIB, `${world.home}/lib`);
  mkdirSync(pendingDir(), { recursive: true });
  world.terminals = [];
  world.hc = [];
  world.panes = [];
  calls = [];
  reply = { status: 200, body: { ok: true } };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init = {}) => {
      calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify(reply.body), { status: reply.status });
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

const doc = { text: "# Plan\n", serverSession: "srv", planRevision: 2, previous: null };
const out = { feedback: "# Plan Feedback\n", annotations: [{ id: "a" }] };

describe("decide", () => {
  test.each([
    ["plan", "approve", "/api/approve", { serverSession: "srv", planRevision: 2, feedback: "# Plan Feedback\n" }],
    ["plan", "changes", "/api/deny", { serverSession: "srv", planRevision: 2, ...out }],
    ["annotate", "approve", "/api/approve", { serverSession: "srv", planRevision: 2, ...out }],
    ["annotate", "changes", "/api/feedback", { serverSession: "srv", planRevision: 2, ...out }],
  ])("a %s review's %s posts to %s", async (mode, decision, path, body) => {
    await decide({ id: "r1", port: 4100, mode }, doc, decision, out);

    expect(calls).toEqual([{ url: `http://127.0.0.1:4100${path}`, method: "POST", body }]);
  });

  test("an answer that came first reads as decided", async () => {
    reply = { status: 409, body: { code: "already_decided" } };

    expect(await decide({ id: "r1", port: 4100, mode: "plan" }, doc, "approve", null)).toBe("decided");
  });

  test("a newer version of the plan reads as stale", async () => {
    reply = { status: 409, body: { code: "plan_revised" } };

    expect(await decide({ id: "r1", port: 4100, mode: "plan" }, doc, "changes", out)).toBe("stale");
  });
});

describe("dismiss", () => {
  test("closes a document review through /api/exit and settles it", async () => {
    writePending("700.json", { id: "r1", pid: 700 });

    const closed = await dismiss({ id: "r1", pid: 700, port: 4100, mode: "annotate" }, doc);

    expect(closed).toBe(true);
    expect(calls).toEqual([{ url: "http://127.0.0.1:4100/api/exit?serverSession=srv", method: "POST", body: undefined }]);
    expect(pendingFiles()).toEqual([]);
  });

  test("leaves a plan waiting", async () => {
    const closed = await dismiss({ id: "r1", port: 4100, mode: "plan" }, doc);

    expect(closed).toBe(false);
    expect(calls).toEqual([]);
  });
});

describe("answerCodeReview", () => {
  test("no comments approve the review", async () => {
    await answerCodeReview({ id: "r1", port: 4200 }, []);

    expect(calls).toEqual([{ url: "http://127.0.0.1:4200/api/feedback", method: "POST", body: { approved: true, feedback: "", annotations: [] } }]);
  });

  test("comments go as Plannotator's code review feedback with their annotations", async () => {
    await answerCodeReview({ id: "r1", port: 4200 }, [{ id: "c", kind: "fix", path: "src/a.js", line: 3, text: "Handle null " }]);

    expect(calls[0].body).toEqual({
      approved: false,
      feedback: expect.stringMatching(/^# Code Review Feedback\n[\s\S]*Handle null/),
      annotations: [{ id: "c", type: "comment", text: "Handle null", scope: "line", filePath: "src/a.js", lineStart: 3, lineEnd: 3, side: "new" }],
    });
  });
});

describe("pending", () => {
  test("keeps the newest version of a plan and drops a dead server's review with its label", async () => {
    writePending("a.json", { id: "v1", pid: process.pid, hostSession: "h", port: 4300, openedAt: 1 });
    writePending("b.json", { id: "v2", pid: process.pid, hostSession: "h", port: 4300, openedAt: 2 });
    writePending("c.json", { id: "dead", pid: DEAD, port: 4400, openedAt: 3 });
    world.terminals = [{ address: "t5", labels: { "plannotator.review": "dead" } }];

    const reviews = await pending();

    expect(reviews.map((r) => r.id)).toEqual(["v2"]);
    expect(pendingFiles()).toEqual(["b.json"]);
    expect(labelled()).toEqual([["label", "t5", "plannotator.review="]]);
  });
});

describe("settle", () => {
  test("removes the review's pending file and its terminal's label", async () => {
    writePending("700.json", { id: "r1", pid: 700 });
    writePending("800.json", { id: "r2", pid: 800 });
    world.terminals = [{ address: "t2", labels: { "plannotator.review": "r1" } }];

    await settle({ id: "r1", pid: 700, terminal: "t2" });

    expect(pendingFiles()).toEqual(["800.json"]);
    expect(labelled()).toEqual([["label", "t2", "plannotator.review="]]);
  });

  test("leaves another server's file and a label naming another review", async () => {
    writePending("701.json", { id: "r1", pid: 701 });
    world.terminals = [{ address: "t2", labels: { "plannotator.review": "r9" } }];

    await settle({ id: "r1", pid: 700, terminal: "t2" });

    expect(existsSync(`${pendingDir()}/701.json`)).toBe(true);
    expect(labelled()).toEqual([]);
  });
});
