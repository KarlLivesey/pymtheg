# C-43 integrity review fixes: verification

Base: `b686e17d0d092e7200f4951d39df5038bdddcdb4`.

All builds, formatting and test execution used the pinned development-server
environment, through the existing development helper and route fallback.
The candidate leaves the existing pull request unchanged.

- `npm ci --ignore-scripts`: completed in the isolated server mirror.
- `npm run build:core`: passed.
- `npm run format:check`: passed.
- Focused regression file: seven passing tests. The tests cover canonical
  checkout exclusion before all probes, safe external PATH invocation spelling,
  trusted index and warm query commands, and exact SCIP/metadata binding for
  both default-feature configurations. Cache states model interrupted and
  interleaved publication, legacy entries, missing bytes and external input
  reverts; a pre-aborted fresh run distinguishes misses from cache acceptance
  without starting tools or asserting a wall-clock limit.

Broader targeted command:

```sh
node --import ./test/isolated-config.mjs --test --test-concurrency=4 \
  test/graph-rust-toolchain-integrity.test.mjs \
  test/graph-rust-toolchain.test.mjs \
  test/project-trust.test.mjs \
  test/graph-cli-cancel.test.mjs \
  test/link-cli-cancel.test.mjs \
  test/mcp-cancel-retry.test.mjs
```

Result: **135 passed, zero failed, cancelled or skipped**. This includes the
real rust-analyzer cases, all oracle seeds, trusted-toolchain checks and
cancellation cleanup checks. The production source files in the local candidate
were verified byte-for-byte equal to the server mirror used for these checks.

`git diff --check` also passed. No pull request was created or modified.
