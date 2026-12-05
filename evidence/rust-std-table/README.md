# Rust std table generated from the pinned toolchain (steps 1 and 2)

`scripts/rust-std/generate.mjs` runs rustdoc 1.98.1 (`--output-format json`,
hidden items included) on the toolchain's rust-src for core, alloc and std on
x86_64 Linux, x86_64 Windows and aarch64 macOS, and keeps the facts identical
on all three (145 target-dependent facts kept as uncertain names). Modules
gated on `target_arch` are left out: rustdoc shows every architecture under
`cfg(doc)`. Result: 7,261 public paths, 6,012 inherent methods, 735 trait
items, 9,711 impls; 2.1 MB, 193 KB gzipped. Preludes, std export namespaces,
associated owners and core receiver methods read it; the hand lists are gone.

## Command

On the dev server, main `3ee15b68` against this branch, the 19 finished Rust
pins of `evidence/rank-rust/README.md` (swc excluded):

```sh
npm ci && npm run build
node scripts/sweep/run.mjs --manifest rust19.json --local-build . --output run.json --parallel 6 --scratch scratch
node scripts/sweep/coverage-export.mjs --results run.json --scratch scratch --output cov.json --metadata-root <build>
node scripts/sweep/coverage.mjs --results cov.json --scoreboard sb.md
```

## Result

Rust Level 2: **41.16% → 41.96%** (+11,877 links, +0.80 points).

| Repository | Level 2 before → after |
| --- | --- |
| BurntSushi/ripgrep | 65.58% → 66.17% |
| DioxusLabs/dioxus | 46.93% → 47.50% |
| RustCrypto/hashes | 47.39% → 47.62% |
| actix/actix-web | 37.76% → 39.24% |
| alacritty/alacritty | 47.65% → 48.79% |
| cberner/redb | 48.47% → 49.54% |
| clap-rs/clap | 36.91% → 37.07% |
| crossbeam-rs/crossbeam | 56.56% → 58.82% |
| embassy-rs/embassy | 37.78% → 38.70% |
| fjall-rs/fjall | 40.41% → 41.24% |
| helix-editor/helix | 43.10% → 43.55% |
| ratatui/ratatui | 39.98% → 40.32% |
| rust-embedded/cortex-m | 60.84% → 61.51% |
| rust-lang/mdBook | 39.66% → 39.99% |
| rustls/rustls | 33.16% → 33.60% |
| serde-rs/serde | 25.89% → 26.21% |
| tauri-apps/tauri | 45.34% → 45.99% |
| tokio-rs/axum | 37.49% → 38.52% |
| tree-sitter/tree-sitter | 42.80% → 43.43% |

Gains by evidence: import-binding +9,409 (namespaces of every std path),
qualified-path +1,999, declaring-owner +248, declared-builtin +208.

Site by site over all 1,473,584 Rust links: 0 new or removed sites, 0 changed
targets, 0 changed symbol keys (158,382). 6 links are withheld that main
linked: five `f64` methods in `ratatui-widgets` (`#![no_std]`,
`rust-version` 1.88, an `itertools` import in scope), because the table
cannot say when float methods reached core and a trait could supply the name;
and one `use super::Borrow` in a macro-opaque module of redb, whose
macro-namespace check now knows `core::borrow::Borrow` is a trait only.

Cold time and peak memory are within run-to-run noise (cortex-m 9.2 s /
446 MB → 8.5 s / 462 MB; embassy 764 s / 4.13 GB → 818 s / 4.04 GB, shared
server).

## Wrong-link sample

The 30 lowest `sha256("rust-std-table|repo|file|offset|name")` of the gained
links, one per repository first. All 30 are right against the pinned source:
`FromStr`, `Poll`, `cmp::Ordering`, `atomic::Ordering::Relaxed`,
`panic::Location`, `path::Component::{CurDir,RootDir,Normal}`,
`ops::Bound::{Unbounded,Excluded}` (4), `Duration::from_millis`,
`PhantomData` (2), `Box::pin`, `cmp::max`, `num::Saturating` (public tuple
constructor), `ops::Deref`, `mem::size_of` (2024 prelude, `no_std`),
`Option::is_some_and` (floor 1.77), `fs::File`, `rc::Rc`, `cell::Cell`,
`atomic::compiler_fence`, `task::Poll::{Ready,Pending}`, `io::SeekFrom::Start`,
`task::Context`.
