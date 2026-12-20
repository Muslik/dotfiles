import { describe, expect, test } from "vitest";
import { chainOf, classify, contextMessage, docsOf, findLinks, groupLinks, isAnalysis, linkTitle } from "../../mods/bitbucket-pr/links.js";

const LOOP_A = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
const LOOP_B = "bbbbbbbbbbbbbbbbbbbbbbbbbb";

const describeLink = (url) => {
  const link = classify(url);
  return link && [link.kind, link.id, link.title];
};

describe("classify", () => {
  test("a Confluence page by its id in the query", () => {
    expect(describeLink("https://confluence.twiket.com/pages/viewpage.action?pageId=152510564")).toEqual(["confluence", "152510564", null]);
  });

  test("a Confluence page by its id in the path", () => {
    expect(describeLink("https://confluence.twiket.com/spaces/AVIA/pages/152510564/SA+Meals")).toEqual(["confluence", "152510564", null]);
  });

  test("a Confluence page by its space and title, with the title decoded", () => {
    expect(describeLink("https://confluence.twiket.com/display/AVIA/SA+%D0%9F%D0%B8%D1%82%D0%B0%D0%BD%D0%B8%D0%B5")).toEqual([
      "confluence",
      "AVIA/SA+%D0%9F%D0%B8%D1%82%D0%B0%D0%BD%D0%B8%D0%B5",
      "SA Питание",
    ]);
  });

  test("a Figma frame by its file and node", () => {
    expect(describeLink("https://www.figma.com/design/AbC123/Meals-on-board?node-id=12-34")).toEqual(["figma", "AbC123#12-34", "Meals on board"]);
  });

  test("a Figma frame in a branch", () => {
    expect(describeLink("https://www.figma.com/design/AbC123/branch/Br9/Meals?node-id=1-2")).toEqual(["figma", "AbC123#1-2", "Meals"]);
  });

  test("a Loop thread, without the trailing dot", () => {
    expect(describeLink("https://onetwotrip.loop.ru/onetwotrip/pl/unps9zde5bbz9kaqe9jysewmtw.")).toEqual(["loop", "unps9zde5bbz9kaqe9jysewmtw", null]);
  });

  test.each([
    "https://jira.twiket.com/browse/AVIA-1",
    "https://onetwotrip.loop.ru/onetwotrip/channels/ai-tools",
    "https://www.figma.com/files/recent",
    "https://confluence.twiket.com/",
    "not a url",
  ])("%s is not a page worth showing", (url) => {
    expect(classify(url)).toBeNull();
  });
});

describe("findLinks", () => {
  const links = findLinks([
    { from: "jira", text: "SA: https://confluence.twiket.com/pages/viewpage.action?pageId=1, макет (https://www.figma.com/design/K1/Seat-map?node-id=1-2)." },
    { from: "jira", text: `<a href="https://confluence.twiket.com/spaces/A/pages/1/x">dup</a> https://onetwotrip.loop.ru/t/pl/${LOOP_A}` },
    { from: "notes", text: "https://www.figma.com/design/K1/Seat-map?node-id=1-2 https://www.figma.com/design/K1/Seat-map?node-id=5-6" },
    { from: "hand", text: `https://onetwotrip.loop.ru/t/pl/${LOOP_B}` },
    { from: "jira", text: null },
  ]);

  test("gives one entry per page from every source, the first source kept", () => {
    expect(links.map((link) => [link.kind, link.id, link.from])).toEqual([
      ["confluence", "1", "jira"],
      ["figma", "K1#1-2", "jira"],
      ["loop", LOOP_A, "jira"],
      ["figma", "K1#5-6", "notes"],
      ["loop", LOOP_B, "hand"],
    ]);
  });

  test("groups the links by kind", () => {
    expect(groupLinks(links).map((group) => [group.label, group.links.length])).toEqual([
      ["Confluence", 1],
      ["Figma", 2],
      ["Loop", 2],
    ]);
  });

  test("titles a page by its id or by its name and frame", () => {
    expect(linkTitle(links[0])).toBe("Page 1");
    expect(linkTitle(links[1])).toBe("Seat map · frame 1-2");
  });

  test("titles a whole Figma file by its name", () => {
    expect(linkTitle(classify("https://www.figma.com/design/K1/Seat-map"))).toBe("Seat map");
  });
});

