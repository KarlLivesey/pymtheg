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

RESULTS_PLACEHOLDER
