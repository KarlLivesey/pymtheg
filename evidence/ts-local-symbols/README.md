# TypeScript local symbols and value references

Nine TypeScript pins of `sweep/repos-120.json` (zod, floating-ui, hono, oclif/core,
zustand, puppeteer, react-hook-form, trpc, yargs), installed mode, main `070fcfd3`
against each candidate, on the dev server:

```sh
bash evidence/ts-local-symbols/sweep.sh "$PYM_SCRATCH/sw"     # in each build's tree
node scripts/sweep/coverage.mjs --results "$PYM_SCRATCH/sw/coverage.json" --scoreboard score.md
node evidence/ts-local-symbols/diff.mjs MAIN_SWEEP CANDIDATE_SWEEP diff.json 30
```

`diff.mjs` compares every link (except `contains`) and every symbol key of each
pin's main and candidate graphs, and draws a fixed-seed sample of newly resolved sites.

## Rule 2: value references

| | main | candidate |
| --- | ---: | ---: |
| Level 2, 9 pins (scoreboard) | 88.07% | 88.20% |
| Like-for-like Level 2 (sites on main) | 87.03% | 87.03% |
| New `references` sites | | 4,899 (4,896 resolved, 3 `local`) |
| Symbol keys changed / definite links changed or lost | | 0 / 0 |

Sample of 30 new value references: 30 right (callback arguments, shorthand and
property values, decorators, computed keys, imported functions as values).
