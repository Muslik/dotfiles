// The icon set: Lucide icons, by name, in assets/icons/. lib/ui/icon-names.js lists them for icon().
//   node tools/icons.mjs add git-branch folder-open   copy from lucide-static (names as on lucide.dev)
//   node tools/icons.mjs list                         rewrite lib/ui/icon-names.js from the folder
import { copyFileSync, existsSync, readdirSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const folder = `${root}assets/icons`;
const lucide = `${root}node_modules/lucide-static/icons`;
const [command, ...names] = process.argv.slice(2);

if (command === "add") {
  const missing = names.filter((name) => !existsSync(`${lucide}/${name}.svg`));
  if (missing.length) {
    console.error(`not in Lucide: ${missing.join(", ")} (see https://lucide.dev/icons)`);
    process.exit(1);
  }
  for (const name of names) copyFileSync(`${lucide}/${name}.svg`, `${folder}/${name}.svg`);
} else if (command !== "list") {
  console.error("usage: node tools/icons.mjs add <name>… | list");
  process.exit(1);
}

const all = readdirSync(folder)
  .filter((file) => file.endsWith(".svg"))
  .map((file) => file.slice(0, -4))
  .sort();
writeFileSync(
  `${root}lib/ui/icon-names.js`,
  [
    "// @ts-check",
    "// Written by tools/icons.mjs from assets/icons/: add icons with `node tools/icons.mjs add <name>`.",
    "",
    "/**",
    " * @typedef {(",
    ...all.map((name) => ` *   | ${JSON.stringify(name)}`),
    " * )} IconName",
    " */",
    "",
    "/** @type {readonly IconName[]} */",
    "export const ICON_NAMES = [",
    ...all.map((name) => `  ${JSON.stringify(name)},`),
    "];",
    "",
  ].join("\n"),
);
console.log(`${all.length} icons`);
