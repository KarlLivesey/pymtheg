# C-83 — Rust references inside attribute macros

An exact written-token SCIP occurrence can name a call that the attribute
removed, rewrote or expanded into calls to two different functions. The
pinned analyzer reproduced all three cases. Retain the opaque gate for
arbitrary active attributes. The first bounded experiment worth trying is
a compiler-verified direct call inside a plain native `#[test]` function,
under a single selected Cargo test target.

## Nushell census

The warm graph is the completed preview at `21baf871` for Nushell
`5e19fc357da07eb56dfe4d9ee6b361d62b24d19d`. It has **341,834 Level 2
links out of 453,203 Rust links** by the existing export's definition. The
SCIP bytes matched the complete cache receipt. The copy and analyzer
observations used the pinned server with Node 24.21.0, Cargo and rustc
1.98.1, and rust-analyzer 1.98.1 (`48a229c`). [Nushell receipt](nushell-receipt.json)

| Persisted gate outcome | Distinct stored rows | Below Level 2 | Still definite |
| --- | ---: | ---: | ---: |
| Checkout offer withheld for opaque expansion | 51,356 | 45,931 | 5,425 checkout |
| Library offer withheld for opaque expansion | 24,848 | 24,805 | 43 library |
| Total | 76,204 | 70,736 | 5,468 |

The checkout open rows comprise 45,928 unresolved and three ambiguous.
All 24,805 open library-offer rows are unresolved. Their union has 70,736
stored row IDs and 70,706 distinct written file-and-span pairs. The
checkout and library cohorts share zero file-and-span pairs. Counting
offers that left an already definite row would inflate the possible
coverage increase by 5,468.

The production opaque check tests whether the link's range is inside a
marked graph symbol in the same file. The census uses its persisted
outcome as the membership criterion. It intersects the containing
symbols' recorded opaque names with the attached physical attribute
ranges in the persisted source snapshot. The same vendored grammar
recovers geometry for this evidence pass. It also supplies direct
attribute positions on nested items when only the symbol's attributes
record them. Multiple nested or stacked attributes remain attached to
the same row. Each physical attribute is counted once by file and span,
including those that supply several effective names.

| Cohort | All gated rows with one physical attribute | All gated rows with several | Open rows with one | Open rows with several |
| --- | ---: | ---: | ---: | ---: |
| Checkout | 39,755 | 11,601 | 35,023 | 10,908 |
| Library | 19,386 | 5,462 | 19,356 | 5,449 |
| Total | 59,141 | 17,063 | 54,379 | 16,357 |

Every open row reconciled to at least one physical attribute, with no
opaque name left unmatched. The census found 13,697 distinct physical
attributes across all gated rows. Category and attribute incidences
overlap for stacks, so the open-involvement column below must not be
summed. An exclusive row had one physical opaque attribute, and still
needs the route's other eligibility checks.

| Written attribute and observed SCIP identity | Physical attributes | Open rows involving it | Exclusive open rows |
| --- | ---: | ---: | ---: |
| `test`, `nu-test-support-macros::test` | 5,215 | 41,025 | 33,720 |
| `test`, `core::macros::builtin::test` | 1,876 | 18,673 | 18,446 |
| `case`, no exact SCIP identity | 1,024 | 9,851 | 0 |
| `rstest`, `rstest_macros::rstest` | 800 | 8,639 | 517 |
| `deps`, no exact SCIP identity | 650 | 7,259 | 0 |
| `typetag::serde`, `typetag-impl::serde` | 26 | 1,058 | 1,058 |
| `diagnostic` on variants, `miette-derive::diagnostic` | 248 | 243 | 227 |

The production classification treats the spelling `test` as a
shadowable prelude conditional. The census records a SCIP provider
only for one distinct non-definition symbol at the exact written
attribute-name token in a unique document. A provider observed that
way is a triage hint. For example, the nested `diagnostic` cohort is
consistent with a derive helper, and its provider and helper registration
would still need to be verified. Names consumed by another attribute
in a stack, such as `case` and `deps`, need evidence about the whole stack.

