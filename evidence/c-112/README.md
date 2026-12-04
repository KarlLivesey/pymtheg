# Attributes on Rust tuple elements (Bevy)

C-107 traced the Bevy `type_name` lookup limit to
`crates/bevy_render/src/lib.rs`, which the shipped Rust grammar rejects at
line 421. There `#[cfg(feature = "tracing-tracy")]` decorates the last
element of the plugin tuple. The failed root emitted no module
declarations, so two `type_name` imports under `src/diagnostic/` had no
known owner. This diagnostic tests a scratch grammar correction that keeps
the attribute and the original Bevy source. It then replays the captured
C-107 request with a freshly parsed root. Bevy pin
`ce95f3ce555058954f0f2c031ab3fbe117971010`. Everything ran in a separate
dev-server mirror with the pinned toolchains (Node 24.21.0, rustc 1.98.1,
tree-sitter CLI 0.27.2, wasi-sdk 34.0, binaryen version_132).
[Receipts](receipts.json)

Product source, the Rust parser and index, the vendored grammar and its
manifest are unchanged. The scratch grammar patch and the copied builds
stay out of Git. No Bevy input was modified, and nothing here is a coverage
score.

## The scratch grammar correction

Upstream `tuple_expression` accepts outer attributes only before the first
element. The scratch patch lets every later element take
`repeat(attribute_item)` before its expression. `array_expression` already
uses that shape. The first element and the rest of the grammar are as
before. The attributes stay in the tree as children of the
`tuple_expression`, directly before their element. The patch adds three
corpus cases: a later element, several attributes on a final element
without a trailing comma, and an ordinary tuple.

`grammar-build.mjs` follows the existing build route
(`grammars/build.mjs`, `evidence/c-21/grammar-dev.mjs`). It applies the
pinned upstream commit and the 14 manifest patches in order, then an
optional scratch patch, generates, runs `tree-sitter test` and builds the
`.wasm`.

| Build                        | `.wasm` sha256 | Corpus tests                 |
| ---------------------------- | -------------- | ---------------------------- |
| Manifest patches only        | `421c975a…`    | all pass                     |
| Plus the scratch tuple patch | `2cd71c12…`    | all pass, with 3 tuple cases |

The baseline build gave the shipped grammar's exact bytes. That shows the
route reproduces the vendored input. The scratch patch hashes to
`07b7b29e…`.

## Compiler controls

`rustc-controls.sh` compiled and ran each shape with pinned rustc 1.98.1
and checked the tuple it printed. A later element with the feature on and
off, the complementary `not(...)` condition, two attributes with both or
one feature, a first-element attribute and an ordinary tuple all compiled.
Each run printed the expected tuple. rustc rejected all four malformed
shapes: an attribute with no element, an attribute before a comma, an
attribute after an element with no comma, and an inner `#![...]` attribute.

## Parser and AST controls

`tuple-controls.mjs` runs the C-96 build's `parseRust` (parse module
`e90b5c11…`) from two copied build roots. The roots differ only in the
grammar file. It also reads the same `.wasm` directly to report which
element each tuple attribute precedes.

| Case                                | Stock grammar      | Candidate grammar                                    |
| ----------------------------------- | ------------------ | ---------------------------------------------------- |
| Exact `bevy_render/src/lib.rs`      | failed at line 421 | clean, 90 symbols, 556 links, `diagnostic` module    |
| Later element, `feature="control"`  | failed             | clean; the `on` call has `feature="control"`         |
| Later element, `not(...)` condition | failed             | clean; `off` has `not(feature="control")`, `on` none |
| Two attributes on one element       | failed             | clean; the call has both conditions                  |
| Attribute on the first element      | clean              | byte-identical result                                |
| Ordinary tuple                      | clean              | byte-identical result                                |
| Four malformed shapes               | failed             | failed                                               |

The 90 symbols and 556 links match the C-107 diagnostic copy with the
attribute deleted. Here the attribute stays in the source. On the exact
Bevy root it attaches to `diagnostic::RenderDiagnosticsPlugin`. That
element's link carries `feature="tracing-tracy"`. The `MaterialBindGroupPlugin`
link on the line before has no condition.

## Whole-index controls

