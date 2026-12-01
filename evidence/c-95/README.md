# C-95 · pnpm Rust helper lookup profile

The fixed pnpm pin reached the cold limit in Rust analysis on the
integrated main build and on the scratch build that completed Arrow.
Its installed dependency preparation succeeded in both attempts.
[pnpm receipts](../coverage-120/pnpm-main-replay.json)

The diagnostic copied only tracked files at the fixed pin and used
Node 24.21.0 at its default heap. It applied the same two-pass
standard-macro probe and 16-entry contextual memo used for Arrow.
Both standard-macro passes finished. At the six-million-entry
cutoff, helper stabilization had used 5,425,757 entries, including
5,017,162 glob-base attempts across 34 tracked guards and
4,609,017 active-cycle returns. The resolver had yet to enter
post-export decisions.

A separate one-million-entry probe stopped in the same stage after
425,757 helper-stabilization entries and 148 returned helper lookups.
The active lookup was `serde` in
`pnpm/crates/deps-restorer/src/custom_fetcher/callbacks.rs`. A repeat
with the helper trace enabled at six million entries reproduced the
original stage totals and found the same active key. The completed
helper count was 148 at both cutoffs.

All three probes exited 2 with incomplete indexes and analysis errors.
Their rows are unscored.
[Profile receipt](pnpm.json)

## Reproduction

Use a fresh tracked-source copy of the exact pnpm pin, an isolated
configuration and a copy of the pinned build under scratch. Apply the
C-87, C-90 and C-91 resolver instrumentation in order and set the
scratch Rust memo to 16 retained variants. Then run the ordinary cold
source-only command with the diagnostic enabled.

```sh
unset NODE_OPTIONS
node evidence/c-95/profile.mjs "$BUILD/dist/graph/languages/rust/resolve.js"
C90_MODE=negative C90_RANGE=two-passes C87_FIND_LIMIT=6000000 \
  node evidence/c-89/index.mjs "$BUILD/dist" "$PNPM_COPY" cold
```

For attribution, apply `profile.mjs` with `--helpers` to a fresh copy
of the instrumented resolver and run both `C87_FIND_LIMIT=1000000` and
`C87_FIND_LIMIT=6000000`. This records the active and returned helper
lookup calls at each cutoff.
