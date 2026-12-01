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
