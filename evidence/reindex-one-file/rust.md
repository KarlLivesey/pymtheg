# Rust name delta: results

Builds: main at 070fcfd3, and this branch.
Timings come from `measure.sh` (wall seconds) on a shared dev server under load. Main and branch ran side
by side, so the figures are observations only.

| Corpus, edited file | Build | Cold | Unchanged | Comment | Body | New `pub fn` | Reverts equal cold |
| --- | --- | --- | --- | --- | --- | --- | --- |
| ripgrep, `crates/matcher/src/lib.rs` | main | 86.6 | 0.8 | 13.1 | 10.7 | 29.7 | yes |
| | branch | 84.9 | 0.7 | 14.4 | 11.2 | **17.8** | yes |
| redb, `src/types.rs` | main | 135.8 | 0.9 | 22.8 | 19.8 | 37.9 | yes |
| | branch | 128.9 | 0.7 | 29.5 | 19.5 | **21.6** | yes |
| Vector, `lib/file-source/src/file_server.rs` | main | (1,408, I/O stall) | 1.9 | 63.0 | 58.9 | 226.8 | yes |
| | branch | 484.4 | 1.5 | 60.4 | 60.6 | **76.7** | yes |
| Vector, `src/http.rs` | main | 705.9 | 1.6 | 378.4 | 286.0 | 320.1 | yes |
| | branch | 462.1 | 1.6 | 250.1 | 235.4 | 236.9 | yes |

What the counters show:

- **New `pub fn`.** On main this runs the full pass (`fullPass.surface`). On the branch it re-decides one file
  (`resolve.rust.decisionFiles` 102 → 1 on ripgrep).
- **`src/http.rs`.** Its own decisions meet lookup cuts, so both builds use the full pass for every edit
  (`fullPass.lookup-cut`).
- **How common cuts are.** A seeded sample of 30 Vector files, each decided alone (`cut-probe`), met a cut in 8.
  The other 22 can take the scoped path.
- **Cost of a scoped Vector edit.** About 60 s. Each pass (analysis, resolution check, resolution) rebuilds the
  project-wide Rust setup, about 8–14 s per pass here, to decide one file's few hundred links.

## Scripted edit sequences

Command: `random-edits.mjs <dist> <scratch> <repo> <seed> <n> <out> [--scoped-mix] --name-delta`.
After every step it compares the incremental store with a cold index of the same tree, row for row.

Seeds 51 and 52 ran the name-delta commit, and seed 55 the head after merging main. `export` adds a `pub fn`,
`unexport` removes one, `method` adds a method to an impl block, and `restore` renames a function back to a name
other files call. Files re-decided come from `resolve.rust.decisionFiles`. A whole-project count means the full
pass: a lookup cut, or a change of a kind the delta does not cover.

| Repository | Seed | Steps equal to cold | Edit kinds (count, files re-decided) |
| --- | --- | --- | --- |
| ripgrep | 51 (`--scoped-mix`) | 30 of 30 | add-macro ×2 (1), body ×8 (1–102), call ×4 (1–102), cfg ×1 (102), comment ×12 (1), export ×2 (1), unexport ×1 (1) |
| redb | 51 (`--scoped-mix`) | 30 of 30 | add-import ×1 (98), add-macro ×1 (1), body ×9 (1–98), call ×6 (1–98), cfg ×1 (98), comment ×8 (1), export ×2 (1), method ×2 (1) |
| ripgrep | 52 | 30 of 30 | add-import ×3 (102), add-macro ×3 (1), body ×4 (1), comment ×8 (1), export ×2 (1), file-delete ×1 (102), method ×2 (1), mod-add ×1 (103), remove-import ×2 (102), restore ×1 (4), signature ×3 (2–102) |
| ripgrep | 55 | 15 of 15 | add-import ×1 (102), add-macro ×1 (102), body ×2 (1–102), change-macro ×1 (5), comment ×4 (1), derive ×1 (102), file-delete ×1 (102), mod-add ×1 (103), remove-import ×1 (102), signature ×2 (3) |

Tests on the merged head: `graph-rust-reindex` and `graph-reindex-equality` pass (11 of 11).
`npm run format:check` and `eslint src/graph` are clean.
