# C-71 review 2: regenerated installed evidence

Review round 2 tightened the unbuilt-output exemption in `install.mjs` and
bound exported attempts to their pin in `coverage-refresh-export.mjs`. The
original evidence in `..` is kept unchanged. This directory regenerates it
with commit `f6935fc1` on the pinned dev server and audits the result
against it.

- `runs.json`: `run.mjs --installed` records for the five pins, with the
  coverage-120 build (`1e45e3a8…`, rebuilt from `f3f8c17c`), the code digests
  of the installer, runner and exporter, and the final completeness check.
  Each checkout's `.git/HEAD` matched its pin. The final checker found 0
  missing packages in the Babel, Material UI, TanStack Query and Drizzle
  checkouts. Babel again ran out of the default Node heap at TypeScript
  analysis 0/19,195. Fresh stays `missing-manifest`.
- `delta.json`: `../delta.mjs` output for the Material UI, TanStack Query
  and Drizzle attempts. They were exported with the bound
  `coverage-export.mjs --refresh` from this run's own attempts.
- `audit.mjs`: compares `delta.json` with `../delta.json`. It checks the
  build, the baseline, the pins and their commits, every per-pin count and
  the totals. It reported no differences: 79.1518%, +1.2646 points, 36
  installed pins.
