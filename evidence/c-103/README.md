# C-103 — Verified Git-link inputs for the Rust compiler copy

The normal sweep CLI can score the unhydrated Mountpoint pin with its
prepared Git links. The prepared links are placed only in the Rust route's
trusted compiler copy. On the exact pin `64a54c55`, the trusted offline
run scored **60,568 of 94,030 Rust links at Level 2**, up from 38,622
source-only. It preserved every source-only definite target. Both runs
captured the same 361 files, contexts, symbols and 96,977 link sites as the
retained unhydrated baseline. The warm run reused the verified SCIP index.
These are the API diagnostic's figures, now reached through
`scripts/sweep/run.mjs` and the ordinary `pymtheg init`/`graph index`
commands.

The route change is a scratch prototype outside the repository. Production
source, the CLI, the scorer and the retained runs are unchanged. The
prototype is described below precisely enough to implement.

## The prototype

The machine's owner declares prepared contents in a JSON file named by
`PYMTHEG_RUST_GITLINK_INPUTS`. The file lives outside the checkout. A
project cannot declare inputs, and nothing is fetched. Each entry names a
Git-link path, a folder of files and the raw commit object. Nested Git
links are listed by path and commit. When a declaration is present, the Rust
route verifies it before computing its key:

1. **Parent fact.** The parent's `HEAD` tree and its index both record the
   path as a Git link (mode `160000`) with the same commit. The checkout's
   folder there is a plain folder and empty, or absent.
2. **Child commit.** The declared commit object's Git hash equals that
   commit. Its first line names the tree.
3. **Child bytes.** The declared files, read without following links, hash
   to that tree with Git's own blob and tree rules. Nested Git links must be
   empty folders. A symbolic link must stay inside its Git link's folder.
   An unreadable, special or extra file fails the check.
4. **Placement.** The declaration and the declared folders may not overlap
   the checkout. The path must be clean and relative, and no declared Git
   link may contain another.

The route's cache key becomes SHA-256 of the existing route key and a
fingerprint. The fingerprint covers each path, its recorded commit, the
verified tree and a SHA-256 digest over every file's path, mode and
content. After the existing copy of the checkout, the verified files are
written into the run's copy at each Git-link path, and only there. The copy
is then verified again, so a change made after the key was taken cannot
reach rust-analyzer.

A declaration that does not verify makes the route `unavailable` with its
reason, and the source-only rows stand. The toolchain state reports each
Git link's path, commit, tree and digest. The graph's checkout, inventory,
capture and source-only analysis do not change.

Verifying the pinned Mountpoint artifacts reads 425 MB in 22,580 files for
each index. It took 6.4 seconds on the idle dev server and 39.5 seconds
while the test suite ran there. These are observations, not bounds.

## Controls

A local parent and child repository exercise the route through the
prototype CLI. The parent records the child at `vendor/child` as a path
dependency. The child has a symbolic link, an executable file and a nested
Git link. Its `.gitmodules` names a URL that is never contacted. The
receipt is [controls.json](controls.json).

| Control | Route state | Reason |
| --- | --- | --- |
| No declaration | `partial` | Cargo cannot load the unpopulated path dependency |
| Valid declaration, cold | **`used`** | One link answered |
| Valid declaration, warm | **`used`, cached** | Same key |
| Graph capture with and without the declaration | **Identical** | Same files, contexts, symbols and link sites |
| Checkout after both runs | **Unchanged** | The Git-link folder stays empty |
| Contents changed after a verified run, next index | `stale` | Contents do not match the commit; rows stay source-only |
| Same, the index after that | `unavailable` | Contents do not match the commit |
| One changed byte | `unavailable` | Contents do not match the commit |
| A different valid commit's contents | `unavailable` | Commit object is not the recorded commit |
| One file removed | `unavailable` | Contents do not match the commit |
| One file unreadable | `unavailable` | Unreadable input |
| Nested Git link populated | `unavailable` | Nested Git link is not empty |
| Parent records a new commit, old contents declared | `unavailable` | Commit object is not the recorded commit |
| Parent records a new commit, its contents declared | **`used`** | A different cache key |
| A declared path that is not a Git link | `unavailable` | Not a recorded Git link |
| `../x` | `unavailable` | Not a clean relative path |
| A committed link out of the Git link | `unavailable` | Links out of its Git link |
| Declaration inside the checkout | `unavailable` | Inside the checkout |
| Contents inside the checkout | `unavailable` | Overlap the checkout |
| Git link already populated in the checkout | `unavailable` | Already populated |

The prototype build also passed the existing Rust toolchain, local
toolchain, toolchain integrity and trust-fingerprint test files with no
declaration set. [Inputs and test receipt](inputs.json)

## Mountpoint inputs

The retained inventory under the earlier diagnostic was read only. Its
parent Git objects were copied, and each of the 12 Git links was exported
from those objects at the parent's recorded commit. The export read Git
blobs and trees directly, with no working tree, attributes, filters or
network. Every link verified against its commit. Eleven exports match the
retained hydrated working trees byte for byte. In `aws-c-io`,
`tests/resources/testparse_crlf.crt` differs. The retained checkout applied
an end-of-line conversion there, while the export keeps the committed blob.
That file is a test resource.

