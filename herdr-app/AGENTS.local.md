# This setup (notes for agents)

## Shared code lives in lib/

A mod may import only its own files, so code used by several mods has one source in `lib/` and
`tools/sync.py` copies it into each mod that imports it, as `mods/<mod>/lib/…`:

- Edit shared code only in `lib/`. Never edit `mods/*/lib/` (generated, not in git) or `mods/my-*` (clones of
  Herdr's mods, built from the patches in `tools/sync.py`).
- A mod imports shared code as `./lib/<folder>/<file>.js`; never `../…`.
- After changing `lib/` or adding such an import: `python3 tools/sync.py`. `python3 tools/sync.py --check` says
  whether the copies are current (exit 3: rebuild) or were edited by hand (exit 4).

## Checks

- `npm run check` — everything: sync, no hand copies, eslint, prettier, typecheck (a ratchet: no file may gain
  type errors; `npm run typecheck -- --update` after fixing some), vitest, Python tests, `herdr-app check` of
  every own mod and clone, `herdr-app status`.
- The dotfiles pre-commit hook runs the fast part when a commit touches `herdr-app/`.
- Tests: `tests/**/*.test.js` (vitest; Herdr's modules are stand-ins in `tests/stubs/`), `tests/**/test_*.py`.

## Committing

Other sessions work in this repo at the same time: commit with explicit paths
(`git commit -m … -- <paths>`), never `git add -A` or a bare `git commit` over a shared index.
