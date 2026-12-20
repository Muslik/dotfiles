import { describe, expect, test } from "vitest";
import { agentMessage, loopNews, preview, rootsOf, threadView } from "../../mods/bitbucket-pr/loop-data.js";

const post = (id, at, user, message, extra = {}) => ({ id, create_at: at, user_id: user, message, channel_id: "c1", root_id: "", type: "", ...extra });

describe("rootsOf", () => {
  test("takes the threads the key is in, not digests and Jira notices", () => {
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
  });

  test("finds nothing without a search result", () => {
    expect(rootsOf(null)).toEqual([]);
  });
});

describe("threadView", () => {
  const thread = {
    posts: {
      r: post("r", 10, "u1", "Вопрос\nпро места"),
      a: post("a", 20, "me", "ответ", { root_id: "r" }),
      b: post("b", 30, "u2", "ещё **вопрос**", { root_id: "r" }),
      j: post("j", 25, "sys", "joined", { type: "system_join_channel" }),
    },
  };

  test("shows the thread's start, its last reply and what is new since read", () => {
    const view = threadView(thread, { root: "r", seen: 15, me: "me" });

    expect(view.title).toBe("Вопрос");
    expect(view.last.text).toBe("ещё вопрос");
    expect(view.replies).toBe(2);
    expect(view.unread).toBe(1);
    expect(view.fresh.map((fresh) => fresh.id)).toEqual(["b"]);
    expect(view.at).toBe(30);
  });

  test("has nothing unread before the first look", () => {
    expect(threadView(thread, { root: "r", seen: null, me: "me" }).unread).toBe(0);
  });

  test("has nothing unread once the last reply is seen", () => {
    expect(threadView(thread, { root: "r", seen: 30, me: "me" }).unread).toBe(0);
  });
});

describe("loopNews", () => {
  const threadWith = (...ids) => ({ root: "r", fresh: ids.map((id) => ({ id })) });

  test("tells nothing at the first look", () => {
    expect(loopNews(new Set(), [threadWith("a")], true).news).toEqual([]);
  });

  test("tells each new reply", () => {
    const first = loopNews(new Set(), [threadWith("a")], true);

    const { news } = loopNews(first.told, [threadWith("a", "b")], false);

    expect(news.map((reply) => reply.id)).toEqual(["b"]);
  });

  test("tells a reply once", () => {
    const first = loopNews(new Set(), [threadWith("a")], true);
    const second = loopNews(first.told, [threadWith("a", "b")], false);

    expect(loopNews(second.told, [threadWith("a", "b")], false).news).toEqual([]);
  });
});

describe("agentMessage", () => {
  test("gives the agent the new replies to read, not to answer", () => {
    const text = agentMessage({
      key: "AVIA-1",
      url: "https://l/pl/r",
      where: "~avia-front",
      posts: [{ user: "u2", text: "Можно без скелетона?" }],
      name: (user) => ({ u2: "Иван" })[user],
    });

    expect(text).toBe(
      "Новые ответы в треде Loop по AVIA-1 (~avia-front): https://l/pl/r\n\n**Иван**:\nМожно без скелетона?\n\nПрочитай и скажи, что из этого нужно сделать в коде. В тред не пиши, пока не попрошу.",
    );
  });
});

describe("preview", () => {
  test("strips the quote mark and the markup", () => {
    expect(preview("  \n> **цитата** тут")).toBe("цитата тут");
  });
});
