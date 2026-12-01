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

## Captured provider absence during helper stabilization

The captured macro provider inventory contained no entry for `serde`
and no macro-accepted crate units. A scratch experiment checked that
inventory before the ordinary macro lookup during helper stabilization.
The owner and scope walk, explicit macro-use checks and later resolution
still ran. The probe used the same six-million-entry cutoff.

Helper stabilization finished in 15 resolver entries, compared with
5,425,757 before the earlier cutoff. The trace recorded 603 helper
returns and 1,391 skipped lookups, 1,032 of them for `serde`. Standard
provenance and opacity counts matched the reference. At cutoff,
post-export resolution had used 5,425,742 resolver entries.

The experiment exited 2 with an incomplete index. It establishes that
the helper stage can be cleared on this input. Complete graph equality
and a finished pnpm run remain to be verified.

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

For the helper absence experiment, apply `helper-absence.mjs` after
`profile.mjs --helpers`, then use the six-million-entry operation limit.
[Scratch probe](helper-absence.mjs)

## Post-export cutoff

The bounded helper-absence experiment was repeated with a trace of the
post-export lookup roots. The first 268 presence roots completed in
275 resolver entries. Root 269 was an unqualified `serde` macro lookup
from `pnpm/crates/deps-restorer/src/lib.rs`. That single root consumed
5,425,467 resolver entries and 5,017,336 glob-base attempts before the
shared six-million-entry limit. The index remained incomplete.
`profile.mjs --helpers` records the active post-export root at cutoff.
[Post-export receipt](post-export.json)

Allowing the same guarded absence check during symbol presence cleared
that stage in a new scratch copy. It skipped 707 additional helper
lookups. The budget then stopped at impl-owner root 235, a type lookup
for `ResolutionObserver` in `pnpm/crates/cli/src/cli_args/audit/remediation.rs`.
That root took 5,425,372 resolver entries and 5,009,926 glob-base
attempts. This name has a captured trait declaration and a written
`super` import. This lookup requires a different proof. The
experiment also returned an incomplete graph.

Run `helper-absence.mjs RESOLVER --presence` in a fresh instrumented
copy to allow the check in the additional phase. Use the same
six-million-entry limit for both modes.

The production sweep also tried the first scratch variant, with
provider absence during helper stabilization, on the installed pin at
the default heap. Dependency preparation succeeded. Rust analysis
reached the 60-minute cold limit at 0 of 5,172 files. The attempt
supplied no coverage score.
[Installed sweep receipt](../coverage-120/pnpm-main-replay.json)

A matched follow-up applied C-93's measured-depth correction in both
scratch copies and compared 16 and 64 retained contextual variants.
At 64, contextual hits rose from 513,391 to 774,761, and active-cycle
returns fell from 4,594,446 to 4,321,845. Both copies reached the same
operation limit on the same `ResolutionObserver` root after 234
completed impl-owner lookups.
