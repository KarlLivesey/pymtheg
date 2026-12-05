# Rust toolchain route with a filled crate cache

Measurement only, on main `33c38f83` (before #257/#272 type paths and std
associated items, and the #283/#269/#266/#279 re-index work). The 20 Rust pins
of `sweep/repos.json`, as [rank-rust-2](../rank-rust-2/README.md), after
`cargo fetch` for every pin: this stands in for a user who agreed to fetch
missing crates. Scripts: [measure.sh](measure.sh) (fetch into the shared cache, both modes) and [measure-cache.sh](measure-cache.sh) (writable cache copy, toolchain mode).

## Fetch

Each pin was shallow-cloned into scratch (the pinned corpus is untouched) and
fetched: `cargo fetch --locked` where the pin tracks a `Cargo.lock` (14 pins),
plain `cargo fetch` where it does not (redb, crossbeam, serde, fjall, cortex-m),
and per manifest for embassy (175 of 175). swc needs its config's `-Z`
rustflags cleared (`CARGO_ENCODED_RUSTFLAGS=`) because it pins a nightly.

The first pass into the shared `~/.cargo` did not help: seven directories of
its crates.io index cache are owned by root, so cargo cannot record index
entries under them (`.cache/ar`, `.cache/co/ns`, `.cache/bl/ak`, …), which are
exactly the crates offline `cargo metadata` then reported missing (`arbitrary`,
`arc-swap`, `const-oid`, `console`, …). The toolchain run below used a writable
copy of the cache as `CARGO_HOME` (7.4 GB after fetching), with no fetch errors.

## Level 2

| | Source-only | Toolchain route |
| --- | ---: | ---: |
| 19 finished pins (1,475,299 links) | **47.61%** | **64.10%** |
| The 15 pins where the route ran (688,959 links) | 48.87% | **84.18%** |
| Without embassy (958,869 links) | 50.15% | 75.52% |

| Repository | Links | Source-only | Toolchain | Route |
| --- | ---: | ---: | ---: | --- |
| BurntSushi/ripgrep | 39,819 | 70.20% | 92.56% | used |
| DioxusLabs/dioxus | 150,404 | 53.86% | 53.86% | partial: build script of `atk-sys` (and 16 more) did not finish |
| RustCrypto/hashes | 12,911 | 54.36% | 76.10% | used |
| actix/actix-web | 86,640 | 46.91% | 71.31% | used |
| alacritty/alacritty | 31,393 | 60.15% | 60.15% | partial: build script of `crossfont` (and 1 more) did not finish |
| cberner/redb | 73,731 | 54.77% | 91.58% | used |
| clap-rs/clap | 60,771 | 40.73% | 86.86% | used |
| crossbeam-rs/crossbeam | 34,081 | 61.67% | 84.45% | used |
| embassy-rs/embassy | 516,430 | 42.89% | 42.89% | unavailable: no `Cargo.toml` at the project root |
| fjall-rs/fjall | 13,361 | 47.96% | 62.84% | used |
| helix-editor/helix | 90,585 | 51.23% | 89.54% | used |
| ratatui/ratatui | 60,424 | 46.69% | 83.46% | used |
| rust-embedded/cortex-m | 5,531 | 65.52% | 80.53% | used |
| rust-lang/mdBook | 13,866 | 56.26% | 92.67% | used |
| rustls/rustls | 70,802 | 37.13% | 88.46% | used |
| serde-rs/serde | 30,714 | 30.33% | 91.10% | used |
| swc-project/swc | – | wall-limit | wall-limit | TypeScript analysis of 50,158 files passes 60 minutes; nightly `-Z` flags too |
| tauri-apps/tauri | 88,113 | 50.31% | 50.31% | partial: build script of `atk-sys` (and 15 more) did not finish |
| tokio-rs/axum | 41,078 | 45.87% | 58.81% | used |
| tree-sitter/tree-sitter | 54,645 | 51.24% | 92.19% | used |

**Where the route still does not run:** embassy (no root manifest; 35% of all
Rust links), dioxus, tauri and alacritty (`-sys` build scripts that need system
GTK or font libraries the dev server lacks), and swc (wall limit). rust-analyzer
disagreed with a source answer at 46 sites (redb 28, actix-web, clap and helix 5
each, ripgrep 2, ratatui 1); not audited here.
