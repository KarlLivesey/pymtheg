# TS-WRITE-INDEX evidence

Dev server, shared and under load, so wall times are observations. Main is
`63ae7512`. The build is this branch merged with it. Scripts:
`evidence/ts-split-inferred/{measure,identity,compare}.mjs`.

## Single files from swc (TypeScript-only cold index)

| File | Before (main `526f489b`) | Write index + budget | Final (+ identifier index) |
| --- | --- | --- | --- |
| `swc_ecma_minifier/benches/full/three.js` (1.2 MB) | over 15 min, not finished | 0:36, 521 MB | **0:25.5, 460 MB** |
| `swc_ecma_parser/benches/files/typescript.js` (8 MB) | — | 7:49, 1.36 GB | **1:21, 1.45 GB** |

- **`three.js`.** 9,834 links, 5,685 at Level 2. **3 links are
  `analysis-budget`.** With the write index alone, it still did not finish
  in 15 minutes: 14 open writes are cut on every read, so they never settle.
  `mayWrite` ran 17.8 million times in two minutes. With the budget raised to
  100 million for measurement, the three stopped lookups each ran 28 s
  without finishing.
- **`typescript.js`.** 89,770 links, 78,633 at Level 2, before and after the
  identifier index. 0 links are `analysis-budget`. The 7:49 was in
  `receiver-arms-parameters.ts` `callSiteArms`, which walked the whole file
  once per parameter.

## swc (TypeScript-only cold index, 60-minute limit)

**It still does not finish: the JavaScript heap runs out at 34:16, peak RSS
4.64 GB.** Before this change it was still analysing at the limit.

Trace of the run, heap after a full GC:

| Group | Elapsed | Heap | Results held |
| --- | ---: | ---: | ---: |
| 2,000 of 47,275 | 90 s | 657 MiB | 2,069 |
| 22,000 | 508 s | 854 MiB | 24,485 |
| after `antd.js`, `echarts.js`, `three.js` | 582 s | 944 MiB | 25,501 |

The run then fails inside group 23,017,
`swc_ecma_minifier/benches/full/typescript.js` (11 MB). Analysed alone, that
one file takes 15:00 with a 4.36 GB peak. 86,939 links, 55,671 at Level 2,
none `analysis-budget`. Its time is in the compiler's own flow analysis
(`getTypeAtFlowNode`, `getTypeAtFlowArrayMutation`), not in this module's
walks. Its program alone nearly fills Node's default heap. The roughly
1 GB of results already held from earlier files then takes the run over it.

What remains is outside the object-producer lookups:
- the TypeScript module still holds every result until it returns (memory
  plan T1/T2: hand results over through `emit`);
- a bound on one checker call's flow analysis, which the existing
  instantiation bound (`checker-bound.ts`) does not cover.

## Budget

The most reads by one finished lookup, with no budget:

| Checkout | Reads |
| --- | ---: |
| zustand, hono, zod, yargs | under 1,000 |
| rollup | 7,410 |
| this repository (full checkout with `dist/`) | 638,618 |

244 of this repository's lookups make over 50,000 reads. At a first budget
of 200,000, 175 of its links became `analysis-budget`, so the budget is
10,000,000.

## Identity

`scripts/reindex/cold-once.mjs` with a fixed project id, all modules, main
then the build. Compared with `identity.mjs`, ignoring only the module
version.

| Pin | Links | Rows differing | `analysis-budget` links | Cold, main → build |
| --- | ---: | --- | ---: | --- |
| pmndrs/zustand | 7,652 | 0 | 0 | 0:11 → 0:09 |
| honojs/hono | 75,115 | 0 | 0 | 1:02 → 0:56 |
| colinhacks/zod | 83,344 | 0 | 0 | 1:04 → 0:56 |
| yargs/yargs | 12,871 | 0 | 0 | 0:11 → 0:12 |
| rollup/rollup | 154,575 | 1 Rust link | 0 | 3:06 → 2:56 |
| this repository | 278,776 | 0 | 0 | 5:58 → 4:56 |

After merging main `22d99df7`, all six were checked again against it with
`build:core` builds of both. Every row is identical, rollup included, and
no link is `analysis-budget`. Cold times: zustand 0:08.8 → 0:08.7, hono
0:53.8 → 0:49.2, zod 1:04.0 → 1:01.3, yargs 0:11.2 → 0:12.2, rollup
3:13.6 → 3:31.6, this repository 8:48.4 → 5:56.2.

`npm run test:full` on the merged head `5f5c6819`: 1,362 tests, 0 failures.

In the earlier run, rollup's one differing link was `rust/parse_ast/src/error_emit.rs`. Its
resolution also changes between two cold runs of main, so it is not from this
change: the Rust module is nondeterministic there.
