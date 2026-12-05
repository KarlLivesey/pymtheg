# Rust names that macro output cannot change

Rules taken from `evidence/rank-rust` (rows 1, 8, 14, 22 and the tool-attribute bucket).

## The rules, confirmed with rustc 1.98.1

`rustc/run.sh` compiles each reproducer and prints its error codes.

| Reproducer | rustc | What it shows |
| --- | --- | --- |
| `a_let_plain`, `e_param_plain` | compiles | A macro-generated unit struct `x` silently turns a plain `let x` or parameter `x` into a path pattern. Plain bindings stay withheld. |
| `b_let_mut` | E0530 | A `mut`, `ref` or `@` binding cannot name a unit struct or constant, so it is always a binding. |
| `g_item_dup`, `h_use_dup` | E0428, E0255 | An own item or explicit `use` plus a macro-made item of the same name is an error. Main already resolves these. |
| `i_glob`, `q_member_glob` | compiles | A macro-made type or value item silently overrides a glob import. Stays withheld. |
| `j_use_head`, `o_use_ext`, `w_usehead_glob` | E0659 | A `use` path head cannot be rebound by macro output, even through a glob. |
| `k_derive`, `x_derive_glob_ext` | E0659 | A std derive name cannot be rebound by macro output or a glob. |
| `l_bang`, `v_textual`, `p_glob_macro_ns` | E0659 | A bang macro name cannot be rebound by an expanded `macro_rules!`, import or glob. |
| `m2_test_after`, `t_tool_macro`, `t_tool_glob` | E0659 | `#[test]` and tool attribute heads (`rustfmt`, `diagnostic`) cannot be rebound by macro output or a glob. |
| `t_tool_explicit` | E0433 | A written `mod rustfmt` does shadow the tool, so written bindings still count. |

## Corpus run

The baseline is main at `9d3854b1`, which already includes #239 (external macro name assumption withheld). The candidate is this branch merged with it, at `0217a4e1`. Both use the 19 finished Rust pins of `sweep/repos.json` (swc excluded as in rank-rust).

```sh
node scripts/sweep/run.mjs --manifest rust.json --local-build . --output run.json --parallel 6 --wall-minutes 90
node scripts/sweep/coverage-export.mjs --results run.json --output cov.json --metadata-root .
node scripts/sweep/coverage.mjs --results cov.json --scoreboard sb.md
node compare.mjs <base scratch> <candidate scratch> cmp   # every Rust link, by site
node sample.mjs <candidate scratch> 30 rmsn-v71          # fixed-seed sample of gains
```

Rust Level 2 went from **40.96% to 45.46%**: +66,377 definite links. Every Rust link (1,475,297) was compared by site: **0 lost, 0 changed target**. By kind the gains are macros 43,499, values 15,945, calls 5,077 and types 1,579.

| Repository | Before | After |
| --- | ---: | ---: |
| BurntSushi/ripgrep | 65.24% | 66.32% |
| DioxusLabs/dioxus | 46.92% | 51.97% |
| RustCrypto/hashes | 47.39% | 50.48% |
| actix/actix-web | 37.75% | 43.73% |
| alacritty/alacritty | 47.29% | 56.70% |
| cberner/redb | 48.46% | 53.05% |
| clap-rs/clap | 34.93% | 36.79% |
| crossbeam-rs/crossbeam | 56.53% | 58.05% |
| embassy-rs/embassy | 37.76% | 41.57% |
| fjall-rs/fjall | 40.41% | 46.60% |
| helix-editor/helix | 41.73% | 48.16% |
| ratatui/ratatui | 39.97% | 45.28% |
| rust-embedded/cortex-m | 60.57% | 63.28% |
| rust-lang/mdBook | 39.66% | 42.87% |
| rustls/rustls | 33.16% | 35.86% |
| serde-rs/serde | 25.88% | 29.92% |
| tauri-apps/tauri | 45.39% | 49.55% |
| tokio-rs/axum | 37.49% | 43.36% |
| tree-sitter/tree-sitter | 43.19% | 51.00% |

An earlier pair of runs, before #239 (main `bf00aaad`), measured 43.22% to 48.53% with the same 0 lost and 0 changed. A first candidate there without the two retry fixes lost 89 links: 31 associated-function calls and 59 `Option`/`Some` uses in one dioxus file. Main had reached them only because their module read as opaque. Both retry fixes in this branch restore them.

Wrong-link check: 62 newly definite sites, each checked against the pinned source, and all are right. They were drawn at fixed seeds: `rmsn-final` (20) and `rmsn-other` (12, gains whose old reason was not macro opacity) on the earlier pair, and `rmsn-v71` (30) on this pair.

Cost (single runs on the shared server, observations only): peak memory is the same or lower everywhere. Cold-index CPU rose 6–26% on the earlier pair (embassy 1197 → 1272 s, helix 125 → 157 s, actix 119 → 138 s). This comes from the extra proven/assumed retries for local bindings and library lookups.

## Not provable, left withheld

- Plain `let x` and parameter `x` in a module whose macros are unknown (rustc compiles the path-pattern reading).
- Type and value names reached through a glob (macro output silently overrides the glob).
- `use` lines (row 8): about 39k remain. Nearly all are blocked by an unknown export namespace in a library (`use embassy_rp::Peri`, the row-24 work) or by names that a macro itself generates.
