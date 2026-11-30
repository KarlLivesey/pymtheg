# C-43 large-metadata follow-up

Parent candidate: `98061c0648fc587eb915439626cdaf64d1b09973`.

Removed the reader-only 16 MiB metadata cap. The producer has no matching cap,
so it could publish a record that every subsequent warm query rejected. Metadata
continues through the asynchronous, abort-aware reader on one open file, bounded
by that opened file's size and checked for growth and truncation. It retains the
existing in-memory JSON decode. SCIP retains its 1 GiB limit and 64 KiB streamed
verification. No failure-key behavior was changed.

The added regression serializes writer-shaped metadata above 16 MiB, verifies
index cache reuse and exact retained data, checks that the reported index key
matches the warm key, and repeats unchanged warm checks. A cache miss aborts
before fresh toolchain work, making regressions deterministic. Existing chunk
abort, opened-file replacement, growth, oversize and integrity checks also run.

Pinned development-server checks:

- `npm run build:core`: passed.
- `npm run format:check`: passed.
- Integrity file: 10 passed; zero failed, cancelled or skipped.

The final test callback was tightened to abort on an unexpected cache miss;
the integrity file and formatting of changed source/test files were checked
again after that change. No pull request edits or pushes were made.
