# Trait-name answers from dependency modules that expand macros

Main `b9df9a5e` against this branch, source only with fetched crates, on two
Rust pins of `sweep/repos.json` (helix, actix-web): `scripts/sweep/run.mjs
--local-build`, `coverage-export.mjs`, and a site-by-site comparison of every
Rust link.

| | Main | Branch |
| --- | ---: | ---: |
| Level 2 (177,943 Rust links) | 52.83% | **52.90%** |
| Gained / lost / changed | | 126 / 0 / 0 |

The gained links are std and library methods (`HashMap::get`, `Option::is_some`,
`Write::write_all`, `Default::default` on a derived type) in scopes that import
a struct or trait from a dependency module with a macro call (`arc_swap::access`,
`globset`, `tempfile`, `bytes`). A fixed-seed sample of 30 found no wrong link.
