# Graph toolchain route selection

Base: `add7508e`.

Graph commands filter trusted, configured routes against the first captured
source inventory before checking tool/cache paths or constructing checkpoint
settings. Source presence activates a permitted route; context files alone do
not. Trust and committed-path warnings remain independently reported.

Regression coverage:

- A trusted Go-only checkout with explicit Go false omits `toolchain` on index,
  status and queries, including subsequent explicit index verification.
- Empty, Rust-only, Go-only and mixed inventories select exactly the present
  languages. Missing root manifests provide deterministic unavailable reports
  without requiring installed tools.
- After a used Rust route loses all Rust source, a no-sync query withholds old
  facts. Sync removes the Rust rows and omits the inactive route; subsequent
  queries remain current without launching tool processes.

Validation runs on the pinned development environment. The integrated
clean-machine acceptance gate is a separate manager check.

Checks:

- `npm run build:core`: passed.
- `npm run format:check`: passed.
- `node --import ./test/isolated-config.mjs --test --test-name-pattern
  'captured source inventory|committed toolchain.go false|C-43 source-first:'
  test/project-trust.test.mjs test/graph-rust-toolchain.test.mjs`: 6 passed,
  0 failed, 0 skipped.

The first removal regression incorrectly expected zero links across the whole
remaining Go graph. The assertion now checks the intended property directly:
no Rust symbols or links, and no toolchain provenance in the remaining links.
The corrected regression and all existing source-first cases passed together.

Broader compatibility run:

```sh
node --import ./test/isolated-config.mjs --test --test-concurrency=2 \
  test/project-trust.test.mjs test/graph-command.test.mjs \
  test/graph-command-toolchain.test.mjs test/graph-rust-toolchain.test.mjs \
  test/graph-rust-toolchain-integrity.test.mjs
```

This run loaded the original removal assertion before it was corrected:
148 tests, 147 passed, 1 failed, 0 skipped. The sole failure was that new
zero-total-links assertion, corrected and rechecked above. Every existing test
passed, including the real Go/Rust routes, seven Rust configuration oracle
seeds, trust/tool-path refusal, cache integrity and source-first recovery.
The full 148-test command was not repeated after the test-only correction;
the final focused six-test command passed on the corrected tests.
