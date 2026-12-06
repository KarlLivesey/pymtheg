# A checkout trait competes at the autoref step only where it is in scope

Base: main `574fbf94` merged with #456 (`b533a97a`); branch: the same plus this
change. Source only with fetched crates; every Rust link compared site by site.

| Pin | Base | Branch |
| --- | ---: | ---: |
| ripgrep (resolved / library) | 21,167 / 10,422 | **21,378 / 10,466** |
| ripgrep `later-probe-step` refusals | 533 | 409 |
| helix, actix-web, tauri (268,723 links) | 56.37% | 56.37% (no change) |

ripgrep: 255 gained, 0 lost or changed. The gained links are inherent `&self`
methods on owned receivers (`SearcherBuilder::new().build()`,
`ov.matched(..)`) where a checkout trait declaring the same name is not in
scope, and the calls chained on them. A fixed-seed sample of 30 found no wrong
link.
