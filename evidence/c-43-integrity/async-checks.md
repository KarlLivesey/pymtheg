# C-43 asynchronous cache verification follow-up

Parent candidate: `a9fa3f76d6e660dc87766b5f46ad259bda4e5b88`.

The follow-up streams report-key verification in 64 KiB chunks from one open
file, propagates the existing AbortSignal, and checks the opened file's type
and size, the bytes read and the final size. Report reads retain no full SCIP
buffer. Metadata has a separate 16 MiB bound. Index reads retain and hash one
exact buffer through the same asynchronous reader. Fresh analyzer output reuses
that reader's digest when publishing metadata. Indexing obtains its failure key
from the verified cache load instead of performing a preliminary payload read.

All checks used the pinned development-server environment:

- `npm run build:core`: passed.
- `npm run format:check`: passed.
- Nine focused integrity tests: passed. Deterministic regressions abort warm
  report and index reads after one chunk using an event-loop handshake, verify
  pathname replacement cannot switch the opened file, reject growth during a
  read and reject a sparse oversized file before any payload chunk is read.
  Existing legacy, torn-pair, input-revert and canonical discovery checks remain.

Selected route and cancellation command:

```sh
node --import ./test/isolated-config.mjs --test --test-concurrency=4 \
  --test-skip-pattern='^real rust-analyzer' \
  test/graph-rust-toolchain-integrity.test.mjs \
  test/graph-rust-toolchain.test.mjs \
  test/graph-cli-cancel.test.mjs \
  test/link-cli-cancel.test.mjs \
  test/mcp-cancel-retry.test.mjs
```

The prior [full real-toolchain and oracle evidence](checks.md) is reused as
requested: SCIP decoding, joining and resolution semantics are unchanged.
The explicit skip filter excludes those named real-toolchain cases in this
follow-up run. An initial name-pattern filter included them unexpectedly;
that redundant run was stopped and replaced with the command above.

Result: **69 passed, zero failed, cancelled or skipped** among selected tests.
The final production and regression files were checked byte-for-byte equal to
the server mirror used by this run. `git diff --check` also passed.
