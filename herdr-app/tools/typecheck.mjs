// Type check by ratchet: tsc over the own mods (JSDoc types, herdr.d.ts and gpui-kit.d.ts), counted per file.
// Fails when a file has more errors than tools/typecheck-baseline.json allows; --update writes today's counts.
// The copies sync.py builds (data/generated.json) are checked through their sources.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const baselineFile = `${root}tools/typecheck-baseline.json`;
const readJson = (path, fallback) => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
};

const generated = new Set(readJson(`${root}data/generated.json`, []));
const tsc = spawnSync(process.execPath, [`${root}node_modules/typescript/bin/tsc`, "-p", `${root}tsconfig.json`], { cwd: root, encoding: "utf8" });
if (tsc.error) throw tsc.error;

const counts = {};
for (const line of tsc.stdout.split("\n")) {
  const file = line.match(/^(\S+?)\(\d+,\d+\): error TS\d+/)?.[1];
  if (file && !generated.has(file)) counts[file] = (counts[file] ?? 0) + 1;
}
const total = Object.values(counts).reduce((sum, n) => sum + n, 0);

if (process.argv.includes("--update")) {
  writeFileSync(baselineFile, JSON.stringify(Object.fromEntries(Object.entries(counts).sort()), null, 2) + "\n");
  console.log(`typecheck baseline: ${total} errors in ${Object.keys(counts).length} files`);
  process.exit(0);
}

const baseline = readJson(baselineFile, {});
const worse = Object.entries(counts).filter(([file, n]) => n > (baseline[file] ?? 0));
const better = Object.entries(baseline).filter(([file, n]) => (counts[file] ?? 0) < n);
for (const [file, n] of worse) console.log(`  ${file}: ${n} type errors, allowed ${baseline[file] ?? 0}`);
if (worse.length) {
  console.log(`typecheck: more errors than the baseline (run: npx tsc -p tsconfig.json | grep <file>)`);
  process.exit(1);
}
console.log(`typecheck: ${total} known errors${better.length ? `, ${better.length} files improved (npm run typecheck -- --update)` : ""}`);
