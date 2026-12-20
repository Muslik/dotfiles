// Everything that must hold before a commit, in order; prints a summary line per step and fails if any step failed.
//   node tools/check.mjs          all steps
//   node tools/check.mjs --quick  without herdr-app check / status (no running Herdr needed)
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const quick = process.argv.includes("--quick");
const shipped = new Set(Object.keys(JSON.parse(readFileSync(`${root}installed.json`, "utf8"))));

// Own mods and the my-* clones: every mod folder with a main.js that Herdr doesn't ship.
const mods = readdirSync(`${root}mods`).filter((name) => !shipped.has(name) && existsSync(`${root}mods/${name}/main.js`));

const run = (command, args) => {
  const r = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  return { ok: r.status === 0, output: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
};
const npx = (bin, args) => run(`${root}node_modules/.bin/${bin}`, args);

// Two tracked files with the same code: a copy made by hand, past tools/sync.py.
const duplicates = () => {
  const files = run("git", ["ls-files", "mods/*.js", "lib/*.js"])
    .output.split("\n")
    .filter((file) => file && existsSync(`${root}${file}`)); // a deletion not committed yet
  const byHash = Map.groupBy(files, (file) =>
    createHash("sha1")
      .update(readFileSync(`${root}${file}`))
      .digest("hex"),
  );
  const same = [...byHash.values()].filter((group) => group.length > 1);
  return { ok: same.length === 0, output: same.map((group) => `same code: ${group.join(", ")} (keep one in lib/)`).join("\n") };
};

const steps = [
  ["sync --check", () => run("python3", ["tools/sync.py", "--check"])],
  ["no hand copies", duplicates],
  ["eslint", () => npx("eslint", [".", "--quiet"])],
  ["prettier", () => run(process.execPath, ["tools/format.mjs", "--check"])],
  ["typecheck lib", () => run(process.execPath, [`${root}node_modules/typescript/bin/tsc`, "-p", "tsconfig.lib.json"])],
  ["typecheck mods", () => run(process.execPath, [`${root}node_modules/typescript/bin/tsc`, "-p", "tsconfig.mods.json"])],
  ["vitest", () => npx("vitest", ["run"])],
  ["python tests", () => run("npm", ["run", "-s", "test:py"])],
];
if (!quick) {
  steps.push([
    "herdr-app check",
    () => {
      const failed = mods.map((mod) => [mod, run("herdr-app", ["check", `mods/${mod}`])]).filter(([, r]) => !r.ok);
      return { ok: failed.length === 0, output: failed.map(([mod, r]) => `${mod}:\n${r.output}`).join("\n\n") || `${mods.length} mods` };
    },
  ]);
  steps.push([
    "herdr-app status",
    () => {
      const r = run("herdr-app", ["status"]);
      const errors = r.ok ? JSON.parse(r.output).errors : ["herdr-app status failed"];
      return { ok: errors.length === 0, output: errors.length ? JSON.stringify(errors, null, 2) : "errors: []" };
    },
  ]);
}

let failed = 0;
for (const [name, step] of steps) {
  const started = Date.now();
  const { ok, output } = step();
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`${ok ? "✓" : "✗"} ${name} (${seconds}s)`);
  if (!ok) {
    failed++;
    console.log(
      output
        .split("\n")
        .slice(-40)
        .map((line) => `    ${line}`)
        .join("\n"),
    );
  }
}
console.log(failed ? `\n${failed} of ${steps.length} steps failed` : `\nall ${steps.length} steps passed`);
process.exit(failed ? 1 : 0);
