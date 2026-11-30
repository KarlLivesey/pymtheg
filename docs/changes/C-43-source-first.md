# C-43 part 3 — Rust source-first reindexing

The source-first preview uses Rust module version 52.

When recorded inputs change after a trusted Rust index reports `used`, the
first sync publishes current source-only rows and reports `stale`. It starts
zero Rust toolchain processes, including version probes. Later automatic
syncs continue to publish source-only answers. The next explicit
`pymtheg graph index` or MCP `code_graph` index can refresh the trusted route.
Cold runs, and retries following a partial or unavailable run, can run the
toolchain as before.

The Rust route compares the existing source, context and external-input keys
with the ownership baseline's recorded key. It reuses the trusted version
probes only while the discovered tools, pinned sysroot binaries, rustup
settings and relevant environment match. Changes that a wrapper makes
without changing those inputs are outside this check. A used completion
from an earlier version with no recorded probes takes the source-first path.

A check-only index verifies and retains SCIP bytes in one cancellable read.
The query freshness check streams the verification. If that check already
invalidated the ownership baseline's key, the index goes directly to source
analysis. An explicit refresh can rebuild a missing or invalid cache.

Source-first reuses Rust's full source-only analysis on the current snapshot.
The same analysis clears checkout upgrades, confirmations and library offers
when the route is switched off. The last published Rust route is remembered
in the command completion transaction, so an interrupted run cannot make
recovery look like a first index. A no-sync query with known stale Rust
toolchain rows reports the graph incomplete and withholds query results.
Status and no-sync do not probe external toolchain inputs.

[Deterministic fixtures and dev-server checks](../../evidence/c-43/source-first.md)
