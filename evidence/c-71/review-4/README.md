# C-71 review 4: regenerated installed evidence

Review round 4 accepts unbuilt outputs only along plain paths. The exporter
now uses only attempts reached without symbolic links, whose checkout HEAD
Git resolves to the pinned commit. The original evidence in `..` and the
round-2 regeneration in `../review-2` are kept unchanged. This directory
regenerates the scored pins with commit `38a9e945` on the pinned dev server
and audits the result against the original.

- `runs.json`: `run.mjs --installed` records for Material UI, TanStack
  Query, Drizzle and Fresh, with the coverage-120 build (`1e45e3a8…`,
  rebuilt from `f3f8c17c`) and the code digests. All three graph pins
  finished, and Fresh stays `missing-manifest`.
- `runs.json` also holds `babelInstallProbe`, Babel's install through
  `../probe.mjs` with this code: exit 0 and no missing packages. Its graph was
  not rerun, because rounds 1 and 2 recorded it running out of the default
  Node heap at TypeScript analysis 0/19,195, so it stays bare.
- With this code's checker, the Babel, Material UI, TanStack Query and
  Drizzle checkouts had 0 missing packages, and `git rev-parse HEAD` matched
  each pin.
- `delta.json`: `../delta.mjs` output for the three attempts. They were
  exported with the Git-verified `coverage-export.mjs --refresh`.
- `audit.mjs` compares `delta.json` with `../delta.json` (build, baseline,
  pins, commits, every per-pin count and totals). It reported no differences:
  79.1518%, +1.2646 points, 36 installed pins.
