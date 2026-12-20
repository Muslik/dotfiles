import { test, expect } from "vitest";
import { readFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
const dir = mkdtempSync(`${tmpdir()}/lp-`);
writeFileSync(`${dir}/l.mjs`, readFileSync(new URL("../../mods/bitbucket-pr/loop-data.js", import.meta.url)));
const { rootsOf, threadView, loopNews, agentMessage, preview } = await import(`${dir}/l.mjs`);

const post = (id, at, user, message, extra = {}) => ({ id, create_at: at, user_id: user, message, channel_id: "c1", root_id: "", type: "", ...extra });

test("threads the key is in, not digests and Jira notices", () => {
  const search = {
    order: ["p3", "p1", "p2", "p4"],
    posts: {
      p1: post("p1", 1, "u1", "AVIA-1 вопрос"),
      p2: post("p2", 2, "u2", "по AVIA-1", { root_id: "p1" }),
      p3: post("p3", 3, "bot", "Доброе утро", { props: { from_bot: "true" } }),
      p4: post("p4", 4, "hook", "Удалили блокер", { props: { from_webhook: "true" } }),
    },
  };
  expect(rootsOf(search)).toEqual(["p1"]);
  expect(rootsOf(null)).toEqual([]);
});

test("a thread: its start, its last reply, what is new since read", () => {
  const thread = {
    posts: {
      r: post("r", 10, "u1", "Вопрос\nпро места"),
      a: post("a", 20, "me", "ответ", { root_id: "r" }),
      b: post("b", 30, "u2", "ещё **вопрос**", { root_id: "r" }),
      j: post("j", 25, "sys", "joined", { type: "system_join_channel" }),
    },
  };
  const v = threadView(thread, { root: "r", seen: 15, me: "me" });
  expect([v.title, v.last.text, v.replies, v.unread, v.fresh.map((p) => p.id), v.at]).toEqual(["Вопрос", "ещё вопрос", 2, 1, ["b"], 30]);
  expect(threadView(thread, { root: "r", seen: null, me: "me" }).unread).toBe(0);
  expect(threadView(thread, { root: "r", seen: 30, me: "me" }).unread).toBe(0);
});

test("each new reply toasted once, nothing at the first look", () => {
  const v = (fresh) => ({ root: "r", fresh: fresh.map((id) => ({ id })) });
  let r = loopNews(new Set(), [v(["a"])], true);
  expect(r.news).toEqual([]);
  r = loopNews(r.told, [v(["a", "b"])], false);
  expect(r.news.map((p) => p.id)).toEqual(["b"]);
  expect(loopNews(r.told, [v(["a", "b"])], false).news).toEqual([]);
});

test("the agent gets the new replies to read, not to answer", () => {
  const text = agentMessage({
    key: "AVIA-1",
    url: "https://l/pl/r",
    where: "~avia-front",
    posts: [{ user: "u2", text: "Можно без скелетона?" }],
    name: (u) => ({ u2: "Иван" })[u],
  });
  expect(text).toBe(
    "Новые ответы в треде Loop по AVIA-1 (~avia-front): https://l/pl/r\n\n**Иван**:\nМожно без скелетона?\n\nПрочитай и скажи, что из этого нужно сделать в коде. В тред не пиши, пока не попрошу.",
  );
  expect(preview("  \n> **цитата** тут")).toBe("цитата тут");
});
