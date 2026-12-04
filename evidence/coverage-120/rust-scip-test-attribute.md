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

The two negative cases with a built-in identity show that the exact SCIP
attribute and call spans can both exist after compiler selection discards
the written body. They block using those spans alone to lift the guard.
The diagnostic adds zero credits and changes no scoring or route rules.
