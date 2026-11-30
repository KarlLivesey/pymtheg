# D24 settlement checks

Follow-up to owner candidate ff1893ad5c3ceef9d25bf5d5264263056e1790aa.
All final checks ran on the pinned development server with Node 24.21.0,
rust-analyzer 1.98.1 (48a229c), rustc 1.98.1 and Cargo 1.98.1.

Commands, each through `pymtheg-dev --name owner-evidence --`:

```sh
npm run build:core
npm run format:check
node --import ./test/isolated-config.mjs --test --test-skip-pattern 'real rust-analyzer' test/graph-rust-toolchain.test.mjs test/graph-rust-toolchain-integrity.test.mjs test/graph-command-toolchain.test.mjs test/graph-library-targets.test.mjs
node --import ./test/isolated-config.mjs --test test/graph-rust-library-owner.test.mjs
```

- Core build and full formatting: passed.
- Focused toolchain/integrity/query/library checks: 92 passed, zero failures,
  cancellations or skips reported. The explicit name exclusion omits the
  existing broad real-rust-analyzer/oracle cases; this is not the full suite.
- Owner regression file: 2 passed, zero failures, cancellations or skips.
  Its real external-dependency route reported `used` and checked blanket
  `Value`, concrete `X`, a generic concrete constructor and a transparent
  identity alias.
- Six focused D24 tests also passed separately before the final run.
- Local and server SHA-256 hashes matched for all four changed production
  files and both regression files. `git diff --check` passed.

The settlement regressions verify applied library query attribution through
`queryGraph`, CLI `formatGraph` and MCP `GraphView`; a kept source-only library
has no toolchain attribution. They check OPEN_DATA removal only on acceptance,
retention of complete route-off data, restoration of cleared parse facts while
preserving a freshly joined offer/trace, and warm route-off rows identical to
a cold source-only index. An actual conditional checkout-name lookup is fed
an external SCIP answer and must keep its complete listed target set.

Two superseded exploratory runs were intentionally interrupted as the scope
and restoration implementation changed. They are not counted as passing
acceptance. No owned Rust tool processes remained after interruption. The
completed final runs above are the acceptance evidence. No full repository
suite or new corpus coverage percentage is claimed.