`graph-controls.mjs` indexes a crate shaped like `bevy_render` with the
production `indexProject` under each build. Its root declares
`mod diagnostic;` and conditions the last tuple element. The Rust cfg
logic implies conditions and never evaluates features, so the condition is
expected on the fact, not as its presence or absence.

| Case                                | Stock                           | Candidate                                                                     |
| ----------------------------------- | ------------------------------- | ----------------------------------------------------------------------------- |
| Feature in `default` (enabled)      | root failed, 3 symbols, 2 links | root clean, 7 symbols, 8 links; plugin link resolved with `feature="control"` |
| Feature not in `default` (disabled) | root failed                     | snapshot identical to the enabled case                                        |
| Two attributes                      | root failed                     | plugin link resolved with both conditions                                     |
| Ordinary tuple                      | root clean                      | snapshot identical to stock                                                   |
| Attribute with no element           | root failed                     | root failed                                                                   |

## Bevy corpus parse

`corpus-parse.mjs` parsed all 2,039 Rust files of a fresh Bevy checkout with
each grammar. The candidate changed 24 results, all from failed to clean.
All 24 stock failures were at an attribute on a tuple element. The other
2,015 results were byte-identical. The three files that still fail have the
same diagnostics under both grammars and are unrelated:
`bevy_pbr/src/render/mesh.rs` (a turbofish), `examples/time/virtual_time.rs`
and `examples/ui/scroll_and_overflow/drag_to_scroll.rs`.

## Replaying the captured request

`substitute.mjs` copies the captured C-107 request (`f8fe0944…`, 210,962,265
bytes). It replaces only the `bevy_render/src/lib.rs` result with a fresh
candidate parse of the unmodified file. All 2,038 other file entries, 104
context records and remaining context fields are deep-equal to the capture.
The copy is `09879bd8…` with 584,770 parsed links. The other 23 files that
the candidate grammar would now parse were not substituted.

Each replay used the C-107 `replay.mjs`, filter mode and a 16-million lookup
limit. "Without" is the C-107 scoped alias prototype (`resolve.js`
`527d4e19…`). "With" is the same prototype plus the private-foreign alias
filter (`92a9b733…`), which differs by one condition.

| Request     | Filter  | Stopped in                                   | Helper lookups completed | Alias checks: skipped / checked |
| ----------- | ------- | -------------------------------------------- | -----------------------: | ------------------------------: |
| Captured    | without | helper stabilization, under `type_name`      |                      140 |                   1,940 / 2,081 |
| Captured    | with    | helper stabilization, under `type_name`      |                      140 |                   1,940 / 2,081 |
| Substituted | without | helper stabilization, under `type_name`      |                      140 |                   1,940 / 2,081 |
| Substituted | with    | post-export decisions, under `compile_error` |     184 (stage finished) |                   5,115 / 5,410 |

The two captured replays reproduce C-107. Each report and scoped summary
is byte-identical to the retained C-107 output for the same build.

The C-107 placement probe stops at the first `type_name` lookup from
`bevy_reflect`'s `tests::reflect_type_path` and lists the 17 explicit
`type_name` aliases. On the captured request the two `bevy_render`
diagnostic aliases have no owner. After substitution both are owned by the
`bevy_render` root, outside the lookup's seven-root closure. The only alias
left in the closure is the private, feature-gated import in
`bevy_utils/src/debug_info.rs`.

Without the visibility filter that import keeps the lookup. With it, no
alias reaches the lookup and helper stabilization finishes. The analysis
then completes captured exports and reaches post-export decisions. At the
limit it had finished 33,100 outer lookups there. The active outer lookup
was the `compile_error` macro in `bevy_reflect`'s
`__macro_exports::auto_register` scope. It was resolving the root-scope
type name `info` with 16 active ancestors. Each ancestor is another
root-scope name of `bevy_reflect/src/lib.rs`, from `error` and `fields` to
`kind`. Active-cycle returns accounted for 7,681,994 lookup calls in that
stage. The trace matcher rejected 12,950,071 variants on a required ancestor.

**Exploratory, outside the requested limit.** The same substituted
request and filter ran once more with a 64-million limit. It stopped at that
limit with the same 33,100 completed post-export lookups. The earlier
stages matched the 16-million run entry for entry. The single `compile_error`
lookup took the 48 million extra entries without returning. Its stack was
the same 16 root-scope names, now asking for `ty`. Active-cycle returns
made up 47,489,487 calls in the stage. This run is a separate observation.
It does not show whether a larger limit would finish.

