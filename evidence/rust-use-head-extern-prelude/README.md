# Rust `use` heads that name a dependency crate

These compiler controls support the decision that the first segment of a
lexical `use` path naming a proven dependency crate comes from the extern
prelude, without reading module globs.

Each fixture is a library crate compiled with `--extern dep` against
[`fixtures/dep.rs`](fixtures/dep.rs). `check.sh <scratch-dir>` reproduces
[`results.json`](results.json) with rustc 1.98.1 under editions 2018 and
2021. Both editions gave the same result for every fixture.

| Fixture | Shape | rustc |
| --- | --- | --- |
| `use_glob_vs_crate` | a glob supplies a different `dep`; `use dep::f` | E0659 |
| `use_glob_target_vs_crate` | the same, as a glob target `use dep::prelude::*` | E0659 |
| `use_block_glob_vs_crate` | the same, with both `use` items in a function body | E0659 |
| `use_single_segment` | the same, with `use dep;` | E0659 |
| `cycle_glob_supplies_crate_name` | two modules glob each other and one supplies a different `dep` | E0659 |
| `use_glob_vs_std` | a glob supplies a different `std`; `use std::io` | E0659 |
| `use_glob_vs_core` | a glob supplies a different `core`; `use core::mem` | E0659 |
| `use_glob_same_crate` | a glob supplies a reexport of the `dep` crate itself | accepted |
| `cycle_like_polars` | two modules glob each other and a dependency's prelude | accepted |
| `expr_glob_vs_crate` | a glob supplies a different `dep`; the expression `dep::f()` | accepted |
| `expr_glob_vs_std` | a glob supplies a different `std`; the expression `std::io::read()` | accepted |

In compiling code, a glob therefore never supplies a different item for
such a `use` head, and a same-crate reexport resolves to the same crate.
The expression-path control shows why the rule is limited to `use` paths:
there the glob shadows the crate without an error.

## Paired graph on Vector

[`vector-pair.json`](vector-pair.json) compares source-only graphs of
`vectordotdev/vector` at `515e87d9` built before and after this decision,
with the opacity trace reuse already in both. Files and symbols are
identical. No resolved or library link lost or changed its target. The
decision resolves 195 more links in the checkout and 1,029 more library
links. A further 280 unresolved links and 37 library links changed only
their recorded uncertainty. Ten macro-derived call links, all unresolved,
appear because their macros now resolve. The same comparison between the
base commit and the opacity trace reuse alone gave identical graphs.
