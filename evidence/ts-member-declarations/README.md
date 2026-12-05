# TypeScript: calls through a member of a written receiver type

Nine TypeScript pins of `sweep/repos-120.json` (mermaid, svelte, redux-toolkit,
trpc, yargs, hono, zustand, react-hook-form, floating-ui), installed mode, main
`727fdbeb` against the candidate, with `evidence/ts-any-values/sweep.sh` and
`evidence/ts-local-symbols/diff.mjs` as in those notes.

| | main | candidate |
| --- | ---: | ---: |
| Level 2, 9 pins (scoreboard) | 89.99% | 90.63% |
| svelte | 91.51% | 95.87% |
| `receiver-unverified` calls resolved | | 3,554 (svelte 3,541, redux-toolkit 11, react-hook-form 2) |
| Symbol keys changed / definite links changed or lost | | 0 / 0 |

724 svelte calls (`new window.MouseEvent` through `typeof globalThis`) change
from `receiver-unverified` to `local` and stay unresolved.

Sample of 30 newly resolved calls, all right against the pinned source:
`assert.htmlEqual` and `assert.ok` from svelte's `test({ test({ assert }) … })`
(the `Assert` and `NonAssertingMethods` signatures of the suite each sample
imports), `api.internalActions.onFocus` (`internalActions: InternalActions`,
`ListenerActions.onFocus`), `form.fieldArray.append` (`UseFieldArrayReturn`),
`renderer.createFragment` (`Renderer`).

The first form of the rule (any declared member when the walk gives up) failed
C-41's two-producer test: `list.reduce(…)`, `either(a, b)`, `await load(…)` and
`Promise.all` give a reduced type, not a written one, so the receiver's own type
must be written.
