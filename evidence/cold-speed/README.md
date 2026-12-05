# Cold index speed: profile of main and the first fixes

All runs are on the shared dev server, under heavy load from other jobs (load
average 90 to 180 on 64 cores, with a contended scratch disk), so wall times
are observations with wide noise. CPU seconds and operation counts are the
steadier measure. Each cold index is a fresh process over a pristine copy of
the source into a new store (`scripts/reindex/cold-once.mjs`), with GNU time
for wall time, CPU time and peak RSS.

## Baseline profile (main at 6153411)

`baseline-stages.json` holds every stage over 0.3 s for each pin, as
`[name, wall ms, CPU ms, calls]` from `job.work.stages`. The runs had
`--cpu-prof` on (main thread and workers), which raises peak RSS.

| Pin | Files | Links | Wall | Peak RSS | Top stages by wall time |
| --- | ---: | ---: | ---: | ---: | --- |
| this repository | 2,106 | 202,358 | 170 s | 3.3 GiB | TS analysis 88 s; TS analysis write 26 s; TS resolution write 22 s; TS resolution reads 11 s |
| restic/restic | 559 | 63,836 | 32 s | 0.6 GiB | Go analysis write 4.9 s; Go parse 4.7 s; Go resolution write 4.0 s; Go resolve 3.3 s; Go analysis 2.5 s |
| nestjs/nest | 2,360 | 172,559 | 368 s | 2.9 GiB | TS analysis 267 s; TS analysis write 44 s; TS resolution write 19 s; TS resolution reads 14 s |
| vectordotdev/vector | 1,585 | 407,527 | 1,401 s | 3.1 GiB | Rust resolve 291 s; Rust parse 247 s; Rust analysis 221 s; Rust resolution reads 207 s (32 s CPU); writes 172 s + 162 s |

What the profiles show, largest first:

1. **TypeScript re-parses the same files once per program.** On nest, 225
   programs parsed the 2,365 checkout files 87,107 times and the 89 library
   files 6,588 times: about 200 s of parsing. Sharing parsed files across
   programs is unsafe as things stand: the binder and checker write into
   source files (C-52, C-69). This needs a design of its own.
2. **Rust runs its whole resolver twice.** On vector, `resolveRust` ran
   inside the analysis worker (176 s) and again in the resolution worker
   (215 s), over records that differ only by the analysis annotations.
3. **Rust parse called `node.parent`, which searches from the root.** That
   was 116 s of the 241 s parse on vector. Fixed by #330.
4. **SQLite writes and reads wait on the disk.** COMMIT, the final switch
   back to a rollback journal (a full checkpoint with a sync) and the
   schema's first commit dominated SQL time on this disk (restic: 5 s of
   32 s in the journal switch alone). On the vector resolution, store reads
   were 207 s of wall time for 32 s of CPU. Per row, a link insert, a target
   update (and its trigger) and a library-target insert (and its trigger)
   cost the most.
5. **Smaller CPU items on the TypeScript main thread**: `anchorOf` (about
   5 s self time; #312), the non-returning flow check (about 10 s on nest;
   #313) and dependency-path checks (3.3 s on nest; #316).

## Fixes: identical rows, before and after

Each comparison is main at 5a59e76 against the branch, compared row for row
with only module version strings ignored (`cold-cost.mjs
--ignore-versions`, the `withoutVersions` comparison in `dump.mjs`). The
runs were made in parallel, so the timings share the same load.

| PR | Pin | Rows | main wall / CPU / RSS | branch wall / CPU / RSS |
| --- | --- | --- | --- | --- |
| #312 anchor memo | self | identical | 318 s / 270 s / 1.62 GiB | 336 s / 267 s / 1.63 GiB |
| #312 anchor memo | nest | identical | 527 s / 479 s / 1.42 GiB | 510 s / 471 s / 1.51 GiB |
| #313 flow walk | self | identical | (as above) | 352 s / 268 s / 1.29 GiB |
| #313 flow walk | nest | identical | (as above) | 512 s / 469 s / 1.95 GiB |
| #316 path checks | self | identical | (as above) | 364 s / 273 s / 1.83 GiB |
| #316 path checks | nest | identical | (as above) | 533 s / 489 s / 1.59 GiB |

The three TypeScript-side changes are each within the noise of this server
(peak RSS moves by up to 0.5 GiB between identical builds with GC timing);
the profile items they remove are 1 to 3 % of CPU.

#330: an exhaustive check (`parent-check.mjs` below) compared the index
with `node.parent` for every node of every Rust file in vector and this
repository: 1,808 files, 4,018,738 nodes, no mismatch. Cold rows:

| PR | Pin | Rows | main wall / CPU / RSS | branch wall / CPU / RSS | `parse.rust` wall (CPU) |
| --- | --- | --- | --- | --- | --- |
| #330 parent index | vector | identical | 1,054 s / 939 s / 2.76 GiB | 849 s / 776 s / 3.03 GiB | 353 s (274 s) → 144 s (139 s) |
| #330 parent index | self | identical | 318 s / 270 s / 1.62 GiB | 303 s / 253 s / 1.26 GiB | 3.5 s → 1.7 s |

## Commands

```sh
# One cold index with stage times (metrics JSON has report, counts, stages):
node scripts/reindex/cold-once.mjs <dist> <source copy> <store.sqlite> cold-speed <metrics.json>
# Same, with V8 profiles of the main thread and each worker:
node --cpu-prof --cpu-prof-dir=<dir> scripts/reindex/cold-once.mjs ...
node scripts/reindex/profile.mjs <file.cpuprofile> 40
# Builds compared row for row, module versions ignored:
node scripts/reindex/cold-cost.mjs <store dir> <out.json> 1 main=<dist> after=<dist> --exact --ignore-versions -- <source copy>
```
