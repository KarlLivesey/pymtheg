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

Rollup's one differing link is `rust/parse_ast/src/error_emit.rs`. Its
resolution also changes between two cold runs of main, so it is not from this
change: the Rust module is nondeterministic there.
