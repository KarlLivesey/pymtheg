# TS-SPLIT-INFERRED evidence (T5a, T5b)

Dev server, shared and under heavy load (load average 50–120 on 64 threads),
so wall times are observations. Main is `bdda2036`. "Split" is this branch's
first commit (`36043d17`, the split and shared library files). "Final" is the
head with the object-producer change, merged with main `9d3854b1`.

## Big repositories: TypeScript-only cold index, 60-minute limit

`measure.mjs` indexes with only the TypeScript module, using the options
`graph index` uses. It runs under GNU `time -v` and `timeout`.

| Repository | Main | Split | Final |
| --- | --- | --- | --- |
| microsoft/TypeScript | limit, 4.81 GB | 42:05, 4.66 GB (150-min run); 60:27 limit, 5.26 GB (6 parallel jobs) | **23:57, 6.11 GB**; 19:47 in a second run |
| this repository, full checkout with `dist/` | limit, 3.00 GB | limit, 2.77 GB | **8:08, 2.46 GB** |
| swc | limit, 4.49 GB | limit, 3.26 GB | limit, 3.21 GB (see below) |

- **microsoft/TypeScript, final.** 27,194 files. 35,389 programs were built,
  most of them one-file inferred programs. 859,623 links, 743,902 at Level 2.
  Inferred files: 295,760 links, 260,412 at Level 2.
- **This repository, final.** 2,968 files and 256,537 links, 193,712 at
  Level 2. Inferred files: 177,205 links, 129,258 at Level 2.
- **This repository, split only.** It still stalled: `test/`, `scripts/` and
  `evidence/` import `dist/`, so 2,233 loose files form one component. Its
  analysis was quadratic in `object-producers.ts` (`mayWrite` re-read every
  unknown write target on each lookup). Profile of that component alone:
  `mayWrite`/`collect`/`binding` plus checker name lookups. The final head
  remembers a read that found nothing without a cut. The component then
  finished in 240 s instead of not finishing in over 17 minutes.
- **swc.** Groups run at about 20 ms each up to group 23,015 of 47,275. Then
  `crates/swc_ecma_minifier/benches/full/` holds 12 checked-in minified
  bundles: `three.js` is 1.2 MB and `typescript.js` 11 MB. Each is its own
  one-file program, so splitting cannot make it smaller. `three.js` alone runs
  over 8 minutes, all in `object-producers.ts` `mayWrite`. Remembering cut-free
  `mayWrite` answers did not help, because minified code cuts often. Leaving
  that directory out does not finish swc either. 42 more checked-in library
  bundles over 500 KB remain, under `swc_ecma_parser/benches` and the
  minifier tests. A traced run reached group 33,791 of 47,263 in 18 minutes,
  then stalled on `swc_ecma_parser/benches/files/typescript.js` (8 MB).
  `wrap-contracts/input.js` alone took 204 s. Fixing this is further work: a
  write index or a reported step budget in `object-producers.ts`. Main ran
  out of memory on swc in the sweep. With the split, peak RSS stayed at
  3.2 GB over 57 minutes.

## Memory bounded by the largest program

- **Heap after a full GC every 2,000 groups**, microsoft/TypeScript, final:
  363 MiB at group 2,000, then 429, 565, 600, 637 and 658 MiB at group
  26,000. Growth follows the results held (about 10 KiB per file), not the
  number of programs. The peak RSS above comes from the indexer's later
  phases (results, store and resolution), which the memory chunks (C1–C5)
  address.
- **Shared library files**, 1,600 generated loose files (1,600 programs,
  scripts and modules augmenting `Window` and `Array`): heap after a full GC
  every 200 programs grows from 73 to 81 MiB when every program parses its
  own library files, and from 74 to 82 MiB when they are shared. No earlier
  program stays reachable. Time: 400 one-file programs took 132 s when each
  parsed its own library files, 7 s when sharing them; 1,600 took 26 s.

## Normal pins: graph identity and changed links (T5a)

`scripts/reindex/cold-once.mjs` with a fixed project id, for main and the
build. `identity.mjs` compares every row (`compareRows`), allowing only the
module version and the inferred program's name. `compare.mjs` counts link
changes.

| Pin | TS files | Inferred files / programs | Inferred links (Level 2) | Rows differing | Links changed |
| --- | ---: | ---: | ---: | ---: | ---: |
| pmndrs/zustand | 52 | 17 / 6 | 317 (219) | 0 | 0 |
| honojs/hono | 460 | 2 / 2 | 28 (21) | 0 | 0 |
| colinhacks/zod | 525 | 9 / 9 | 214 (149) | 0 | 0 |
| yargs/yargs | 101 | 81 / 31 | 9,017 (2,187) | 0 | 0 |
| rollup/rollup | 13,310 | 46 / 34 | 559 (406) | 0 TypeScript rows | 0 |

Both the split and the final build were checked against main `bdda2036`.
After merging main `7379ecea`, all five pins were checked again against
`7379ecea`: every row is identical and no link changed. On rollup the final build's
only differing rows are Rust rows (module 69 → 70). They come from main's
PR 239 in the merge, not from this change. Main did not finish any of the
three big repositories, so they have no changed-link count.

Cold time and peak memory in one session (main, final, main): see
`timing.txt`.

## Reproduce

```sh
node evidence/ts-split-inferred/measure.mjs <dist> <checkout> <graph.sqlite> tsi-measure
node scripts/reindex/cold-once.mjs dist <checkout> <graph.sqlite> tsi-identity
node evidence/ts-split-inferred/identity.mjs <main.sqlite> <build.sqlite>
node evidence/ts-split-inferred/compare.mjs <main.sqlite> <build.sqlite>
```
