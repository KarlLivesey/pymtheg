# C-94 · Named TypeScript imports in D20 credits

D20 credits a module or package link when the whole module is the
referent and its unit is known. The current refresh inventory groups
imports by language, kind, outcome and reasons. It loses the syntax
that distinguishes a named binding from a module reference.
[Scoring decision](../../docs/decisions.md#d20-an-import-of-a-library-module-counts-when-it-names-the-module)

The audit read the retained exact Effect, Fresh, TanStack Query,
Drizzle and Material UI graphs. It verified their checkout receipts
and reconciled every counted credit with the corresponding export.
Each counted link has a library unit, a null symbol and an empty
reason list.

| Pin and mode | Exported credits | Module specifiers | Star bindings | Named bindings | Directives |
| --- | ---: | ---: | ---: | ---: | ---: |
| Effect, installed | 1,259 | 978 | 255 | 23 | 3 |
| Effect, source only | 1,275 | 1,010 | 262 | 0 | 3 |
| Fresh, source only | 264 | 219 | 45 | 0 | 0 |
| TanStack Query, installed | 2,882 | 2,811 | 68 | 3 | 0 |
| Drizzle, installed | 977 | 923 | 50 | 4 | 0 |
| Material UI, installed | 50,360 | 37,439 | 12,875 | 46 | 0 |

At least 76 links on the audited installed graphs name a binding
whose member target is missing. The audit treats directives and
bindings whose stored spelling is `*` as separate groups. Exact
classification of all such bindings needs a stored module-reference
fact or the source syntax at the stored range. The table reproduces
the exports as measured and does not recalculate the cohort score.
[Structured receipt](d20-imports.json)

Run on the pinned server against an existing completed sweep. The
comparison reads the SQLite stores through their verified attempt
receipts.

```sh
node evidence/c-94/audit.mjs "$SWEEP_SCRATCH" "$RESULTS_JSON" "$EXPORT_JSON"
```
