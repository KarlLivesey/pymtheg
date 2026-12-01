# C-93 — Rust provider inventory and contextual memo

This page records the implementation before the depth-accounting
review correction. The correction has its own regression, equality
check and exact Arrow receipts. [Review correction](review-depth/README.md)

The production code was built from `b1909323` on main `7b912a37`.
It applies the C-90 inventory only inside the standard-provenance and
opacity passes, retains 16 variants per contextual memo key, and
keeps the Rust module version. The C-89 early memo experiment is
separate. The compiler route, its trust checks, and the exporter
were unmodified.

## Controls

The focused tests check a standard macro in a recursive glob,
a reachable alias to a checkout macro, an unresolved import and a
warm edit and restoration. A separate memo unit checks all 16
variants, insertion-order eviction, ancestor presence and absence,
both import-suffix guards, the depth limit, and clearing.

The pinned core build, format check, two focused tests and all 200
seeded edit/order comparisons passed. A targeted run passed 24
toolchain cases covering trust, exact matching, source-only precedence,
route-off, source-first refresh and invalid or partial inputs. An initial
grouped command ended with exit 143 after the fuzz test completed. Its
focused test initially expected a missing glob alias to change the
argument call. The focused rerun checks the existing unresolved import
and leaves the separate argument-lookup policy intact.

The uninstrumented main and production candidate compiled separately
on the pinned dev server. The row comparison checks every stored column
including raw link bodies, checkout candidates and library provenance.
All 44 comparisons for the 22 C-90 fixtures matched. Every fixture
also matched across normal and reversed decisions. The fixture sources
include cross-crate re-exports, an alias with only a possible spelling,
semantic and namespace-unverified macro exports, a failed input,
edition and placement alternatives, the original standard-macro guards
and named or wildcard expansion rebinds.

The exact ripgrep commit `178cc027e283fd965cb72d0a7395b219eada170c`
completed in both builds using the same project identifier and
independent stores.

| Table | Equal rows |
| --- | ---: |
| Files | 102 |
| Symbols | 4,392 |
| Context files | 14 |
| Links | 39,819 |
| Checkout candidates | 24 |
| Library targets | 8,159 |
| Parse failures | 0 |

[Equality receipt](equality.json)

## Arrow setup

The stock benchmark used commit
`5e2595eac90f715c07ea602e46b1ae21b40b8891` from the 120-pin manifest.
Each mode uses a fresh checkout, the default Node heap and the
60-minute per-repository budget covering preparation, cold index,
warm index and queries. The offline mode uses the real pinned Rust
1.98.1 toolchain and a fresh trust answer. The benchmark and export
operate on independent copies for the two modes.

The standalone metadata preparation first exited 101 because the
copied crate index lacked locked `jiff` 1.0.3. A locked prefetch in
the implementation's own Cargo cache made a subsequent locked
offline metadata probe complete with 437 packages and 28 workspace
members. The original lockfile matched the pin afterwards. That
prefetch happened before the measured offline command. The production
Rust route uses its normal offline overlay over the prepared cache.

The unchanged-index fast path in the graph command requires all
toolchains to be off. A trusted explicit warm index can load the SCIP
cache and still run full Rust analysis. The ordinary benchmark shares
one wall limit between these cold and warm commands.
[Command](../../src/graph/commands.ts)
[Rust analysis](../../src/graph/languages/rust/index.ts)

## Arrow source-only replay

The ordinary cold index completed in 1,501.995 seconds with a peak RSS
of 4,641,164 KiB. The warm index completed in 1.374 seconds with 761
files unchanged. Both returned `ok` and identical counts with zero
failed files. The production refresh exporter counted 173,319 Level 2
Rust links of 511,934, including 4,401 assumption-backed links. These
counts match C-91. [Source-only receipt](source-only.json)

## Arrow trusted offline replay

The ordinary attempt completed in 3,317.656 seconds within the
3,600-second limit. Cold took 2,012.530 seconds and peaked at
5,919,844 KiB RSS. Warm took 1,295.961 seconds and peaked at
5,668,576 KiB RSS. Both phases returned `ok` and used the
compiler route. Warm reused the verified SCIP artifact and
reported all 761 files unchanged. The reported counts matched
cold, and there were zero failed files.

The production exporter found **371,120 of 511,934 Rust links
at Level 2**, 197,801 more than source-only. The offline total
includes 164,602 `seen` decisions and 4,401 assumption-backed
links. Excluding `seen` leaves 206,518 Level 2 links.
The target audit preserved all 173,319 prior definite targets,
matching stored source sites and checkout declaration keys or
library identities. It found zero additional library-module
credits. The result reconciles with C-91's offline receipt in
`54ed9abe`, including 111,772 upgrades, 81,285 confirmations
and 54 compiler disagreements. The timings and artifact digest
are from the implementation run.
[Offline and target-audit receipt](offline.json)

## Reproduction

Use the pinned dev server with the dependencies installed in the
implementation mirror. Prepare a clean copy of the exact ripgrep
pin and an independent compiled reference using the source, package
manifest, TypeScript configuration and real grammar directory from
`7b912a37`. Run the commands from the implementation tree. The
coverage exporter checks the finished warm graph against the CLI
counts and applies the existing Level 2 and selection-label rules.
Keep the full CLI and exporter output in scratch.

```sh
unset NODE_OPTIONS
npm run build:core
npm run format:check
node --test test/graph-rust-provider-memo.test.mjs \
  test/graph-rust-fuzz-order.test.mjs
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

For an independent retry, use a new numeric second argument to
`arrow.sh` and retain the previous results. Each invocation runs the
production refresh export on its own benchmark result.
