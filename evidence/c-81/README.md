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

## Implementation scope

The implementation is stacked on exact C-77 head
`7d471543f2cd3951561edb4232c637be2792e946`. A new lifecycle regression fails
on that base at its exact warm full-row equality assertion; the genuine
source-only target and opaque-expansion controls pass on the same base.
See `base-test-failure.txt` (machine paths replaced with a generic marker).

Rust's resolve phase restores only missing `OPEN_DATA` fields from an
existing retained library offer's `routeOff`, after publication has removed
its `clears` list. Current fields win; fresh offers, absent offers and
unsupported routes retain their inputs. Only the transient resolver input
changes. Settled graph publication and generic unchanged-write elision stay
as before. Module version 55 refreshes already-diverged graphs.

The focused lifecycle test uses the production parser, analysis, resolver,
SQLite store and index coordinator; only the toolchain answer is controlled.
It checks two warm full-row comparisons without a file write, publication,
turning the route off, source-only checkout/library precedence, and opaque
expansions. `audit.mjs` checks every real pin row against the exact C-77 cold
baseline, then demands byte-identical candidate cold/warm rows.

## Exact C-77 pin audit

`audit-results.json` records the before/after replay of the same fixed
ripgrep checkout. Both C-77 runs are `used`; its warm route is cached and
changes 16 targets. Both candidate runs are `used`, reuse verified raw SCIP,
and report the same 13,295 library answers, 4,544 upgrades and 13,522
confirmations. All 38,546 candidate cold/warm rows are byte-identical,
including evidence, ordering and stored data.

The recreated cold databases have different project IDs. For the
cross-build comparison, the audit requires unique identical source sites
and identical full declaration facts. It builds a bijection using source
owners and declaration `contains` links, never reference targets. Every
graph identity must be mapped. After remapping IDs and sorting ID-based
candidate sets, all 38,546 baseline/candidate cold rows match: 42,938 mapped
identities and 127,461 checked references. The canonical hashes are equal.
An initial raw cross-database ID comparison was invalid and its assertion
formatting was stopped; it supplied no semantic result. The retained audit
uses bounded count assertions and the explicit identity checks above.

Implementation source and regression tests are committed at `5400d54a`.
The default server V8 heap limit was 4,496,293,888 bytes, with no heap
size override. The audit does not broaden any scoring or toolchain gate.

Before submission, merged main `e9747455` was incorporated while retaining
exact tested C-77 commit `7d471543` in ancestry. That merge changes no Rust
product source, focused Rust test, compiler configuration or dependency
lockfile relative to the tested C-81 implementation.

Final pinned validation (`validation.json`): core compilation and formatting
passed; the focused Rust library/cache/toolchain/selected-manifest suite
passed 136/136, and C-77's local-toolchain suite passed 2/2. No tests failed,
cancelled or skipped. The three new C-81 tests also passed in their narrow
run; they are included in the 136-test suite. No full-package rerun was
needed for the main incorporation because all Rust/build inputs were
identical to those already tested.
