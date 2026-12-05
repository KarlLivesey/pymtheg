# Module version from a source hash

Command (dev server, from the checkout): `bash evidence/module-version-hash/repro.sh`.
It indexes `test/fixtures/graph-rust`, re-indexes, rebuilds with no source
change, then appends one line to a Rust resolver file and rebuilds.

| step | Rust module version (current / stored) | files indexed | unchanged |
| --- | --- | --- | --- |
| first index | 80+858029530984 / none | 8 | 0 |
| index again | 80+858029530984 / 80+858029530984 | 0 | 8 |
| rebuild, no source change | 80+858029530984 / 80+858029530984 | 0 | 8 |
| rebuild, one Rust line changed | 80+733bf0555b08 / 80+858029530984 | 8 | 0 |

A source change re-analyses the module; an unchanged build keeps the stored graph.
