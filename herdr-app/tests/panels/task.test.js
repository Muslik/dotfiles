import { describe, expect, test } from "vitest";
import { blockersOf, findJql, flagsOf, isLong, parseWhy, valueText } from "../../mods/bitbucket-pr/task-data.js";

describe("valueText", () => {
  test.each([
    [null, null],
    ["", null],
    ["  ", null],
    [[], null],
    [{ id: 1 }, null],
    [0, "0"],
    [0.5, "0.5"],
    ["x", "x"],
    [{ displayName: "A B", name: "a@b" }, "A B"],
    [{ id: 97, name: "Transportation" }, "Transportation"],
    [{ value: "Frontend" }, "Frontend"],
    [{ value: "A", child: { value: "B" } }, "A / B"],
    [["a", { value: "b" }], "a, b"],
    ["2026-12-17T10:00:00.000+0300", "2026-12-17"],
    [["com.atlassian.greenhopper.service.sprint.Sprint@1f[id=5,name=Sprint 12,state=ACTIVE]"], "Sprint 12"],
  ])("turns %j into %j", (value, text) => {
    expect(valueText(value)).toBe(text);
  });
});

describe("isLong", () => {
  test("a textarea field is long", () => {
    expect(isLong({ schema: { custom: "com.atlassian.jira.plugin.system.customfieldtypes:textarea" } })).toBe(true);
  });

  test("a one-line text field is not", () => {
    expect(isLong({ schema: { type: "string", custom: "x:textfield" } })).toBe(false);
  });
});

describe("blockersOf", () => {
  const issue = (key, category) => ({ key, fields: { summary: "s", status: { name: category, statusCategory: { key: category } } } });
  const type = { inward: "is blocked by", outward: "blocks" };

  test("keeps only what still blocks the task", () => {
    const links = [
      { type, inwardIssue: issue("A-1", "new") },
      { type, inwardIssue: issue("A-2", "done") },
      { type, outwardIssue: issue("A-3", "new") },
      { type: { inward: "relates to" }, inwardIssue: issue("A-4", "new") },
    ];

    expect(blockersOf(links).map((blocker) => blocker.key)).toEqual(["A-1"]);
  });

  test("has none without links", () => {
    expect(blockersOf(undefined)).toEqual([]);
  });
});

describe("parseWhy", () => {
  const HEAD = "AVIA-14479: Code Review → Reopened  2026-12-16 18:27:38 +0300  · automation_robot";

  test("says who sent the task back, from where and when", () => {
    const why = parseWhy(`${HEAD}\nджоб Jenkins рядом с переходом нет — задачу перевёл человек`, "Reopened");

    expect(why.from).toBe("Code Review");
    expect(why.by).toBe("automation_robot");
    expect(why.at).toBe(Date.UTC(2026, 11, 16, 15, 27, 38));
    expect(why.reasons).toEqual([]);
  });

  test("lists the reasons the job gave", () => {
    const why = parseWhy(`${HEAD}\n\nCI check · checkStatus #12 · https://j/12/\n  Build is red\n    ERROR: x`, "Reopened");

    expect(why.reasons).toEqual([{ job: "checkStatus #12", url: "https://j/12/", text: "Build is red" }]);
  });

  test("is null for another status", () => {
    expect(parseWhy(HEAD, "Merge ready")).toBeNull();
  });

  test("is null when there was no such transition", () => {
    expect(parseWhy("BUS-1: переходов в Reopened нет", "Reopened")).toBeNull();
  });

  test("is null for an empty answer", () => {
    expect(parseWhy("", "Reopened")).toBeNull();
  });
});

describe("flagsOf", () => {
  test("lists what needs a look, the worst first", () => {
    const data = { blockers: [{ key: "A-1" }], values: { r: { text: "x" }, e: { text: null } } };
    const fields = [
      { id: "r", name: "R", warn: true },
      { id: "e", name: "E", warn: true },
      { id: "n", name: "N" },
    ];

    const flags = flagsOf({ data, returned: { at: 1 }, moveError: { to: "Done" } }, fields, () => "1h ago");

    expect(flags.map((flag) => flag.text)).toEqual(["sent back 1h ago", "blocked by A-1", "not moved to Done", "E empty"]);
  });

  test("lists nothing for a task in order", () => {
    expect(flagsOf({ data: { blockers: [], values: {} } }, [], () => "")).toEqual([]);
  });
});

describe("findJql", () => {
  test.each(["tl-818", " TL-818 ", "https://jira.example.com/browse/TL-818?focusedId=1"])("%j is looked up by its key", (input) => {
    expect(findJql(input, { open: true })).toEqual({ jql: ['key = "TL-818"'] });
  });

  test("a bare number is looked up by number", () => {
    expect(findJql("818")).toEqual({ number: "818", extra: [] });
  });

  test("words search the summary, quotes and operators included as words", () => {
    expect(findJql('окно "капчи" AND (x)').jql[0]).toEqual('summary ~ "окно*" AND summary ~ "капчи*" AND summary ~ "AND*" ORDER BY updated DESC');
  });

  test("the filters narrow it to the person's open tasks", () => {
    expect(findJql("капча", { mine: true, open: true }).jql[1]).toMatch(
      /^text ~ "капча\*" AND \(assignee = currentUser\(\) OR reporter = currentUser\(\)\) AND statusCategory != Done ORDER BY/,
    );
  });

  test("nothing searchable is null", () => {
    expect(findJql(' "* ')).toBeNull();
  });
});
