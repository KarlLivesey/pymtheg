# Rust: uncovered links re-ranked on current main

Measurement only. Main `63ae7512` (macro-scope names, hard-coding removal,
dependency-source reading including #276's third-party traits, generated std
table, return types, receiver typing, link model). **#257 (type paths) is not in**:
it was still open. The 20 Rust pins of `sweep/repos.json`, 60-minute wall limit,
two modes: source-only (as [rank-rust](../rank-rust/README.md)) and the trusted
toolchain route (`--rust-toolchain`: offline cargo metadata + rust-analyzer).

## Level 2

| | rank-rust (`ce84f4d8`) | source-only now | toolchain route now |
| --- | ---: | ---: | ---: |
| 19 finished pins (1,475,299 links) | 43.22% | **47.61%** | **53.89%** |
| The 6 pins where the route ran | – | 46.90% | **87.53%** |

Under the two-state link model there are no candidate-set links left (cfg
alternatives now count as resolved). **swc** still hits the wall limit in both
modes: its Rust analysis finishes (1,523 files), then TypeScript analysis of its
50,158 JS/TS files runs past 60 minutes. It no longer runs out of memory.

| Repository | rank-rust | Source-only | Toolchain | Toolchain route |
| --- | ---: | ---: | ---: | --- |
| BurntSushi/ripgrep | 66.60% | 70.20% | 70.20% | partial: `arbitrary` not in the crate cache |
| DioxusLabs/dioxus | 50.72% | 53.85% | 53.85% | partial: `const_format` not cached |
| RustCrypto/hashes | 49.72% | 54.36% | 54.36% | partial: `const-oid` not cached |
| actix/actix-web | 41.98% | 46.91% | 46.91% | partial: `const-str` not cached |
| alacritty/alacritty | 51.37% | 60.15% | 60.15% | partial: `arrayref` not cached |
| cberner/redb | 48.82% | 54.77% | **91.58%** | used |
| clap-rs/clap | 35.10% | 40.73% | 40.73% | partial: `const_format` not cached |
| crossbeam-rs/crossbeam | 56.37% | 61.67% | **84.45%** | used |
| embassy-rs/embassy | 38.43% | 42.89% | 42.89% | unavailable: no root `Cargo.toml` |
| fjall-rs/fjall | 45.51% | 47.96% | **62.84%** | used |
| helix-editor/helix | 45.33% | 51.23% | 51.23% | partial: `arc-swap` not cached |
| ratatui/ratatui | 43.42% | 46.69% | 46.69% | partial: `arc-swap` not cached |
| rust-embedded/cortex-m | 60.75% | 65.52% | **80.53%** | used |
| rust-lang/mdBook | 52.41% | 56.25% | 56.25% | partial: `const-oid` not cached |
| rustls/rustls | 33.62% | 37.13% | **88.46%** | used |
| serde-rs/serde | 27.03% | 30.33% | **91.10%** | used |
| swc-project/swc | crashed | wall-limit | wall-limit | – |
| tauri-apps/tauri | 48.58% | 50.31% | 50.31% | partial: `console_error_panic_hook` not cached |
| tokio-rs/axum | 40.66% | 45.86% | 45.86% | partial: `const-oid` not cached |
| tree-sitter/tree-sitter | 46.22% | 51.23% | 51.23% | partial: `console` not cached |

"Partial" means offline `cargo metadata` failed on a locked crate missing from the
dev server's crate cache, so rust-analyzer did not run; the pin keeps its
source-only result. Five of the six pins where the route ran have no `Cargo.lock`
(below), so cargo resolved them from whatever the cache holds.

## Pins without Cargo.lock: an offline lock

`cargo metadata --offline` and `cargo generate-lockfile --offline` on a copy of
each checkout, dev server crate cache only (3.9 GB, cargo 1.98.1):

| Pin | Result |
| --- | --- |
| serde | locks: 35 packages |
| crossbeam | locks: 95 packages |
| redb | locks: 246 packages |
| fjall | locks: 91 packages |
| cortex-m | locks: 96 packages |
| embassy | no root manifest; of its 175 manifests 5 lock, 170 fail on crates missing from the cache (`cortex-m` from crates.io in 107) |

