# C-96 — pnpm's lexical glob cycle

The first recursive glob base is a **written local module whose
presence is unproved**. The package-manager crate's guarded
`register_tool` attribute is carried as opacity on the crate place.
That makes the explicit module binding incomplete and sends lookup
through the fallback globs.

The evidence worktree starts at `26eecd09`. The probe used a
read-only copy of the C-95 seed at the fixed pnpm pin
`ca0618973bc421cbf8a76e30d897ecf43d12029c`. It kept C-95's helper and
presence probe and applied C-93's contextual depth correction to the
scratch resolver. It used the existing 16-variant memo. Compiled
`findUsePath` and `lookupPath` matched the corresponding functions
compiled from main. Both replays used the same fresh source-only Rust
analysis request on pinned Node 24.21.0 at its default heap.
[Trace receipt](pnpm.json)

## Where the lookup recurses

1. Impl-owner root 235 asks for `ResolutionObserver` in the type
   namespace at `pnpm/crates/cli/src/cli_args/audit/remediation.rs`.
   The explicit `super::ResolutionObserver` import reaches
   `audit.rs`. Its named import uses
   `pnpm_package_manager::ResolutionObserver`.
2. The lexical head lookup in `audit.rs` has no direct match or
   visible globs. Cargo dependency fallback reaches the captured
   `pnpm_package_manager` root. That root has a real public
   `resolution_observer::*` re-export of the trait and 22 visible
   globs in this lookup.
3. `inScope` tries the first glob, `add::*`. The base lookup is
   lexical within the package-manager crate. It sees the actual
   `mod add;` declaration. `itemPresence` carries the crate's
   `register_tool` into `conditional`, which reports
   `item-under-opaque-attribute`. `withFallback` records
   `complete: false` and `bound: false`.
4. `withFallback` calls `inScope` again with `fallbackOnly: true`.
   This branch intentionally omits the primary declaration and
   checks the 22 visible globs. Its first base is `add` again.
   The guard cuts that active recursion. The next base,
   `build_resolution_verifiers`, has the same opacity and tries
   the same globs under another ancestor set. The same pattern is
   recorded for `build_snapshot`, `catalog_mode` and
   `dependencies_graph_to_lockfile`.

The crate's written attribute is
`#![cfg_attr(dylint_lib = "perfectionist", register_tool(perfectionist))]`.
The current attribute table has no inert rule for `register_tool`.
The recorded `add` guard is edition 2024, type namespace, baseline
scope mode and library lookup off. It uses the package-manager root
as both place and access scope, with empty cfg conditions and no
extra glob accessors. Its first active-cycle return has the four
import-chain guards, the package-manager trait lookup and its own
`add` guard on the stack. Later returns see more sibling base
guards. The repeated work occurs on the same local guards across
different ancestor sets.
The first base imports have empty suffixes. The repeating guard
matches the same bare type name, and the measured stack stays
below the depth limit.
[Resolver](../../src/graph/languages/rust/resolve.ts)
[Attribute classifier](../../src/graph/languages/rust/parse.ts)
[Package-manager crate root](https://github.com/pnpm/pnpm/blob/ca0618973bc421cbf8a76e30d897ecf43d12029c/pnpm/crates/package-manager/src/lib.rs)

## Deterministic measurements

The bounded runs agreed on the full ordered results for the first
234 impl-owner lookups and stopped in the same pending root.

| Global cutoff | Entries in root 235 | Glob-base attempts in root 235 |
| ---: | ---: | ---: |
| 575,000 | 372 | 363 |
| 1,000,000 | 425,372 | 386,118 |
| 6,000,000, earlier C-95 receipt | 5,425,372 | 5,009,926 |

The one-million-entry replay recorded 346,827 active-cycle returns,
37,722 contextual memo hits, 25,075 complete memo hits, 15,638
completed incomplete evaluations and 64 completed complete
evaluations inside the pending root. Some frames were still active
at cutoff. It saw 182 distinct entry guards, including 53 seen as
glob bases, with at most 50 active guards. The `add` guard alone
was entered 10,831 times, with 10,830 cycle returns. The two
observational replays supply no completed pnpm graph or score.
The C-95 capacity experiment was left as historical evidence.
[Measurements and guard samples](pnpm.json)

## Blocker to eliding the fallback

An exact written `mod` match still needs a presence proof before
the resolver can omit fallback. In a pinned compiler control, a
conditionally available local module and a competing glob route
select different statements under the two configurations, as
verified by distinct return types. The source graph keeps both
calls unresolved. A separate control shows that forcing a bare
glob base to the Cargo dependency can change a resolved local
target, or turn a compiler E0659 ambiguity into a dependency
target. The five controls reproduced their stored file, context,
symbol and link snapshots in both decision orders.

For the traced pnpm route, removing this fallback would require
evidence that the effective crate attribute preserves the candidate
module binding, or a proof that the fallback preserves every
candidate and uncertainty for the same guard context. The trace
provides neither. It locates the opacity gate without assigning a
semantic effect to the attribute or modifying resolver decisions.
[Compiler and source-graph controls](controls.json)

## Reproduction

On the pinned server, copy the retained C-95 compiled build,
dependencies and tracked checkout to fresh owned scratch. Exclude
the retained graph state and use an isolated configuration. In
the copy of `resolve.js`, apply the measured-depth line from
`26eecd09` immediately after the call restores the parent's
`deepestLookup`. Use main's existing grammar and a separate
compiled main for the fixtures. The initial capture command failed
before indexing because the test helper could not resolve a package.
The successful run used the dependencies copied with the seed.

Use C-87's capture and replay scripts from the evidence history to
capture one production analysis worker request. Save the raw
request and replay logs in scratch. `CAPTURE_BUILD` and
`TRACE_BUILD` are independent copies. `TRACE_BUILD` starts with
both C-95 absence probes active and no C-96 instrumentation.

```sh
unset NODE_OPTIONS
node evidence/c-87/capture-worker.mjs \
  "$CAPTURE_BUILD/dist/graph/languages/rust/phase-worker.js" "$REQUEST"
timeout -s INT -k 20s 900s node evidence/c-87/capture-run.mjs \
  "$CAPTURE_BUILD/dist" "$PNPM_COPY" "$REQUEST"

node evidence/c-96/trace.mjs "$TRACE_BUILD/dist/graph/languages/rust/resolve.js"
for cutoff in 575000 1000000; do
  C87_MODE=reference C90_MODE=negative C90_RANGE=two-passes C87_FIND_LIMIT="$cutoff" \
    timeout -s INT -k 20s 300s node evidence/c-87/replay.mjs \
    "$TRACE_BUILD/dist" "$REQUEST" >"$PYM_SCRATCH/$cutoff.json" \
    2>"$PYM_SCRATCH/$cutoff.stderr"
done

node node_modules/typescript/bin/tsc
node evidence/c-96/controls.mjs dist "$PYM_SCRATCH/controls"
```

The replay wrapper reports `find-limit` after the intentional
operation cut. The `c96-lexical` and `find-limit` JSON events in
stderr contain the measurements and branch observations. Project
IDs can change the raw request and prefix digests on a fresh
capture.
