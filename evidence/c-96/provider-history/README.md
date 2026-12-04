# C-95 provider absence and C-96 registration history

## C-95 captured helper predicate

The differential uses landed main
`77d94ca767e3867220a68560472d983d6566b82c` on pinned Node 24.21.0
with the default heap. The Rust sources match integrated C-93.
The candidate changes only the two C-95 points in a copy of
compiled `resolve.js`. C-96 registration handling is outside
this differential. [Probe](helper-probe.mjs)

In `helperShadowed`, the unchanged owner and lexical walk first
asks whether an explicit named `macro_use` request or a readable
captured `macro_use` export covers the helper. Either suffices to
make the helper shadowed, including named requests to unseen
crates. `captureExports(true)` retains existing alias, wildcard
and unresolved named-export behavior. The absence check comes
after these tests and never answers for them. Nested attributes,
unready helper facts and in-progress helper re-entries keep
their original outcomes. [Helper predicate](https://github.com/KarlLivesey/pymtheg/blob/77d94ca767e3867220a68560472d983d6566b82c/src/graph/languages/rust/resolve.ts#L808)

The remaining predicate asks whether ordinary scoped `find` in the
macro namespace returned a captured macro symbol or a
`possibleImportNames` marker equal to the requested spelling. With
E5 enabled it ignores lookup completeness, failed-file reasons and
opacity by themselves. The existing C-93 provider inventory bounds
both positive results.

| Positive route                                        | Why the inventory covers it                                                                                                                                                                                                                                                                                                                                                         |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lexical item, crate-root macro export, globbed member | The table includes the terminal name at every captured placement. Exported declarative macros add their crate-root path. Semantic proc macros and guarded proc-macro facets add all recorded export spellings. `accepts(s, "macro")` covers actual and semantic macros and includes namespace-unverified entries. Later visibility, cfg and namespace checks only narrow the table. |
| Enum or associated fallback                           | `children` uses the table for the requested enum member. Associated fallback uses `associatedNames`, which the inventory also checks.                                                                                                                                                                                                                                               |
| Explicit import, including absent or external target  | Every normalized explicit alias is in the inventory. A rewritten terminal path can give a symbol under a different source name, but the requested alias is already present. `withFallback` can introduce a spelling marker only from a terminal explicit binding.                                                                                                                   |
| Glob and edition alternatives                         | The glob base uses a type lookup. Children receive the original terminal name unless an explicit alias rewrites it. Failed bases may propagate a marker, which still came from an explicit binding. Parent, root and edition alternatives preserve, merge or filter captured rows.                                                                                                  |
| Textual path inside a named import                    | `findUsePath` can consult `textualMacro` for a modern or unverified edition. The inventory includes every named textual entry, including inherited and captured `macro_use` module definitions. Unseen textual entries carry uncertainty only.                                                                                                                                      |
| Direct crate dependency or special path               | A captured unit could be returned under the dependency edge's name via `dependencyLookup`. The inventory is disabled if any captured unit accepts the macro namespace. The shortcut requires a plain ASCII name and excludes `_`, `self`, `super` and `crate`.                                                                                                                      |

The table, associated names, explicit imports and textual inventory
are fixed before either C-95 phase. Conditions and crate boundaries
are intentionally ignored when constructing the superset. Scope
opacity, missing inputs, a cycle and a depth cut can produce
uncertainty without giving the helper predicate a new positive.
This proof is about the captured E5 predicate. Unseen proc-macro
output remains subject to the existing E5 assumption.
[C-93 inventory](https://github.com/KarlLivesey/pymtheg/blob/77d94ca767e3867220a68560472d983d6566b82c/src/graph/languages/rust/resolve.ts#L4750)
· [Terminal import marker](https://github.com/KarlLivesey/pymtheg/blob/77d94ca767e3867220a68560472d983d6566b82c/src/graph/languages/rust/resolve.ts#L2643)
· [C-93 path inventory](https://github.com/KarlLivesey/pymtheg/blob/26eecd09/docs/changes/C-93.md)

The diagnostic retains the E5, checkout namespace, audit,
macro-identity and active import/lookup guards. It enables the
check during deferred helper stabilization and the symbol-presence
walk, with captured-export construction between them. These are
setup paths. The comparison covers stored decisions and the cache
and traversal-order effects visible in their rows. A skipped lookup
can still change promotions, memo heights, revision or cut counts.
The provider proof supplies a constant boolean at the guarded site.
It does not assert equality of internal work.
[Setup boundaries](https://github.com/KarlLivesey/pymtheg/blob/77d94ca767e3867220a68560472d983d6566b82c/src/graph/languages/rust/resolve.ts#L5058)
· [Decision cut accounting](https://github.com/KarlLivesey/pymtheg/blob/77d94ca767e3867220a68560472d983d6566b82c/src/graph/languages/rust/resolve.ts#L8377)

## Pinned differential

Stabilization alone, symbol presence alone and both together matched
main in all 44 comparisons of the 22 landed C-93 fixtures in both
decision orders. Each mode matched every stored row on exact ripgrep
`178cc027e283fd965cb72d0a7395b219eada170c`, including 39,819 links,
24 checkout candidates and 8,159 library targets. File, symbol, context
and parse-failure rows were also compared. Each ripgrep pair shared
one project identity, so hashes can differ between independent
pairs. The observer mode repeated these comparisons by actually
evaluating every eligible absent query and asserting it yields no
positive.

The additional 64 landed derive-helper and macro-use fixtures gave
128 equal store comparisons per mode with both shortcuts and with
the observer. The extra observer saw 20 positive scoped lookups in
stabilization and 10 in presence. These remained on the ordinary
path. It checked eight absent stabilization lookups and four absent
presence lookups in those fixtures, and 44 plus two in the original
differential. No observed absence returned a positive. All 85 focused
tests passed on main, the combined shortcut and the observer,
including the frozen-input helper edit/warm control and capture or
absence of macro-use exports. Counts are lookup visits across both
phases and orders, so repeated sites are counted again.
[Differential receipt](differential.json)

## C-96 supported-language proof

The initial implementation of `register_tool` landed via Rust
PR 66070, with a feature declaration marked since 1.41.0. Its
builtin table has the crate-level list form and requires
`feature(register_tool)`. The early expander excluded recognized
builtin attributes when selecting procedural invocations.
Registration collected identifier arguments from crate attributes,
and final lookup revisited builtin names in the attribute
sub-namespace and detected conflicts. In the parent of the first
implementation, the language feature and builtin were absent.
The feature collector routed unrecognized names to the library
feature list, so the feature spelling alone is insufficient as a
proof across pre-introduction compilers.
[Introduction](https://github.com/rust-lang/rust/pull/66070)
· [Initial builtin table](https://github.com/rust-lang/rust/blob/83f553c95c4a7cfd44ec00ce056708a7022b7bf7/src/libsyntax/feature_gate/builtin_attrs.rs#L337)
· [Initial dispatch](https://github.com/rust-lang/rust/blob/83f553c95c4a7cfd44ec00ce056708a7022b7bf7/src/libsyntax_expand/expand.rs#L974)
· [Initial identifier collection](https://github.com/rust-lang/rust/blob/83f553c95c4a7cfd44ec00ce056708a7022b7bf7/src/librustc_resolve/macros.rs#L97)
· [Pre-introduction feature collection](https://github.com/rust-lang/rust/blob/5a5027519a4a634baa6cde5b698b907d27fbe6b3/src/libsyntax/feature_gate/check.rs#L840)

The same dispatch exclusion and final builtin conflict path appear
at six older release landmarks and all 25 published release and
patch tags from the Rust 2024 floor, 1.85.0, through pnpm's declared
1.100.1. Through 1.96.1 the crate-level identifier-list declaration
is in the builtin attribute table. The 1.97 parser migration retains
builtin dispatch exclusion and crate tool collection. Its parser
declares `ALL_TARGETS` for the attribute, so a crate-root boundary
cannot be generalized from parser placement across versions.
The pinned 1.98.1 parser has an explicit crate allow-list.
At 1.100.1, the exact combined form registers both the lint and
attribute tool namespaces, with split forms added alongside it.
These are historical source checks. The executable controls from
the prior pipeline were run on 1.98.1.
[Per-release source anchors and digests](history.json)
· [Rust 2024 stabilization](https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/)
· [1.97 parser](https://github.com/rust-lang/rust/blob/2d8144b7880597b6e6d3dfd63a9a9efae3f533d3/compiler/rustc_attr_parsing/src/attributes/crate_level.rs#L290)
· [1.100.1 parser](https://github.com/rust-lang/rust/blob/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/compiler/rustc_attr_parsing/src/attributes/crate_level.rs#L388)
· [Prior executable controls](../pipeline/README.md)

The Rust Reference forbids user-defined attributes from shadowing
builtin non-macro attributes. Accepted RFC 3808 specifies the
combined registration as an alias for registering a lint tool and
an attribute tool. It permits crate-level `cfg_attr` to produce the
registration. Together with the audited implementation history,
this supports a version-independent **item-presence** rule within
an explicit upstream Rust 2024 compiling-language domain. In that
domain, an inactive exact guard drops both attributes. If it is
active and the crate compiles, the unqualified feature and
registration are compiler attributes, and the registration cannot
invoke a competing procedural attribute. A conflict rejects that
compilation. This is the same compiling-configuration boundary
used for existing C-18 ambiguity proofs.
[Rust Reference rule](https://github.com/rust-lang/reference/blob/b122dbbf524f95f75fd2cc2966fe26bd37aa8b04/src/names/name-resolution.md#L502)
· [Accepted RFC 3808](https://github.com/rust-lang/rfcs/blob/7160a96b584ddd8b80128d90f0cf41b0eaa26a3e/text/3808-register-tool.md)
· [C-18](https://github.com/KarlLivesey/pymtheg/blob/77d94ca767e3867220a68560472d983d6566b82c/docs/changes/C-18.md)

The narrow source gate still needs a clean, unique captured crate
target and proven edition, the exact physical crate-inner pair,
identical guards, and an unqualified one-identifier payload. The
gate is about the registration's effect on item presence. Tool
namespace resolution can change in active configurations, and
adjacent attributes keep their own opacity. The evidence is bounded
to supported upstream semantics and the investigated release line.
Unknown editions, pre-edition-floor or unmodeled compilers and
custom drivers remain outside it.

Adopting the upstream-language domain would let source-only analysis
use that narrow rule without identifying a point release for every
crate. A policy requiring the actual toolchain to be proven needs
the compiler identity and applicable target and edition from the
effective Cargo invocation, including overrides and wrappers. The
current source-only context captures neither the effective compiler
nor the toolchain declaration. The checkout's requested
`rust-toolchain.toml` channel does not prove which compiler ran.
[Current source context](https://github.com/KarlLivesey/pymtheg/blob/77d94ca767e3867220a68560472d983d6566b82c/src/graph/languages/rust/index.ts#L1351)

## Reproduction

Archive the exact main commit into owned pinned-server scratch.
Build it with `npm run build:core`, copy that build and apply
`helper-probe.mjs` to the copy's compiled resolver. Keep the
reference build untouched. Set `C95_MODE` to `both`,
`stabilization`, `presence` or `observe` for the landed C-93
comparator. Start each pair with a separate checkout of the same
ripgrep pin. Save stdout and stderr in scratch as
`equality-$mode.json` and `equality-$mode.stderr`.

```sh
unset NODE_OPTIONS PYMTHEG_CONFIG_HOME PYMTHEG_CACHE_HOME
node "$EVIDENCE/helper-probe.mjs" "$CANDIDATE/dist/graph/languages/rust/resolve.js"
cd "$REFERENCE"
C95_MODE="$mode" node evidence/c-93/compare.mjs dist "$CANDIDATE/dist" \
  "$COMPARISON_DIR" "$RIPGREP_COPY"
node "$EVIDENCE/helper-compare.mjs" "$REFERENCE"
C95_MODE="$mode" node evidence/c-93/compare-helper.mjs dist "$CANDIDATE/dist" \
  "$EXTRA_COMPARISON_DIR"
```

Run the extra comparison for `both` and `observe`, with outputs
`extra-$mode.json` and `extra-$mode.stderr`. On reference and
candidate, run `graph-rust-recall-4`, `graph-rust-recall-4-cache`
and `graph-rust-finishing`. Then run the `macro_use|derive helper`
test filter over `graph-rust-library`, `graph-rust-r1k-macros`,
`graph-rust-macro-recall` and `graph-rust-failed-scope`. The
reference, combined shortcut and observer TAP outputs are named
`helper-$mode.tap` and `macro-$mode.tap`, using `reference`,
`candidate` and `observe` for the mode. Run `collect.mjs` with
the scratch directory to recreate the sanitized differential
receipt.

`python3 rust-history.py "$SOURCE_CACHE"` fetches the public rustc
sources by peeled commit and prints the audited line anchors and
hashes. Keep the downloaded sources and raw differential runs
outside Git.
