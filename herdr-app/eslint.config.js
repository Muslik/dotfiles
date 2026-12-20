import js from "@eslint/js";
import globals from "globals";
import { readFileSync } from "node:fs";

// The copies and clones sync.py builds are checked through their sources.
const generated = (() => {
  try {
    return JSON.parse(readFileSync(new URL("./data/generated.json", import.meta.url), "utf8"));
  } catch {
    return [];
  }
})();
const shipped = JSON.parse(readFileSync(new URL("./installed.json", import.meta.url), "utf8"));

export default [
  { ignores: ["node_modules/", "frame/", "icons/", "data/", "layouts/", "mods/my-*/", ...Object.keys(shipped).map((m) => `mods/${m}/`), ...generated] },
  js.configs.recommended,
  {
    files: ["mods/**/*.js", "lib/**/*.js"],
    languageOptions: {
      globals: {
        window: "readonly",
        console: "readonly",
        localStorage: "readonly",
        fetch: "readonly",
        globalThis: "readonly",
        URL: "readonly",
        TextEncoder: "readonly",
        TextDecoder: "readonly",
      },
    },
    rules: {
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", caughtErrors: "none" }],
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-control-regex": "off",
    },
  },
  {
    files: ["mods/**/*.js", "lib/**/*.js"],
    ignores: ["lib/ui/**"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.name='openOverlay'] Property[key.name='kind'][value.value='popup']",
          message: "Popups go through the kit (lib/ui/popover.js, menu.js): one behaviour — they hang from their control and a second press closes them.",
        },
        {
          selector: "Literal[value=/^mods\\/.*\\.svg$/], TemplateElement[value.raw=/^mods\\/.*/]",
          message: 'Icons come from one Lucide set: icon("<name>") from lib/ui/icons.js (add one with `node tools/icons.mjs add <name>`).',
        },
      ],
    },
  },
  {
    files: ["mods/**/*.js"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            { group: ["../*"], message: "A mod imports only its own files: shared code goes in lib/ and is imported as ./lib/… (tools/sync.py copies it)." },
          ],
        },
      ],
    },
  },
  {
    files: ["tests/**/*.js", "*.config.js", "tools/**/*.{js,mjs}"],
    languageOptions: { globals: globals.node },
    rules: { "no-empty": ["error", { allowEmptyCatch: true }] },
  },
];
