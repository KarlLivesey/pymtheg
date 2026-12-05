# Derives a bare `#[macro_use] extern crate` can bring

Main `4913b936` against this branch, source only with fetched crates, on two
Rust pins of `sweep/repos.json` (helix, actix-web): `scripts/sweep/run.mjs
--local-build`, `coverage-export.mjs`, and a site-by-site comparison of every
Rust link.

| | Main | Branch |
| --- | ---: | ---: |
| Level 2 (179,525 Rust links) | 53.32% | **56.79%** |
| helix gained / lost / changed | | 6,217 / 0 / 0 |
| actix-web gained / lost / changed | | 0 / 0 / 0 |

helix-term's `#[macro_use] extern crate helix_view;` made every standard
derive in the crate a possible shadowing macro. helix_view's dependency
closure is now read: its proc-macro crates declare only their own derives
(zerocopy-derive through a local `macro_rules!`), and `toml 1.1.2+spec-1.1.0`
now matches its requirement. A fixed-seed sample of 30 gained links (locals,
module paths, prelude names, std derives, helix types) found no wrong link.
