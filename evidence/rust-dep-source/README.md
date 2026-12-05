# Rust dependency source: proc-macro declarations (rule 1)

Same-session dev-server runs of main `9d3854b1` and this branch over the 19
finished Rust pins (swc excluded, as in `evidence/rank-rust`), with the
server's Cargo cache as `CARGO_HOME`:

```sh
npm ci && npm run build
node scripts/sweep/run.mjs --manifest rust.json --local-build . --output run.json --parallel 4
node scripts/sweep/coverage-export.mjs --results run.json --output cov.json --metadata-root <build>
node scripts/sweep/coverage.mjs --results cov.json --scoreboard sb.md
node diff.mjs <main scratch> <branch scratch> diff.jsonl   # link-level diff
node sample.mjs <branch scratch> diff.jsonl rds-v1 30      # wrong-link sample
```

**Rust Level 2: 40.96% → 40.98%** (+343 links; 0 lost, 0 changed target).
Gains: ratatui 263, tree-sitter 30, tauri 20, dioxus 13, rustls 11, actix 2,
axum 2, ripgrep 1, helix 1; all others 0. They are imports and invocations
of names a dependency defines only as proc macros (`rstest::rstest`,
`indoc::indoc`, `async_trait`, `wasm_bindgen_test`, `serde_repr` derives, …).

Source present: every registry lock entry with a checksum had its archive
in the server cache except ripgrep 51/69, rustls 288/289 and axum 455/591.
Six pins commit no Cargo.lock (embassy, serde, crossbeam, redb, fjall,
cortex-m), so nothing is read for them.

Thirty gains at a fixed seed (`sha256("rds-v1|" + repo + "|" + site)`, one
per repository first) were checked against the pinned source and the
dependency's registry source: all 30 are right. Each target is declared in
the dependency as written, e.g. `rstest-0.28.0/src/lib.rs:1640`
`pub use rstest_macros::rstest;` with `rstest_macros` `#[proc_macro_attribute]
pub fn rstest`; `indoc-2.0.8` `#[proc_macro] pub fn indoc`;
`serde_repr-0.1.19` `#[proc_macro_derive(Deserialize_repr, attributes(serde))]`.

Cold index time over the 19 pins: 4,091 s main, 3,293 s branch (shared
server; redb, which has no lockfile, moved −19%, so the runs are noisy).
Peak memory per repository within ±19% either way, the same spread as redb.

## Rule 2: dependency `macro_rules!` bodies

Same commands, on the 13 pins with a Cargo.lock (the other six read no
source), comparing rule 2 (`ad2c81b8`) with rule 1 (same base):
**+3,738 Level 2 links, 0 lost, 0 changed target** (dioxus 1,456, tauri
826, mdBook 353, helix 305, ripgrep 227, alacritty 209, actix 181,
tree-sitter 121, clap 32, axum 12, ratatui 10, rustls 6). Rust Level 2 on
the 19 pins ≈ 40.98% → 41.24%. The gains are the macro links of `log`,
`tracing`, `anyhow` and `syn` statement macros and the names beside them.
Most of the 26,526 links #239 withheld stay withheld: they sit beside
proc-macro derives and attributes (`#[derive(Serialize)]`, `#[component]`),
whose expansion no source declaration bounds.

Thirty gains at seed `rds2-v1` were checked: every target is the
declaration the source names (`use log::{error, info}`,
`use handlebars::{Handlebars, to_json}`, `use anyhow::{.., bail}`, local
variants and functions), and the only non-standard macros in their modules
are `log`, `tracing`, `anyhow` and `syn` macros whose arms emit
expressions or blocks (e.g. `anyhow-1.0.102/src/macros.rs:58` `bail!` →
`return $crate::__private::Err(..)`).

## Rule 3: re-exports and item kinds

Same commands on the 13 lockfile pins, rule 3 (`d6c7d9c6` + `73a9fcce`)
against rule 2 (`ad2c81b8`): **+6,018 Level 2 links, 0 changed target**
(actix 1,179, dioxus 1,061, axum 566, hashes 539, tree-sitter 464, helix
452, tauri 422, alacritty 410, rustls 307, ratatui 238, mdBook 233,
ripgrep 97, clap 50). Rust Level 2 on the 19 pins ≈ 41.24% → 41.65%. The
first run lost 2 `#[derive(JsonSchema)]` links (schemars exports a trait
and, through `pub use schemars_derive::*`, a derive of that name); the
`type-derive` fix restores them (dioxus re-run: 0 lost).

Thirty gains at seed `rds3-v1` were checked against the dependencies'
registry source: all 30 are right, e.g. `clap::ArgAction` →
`clap_builder-4.6.7/src/lib.rs:17` `pub use crate::builder::ArgAction`
(clap's root is `pub use clap_builder::*`), `bytes::Bytes` →
`bytes-1.12.1/src/lib.rs:86`, `axum::response::Response` → `axum-core`'s
`pub type Response`, `futures_core::ready` → `macro_rules! ready` with
`#[macro_export]`, `alg_id::RSA_ENCRYPTION` → `pub const` in
`rustls-pki-types-1.16.0/src/alg_id.rs:141`.
