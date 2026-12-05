# Removing hard-coded Rust library names: coverage effect

Same-session runs on the dev server of main `bf00aaad` and this branch over
the 19 finished Rust pins of `sweep/repos.json` (swc excluded, as in
`evidence/rank-rust`):

```sh
npm ci && npm run build
node scripts/sweep/run.mjs --manifest rust.json --local-build . --output run.json --parallel 4
node scripts/sweep/coverage-export.mjs --results run.json --output cov.json --metadata-root <build>
node scripts/sweep/coverage.mjs --results cov.json --base cov-main.json --scoreboard sb.md
```

**Rust Level 2: 43.22% → 42.76%** (median 46.22% → 45.20%). A link-level
diff keyed by file, kind, name and range: 9,047 links left Level 2, 2,216
entered it, no link changed target.

| Repository | Main L2 | Branch L2 | Lost | Gained |
| --- | ---: | ---: | ---: | ---: |
| BurntSushi/ripgrep | 26,521 | 26,246 | 276 | 1 |
| DioxusLabs/dioxus | 76,290 | 74,303 | 2,017 | 30 |
| RustCrypto/hashes | 6,419 | 6,417 | 2 | 0 |
| actix/actix-web | 36,369 | 35,181 | 1,188 | 0 |
| alacritty/alacritty | 16,126 | 15,292 | 834 | 0 |
| cberner/redb | 35,994 | 35,877 | 117 | 0 |
| clap-rs/clap | 21,328 | 21,289 | 39 | 0 |
| crossbeam-rs/crossbeam | 19,210 | 19,210 | 0 | 0 |
| embassy-rs/embassy | 198,483 | 200,538 | 111 | 2,166 |
| fjall-rs/fjall | 6,080 | 5,582 | 498 | 0 |
| helix-editor/helix | 41,058 | 40,238 | 823 | 3 |
| ratatui/ratatui | 26,235 | 26,132 | 103 | 0 |
| rust-embedded/cortex-m | 3,360 | 3,357 | 3 | 0 |
| rust-lang/mdBook | 7,267 | 6,743 | 524 | 0 |
| rustls/rustls | 23,807 | 23,786 | 21 | 0 |
| serde-rs/serde | 8,302 | 7,949 | 353 | 0 |
| tauri-apps/tauri | 42,804 | 41,886 | 934 | 16 |
| tokio-rs/axum | 16,701 | 16,058 | 643 | 0 |
| tree-sitter/tree-sitter | 25,256 | 24,697 | 559 | 0 |

## Per removal

Each row is main plus that one removal, on the 18 pins without embassy
(main: 439,127 Level 2 links). The rows sum to −8,952 / +50; the whole
branch on the same 18 pins is −8,936 / +50.

| Removal | Lost | Gained |
| --- | ---: | ---: |
| Ecosystem macro catalog (`tracing`, `log`, `metrics`, `anyhow`, `tokio::select`) and the `anyhow` shadowing case | 5,387 | 45 |
| Registry macro facets (`tokio`, `serde`, `clap`, `rstest`, `thiserror`, `defmt`, …), the serde/clap derive feature, the named macros in `library.ts` | 1,474 | 0 |
| Named import namespaces (`bytes`, `actix-service`, `ropey` releases; `regex-automata`, `serde`, `serde_test`, `proc-macro2`, `syn` items) | 1,330 | 5 |
| Macro-body name list (`automod`, `paste`, …) replaced by "any nested non-standard macro call" | 761 | 0 |
| `serde` inert attribute, `thiserror` audit label | 0 by construction | 0 |

## Newly resolved links

All 2,216 gains carry the existing `rust-external-macro-name` assumption
(plus 5 proved value links). The registry facets had required their named
implementing crate; without them, a registry-only macro crate is accepted by
the generic rule. Most gains sit beside
`#[cfg_attr(feature = "defmt", derive(defmt::Format))]` in embassy.

Thirty gains drawn at a fixed seed (`sha256("rnh-v1|" + site)`, one per
repository first) were checked against the pinned source. All 30 are right:
each name is an explicit `use` (for example
`embassy-usb/src/class/uac/device/uac2/io_box.rs:884` `Signal` from
`use embassy_sync::signal::Signal;`), a re-export (`crate::driver` is
`pub use embassy_usb_driver as driver;`) or an absolute `std`/`core` path
(`tauri-bundler/src/utils/mod.rs:79` `std::thread::spawn`).
