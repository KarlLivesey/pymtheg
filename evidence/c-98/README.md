# C-98 Hyper module paths with leading parent segments

On the fixed Hyper pin, the previous build exhausted the Rust worker's
default heap in both modes and produced zero Rust links. The pinned
trace reached recursive textual macro indexing after constructing
8,073 module placements. It performed no ordinary name lookups before
the heap failure. At 10,000 recursive textual imports the worker had
3,340 MiB of JavaScript heap in use. [Prior attempts](hyper.json)

Hyper's `examples/client_json.rs` uses
`#[path = "../benches/support/mod.rs"]`. The resolver treated the leading
parent as an unverified layout and added files with the same basename.
That propagated speculative placements into descendants. After a
scratch restriction on textual recursion, the next operation cutoff
found `src/ffi/body.rs` in the example crate, while trying to resolve its
`AsTaskType` implementation. Early deduplication of identical unseen
textual entries reduced memory and still reached the textual recursion
cutoff. Both alternatives remained diagnostic.

Recognizing the captured literal module path reduced the scratch
placement count from 8,073 to 141. The ordinary pinned production
runner finished both source-only and trusted offline Hyper with
99 files, zero failed files and 28,928 Rust links. Both warm runs
left all 99 files unchanged. The offline run reused SCIP and
preserved all 7,940 prior definite targets.
[Hyper receipt and target audit](hyper.json)

| Mode | Level 2 | Assumption-backed | Marked seen |
| --- | ---: | ---: | ---: |
| Source only | 7,940 | 601 | 0 |
| Trusted offline | 10,965 | 601 | 2,699 |

The compiler oracle used return types to confirm both captured targets,
a symlink followed by an embedded parent, and a file outside the
checkout. The embedded parent selected the target beside the symlink's
destination. The closed source proof covers only leading parents from
a captured source directory and a plain suffix naming a captured file.
[Compiler controls](parent-path-oracle.sh)

The focused graph regression fails on the old compiled selector, which
leaves the call unresolved. The new result survives reindexing after an
edit and matches a fresh index. The pinned build, formatting and 62
focused tests passed. With only the new path proof disabled in a copied
compiled build, all 44 comparison fixtures and all stored ripgrep rows
matched the candidate, including 39,819 links.

The first full suite on this product passed 3,979 tests and failed two
older fixtures that required these leading-parent paths to stay
unresolved. Pinned rustc 1.98.1 selected the sibling child in both layouts,
even with a same-named child in the stem directory whose return type
differed. The updated tests require that specific captured sibling target.
The review fixture also keeps an embedded-dot suffix as an unresolved
control with its original sibling hint. Build, formatting and all 99
focused tests passed after these expectation updates. The production
source and the Hyper replay digest are unchanged by the test edits.

The pinned full-suite rerun on the `f67c5bd7` product and test inputs
passed all 3,982 tests with no skips. That suite ran before the C-82
merge. The merged build and its targeted checks are recorded below.

## Replay after the C-82 merge

The pinned build and format check passed on `f4daa543` and all 118
focused Rust and TypeScript tests passed. The merged build reproduced
both Hyper scores on the same pin at the default heap. Both warm
indexes left all 99 files unchanged. Trusted offline reused SCIP, its
hash matched the cache receipt, and the target audit preserved all
7,940 source-only definite targets.
[Updated replay](c82-merge-hyper.json)

## Reproduce

Run on the pinned dev server. Keep a writable, prepared Cargo home
outside the checkout, and select the exact Hyper entry from
`sweep/repos-120.json`.

```sh
unset NODE_OPTIONS
npm run build:core
npm run format:check
node --test test/graph-rust-parent-module.test.mjs test/graph-rust-cfg-attr-path.test.mjs
bash evidence/c-98/parent-path-oracle.sh "$PYM_SCRATCH"
node scripts/sweep/run.mjs --local-build "$PWD" --manifest "$HYPER_PIN" --scratch "$BARE"
CARGO_NET_OFFLINE=true node scripts/sweep/run.mjs --local-build "$PWD" --manifest "$HYPER_PIN" --scratch "$OFFLINE" --rust-toolchain
```

Export each result with `scripts/sweep/coverage-export.mjs --refresh`.
Compare the same stored sites and declaration identities across the
two databases before counting the offline gain.
