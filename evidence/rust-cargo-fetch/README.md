# Fetching missing Cargo packages

## Command

As in `evidence/rust-no-lock/`: the 19 finished Rust pins, comparing this
branch with `rust-no-lock`, with the server's shared Cargo cache and network.

## Result

Rust Level 2 stays at **49.43%**:
- Symbol keys: 0 changed.
- Cold time: the same or lower on 17 pins; fjall 31 s → 36 s, cortex-m 15 s → 16 s.
- Fetches: dioxus's committed lock pinned 61 packages the cache lacked, and
  `cargo fetch --locked` downloaded them. The committed lock was not written.

Dioxus loses 3 links: `use axum::{body::Bytes, …}` in the fullstack payload
files is now withheld. Three nested test workspaces without a lock
(`packages/playwright-tests/*`) now get Cargo's own resolve, which pins
`bytes` 1.12.2. The root lock pins `bytes` 1.11.1. Dependency edges are
merged across lockfiles and kept only where every lock agrees, so the
`axum → bytes` edge is dropped and the re-export is withheld. That is not a
wrong link. The generic fix is one dependency graph per lockfile (Cargo
resolves each workspace through its own lock), a separate change.

Two copy bugs found on dioxus are fixed:
- A target named without a path (`[[bench]] name = "lock"`) now gets Cargo's
  default file in the copy.
- A manifest that Cargo counts as a member of an enclosing workspace, despite
  `exclude`, gets no derived lock. Cargo writes that workspace's lock instead.

dioxus's `packages/fuzz/fuzz` commits a lock that is out of date with its
manifest. `--locked` refuses it, and the index reports
`dependency-fetch-failed` for it.
