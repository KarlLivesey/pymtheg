# C-91 · Arrow impl-owner lookup profile

The fixed Arrow pin still reaches a recursive lookup after the two C-90
standard-macro checks. The incomplete lookup is the `Default` trait in an
impl in `parquet/src/compression.rs`. The lookup runs while the resolver
builds its impl-owner map, before link decisions.

The pinned Node 24.21.0 run used the default heap, the Rust resolver on
main `7b912a37` and the fixed manifest pin `5e2595eac90f715c07ea602e46b1ae21b40b8891`.
A fresh production worker capture contained 760 Rust files, 33 context
files and 504,980 parsed links. The two C-90 passes completed with their
previous operation counts of 324,303 and 12,088 lookup entries.

| Total lookup cutoff | Completed impl-owner lookups | Entries in pending `Default` lookup | Glob bases in that lookup |
| --- | ---: | ---: | ---: |
| 1,000,000 | 7,120 | 429,918 | 429,912 |
| 6,000,000 | 7,120 | 5,429,918 | 5,429,912 |

Both cutoffs stopped at the same lookup fingerprint with the same captured
request. A third replay reproduced the lower cutoff and recorded the
caller and file. The capture contains one `Default` enum variant in
`arrow-cast/src/display.rs` and one explicit alias for
`std::default::Default` in `parquet/tests/arrow_reader/statistics.rs`.
The variant is outside the resolver's type namespace. The explicit alias
still defeats a global spelling-absence test. Checking whether that alias
can enter the library lookup requires a separate proof over crate roots,
module placement and aliases, with controls for reachable re-exports.

A fourth replay read the production resolver's captured indexes at the
same entry. The lookup starts in `parquet/src/lib.rs`, with library lookup
off, and sees 21 crate roots through the captured dependency graph. The
alias is attached only to `parquet/tests/arrow_reader/mod.rs`, outside
that dependency set. The type and associated-name indexes contain zero
`Default` entries accepted in this namespace, and no captured dependency
edge is named `Default`. This is a dependency-set observation. A
shortcut also needs to account for the resolver's module-placement
fallbacks and prove that omitting the lookup does not change later work.

These are operation cutoffs. Neither replay completed Arrow analysis or
wrote a scored graph. A preliminary capture setup failed before indexing
because the diagnostic mirror lacked the test helper's dependencies. The
reported run reused the pinned build's dependencies and captured the
verified checkout successfully.
[Structured receipt](arrow.json) · [C-90 experiment](../c-90/README.md)

## Reproduction

Prepare a fresh Arrow worker capture using the instructions in C-90. For
each mode, copy the same compiled resolver to a fresh scratch
`probe/dist/graph/languages/rust/resolve.js`, then apply the three probes
in order.

```sh
unset NODE_OPTIONS
resolver="$PROBE/dist/graph/languages/rust/resolve.js"
node evidence/c-87/instrument.mjs "$resolver"
node evidence/c-90/instrument.mjs "$resolver"
node evidence/c-91/profile.mjs "$resolver"
for count in 1000000 6000000; do
  C90_MODE=negative C90_RANGE=two-passes C87_FIND_LIMIT=$count \
    node evidence/c-87/replay.mjs "$PROBE/dist" "$CAPTURE" >"$RESULTS/at-$count.json"
done
```

Add `--site` to the last instrumentation command on a fresh probe and
repeat the 1,000,000-entry run to record the caller and source file.
Use `--inventory` instead and a 700,000-entry limit to record the
captured name and dependency indexes at that entry.
