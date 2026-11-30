# Trust remains an independent graph state boundary

Follow-up base: `5275e7dd`.

Filtering absent-language routes made every no-tool registry use the same
`toolchains: "disabled"` settings across trust changes. That accidentally
allowed an index session to retain state across a change of effective trust.

Command settings now include the effective trust enum independently of active
routes. The existing checkpoint fingerprint and session scope therefore both
change when effective trust changes. Only `trusted`, `source-only` or
`unanswered` is added; no local answer details are copied into this field.
Trust reporting and language inventory filtering are unchanged.

Older checkpoints lack this settings field and require one safe sync to
recalculate their fingerprint. Until then they cannot claim current completion.
The graph storage schema does not need migration.

The original trust-change retained-state test is unchanged. An additional
regression covers trust transitions without source edits: no-sync reports an
incomplete checkpoint, sync republishes completion, and the next unchanged
query reuses it even though no toolchain route is active.

Validation on the pinned development environment:

- `npm run build:core`: passed.
- `npm run format:check`: passed.
- Full `project-trust`, `graph-index-session` and
  `graph-command-trust-fingerprint` test files: 62 passed, 0 failed, 0 skipped.
- Focused `C-43 source-first:`, `captured source inventory` and
  `committed toolchain.go false` tests in the Rust route and trust test files:
  6 passed, 0 failed, 0 skipped.

```sh
node --import ./test/isolated-config.mjs --test --test-concurrency=2 \
  test/project-trust.test.mjs test/graph-index-session.test.mjs \
  test/graph-command-trust-fingerprint.test.mjs
node --import ./test/isolated-config.mjs --test \
  --test-name-pattern 'captured source inventory|committed toolchain.go false|C-43 source-first:' \
  test/project-trust.test.mjs test/graph-rust-toolchain.test.mjs
```

The full package suite and integrated acceptance gate are separate manager
checks; neither was rerun for this follow-up.
