# Go coverage re-ranked (rank-go-2)

Measurement only. Main `93ee013d`, the 40 Go pins of `sweep/repos-120.json`,
`scripts/sweep/run.mjs --local-build .` on the dev server, source-only and
`--go-toolchain`. Before the toolchain run every pin's root module was
downloaded into the module cache ([fill-cache.sh](fill-cache.sh), `go mod
download` on a shallow clone), so the route ran on all 40 pins (grpc-go and
opentelemetry-go included). Scripts are [rank-go](../rank-go/README.md)'s,
adapted to the two-state store (no `ambiguous`; [scan.mjs](scan.mjs),
[classify.mjs](classify.mjs), [report.mjs](report.mjs)); all buckets and
both modes are in [rank-go-2.json](rank-go-2.json).

| Mode | Level 2 | Cold index, all pins |
| --- | ---: | ---: |
| Source-only (default) | 5,477,149 / 5,810,060 = **94.27%** | 11,302 s |
| Toolchain route (trusted, opt-in) | 5,605,665 / 5,809,670 = **96.49%** | 15,232 s (+35%; hugo 198 → 1,557 s) |

## Top 15 source-only buckets

Each link has exactly one bucket (the classifier's first match), so the
only-blocker count equals the link count. *Cumulative* is Level 2 with that
bucket and every one above it fixed. Route: **S** Go semantics from the
checkout's source; **M** module source (`vendor/`, or the go.sum-verified
module cache); **T** only the toolchain (go/types data flow); **C** a cascade
of the buckets above.

| # | Bucket | Links | Only blocker | Cumulative L2 | Route |
| ---: | --- | ---: | ---: | ---: | --- |
| 1 | Field or method of a value of a library type; declaring owner not provable from the checkout | 103,119 | 103,119 | 96.04% | M |
| 2 | Code in `vendor/`: imports of other vendored packages | 82,008 | 82,008 | 97.46% | S (#315) |
| 3 | Field or method of a typed local value not found (promotion, alias, generic) | 27,641 | 27,641 | 97.93% | S (21,351 in `vendor/`, cascade of 2) |
| 4 | Field or method of a call result whose type is not inferred | 17,295 | 17,295 | 98.23% | S (11,762 in `vendor/`) |
| 5 | Call through a value of a library interface type | 17,051 | 17,051 | 98.52% | M |
| 6 | Name from an imported dependency package not linked | 11,077 | 11,077 | 98.71% | M |
| 7 | Field or method of a package-level variable | 10,720 | 10,720 | 98.90% | S (10,590 in `vendor/`) |
| 8 | Call of a function value held in a variable or field | 10,034 | 10,034 | 99.07% | T |
| 9 | Implicit interface satisfaction, signature identity unknown | 9,081 | 9,081 | 99.23% | S |
| 10 | Call of a function-typed parameter or result (callback) | 6,490 | 6,490 | 99.34% | T |
| 11 | Field or method promoted from an embedded library type | 6,301 | 6,301 | 99.45% | M |
| 12 | Other | 6,260 | 6,260 | 99.56% | - |
| 13 | Method name on a value of unknown type, over the candidate cap | 4,991 | 4,991 | 99.64% | C |
| 14 | Name from a package whose providing module is not proven (nested-module split) | 4,043 | 4,043 | 99.71% | M |
| 15 | Conversion to a parenthesised or pointer type, `(*T)(x)` | 3,887 | 3,887 | 99.78% | S |

Bucket 2 is [#315](https://github.com/KarlLivesey/pymtheg/pull/315) (Go
vendor mode): +138,650 Level 2 links, source-only **96.66%**, past the 95%
goal. Its cascade also shrinks buckets 3, 4 and 7, which are mostly in
`vendor/`.

## The toolchain route

With a filled module cache the route is `used` on all 40 pins and adds
2.22 points: almost all of it is bucket 1 (103,119 → 8,668), where go/types
names the declaring owner of a library member. It does not resolve vendored
code (bucket 2 stays 82,008; its facts cover main-module files only). On top
of #315 it would add about 1.6 points for +35% cold time, and up to 8× on one
pin. Rust's route added 16 to 35 points; Go's does not close a comparable
share, so it stays opt-in behind trust (D22). The same gain is reachable from
source by route M (read the dependency's declarations from `vendor/` or the
go.sum-verified module cache), which needs no toolchain run.

## Reproduce

```sh
pymtheg-dev --name N -- bash -c 'npm ci && npm run build'
bash evidence/rank-go-2/fill-cache.sh go-pins.json WORK            # toolchain mode only
node scripts/sweep/run.mjs --local-build . --manifest go-pins.json --parallel 6 [--go-toolchain]
node evidence/rank-go-2/scan.mjs SRC_SCRATCH SRC_RESULTS TC_SCRATCH TC_RESULTS > scan.json
node evidence/rank-go-2/report.mjs scan.json evidence/rank-go-2/rank-go-2.json
```

`SCAN_MODES=source` scans only the source-only stores (a rule's Level 2).
[compare.mjs](compare.mjs) pairs one pin's links before and after a rule:
outcome counts, changed targets, and a fixed-seed sample of newly resolved
links.
