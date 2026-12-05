# Locals and names in blocks that import with `use`

Main `ab8c5b11` against this branch, source only with fetched crates, on two
Rust pins of `sweep/repos.json` (helix, actix-web): `scripts/sweep/run.mjs
--local-build`, `coverage-export.mjs`, and a site-by-site comparison of every
Rust link.

| | Main | Branch |
| --- | ---: | ---: |
| Level 2 (179,549 Rust links) | 56.83% | **57.72%** |
| helix gained / lost / changed | | 1,477 / 0 / 0 |
| actix-web gained / lost / changed | | 114 / 0 / 0 |

The gained links are locals and parameters in blocks with a `use` (helix's
`use Operation::*;` in `ChangeSet` methods) and names a block glob with a
relative head supplies (`UndoKind::TimePeriod`, `Encoding::Trailers`). A
fixed-seed sample of 30 found no wrong link.