## What was verified

- The scratch grammar accepts the exact Bevy root with its attribute in
  place. The attribute attaches to its element in the tree and as the cfg
  condition on that element's link and resolved graph fact.
- Enabled, disabled, complementary, multiple-attribute, first-element and
  ordinary controls behave as rustc does. Ordinary and first-element
  results are byte-identical to stock.
- Malformed tuples still fail the file.
- The substituted root gives both missing `type_name` aliases an owner.
- With the private-foreign alias filter the replay passes the `type_name`
  barrier. Without it the replay stops there as before.

## Next blockage

With both prototypes applied, the replay stops in post-export decisions
inside one outer lookup: the `compile_error` macro in `bevy_reflect`'s
`__macro_exports::auto_register` scope. It recurses through 16 root-scope
type names of `bevy_reflect/src/lib.rs` and returns mostly through
active-cycle cuts. 64 million entries did not finish it. The next
diagnostic should explain why that macro lookup visits the crate's
root-scope modules recursively, and why the contextual memo does not reuse
their answers.

## Not established

The replays stopped at their lookup limit. They emitted no graph rows,
links or score. Both the grammar change and the visibility filter are
scratch prototypes. Neither is a production proof. Bevy remains unscored.

## Reproduce

Use a dev-server mirror of this checkout and its `$PYM_SCRATCH`. Install the
CLI with `cargo install tree-sitter-cli@0.27.2 --locked --root
"$PYM_SCRATCH/ts"`. Put the scratch patch at
`$PYM_SCRATCH/0015-c112-tuple-element-attributes.patch` and check its
sha256. Set `C96_BUILD` to the C-96 build directory and `C107` to the C-107
diagnostic scratch directory, which holds the captured request and the
prototype builds. Copy `evidence/c-107/replay.mjs` from the C-107 evidence
to `$PYM_SCRATCH/c107-replay.mjs`.

```sh
S=$PYM_SCRATCH; export TREE_SITTER=$S/ts/bin/tree-sitter; unset NODE_OPTIONS
node evidence/c-112/grammar-build.mjs $S/g-base $S/base.wasm
node evidence/c-112/grammar-build.mjs $S/g-cand $S/candidate.wasm \
  $S/0015-c112-tuple-element-attributes.patch
bash evidence/c-112/setup.sh "$C96_BUILD" $S/candidate.wasm
mkdir $S/rustc && bash evidence/c-112/rustc-controls.sh $S/rustc > $S/rustc.jsonl
for r in stock candidate; do
  node evidence/c-112/tuple-controls.mjs $S/roots/$r \
    $S/bevy/crates/bevy_render/src/lib.rs > $S/controls-$r.json
  node evidence/c-112/corpus-parse.mjs $S/roots/$r $S/bevy > $S/corpus-$r.json
done
node evidence/c-112/corpus-parse.mjs compare $S/corpus-stock.json \
  $S/corpus-candidate.json > $S/corpus-compare.json
mkdir $S/graph-controls && node evidence/c-112/graph-controls.mjs \
  $S/roots/stock $S/roots/candidate $S/graph-controls > $S/graph-controls.json
cp "$C107/bevy-analysis.v8" $S/captured.v8
node evidence/c-112/substitute.mjs $S/roots/candidate $S/captured.v8 $S/bevy \
  $S/substituted.v8 > $S/substitute.json
```

For each build, copy its `dist` to `$S/replay-<name>/dist` and link the C-96
build's `node_modules`, `package.json` and `grammars` beside it. The builds
are `without` (`$C107/scoped-v2`), `with`
(`$C107/scoped-visibility.*`) and `probe` (`$C107/type-name-placements.*`).
Then run each request and build.

```sh
C107_SCOPED_MODE=filter C107_FIND_LIMIT=16000000 \
  timeout --signal=INT --kill-after=30 3600 node $S/c107-replay.mjs \
  $S/replay-with/dist $S/substituted.v8 > $S/run-substituted-with.json
```

