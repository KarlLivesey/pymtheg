# C-71 review 6: regenerated installed evidence

Review round 6 makes two changes:

- an existing `package.json` that is a link or not a regular file declines a
  `link:` load before any index fallback;
- receipt checks run Git read-only, with no lazy fetching and no transports.

The original evidence in `..` and the earlier regenerations are kept
unchanged. The stored graphs from earlier rounds had been removed with their
server mirrors, so this directory regenerates the scored pins. It used the
merged head `53b4ebf7`, which includes main at `e9747455`, on the pinned dev
server.

- `runs.json`: `run.mjs --installed` records for Material UI, TanStack
  Query, Drizzle and Fresh, with the coverage-120 build (`1e45e3a8…`,
  rebuilt from `f3f8c17c`) and the code digests. All three graph pins
  finished, and Fresh stays `missing-manifest`.
- `runs.json` also holds `babelInstallProbe`, Babel's install through
  `../probe.mjs` with this code: exit 0 and no missing packages. Its graph
  stays bare, because it ran out of the default Node heap in rounds 1 and 2.
- With this code's checker, the Babel, Material UI, TanStack Query and
  Drizzle checkouts had 0 missing packages, and `git rev-parse HEAD` matched
  each pin. Drizzle's manifest-less `link:eslint/eslint-plugin-drizzle-internal`
  still counts through its regular `index.js`.
- `delta.json`: `../delta.mjs` output for the three attempts. They were
  exported with this head's read-only receipt check.
- `audit.mjs` compares `delta.json` with `../delta.json`. It reported no
  differences: 79.1518%, +1.2646 points, 36 installed pins.
