# Rust test attribute identity in SCIP

On integrated build `97ec3d8b`, the pinned TiKV checkout
`2c38416a1ff57dc9eddaf627d862d4295e3a5347` has 94,283 unresolved calls
with an analyzer target withheld by the opaque expansion guard. This is
the sum of 51,062 library offers and 43,221 checkout offers in the
trusted warm graph. It counts the whole guard bucket, across all
attributes.

A read-only scan of the retained SCIP index
(`a74df4b2f77fe6f0525a626c09213b3d63858deb0846f452dca0dbc08cb9d749`)
found 4,151 single-line outer `#[test]` spellings in Rust source documents.
The exact four-byte name span had one non-definition symbol in 4,139
cases and zero in 12. Every reported symbol was
`rust-analyzer cargo core https://github.com/rust-lang/rust/library/core macros/builtin/test:`.

## Native controls

Cargo, rustc and rust-analyzer 1.98.1 ran offline on the dev server. An
edition 2021 library depends on a local proc-macro crate defining two
attributes, `test` and `replace`. Both return the fixed item
`fn replacement() {}` and discard their input. Each written function
body calls the same `super::original()` function.

| Written attributes | SCIP at `test` | SCIP at `original()` | Native test harness |
| --- | --- | --- | --- |
| `#[test]` | Built-in | Checkout function | Listed |
| `use attr::test;` and `#[test]` | Local proc macro | Checkout function | Absent |
| `#[replace]` followed by `#[test]` | Built-in | Checkout function | Absent |
| `#[cfg(any())]` followed by `#[test]` | Built-in | Checkout function | Absent |

`cargo check --offline --all-targets` passed for those four cases.
`cargo test --offline --lib -- --list` listed only the first test.
A fifth case importing the replacement through `use attr::*` made Cargo
exit 101. SCIP selected the local macro at that attribute.


## Exact definition controls

The follow-up used Rust 1.98.1 (`48a229cea`) and TiKV's May nightly
(`23a3312d9`). For each case it compared the exact SCIP span of the written
attribute, the definition role at the function name, and the exact reference
to the written callee. Cargo ran all six registered tests offline on both
toolchains and all passed. In the negative cases the written callee panics
when executed.

| Case | SCIP at the written `test` | Name definition | Written callee in SCIP | Written call ran |
| --- | --- | --- | --- | --- |
| Direct builtin test | Builtin | Yes | Yes | Yes |
| Test under `#[cfg(test)]` | Builtin | Yes | Yes | Yes |
| Test under `#[cfg(any())]` | Builtin | Absent | Yes | No |
| Test supplied by `cfg_attr(test, test)` | No direct attribute | Yes | Yes | Yes |
| Stacked proc macro preserving the name | Builtin | Yes | Yes | No |
| Enclosing module proc macro preserving the name | Builtin | Yes | Yes | No |
| Proc macro imported as `test` | Local proc macro | Yes | Yes | No |
| Plain builtin test with `#[cfg(any())]` on the call | Builtin | Yes | Yes | No |

The replacement macros retain the original function name token and change
only its braced body. In the enclosing-module case the macro keeps the
written module and function names and replaces the function body inside it.
The last control needs only a builtin attribute on the function. Rust
removes the attributed statement while SCIP still reports its callee.
The function definition therefore strengthens the inactive-function check
but cannot prove that a specific call survives expansion and cfg selection.
The existing opaque-expansion guard stays in force.
The two negative cases with a built-in identity show that the exact SCIP
attribute and call spans can both exist after compiler selection discards
the written body. They block using those spans alone to lift the guard.
The diagnostic adds zero credits and changes no scoring or route rules.

## Candidate checks

Build `e6cc2bca` passed 112 Rust toolchain tests and 26 Rust incremental
index comparisons. The focused test fails on the integrated baseline,
which withholds the ordinary direct test call. The candidate still
withholds the cases with missing definitions, rewriting attributes, and
macro arguments. A statically impossible cfg is withheld even when SCIP
reports a matching callee, including outside an opaque item.

An early TiKV candidate launch selected Node v22.23.1 through the
toolchain path. It was stopped and excluded. The replacement launch
checks Node v24.21.0 and the 4,496,293,888-byte default heap before starting.
The full output and corpus score are separate.

## Exact TiKV trusted replay

Build `e6cc2bca` finished the TiKV pin in the trusted offline mode on
the May nightly. The default-heap Node v24.21.0 run used runtime digest
`2fa93ffdb7649cd501e0306563a47c63874de4f4d91e39366dfca56a25a767c8`.
The native-input fingerprint matched the integrated baseline. The warm
index reused all 1,324 files and the toolchain state was `used`.

| Trusted graph | Rust links | Level 2 | Assumption-backed |
| --- | ---: | ---: | ---: |
| Integrated baseline `97ec3d8b` | 634,507 | 428,330 | 3,967 |
| Builtin-test candidate | 634,507 | 454,431 | 3,967 |

The exact-site comparison found 26,101 additional definite checkout or
library targets, zero withdrawals and zero replacements. It matches the
file, link kind, written name and source range. The comparison SHA-256 is
`65591ba04a6fd0f6d9d2fa4d6ad07358af2fb3b8b2e903ad4a01227e94560371`.
The run and export SHA-256s are
`867682d59118e4a4af63c6db17a9ac3280e291378edf59e55972432e9d4523cf`
and `cda77b660df56abe3ad95f9c70e110f3c8997171342de1dcae1fc543593014a7`.
This measurement remains separate from the integrated corpus checkpoint.
