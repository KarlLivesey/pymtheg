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

The baseline is main at `bf00aaad`; main has no Rust changes since then. The candidate is this branch at `c6dcd232`. Both use the 19 finished Rust pins of `sweep/repos.json` (swc excluded as in rank-rust).

```sh
node scripts/sweep/run.mjs --manifest rust.json --local-build . --output run.json --parallel 6 --wall-minutes 90
node scripts/sweep/coverage-export.mjs --results run.json --output cov.json --metadata-root .
node scripts/sweep/coverage.mjs --results cov.json --scoreboard sb.md
node compare.mjs <base scratch> <candidate scratch> cmp   # every Rust link, by site
node sample.mjs <candidate scratch> 20 rmsn-final        # fixed-seed sample of gains
```

Rust Level 2 went from **43.22% to 48.53%**: +78,482 definite links. Every Rust link (1,475,297) was compared by site: **0 lost, 0 changed target**.

| Repository | Before | After |
| --- | ---: | ---: |
| BurntSushi/ripgrep | 66.60% | 67.57% |
| DioxusLabs/dioxus | 51.14% | 56.48% |
| RustCrypto/hashes | 49.72% | 51.58% |
| actix/actix-web | 41.98% | 48.84% |
| alacritty/alacritty | 51.37% | 62.47% |
| cberner/redb | 48.82% | 53.50% |
| clap-rs/clap | 35.10% | 36.92% |
| crossbeam-rs/crossbeam | 56.53% | 58.05% |
| embassy-rs/embassy | 38.43% | 43.15% |
| fjall-rs/fjall | 45.50% | 49.98% |
| helix-editor/helix | 45.39% | 52.77% |
| ratatui/ratatui | 43.42% | 50.87% |
| rust-embedded/cortex-m | 60.75% | 63.44% |
| rust-lang/mdBook | 44.43% | 47.62% |
| rustls/rustls | 33.62% | 36.49% |
| serde-rs/serde | 27.03% | 31.07% |
| tauri-apps/tauri | 50.47% | 55.92% |
| tokio-rs/axum | 40.70% | 46.90% |
| tree-sitter/tree-sitter | 48.68% | 60.53% |

The gains by kind are 33.8k macro paths (derives and std macros) and 32.3k locals, of which 16.7k are assumption-marked by the existing external-macro rule. The rest are names in modules that no longer read as opaque.

A first candidate without the two retry fixes lost 89 links: 31 associated-function calls and 59 `Option`/`Some` uses in one dioxus file. Main had reached them only because their module read as opaque. Both retry fixes in this branch restore them.

Wrong-link check: 32 newly definite sites, drawn at fixed seeds `rmsn-final` (20 from all gains) and `rmsn-other` (12 from gains whose old reason was not macro opacity). Each was checked against the pinned source. All 32 are right.

Cost (single runs on the shared server, observations only): peak memory is the same or lower everywhere. Cold-index CPU rose 6–26% (embassy 1197 → 1272 s, helix 125 → 157 s, actix 119 → 138 s). This comes from the extra proven/assumed retries for local bindings and library lookups.

## Not provable, left withheld

- Plain `let x` and parameter `x` in a module whose macros are unknown (rustc compiles the path-pattern reading).
- Type and value names reached through a glob (macro output silently overrides the glob).
- `use` lines (row 8): about 39k remain. Nearly all are blocked by an unknown export namespace in a library (`use embassy_rp::Peri`, the row-24 work) or by names that a macro itself generates.