The Cargo home is a copy of the pinned closure. The two Fedora 44 x86_64
FUSE RPMs match the C-68 SHA-256 values, and `rpm -K` reports their digests
and signatures OK. Their payload is identical to the retained extraction.
In the copy, only the pkg-config prefix lines name the copy's folder. A
scoped `pkg-config` wrapper is first on `PATH`, and `pkg-config` reports
FUSE 2.9.9. [Inputs](inputs.json) · [Preparation](prepare-mountpoint.sh) · [Export](export-gitlink.mjs)

## Mountpoint sweep pair

The ordinary runner fetched the pinned parent without submodules, ran
`init`, then a cold and a warm `graph index` in each mode. The default heap
was used, with a 60-minute limit and the prototype build. Only the trusted
mode had the declaration, the prepared Cargo home and the wrapper. The
coverage exporter scored both runs. The audit compared both stores with the
retained unhydrated source-only baseline and audited targets by the C-93
rule. [Receipt](mountpoint.json) · [Runner](run-mountpoint.sh) · [Audit](audit.mjs)

| Mountpoint `64a54c55` | Source-only | Trusted offline with Git links |
| --- | ---: | ---: |
| Rust links | 94,030 | 94,030 |
| **Level 2** | **38,622** | **60,568** |
| Labelled `seen` | 0 | 19,966 |
| Assumption-backed | 3,267 | 3,267 |
| Cold status | ok | ok, route `used` |
| Warm status | ok, 361 unchanged | ok, route `used`, cached |
| Source-only definite targets preserved | — | 38,622 of 38,622 |

- **Same capture.** Both stores match the unhydrated baseline: 361 files,
  11 context rows, 8,892 symbols and 96,977 link sites. The source-only run
  also matches every baseline link outcome.
- **Route and SCIP.** The trusted cold and warm routes report the same key,
  with all 12 Git links listed. The warm run reused the cached SCIP. Its
  SHA-256 matches the cache receipt, and the receipt lists no partial
  causes.
- **Same figures as the diagnostic.** The scores, `seen` count and
  assumption-backed count equal the C-68 API diagnostic.

Timings and peak memory in the receipt are observations.

## A path to implement

1. **Declaration.** Use a machine-level declaration beside the trust
   answer, keyed by the project's identity, instead of an environment
   variable. Accept it from `pymtheg` configuration commands and from a
   sweep-runner option that copies it into the run's isolated
   configuration. Project settings must never supply it.
2. **Verification.** Move `gitlinkInputs` into the Rust route as described
   above. Run it after `prepareRun` and before `routeKey`. Its failures
   become route `unavailable` reasons, so source-only rows stand.
3. **Key and report.** Fold the fingerprint into the route key that
   `runAnalyzer`, `resolvedKey` and the warm `check` path all use. Report
   the Git-link facts in the Rust toolchain state and in the sweep record.
   Bump `ROUTE_VERSION`.
4. **Copy.** Apply the inputs in `runAnalyzer` right after the snapshot's
   files are written into the run's copy. Re-verify the copy before Cargo
   runs. The graph inventory, capture and `treeListing` stay as they are.
5. **Tests.** Port the controls above to `test/graph-rust-toolchain.test.mjs`
   with a local fixture, and add a warm-freshness case to the command tests.
6. **Cost.** Each index now hashes every declared byte. A production
   version can keep a per-file verified record keyed by device, inode, size,
   modification and change time. Any mismatch would trigger a full
   re-verification.

Remaining limits:

- **Native inputs.** The FUSE files and the `pkg-config` wrapper are outside
  the key. Changing them would not invalidate a cached index. Declared
  system inputs need their own digests in the key.
- **Filters.** The verification uses committed bytes. A child that depends
  on Git filters such as LFS or `export-subst` cannot be supplied this way.
- **Nested Git links.** Only first-level Git links of the parent are
  accepted. Nested links inside a child must stay unpopulated.

## Reproduction

Run on the pinned dev server from a built tree. `PRODUCT` is a build of
the scratch prototype, which is kept outside the repository. `INVENTORY` is
the retained Mountpoint Git-link inventory, and `BASELINE` is a copy of the
retained unhydrated source-only store.

```sh
bash evidence/c-103/prepare-mountpoint.sh "$INVENTORY" "$PYM_SCRATCH/inputs"
node evidence/c-103/controls.mjs "$PRODUCT/dist" "$PYM_SCRATCH/controls" \
  >"$PYM_SCRATCH/controls.json"
bash evidence/c-103/run-mountpoint.sh "$PRODUCT" "$PYM_SCRATCH/inputs" \
  "$PYM_SCRATCH/runs"
node evidence/c-103/audit.mjs "$PYM_SCRATCH/runs" "$BASELINE" \
  >"$PYM_SCRATCH/mountpoint.json"
```

The sweep runner fetches the parent pin from its public repository, as
every sweep does. Nothing else is fetched. The scripts print aggregate
counts and Git-link facts only.
