import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { exec, world } from "herdr";
import { readSecret } from "../../lib/config/secrets.js";
import { ServiceError, TOKEN_VERSION, forgetToken, request, token } from "../../lib/clients/http.js";
import { jira, readJiraToken } from "../../lib/clients/jira.js";

vi.mock("herdr", async (original) => {
  const herdr = await original();
  return { ...herdr, exec: vi.fn(herdr.exec) };
});
vi.mock("../../lib/config/secrets.js", async (original) => ({ ...(await original()), readSecret: vi.fn() }));

/** A fetch that answers `status` with `body`, recording what it was asked. */
function answer(status, body) {
  const fetch = vi.fn(async () => ({ status, ok: status >= 200 && status < 300, url: "", text: async () => body }));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  exec.mockRestore?.();
});

describe("request", () => {
  test("sends a bearer token", async () => {
    const fetch = answer(200, "{}");
    await request("https://jira.example/x", { auth: { bearer: "abc" } });
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer abc");
  });

  test("sends user:token as basic auth", async () => {
    const fetch = answer(200, "{}");
    await request("https://build.example/x", { auth: { basic: "me:sécret" } });
    expect(fetch.mock.calls[0][1].headers.Authorization).toBe(`Basic ${Buffer.from("me:sécret").toString("base64")}`);
  });

  test("sends a body as JSON", async () => {
    const fetch = answer(200, "{}");
    await request("https://jira.example/x", { method: "POST", body: { a: 1 } });
    const [, options] = fetch.mock.calls[0];
    expect(options).toMatchObject({ method: "POST", body: '{"a":1}' });
    expect(options.headers["Content-Type"]).toBe("application/json");
  });

  test("parses a JSON answer", async () => {
    answer(200, '{"total":3}');
    expect(await request("https://jira.example/x")).toEqual({ total: 3 });
  });

  test("an empty answer is an empty object", async () => {
    answer(204, "");
    expect(await request("https://jira.example/x", { method: "DELETE" })).toEqual({});
  });

  test("returns text when asked for it", async () => {
    answer(200, "plain log");
    expect(await request("https://build.example/log", { text: true })).toBe("plain log");
  });

  test("a non-2xx answer is a ServiceError with what the service said", async () => {
    answer(400, '{"errorMessages":["Bad JQL"],"errors":{"summary":"Required"}}');
    const error = await request("https://jira.example/rest/x").catch((e) => e);
    expect(error).toBeInstanceOf(ServiceError);
    expect(error).toMatchObject({ status: 400, url: "https://jira.example/rest/x", detail: "Bad JQL; Required" });
  });

  test("Bitbucket's and Mattermost's error shapes give their message", async () => {
    answer(409, '{"errors":[{"message":"Out of date"}]}');
    expect((await request("https://bb.example/x").catch((e) => e)).detail).toBe("Out of date");
    answer(401, '{"message":"Invalid token"}');
    expect((await request("https://loop.example/x").catch((e) => e)).detail).toBe("Invalid token");
  });

  test("an unreadable error answer has no detail", async () => {
    answer(500, "<html>oops</html>");
    expect(await request("https://bb.example/x").catch((e) => e)).toMatchObject({ status: 500, detail: null });
  });

  test("gives up after the timeout with a ServiceError", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    const error = await request("https://bb.example/x", { timeout: 50 }).catch((e) => e);
    expect(error).toBeInstanceOf(ServiceError);
    expect(error).toMatchObject({ status: 0, message: "No answer from bb.example in time" });
  });

  test("gives up by default, without a timeout option", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    exec.mockImplementation(async () => ({ code: 0, stdout: "", stderr: "" }));
    expect(await request("https://bb.example/x").catch((e) => e)).toMatchObject({ status: 0 });
  });

  test("an answer in time wins over the timeout", async () => {
    answer(200, '{"ok":true}');
    expect(await request("https://bb.example/x", { timeout: 50 })).toEqual({ ok: true });
  });
});

describe("token", () => {
  beforeEach(() => {
    world.shared = {};
    readSecret.mockReset().mockResolvedValue("first");
  });

  test("reads Keychain once", async () => {
    expect(await token("svc", "https://a.example")).toBe("first");
    expect(await token("svc", "https://a.example/other/path")).toBe("first");
    expect(readSecret).toHaveBeenCalledTimes(1);
  });

  test("reads again after the token version changes", async () => {
    await token("svc", "https://b.example");
    readSecret.mockResolvedValue("second");
    world.shared[TOKEN_VERSION] = 1;
    expect(await token("svc", "https://b.example")).toBe("second");
  });

  test("reads again after it is forgotten (a 401)", async () => {
    await token("svc", "https://c.example");
    readSecret.mockResolvedValue("second");
    forgetToken("svc", "https://c.example");
    expect(await token("svc", "https://c.example")).toBe("second");
  });

  test("a client's 401 drops the kept token", async () => {
    const server = "https://jira.example";
    await readJiraToken(server);
    answer(401, "");
    await expect(jira(server, "first").myself()).rejects.toMatchObject({ status: 401 });
    readSecret.mockResolvedValue("second");
    expect(await readJiraToken(server)).toBe("second");
  });

  test("keeps each service and host apart", async () => {
    await token("svc", "https://d.example");
    await token("other", "https://d.example");
    await token("svc", "https://e.example");
    expect(readSecret).toHaveBeenCalledTimes(3);
  });

  test("a failed read isn't kept", async () => {
    readSecret.mockRejectedValueOnce(new Error("locked"));
    await expect(token("svc", "https://f.example")).rejects.toThrow("locked");
    expect(await token("svc", "https://f.example")).toBe("first");
  });
});
