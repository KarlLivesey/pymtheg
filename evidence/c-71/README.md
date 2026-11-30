# C-71 installed sweep preparation

Evidence for [C-71](../../docs/changes/C-71.md). All commands ran on the
pinned dev server (Node 24.21.0) with the coverage-120 graph build,
`f3f8c17c`. The rebuild reproduced digest
`1e45e3a83da610691039e85b908590c82b9f71ed8d82843e15d2892f64c3e76d`.

- `probe.mjs` checks out one pin from `sweep/repos-120.json`, runs the sweep's
  installed preparation and prints the install result and the missing-package
  list. It produced the diagnosis in the change note.
- `runs.json` holds the `run.mjs --installed` records with the commit and
  `install.mjs` digest of each run. The five-pin run used `0fd6170b`; the
  Drizzle rerun and the final completeness check used `14309ed3`.
- `delta.mjs` recomputes the coverage-120 paired TypeScript score from
  `../coverage-120/results.json` and fails unless the stored totals match.
  Each export must be an installed-mode export of the coverage-120 build,
  and each of its attempts must match its pin in `sweep/repos-120.json`
  (repository, commit and TypeScript language), with no pin repeated. It then
  substitutes every usable installed attempt. `delta.test.mjs` covers the
  mismatches (`node --test evidence/c-71/delta.test.mjs`).
- `delta.json` is its output for the Material UI and TanStack Query exports
  of the five-pin run and the Drizzle rerun's export.

Reproduce: build `f3f8c17c`, then run
`node scripts/sweep/run.mjs --local-build "$BUILD" --manifest PINS --installed`.
`PINS` lists the five entries from `sweep/repos-120.json`. Export with
`node scripts/sweep/coverage-export.mjs --refresh --results RESULTS --scratch SCRATCH --output EXPORT`
and run `node evidence/c-71/delta.mjs EXPORT...`.
