# Rust source-first reindexing checks

The command tests use the production graph coordinator and a fixture with
fixed SCIP data. The fake rust-analyzer logs every process invocation,
including `--version`, `scip` and `diagnostics`. The fixture has both a
checkout upgrade and a library upgrade. Each source-only result is compared
row for row with a fresh source-only index using the same project identity.

| Step | Rust state | New rust-analyzer launches |
| --- | --- | --- |
| First trusted index | `used` | `--version`, `scip`, `diagnostics` |
| Edit a Rust file, read without sync | `stale`, query rows withheld | 0 |
| Explicit index of the edit | `stale`, current source-only rows | 0 |
| Edit again and query with auto-sync | `stale`, current source-only rows | 0 |
| Next explicit index | `used`, both upgrades restored | `--version`, `scip`, `diagnostics` |
| Change Cargo home configuration and query | `stale`, current source-only rows, no changed checkout files | 0 |
| Next explicit index | `used`, both upgrades restored | `--version`, `scip`, `diagnostics` |
| Repeat explicit index with identical inputs | `used`, cached | 0 |
| Disable the route and edit a Rust file | Route off, current source-only rows | 0 |

Another fixture aborts a source-first pass at the coordinator's Rust
resolution phase. Status reports an incomplete index. The next auto-sync
completes source-only with zero new analyzer launches, and explicit indexing
then refreshes the route. An existing path-dependency fixture also verifies
that a change outside the checkout leaves the next query source-only.

The timeout fixture changes only the fake analyzer's behavior file after
the controlled timeout, keeping the executable unchanged so it tests the
same recorded installation on subsequent queries.

## Dev-server checks

- The core TypeScript build and Prettier check passed.
- Five focused Rust cases passed, covering source-first and external keys,
  cancellation, and the controlled timeout.
- Twenty-four CLI and MCP cases passed, covering process cleanup,
  cancelled checkpoints, run generations and concurrent publication.
- Two real rust-analyzer cases passed, covering a cold workspace with a
  build script and proc macro, and byte-for-byte recovery of route-off data.

## Library preview integration

The integration starts from preview `a3f12e35` and includes asynchronous
cache integrity verification and support for metadata above 16 MiB. The
source-first fixture logs all invocations of rust-analyzer, cargo and rustc.
Checkout edits, external Cargo configuration changes and interrupted
publication all leave the process log unchanged during source-first sync.
An unchanged explicit index verifies the fixture's SCIP payload in one
chunk and launches no tools. A separate fixture removes the probe from a used
completion to exercise older stores. It verifies a source-first pass with
zero tool launches and a successful explicit refresh.

On the pinned dev server, the core build and repository format check passed.
The selected Rust route, integrity, CLI checkpoint, MCP cancellation and
concurrent publication suite passed 88 tests. Two separate real-analyzer
smoke tests also passed. The integrity suite includes the large-metadata
round trip and cancellation at a deterministic SCIP chunk boundary.

## Library owner and provenance merge

Library head `313d490b` supplies the D24 owner proof, query attribution and
route-off restoration. The source-first preview uses Rust module version 52.
The shared fixture retains the library query projection and computes Rust
link counts only when the route reports `used`. The source-first comparison
still compares stored rows against a fresh source-only index after removing
both checkout and library upgrades.

The pinned dev-server core build, repository format check and all 16
selected tests passed on the merged tree. The selection covered
source-first reindexing and older completions, D24 ownership and
provenance, real analyzer route-off restoration, warm cache cancellation
and large metadata, and MCP child cleanup. The earlier 88-test and
two-test runs above record the wider verification of the parent candidate.

## Real external-input regressions

The full run on `ea3d998f` passed 3,805 tests. Its four failures expected a
toolchain answer on the first sync after an external edit. Three received
`stale`, and the build-script fixture's former target was absent.

The four fixtures now cover a Cargo patch, a paths override, a vendor tree
and a build script's declared input. Each first sync reports `stale`,
starts zero child processes and produces the same Rust link rows as a
fresh source-only index. The subsequent explicit index resolves the same
call to the updated implementation.

The pinned-server core build, formatting check and all four selected real
rust-analyzer cases passed, with zero skips.
