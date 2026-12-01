# C-101 — Rust native test call evidence

One explicitly selected Cargo test target can supply the evidence the C-83
experiment asked for. On Arrow's `parquet` library unit tests, the pinned
compiler accounted for **658 of the 670** census rows in that target. For
each of them it records:

- the builtin `#[test]` macro as the only expansion that produced the test
  function;
- every other expansion invoked around the written call;
- the exact written callee token, used once;
- one concrete checkout free function, matching the graph's offered target.

Of the 658, 467 sit outside any macro call. The other 191 sit inside
standard-library macros such as `assert_eq!` and rely on a stated rule, below.
The remaining 697 rows of the 1,367 are in 13 other Cargo targets and were
not measured. Production code, scoring and the retained runs are unchanged.
The experiment adds no scored targets.

The receipt comes from internal compiler interfaces. They need the
`rustc-dev` component and `RUSTC_BOOTSTRAP=1`, and they are tied to one
compiler build. This is evidence that the facts exist and are sufficient,
not a supported interchange.

## Kinds of evidence

| Kind | Source here | Used for |
| --- | --- | --- |
| Compiler facts | A `rustc_private` driver for rustc 1.98.1 (`48a229cea`) | Expansion that defined each item, its parents and macro definitions, expansion call sites, type-checked call resolution, identifier spans, all path segments in bodies, source hashes |
| Pinned compiler source | `rustc_builtin_macros` at `48a229ce` | What the builtin test expansion and the test-harness pass do to an item |
| Stable observations | Cargo test runs and libtest `--list` | Fixture behaviour and the registered test set |
| Unstable debug output | `-Zunpretty=expanded,hygiene` from the C-83 probe | Shows only the written macro name |
| SCIP hints | The C-93 Arrow index and the C-83 fixture index | Census selection and the offered targets in the controls |

The driver runs as `RUSTC_WORKSPACE_WRAPPER` and records facts only for the
named crate's `--test` compilation. All other compilations run unchanged.
[Driver](driver/src/main.rs)

## Receipt rule

A written call gets a receipt only when all of these hold in the selected
compilation:

1. **Same source bytes.** The compiler's source hash for the file equals the
   checkout file. The graph's captured text has the same SHA-256.
2. **One use of the written token.** Exactly one path segment anywhere in the
   compiled bodies has the token's byte range, and it is the callee of a direct
   call. Its source text equals the identifier the compiler resolved, and the
   callee path has one segment and no qualified self type.
3. **Builtin test, and nothing else, produced the function.** The compiler's
   `expn_that_defined` for the calling function is exactly one expansion. Its
   macro definition is `core::macros::builtin::test` and its parent is the crate
   root. Closures and nested functions count as part of the same function only
   when they were defined by that same expansion.
4. **The test is registered.** The descriptor constant produced by that
   expansion calls the function, as resolved by the compiler.
5. **Every enclosing expansion is accounted for.** The rule lists every
   expansion whose call site, walked back to source, contains the token. Any
   macro outside `core`, `std` and `alloc` withholds the receipt. Every marked
   ancestor of the call must be one of those expansions.
6. **The target is a written checkout function.** The call resolves to a
   `DefKind::Fn` declared in the checkout, either unexpanded or inside the same
   retained test function.
7. **The graph agrees.** The graph link's source symbol starts at the
   compiler's function owner and has its name. The single offered checkout
   declaration contains the compiler target's identifier and has its name.

