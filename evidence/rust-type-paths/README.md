# Rust type paths, use heads and shadowing locals

Rule 3 from the method builder (`Type::f()` on checkout types), and the
follow-up from `evidence/rust-macro-scope-names`.

## Rules, confirmed with rustc 1.98.1

`rustc/run.sh` compiles each reproducer and prints its error codes.

| Reproducer | rustc | What it shows |
| --- | --- | --- |
| `a_shadow_local` | compiles | A plain `let x` written where `x` already means a `mut` local is a new binding. |
| `b_block_item` | E0005 | A block item between them makes it a constant pattern again, so that case stays withheld. |
| `c_two_traits`, `d_blanket_lib_trait` | E0034 | Two applicable traits in scope supplying `Type::f` are an error, including through a library blanket impl. |
| `e_inherent_first` | compiles | An inherent associated function wins over a trait one. |
| `f_not_in_scope` | E0599 | A trait that is not in scope is not searched. |
| `g_bounded_blanket` | compiles | A blanket impl whose bound fails does not compete. |

The use-head rule relies on `j_use_head`, `o_use_ext` and `w_usehead_glob` in
`evidence/rust-macro-scope-names/rustc` (E0659).

- **Trait associated function.** `Type::f()` with no inherent `f` resolves to
  the one applicable impl of the one checkout trait in scope that supplies
  `f`. Generic traits, bounded impls, and traits not in scope by name stay
  withheld.
- **Use head.** A checkout `use` head that names a dependency crate is no
  longer withheld for macros in its module (E0659). This was the main
  blocker. Facades such as `ratatui::widgets` re-export sibling crates beside
  unknown attribute macros (`#[instability::unstable]`).
- **Shadowing local.** A plain binding that re-declares a `mut`, `ref` or `@`
  local is a binding.

Inherent `Type::f()` across sibling workspace crates already resolved on
main after #226; the judged rank sites failed on module opacity.

## Corpus run

The same commands as `evidence/rust-macro-scope-names`, on the 19 finished
Rust pins: run, export, scoreboard, then `compare.mjs` over every Rust link
and `sample.mjs`.

Against current main `c3367d19` with this branch merged (`a2558a04`), Rust
Level 2 went from **47.36% to 48.67%**: +19,279 links, **0 lost, 0 changed
target** over every Rust link. The earlier pair (main `12a4ce45`, branch
`0cab6a29`) measured 45.68% → 46.98%: +19,218 links, also 0 lost and 0
changed. On that earlier pair, by
kind: types 8,566, calls 5,469 (3,042 `Type::f` paths), imports 2,485,
values 1,581, patterns 853 and implements 257. The trait associated-function
rule alone adds 34. The first candidate, before the use-head rule, gained 310.

| Repository | Gained |
| --- | ---: |
| embassy-rs/embassy | 8,148 |
| helix-editor/helix | 3,150 |
| ratatui/ratatui | 2,857 |
| DioxusLabs/dioxus | 1,147 |
| tokio-rs/axum | 907 |
| actix/actix-web | 770 |
| tree-sitter/tree-sitter | 582 |
| clap-rs/clap | 521 |
| tauri-apps/tauri | 404 |
| others | 732 |

Wrong-link check: 37 newly definite sites, each checked against the pinned
source, and all are right. 30 were drawn at fixed seed `rtp-1` from all
gains, and 7 at seed `rtp-trait` from the trait associated-function gains.
Examples: ratatui `TestBackend::new`, `Rect::new` and `Buffer::empty`
through `ratatui-core`; axum `Request` through `axum_core::extract`; embassy
`Suite` through `embassy_crypto_test::vectors`; clap `Self::value_variants`
in `impl ValueEnum for Mode`; rustls `ServerKeyExchangeParams::decode` via
`KxDecode<'_>`.
