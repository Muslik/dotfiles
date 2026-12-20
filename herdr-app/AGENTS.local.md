# This setup (notes for agents)

## Shared code lives in lib/

A mod may import only its own files, so code used by several mods has one source in `lib/` and
`tools/sync.py` copies it into each mod that imports it, as `mods/<mod>/lib/…`:

- Edit shared code only in `lib/`. Never edit `mods/*/lib/` (generated, not in git) or `mods/my-*` (clones of
  Herdr's mods, built from the patches in `tools/sync.py`).
- A mod imports shared code as `./lib/<folder>/<file>.js`; never `../…`.
- After changing `lib/` or adding such an import: `python3 tools/sync.py`. `python3 tools/sync.py --check` says
  whether the copies are current (exit 3: rebuild) or were edited by hand (exit 4).

## Drawing UI: the kit (lib/ui), nothing else

See docs/README.md (map, data flow, how to add things) and the live gallery (palette → UI kit gallery).

- Controls: `button`, `iconButton`, `segments`, `tabs`, `field`, `select`, `checkbox`, `count`, `tag`, `pill`,
  `section`, `row`, `fact`, `empty`, `loading`, `failure` from `lib/ui/controls.js`. Primary = accent.
- Popovers and menus: `togglePopover` / `openMenu` / `contextMenu` (one behaviour: hang from their control, a second
  press closes them); dialogs: `openDialog`, `confirm`, `prompt`. A mod that opens any of them wraps its view:
  `export default withKit("<mod>", View)`. Never `openOverlay({ kind: "popup" })` yourself (eslint refuses it).
- Icons: `icon("<lucide name>")` only; add one with `node tools/icons.mjs add <name>`. No `svg("mods/…")`.
- Colors: `colors()` / `tint(color, alpha)` / `mono()` from `lib/ui/tokens.js`; no hex, no `t.x + "26"`.
- Actions and keys: one record in `lib/actions/registry.js`. Settings: `workbench.json` via `lib/config/workbench.js`.
  Shared state: `shared` / `setShared` from `lib/config/state.js`, every key listed there.
- A mod's reload can lag: the first edit after a quiet spell shows in seconds, the next ones to the same mod may take up
  to a minute (seen after bursts of edits too). Wait and look again with `herdr-app shot`; only if nothing changed after
  a minute, `herdr-app do app.restart` (ask the person first: it redraws their window). `herdr-app status` doesn't list
  mod reload errors, so it can't tell whether a reload happened.

## Checks

- `npm run check` — everything: sync, no hand copies, eslint, prettier, strict typecheck of lib/ and mods (zero errors; type data with JSDoc,
  `any` only for gpui elements, cx and events), vitest, Python tests, `herdr-app check` of
  every own mod and clone, `herdr-app status`.
- The dotfiles pre-commit hook runs the fast part when a commit touches `herdr-app/`.
- Tests: `tests/**/*.test.js` (vitest; Herdr's modules are stand-ins in `tests/stubs/`), `tests/**/test_*.py`.

## Committing

Other sessions work in this repo at the same time: commit with explicit paths
(`git commit -m … -- <paths>`), never `git add -A` or a bare `git commit` over a shared index.