The exact Nushell `nu-test-support-macros::test` parses the function and
attributes, generates a native test stub, a named module, a wrapper and
registration, then emits the original function with the remaining
attributes. This is an active proc macro even on a plain `#[test]` with
no other recorded opaque attribute. Its generated scope, retained
attributes and selected build all matter. The source is a useful lead
for a case-specific proof and does not settle any of the 33,720 rows by
itself. [Pinned Nushell test macro](https://github.com/nushell/nushell/blob/5e19fc357da07eb56dfe4d9ee6b361d62b24d19d/crates/nu-test-support-macros/src/test.rs#L8-L101)

## Pinned counterexamples

The fixture is dependency-free apart from its own proc-macro crate.
Cargo successfully ran two tests. A separate configuration that imports
two macros under `policy` at the same site failed with E0252. The
compiler receipts below name the concrete `FnDef` targets from THIR.
The analyzer column is the exact SCIP occurrence at the written
`chosen` token using the preview's analyzer configuration. [Control receipt](control-receipt.json)

| Control | SCIP at the written call | Compiler's calls in the body |
| --- | --- | --- |
| `#[policy]` resolves to `keep` | `left::chosen` | `left::chosen` |
| Same spelling resolves to `rebind` | `right::chosen` | `right::chosen`, after a generated import |
| `erase` replaces the body with a constant | `left::chosen` | Zero |
| `rename` constructs a new identifier carrying the input span | `left::chosen` | `replacement` |
| `duplicate` copies the written call into two scopes | Only `left::chosen` | `left::chosen` and `right::chosen` |
| Native `#[test]` in the test compilation | `left::chosen` | `left::chosen` |
| Imported `erase` under the name `test` | `left::chosen` | Zero |

The two calls in the duplicate case have the **same compiler source span
and hygiene context**. A generated replacement can also carry a written
span, as the rename case shows. Printed hygiene and source locations
alone are insufficient to certify unique input-token lineage for active
proc macros. THIR exposes concrete semantic calls and their owners for
this fixture. For the native test it contains both a generated descriptor
and the retained fn under disambiguated owners. Outside a test
compilation the native test fn is absent. These are version-dependent
debug views rather than a checked production interchange. [Pinned compiler test expansion](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_builtin_macros/src/test.rs#L109-L136)

The actual pinned LSP `rust-analyzer/expandMacro` replies exposed
`name` and rendered `expansion` text. The text shows removal,
renaming and duplication in the controls. There is no output-to-input
occurrence map or concrete target in those responses. It returned
`null` both on the native test and on the registered helper. The helper
and active attribute both use SCIP's `meta` descriptor kind, and even
the compiler's printed hygiene table labels the helper `Macro(Attr, …)`.
A missing expansion response or a descriptor kind alone cannot certify
inertness. The pinned static index takes the first classified exact
descent and records the written range. Its schema does not expose all
surviving descendants or identify a fallback occurrence.
[Analyzer expansion API](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/src/tools/rust-analyzer/crates/rust-analyzer/src/lsp/ext.rs#L296-L316)
[Pinned static index](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/src/tools/rust-analyzer/crates/ide/src/static_index.rs#L131-L144)

## Small proof experiment

Start with an exact direct call in one plain native `#[test]` free
function with a checkout target. Require an affirmative compiler
attribute identity, a single selected crate with the standard test
harness and matching configuration, and a complete account of the
occurrence's enclosing expansion stack. Capture a versioned compiler receipt for
the actual retained function body. Key it by the Rust installation,
Cargo test target and effective configuration, and captured input
digests. The native compiler's pinned expansion keeps the input fn in
a test compilation. It generates additional test entities that make
matching by the textual owner name unsafe.

Emit the retained input occurrence's exact range and syntax role, the
disambiguated function owner, its unique semantic call, and the
concrete checkout free function's declaration span and identity. Trait
dispatch, function pointers and generated-only declarations stay outside
this first slice. Require the captured graph owner and target to agree,
and keep the ordinary strict join,
source-only precedence and candidate checks. Batch by selected
compilation unit and scan the typed bodies once. Per-site
`expandMacro` calls would add work without supplying the missing
provenance. If proof is absent, duplicate, mismatched or incomplete,
retain the opaque gate. Apply the existing route key and atomic
invalidation rules before any such evidence can be reused.

Nushell has 18,446 exclusive open rows with the exact native-test SCIP
moniker, including 10,494 open calls. The body-call spelling census
finds 878 unqualified and 2,949 qualified checkout calls in those plain
test functions. The first unqualified checkout-call experiment is
therefore bounded by 878 rows before compiler identity, source
occurrence, target and remaining join checks. The controls demonstrate
the required evidence on a pinned fixture. They establish zero eligible
Nushell upgrades. For arbitrary active proc macros, any broader route
needs trusted occurrence lineage or audited restrictions on the macro's
behavior. The available SCIP, LSP text and debug spans cannot supply
that general proof.

## Reproduction

Use the exact preview's source and a pinned dev-server mirror. Copy the
completed graph and matching SCIP pair into your own scratch folder.
For a SQLite store with a live journal, take a consistent snapshot
before running the census. The recorded completed store had no populated
WAL or rollback journal. The SHA-256 values in the receipt identify the
inputs without retaining any raw corpus rows, output dumps or host paths.

```sh
npm run build:core
node evidence/c-83/census.mjs "$GRAPH_COPY" "$SCIP_COPY" "$SCIP_RECEIPT_COPY" \
  > "$PYM_SCRATCH/census.json"

bash evidence/c-83/probe.sh "$PYM_SCRATCH/controls"
timeout 120s python3 evidence/c-83/expand.py "$PYM_SCRATCH/controls" \
  > "$PYM_SCRATCH/controls/lsp-receipt.json"
node evidence/c-83/control-receipt.mjs "$PYM_SCRATCH/controls" \
  > "$PYM_SCRATCH/control-receipt.json"
```
