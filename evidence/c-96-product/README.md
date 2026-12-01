# C-96 production verification

The comparison base is `0855aa70503c1bc81b28b620d6059f9d83344e92` (landed C-98).
The first commit, `3c5f21f2`, applies only the two C-95 helper
provider-absence checks. The second implements the narrowly scoped
presence proof and increments the Rust module version to 58.
The scratch diagnostics remain separate
(`8a268fff` for the provider proof and compiler history, `c492ab0c` for
the full scratch pipeline). [Production contract](../../docs/changes/C-96.md)

## Pinned verification

The exact production source passed the core build, format check and all
369 targeted tests. The pinned Rust 1.98.1 harnesses passed all 24 parser
and compiler boundary cases plus 10 procedural-dispatch controls.
For each of the C-95-only and production builds, all 44 C-93 comparisons
and all 128 derive-helper and macro-use comparisons matched main.
Exact ripgrep matched every stored row, including 39,819 links,
24 checkout candidates and 8,159 library targets.
[Build inputs](build.json) · [Tests and differential receipts](verification.json)

## Exact pnpm pin

| Mode | Whole sweep | Cold index | Warm index | Files unchanged on warm | Rust Level 2 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Source-only | 2,191.608 s | 2,162.560 s | 3.122 s | 5,469 | 629,989 / 1,325,299 |
| Installed declarations | 2,409.054 s | 2,358.533 s | 2.863 s | 5,469 | 629,989 / 1,325,299 |

Both graphs completed and were scored by the standard exporter.
Cold and warm returned exit 2 for one partial CommonJS file,
`pnpm/tasks/ecosystem-e2e/webcontainer/run.mjs`. Both synchronizations
completed with zero failed files and zero read, analysis or resolution
errors. Installed mode used pnpm 12.25.1. Both modes have 60,376
assumption-backed Rust Level 2 links and 14,385 TypeScript Level 2 links.

The two production modes match on all 1,343,923 normalized stored links,
including the exact checkout targets, stored candidates, library identities
and link notes. Every mode in the production and retained scratch comparison
admitted the same 42 registration roots. Of these, 37 are under `pnpm/`
and five are under `pnpr/`.

Compared with the retained scratch pipeline, both production modes have
the same 353 changed Rust rows in 11 files of `pnpr`. All 353 rows were
unresolved in scratch. Of those, 87 now have a checkout target and 18 have
a library target. The other 248 remain unresolved with changed notes.
Every prior definite target and stored candidate set is preserved.
The receipt lists every affected file and note class. The full row
differences and four completed stores are retained outside Git.
[Completed sweeps and row audit](pnpm.json)

The first pair of attempts was manually stopped during cold parsing
when the Cargo target guard was corrected. The runner recorded the
cancellation as `wall-limit`, with each attempt under 323 seconds.
Both attempts are unscored and retained in scratch. The table and
graph audit use the corrected source.

