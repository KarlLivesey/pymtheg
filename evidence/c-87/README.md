# C-87 — Early Rust glob lookup reuse

This diagnosis uses the fixed Arrow pin
`5e2595eac90f715c07ea602e46b1ae21b40b8891`. The worktree starts at the
manager's evidence commit `47286a6d`. Its Rust resolver has the same
Git blob as the sampled preview `2e0e1859`. [Initial profiles](initial.md)

## Hypothesis

The first standard-macro provenance scan builds `ecosystemSafe` before
the resolver adds any prospective opacity. A bare standard-looking
name can enter `standardUnsafe`, then `importedStandardName`, then
`find` in the macro namespace. Each visible glob resolves its base in
the type namespace through `resolveUse` before inspecting the module's
exports. A glob that can see a parent which imports it can return to the
same base under different ancestors.

Before `lookupFactsFinal`, a complete stack-independent result can use
the ordinary memo. Incomplete and stack-sensitive results have no
contextual memo in this pass. The bounded hypothesis is that permitting
the existing traced memo within this first pass can reuse enough of
those results to reduce work. The experiment keeps the ordinary
complete-result promotion rule, the existing key and trace matcher,
and the existing capacity. Ancestor presence and absence, import
suffix requirements, lookup depth and revision invalidation still
apply. This tests an earlier window of reuse. C-79's eviction-only
experiment changes a different input to the same memo. [C-79](../c-79/README.md)

The experiment clears its early entries at the next stage boundary.
The second scan adds opacity and helper stabilization adds further
scope facts. A key reusable before either transition does not carry
its proof across that transition. The experiment also bypasses the
early path during scope and library audits. Scratch instrumentation
is applied to a copied compiled resolver. No production resolver,
coverage rule or graph result is committed.

## Deterministic control

The fixture builds overlapping parent and child globs, then exercises
standard `println!`, a missing name, and a real checkout call. Its
alternate module can introduce a textual `println!` that shadows only
the local occurrence. The stock occurrence retains its standard
library identity. The shadowed macro resolves to the checkout
definition, the call to the generated name remains open, and a cyclic
lookup also stays open. The reversed cases change both source glob
order and resolver decision order.

Every case compares all persisted file records, symbols and links
against the uninstrumented build. The comparison includes resolutions,
candidates, library identities, ordering and provenance. Instrumented
reference and early modes both match. The counters confirm active
cycles in the first pass and successful contextual reuse in the
candidate. Counts below come from the analysis invocation in each
index, which also performs a later resolution invocation.

| Case | Reference lookup-path evaluations in first pass | Early reuse | Contextual hits in early pass |
| --- | ---: | ---: | ---: |
| Five modules | 662 | 342 | 100 |
| Seven modules, normal order | 27,414 | 13,974 | 4,200 |
| Seven modules, reversed order | 27,414 | 13,974 | 4,200 |
| Seven modules, local shadow | 27,413 | 13,973 | 4,200 |
| Seven modules, local shadow and reversed order | 27,413 | 13,973 | 4,200 |

The seven-module normal fixture uses 519,901 `find` entries over the
whole analysis invocation in the reference and 412,381 under the
experiment. This verifies saved work at the same completed fixture
output. It does not establish a bound for the real corpus.

## Arrow replay

The source-only worker request contains 760 Rust files, 33 Cargo
context records and 504,980 parsed links. Both modes deserialized the
same 205,422,073-byte request on pinned Node 24.21.0 at its default heap.
The recorded digest identifies that one capture. Workspace IDs can
differ on an independent capture. [Arrow receipt](arrow-receipt.json)

At a budget of three million `find` entries, every lookup in both modes
was still in `standard-provenance`, before facts stabilized. The
reference had completed 7,748 top-level imported-standard queries.
Early reuse completed 19,299. Of the reference's entries, 2,979,674
were in the type namespace, and 1,737,003 were direct glob-base lookups.
The latter used 417 distinct structural guards, all within the
4,096-key counting bound. The guard contains the place, lookup path,
namespace, access and configuration information.
A repeated structural guard can be encountered under different ancestors
or active import suffixes.

A separate replay stopped both modes after the same first 7,748
top-level queries. The ordered digests match across every query's
file, scope, spelling and boolean answer.

