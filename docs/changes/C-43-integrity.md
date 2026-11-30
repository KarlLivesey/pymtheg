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

## Async cache verification follow-up

Report-key verification now streams the SCIP digest asynchronously in 64 KiB
chunks on one open file, using the command's AbortSignal. It retains only a
chunk buffer for the payload. Both report and index reads check the opened
file's type and size, bound the bytes actually read, reject size changes, and
close the file on success, cancellation or failure. Metadata uses the same
abort-aware, opened-file read without an artificial size cap, preserving sizes
supported by the writer and the existing in-memory JSON decode. Index reads retain
exact verified bytes in one buffer and check cancellation between chunks.

Indexing receives the cache-input key from that same verified load instead of
pre-verifying the full payload. Failure notes preserve the warm query's key,
and aborts propagate instead of being converted to misses. Deterministic tests
abort both read modes at the first chunk, replace a pathname during hashing,
grow an open file and reject a sparse oversized file before reading a chunk.
Follow-up checks are recorded in [evidence](../../evidence/c-43-integrity/async-checks.md).

The large-metadata follow-up verifies that a record larger than 16 MiB round-trips
through index reuse and repeated report-key checks. Its checks are recorded in
[evidence](../../evidence/c-43-integrity/large-metadata-checks.md).
