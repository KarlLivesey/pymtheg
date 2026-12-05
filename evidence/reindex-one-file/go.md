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

Seeds 41 and 42 ran the first commit (functions only). Seeds 44–46 ran the closure commit. Seed 47 ran the
head after merging main. Kinds come from `random-edits-go.mjs`. `restore` renames a function back to a name
other files call, and `method` adds a method to a struct. Files re-decided come from `resolve.go.decisionFiles`.

| Repository | Seed | Steps equal to cold | Edit kinds (count, files re-decided) |
| --- | --- | --- | --- |
| restic | 41 | 30 of 30 | body ×3 (1), build ×1 (561), comment ×2 (1), embed ×3 (559–560), file-add ×5 (560–562), file-delete ×3 (559–561), gomod ×3 (559–561), import ×1 (559), interface ×3 (561), move ×2 (559–561), restore ×2 (40–57), signature ×2 (40–57) |
| restic | 42 | 40 of 40 | add-export ×1 (8), body ×4 (1), build ×2 (560–561), comment ×3 (1), dot ×4 (560–562), embed ×6 (559–562), file-add ×4 (560–562), file-delete ×2 (560–561), import ×1 (560), interface ×5 (560), restore ×4 (8–35), signature ×4 (8–35) |
| Echo | 46 | 40 of 40 | add-export ×2 (53–54), body ×1 (1), break ×4 (114–115), build ×1 (114), comment ×6 (1), dot ×4 (114–115), embed ×5 (114–115), file-add ×2 (115), file-delete ×2 (114), gomod ×3 (114–115), import ×3 (114–115), interface ×3 (53–85), method ×1 (54), move ×3 (114) |
| restic | 44 | 40 of 40 | add-export ×2 (6–8), body ×1 (1), break ×7 (559–560), build ×1 (559), comment ×4 (1), dot ×1 (560), embed ×4 (560), file-add ×2 (560), file-delete ×1 (559), import ×1 (560), interface ×3 (306–327), method ×2 (6–7), move ×2 (560), restore ×4 (15–560), signature ×5 (15–560) |
| restic | 45 | 40 of 40 | body ×4 (1), build ×1 (559), comment ×9 (1), dot ×2 (559–560), embed ×4 (559–560), file-add ×2 (560–561), import ×2 (559), interface ×5 (310–384), method ×3 (57–84), restore ×4 (7–84), signature ×4 (7–84) |
| restic | 47 | 20 of 20 | add-export ×2 (13–31), body ×1 (1), break ×4 (559–560), build ×1 (559), comment ×3 (1), embed ×1 (560), file-add ×1 (560), file-delete ×1 (559), gomod ×2 (559–560), interface ×3 (306–361), method ×1 (31) |

Tests on the merged head: `graph-go-incremental` passes. On the closure commit, `graph-go-incremental`,
`graph-reindex-equality` and `graph-reindex-kill` pass (11 of 11). `npm run format:check` and `eslint src/graph`
are clean.
