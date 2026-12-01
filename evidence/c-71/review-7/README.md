# C-71 review 7: re-checked installed evidence

Review round 7 changes only the manifest-less fallback in `missingPackages`.
Without a manifest, the first of `index.js`, `index.json` and `index.node`
that Node would select decides. Graph production, the runner and the
exporter are unchanged since round 6. So this round reuses the round-6
graphs and re-checks what the change can affect, on the pinned dev server.
The original evidence and every earlier regeneration are kept unchanged.

- `runs.json` records the provenance of each step.
  - Graphs: reused from the review-6 run on commit `53b4ebf7` (`install.mjs`
    `79c61784…`, `run.mjs` `c1ac4f50…`, build `1e45e3a8…`). These are the
    same attempts recorded in `../review-6/runs.json`.
  - Preparation recheck: `missingPackages` from commit `ddc899b5`
    (`install.mjs` `a5308d34…`) on those exact Babel, Material UI, TanStack
    Query and Drizzle checkouts. None was missing, and each checkout's HEAD is
    its pin. Drizzle's `link:eslint/eslint-plugin-drizzle-internal` holds
    only a regular `index.js`, which Node selects, so it still counts.
  - Export: the three attempts were exported again into a new cache, so every
    graph was rescanned rather than reused. The receipt checks of round 6 ran
    first.
- `delta.json`: `../delta.mjs` output for that export.
- `audit.mjs` compares it with `../delta.json` and reported no differences:
  79.1518%, +1.2646 points, 36 installed pins.
