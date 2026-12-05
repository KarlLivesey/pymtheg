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

RESULTS_PLACEHOLDER
