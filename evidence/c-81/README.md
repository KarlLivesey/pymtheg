# C-81: retained library offers and resolver inputs

Diagnosis base: `3e4067df`. Real input: ripgrep
`178cc027e283fd965cb72d0a7395b219eada170c`, from the fixed manifest.
All execution used the pinned server, ordinary heap and unchanged corpus.
Original manager inputs were copied, never edited.

`root-results.json` records a successful real cold/cached-warm pair:
38,546 links in each, 13,295 library answers in each, and 16 changed
`None` value references. Every change is `core/option::Option::None`
(toolchain declaring path) to `std/option::Option::None` (declared builtin).
All 16 source-only control sites are unresolved with
`local-pattern-binding-unverified`. Their parsed and stored analysis inputs
retain `blocked: true`; their cold/warm analyzed records are identical.

The divergence is after analysis. The indexer skips `replaceFile` when
analysis is unchanged. Its resolver reads settled `graph_links`, whereas
analysis reads `graph_files`. Cold publication removes `blocked` using the
library offer's `clears` list. Warm source resolution therefore sees no
blocker and proves the standard prelude target. Genuine source precedence
then keeps that target; settlement records `library:kept-other-key` and
removes the offer. The join and the offer in analysis did not disappear.

A direct join control against the original real SCIP found identical fresh
and stored joins: 285 `None` sites, 280 library offers, and identical total
join counters. A frozen-SCIP parser/indexer/store replay also reproduces
exactly the same 16 changes. A first root attempt without the original
Cargo dependency cache was stale/partial and is not counted as the real
cold/warm control; the successful pair copied the original Cargo cache.

`minimal.mjs` isolates `match x { None => None, Some(v) => Some(v) }`.
`minimal-results.json` records three unchanged indexes for each control:

| Control | First | Second | Third |
| --- | --- | --- | --- |
| Source-only | unresolved | unresolved | unresolved |
| Ordinary library offer | core | std | std |
| Diagnostic forced file write | core | core | core |
| Diagnostic resolver route-off restoration | core | core | core |

The fixture captures resolver inputs, showing `blocked` before the cold
resolve and its absence before the ordinary warm resolve. The forced write
is a diagnostic only. The safe ownership boundary is Rust resolver input
restoration for retained library offers and an unchanged-write lifecycle
regression. SCIP joining, generic indexer writes, publication and scoring
need no change. A production fix must also preserve source-only precedence,
route-off behavior and unsupported/opaque gates.

The scripts take external scratch paths as arguments. Full raw records and
machine-specific reports stay outside Git. `replay.mjs` runs the real root
route, `join-probe.mjs` compares fresh/stored joins, `phase-probe.mjs` freezes
the copied SCIP, and `summarize.mjs` emits bounded corpus-relative evidence.
