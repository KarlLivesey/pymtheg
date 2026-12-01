# Bevy’s cold Rust analysis limit

The prior exact [Bevy run](../coverage-120/c98-bevy-tikv.json) reached its
60-minute cold wall while the Rust analysis still reported 0 of 2,039 files.
This diagnostic captured one production source-only worker request at Bevy
`ce95f3ce555058954f0f2c031ab3fbe117971010` using C-96 at `ba2fb873`.
The copied Rust parser, index and resolver matched the
[C-96 build receipt](https://github.com/KarlLivesey/pymtheg/blob/ba2fb8734036ef907a598f2764b027331e225ee4/evidence/c-96-product/build.json).

Both replays used the same 210,962,265 bytes on Node 24.21.0 at its default heap.
The request contains 2,039 Rust files, 104 Cargo context records and 584,214
parsed links. [Lookup receipts](receipts.json)

| Resolver stage            | Entries at 3 million | Entries at 10 million | Completed outer lookups at 10 million |
| ------------------------- | -------------------: | --------------------: | ------------------------------------: |
| Standard macro provenance |            3,000,000 |             5,888,714 |                                10,798 |
| Opacity accumulation      |                    0 |               310,528 |                                 7,704 |
| Helper stabilization      |                    0 |             3,800,758 |                                 1,984 |

At three million, the active outer lookup was `warn` in
`crates/bevy_sprite/src/picking_backend.rs`. Its next recursive lookup was
`bevy_ecs::prelude` in the type namespace with nine active ancestors.
Five prelude keys from `crates/bevy_dev_tools/src/picking_debug.rs` each ran
109,600 times under at least two different ancestor sets.

At ten million, the resolver had finished the first two passes. It was
evaluating a root-scope `reflect` macro lookup from `crates/bevy_reflect/src/lib.rs`.
Its next request was the type name `info` with 14 active ancestors.
A preceding `reflect` lookup in the `impls` scope completed with no symbols.
The type name `error` in the active file's `impls` placement ran 229,800
times. The receipt gives it two distinct ancestor sets.

The observer records the resolver's existing structural guard and the set
the lookup received from its active ancestors. At least 734 of 2,296 tracked
guards had more than one ancestor set during helper stabilization. The
standard provenance pass exceeded the observer's 4,096-key capacity. Its
leader counts apply to recorded keys. The counters measure calls and
returning outer lookups in the captured prefix. They do not establish
which lookup caused the earlier wall limit or what the full graph would score.

The control fixture completed and its full analysis result matched the
uninstrumented build. Repeating the three-million-entry replay produced a
byte-identical receipt. Both Bevy replays stopped exactly at their operation
limits, before captured exports and final link decisions. Neither published
graph rows or a score. The first capture setup lacked the mirrored Node
dependencies and stopped before parsing. The retry used the same verified
checkout and linked the build's dependencies.

## Why the helper memo repeats work

A second observer counted complete hits, trace hits, cycle returns and memo
operations. The ten-million-entry run matched the original request, digest
of completed outer lookups and blocked stack. The small control still
matched the uninstrumented output.

| Helper stabilization lookup or cache event    |     Count |
| --------------------------------------------- | --------: |
| Active-cycle returns                          | 3,113,884 |
| Contextual memo hits                          |   359,510 |
| Actual lookup-path evaluations                |   240,107 |
| Memo reads without a retained key             |     6,196 |
| Memo reads with a key but no matching variant |   233,911 |
| Trace stores                                  |   238,443 |
| Per-key variant evictions                     |   232,104 |
| Whole-key evictions                           |         0 |

C-96 keeps 16 contextual variants for each key. Most stores in this prefix
displaced an existing variant. The trace matcher rejected 5,091,532 tried
variants on a required ancestor and 1,345,227 on an excluded ancestor.
Each attempt can check several variants, so those numbers exceed the
number of memo reads. The helper prefix had no memo clears, trace write
rejections or depth cuts. The missing variants point to a retention
experiment using the same matcher, depth bound and input.

The follow-up asked all policies to finish helper lookup 1,985 and set a
25-million-entry limit. Stock and the least-recently-used policy both
stopped inside the same root-scope `reflect` lookup at that limit. The
1,984 completed helper lookups and all preceding outer lookups had the
same recorded answer digest. The policy with 64 variants stopped at the
300-second wall guard before it returned a receipt. It remains incomplete.

| Policy                           | Helper entries | Actual lookup-path evaluations | Contextual memo hits | Variant evictions |
| -------------------------------- | -------------: | -----------------------------: | -------------------: | ----------------: |
| 16 variants, insertion order     |     18,800,758 |                      1,163,036 |            1,764,235 |         1,155,015 |
| 16 variants, least recently used |     18,800,758 |                      1,164,181 |            1,525,043 |         1,156,178 |

Neither change established that the active lookup would finish. Production
retains its current memo policy. [Memo receipts](memo-receipts.json)

## The provider behind the expensive lookup

The provider observer stopped at the entry to helper lookup 1,985 after
6,257,553 total lookups. Its digest includes the same completed outer
lookups as the two runs that stopped inside `reflect`.

The live provider inventory includes `reflect` solely because
`crates/bevy_internal/src/lib.rs` explicitly re-exports the dependency
as `reflect`. The resolver found no matching table, associated or textual
macro entry. The alias has one verified owner in `bevy_internal`. The active
placement is `bevy_reflect`. Its captured dependency closure includes seven
Rust roots, including conditional edges, and excludes that alias owner.
The closure reports no unknown dependency graph. This qualifies the
case for testing a crate-scoped inventory. A production proof still needs
to cover all ways a provider can become visible, including shared source
placements and uncertain imports.

## Scoped alias prototype

The scratch prototype applies inside the existing derive-helper provider
check. It keeps the global check for table, associated and textual macro
providers. For a name supplied only by explicit aliases, it follows captured
Cargo edges, including conditional dependencies, and roots reachable
through shared file or module placements. An unclear graph or placement
retains the full lookup.

Six controls compare complete file, symbol and link snapshots with
stock. The disjoint alias yields three skips. Reachable aliases,
conditional dependencies, shared modules, an unknown dependency graph
and a captured macro declaration retain the lookup. The observer and
filter each passed 128 existing derive-helper and macro-use comparisons.

On Bevy, the prototype skipped 1,940 of 2,081 checked helper lookups.
It reached the 16-million-entry limit inside `type_name` from the
`bevy_reflect` tests module. All 17 captured explicit aliases named
`type_name` point to `core::any::type_name` or `std::any::type_name`.
One is a private, feature-gated import in a reachable dependency,
`bevy_utils/src/debug_info.rs`. Its spelling alone cannot prove its
namespace or visibility. A future proof needs to account for path
binding, alias forwarding and macro expansion. Bevy remains unscored.
[Scoped prototype receipts](scoped-receipts.json)

A second diagnostic used the resolver's existing visibility check to
exclude a private alias in a foreign crate. It retained same-crate and
public providers. Eleven stock-versus-candidate snapshots matched in
each of observer and filter mode, including private foreign, crate-only,
conditional private, local private and publicly forwarded aliases.
Pinned rustc 1.98.1 confirmed that a foreign glob omits the private
`core::any::type_name` import and that an explicit import or public
forwarding of that private alias fails. A public proc-macro alias still
works through a glob. Additional controls show a local module can shadow
relative `core` and that expansion can introduce a macro called
`type_name` alongside the standard function in the value namespace.

On the fixed Bevy request, the second diagnostic still stopped at 16
million lookup entries under `type_name` in the tests module. It again
skipped 1,940 of 2,081. Fifteen decisions moved from reachable aliases
to unclear alias placement. The exact pinned `bevy_utils` compile was
attempted offline and stopped before compilation because the workspace
cache lacked `dioxus-devtools`. These observations supply no Bevy score.

The exact `tests::reflect_type_path` lookup has seven reachable crate
roots. The `bevy_utils` import was placed and private to that dependency.
Two other aliases had no known owner. Both are in `bevy_render` diagnostic
files below `src/diagnostic/mod.rs`. The captured parent module declares
both files, but the crate root `crates/bevy_render/src/lib.rs` failed at
line 421, where `#[cfg(feature = "tracing-tracy")]` decorates a tuple
element. The failed root emitted no module declarations and the two
aliases therefore retain the conservative lookup.

Pinned rustc 1.98.1 compiled and ran a reduced tuple-element control
with the feature both enabled and disabled. The shipped graph parser
failed the reduced control and the fixed crate root. Removing only that
attribute from a diagnostic copy made the crate root parse cleanly with
90 symbols, 556 links and the `diagnostic` module declaration. A tuple
without the attribute also parsed in the reduced graph control. The
source deletion is only a diagnostic control. Any candidate grammar
must retain the attribute with its element and test whether graph facts
respect its condition. [Tuple parsing receipt](tuple-attribute-receipt.json)

The initial compiler-text patch failed before replay because a line did
not match the emitted code. Controls against that unpatched copy are excluded.

## Reproduce

Use a pinned dev-server mirror and a fresh scratch directory. Set
`C96_BUILD` to the C-96 build directory with its locked dependencies.
The capture script checks its inputs and fetches Bevy's fixed commit into
scratch. Keep the binary request and raw replay output outside Git.

```sh
bash evidence/c-107/capture.sh "$C96_BUILD"
node evidence/c-107/instrument.mjs \
  "$PYM_SCRATCH/replay/dist/graph/languages/rust/resolve.js"
unset NODE_OPTIONS
for limit in 3000000 10000000; do
  C107_FIND_LIMIT="$limit" timeout --signal=INT --kill-after=30 300 \
    node evidence/c-107/replay.mjs "$PYM_SCRATCH/replay/dist" \
    "$PYM_SCRATCH/bevy-analysis.v8" > "$PYM_SCRATCH/bevy-$limit.json"
done
```

For memo profiling, apply `memo-profile.mjs` to the same copied Rust build
after `instrument.mjs`. Leave the operation limit at ten million to compare
with the original observer. For the three-policy experiment give each
replay a separate output and set these values on that command.

```sh
C107_MEMO_POLICY=stock C107_HELPER_PREFIX=1985 C107_FIND_LIMIT=25000000 \
  timeout --signal=INT --kill-after=30 300 \
  node evidence/c-107/replay.mjs "$PYM_SCRATCH/replay/dist" \
  "$PYM_SCRATCH/bevy-analysis.v8"
```

Use `lru` and `wide` for the other policies. The exit code from a wall guard
and the prefix reported by a completed diagnostic describe different limits.
With `C107_REFLECT_PROBE=1` and the ten-million-entry limit, the observer
records the provider inventory and stops at the selected lookup entry.

Apply `scoped-providers.mjs` to a fresh copied resolver after the two
observers. Run `scope-controls.mjs` with the stock build, the copied build
and a fresh scratch directory in each of `verify` and `filter` mode.
For the Bevy replay set `C107_SCOPED_MODE=filter` and
`C107_FIND_LIMIT=16000000`.