The probe build exits 1 by design after printing its `C107_PLACEMENTS`
line. Save that line's JSON as `$S/probe-<request>.json`. Write the build
hashes to `$S/grammar-build.json`, then run `node evidence/c-112/summarize.mjs
$S > evidence/c-112/receipts.json`.

## Production candidate

The scratch correction became own patch
`grammars/rust/patches/0015-own-tuple-element-attributes.patch`, on main
`1300302d`. The grammar rule is the scratch rule with a Pymtheg comment. Its
corpus file has 11 cases: a later element, a scoped later element with a
trailing comma, several attributes on a final element, a middle and a last
element, the first element, an ordinary tuple, attributed array elements,
and four `:error` cases for the malformed shapes. The sections above are
unchanged. `production.sh` ran the checks below in one dev-server mirror,
and `production-summary.mjs` wrote
[`production-receipts.json`](production-receipts.json). The base build root
is `git archive` of `1300302d`. The candidate root is this checkout. Both
use the same product source, so only the grammar differs.

| Check | Result |
| ----- | ------ |
| Base manifest, `grammars/build.mjs rust` | `421c975a…`, the shipped bytes |
| Candidate `--write`, then verify build | `2cd71c12…` both times; corpus passes |
| Third build (`grammar-build.mjs`) | `2cd71c12…`; all 11 tuple corpus cases pass |
| Dedicated regression on base | fails: `src/lib.rs` fails to parse |
| Dedicated regression on candidate | passes 3 of 3 |
| Bevy `ce95f3ce`, 2,039 Rust files, no local changes | 24 failed → clean; 2,015 identical; 3 still fail |
| Parser controls | first element and ordinary tuple byte-identical |
| Graph controls | condition on the decorated element's link |
| rustc 1.98.1 controls | 9 shapes compile and run; 4 malformed rejected |
| Build, format check, focused (5 files) | pass; 54 of 54 tests |
| Full `npm test`, default heap | 3,990 of 3,990 pass |

The first `checks` run failed the format check on the new test and the
licence inventory test, which did not yet list patch 0015. The test was
formatted and `scripts/licences/inventory.mjs --write` regenerated both
notices. The second run is the receipt.

`2cd71c12…` is the same file the scratch diagnostic built. The malformed
shapes fail under both grammars. For three of them the reported position
moves from the attribute to the token after it, so their result digests
differ. The graph controls' malformed root fails under both.

The regression indexes a crate shaped like `bevy_render`. Its root declares
`mod diagnostic;` and holds a Bevy-shaped tuple, two attributes on a final
element, a first-element attribute, an ordinary tuple and an attributed
array element. On the candidate the root parses and owns `diagnostic`.
`diagnostic::RenderDiagnosticsPlugin` resolves into `src/diagnostic/mod.rs`
with `feature="tracing-tracy"`, and the elements around it have no
condition. On base the root file fails.

Not changed: `src/graph/languages/rust`, the Rust module version (C-96) and
any resolver lookup. Bevy completion and scoring stay separate.

```sh
git archive 1300302d > base.tar   # upload to $PYM_SCRATCH/base.tar
bash evidence/c-112/production.sh grammar
bash evidence/c-112/production.sh controls
bash evidence/c-112/production.sh checks
node evidence/c-112/production-summary.mjs "$PYM_SCRATCH" \
  > evidence/c-112/production-receipts.json
```

## Integrated Rust refresh

The preview joins C-112 with corrected C-96 and main. The core build,
formatting and 61 focused tests pass on the pinned dev server at the
default Node heap. The Rust 58 store contains a cached failure for the
tuple fixture. Running an ordinary graph search with the new grammar
and the same module version leaves it cached. With Rust 59, the same
search reindexes the two files, clears the failure and links the tuple
element to `RenderDiagnosticsPlugin` with `feature="tracing-tracy"`.
The repeated query is unchanged. A fresh index using the same project
ID produces identical stored rows.
[Refresh proof](integrated-refresh.json)

Build the base and candidate on the pinned server. For the control,
copy the base's `dist` and `package.json` beside the candidate's
`grammars` directory and link the locked `node_modules`. Give the
driver the three build roots and a disposable fixture directory.

```sh
node --import ./test/isolated-config.mjs evidence/c-112/refresh.mjs \
  "$BASE" "$NO_BUMP" "$CANDIDATE" "$PYM_SCRATCH"
```
