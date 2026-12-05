# Module version from a source hash

Command (dev server, from the checkout): `bash evidence/module-version-hash/repro.sh`.
It indexes `test/fixtures/graph-rust`, re-indexes, rebuilds with no source
change, then appends one line to a Rust resolver file and rebuilds, then one
line to a shared graph core file (`src/graph/indexer.ts`) and rebuilds.

| step | Rust version (current / stored) | files indexed | unchanged |
| --- | --- | --- | --- |
| first index | 81+40dc3c7c987e / none | 8 | 0 |
| index again | 81+40dc3c7c987e / 81+40dc3c7c987e | 0 | 8 |
| rebuild, no source change | 81+40dc3c7c987e / 81+40dc3c7c987e | 0 | 8 |
| rebuild, one Rust line changed | 81+63f861a38485 / 81+40dc3c7c987e | 8 | 0 |
| rebuild, one core line changed | 81+74afda552722 / 81+63f861a38485 | 8 | 0 |

The core change also moved the Go (`39+4c1504f6d866` → `39+6350d20e37e6`) and
TypeScript (`99+54766e1e9847` → `99+ae0d214721d5`) hashes. A source change
re-analyses the module; an unchanged build keeps the stored graph.
