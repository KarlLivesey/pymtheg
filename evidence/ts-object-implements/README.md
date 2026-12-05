# TypeScript: object-literal function values implement declared members

Nine TypeScript pins of `sweep/repos-120.json` (mermaid, svelte, redux-toolkit,
trpc, yargs, hono, zustand, react-hook-form, floating-ui), installed mode, main
`507da04b` (with the two-state link model, #232) against the candidate, with
`evidence/ts-any-values/sweep.sh` and `evidence/ts-local-symbols/diff.mjs`.

| | main | candidate |
| --- | ---: | ---: |
| Level 2, 9 pins (scoreboard) | 91.64% | 91.64% |
| New `implements` links with a target | | 376 (303 checkout, 73 library) |
| Symbol keys changed / definite links changed or lost | | 0 / 0 |

The first run also emitted 21 `implements` links with no known target (a
member with no graph symbol, an unidentified library unit); those are now
withheld (re-checked on zustand, svelte and trpc).

Sample of 30 new links, all right against the pinned source: `getItem` in an
object returned as `PersistStorage`, `css` in a JSDoc-typed `TransitionConfig`,
`fn` in floating-ui `Middleware` objects, `mkdir`/`writeFile` in a
`FileSystemModule`, `setQueriesData` in `TRPCQueryUtils`.
