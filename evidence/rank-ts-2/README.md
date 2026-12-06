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

## Re-baseline on main `58ffb0c3` (after #298)

The 39 TypeScript pins of `sweep/repos-120.json` other than
`microsoft/TypeScript`, installed mode, 150-minute wall limit (the dev server
ran at a load of about 150 to 190). Denoland/fresh has no install, so it is
scored from its source-only graph.

**Level 2: 3,688,541 of 4,075,289 links (90.51%) on 36 scored pins**, 91.04%
outside the bundle scope. Babel, Effect and pnpm hit the wall limit and are
unscored, so this is not the same pin set as the table above. Each uncovered
link stores one reason, so the only-blocker count equals the links. The route
says where a fix would come from: TS semantics, declaration files, package
source, or the scoreboard's scope. The data, with three samples per bucket,
is in [results-58ffb0c3.json](results-58ffb0c3.json).

| # | Bucket | Links | Only blocker | Cumulative | Route | Top repositories |
| ---: | --- | ---: | ---: | ---: | --- | --- |
| 1 | name from a package whose declarations are not available | 79,418 | 79,418 | 92.46% | declaration files | drizzle 29,510; mui 23,945; ionic 11,832 |
| 2 | sibling workspace package used through an unbuilt entry | 38,105 | 38,105 | 93.39% | package source | directus 15,717; vitest 6,865; TanStack 3,135 |
| 3 | file in the bundle scope (minified bundle) | 33,884 | 33,884 | 94.23% | scope | storybook 31,328; turborepo 1,456; Dexie 731 |
| 4 | member of a value typed any | 30,341 | 30,341 | 94.97% | TS semantics | mermaid 3,603; directus 3,309; ionic 2,826 |
| 5 | no symbol, callee that is an expression (`f(a)(b)`, `obj[key]()`) | 21,831 | 21,831 | 95.51% | TS semantics | mui 12,026; storybook 1,380; t3code 1,270 |
| 6 | no symbol, on the result of another call (fluent chain) | 20,945 | 20,945 | 96.02% | TS semantics | drizzle 9,625; yargs 2,575; Dexie 2,121 |
| 7 | global whose type package is not installed | 19,138 | 19,138 | 96.49% | declaration files | excalidraw 6,288; nest 4,194; fresh 3,009 |
| 8 | no symbol, on `this` | 18,925 | 18,925 | 96.95% | TS semantics | rollup 17,952; drizzle 425; ionic 304 |
| 9 | declaration outside the checkout whose library unit is not identified | 17,010 | 17,010 | 97.37% | declaration files | typescript-eslint 3,870; storybook 2,274; TanStack 1,414 |
| 10 | library member named only by its package | 15,782 | 15,782 | 97.76% | declaration files | mui 3,320; react-hook-form 3,088; floating-ui 1,261 |
| 11 | no symbol, on a global | 14,622 | 14,622 | 98.12% | TS semantics | rollup 5,521; ionic 4,097; nuxt 1,777 |
| 12 | no symbol, elsewhere | 13,227 | 13,227 | 98.44% | TS semantics | drizzle 9,154; Dexie 557; nest 536 |
| 13 | import of a module missing from the checkout | 13,016 | 13,016 | 98.76% | package source | floating-ui 2,509; mui 1,967; directus 1,360 |
| 14 | checkout declaration with no graph symbol | 11,460 | 11,460 | 99.04% | TS semantics | react-router 1,528; mui 1,342; storybook 963 |
| 15 | member whose object producer is not verified | 11,378 | 11,378 | 99.32% | TS semantics | redux-toolkit 2,112; trpc 1,931; react-router 1,121 |

Rule PRs taken from this ranking, each measured against main on the pins
its bucket covers with `evidence/ts-local-symbols/diff.mjs`:

- #329 (bucket 15): `new C()` writes an unannotated declaration's type.
  +305 links on 7 pins.
- #370 (bucket 14): a factory's shorthand local function, proven from its
  declaring file. +381 links on 5 pins.
- #424 (bucket 7): Node is expected but left out of the program; the
  installed `@types/node` says which globals it can merge into. +4,460 links
  (Nest 92.74% to 95.43%).
- Closed for no gain: #377 (members of classes declared in function bodies:
  +56 links for about 1,500 new symbols) and #453 (single-literal-typed keys:
  +2, because the members it finds are in an installed mapped type whose
  unit is not identified).

Buckets 1 to 3 have no safe generic rule: the packages are not installed, or
their builds are undescribed, and bucket 3 is scope. Excalidraw's part of
bucket 7 is a `/// <reference types="react-scripts" />` naming an uninstalled
package, so withholding is correct there.

```sh
node scripts/sweep/run.mjs --manifest TS39.json --installed --local-build . \
  --scratch "$PYM_SCRATCH/installed" --parallel 6 --wall-minutes 150
node evidence/rank-ts-2/scan.mjs "$PYM_SCRATCH" "$PYM_SCRATCH/scan.json"
node evidence/rank-ts-2/rank.mjs "$PYM_SCRATCH/scan.json" --by cause
```
