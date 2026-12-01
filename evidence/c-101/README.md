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

A follow-up applies the same compiler facts to qualified calls in the same
target. Of 5,072 qualified rows there, the compiler resolved 26 to free
functions, and **24 got a receipt**. The rest are associated calls,
constructors and turbofish paths, which stay withheld.
[Qualified calls](#qualified-calls)

A second follow-up classifies the 4,288 `Type::name(..)` calls in that
target. The compiler resolved 3,190 to concrete inherent impls, 906 to trait
selection and 192 through type aliases. **400 got a receipt** for a directly
written concrete inherent associated function.
[Inherent associated calls](#inherent-associated-calls)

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
   retained test function. Crate metadata does not carry a function's
   defining expansion. A target in another workspace crate therefore needs
   that crate's own compilation to show the function with no defining
   expansion, at the same identifier span and source hash.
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
  of lazily imported external source files differed.
- That list also grows when the driver asks about more external items.
  The inherent follow-up raised it from 282 to 315 relative files on the
  rebuild. As a result, `compiledFiles` and the split of the whole cohort
  between `file-not-in-compilation` (332 to 66) and `token-absent-from-hir`
  (370 to 636) moved. Every receipt and every selected-target decision
  stayed the same.

**Correction to the first C-101 receipt.** Its rule accepted 75 targets in
other workspace crates on their root-context identifier span alone. A proc
macro that keeps its input spans would pass that test. The driver now also
records definition facts in each workspace library's own compilation. All
75 targets, in arrow_array, arrow_cast, arrow_ord, arrow_select and arrow,
were shown to be written with no defining expansion. The 658 receipts are
unchanged, and the first receipt is retained as committed.
[Qualified receipt, including this check](arrow-parquet-qualified.json)

## Qualified calls

The same census has **9,757 qualified body calls with checkout offers**.
5,072 are in the selected `parquet` library target. The qualified rule keeps
the owner, registration, source and graph-owner checks above. It also needs:

1. **The whole written path is one direct call.** Exactly one direct call's
   callee path span equals the graph row's range. It has two or more
   segments and no qualified self type.
2. **Every segment is a written token used once.** The last segment's span is
   the last written identifier, before any generic arguments. Every segment
   lies inside the path, and each segment span is used once among all HIR
   path segments, including method and type-relative ones.
3. **Module prefixes only.** Each prefix segment resolves to a module. HIR
   records no resolution for `crate`, `self`, `super` or the root, which
   can only name modules in a prefix.
4. **A free function.** The full path resolves to `DefKind::Fn`. Associated
   functions, type-relative calls and constructors are withheld.
5. **No macro.** The only expansions around the call are its builtin test,
   the harness passes and compiler desugarings. Standard-library macros are
   not admitted for this experiment.
6. **One concrete declaration.** The target is written in the checkout and
   proven not generated, including through defining-crate facts. The single
   offer contains its identifier, has its name, is a function, and has no
   condition other than `test`.

An alias is accepted when the compiler resolves it to the offered
declaration. The receipt records it as aliased.
[Qualified rule](qualified.mjs) · [Definition check](definitions.mjs)

The qualified fixture's 19 tests pass under Cargo. Its offers are the
declarations a name-based join could choose.
[Qualified controls](qualified-controls.json) · [Fixture](fixture-qualified/src/lib.rs)

| Case | Compiler target | Receipt |
| --- | --- | --- |
| `crate::left::chosen()` | `left::chosen` | **Given** |
| `left::chosen()` after `use crate::left` | `left::chosen` | **Given** |
| `super::helper()` | `parent::helper` | **Given** |
| `crate::left::pick::<u32>()` | `left::pick` | **Given** |
| `other::chosen()` after `use crate::left as other` | `left::chosen` | **Given**, aliased |
| `left::chosen()` after `use crate::right as left`, offered `left::chosen` | `right::chosen` | Withheld: offer mismatch |
| `crate::right::chosen()`, offered the same-name `left::chosen` | `right::chosen` | Withheld: offer mismatch |
| The same call, offered `right::chosen` | `right::chosen` | **Given** |
| `left::chosen()` where a local `mod left` shadows a glob import | `shadowed::left::chosen` | Withheld: offer mismatch |
| Declaration under `#[cfg(not(feature = "never"))]` | `gated::chosen` | Withheld: conditional declaration |
| Function generated by `macro_rules!` | `made::chosen` | Withheld: generated target |
| `Thing::make()` | Type-relative | Withheld: associated call |
| `<Thing as Maker>::make()` | `Maker::make` | Withheld: qualified self, associated |
| `Thing::read(&thing)` | Type-relative | Withheld: associated call |
| `Choice::One(1)` | Constructor | Withheld: constructor |
| `::core::convert::identity(1)` | `core` | Withheld: not in the checkout |
| `assert_eq!(crate::left::chosen(), 1)` | `left::chosen` | Withheld: additional macro |
| A local macro copying the call twice | `left::chosen` | Withheld: path and segments used twice, additional macro |
| `helpers::shared()` in another crate | `helpers::shared` | **Given** |
| `helpers::kept()`, kept by a proc-macro attribute | `helpers::kept` | Withheld: definition unproven |

The earlier C-83 and stack controls produced identical receipts with the
extended driver.

On the selected `parquet` library rows, the compiler resolved the written
paths as follows:

| Compiler resolution of 5,072 qualified rows | Rows |
| --- | ---: |
| Type-relative associated call, such as `Type::new` | 4,288 |
| Enum variant constructor | 738 |
| Associated fn through a trait path, `Default::default` | 8 |
| Associated call with turbofish arguments outside the graph range | 12 |
| **Free function** | **26** |

**24 of the 26 free-function calls got a receipt.** The other two are
inside `format!` arguments. The 24 receipts cover 18 registered tests and
6 target functions. In 19 of them the target is in another workspace
crate, proven by definition facts. Three calls are in closures and 11 in desugarings. No
receipt needed an alias. The 4,685 qualified rows in 15 other targets
were not measured.
[Qualified receipt](arrow-parquet-qualified.json)

## Inherent associated calls

The 4,288 selected rows whose written path is one type-relative call,
`Type::name(..)`, are classified by compiler facts. The type-checked
associated item's container (trait, inherent impl or trait impl) separates
inherent impls from trait selection. The resolved self-type path names a
nominal type, a type alias, a type parameter or `Self`. The impl's generic
parameter count and the defining expansion of the item and its impl come
from the selected compilation. Targets in another crate use defining-crate
facts.

| Compiler resolution of the 4,288 calls | Rows |
| --- | ---: |
| **Concrete inherent impl**, self type written as a struct or enum path | **3,190** |
| Trait selection: `From::from` 769, `FromIterator::from_iter` 93, `TryFrom::try_from` 12, `Default::default` 9, parquet traits 23 | 906 |
| Inherent impl reached through a type alias, such as `Int32Array` | 192 |
| Generic or `Self` receiver | 0 |

A receipt needs a concrete inherent associated fn, with these checks:

- the written path is the call's path, and every self-type segment and the
  name token is used once;
- type-path prefixes are modules, and there are no written generic
  arguments;
- the native-test proof and owner agreement hold, and there is no macro
  other than builtin test and desugarings;
- the declaration is written, with no defining expansion for the fn or its
  impl, proven by definition facts across crates;
- there is one graph offer containing the identifier, with the same name
  and no condition other than `test`.

The anchor rules treat a missing offer, several offers and a conditional
offer separately. Trait dispatch, aliases and constructors are not
admitted. [Inherent rule](inherent.mjs)

| The 3,190 concrete inherent calls | Rows |
| --- | ---: |
| **Receipt** | **400** |
| Anchor absent: the graph kept no single target | 1,697 |
| Anchor ambiguous: several graph offers | 906 |
| Inside a macro other than builtin test | 1,148 |
| Generic arguments written on the type | 73 |
| Owner is not a function, such as a const | 2 |
| Conditional declaration offered | 1 |
| Generated declaration, or definition unproven | 0 |
| Graph offer is a different declaration | 0 |

The rows overlap, because one call can fail several checks. 1,567 concrete
calls fail only on the graph anchor, and 183 only on an additional macro.
The 400 receipts cover 190 registered tests and 43 declarations. 58 have
targets in other workspace crates, proven by definition facts, and two are
in generic impls such as `impl<T> Wrapper<T>`. Of the 192 alias calls, 55
would pass every other check. They stay withheld until resolution through an
alias is proven separately.
[Inherent receipt](arrow-parquet-inherent.json)

The inherent fixture's 16 tests pass under Cargo, and every decision
matches its expectation.
[Inherent controls](inherent-controls.json) · [Fixture](fixture-inherent/src/lib.rs)

| Case | Compiler class | Receipt |
| --- | --- | --- |
| `crate::Thing::make()`, `Thing::make()` | Concrete inherent | **Given** |
| `Thing::shared()`, where an inherent and a trait fn share the name, offered the trait impl's fn | Concrete inherent | Withheld: anchor mismatch |
| The same call, offered the inherent fn | Concrete inherent | **Given** |
| `Other::shared()`, trait impl only | Trait selection | Withheld |
| `<Thing as Named>::shared()` | Not type-relative | Not classified |
| `Named::describe(&Thing)` | Not type-relative | Not classified |
| `T::shared()` with `T: Named` | Trait selection | Withheld |
| `Wrapper::new()` on `impl<T> Wrapper<T>` | Concrete inherent, generic impl | **Given** |
| `Wrapper::<u32>::new()` | Concrete inherent | Withheld: written type arguments |
| `Alias::make()` | Through a type alias | Withheld |
| Method in an impl generated by `macro_rules!` | Concrete inherent | Withheld: generated |
| Method under `#[cfg(not(feature = "never"))]` | Concrete inherent | Withheld: cfg alternative |
| The same call with both cfg alternatives offered | Concrete inherent | Withheld: anchor ambiguous |
| A call with no graph offer | Concrete inherent | Withheld: anchor absent |
| `assert_eq!(Thing::make(), 1)` | Concrete inherent | Withheld: additional macro |
| A local macro copying the call twice | Concrete inherent | Withheld: path used twice, macro |
| `helpers::Helper::build()` in another crate | Concrete inherent | **Given** |
| A method in an impl kept by a proc-macro attribute in another crate | Concrete inherent | Withheld: definition unproven |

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
- **Unmeasured qualified rows.** 4,685 rows in 15 other targets, led by
  parquet-variant-compute (994), arrow-json (891), arrow-select (585),
  arrow-ord (580) and parquet `tests/arrow_writer` (530).
- **Withheld qualified shapes.** Trait selection, type-alias receivers,
  constructors, calls in any macro and conditional declarations each need
  their own proof before they can be admitted.
- **Graph anchors.** 2,603 concrete inherent calls have a compiler target
  but no single graph offer. The graph kept none for 1,697 and several for
  906. A production join would have to supply the declaration from the
  compiler and still check it against the graph's symbols.
- **Production route.** Nothing here is a production join, cache key or
  invalidation rule. Arbitrary proc macros still have no lineage evidence,
  and the opaque gate stays.

## What a production route would need

- **Artifact.** One versioned receipt per selected compilation, holding
  only accepted links. Each link records the call's file and byte range, the
  test and owner identities, its expansion and macro identities, and the
  target's identity and identifier range. Graph rows should not be stored
  in it.
- **Key.** The exact compiler build and `rustc-dev` driver digest; the
  package, target kind, `--test`, features, profile, host target and
  `cfg` set; the lockfile digest; and the compiler's source hash for every
  file in the compilation. The defining crates' source hashes and
  definition facts are part of the key.
- **Invalidation.** Any key change discards the whole receipt atomically.
  Changing a defining crate invalidates every receipt that uses one of its
  targets. A removed, failed or partial compilation leaves the opaque gate
  in place. The existing strict join, source-only precedence and
  candidate checks still apply when a receipt is read.
- **Cost.** The selected test compilation and every defining library
  compilation run under the driver, once per key. Here the `parquet`
  library test rebuild took about 12 seconds on the dev server. That is an
  observation, not a bound.

## Reproduction

Run on the pinned dev server from a built tree (`npm run build:core`). The
script installs rustc 1.98.1 with `rustc-dev`, `rust-src` and
`rust-analyzer` into `RUSTUP_HOME` and builds the driver. It runs the C-83
probe, the four fixtures and the census, then builds the `parquet` library
tests twice. The first build also records definition facts for every
workspace library. The unqualified, qualified and inherent receipts all
read the second build.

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
