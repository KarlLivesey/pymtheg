# Scoped resolution hand-off: results

Vector, `lib/file-source/src/file_server.rs` (no lookup cut). Timings are `measure.sh` wall seconds on a
shared dev server: observations only.

| Build | Cold | Unchanged | Comment | Body | New `pub fn` | Reverts equal cold |
| --- | --- | --- | --- | --- | --- | --- |
| main 070fcfd3 | (I/O stall) | 1.9 | 63.0 | 58.9 | 226.8 | yes |
| Rust name delta (#250) | 484.4 | 1.5 | 60.4 | 60.6 | 76.7 | yes |
| + hand-off | 398.9 | 1.5 | **36.0** | **35.9** | **56.9** | yes |

The resolution phase no longer runs a pass of its own after a scoped Rust analysis: the analysis phase's
check over the same records already resolved the scope. A body edit still costs one analysis pass and one
resolution pass, each of which rebuilds the project-wide Rust setup.

## Scripted edit sequences

Command: `random-edits.mjs … --scoped-mix --name-delta`, run on the hand-off commit.
In this table 0 files re-decided means the resolution was handed over (`resolve.rust.handedOver`).

| Repository | Seed | Steps equal to cold | Edit kinds (count, files re-decided) |
| --- | --- | --- | --- |
| ripgrep | 56 | 20 of 20 | body ×2 (0), call ×4 (0–102), comment ×8 (0–102), derive ×2 (102–103), export ×1 (0), method ×1 (0), mod-add ×1 (103), unexport ×1 (0) |
| redb | 57 | 20 of 20 | add-import ×1 (99), add-macro ×1 (99), body ×2 (0), call ×3 (0), cfg ×1 (98), comment ×9 (0), method ×1 (0), mod-add ×1 (99), remove-import ×1 (98) |

Tests: `graph-rust-reindex`, `graph-reindex-equality` and `graph-reindex-kill` pass (14 of 14).
