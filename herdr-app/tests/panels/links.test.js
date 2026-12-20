import { test, expect } from "vitest";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const dir = mkdtempSync(`${tmpdir()}/ln-`);
writeFileSync(`${dir}/l.mjs`, readFileSync(new URL("../../mods/bitbucket-pr/links.js", import.meta.url)));
const { classify, findLinks, groupLinks, linkTitle, contextMessage } = await import(`${dir}/l.mjs`);

test("pages worth showing, whatever their link looks like", () => {
  const kind = (u) => {
    const l = classify(u);
    return l && [l.kind, l.id, l.title];
  };
  expect(kind("https://confluence.twiket.com/pages/viewpage.action?pageId=152510564")).toEqual(["confluence", "152510564", null]);
  expect(kind("https://confluence.twiket.com/spaces/AVIA/pages/152510564/SA+Meals")).toEqual(["confluence", "152510564", null]);
  expect(kind("https://confluence.twiket.com/display/AVIA/SA+%D0%9F%D0%B8%D1%82%D0%B0%D0%BD%D0%B8%D0%B5")).toEqual([
    "confluence",
    "AVIA/SA+%D0%9F%D0%B8%D1%82%D0%B0%D0%BD%D0%B8%D0%B5",
    "SA Питание",
  ]);
  expect(kind("https://www.figma.com/design/AbC123/Meals-on-board?node-id=12-34")).toEqual(["figma", "AbC123#12-34", "Meals on board"]);
  expect(kind("https://www.figma.com/design/AbC123/branch/Br9/Meals?node-id=1-2")).toEqual(["figma", "AbC123#1-2", "Meals"]);
  expect(kind("https://onetwotrip.loop.ru/onetwotrip/pl/unps9zde5bbz9kaqe9jysewmtw.")).toEqual(["loop", "unps9zde5bbz9kaqe9jysewmtw", null]);
  for (const u of [
    "https://jira.twiket.com/browse/AVIA-1",
    "https://onetwotrip.loop.ru/onetwotrip/channels/ai-tools",
    "https://www.figma.com/files/recent",
    "https://confluence.twiket.com/",
    "not a url",
  ])
    expect(classify(u)).toBe(null);
});

test("one entry per page from every source, the first source kept", () => {
  const links = findLinks([
    { from: "jira", text: "SA: https://confluence.twiket.com/pages/viewpage.action?pageId=1, макет (https://www.figma.com/design/K1/Seat-map?node-id=1-2)." },
    { from: "jira", text: '<a href="https://confluence.twiket.com/spaces/A/pages/1/x">dup</a> https://onetwotrip.loop.ru/t/pl/aaaaaaaaaaaaaaaaaaaaaaaaaa' },
    { from: "notes", text: "https://www.figma.com/design/K1/Seat-map?node-id=1-2 https://www.figma.com/design/K1/Seat-map?node-id=5-6" },
    { from: "hand", text: "https://onetwotrip.loop.ru/t/pl/bbbbbbbbbbbbbbbbbbbbbbbbbb" },
    { from: "jira", text: null },
  ]);
  expect(links.map((l) => [l.kind, l.id, l.from])).toEqual([
    ["confluence", "1", "jira"],
    ["figma", "K1#1-2", "jira"],
    ["loop", "aaaaaaaaaaaaaaaaaaaaaaaaaa", "jira"],
    ["figma", "K1#5-6", "notes"],
    ["loop", "bbbbbbbbbbbbbbbbbbbbbbbbbb", "hand"],
  ]);
  expect(groupLinks(links).map((g) => [g.label, g.links.length])).toEqual([
    ["Confluence", 1],
    ["Figma", 2],
    ["Loop", 2],
  ]);
  expect(linkTitle(links[0])).toBe("Page 1");
  expect(linkTitle(links[1])).toBe("Seat map · frame 1-2");
  expect(linkTitle(classify("https://www.figma.com/design/K1/Seat-map"))).toBe("Seat map");
});

