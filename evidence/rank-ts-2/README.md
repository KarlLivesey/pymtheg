# TypeScript/JavaScript: uncovered links re-ranked on current main

Measurement only. Main `588ae494` (local symbols, hard-coding removal, bundle
scope, library rules), the 40 TypeScript pins of `sweep/repos-120.json`, both
modes, 60-minute wall limit, dev server under shared load. A pin is scored from
its installed graph when that finished, else from its source-only graph, as in
[rank-ts](../rank-ts/README.md). Bundles are classified by the scoreboard's own
bundle scope (`sourceScope`, per file); rank-ts used the link's line.

## Level 2

| | rank-ts (`ce84f4d8`) | now (`588ae494`) |
| --- | ---: | ---: |
| All links, 39 scored pins | 86.45% (4,872,542 links) | **89.78%** (5,145,361 links) |
| Without the bundle scope | – | **90.99%** |
| With complete candidate sets counted as resolved | 87.02% | 90.41% |

All links is 11,300 links short of 90%. Babel's installed graph now finishes
(72.72%; it was scored source-only at 50.90%), and local symbols add links, so
the link count grew. Lower than rank-ts: directus 94.94 → 88.40% and excalidraw
96.16 → 92.75%, from the withheld named-library cases (#243); every other
pin is level or higher. Per-pin figures are in `results.json` (`pins`).

**Still failing:** `microsoft/TypeScript` hits the wall limit in both modes
(unscored, as before). `denoland/fresh` has no install, so it is scored
source-only. Every other pin finished in both modes.

## Ranked buckets (top 10)

Cause per link as in rank-ts (`rank.mjs --by cause`); cumulative Level 2 adds
each bucket to the all-links figure. Every bucket is in
[results.json](results.json), with per-repository counts and samples.

| # | Bucket | Links | rank-ts | % of links | Cumulative | Top repositories |
| ---: | --- | ---: | ---: | ---: | ---: | --- |
| 1 | name from a package whose declarations are not available | 83,321 | 85,262 | 1.62% | 91.40% | drizzle 29,510; mui 23,945; ionic 11,826 |
| 2 | file in the bundle scope (minified bundle) | 81,888 | 101,297 | 1.59% | 92.99% | storybook 41,550; babel 38,014; turborepo 1,456 |
| 3 | sibling workspace package used through an unbuilt entry | 38,673 | 20,530 | 0.75% | 93.74% | directus 15,717; vitest 6,865; TanStack 3,135 |
| 4 | member of a value typed any | 34,421 | 32,802 | 0.67% | 94.41% | mermaid 3,807; directus 3,313; ionic 2,830 |
| 5 | candidate set already complete (union, overloads, merged declarations) | 32,294 | 28,097 | 0.63% | 95.04% | effect 4,837; ionic 4,830; babel 4,583 |
| 6 | no symbol, callee that is an expression (`f(a)(b)`, `obj[key]()`) | 27,757 | 27,899 | 0.54% | 95.58% | mui 12,026; effect 4,703; storybook 1,380 |
| 7 | no symbol, on a global | 23,031 | 32,899 | 0.45% | 96.03% | babel 8,692; rollup 5,521; ionic 4,087 |
| 8 | checkout declaration with no graph symbol | 23,020 | 108,536 | 0.45% | 96.47% | babel 7,804; effect 4,106; react-router 1,528 |
| 9 | no symbol, on the result of another call (fluent chain) | 21,178 | 29,251 | 0.41% | 96.89% | drizzle 9,625; yargs 2,575; Dexie 2,121 |
| 10 | no symbol, on `this` | 18,985 | 18,985 | 0.37% | 97.25% | rollup 17,952; drizzle 425; ionic 300 |

## What is next

- **Candidate sets (5):** 32,221 of the 32,294 have every member named. Counting
  them as resolved under the two-state link model (#232) gives 90.41% with no
  new analysis.
- **Unbuilt sibling entries (3):** nearly doubled because #243 withholds the
  bundler conventions; #244 maps only declared outputs of emitting configs. The
  rest are builds no package.json or tsconfig describes: withheld.
- **`any` members (4)** is the largest bucket with an analysis rule (rank-ts
  item 6: a value's single typed producer); moderate risk.
- **1, 6:** no safe generic rule (packages not installed or unbuilt `noEmit`
  outputs; signatures of reducible callee types). **2** is scope, not analysis.

## Reproduce

```sh
# sweep (both modes, as evidence/rank-ts), then on the dev server:
node evidence/rank-ts-2/scan.mjs "$SWEEP_SCRATCH" "$PYM_SCRATCH/scan.json"
node evidence/rank-ts-2/rank.mjs "$PYM_SCRATCH/scan.json" --by cause > evidence/rank-ts-2/results.json
```
