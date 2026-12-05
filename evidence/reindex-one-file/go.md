# Go name delta: results

Builds: main at 070fcfd3, and this branch.
Timings come from `measure.sh` (wall seconds) on a shared dev server, so they are observations only.

| restic (559 files), `internal/errors/errors.go` | Cold | Unchanged | Comment | Body | New exported function | Reverts equal cold |
| --- | --- | --- | --- | --- | --- | --- |
| main | 39.5 | 1.2 | 6.0 | 5.4 | 16.2 (545 files re-decided) | yes |
| branch | 46.5 | 0.9 | 4.4 | 5.0 | **5.4** (the file's directory) | yes |

What changed, as the counters show:

- **New exported function.** On main the edit re-decides every directory that imports `internal/errors`,
  transitively. On the branch it re-decides the changed directory and the files that spell the name.
- **Other declarations.** Edits to types, methods, fields, variables and constants used to force the full pass
  through the global hash. They now follow names too:
  - a declaration whose facts mention a changed name joins the names;
  - a changed method brings in the method names of every interface with that name, and re-decides each
    directory with a method of those names.
- **Still the full pass:**
  - embedding of a changed name, receiver or interface;
  - package, import or build changes;
  - files added or removed.

## Scripted edit sequences

Command: `random-edits.mjs <dist> <scratch> <repo> <seed> <n> <out> [--more-go] --name-delta`.
After every step it compares the incremental store with a cold index of the same tree, row for row.

RESULTS_PLACEHOLDER