The retained scratch experiment used a base before C-98. On this pin
C-98 verifies the leading-parent path in the integration test
`pnpr/crates/pnpr/tests/oci_registry.rs`, which reads the same
`StripedLocks` implementation as the library. A reduced control uses
that exact source file, preserves the paired registration, and switches
only C-98's compiled predicate in a disposable build. The test's
constructor call goes from a missing verified module layout to the
exact declaration in `src/server/striped_locks.rs`.
[Path control](shared-path.json) · [Pinned test declaration](https://github.com/pnpm/pnpm/blob/ca0618973bc421cbf8a76e30d897ecf43d12029c/pnpr/crates/pnpr/tests/oci_registry.rs#L34)
· [Pinned library declaration](https://github.com/pnpm/pnpm/blob/ca0618973bc421cbf8a76e30d897ecf43d12029c/pnpr/crates/pnpr/src/server.rs#L266)

## Reproduce

Use the pinned dev server with isolated scratch and locked build
dependencies. The benchmark selects the single pnpm manifest row and
checks its commit `ca0618973bc421cbf8a76e30d897ecf43d12029c`. Each mode uses
the default Node heap and a separate 3,600-second wall limit, checkout,
and config/cache home. Installed mode uses the tracked install procedure.
Both Rust routes are source-only.

```sh
npm run build:core
npm run format:check
bash evidence/c-96-product/replay.sh bare
bash evidence/c-96-product/replay.sh installed
node evidence/c-96-product/audit.mjs \
  "$PYM_SCRATCH/production" "$RETAINED_SCRATCH_PIPELINE" "$PYM_SCRATCH/differences.jsonl"
```

The retained scratch snapshot needs both modes' `run.json` and
`export.json`, the cold and warm index outputs, and the completed
warm stores in their original relative locations. The audit opens the
completed stores read-only. It matches sites by file,
module, kind, origin, UTF-16 range, written name, and the exact source
declaration, then compares multisets at repeated sites. The exact checkout
target key includes module, file, kind, identity, ordinal, range and status.
The comparison checks stored candidate kinds, library identity and evidence,
resolution, and link notes. Project-specific IDs are replaced with the
matching declaration keys, including IDs in Rust diagnostic target hints. The raw difference file stays in scratch.

For the small differentials, build the base, the C-95 first commit,
and the C-96 production source independently. Run
`prepare-comparison.mjs "$REFERENCE"` in an isolated copy of the base
to generate two drivers from the landed C-93 comparator. Use the
forward and reversed decision orders from that comparator. Use a fresh
copy of ripgrep at `178cc027e283fd965cb72d0a7395b219eada170c` per comparison.

```sh
node "$PRODUCT/evidence/c-96-product/prepare-comparison.mjs" "$REFERENCE"
cd "$REFERENCE"
node evidence/c-93/compare-c96.mjs dist "$FIRST/dist" "$FIRST_ROWS" "$FIRST_RIPGREP"
node evidence/c-93/compare-c96-helpers.mjs dist "$FIRST/dist" "$FIRST_HELPERS"
C96_VERSION_COMPARISON=58 node evidence/c-93/compare-c96.mjs \
  dist "$PRODUCT/dist" "$PRODUCT_ROWS" "$PRODUCT_RIPGREP"
C96_VERSION_COMPARISON=58 node evidence/c-93/compare-c96-helpers.mjs \
  dist "$PRODUCT/dist" "$PRODUCT_HELPERS"
```

The normalization permits only the version string in Rust file and
parse-failure rows to differ. Other stored rows, including contexts,
symbols, candidates, targets, and link provenance, compare exactly.
The helper driver uses all 64 landed derive-helper and macro-use
fixtures.

The earlier compiler harnesses are reproducible from
`8a268fff:evidence/c-96/register-tool/compiler.mjs` and
`8a268fff:evidence/c-96/register-tool/paired/compiler.mjs`.
Run the first with a fresh scratch path and the candidate's `dist`,
and the second with a separate fresh scratch path. Their bootstrap
setting is limited to the crate that tests the unstable builtin.
The production index has no bootstrap setting.

A pinned offline `cargo metadata --no-deps --format-version 1` control
checked explicit `example` and `other` binaries with custom paths,
conventional `src/main.rs` and `src/bin/other.rs` files, and an
unrelated `src/bin/keep.rs`. Cargo selected the two explicit paths
and `src/bin/keep.rs`. The focused graph test exercises the same
layout. It also checks duplicate and absolute target claims, recursive
module reuse, comments, guard and syntax mismatches, named and
macro-use competitors, inherited opacity, and warm/edit behavior.

Run the reduced shared-path control with a fresh scratch directory
and a checkout of the exact pin.

```sh
node --import "$PRODUCT/test/isolated-config.mjs" \
  "$PRODUCT/evidence/c-96-product/verify-shared-path.mjs" \
  "$PRODUCT" "$PNPM_CHECKOUT" "$SHARED_PATH_CONTROL"
```

## Review correction replay

The corrected tree `e86caf76` integrates main `650a14ec`. Both fresh
pnpm sweeps at the default Node heap completed at release digest
`d4091d13e537c045660a795bba0348564ca4ea011a10230a0c34a61f7a20a6d5`.
Each scored 629,989 of 1,325,299 Rust links and reused all 5,469 files
on warm. The pre-existing partial CommonJS file accounts for index
exit 2 in both modes. There were zero failed files.

Each normalized store matches its prior completed production store
on all 1,343,923 stored links, including candidate and target fields.
The corrected modes also match one another. No files or registration
roots changed in the comparison. [Replay audit](review-replay.json)

The pinned build and formatting passed. The full suite on the corrected
product tree passed all 3,994 tests with zero failures or skips.
