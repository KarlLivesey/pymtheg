# PR 98 — Contextual lookup depth correction

The production correction is `378fce21` on the reviewed head
`3d39778e`. The memo records the maximum height measured by
`find` on the contextual trace before either the stack-sensitive
complete branch or the incomplete branch absorbs and stores the
trace. Complete children and complete memo hits can increase this
height without adding a contextual child. Both branches now retain
that contribution. The depth limit, cycle checks, context matching,
promotion and eviction stay as before. The provider check and the
Rust module version are untouched.

## Deterministic regression

A real source index follows a conditional re-export through 127
public module segments to a complete lookup of `Leaf`. The parent
`Pivot` remains incomplete because of the conditional import. Two
bare imports at the same scope let the second reuse the recorded
entry. A following `crate::Pivot` import adds one frame without
changing the memo state for `Pivot`. The test observes production
memo calls and forwards them unchanged. Its same-key and cache
generation checks distinguish depth refusal from a cache clear.
The source contains no import cycle.

| Build and control | Result |
| --- | --- |
| Reviewed `3d39778e` | Failed with the observed trace depth `0` versus `128` |
| Corrected, shallow | Reused the incomplete entry with `Leaf` and height `128` |
| Corrected, one extra frame | Refused the entry and exercised the production depth cut |
| Existing over-depth path control | Kept its explicit `import-lookup-depth-unverified` reason |

An initial fixture using a chain of re-exports hit its 90-second
diagnostic guard. The retained regression uses a nested module path
and asserts the resolver's recorded depth and decisions.

## Row equality and targeted checks

All 44 stored-row comparisons for the 22 fixtures matched main
in both decision orders. Their digests also match the earlier C-93
fixture receipt. The exact ripgrep comparison matched every row,
including 39,819 links, 24 candidates and 8,159 library targets.
The core build, format check, three focused tests, existing depth
control, 200 seeded edit/order comparisons and 24 targeted
toolchain tests passed.
[Row equality](equality.json)
[Seeded comparisons](fuzz.json)

The comparison and benchmarks use the pinned server via the configured
route. The metadata preflight for the fixed Arrow lockfile resolved
437 packages and 28 workspace members after preparation in an
isolated Cargo cache. The original lockfile matched the pin.

## Exact Arrow replays

The fixed Arrow commit is `5e2595eac90f715c07ea602e46b1ae21b40b8891`.
The ordinary runner used Node 24.21.0's default heap and the
3,600-second per-attempt limit. The source-only cold command took
1,506.824 seconds at 4,822,632 KiB peak RSS. Warm took 1.178 seconds
and reported 761 unchanged files. Both completed with identical
reported counts and zero failed files. The production exporter
reproduced 173,319 of 511,934 Rust links at Level 2.
[Source-only receipt](source-only.json)

The trusted offline attempt finished in 3,270.692 seconds. Cold
took 2,031.526 seconds at 5,941,212 KiB peak RSS and warm took
1,229.976 seconds at 5,449,800 KiB. Both finished `ok` and `used`
with zero failed files and identical reported counts. Warm reused
the verified SCIP and kept all 761 files unchanged.

The export counted 371,120 of 511,934 Rust links at Level 2, with
164,602 marked `seen` and 4,401 assumption-backed links. The
target audit preserved all 173,319 prior definite targets. The
coverage and route readouts match the reviewed build, including
111,772 upgrades, 81,285 confirmations and 54 disagreements. The
timings, peak RSS and SCIP digest come from the corrected run.
[Offline receipt and target audit](offline.json)

## Reproduction

Build the candidate and separate copies of main `7b912a37` and the
reviewed head `3d39778e` on the pinned server. Copy the corrected
test into the reviewed build's test directory and run it there to
observe the failure. Use a fresh ripgrep checkout at
`178cc027e283fd965cb72d0a7395b219eada170c`. Keep the full output,
the Cargo cache and the graph stores in owned scratch.

```sh
unset NODE_OPTIONS
npm run build:core
npm run format:check
node --test --test-name-pattern='contextual imports record' \
  "$REVIEWED/test/graph-rust-provider-memo.test.mjs"
node --test test/graph-rust-provider-memo.test.mjs \
  test/graph-rust-fuzz-order.test.mjs
node --test --test-name-pattern='existing import depth boundary' \
  test/graph-rust-finishing.test.mjs
node --test --test-name-pattern='settings:|malformed protobuf|gates:|kept source-only|policy:|route off|source-first:|external Cargo config|fatal.*diagnos' \
  test/graph-rust-toolchain.test.mjs

node evidence/c-93/compare.mjs "$REFERENCE/dist" dist \
  "$PYM_SCRATCH/compare" "$RIPGREP_COPY" >"$PYM_SCRATCH/compare.json"
sh evidence/c-93/arrow.sh source
CARGO_HOME="$OWN_PREPARED_CARGO_HOME" CARGO_NET_OFFLINE=true \
  sh evidence/c-93/arrow.sh offline
node evidence/c-93/compare-targets.mjs \
  "$PYM_SCRATCH/arrow-source-1" "$PYM_SCRATCH/arrow-offline-1"
```
