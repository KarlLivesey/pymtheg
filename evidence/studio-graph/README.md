# Studio code graph: first view

Before: Studio had no code graph screen (README "Not built yet").

After: `pymtheg graph index --root <project>`, then `pymtheg studio <project>` →
**Code graph**, driven headless (Chromium for the pinned Playwright) at
1440×900. Screenshots per project: `1-root` (project level, nothing
selected: most connected, strongest ties), `3-folder` (one folder),
`5-symbol` (a file's declarations with one selected: links by kind, source).
`self` is this repository's `src`, `web`, `test` and `docs`.

Timings on the shared dev server (load 100–150; observations, not limits).
"Links" is the first open after an index, which reads the per-index aggregate.

| Project | Files | Links | Nodes painted | Links painted | Folder | File |
| ------- | ----- | ----- | ------------- | ------------- | ------ | ---- |
| restic  | 559   | 64k   | 1.1 s         | 1.9 s         | 0.15 s | 0.4 s |
| nest    | 2.4k  | 173k  | 1.2 s         | 3.5 s         | 0.27 s | 0.3 s |
| self    | 1.3k  | 139k  | 1.5 s         | 2.9 s         | 0.06 s | 0.25 s |
| Vector  | 1.6k  | 408k  | 1.5 s         | 8.6 s         | 0.21 s | 0.4 s |

Across runs under heavier load, Vector's first links paint ranged 7–33 s;
nodes 1.5–6 s.

## Focus

Search a declaration, then **What this touches** (2 links away) and **What
touches this**: `6-touches`, `7-touched-by` for restic (`NewIndex`) and Vector
(`TopologyPieces`). Observed: restic 0.5 s and 0.8 s, Vector 0.8 s and 1.0 s.

## Plan over the code

The sample shop service with plan version "Checkout": four planned items,
two linked to code (`R1` → `ComputeTotal`, `R2` → `NewCart`), two not built.
`plan-1-project`: planned-only items drawn dashed, plan tags on nodes, progress
by group. `plan-2-folder`: `service/pricing` with plan tags. `plan-3-symbol`:
`ComputeTotal` with its planned note beside its code note.
## Store-backed folder levels

Folder levels read a rollup kept in SQLite beside the graph (per-file
declaration counts and links per file pair), not memory. Vector, two Studio
sessions in a row (`/api/code-graph/*`, load ~90): first session root links
28 s (rollup build), then root links 0.16 s, `src` 0.13 s, `src/sinks` 0.07 s,
root nodes 0.6 s. Rollup file 4.2 MB.

## Planning from the graph

`planning-4-plan-form`: **Plan something here** at the project level (a
component "Tax table" that supports "Price the cart"). `planning-5-planned`:
after **Add to the plan**, the item is a planned node with its note and
connection, in the open version (2 of 5 built).

## Drift

`drift-6-drift`: with R5 "Tax rules" linked to `taxFor` and the plan saying
"Price the cart depends on Build a cart": the code's `ComputeTotal → taxFor`
call is a connection the plan lacks; the planned dependency is one the code
lacks.

## Planned connections

`plan-7-planned-edges`: "Refunds depends on Discount codes" and "Discount
codes supports Price the cart" drawn as dotted plan-coloured edges, between the
two planned nodes and to `service/` (which holds the built item).
