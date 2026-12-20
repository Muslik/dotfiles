import { beforeEach, describe, expect, test } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { world } from "herdr";
import { migrateAndPublish, saveServices, services, SERVICE_DEFAULTS } from "../../lib/config/workbench.js";

const readHome = (name) => JSON.parse(readFileSync(`${world.home}/${name}`, "utf8"));
const writeHome = (name, data) => writeFileSync(`${world.home}/${name}`, JSON.stringify(data));

const OLD_SERVICES = { server: "https://bb.example", jira: "https://jira.example", interval: 120, reviewBot: "", taskFields: [{ id: "f1", name: "Reviewer" }] };

beforeEach(() => {
  world.home = mkdtempSync(`${tmpdir()}/wb-`);
  world.shared = {};
});

describe("moving the settings into workbench.json", () => {
  test("the services leave shared state for workbench.json, and mods see them", async () => {
    writeHome("workbench.json", { defaultAgent: "claude" });
    world.shared["bitbucket-pr.config"] = OLD_SERVICES;

    await migrateAndPublish();

    expect(readHome("workbench.json")).toEqual({ defaultAgent: "claude", services: OLD_SERVICES });
    expect(world.shared["bitbucket-pr.config"]).toBeNull();
    expect(services().server).toBe("https://bb.example");
  });

  test("the board's first message moves from board.json", async () => {
    writeHome("board.json", { agent: "claude", firstMessage: "Read {key}", views: [] });

    await migrateAndPublish();

    expect(readHome("workbench.json").board).toEqual({ firstMessage: "Read {key}" });
  });

  test("what already moved isn't overwritten by an older copy", async () => {
    writeHome("workbench.json", { services: { interval: 30 } });
    world.shared["bitbucket-pr.config"] = OLD_SERVICES;

    await migrateAndPublish();

    expect(readHome("workbench.json").services).toEqual({ interval: 30 });
  });

  test("without anything saved, services have their defaults", async () => {
    await migrateAndPublish();

    expect(services()).toEqual(SERVICE_DEFAULTS);
  });
});

describe("saveServices", () => {
  test("changes only what it's given and publishes it", async () => {
    writeHome("workbench.json", { services: { server: "https://bb.example", interval: 60 } });

    await saveServices({ interval: 300 });

    expect(readHome("workbench.json").services).toEqual({ server: "https://bb.example", interval: 300 });
    expect(services().interval).toBe(300);
  });
});