A derived lock is "latest compatible version in this cache", so it depends on
the cache's contents, not only on the checkout.

## Ranked buckets (top 15, source-only)

Bucketed and ordered as in rank-rust ([rank.json](rank.json) has all 89, the
toolchain ranking is [rank-toolchain.json](rank-toolchain.json)). *Cumulative*
adds a link only once every bucket it needs is fixed. Route: **S** Rust
semantics from source, **D** locked dependency or std source, **T** cargo
output, **X** only macro expansion (cargo or rust-analyzer).

| # | Bucket | Links | Only blocker | Cumulative | Route |
| ---: | --- | ---: | ---: | ---: | --- |
| 1 | non-prelude name (own item, explicit `use`, glob) in a module with macro-generated items | 61,182 | 51,617 | 51.11% | S (E0428/E0255/glob ambiguity; why it survives #226 is not audited here) |
| 2 | associated function on a std, library or unresolved type path (`Vec::new`) | 58,689 | 5,222 | 52.81% | D (45,325 also behind opacity) |
| 3 | prelude or primitive name in a module with macro-generated items | 56,791 | 55,748 | 56.88% | **X**, or D where the module's macros are `macro_rules!` in dependency source |
| 4 | method on the result of an unresolved call | 53,978 | 53,971 | 60.54% | cascade of 2, 6, 12 |
| 5 | local or parameter in a module with macro-generated items | 49,890 | 49,805 | 63.91% | S (a binding is found before any item) |
| 6 | method on a receiver with a written type, not proved | 49,107 | 28,059 | 66.49% | S, D for library traits |
| 7 | method on the result of a method whose return type is unknown | 43,991 | 43,987 | 69.47% | S/D (return types, std table) |
| 8 | `use` of a name in a module with macro-generated items | 39,041 | 28,337 | 71.39% | S (early resolution, E0659), D for the namespace |
| 9 | inside a function under a third-party test/main attribute macro | 37,073 | 30,981 | 74.28% | **X** |
| 10 | local variable or parameter reference not proved | 34,896 | 34,896 | 76.65% | S (`T::info()` on generic parameters, closures) |
| 11 | file not placed in any Cargo target | 34,698 | 34,698 | 79.00% | **X** (`automod::dir!` 25,039 in clap) or withhold (trybuild) |
| 12 | std or library method on a receiver of known type | 34,367 | 20,646 | 80.97% | D (std table, dependency source) |
| 13 | cfg-gated declaration may be absent where the caller builds | 19,163 | 6,154 | 83.20% | T (features from cargo metadata) |
| 14 | method name matches too many checkout methods | 15,261 | 7,696 | 84.04% | S (receiver type) |
| 15 | inherent method on a generic receiver (impl applicability) | 13,312 | 11,324 | 84.82% | S |

**Only macro expansion:** third-party attribute macros (#9 37,073; another
attribute macro 7,785; an item carrying one 1,246), directory-reading placement
(#11, 25,039 of 34,698), and prelude names in modules whose opaque macros are
procedural (part of #3's 56,791). That is about 71k links with certainty and up
to 128k (8.7%) if every #3 link needs it. Everything else in the top 15 has a
source, dependency-source or cargo-output rule. Where the toolchain route ran,
it closed most of the gap on its own (46.90 → 87.53%), so the larger lever is
making the route run (a populated crate cache, or a fetch) rather than
expansion-only rules.

## Reproduce

```sh
# on the dev server, from this checkout (run.mjs as in evidence/rank-rust), per mode:
node scripts/sweep/run.mjs --manifest rust.json --local-build . --parallel 4 --scratch S/MODE --output S/MODE-run.json [--rust-toolchain]
node evidence/rank-rust-2/make-rank-export.mjs scripts/sweep scripts/sweep-rank
RANK_DUMP=S/MODE-dump.jsonl node scripts/sweep-rank/coverage-export.mjs --results S/MODE-run.json \
  --output S/MODE-cov.json --scratch S/MODE --metadata-root <node_modules>/pymtheg   # typescript beside it
node evidence/rank-rust-2/rank.mjs S/MODE-cov.json S/MODE-dump.jsonl rank.json
```
