# M-1 evidence

See `docs/changes/M-1.md`. Pairs: base `fcac426b`, head `93159408`.
Mutants and suite: `f21ae4ae`. Dev server, Node 24.21.0 at its default
heap, Go 1.27.4.

- `index-one.mjs`: one cold index of a checkout, with the Go toolchain route
  off (`source`) or on (`toolchain`), in its own process.
- `pair.mjs`: indexes each pin with the base and the head build in both
  modes and compares the two stores row for row in SQLite.
- `pairs.jsonl`: one line per pin and mode: whether the stores are
  identical, per-table row counts, Go link counts (all, with a target,
  decided by the toolchain), the toolchain's report notes, analysis and
  resolution error counts, and whether the pin's checkout stayed clean.
  The `go` path in the notes is replaced by the pinned version.
- `mutants.sh`, `mutants.txt`: each rule of `toolchain-route.ts` mutated
  in turn; the focused tests must fail.
- `suite.txt`: format check, type check and `npm test`.

Reproduce (pins from `scripts/reindex/fetch.mjs`, dependencies fetched with
`go mod download` into `$GOMODCACHE`):

    node evidence/m-1/pair.mjs <base dist> <head dist> <pins> <out> 6 <pin>...
