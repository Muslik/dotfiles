// Prettier over my own code: lib/, tools/, tests/, configs and my mods (not Herdr's shipped mods, not the my-* clones
// sync.py builds, not the lib copies inside mods, which .gitignore leaves out).
//   node tools/format.mjs          format
//   node tools/format.mjs --check  only report
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const shipped = new Set(Object.keys(JSON.parse(readFileSync(`${root}installed.json`, "utf8"))));
const own = readdirSync(`${root}mods`).filter((name) => !shipped.has(name) && !name.startsWith("my-") && existsSync(`${root}mods/${name}/main.js`));
const targets = ["lib/**/*.js", "tools/*.mjs", "tests", "*.config.js", ...own.map((name) => `mods/${name}/**/*.js`)];
const mode = process.argv.includes("--check") ? "--check" : "--write";
const r = spawnSync(`${root}node_modules/.bin/prettier`, [mode, "--log-level", "warn", ...targets], { cwd: root, stdio: "inherit" });
process.exit(r.status ?? 1);
