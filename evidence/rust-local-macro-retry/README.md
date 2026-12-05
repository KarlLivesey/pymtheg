# Locals after a dependency statement macro

Main `59c59218` against this branch, source only with fetched crates, on three
Rust pins of `sweep/repos.json` (helix, actix-web, tauri): `scripts/sweep/run.mjs
--local-build`, `coverage-export.mjs`, and a site-by-site comparison of every
Rust link.

| | Main | Branch |
| --- | ---: | ---: |
| Level 2 (268,723 Rust links) | 56.19% | **56.36%** |
| Gained / lost / changed | | 447 / 0 / 0 (helix 178, tauri 243, actix-web 26) |

The gained links are locals and parameters used after a statement macro whose
locked source shows it binds none of them (`log::info!`, `tracing::debug!`).
A fixed-seed sample of 30 found no wrong link.
