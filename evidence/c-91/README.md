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

## Memo retention controls

Bypassing the identified lookup let five more impl-owner lookups
return before another `Default` lookup with the same fingerprint reached the higher cutoff. The
bypass was an attribution experiment. Its assumed lookup result supplies
no graph evidence.

Holding eight context-checked entries per key or retaining the four most
recently used entries still left the original query pending at one million
entries. Holding 16 entries under the existing eviction order returned
all 9,004 impl-owner lookups. The identified `Default` lookup completed
after 355,795 entries. At the 15-million-entry cutoff this variant had
completed 758,948 lookup roots in link decisions. It still did not finish
the bounded analysis replay.

The two C-90 passes kept their answer digests in both memo widths. The
22 C-90 fixtures each ran four complete persisted comparisons per width
under both decision orders and both early-memo modes. All stored-row
counts and per-fixture digests matched across widths. These are fixture
comparisons and bounded Arrow runs.
[Memo receipts](memo.json)

The exact ripgrep pin completed source-only on main and on the combined
scratch build. With the same project identity and independent stores, all
rows matched across files, symbols, contexts, links, checkout candidates,
library targets and parse-failure tables. This includes all 39,819 links.

All bounded replays stopped at their recorded operation limits.
A preliminary capture setup failed before indexing
because the diagnostic mirror lacked the test helper's dependencies. The
reported run reused the pinned build's dependencies and captured the
verified checkout successfully.
[Structured receipt](arrow.json) · [C-90 experiment](../c-90/README.md)

## Source-only Arrow replay

The ordinary fixed-pin cold and warm commands completed with the
combined scratch build, using C-90's two-pass check and 16 stored memo
entries per key. The cold command returned `ok` in 1,706 seconds at a
peak RSS of 4,685,920 KiB. The warm command returned `ok` in 1.34 seconds,
with all 761 files unchanged. Both commands had the same reported counts
and zero failed files. The production exporter reconciled the warm graph
and found 173,319 Level 2 Rust links of 511,934, including 4,401 marked
with assumptions and zero additional library-module credits.

The first command setup used a grammar-directory symlink, which the
local-build digest reader refused before starting the pin. The completed
run used a copied grammar directory. Its release digest is recorded
with the source-only result.
[Source-only replay receipt](source-only.json)

## Trusted offline Arrow replay

The same scratch build completed the trusted offline route on the
same pin in 3,502 seconds within the sweep's 60-minute attempt. It
used an isolated copy of prepared Cargo inputs. Cold took 2,132
seconds and warm took 1,362 seconds. Both reported `ok` and `used`
with zero failed files. Warm reused the verified SCIP bytes, kept all
761 files unchanged and reported counts identical to cold.

The production export identified **371,120 of 511,934 Rust links at
Level 2**, a gain of 197,801 between the same-build source-only and
offline runs. The score includes 164,602 decisions marked `seen`, 4,401
assumption-backed links and zero additional library-module credits.
The target audit matched all 173,319 prior definite targets using
source coordinates and the declaring file and key, or the stored
library identity. The cold and warm readouts each report 54 compiler
disagreements.
[Offline and target-audit receipt](offline.json)

These are scratch-build results for one pin. The C-93 implementation
has its own pinned acceptance runs.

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

For the single-lookup sensitivity run, apply `--bypass` to a fresh probe
and use the 6,000,000-entry limit. For the memo runs, apply `--site` and
then run `node evidence/c-91/memo.mjs "$PROBE/dist/graph/languages/rust/lookup-memo.js" MODE`
with `MODE` equal to `8`, `16` or `recent`. Use a fresh probe for each
mode. The fixture comparison runs `evidence/c-90/fixtures.mjs` with
`C90_RANGE=two-passes` and a separate empty fixture directory per build.
The ripgrep control runs `evidence/c-89/compare.mjs` with compiled main,
the probe build and an untouched exact checkout. Set `C90_MODE=negative`
and `C90_RANGE=two-passes` for that comparison.

Run the same build and fixed Arrow manifest through the ordinary sweep
runner in separate source-only and `--rust-toolchain` scratch directories.
Use the default heap, the 60-minute limit and a private prepared Cargo
home for the offline mode. Export each mode with the production refresh
exporter and name its raw and exported receipts `raw.json` and
`export.json`. Run `node evidence/c-91/compare-targets.mjs "$BARE" "$OFFLINE"`
with those two directories.
