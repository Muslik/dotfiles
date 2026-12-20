import { describe, expect, test } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { known, staleKeys } from "../../lib/config/state.js";

const root = new URL("../../", import.meta.url).pathname;
const CALL = /\b(?:setShared|shared)\(\s*/g;

const ownFiles = execFileSync("git", ["ls-files", "lib/*.js", "mods/*.js"], { cwd: root, encoding: "utf8" })
  .split("\n")
  .filter((file) => file && existsSync(`${root}${file}`) && !file.startsWith("mods/win98/") && !file.startsWith("lib/config/state.js"));

/** The keys a file passes to shared() / setShared(): string literals, template prefixes, and the constants it names there. */
function keysIn(file) {
  const code = readFileSync(`${root}${file}`, "utf8").replace(/^\s*\/\/.*$/gm, "");
  const names = [];
  for (const call of code.matchAll(CALL)) {
    const rest = code.slice(call.index + call[0].length, call.index + call[0].length + 160);
    const literal = /^["'`]([^"'`$]+)(\$\{)?/.exec(rest);
    if (literal) names.push(literal[2] ? `${literal[1]}x` : literal[1]);
    const constant = /^([A-Z_][A-Z0-9_]*)\b(?!\.)/.exec(rest) ?? /^[A-Za-z_]+\.([A-Za-z_]+)\b/.exec(rest);
    if (constant) {
      const definition = new RegExp(`\\b${constant[1]}\\s*[:=]\\s*["'\`]([^"'\`$]+)(\\$\\{)?`).exec(code);
      if (definition) names.push(definition[2] ? `${definition[1]}x` : definition[1]);
    }
  }
  return names;
}

describe("shared keys", () => {
  test("every key the code names is listed in lib/config/state.js", () => {
    const unknown = ownFiles.flatMap((file) =>
      keysIn(file)
        .filter((name) => !known(name))
        .map((name) => `${file}: ${name}`),
    );

    expect(unknown).toEqual([]);
  });

  test("a family covers the keys under it, not its own prefix alone", () => {
    expect(known("bitbucket-pr.review-state.tb123")).toBe(true);
    expect(known("bitbucket-pr.review-state.")).toBe(false);
    expect(known("inbox.nope")).toBe(false);
  });
});

describe("staleKeys", () => {
  const tabs = new Set(["tb1"]);

  test("debug and renamed keys in the own namespaces go", () => {
    expect(staleKeys(["bitbucket-pr.dbg", "inbox.dbg3", "zz.probe", "panels.width", "git-panel.count"], tabs)).toEqual([
      "bitbucket-pr.dbg",
      "inbox.dbg3",
      "zz.probe",
      "panels.width",
      "git-panel.count",
    ]);
  });

  test("a tab's entries go with the tab", () => {
    expect(staleKeys(["bitbucket-pr.review-state.tb1", "bitbucket-pr.review-state.tb9", "bitbucket-pr.review-goto.tb9"], tabs)).toEqual([
      "bitbucket-pr.review-state.tb9",
      "bitbucket-pr.review-goto.tb9",
    ]);
  });

  test("listed keys and Herdr's own keys stay", () => {
    expect(staleKeys(["inbox.items", "layout", "sidebar.width", "agents.live", "space.colors", "frame.welcomed", "win98.boot"], tabs)).toEqual([]);
  });
});
