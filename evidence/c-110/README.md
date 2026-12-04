# Nitro's empty installed interface re-export

The TypeScript 5.9.3 checker at Nitro `925c1355988810051163e76baccf361270037ecd`
binds the `RouteRules` type re-export in `src/types/route-rules.ts` at
UTF-16 range 230–240 to two declarations. The installed `h3` source
`dist/h3.d.mts` declares an empty interface on line 1513. Nitro augments
that interface on line 65. The neighboring `RouteRuleConfig` interface
has members on both declarations and was already ambiguous.

The module-58 graph only selected the Nitro declaration. Its compatibility
filter removed an empty installed npm interface even when the merged
symbol had no standard-library declaration. The installed graph regression
in `test/graph-typescript-installed.test.mjs` reproduces the failure on
`0855aa70`. The assertion expected `ambiguous` and got `resolved`.

A first guard that admitted only native DOM declarations corrected
`RouteRules` but changed 31 other rows on Nitro. Those included four
`Uint8Array` references and open environment candidates. The final
predicate checks for a declaration from the TypeScript standard library,
which also covers the ES and web-worker declarations in this program.

## Persisted graph check

The pinned dev server used Node 24.21.0 at its default heap. I copied the
retained C-106 installed checkout and its module-58 database. An ordinary
`graph search RouteRules` with the module-59 build refreshed that copy.
The repeated search reported `unchanged`, and the original database
kept its checksum.

The before and after stores match at **46,888 link IDs**. One row changed.
The `RouteRules` re-export is now ambiguous, with Nitro's augmentation
as a checkout candidate and `h3/RouteRules` as a library candidate.
