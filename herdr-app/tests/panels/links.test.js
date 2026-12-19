import { test } from "node:test"; import assert from "node:assert/strict"; import { readFileSync, mkdtempSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os";
const dir = mkdtempSync(`${tmpdir()}/ln-`); writeFileSync(`${dir}/l.mjs`, readFileSync(new URL("../../mods/bitbucket-pr/links.js", import.meta.url)));
const { classify, findLinks, groupLinks, linkTitle, contextMessage } = await import(`${dir}/l.mjs`);

test("pages worth showing, whatever their link looks like", () => {
  const kind = (u) => { const l = classify(u); return l && [l.kind, l.id, l.title]; };
  assert.deepEqual(kind("https://confluence.twiket.com/pages/viewpage.action?pageId=152510564"), ["confluence", "152510564", null]);
  assert.deepEqual(kind("https://confluence.twiket.com/spaces/AVIA/pages/152510564/SA+Meals"), ["confluence", "152510564", null]);
  assert.deepEqual(kind("https://confluence.twiket.com/display/AVIA/SA+%D0%9F%D0%B8%D1%82%D0%B0%D0%BD%D0%B8%D0%B5"), ["confluence", "AVIA/SA+%D0%9F%D0%B8%D1%82%D0%B0%D0%BD%D0%B8%D0%B5", "SA Питание"]);
  assert.deepEqual(kind("https://www.figma.com/design/AbC123/Meals-on-board?node-id=12-34"), ["figma", "AbC123#12-34", "Meals on board"]);
  assert.deepEqual(kind("https://www.figma.com/design/AbC123/branch/Br9/Meals?node-id=1-2"), ["figma", "AbC123#1-2", "Meals"]);
  assert.deepEqual(kind("https://onetwotrip.loop.ru/onetwotrip/pl/unps9zde5bbz9kaqe9jysewmtw."), ["loop", "unps9zde5bbz9kaqe9jysewmtw", null]);
  for (const u of ["https://jira.twiket.com/browse/AVIA-1", "https://onetwotrip.loop.ru/onetwotrip/channels/ai-tools", "https://www.figma.com/files/recent", "https://confluence.twiket.com/", "not a url"]) assert.equal(classify(u), null);
});

test("one entry per page from every source, the first source kept", () => {
  const links = findLinks([
    { from: "jira", text: "SA: https://confluence.twiket.com/pages/viewpage.action?pageId=1, макет (https://www.figma.com/design/K1/Seat-map?node-id=1-2)." },
    { from: "jira", text: "<a href=\"https://confluence.twiket.com/spaces/A/pages/1/x\">dup</a> https://onetwotrip.loop.ru/t/pl/aaaaaaaaaaaaaaaaaaaaaaaaaa" },
    { from: "notes", text: "https://www.figma.com/design/K1/Seat-map?node-id=1-2 https://www.figma.com/design/K1/Seat-map?node-id=5-6" },
    { from: "hand", text: "https://onetwotrip.loop.ru/t/pl/bbbbbbbbbbbbbbbbbbbbbbbbbb" },
    { from: "jira", text: null },
  ]);
  assert.deepEqual(links.map((l) => [l.kind, l.id, l.from]), [
    ["confluence", "1", "jira"], ["figma", "K1#1-2", "jira"], ["loop", "aaaaaaaaaaaaaaaaaaaaaaaaaa", "jira"], ["figma", "K1#5-6", "notes"], ["loop", "bbbbbbbbbbbbbbbbbbbbbbbbbb", "hand"]]);
  assert.deepEqual(groupLinks(links).map((g) => [g.label, g.links.length]), [["Confluence", 1], ["Figma", 2], ["Loop", 2]]);
  assert.equal(linkTitle(links[0]), "Page 1");
  assert.equal(linkTitle(links[1]), "Seat map · frame 1-2");
  assert.equal(linkTitle(classify("https://www.figma.com/design/K1/Seat-map")), "Seat map");
});

test("the agent gets the task and every link in one message", () => {
  const text = contextMessage({ key: "RR-1", url: "https://j/browse/RR-1", summary: "Seats", status: "In Progress", type: "Story", branch: "RR-1-seats",
    links: findLinks([{ from: "jira", text: "https://www.figma.com/design/K1/Seat-map https://onetwotrip.loop.ru/t/pl/aaaaaaaaaaaaaaaaaaaaaaaaaa" }]) });
  assert.match(text, /^Контекст задачи RR-1 \(ветка RR-1-seats\)\.\nRR-1: Seats\nТип: Story · статус: In Progress\nJira: https:\/\/j\/browse\/RR-1\n\nFigma:\n- Seat map — https:\/\/www\.figma\.com\/design\/K1\/Seat-map\n\nLoop:\n- https:\/\/onetwotrip\.loop\.ru\/t\/pl\/a{26}\n/);
});
