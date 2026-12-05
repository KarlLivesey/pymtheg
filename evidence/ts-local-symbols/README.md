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

## Rule 1: local binding symbols (with rule 2)

| | main | candidate |
| --- | ---: | ---: |
| Level 2, 9 pins (scoreboard) | 88.07% | 91.07% |
| Level 2 without `contains` (diff.mjs) | 87.03% | 90.08% |
| Like-for-like Level 2 (sites on main) | 87.03% | 89.96% |
| Calls and types `local` → resolved | | 11,458 |
| Symbols | 58,657 | 68,639 (+17%: 5,714 constant, 2,597 parameter, 1,437 type, 181 variable, 53 interface) |
| Symbol keys changed / definite links changed or lost | | 0 / 0 |

Per pin, Level 2: zod 94.68 → 96.07, floating-ui 71.13 → 76.32, hono 91.51 →
94.47, oclif 95.11 → 95.70, zustand 83.83 → 93.01, puppeteer 90.84 → 91.74,
react-hook-form 78.53 → 87.51, trpc 90.71 → 92.88, yargs 52.89 → 57.19.
Sample of 30 newly resolved sites: 30 right (destructured hook results,
`useState` setters, callback parameters such as `done`, `next` and `set`,
local types). Cold index, main twice then the rules 1–3 build: hono 75.9 / 65.7 s →
73.4 s, peak 1.64 / 1.53 → 1.41 GB; zod 74.5 / 80.9 s → 86.0 s, peak 2.57 /
2.56 → 2.56 GB (within main's own spread).

## Rule 3: calls through const destructured names

Level 2 is unchanged (the call already resolved to the binding). Against rule 1,
2,915 calls move from the binding to the member: 2,808 checkout members, 106
library members, 1 complete candidate set (`createHash` overloads). Against main,
0 symbol keys and 0 definite links change: module-level destructured bindings
keep their own symbol as the target. Sample of 30 retargeted calls: 30 right
(`await import(...)` exports, `getLogger()` → `Logger.debug`, `useForm()` →
`UseFormReturn.register`, `const { parse } = schema` → `ZodType.parse`).

## Follow-ups: typed destructured parameters and local value references

Nine pins (mermaid, svelte, redux-toolkit, trpc, yargs, hono, zustand,
react-hook-form, floating-ui), main `c3367d19` against the candidate:

| | main | candidate |
| --- | ---: | ---: |
| Level 2, 9 pins (scoreboard) | 89.94% | 89.99% |
| New `references` to local binding symbols | | 2,594 (all resolved) |
| Calls from a typed destructured parameter retargeted to the member | | 92 (90 checkout, 2 library) |
| Symbol keys changed / links lost | | 0 / 0 |

Samples (20 references, 12 retargets) right: `[setValue, subscribe]` hook
dependencies, `.catch(reject)`, `setTimeout(r)`; `onBlur()` from
`ControllerRenderProps`, `responseValidator()` from `Config`, `render()` from
`Props`. Some references reach locals that have a symbol only because a
same-named function is called in the file; the target is still the binding.