test("the agent gets the task and every link in one message", () => {
  const text = contextMessage({
    key: "RR-1",
    url: "https://j/browse/RR-1",
    summary: "Seats",
    status: "In Progress",
    type: "Story",
    branch: "RR-1-seats",
    links: findLinks([{ from: "jira", text: "https://www.figma.com/design/K1/Seat-map https://onetwotrip.loop.ru/t/pl/aaaaaaaaaaaaaaaaaaaaaaaaaa" }]),
  });
  expect(text).toMatch(
    /^Контекст задачи RR-1 \(ветка RR-1-seats\)\.\nRR-1: Seats\nТип: Story · статус: In Progress\nJira: https:\/\/j\/browse\/RR-1\n\nFigma:\n- Seat map — https:\/\/www\.figma\.com\/design\/K1\/Seat-map\n\nLoop:\n- https:\/\/onetwotrip\.loop\.ru\/t\/pl\/a{26}\n/,
  );
});

test("system analysis: under its section, or named so", async () => {
  const { isAnalysis } = await import(`${dir}/l.mjs`);
  expect(isAnalysis({ title: "Ключ meal_images", ancestors: ["Flights", "Системная Аналитика", "Product(Avia)"] })).toBe(true);
  expect(isAnalysis({ title: "[FE] ЖД Оформление перевозки животных", ancestors: [] })).toBe(true);
  expect(isAnalysis({ title: "SA: Order page", ancestors: [] })).toBe(true);
  expect(isAnalysis({ title: "2025 Q4 - ключевые задачи", ancestors: ["2025 Q4 планы"] })).toBe(false);
  expect(isAnalysis(null)).toBe(false);
});

test("docs: all of the task's own, of the tasks above only Figma and analysis", async () => {
  const { docsOf, chainOf } = await import(`${dir}/l.mjs`);
  const links = findLinks([
    {
      from: "jira",
      of: "RR-2",
      text: "https://confluence.twiket.com/pages/viewpage.action?pageId=1 https://onetwotrip.loop.ru/t/pl/aaaaaaaaaaaaaaaaaaaaaaaaaa",
    },
    { from: "hand", text: "https://confluence.twiket.com/pages/viewpage.action?pageId=5" },
    {
      from: "jira",
      of: "RR-1",
      text: "https://confluence.twiket.com/pages/viewpage.action?pageId=2 https://confluence.twiket.com/pages/viewpage.action?pageId=3 https://www.figma.com/design/K/F?node-id=1-1 https://onetwotrip.loop.ru/t/pl/bbbbbbbbbbbbbbbbbbbbbbbbbb",
    },
  ]);
  const pages = new Map([
    ["2", { title: "[FE] Order", ancestors: [] }],
    ["3", { title: "2025 Q4 планы", ancestors: [] }],
  ]);
  expect(docsOf(links, "RR-2", pages).map((l) => [l.kind, l.id, l.title])).toEqual([
    ["confluence", "1", null],
    ["loop", "aaaaaaaaaaaaaaaaaaaaaaaaaa", null],
    ["confluence", "5", null],
    ["confluence", "2", "[FE] Order"],
    ["figma", "K#1-1", "F"],
  ]);
  const chain = chainOf({ key: "RR-3" }, { key: "RR-2", summary: "Story" }, { key: "RR-1", summary: "Epic" });
  expect(chain.map((a) => [a.key, a.rel])).toEqual([
    ["RR-1", "epic"],
    ["RR-2", "parent"],
  ]);
  expect(chainOf({ key: "RR-3" }, null, null)).toEqual([]);
  expect(contextMessage({ key: "RR-3", url: "u", summary: "s", status: "x", type: "y", links: [], chain })).toMatch(
    /Эпик: RR-1 — Epic\nРодитель: RR-2 — Story/,
  );
});
