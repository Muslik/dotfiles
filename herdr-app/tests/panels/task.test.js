import { test } from "vitest";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const dir = mkdtempSync(`${tmpdir()}/td-`);
writeFileSync(`${dir}/t.mjs`, readFileSync(new URL("../../mods/bitbucket-pr/task-data.js", import.meta.url)));
const { valueText, isLong, blockersOf, parseWhy, flagsOf, findJql } = await import(`${dir}/t.mjs`);
test("a value of any type as text", () => {
  for (const [v, want] of [
    [null, null],
    ["", null],
    ["  ", null],
    [[], null],
    [0, "0"],
    [0.5, "0.5"],
    ["x", "x"],
    [{ displayName: "A B", name: "a@b" }, "A B"],
    [{ id: 97, name: "Transportation" }, "Transportation"],
    [{ value: "Frontend" }, "Frontend"],
    [{ value: "A", child: { value: "B" } }, "A / B"],
    [["a", { value: "b" }], "a, b"],
    [{ id: 1 }, null],
    ["2026-12-17T10:00:00.000+0300", "2026-12-17"],
    [["com.atlassian.greenhopper.service.sprint.Sprint@1f[id=5,name=Sprint 12,state=ACTIVE]"], "Sprint 12"],
  ])
    assert.equal(valueText(v), want);
  assert.equal(isLong({ schema: { custom: "com.atlassian.jira.plugin.system.customfieldtypes:textarea" } }), true);
  assert.equal(isLong({ schema: { type: "string", custom: "x:textfield" } }), false);
});
test("only what still blocks the task", () => {
  const issue = (key, cat) => ({ key, fields: { summary: "s", status: { name: cat, statusCategory: { key: cat } } } }),
    type = { inward: "is blocked by", outward: "blocks" };
  assert.deepEqual(
    blockersOf([
      { type, inwardIssue: issue("A-1", "new") },
      { type, inwardIssue: issue("A-2", "done") },
      { type, outwardIssue: issue("A-3", "new") },
      { type: { inward: "relates to" }, inwardIssue: issue("A-4", "new") },
    ]).map((b) => b.key),
    ["A-1"],
  );
  assert.deepEqual(blockersOf(undefined), []);
});
const HEAD = "AVIA-14479: Code Review → Reopened  2026-12-16 18:27:38 +0300  · automation_robot";
test("why a task was sent back", () => {
  const bare = parseWhy(`${HEAD}\nджоб Jenkins рядом с переходом нет — задачу перевёл человек`, "Reopened");
  assert.deepEqual([bare.from, bare.by, bare.at, bare.reasons], ["Code Review", "automation_robot", Date.UTC(2026, 11, 16, 15, 27, 38), []]);
  const full = parseWhy(`${HEAD}\n\nCI check · checkStatus #12 · https://j/12/\n  Build is red\n    ERROR: x`, "Reopened");
  assert.deepEqual(full.reasons, [{ job: "checkStatus #12", url: "https://j/12/", text: "Build is red" }]);
  assert.equal(parseWhy(HEAD, "Merge ready"), null);
  assert.equal(parseWhy("BUS-1: переходов в Reopened нет", "Reopened"), null);
  assert.equal(parseWhy("", "Reopened"), null);
});
test("what needs a look, the worst first", () => {
  const data = { blockers: [{ key: "A-1" }], values: { r: { text: "x" }, e: { text: null } } },
    fields = [
      { id: "r", name: "R", warn: true },
      { id: "e", name: "E", warn: true },
      { id: "n", name: "N" },
    ];
  assert.deepEqual(
    flagsOf({ data, returned: { at: 1 }, moveError: { to: "Done" } }, fields, () => "1h ago").map((f) => f.text),
    ["sent back 1h ago", "blocked by A-1", "not moved to Done", "E empty"],
  );
  assert.deepEqual(
    flagsOf({ data: { blockers: [], values: {} } }, [], () => ""),
    [],
  );
});
test("what is typed in the search, as JQL", () => {
  for (const x of ["tl-818", " TL-818 ", "https://jira.example.com/browse/TL-818?focusedId=1"])
    assert.deepEqual(findJql(x, { open: true }), { jql: ['key = "TL-818"'] });
  assert.deepEqual(findJql("818"), { number: "818", extra: [] });
  assert.deepEqual(findJql('окно "капчи" AND (x)').jql[0], 'summary ~ "окно*" AND summary ~ "капчи*" AND summary ~ "AND*" ORDER BY updated DESC');
  assert.match(
    findJql("капча", { mine: true, open: true }).jql[1],
    /^text ~ "капча\*" AND \(assignee = currentUser\(\) OR reporter = currentUser\(\)\) AND statusCategory != Done ORDER BY/,
  );
  assert.equal(findJql(' "* '), null);
});
