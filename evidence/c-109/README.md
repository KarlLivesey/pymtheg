# C-109 — Declared compiler inputs: evidence

Production form of the C-103 prototype. See [the change](../../docs/changes/C-109.md).

## Status

| Proof | State |
| --- | --- |
| Focused controls, base-failing | **Done.** Seven new tests fail on `0855aa70` and pass on the candidate. [controls.json](controls.json) |
| Existing Rust route, trust and fingerprint test files, no declaration | **Done.** 158 of 158 pass, including the real rust-analyzer tests. [controls.json](controls.json) |
| Sweep end-to-end binding (`test/sweep-toolchain-modes.test.mjs`) | **Not run.** It needs `/usr/bin/time`, which only the dev server has. |
| Full `npm test` | **Not run.** Dev server unreachable. |
| Mountpoint pair in both modes | **Not run.** Dev server unreachable. The retained inputs are only there. |

The dev server (pinned toolchains, retained Mountpoint inventory) did not
answer SSH or ping from 1 December 2026 onward. The focused tests were run
on the workstation as the allowed fallback. Nothing here claims the
Mountpoint figures. The C-103 receipts (38,622 source-only to 60,568
offline of 94,030 Rust links, unhydrated capture identical, 38,622 targets
preserved, warm SCIP reuse) were reached with the prototype and are what
this run must reproduce.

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
`BASELINE` is a copy of the retained unhydrated source-only store.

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
