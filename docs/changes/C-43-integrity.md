# C-43: tool discovery and cache integrity review fixes

The Rust installation probe applies D22's existing canonical checkout guard to
rust-analyzer found on PATH as well as explicit paths, before any subprocess is
started. Indexing and warm graph queries pass the checkout root to the probe.
External tools keep their original invocation spelling for rustup proxy dispatch.

Cached metadata now carries the SHA-256 digest of the exact SCIP bytes it
describes. Index reuse and report freshness checks capture and verify the same
pair. An interrupted publication or interleaved writers can leave a cache miss;
they cannot make metadata for one index authorize bytes from another. Readers
never unlink a rejected pair, which could already belong to another writer.
Legacy entries without a digest are misses, and the route version changes to
invalidate previously stored report keys. Restoring an external input cannot
make an unmatched pair reusable. Publication still uses temporary files and
atomic renames; this provides integrity, not guaranteed retention after a crash.

The focused regressions exercise canonical discovery, trusted graph commands,
safe external PATH tools, legacy records, interrupted and interleaved publication
states, input reverts, and the indexing and report read paths for both feature
configurations. Verification results are recorded in
[evidence](../../evidence/c-43-integrity/checks.md).