describe("contextMessage", () => {
  test("gives the agent the task and every link in one message", () => {
    const text = contextMessage({
      key: "RR-1",
      url: "https://j/browse/RR-1",
      summary: "Seats",
      status: "In Progress",
      type: "Story",
      branch: "RR-1-seats",
      links: findLinks([{ from: "jira", text: `https://www.figma.com/design/K1/Seat-map https://onetwotrip.loop.ru/t/pl/${LOOP_A}` }]),
    });

    expect(text).toMatch(
      /^Контекст задачи RR-1 \(ветка RR-1-seats\)\.\nRR-1: Seats\nТип: Story · статус: In Progress\nJira: https:\/\/j\/browse\/RR-1\n\nFigma:\n- Seat map — https:\/\/www\.figma\.com\/design\/K1\/Seat-map\n\nLoop:\n- https:\/\/onetwotrip\.loop\.ru\/t\/pl\/a{26}\n/,
    );
  });

  test("names the epic and the parent of the task", () => {
    const chain = chainOf({ key: "RR-3" }, { key: "RR-2", summary: "Story" }, { key: "RR-1", summary: "Epic" });

    const text = contextMessage({ key: "RR-3", url: "u", summary: "s", status: "x", type: "y", links: [], chain });

    expect(text).toMatch(/Эпик: RR-1 — Epic\nРодитель: RR-2 — Story/);
  });
});

describe("isAnalysis", () => {
  test("a page under the system analysis section", () => {
    expect(isAnalysis({ title: "Ключ meal_images", ancestors: ["Flights", "Системная Аналитика", "Product(Avia)"] })).toBe(true);
  });

  test("a page named as a system analysis", () => {
    expect(isAnalysis({ title: "[FE] ЖД Оформление перевозки животных", ancestors: [] })).toBe(true);
    expect(isAnalysis({ title: "SA: Order page", ancestors: [] })).toBe(true);
  });

  test("any other page is not", () => {
    expect(isAnalysis({ title: "2025 Q4 - ключевые задачи", ancestors: ["2025 Q4 планы"] })).toBe(false);
  });

  test("a page not loaded yet is not", () => {
    expect(isAnalysis(null)).toBe(false);
  });
});

describe("docsOf", () => {
  test("takes all of the task's own links, and of the tasks above only Figma and analysis", () => {
    const links = findLinks([
      {
        from: "jira",
        of: "RR-2",
        text: `https://confluence.twiket.com/pages/viewpage.action?pageId=1 https://onetwotrip.loop.ru/t/pl/${LOOP_A}`,
      },
      { from: "hand", text: "https://confluence.twiket.com/pages/viewpage.action?pageId=5" },
      {
        from: "jira",
        of: "RR-1",
        text: `https://confluence.twiket.com/pages/viewpage.action?pageId=2 https://confluence.twiket.com/pages/viewpage.action?pageId=3 https://www.figma.com/design/K/F?node-id=1-1 https://onetwotrip.loop.ru/t/pl/${LOOP_B}`,
      },
    ]);
    const pages = new Map([
      ["2", { title: "[FE] Order", ancestors: [] }],
      ["3", { title: "2025 Q4 планы", ancestors: [] }],
    ]);

    const docs = docsOf(links, "RR-2", pages);

    expect(docs.map((link) => [link.kind, link.id, link.title])).toEqual([
      ["confluence", "1", null],
      ["loop", LOOP_A, null],
      ["confluence", "5", null],
      ["confluence", "2", "[FE] Order"],
      ["figma", "K#1-1", "F"],
    ]);
  });
});

describe("chainOf", () => {
  test("lists the epic, then the parent", () => {
    const chain = chainOf({ key: "RR-3" }, { key: "RR-2", summary: "Story" }, { key: "RR-1", summary: "Epic" });

    expect(chain.map((issue) => [issue.key, issue.rel])).toEqual([
      ["RR-1", "epic"],
      ["RR-2", "parent"],
    ]);
  });

  test("is empty without a parent and an epic", () => {
    expect(chainOf({ key: "RR-3" }, null, null)).toEqual([]);
  });
});
