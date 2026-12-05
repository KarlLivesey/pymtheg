# One-file re-index: measurements

Command (dev server, from the mirrored tree): `bash evidence/reindex-one-file/measure.sh <label> [vector restic src]`.
Each index runs in a fresh process as the CLI does (`scripts/reindex/index-once.mjs`).
Edits are those of `scripts/reindex/cases.json`; every revert was compared row for row with the cold store.
Timings are wall seconds on a shared server (load average 70–195 during these runs): observations only.

## Baseline: main at 070fcfd3 (5 December 2026)

| Corpus | Cold | Unchanged | Comment | Body edit | New exported function | Revert equals cold |
| --- | --- | --- | --- | --- | --- | --- |
| Vector (Rust, 1,563 files) | 706 | 1.6 | 378 | 286 | 320 | yes |
| restic (Go, 559 files) | 39.5 | 1.2 | 6.0 | 5.4 | 16.2 | yes |
| this repository's `src/` (TS, 605 files) | 61.7 | 1.5 | 17.6 | 36.3 | 36.1 | yes |

What the counters show:

- Unchanged is already fast everywhere (no analysis runs).
- Vector re-decides all 1,563 files after every edit. The body and comment edits fall back to the full pass
  because the edited file's decisions meet a lookup cut (`analyze.rust.fullPass.lookup-cut`; Vector meets
  24,128 cuts per run). The new function falls back because the file's surface changed (`fullPass.surface`).
- restic re-decides one file after a body edit, but 545 of 559 files after a new exported function: every
  directory that imports `internal/errors`, transitively.
- TypeScript extracts one file for the comment edit (scoped), but all 605 for the body edit (declined:
  `receiver walk input`) and the new export (declined: `syntactic surface`).