The pinned builtin test expansion returns the input item unchanged, after a
generated `extern crate test` and the descriptor constant. The test-harness
pass adds a `main` and re-marks test names. It does not rewrite function
bodies.
[Pinned `test.rs`](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_builtin_macros/src/test.rs#L109-L404)
[Pinned `test_harness.rs`](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/compiler/rustc_builtin_macros/src/test_harness.rs#L98-L222)

The second tier relies on a rule rather than per-call lineage. Within it,
token lineage through standard-library macros is accepted. A `macro_rules`
transcriber can only copy input tokens or emit tokens marked as its own, and
the uniqueness check catches copies. The builtin `format_args!` and
`assert!` macros are admitted by the same rule. This experiment did not
audit their pinned sources argument by argument. Compiler desugarings such as
`for` loops are lowering, not macro expansion, and stay in the first tier.
[Receipt](receipt.mjs)

Matching span or hygiene is never used as lineage. The C-83 duplicate
control has two calls with one span and one context. The rename control gives
a new identifier the written span. Lineage comes from the definition chain,
the enclosing-expansion list and the uniqueness check.

## Controls

The C-83 fixture was rebuilt as a test target with the driver. Its offers are
the exact SCIP occurrences at each written `chosen` token.
[C-83 controls](c83-controls.json)

| Control | SCIP offer | Compiler call at the token | Receipt |
| --- | --- | --- | --- |
| Native `#[test]` | `left::chosen` | `left::chosen` | **Plain** |
| `keep` under `policy` | `left::chosen` | `left::chosen` | Withheld: proc macro defined the fn |
| `rebind` under `policy` | `right::chosen` | `right::chosen` | Withheld: proc macro defined the fn |
| `erase` | `left::chosen` | None | Withheld: token absent from HIR |
| `rename` | `left::chosen` | `replacement`, spelled `chosen` | Withheld: spelling, proc macro, offer |
| `duplicate` | `left::chosen` | `left::chosen` and `right::chosen` | Withheld: token used twice, proc macro |
| `erase` imported as `test` | `left::chosen` | None | Withheld: token absent from HIR |

The unstable hygiene dump of the same fixture labels three expansions
`Macro(Attr, "test")`. The driver reports two of them as
`core::macros::builtin::test` and the third as `witness_attributes::erase`.
The label alone cannot tell them apart.

A second fixture in this folder covers stacks the C-83 fixture lacks.
All eight of its tests pass under Cargo.
[Stack controls](stack-controls.json) · [Fixture](fixture/cases/src/lib.rs)

| Case | Receipt |
| --- | --- |
| Native `#[test]` | **Plain** |
| `assert_eq!(chosen(), 1)` | **Standard-macro tier**, stack `core::macros::assert_eq` |
| `#[test] #[keep]` | Withheld: the proc macro is the defining expansion |
| Proc macro that emits `#[test]` | Withheld: two expansions define the fn |
| Proc macro on the enclosing module | Withheld: two expansions define the fn |
| Bang proc macro returning its input | Withheld: proc macro in the stack |
| Local `macro_rules!` returning `$e` | Withheld: non-standard macro in the stack |
| Local `macro_rules!` copying `$e` twice | Withheld: token used twice, non-standard macro |
| `#[cfg(feature = "never")]` test | Withheld: token absent from HIR |

## Arrow selected target

The inputs are byte copies of the retained C-93 trusted-offline Arrow graph
and its SCIP artifact. The SCIP hash matches the census in `1cc23044`. The C-83 census, run
with Arrow's expected totals, reproduced 65,996 open gated rows, 22,386
open native-test calls with checkout offers, and **1,367 unqualified body
calls with checkout offers**. Those 1,367 rows are the cohort.
[Census script](rows.mjs) · [Arrow receipt](arrow-parquet.json)

The selected build is `cargo test --locked --offline --no-run -p parquet
--lib` at Arrow `5e2595ea`, with default features, the test profile and the
host target. It uses rustc 1.98.1, the same toolchain release as the SCIP route.
Arrow's own `rust-toolchain.toml` names 1.100.0, and `RUSTUP_TOOLCHAIN`
overrode it as in the replay.

| Selected `parquet` library rows | Rows |
| --- | ---: |
| Cohort rows in the target | 670 |
| **Receipt, plain** | **467** |
| **Receipt, standard-library macro stack** | **191** |
| Withheld: tuple-struct or variant constructor offered | 7 |
| Withheld: token not compiled with default features | 5 |

The 658 receipts cover 261 registered tests and 141 distinct target
functions. Within them:

| Shape | Rows |
| --- | ---: |
| Call inside a `for` loop or `?` desugaring | 103 |
| Target is a helper fn written inside the test | 106 |
| Call inside a closure in the test | 33 |
| Call inside a fn nested in the test | 16 |

The compiler confirmed the builtin test identity for all 665 compiled rows,
in agreement with the SCIP hint used to select them. The five uncompiled
rows need `arrow_canonical_extension_types` or `variant_experimental`. The
seven constructor calls fall outside the free-function scope.

Other checks on the selected build:

- Every cohort file in the target matched the compiler's source hash, and
  the graph's captured text had the same SHA-256.
- Libtest listed 1,606 tests. These matched the compiler's 1,606
  registrations, by name.
- A first build and a rebuild recorded identical calls, owners, expansions
  and path segments, and the same 151 package source hashes. Only the list
  of lazily imported external source files differed: 989 and 453 entries.

## Missing evidence

- **Other targets.** 697 cohort rows are in 13 other targets: arrow-arith
  (294), arrow-select (186), arrow-cast (47), arrow-json (45), arrow-string
  (29), parquet `tests/arrow_writer` (26), arrow-data (22),
  parquet-variant-compute (18), parquet-variant (11), arrow-array (7),
  arrow-buffer (6), arrow-ord (5) and parquet `tests/variant_integration`
  (1). They need their own selected builds. None was measured.
- **Configuration.** A receipt holds only for its compiled configuration:
  package, target kind, features, profile, host target and `cfg(test)`. It
  also depends on the exact compiler build and the source hashes.
  Feature-gated tests need a selection that enables them.
- **Interface.** The facts come from unstable `rustc_private` queries, such
  as `expn_that_defined`, plus a bound on the local expansion count read
  from the hygiene table. A rustc upgrade needs the driver rebuilt and the
  controls rerun.
- **Standard-macro tier.** These 191 rows rely on the rule above for the
  pinned `core`, `std` and `alloc` macros, not on per-call token lineage.
- **Production route.** Nothing here is a production join, cache key or
  invalidation rule. Arbitrary proc macros still have no lineage evidence,
  and the opaque gate stays.

## Reproduction

Run on the pinned dev server from a built tree (`npm run build:core`). The
script installs rustc 1.98.1 with `rustc-dev`, `rust-src` and
`rust-analyzer` into `RUSTUP_HOME` and builds the driver. It runs the C-83
probe, both fixtures and the census, then builds the `parquet` library tests
twice.

```sh
mkdir -p "$PYM_SCRATCH/c83"
git archive 633ea9a0 evidence/c-83 | tar -x -C "$PYM_SCRATCH/c83"
RUSTUP_HOME="$PYM_SCRATCH/rustup" bash evidence/c-101/run.sh \
  "$PYM_SCRATCH/c101" "$PYM_SCRATCH/c83/evidence/c-83" "$ARROW_COPY" \
  "$GRAPH_COPY" "$SCIP_COPY" "$SCIP_RECEIPT_COPY"
```

`ARROW_COPY` is a clean copy of Arrow at the pin. The graph, SCIP and
receipt are copies of the retained replay's store and toolchain cache.
Their hashes are in the Arrow receipt. The scripts print aggregate counts
only. Per-row decisions stay in the run's scratch folder.
