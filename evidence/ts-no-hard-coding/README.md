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

## Declared entries through the package's tsconfig emit (stacked pull request)

Same pins and commands, this branch against the withholds branch: hono
94.46% → 95.18% (+524), redux-toolkit 83.61% → 83.74% (+74), the other
eight unchanged. All ten against main: 91.35% → 91.13% (627,508 / 688,570).
No definite link lost or changed target.

Wrong-link sample: 30 of the 598 newly resolved sites, drawn with an LCG
seeded 20261205 (27 hono, 3 redux-toolkit). All 30 are right. Each names the
declaration of the imported name, reached through the source file that the
manifest-declared output is emitted from. Hono's `tsconfig.build.json`
emits `src/` into `dist/types/`, and its `exports` declare
`./dist/types/index.d.ts`, `…/helper/websocket/index.d.ts`, `…/types.d.ts`,
`…/helper/conninfo/index.d.ts` and `…/helper/ssg/index.d.ts`. Targets checked
in source: `Hono.get`/`post`/`request` (`src/hono-base.ts:121,122,518`),
`Context.text`/`json` (`src/context.ts:700,726`), `WSContext`,
`WSReadyState`, `defineWebSocketHelper` (`src/helper/websocket/index.ts`),
`Env` (`src/types.ts:30`), `GetConnInfo` (`src/helper/conninfo/types.ts:45`),
`FileSystemModule` (`src/helper/ssg/ssg.ts:34`). Redux-toolkit's
`tsconfig.base.json` has rootDir `src` and outDir `dist`. Its `exports`
declare `dist/index.d.ts`, `dist/query/index.d.ts` and
`dist/query/react/index.d.ts`. Targets: `createApi`
(`src/query/react/index.ts:18`) and `ReducerCreators.reducer`
(`src/createSlice.ts:383`).

The bundler-built packages in vite, trpc and vitest declare no emitting
tsconfig, so their 1,814 convention links stay withheld.

## Configs an extends chain names (follow-up pull request)

The `**/typescript-config/*.json` capture pattern is gone. The module names
the files that captured configs' `extends` reach, and the core captures them
to a fixpoint (`followContexts`). Main `12a4ce45` against this branch, same
commands. The ten pins above are identity-neutral: 627,508 / 688,570 Level 2
(91.13%) on both, with no site changing Level 2 state or target. Turborepo
goes from 76.14% to 76.34% (40,699 to 40,804 of 53,453): nothing is lost and
105 links are gained. Its 61 shared configs that the pattern matched are now
followed. Ten more are captured, among them kitchen-sink's
`@repo/typescript-config`, which lives in `packages/config-typescript`. The
gained links were `incomplete-config` and now take the compiler's answer under
the complete config. A sample of 12 (seed 20261205) checked out: explicit
imports of `@jest/globals`, supertest, express and react, and checkout modules.

Reproducer for freshness: a `tsconfig.json` extends `./settings/base.json`,
which no pattern matches. After indexing, the base is captured
(`followedBy: typescript`), and the call resolves through its `paths` to
`right.ts`. After the base is edited, `graph status --json` lists
`settings/base.json` (`change: context`) under `staleFiles`. The next index
resolves the call to `service.ts`.
