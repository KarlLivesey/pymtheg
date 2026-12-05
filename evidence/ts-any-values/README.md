# TypeScript: members of `any` receivers from what flows in

Nine TypeScript pins of `sweep/repos-120.json` (mermaid, svelte, redux-toolkit,
trpc, yargs, hono, zustand, react-hook-form, floating-ui), installed mode, main
`39270252` against the candidate, on the dev server:

```sh
bash evidence/ts-any-values/sweep.sh "$PYM_SCRATCH/sw"   # in each build's tree
node scripts/sweep/coverage.mjs --results "$PYM_SCRATCH/sw/coverage.json" --scoreboard score.md
node evidence/ts-local-symbols/diff.mjs MAIN_SWEEP CANDIDATE_SWEEP diff.json 30
```

| | main | candidate |
| --- | ---: | ---: |
| Level 2, 9 pins (scoreboard) | 89.55% | 89.59% |
| `any-receiver` calls resolved | | 215 (58 checkout, 157 library) |
| Symbol keys changed / definite links changed or lost | | 0 / 0 |

Sample: 30 newly resolved checkout calls and 15 library calls, all right
(`let db` assigned only `new ErDB()`; `g` only `new graphlib.Graph(…)`; a JSDoc
`@param {any} element` called only with elements; `excluded` passed only array
constants).

Most `any` receivers left (7,000 on these pins) are parameters of exported
functions (mermaid's d3 helpers) or values from untyped test helpers (yargs):
their callers are not all visible, so they stay unknown. Bucket 13 on these pins
(svelte 4,359, redux-toolkit 2,122) stops in `memberWrites`: writes to an
object-literal member that escapes cannot be enumerated.
