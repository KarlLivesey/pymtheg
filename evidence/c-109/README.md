# C-109 — Declared compiler inputs: evidence

Production form of the C-103 prototype. See [the change](../../docs/changes/C-109.md).

## Status

| Proof | State |
| --- | --- |
| Focused controls, base-failing | **Done.** Seven new tests fail on `0855aa70` and pass on the candidate. [controls.json](controls.json) |
| Full pinned suite on the dev server, including the sweep binding test | **Done.** 3,993 of 3,993 (none skipped); `scripts/sweep` 59 of 59; build and format pass. [suite.json](suite.json) |
| Mountpoint pair in both modes, normal CLI and sweep runner, default heap | **Done.** [mountpoint.json](mountpoint.json) |

## Mountpoint `64a54c55` (integrated head, dev server)

The candidate merged `main` at `9f229426` (C-106 installer). Pinned
toolchain: Node v24.21.0, rustc and rust-analyzer 1.98.1. The retained
inventory was read only; `prepare-mountpoint.sh` made owned copies of the
parent's Git objects, the 12 Git-link exports, the Cargo closure and the
FUSE files. Both FUSE RPMs pass `rpm -K` (digests and signatures OK), their
x86_64 payload is identical to the retained extraction, and the scoped
wrapper reports FUSE 2.9.9.

| Mountpoint `64a54c55` | Source-only | Trusted offline, declared inputs |
| --- | ---: | ---: |
| Rust links | 94,030 | 94,030 |
| **Level 2** | **38,622** | **60,568** |
| Labelled `seen` | 0 | 19,966 |
| Assumption-backed | 3,267 | 3,267 |
| Cold | ok | ok, route `used`, not cached |
| Warm | ok, 361 unchanged | ok, route `used`, cached, same key |
| Source-only definite targets preserved | — | 38,622 of 38,622 |

- **Capture unchanged.** The trusted store has the same files (361),
  contexts (11), symbols (8,892) and link sites (96,977) as this build's
  source-only store. These are the C-103 baseline's counts. An older
  retained store was not used as the baseline: later parser changes (C-98)
  make it a different build.
- **Inputs.** All 12 Git links verified; each path, commit, tree and digest
  equals the C-103 export receipt. The native digest covers the FUSE folder
  and the wrapper; the effective `pkg-config` is the declared wrapper.
- **Cache provenance.** The warm run read the cached SCIP under the cold
  key. The cached SCIP's SHA-256 matches its receipt, with no partial causes.
- **Native control.** One appended comment in a declared FUSE header made
  the next `graph index` report `stale` (inputs changed); restored, the
  explicit index read the same cached SCIP under the cold key.
- **Attempts.** Every attempt finished; no incomplete attempt to record.
- Upgraded 8,502, confirmed 11,826, 0 disagreements, withheld 6,974
  opaque-expansion and 2 import-namespaces, 26,307 library answers: the
  C-103 figures.

Timings and memory in the receipt are observations. The SCIP is 7 bytes
smaller than C-103's, an observation of a different run folder.

## Focused controls

| Control | Test | Base |
| --- | --- | --- |
| Contents only in the compiler copy, own key, warm reuse, capture identical, checkout unchanged, no-declaration key unchanged and still cached | `C-109: verified Git-link contents reach only the compiler copy…` | fails |
| Edited, removed, extra or unreadable byte, empty folder, lost exec bit, escaping link, populated nested Git link, wrong commit object → `unavailable`, source-only rows stand | `C-109: an edited, removed, extra or unreadable byte…` | fails |
| `../x`, `.git`, overlap, duplicate, unrecorded path, contents inside the checkout or the checkout inside them, populated checkout folder, staged Git-link change, bumped parent with old contents → refused; new commit with its contents → used | `C-109: confinement…` | fails |
| Native header change and `pkg-config` helper change run the route again; another `pkg-config` first on `PATH` and a native path inside the checkout are refused | `C-109: the declared native files and the effective pkg-config are in the key…` | fails |
| Form validation; committed `graph.rustInputs` refused; source-only, committed source-only or Rust route off ignore it; untrusted and source-only answers cannot hold it; CLI refuses a declaration inside the checkout; malformed entry is unanswered; `none` and `--revoke` remove it | `C-109: only this machine's trusted answer holds declared inputs…` | fails |
| Command warm freshness: an edited declared byte makes the next query `stale` and the explicit index `unavailable`; restoring gives the same key; removing the declaration changes the checkpoint and key | `C-109: the command's warm freshness and checkpoint…` | fails |
| Runner binding: exact selected pin, absolute file, Rust mode only, no duplicates, digest follows bytes; record carries inputs only when declared | `C-109: --rust-inputs binds one selected Rust pin…` (`scripts/sweep/run.test.mjs`) | fails |

## Mountpoint reproduction

Run on the pinned dev server from a built candidate tree. `INVENTORY` is
the retained Mountpoint inventory (read only; the scripts copy from it).
`BASELINE` is a copy of a source-only store of the same build; the recorded run used a copy of its own source-only store.

```sh
bash evidence/c-109/prepare-mountpoint.sh "$INVENTORY" "$PYM_SCRATCH/inputs"
bash evidence/c-109/run-mountpoint.sh "$PWD" "$PYM_SCRATCH/inputs" "$PYM_SCRATCH/runs"
node evidence/c-109/audit.mjs "$PYM_SCRATCH/runs" "$BASELINE" \
  >"$PYM_SCRATCH/mountpoint.json"
```

`prepare-mountpoint.sh` exports each Git link from the parent's objects
([export-gitlink.mjs](export-gitlink.mjs), from C-103), copies the Cargo
closure and the FUSE files, checks the RPMs, writes the scoped
`pkg-config` wrapper and a C-109 declaration naming the 12 Git links, the
FUSE folder and the wrapper. `run-mountpoint.sh` runs the ordinary runner
in both modes with the default Node heap; only the trusted mode gets
`--rust-toolchain --rust-inputs awslabs/mountpoint-s3@64a54c55…=declaration.json`.
It then appends one comment to a declared FUSE header, expects the next
index to report `stale`, restores it and expects the cached SCIP under the
cold key. `audit.mjs` (adapted from C-103) checks capture equivalence with
the unhydrated baseline, target preservation by the C-93 rule, the cached
SCIP against its receipt, the cold and warm route keys and inputs, and the
native change.

## Review correction replay

The corrected tree `efe10f3f` integrates main `650a14ec`. Both modes
finished cold and warm with the default Node heap and reused all 361
indexed files. The runner saved its exact warm database before the
native-file control. After restoring the native input, the route reused
the original SCIP key. The runner then restored its saved warm database
for export. Its SHA-256 matches the saved file.

The audit uses an independent copy of the previous C-109 source-only
run as the baseline. Capture and source-only outcome classes match it.
The exact warm stores score 38,622 source-only and 60,568 trusted offline
Level 2 Rust links out of 94,030. All 38,625 source-only Rust rows whose
outcome is resolved or library preserve that outcome and their target
identity, including the 38,622 scored rows. [Replay audit](review-replay.json)

The pinned core build and formatting passed. The full suite on the
corrected product tree passed all 3,995 tests with zero failures or skips.
