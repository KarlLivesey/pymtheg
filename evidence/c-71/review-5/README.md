# C-71 review 5: regenerated installed evidence

Review round 5 makes two changes:

- an existing `link:` entry counts only when its real location is the
  declared directory's real location;
- the exporter confines the whole `.git` and checks that the commit object
  hashes to the pin.

The original evidence in `..` and the earlier regenerations in `../review-2`
and `../review-4` are kept unchanged. This directory regenerates the scored
pins with commit `592fb2e3` on the pinned dev server. That commit includes
current main's runner (C-74). None of these pins configures an independent
root.

- `runs.json`: `run.mjs --installed` records for Material UI, TanStack
  Query, Drizzle and Fresh, with the coverage-120 build (`1e45e3a8…`,
  rebuilt from `f3f8c17c`) and the code digests. All three graph pins
  finished, and Fresh stays `missing-manifest`.
- `runs.json` also holds `babelInstallProbe`, Babel's install through
  `../probe.mjs` with this code: exit 0 and no missing packages. Its graph
  stays bare, because it ran out of the default Node heap in rounds 1 and 2.
- With this code's checker, the Babel, Material UI, TanStack Query and
  Drizzle checkouts had 0 missing packages, and `git rev-parse HEAD` matched
  each pin.
- `delta.json`: `../delta.mjs` output for the three attempts. They were
  exported with this commit's `coverage-export.mjs --refresh`, which checked
  each receipt's confined object store and commit object hash.
- `audit.mjs` compares `delta.json` with `../delta.json`. It reported no
  differences: 79.1518%, +1.2646 points, 36 installed pins.