| Operation in the matched prefix | Reference | Early reuse |
| --- | ---: | ---: |
| `find` entries | 2,999,971 | 331,078 |
| Type-namespace entries | 2,979,647 | 317,682 |
| `resolveUse` entries | 1,737,127 | 181,255 |
| Glob-base lookups | 1,736,986 | 181,150 |
| Repeated structural glob-base guards | 1,736,569 | 180,733 |
| Actual lookup-path evaluations | 170,426 | 23,013 |
| Incomplete lookup-path returns | 164,907 | 17,494 |
| Active-cycle returns | 666,651 | 58,284 |
| Contextual memo hits | 0 | 12,917 |
| Contextual hits on a direct glob base | 0 | 10,484 |
| Revision invalidations | 0 | 0 |

Both modes encountered exactly 417 structural glob-base guards in this
prefix. The reference reused complete entries extensively, while a
glob base that returned an incomplete result or needed its ancestors
repeated the recursive descent. The early pass can reuse those results
where the existing matcher proves compatibility. The matched experiment
removed about 89% of the `find` entries and 86.5% of the lookup-path
evaluations. This demonstrates saved work on Arrow beyond the initial
CPU sample. It measures the first pass only. Neither replay reached
Arrow's opacity-accumulation, helper, export or final decision stage.

On the seven-module fixture, the later opacity scan still used 219,200
`find` entries and post-export decisions used 81,501 in both modes.
The candidate ends at the first boundary. A future implementation
would need to exercise the whole Arrow analysis and confirm its final
decisions, heap behavior and later-stage cost. Rustix, Bevy and Polars
remain outside this experiment.

The first Arrow capture attempt omitted the explicit abort signal and
entered synchronous analysis. A one-file smoke check exposed the missed
worker hook. That owned attempt was stopped and the capture repeated
from the clean pin copy through the production worker. The recorded
operation counts all use the corrected capture.

## Reproduction

Use a pinned dev-server mirror and a fresh scratch copy of the exact
checkout. The observation run copies the production Rust worker's
source-only request just before analysis, then stops that phase. Keep
the binary request outside Git. Replay both modes from the same bytes
with Node's default heap. The `find` limit is an operation budget and
stops before the next entry. A wall guard, if reached first, is an
incomplete diagnostic.

```sh
npm run build:core
unset NODE_OPTIONS
for build in capture instrumented; do
  mkdir -p "$PYM_SCRATCH/$build"
  cp -a dist "$PYM_SCRATCH/$build/dist"
  for support in node_modules package.json grammars; do
    ln -s "$PWD/$support" "$PYM_SCRATCH/$build/$support"
  done
done

node evidence/c-87/capture-worker.mjs \
  "$PYM_SCRATCH/capture/dist/graph/languages/rust/phase-worker.js" \
  "$PYM_SCRATCH/arrow-analysis.v8"
node evidence/c-87/capture-run.mjs "$PYM_SCRATCH/capture/dist" \
  "$ARROW_COPY" "$PYM_SCRATCH/arrow-analysis.v8"

node evidence/c-87/instrument.mjs \
  "$PYM_SCRATCH/instrumented/dist/graph/languages/rust/resolve.js"
node evidence/c-87/fixture.mjs dist "$PYM_SCRATCH/instrumented/dist" \
  "$PYM_SCRATCH/fixture" > "$PYM_SCRATCH/fixture.json"
for mode in reference early; do
  C87_MODE="$mode" C87_FIND_LIMIT=3000000 \
    node evidence/c-87/replay.mjs "$PYM_SCRATCH/instrumented/dist" \
    "$PYM_SCRATCH/arrow-analysis.v8" > "$PYM_SCRATCH/arrow-$mode.json"
done

for mode in reference early; do
  C87_MODE="$mode" C87_FIND_LIMIT=3000000 C87_IMPORT_LIMIT=7748 \
    node evidence/c-87/replay.mjs "$PYM_SCRATCH/instrumented/dist" \
    "$PYM_SCRATCH/arrow-analysis.v8" > "$PYM_SCRATCH/arrow-matched-$mode.json"
done
jq -es '.[0].status == "import-limit" and .[1].status == "import-limit"
  and .[0].input == .[1].input
  and .[0].runs[0].completedDigest == .[1].runs[0].completedDigest' \
  "$PYM_SCRATCH/arrow-matched-reference.json" "$PYM_SCRATCH/arrow-matched-early.json"
```
