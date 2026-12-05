# TypeScript: named-library special cases removed

Ten TypeScript pins of `sweep/repos-120.json` (nest, vitest, trpc, zod, vite,
redux-toolkit, hono, changesets, oclif, zustand), installed mode, main
`070fcfd3` against this branch, on the dev server:

```sh
node scripts/sweep/run.mjs --manifest PINS.json --installed --local-build . --parallel 4 --scratch "$PYM_SCRATCH/sweep"
```

Level 2 is counted per link as in `evidence/rank-ts/scan.mjs` (resolved, a
library unit with a symbol, a module import, or a named merged global), and
sites are matched by file, kind, name and range.

## Withholds (this pull request)

| Pin | Main | Withheld |
| --- | ---: | ---: |
| nestjs/nest | 95.28% | 95.28% |
| vitest-dev/vitest | 84.46% | 84.39% |
| trpc/trpc | 93.14% | 92.32% |
| colinhacks/zod | 95.72% | 95.69% |
| vitejs/vite | 87.39% | 85.63% |
| reduxjs/redux-toolkit | 83.88% | 83.61% |
| honojs/hono | 94.46% | 94.46% |
| changesets/changesets | 90.01% | 90.00% |
| oclif/core | 97.65% | 97.65% |
| pmndrs/zustand | 85.18% | 85.17% |
| **All ten** | **91.35%** (629,021 / 688,570) | **91.05%** (626,910) |

The zod figure comes from the stacked entry-rule branch, which does not
change zod. This branch's own zod install was unavailable on the retry.

Lost Level 2 links by removal: bundler entry conventions 1,814 (vite, trpc,
vitest, changesets); requested global types the checkout lacks 179 (mostly
redux-toolkit example apps whose `react-scripts` reference is not
installed); test globals now come only from read declarations 92 (vite);
shared-base configs that code names 27 (vite's `tsconfig.base.json`, named
by its declaration bundler config). No definite link changed target. One
site became Level 2: vite `packages/vite/src/types/alias.d.ts` imports
`rolldown`, now one program's library import instead of `ambiguous-project`.
