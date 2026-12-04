# Coverage on 40 repositories per language

The expanded public manifest keeps the 60 original pins intact and adds
20 repositories per language. Go, Rust and TypeScript/JavaScript are
scored from their stored links. A repository can also contribute links
in another supported language. [Expanded manifest](../../sweep/repos-120.json)

All 120 source-only attempts and 120 alternate-mode attempts are recorded.
112 source-only attempts finished. The detailed counts include original,
added and all-pin cohorts, with source-language totals across all pins.
[Per-pin outcomes and coverage counts](results.json)

For a partitioned rerun, assemble the refresh exports with
`node evidence/coverage-120/assemble-partitions.mjs SCRATCH OUTPUT BUILD_SHA256`.
Supply `--retry EXPORT` once per same-build retry export to also write a
prepared view under `OUTPUT/prepared`. A retry can replace an unusable
attempt only when it supplies a usable report under that mode's existing
scoring rules. Retry exports are read in argument order. The original view
retains every primary attempt. The raw retry exports remain separate.
Run `node evidence/coverage-120/summarize.mjs` with either output directory.

The sweep uses the graph implementation on main `f3f8c17c` and the default
Node heap. It measures source-only graphs, installed TypeScript declarations,
and the opt-in offline Go and Rust routes. A usable alternate-mode graph
replaces that repository's bare graph in the paired result. Unavailable,
partial or unfinished alternate attempts fall back to the bare result where
one exists. Toolchain answers apply to the recorded configuration. The
scoreboard uses the route state from the same warm index as the graph rows.
For usable Rust runs it also reports the figure counting only upgrades
labelled `none-seen`. [Coverage rules](../../docs/coverage-plan.md) ·
[Toolchain decision](../../docs/decisions.md)

The 90% comparison is link-weighted Level 2. Checkout targets, named
library symbols and complete library module references count. Assumption-backed
links and library module references are shown separately. An unfinished
attempt has no scored denominator. Graph coverage measures the share of
sites with identified targets. Source inspection is needed to assess the
correctness and recoverability of individual sites.

## Frozen module-64 checkpoint

The build at `0f0bd38c` recorded all 240 primary attempts on the pinned
Node runtime at its default heap. The selected view uses same-build retries
for unusable primary attempts. All 4,025 unit tests passed, and the build
digest matched after the suite.

| Language | Source-only Level 2 | Paired Level 2 | Scored pins |
| --- | ---: | ---: | ---: |
| Go | 5,271,468 / 5,810,060 (90.73%) | 5,329,539 / 5,809,812 (91.73%) | 40 |
| TypeScript and JavaScript | 3,887,426 / 5,375,155 (72.32%) | 4,625,279 / 5,375,155 (86.05%) | 40 |
| Rust | 1,532,423 / 4,069,905 (37.65%) | 2,836,386 / 4,069,905 (69.69%) | 36 |

All 40 Go pins used the verified offline route in the paired result. The
TypeScript and JavaScript result uses 38 installed graphs and two source-only
fallbacks, Babel and Fresh. Both Microsoft TypeScript modes completed on
separate-disk retries and reported 12,456 failed files. The earlier 39-pin
checkpoint and the two original wall limits remain in the receipt. [Go and TypeScript attempt receipts](integrated-module-64-go-typescript.json)

Rust uses 33 verified offline graphs and source-only fallbacks for Embassy,
Nix and rustix. Bevy, Polars, TiKV and SWC remain unscored. The verified
offline retries for Arrow, Vector and Mountpoint added 373,058 Level 2
links in the interim Rust snapshot. [All primary attempts and selected retries](integrated-module-64-frozen-120.json) · [Rust native input audits](integrated-module-64-rust-interim.json)

An additional same-build retry recovers rustix with a prepared offline
registry cache. It adds 1,098 Level 2 links over the source-only fallback
and preserves every prior target. The selected Rust result is 2,837,484 of
4,069,905 links (69.72%) across the same 36 pins. [Rustix preparation and score](rust-module-64-registry-preparation.json)

The longer Nix retry on the same frozen build also completed cold and warm.
It adds 7,988 Level 2 links over the source-only fallback, bringing the Rust
result to 2,845,472 of 4,069,905 (69.91%). Thirty-five pins use the verified
offline route and Embassy supplies the remaining scored fallback.
[Nix retry and revised score](rust-nix-module-64-retry.json)

On the installed Effect pin, the later returned-function candidate resolves
1,011 existing calls and adds 303 containment links. Both runs reuse all
2,395 source files on warm. The audit confirms that 631 references moved to
the new literal owner while keeping the same lexical binding. [Effect replay](typescript-returned-function-replay.json)

On the source-only Babel pin, direct function literals recover 1,852 call
targets and add 1,802 containment links and seven references. All prior
definite targets were preserved. Both indexes reported 4,247 failed files
and seven partial files. [Babel replay](typescript-babel-inline-function-replay.json)

A Polars scratch replay reached 398,032 post-export lookup decisions before
the 32-million entry limit, with 3,763 outer lookups explicitly incomplete
under a per-lookup limit. A replay with a smaller per-lookup limit completed
analysis after 82,087,189 entries and withheld 108,668 outer lookups. Neither
replay published a graph. [Polars diagnostic](rust-polars-root-work-diagnostic.json)

The prepared Nix attempt finished its cold trusted offline index. The
60-minute attempt ended in warm resolution, so the source-only fallback
still supplies the frozen score. Embassy has 175 tracked Cargo manifests
and no root manifest. The nearest written Cargo target settings span nine
embedded targets. [Nix attempt and Embassy manifest census](rust-multiroot-and-warm-diagnostics.json)

The longer Bevy source-only replay finished with 193,005 of 600,546 Rust
links at Level 2. The Rust 1.99 Wasmer candidate replay used the verified
all-platform Cargo cache and added 2,423 named standard-library targets.
It preserved all 252,454 prior definite targets. These replays used different
candidate builds. [Bevy and Wasmer receipts](rust-bevy-completion-and-wasmer-stdlib.json)

The Bevy offline attempt completed cold with no failed files. Its compiler
route withheld upgrades because it looked for legacy Cargo build artifacts.
The warm run had 74 successful script units and 47 proc-macro libraries in
Cargo's per-unit layout, with no corresponding legacy markers. It reached the
three-hour attempt limit during warm Rust resolution and supplies no score.
The first per-unit proof verified a real Cargo 1.100.1 fixture and reused all
three files on warm. A failing script remained partial in both modes. On
draft `16671256`, the exact Bevy pin finished cold and warm with zero failed
files. Warm reused all 2,043 files and cached SCIP under the same key. The
export has 521,014 of 600,546 Rust links at Level 2 (86.76%). This single-pin
result uses the first Cargo proof. The later identity correction is under
review. [Cargo artifact evidence](rust-cargo-per-unit-artifacts.json) ·
[Cargo identity correction](https://github.com/KarlLivesey/pymtheg/pull/113)

On the later integrated checkpoint `1c18ccf4`, Bevy source-only
finishes cold and warm at 193,070 of 600,546 Level 2 Rust links (32.15%).
Warm reuses all 2,043 files. The same-build trusted replay is in progress.
The pin has no tracked lockfile. A disposable fetch prepared its offline
Cargo cache, and the sweep keeps the checkout at the recorded pin.
[Integrated Bevy receipt](rust-cargo-per-unit-artifacts.json)

The later Polars and TiKV source-only attempts reached their 120-minute
limits in cold Rust analysis and Rust resolution, respectively. Neither
published a graph report. [Wall-limit receipts](rust-large-layout-wall-limits.json)

Both retained SWC retries finished Rust analysis and reached their wall
limits during TypeScript analysis. A bounded probe on the draft found 26
rebuilds of the inferred TypeScript program before its first extraction,
followed by repeated taint walks. The probe attributes only some of the
rebuilds to individual files and supplies no coverage score.
The follow-up reproduced all 26 initial compiler assertions in a smaller
pinned subset and isolated a merged global whose property and namespace
declarations make TypeScript 5.9.3 throw. Extraction reaches the same
compiler assertion, so delaying warm-up alone leaves the rebuilds in place.
[SWC phase probe and minimal reproducer](../swc-completion/README.md)

Explicit slice receivers recover 398 named Rust calls across Embassy,
Rustix and rustls in matched source-only replays. The audit preserved every
prior target and all link sites. [Slice receiver replay](rust-explicit-slice-pair.json)

On the pinned Rustix candidate, an explicit warm index verified the Rust
cache and reused all 461 files with zero analyses. It finished in 1.8 seconds
with the same counts as cold and preserved all 28,704 definite target
identities from the frozen comparison. [Rustix replay](rustix-verified-warm-replay.json)

The Nix warm-index comparison also preserved all 28,690 stored link rows,
including candidates and reasons. The warm index reused all 119 files with
zero analyses and finished in 0.83 seconds.
[Nix warm reuse](rust-nix-verified-warm-replay.json)

The single-return factory candidate resolves nine existing Effect calls and
adds 21 containment links. Two references now point to their new function
owners and retain their original lexical declarations. Rollup adds one
containment link. [Installed replays](typescript-single-return-factory-replay.json)

Bounded import-key interning used about 490 MiB less peak resident memory
through the same 24 million Bevy lookups. Skipping repeated known-layout
checks reduced observed Nix CPU time from 100.44 to 72.46 seconds at a
matched lookup limit. A separate three-pin experiment compares work in
Rust analysis and final resolution. [Lookup and phase diagnostics](rust-lookup-and-phase-cost.json)

## Go result

All 40 Go pins were attempted in both modes. Thirty-nine finished and
produced usable graphs in each mode. The distribution pin exhausted
the default Node heap during Go analysis. Its workspace initialization
also reported a separate documentation preview error for a non-UTF-8 SVG.
The sweep retried the graph after verifying that the workspace existed.

| Mode | Go links | Level 2 before library-module credit | Level 2 including library modules |
| --- | ---: | ---: | ---: |
| Source only | 4,888,259 | 4,383,552 | 4,480,427 (91.66%) |
| Opt-in offline Go | 4,888,081 | 4,436,955 | 4,533,830 (92.75%) |

The original 20 scored 93.94% bare on current main and the 19 scored
additions returned 90.63% bare. The comparable historical 20-pin bare
figure was 93.37%. Both added and original cohorts clear the 90% target.
On the original 20 Go pins, the offline route rose from 94.21% in SW-6
to 96.29% on current main.

The later fixed-build C-73 replay scored all 40 Go pins. Source only
reached 5,271,468 of 5,810,060 links (90.73%). Verified offline answers
reached 5,329,539 of 5,809,812 links (91.73%). The replay retains both
initial attempts that needed cache preparation. [Go integration receipt](../c-73/integration.md)

On the integrated module-64 build, three Go attempts reached the cold wall
limit after logging the end of Go resolution. The server showed writers
waiting on the shared scratch disk's journal. The same-build retries on
separate disks finished in 83 to 178 seconds under the same time limit.
The `golang/tools` graph retained 17 failed files. The `cli/cli` warm index
used the trusted offline route. Source-only retries also recovered
OpenTelemetry Go, Distribution and SeaweedFS. The selected source-only graphs
match the earlier C-73 score across all 40 pins, at 5,271,468 of 5,810,060
links (90.73%). [Retry receipts](integrated-module-64-go-storage-retries.json)

## Rust source-only result

Thirty-five of 40 Rust pins supplied source-only scores. The five wall
limits were Arrow, Bevy, Polars, rustix and SWC. The scored graphs held
3,457,705 Rust links, with 1,299,906 at Level 2 (37.59%). Of these,
62,452 carry recorded assumptions. There were zero additional library
module links. The original cohort scored 41.31% across 19 finished pins
and the added cohort scored 34.83% across 16 finished pins.
On the same 18 original pins that SW-6 could score, Rust source-only Level 2
including library modules rose from 42.92% to 45.10%. The 19-pin figure also
includes Embassy, which finished on current main.

All 40 offline Rust configurations were attempted on main. Of the 33 runs
that finished, 24 reported `used` cold and `stale` warm, one reported
`stale` on both indexes, six stayed partial and two were unavailable.
Seven attempts reached the wall limit. Main supplied no usable warm
toolchain graph, so the Rust baseline uses the source-only score. The
separate ten-pin replay measures the local cache fix.

### Later paired Rust cohort

Integrated main `04fd3912` produced same-build exports for all 40 Rust
attempts in each mode. Thirty-five attempts returned source-only reports.
The paired result uses 29 verified warm offline graphs and six source-only
fallback records. Hyper and TiKV have zero source-only links after Rust
worker heap failures, leaving 33 pins with nonzero denominators. Five cold
wall limits in both modes remain unscored.

| Mode | Pins with Rust links | Rust links | Level 2 |
| --- | ---: | ---: | ---: |
| Source only | 33 | 3,457,705 | 1,299,906 (37.59%) |
| Verified offline with source-only fallbacks | 33 | 3,457,705 | 2,226,544 (64.39%) |

The paired result is 885,391 targets short of 90% at this denominator.
Embassy and Wasmer account for 536,690 open links and fell back after
the offline route reported `unavailable`. The other fallbacks were
Hyper (`stale`), Mountpoint for Amazon S3 (`partial`), Nix and TiKV
(warm wall limits). Arrow, Bevy, Polars, rustix and SWC reached their
cold limits in both modes. [Paired Rust receipt](../c-68/integrated-pair-04fd3912.json)

C-93 completed Arrow in both modes on the build merged as `26eecd09`.
The replacement replay reproduced 173,319 source-only and 371,120
offline Level 2 links. An audit of the retained databases matched all
173,319 prior definite targets, and the retained SCIP hash matched the
cache receipt. [Replacement replay](arrow-c93-replacement.json)
Adding that pin as a cross-build comparison gives 1,473,225 of 3,969,639
source-only links (37.11%) and 2,597,664 paired links (65.44%) across 34
pins with Rust links. [Arrow receipts](https://github.com/KarlLivesey/pymtheg/tree/0b39c421b57ff3c99a1bd154d2a9070fa54f0e0a/evidence/c-93/review-depth)

In the replacement warm Arrow graph, 65,996 open rows have checkout or
library offers withheld for opaque expansion. The C-83 census, with
the expected totals changed for Arrow, matched all gated rows to
physical attributes in a read-only SQLite backup and verified the SCIP
hash against its cache receipt. Of those open rows, 59,987 have a single
written `#[test]` with the native test SCIP moniker. The 1,367 unqualified
body calls with checkout offers provide a bounded compiler-proof
experiment. The census adds no scored targets.
[Census](arrow-opaque-census.json) · [C-83 method and controls](../c-83/README.md)

Six additional pins were replayed on the Arrow build in both modes.
Bevy, rustix, Polars and SWC reached their cold wall limits. SWC reached
TypeScript analysis in source-only mode. Hyper returned incomplete
zero-link graphs after Rust worker heap failures in both modes. TiKV
returned an incomplete zero-link source-only graph, and its partial
offline route reached the warm wall limit. These 12 attempts supplied
no Rust denominators. [Six-pin replay](c93-critical-pins.json)

C-98 recovered Hyper on a separate candidate build after recognizing
captured external module paths with leading parent segments. Its exact
pin completed cold and warm at the default heap with zero failed files.
It scored 7,940 source-only and 10,965 trusted offline out of 28,928
Rust links. The route reused verified SCIP and preserved all prior
definite targets. The draft is in independent review.
[Hyper recovery receipts](https://github.com/KarlLivesey/pymtheg/pull/102)

The earlier C-98 build also attempted Bevy and TiKV in both modes.
All four attempts reached the cold limit during Rust analysis and
supplied no scored denominator. [Bevy and TiKV outcomes](c98-bevy-tikv.json)

## TypeScript and JavaScript result

Thirty-eight of 40 source-only attempts finished. Thirty-three installed
attempts supplied usable graphs. Five reverted to their recorded bare
graphs after unavailable or incomplete installs. The Microsoft TypeScript
and pnpm pins reached the wall limit in both modes. The compiler pin had
120 minutes for checkout, setup, cold and warm indexes and queries. pnpm
had the standard 60 minutes.

| Mode | TypeScript and JavaScript links | Level 2 before library-module credit | Level 2 including library modules |
| --- | ---: | ---: | ---: |
| Source only | 4,848,888 | 3,094,962 | 3,198,638 (65.97%) |
| Installed declarations with bare fallbacks | 4,848,888 | 3,669,543 | 3,776,661 (77.89%) |

On the 19 comparable original pins, installed Level 2 including library
modules rose from 87.47% in SW-6 to 90.24% on current main. The 19 scored
additions returned 72.66%. The 38-pin installed score is 587,339 identified
targets short of 90% at its measured denominator.

The exact pnpm pin was replayed on integrated main `7b912a37` at the
default heap. Its 7,050 tracked files include 5,172 Rust files. Both
source-only and installed attempts reached their cold wall limits in
Rust analysis at 0 of 5,172 files. The installed dependency preparation
succeeded. Both attempts remain unscored. [Same-build pnpm receipt](pnpm-main-replay.json)

The installed pnpm control on the C-91 Arrow scratch build also hit the
60-minute limit at the same cold Rust analysis stage. [Scratch-build attempt](pnpm-main-replay.json)

### C-82 same-build TypeScript checkpoint

While both 40-pin sweeps were running, the production exporter had
35 source-only and 26 installed attempts. The 26 matching pins carried
2,813,351 TypeScript links. They scored 2,143,125 Level 2 source-only
(76.18%) and 2,459,097 with installed declarations and recorded fallback
(87.41%), including D20. The build digest is shared across both modes.
These figures describe the matching subset at export time.
[Checkpoint receipt](typescript-c82-checkpoint.json) · [C-82](https://github.com/KarlLivesey/pymtheg/pull/100)

At 38 matched pins the same build scored 3,449,101 of 4,848,888
(71.13%) source-only and 4,105,348 (84.67%) paired, including D20.
The paired result used 35 installed graphs and three source-only
fallbacks. Babel installed successfully and exhausted the default
heap during cold TypeScript analysis. Fresh and Nitro could not
supply installed graphs. The Microsoft TypeScript and pnpm attempts
were still running in both modes. [Matched 38-pin receipt](typescript-c82-matched-38.json)

The landed C-82 guard adds the deprecated Deno `patch` field. All 34
Deno configs captured across the 38 source-only and 35 installed
graphs were readable and had no `patch` field. The scores above come
from the recorded pre-guard build; the config check establishes that
the added guard has no input on these graphs.

The completed attempt list includes all 40 pins in each mode. The
scores remain 71.13% source-only and 84.67% paired across the 38 pins
with links. pnpm reached the cold Rust analysis limit in both modes.
Microsoft TypeScript produced an incomplete cold graph with 12,680
failed files in each mode, then reached the 120-minute limit during
warm TypeScript analysis. Both pins are unscored on this build.
[All TypeScript attempts](typescript-c82-cohort.json)

### C-99 provisional TypeScript checkpoint

The same 40 pins were attempted in both modes on frozen build
`74ca839f`, with C-99's linked-provider change and provisional TypeScript
module 59. The 38 scored pins carry 4,848,888 TypeScript links.
The source-only score was 3,449,101 (71.13%) including D20.
The initial paired score was 4,093,137 (84.41%). Effect crashed during
its installed warm index, and floating-ui's installer failed.

Both installed retries finished on the same build. Including the two
recorded retries gives 4,132,345 Level 2 links (85.22%), 231,655 below
90% at this denominator. The 26,997 gain over C-82 is on installed
Effect. The target audit reports 27,003 gains, six explained withdrawals
and zero retargets. Babel, Fresh and Nitro still use source-only fallbacks
on this checkpoint. Microsoft TypeScript and pnpm remain unscored.
This is a separate build from the later Nitro and pnpm replays.
[Attempt and scoring receipt](typescript-c99-checkpoint.json)

The module 61 preview `b9bbb9c2` reran the fixed Effect pin at the
default Node heap. It scored 646,463 source-only (85.94%) and 682,702
installed (90.76%) Level 2 links including D20, out of 752,240.
Both modes reused all 2,395 files on warm with zero failures or partial
files. Every normalized link, checkout candidate and library target
matched its corresponding frozen C-99 run. This replay covers Effect.
[Module 61 replay and comparison](effect-module-61-replay.json)

On a separate scratch build, the two C-95 provider checks and the
C-96 paired crate attribute proof completed pnpm at the default heap
in both modes. The TypeScript exporter counted 14,385 Level 2 links
before D20 out of 18,624. The audit matched all 1,343,923 stored links
across modes, and warm reused all 5,469 files. The compiler eligibility
for the source-only production rule remains under review.
[pnpm scratch replay](../c-96/pipeline/README.md)

The later C-96 keyword correction at `745dba81` completed fresh source-only
and installed pnpm replays in parallel at the default Node heap. Each mode
scored 629,989 of 1,325,299 Rust links and reused all 5,469 files on warm.
The 1,343,923 normalized stored links match across modes and reproduce
the earlier production replay's digest. This result covers the pnpm pin.
[Exact-head replay receipt](pnpm-keyword-head-replay.json)

## Microsoft TypeScript cold graphs

The full checkout stored 32,448 files and 988,380 links at the default
Node heap in both modes. Four intentionally encoded compiler fixtures
reported `Unsupported source encoding`. The CLI reported the graphs as
incomplete with zero module analysis errors and zero resolution errors.
A read-only scan reconciled the stored outcome counts with each cold CLI
report. These cold observations are separate from the finished-sweep score.

| Mode | TypeScript and JavaScript links | Level 2 before library-module credit | Level 2 including library modules |
| --- | ---: | ---: | ---: |
| Source only | 502,800 | 419,501 | 419,797 (83.49%) |
| Installed declarations | 502,800 | 421,025 | 421,318 (83.79%) |

Including the compiler's cold rows as a sensitivity check gives 67.61% bare
and 78.44% with installed declarations. Both warm attempts reached the
wall limit while TypeScript analysis was running again.

The later C-111 module 60 replay of the same pin saved 993,112 cold links
in each mode, with 12,463 failed files and two partial files. A read-only
comparison with the C-99 stores confirmed all 217 repaired files are
clean with the same source hashes. The remaining diagnostics match,
including the two parser failures. Both warm attempts reached the
7,200-second total limit at `graph analyze typescript: 0/27194`.
The exports omitted coverage counts, so the pin remains unscored.
[Module 60 attempts and failure audit](typescript-c111-compiler-attempts.json)

## Provisional comparisons from later pin replays

These arithmetic comparisons combine builds. The original 240 attempts
and their outcomes remain in `results.json`.

The C-69 Effect export with build digest
`fd5d5f266d63e6adc4bb8d725ce1619c57d12905115734a2bbd8f0c15b9c6d37`
scored 540,587 source-only links plus 1,275 D20 library module links,
and 549,735 installed links plus 1,259 D20 module links. Both modes
finished cold and warm at the default heap. Its 752,240 denominator
matches the frozen Effect graphs, which carried 395,225 plus 775 and
399,050 plus 756 credits respectively. Fresh kept its 10,824 source-only
targets and 264 module credits. The installed Fresh attempt was unavailable.
[C-69 replay](https://github.com/KarlLivesey/pymtheg/pull/92)

The exact C-69 and C-80 preview `adfc233e` repeated the installed
Effect result. Build digest
`c3a1fbb6158bf015b49dcbbf7a1a26ce572040ed478813ccb668788cac11702a`
produced the same 752,240 denominator, 549,735 Level 2 targets and
1,259 D20 module credits. Both indexes reported `ok`.

Substituting Effect into source-only gives 3,344,500 of 4,848,888
links (68.97%). The C-71 four-install check and five-pin calculation
yielded 3,837,980 credits. Adding Ionic's 17,952 credits after D20 and
Effect's 151,188 gives 4,007,120 of 4,848,888 (82.64%) across 38 scored
pins, with 356,880 credits to 90%. C-69 and C-71 still have review findings
at the heads used for these results. C-71 subsequently merged after its
round-seven replay reproduced the same installer delta. C-69 merged as
`c71f0e28` after both reviewers verified that the final exclusion proof
preserves the retained Effect and Fresh selections. [C-71 replay](https://github.com/KarlLivesey/pymtheg/pull/89) · [Ionic audit](../c-74/)

The newer Nushell warm export and the C-77 plus C-80 Fish replay
substitute 341,834 and 75,571 credits respectively for 306,239 and
31,349. Along with the four earlier native toolchain replays this gives
2,134,214 of 3,457,705 Rust links (61.72%) across 35 scored pins.
The Fish result uses a draft head under review. The focused ripgrep
replays are left out of this calculation because their parsed-only
denominator differs from the earlier whole-graph export.
[Rust cohort and Nushell receipt](../c-68/pinned-replay.md) · [Fish replay](https://github.com/KarlLivesey/pymtheg/pull/95)

Fresh offline runs on integrated main `04fd3912` confirmed Nushell
and raised jj from 163,868 to 180,851 and Meilisearch from 157,723
to 169,909 Level 2 links on the same denominators. The combined
comparison was 2,163,383 of 3,457,705 (62.57%) before the paired
Rust cohort above. [Three-pin report](../c-68/pinned-replay.md#three-rust-replays-on-integrated-main)

For Rust-only exports from a single build, run
`node evidence/c-68/summarize-rust-replay.mjs RUST-EXPORT.json BARE-EXPORT.json`.
The paired report checks the pin identities, release provenance, stored
counts and warm route state for all 40 attempts in each mode. It records
which result each pin contributes and lists the remaining blockers.

## Later integration checkpoints

On `49b32835`, 39 pinned TypeScript repositories completed source-only and
37 completed with installed declarations. The paired checkpoint scores
4,185,827 of 4,867,553 links (85.99%), with 3,464,366 source-only (71.17%).
Babel fell back after exhausting the heap in cold installed analysis, and
Fresh fell back after the installer reported a missing manifest. The
separate Microsoft TypeScript attempts retain their own build provenance.
Compared with the same 39 pins on `e33459ae`, Effect gained 31,736 Level 2
links and Babel's source-only graph gained nine across 41 new sites.
[Per-pin checkpoint](typescript-49b32835-39.json)

The Ionic diagnostic used the same 12 installs with the inferred compiler
roots divided by install directory. It preserved all link sites and gained
432 Level 2 links including library modules. The 211 Angular sites that lost
their checkout target after the additional installs all selected library
targets in the split. The run uses scratch runtime changes and has one
partial file in each phase.
[Matched diagnostic](typescript-ionic-inferred-isolation.json)

The Embassy source-only pair measures Rust branch-condition preservation
and the audited `defmt::Format` derive. On the same 516,430 sites, Level 2
rose from 193,279 to 196,173. The comparison preserved every prior
resolved or library target. Both warm indexes reused all 2,514 files.
[Matched replay](embassy-defmt-format-replay.json)

The signed Drizzle declaration preparation also reproduces on
`882d5603`. Both installed graphs have 188,916 sites and clean cold and
warm reports. The prepared run gains 51,738 Level 2 links with zero
withdrawals or retargets. Both warm indexes reuse all 972 files.
[Integrated replay](drizzle-verified-declaration-integrated-replay.json)

On module 67, the same signed Drizzle preparation again adds 51,738 named
targets. The Material UI preparation adds 21,639 named targets. Each pair
keeps its site inventory and prior named targets. The prepared graphs are
recorded alongside their standard installed attempts.
[Drizzle replay](typescript-drizzle-module-67-declarations.json) · [Material UI replay](typescript-mui-module-67-declarations.json) · [Material UI reproduction](mui-verified-helper-declarations.sh)

The initial Babel diagnostic could continue compiling after its property
probe. A synchronous repeat with the stock compiler returned one property
declaration after 19,864 type instantiations. A separate instrumented run
reached its instantiation bound during overload resolution. Deferring the
first expensive warm-up moved the diagnostic stop to `fields.ts`. A checker
restart after that first warm-up still ran out of memory. Neither control
published a graph.
[Diagnostic and correction](babel-fresh-checker-query.json)

Both Microsoft TypeScript modes finished on the default-heap build
`15e84320`. Source-only reached 422,992 Level 2 links and installed
declarations reached 424,523, each out of 507,602. The cold and warm
indexes report incomplete with 12,456 failed files in each mode.
[Source-only](typescript-release-stored-results-source.json) ·
[Installed](typescript-release-stored-results-installed.json)

The module-67 build completed the fixed 40 TypeScript/JavaScript pins with
4,636,761 Level 2 links out of 5,380,709 paired (86.17%). The source-only
companion has 3,900,409 Level 2 links (72.49%) on the same denominator.
Microsoft TypeScript reached the installed warm limit, Babel crashed and
Fresh could not install. Those three pins use their source-only scores.
All 4,030 unit tests passed on the pinned server at the default heap.
[Module-67 attempts and scores](integrated-module-67-typescript.json)

The compiler-baseline recovery candidate replays all 12,456 failed files
from the later source-only compiler graph. Section-aware analysis recovers
9,685 clean and 567 partial results, leaving 2,204 failed. The reduced
replay records 342,545 link drafts, with one local target at 271,720 sites.
Exact-pin source-only and installed verification is running separately.
[Failure cohort replay](typescript-compiler-baseline-recovery.json)

Both module-69 cold indexes on the exact compiler pin ended with 2,205
failed files. Both warm attempts ran out of heap after the TypeScript
resolver returned its decisions. These attempts supply no score.
[Module-69 warm failure receipts](typescript-compiler-69-warm-failures.json)

On a read-only copy of the interrupted module-69 store, the old SQLite
reader exhausted the default heap while loading the links for validation.
Decoding rows as SQLite yields them completed the same phase with all
850,861 TypeScript links byte-identical to the saved rows. The pinned
focused suite passed 131 tests. Fresh exact-pin and 39-pin cohort replays
are running on the build with the streaming reader.
[Memory replay](typescript-compiler-resolution-memory.json)

The UTF-16 follow-up captures both BOM-marked source fixtures from the
compiler pin. The invalid UTF-8 control retains its capture error.
[Encoding replay](typescript-compiler-utf16-replay.json)

Initial workspace snapshots in command baselines recover another 716 files
in the stored-text replay, leaving 1,488 failed. The latest candidate
recovers 10,382 clean and 586 partial results in that same cohort.
[Workspace snapshot replay](typescript-compiler-workspace-recovery.json)

On module 71, both modes completed the cold index on the exact Microsoft
TypeScript pin. Each graph has 1,487 failed files, 587 partial files and
zero stale files or module-level errors. The remaining failures comprise
1,451 syntax diagnostics, 32 compiler analysis failures, two compiler parser
exceptions and two invalid encodings. The pin stays out of this build's
coverage score. Both warm attempts ran out of heap.
[Exact module-71 cold receipts](typescript-compiler-71-cold.json)

Accepting line comments before the first filename directive recovers 54
more files in the stored-input replay, 44 clean and ten partial. All 10,968
previous recoveries match exactly, and all recovered facts pass the graph's
range, identity and serialization checks. The replay leaves 1,434 failures.
[Comment preamble replay](typescript-compiler-comment-preambles.json)

The module-72 candidate reported 1,433 failed and 597 partial files in
both cold modes, with zero stale files or module-level errors. The warm
attempts were still running at the receipt cutoff. The two module-71
warm failures are recorded separately from those cold results.
[Module-71 and module-72 attempts](typescript-compiler-71-72-attempts.json)

The draft checkpoint's TypeScript runs share a directory build. Its two
shipped Go runtime source assets match their Git blobs. This supplementary
check covers inputs outside the scope of the legacy sweep build hash.
[Runtime source asset receipt](integrated-draft-runtime-inputs.json)

On draft `2a9df1c2`, the 39 TypeScript/JavaScript pins outside the separate
Microsoft TypeScript runs scored 3,476,154 of 4,872,542 links source-only
(71.34%) and 4,212,510 of 4,872,542 paired (86.45%). All 39 source-only
attempts and 36 installed attempts finished. Babel exhausted its worker
heap, Fresh had no supported install manifest, and pnpm hit the cold wall
limit. Each uses its finished source-only graph in the paired score. The
exports reconcile to the stored miss inventories and all 78 selected
checkout HEADs match the manifest. The paired subtotal is 172,778 links
short of 90% across these 39 pins.
[Per-pin receipt and export hashes](integrated-draft-typescript-39.json)

On the same build, the signed Drizzle declaration preparation adds 51,738
credited links, raising that pin from 129,470 to 181,208 on the same
189,060 sites. The store comparison matched every captured file hash and
site and found zero withdrawn or retargeted answers. Warm indexing reused
all 972 files. Substituting this one measured installed result raises the
39-pin draft subtotal to 4,264,248 of 4,872,542 (87.52%).
[Prepared Drizzle replay](integrated-draft-drizzle.json)

Material UI's two lockfile-verified helper declarations add another 21,639
credited links on the same build and the same 479,965 sites. The replay
preserves all prior target identities and adds version evidence to 10,890
existing library records. Warm indexing reused all 28,585 files, with the
same one failed file as cold. Using both prepared installed results, the
39-pin draft subtotal is 4,285,887 of 4,872,542 (87.96%), 99,401 credited
links short of 90% on those pins.
[Prepared Material UI replay](integrated-draft-mui.json)

The separate Babel checker-budget candidate completed both installed passes
at the default heap on the exact Babel pin. The report counts 252,767 sites,
of which 120,843 are unresolved. Even if every resolved, library and
ambiguous site qualified for Level 2, Babel could add at most 3,260 credits
over the 39-pin draft's source-only fallback. That leaves at least 96,141
credits to find at the observed denominator. Integrated verification is
still pending. [Babel completion receipt](https://github.com/KarlLivesey/pymtheg/blob/af80b4daef29210a27ed2e5fd661c876d0610a1a/evidence/coverage-120/babel-checker-instantiation-bound.json)

The compiled module-77 integration exposes a checker-state problem with
the bound. A stock TypeScript 5.9.3 probe forces 30 queries to stop after
1,000 instantiations each. A later unrelated expression has type `string`
and a callable `run` in a fresh checker. After the stops, it has type `any`
and no proven `run`. A scratch compiler with an observation-only getter
also reports 60 outstanding instantiation frames after the same 30 stops.
The warm-up rebuilds its checker after a stop. The failed-file dependence
walk can continue on that checker, so the integration still needs a proof
that extraction only uses an intact checker. The probe establishes the
failure mechanism with a lower test bound. It supplies no corpus score.
[Stock-compiler probe](babel-checker-state-probe.mjs)

The module-78 trial discards the checker if the failed-file walk hits the
instantiation bound. It retries on a fresh checker and uses the existing
unknown-dependence rule at the stopped source site. A reduced-bound fixture
stops ten times and builds eleven programs. The member target and an
unrelated call match the uncapped control, and the call that depends on
invalid code stays unresolved. One other call is withheld at the compiler
limit. The regression fails on module 77, which keeps using one checker.
The trial build is `5cda5381` with directory digest `f56ec4b3…8181`.
It passes 156 focused TypeScript checks and 13 graph memory checks.
The first source-only and installed Babel replays were interrupted by a
dev-server restart during cold analysis. Both run directories were lost
with server scratch. The new attempts rebuild the trial at `bbca1870`
and record digest `de9e934b…1ae3` under `graph-runtime-v2`. They use the
unchanged Babel pin, Node 24.21.0 and the default heap. The interrupted
attempts supply no score.

Babel source-only finishes cold and warm on `bbca1870` with identical
TypeScript link rows and the earlier 128,664 credits across 252,767 sites.
Warm re-indexing repeats full analysis because 953 JavaScript syntax
diagnostics require a program check. A separate warm-path trial on the
unchanged checkout rechecks those diagnostics in isolation and reuses the
project graph in 31 seconds, compared with 12:10 on the basis. All six
compared graph tables stay identical. The installed replay remains
separate. [Source-only attempt](integrated-trial-babel-source.json) ·
[Warm-path trial](https://github.com/KarlLivesey/pymtheg/pull/122)

A separate installed Babel trace writes phase events directly to stderr.
It uses the retained install read-only with private graph state. The
420-second cap expired before any graph was published. The trace reached
159 compiler programs and finished warming the last one, with 42 roots
and 1,393 loaded files. The two recorded failed-file dependence walks
finished in 2.732 and 0.235 observed seconds. No checker-bound stop or
extraction overflow was logged before the diagnostic cap. The trace
identifies where to add file-level progress events. It is outside the
coverage score.

The file trace reached Babel's 17,336-root inferred program. Its failed-file
dependence walk stopped while scanning seeds in the 14,146-file rebuilt
program. Extraction reported the stop as a stack overflow in the Yarn
release plugin, losing the occurrence whose dependence needed to remain
unknown on the next walk.
Preserving that location reduces the regression fixture from 11 compiler
programs to four. The triggering `consume` call keeps its control target,
and the member whose dependence remains unknown is withheld.
The updated fixture fails on `5ec8e2a8`. On `835701a2`, it passes with
all 125 other focused TypeScript checks. With the classifier correction,
the installed diagnostic preserves the first stop as a seed in
`packages/babel-helper-create-class-features-plugin/src/fields.ts`
at the parameter spanning UTF-16 offsets 13,414–13,420. It restarts
from a fresh checker. The diagnostic
later reached its 24-minute cap after 17 stops, with no published graph.
Several stops were in different parts of the same `fields.ts` file.
The production installed replay on the new checkpoint is separate.

A follow-up isolated a stop shared by five sibling bindings in
`fields.ts`. They all read the same destructuring pattern type. The
corrected diagnostic stopped once at the pattern and next stopped in a
different declaration. The product change shares the stopped type and
initializer queries and keeps the per-property lookup distinct. A
regression uses a fresh checker and verifies that all affected siblings
have unknown dependence while an unrelated declaration stays clear.
Both controls fail when their handled stop is absent. All 127 focused
checks pass on `b40bd0b7`. The read-only installed comparison runs with
those changes in the integrated diagnostic. A separate warm-up policy
control reached its 40-minute cap after 42 dependence-walk stops and
published no graph.
[Stop-location fix](https://github.com/KarlLivesey/pymtheg/pull/120)

An installed Rollup replay on `bbca1870` finishes cold and warm and
reproduces its earlier aggregate of 77,124 credited links across 133,578
sites. Two generated parser fixtures account for 19,650 of its 25,957
`no-symbol` call misses. Their parser class extends an unbound base and the
lockfile provides no ANTLR package. The separate `external` examples for
`console.log` and `Object.freeze` carry the failed-file assumption in the
test program. [Replay and miss audit](integrated-trial-rollup-miss-audit.json)

Both separate Microsoft TypeScript attempts on this draft hit the
three-hour wall limit. Source-only completed cold with 1,433 failed and 597
partial files, then entered full TypeScript analysis again on warm. Its
retained store has 1,396 certified content failures and 37 retryable
failures, including 32 with compiler analysis diagnostics. Installed mode
timed out during the cold pass. Neither attempt contributes to the subtotal.
[Compiler attempt records](integrated-draft-compiler-attempts.json)

The transcript recovery review at `25a81fd7` found that `src/a.ts` and
`other/a.js` can appear as `a.ts` and `a.js` in one harness input. Ordinary
indexing finds the call to their shared global ambiguous. Recovery assigns
it to `a.ts` because it treats the same-basename JavaScript input as
emit. Renaming the JavaScript section in the transcript restores the
conservative shared-scope result. The pinned harness prints input
basenames and uses the same file delimiters for inputs and outputs, so the
basename match alone does not establish the emit boundary.
[Entry-point probe](typescript-baseline-emit-boundary.mjs) · [Reviewed PR](https://github.com/KarlLivesey/pymtheg/pull/115) · [Pinned harness](https://github.com/microsoft/TypeScript/blob/21ba970871efd2766ee46813d0bb67253e7878fa/tsc/internal/testutil/tsbaseline/js_emit_baseline.go)

Main `272650f8` includes C-117. New directory sweeps require and hash both
Go runtime source assets and verify the compiled module paths before
creating attempt records. Their receipts carry `graph-runtime-v2`.
Earlier draft sweeps retain the legacy digest and their supplementary asset
checks. [Merged provenance change](https://github.com/KarlLivesey/pymtheg/pull/112)

The Go recheck on draft `2a9df1c2` finished all 40 pins in each mode. The
legacy build digest is `c074ff3d…743f`, with the shipped Go assets verified
separately. The 38 shared-cache pins and the prepared gRPC and OpenTelemetry
pins all report `used` on warm. The fixed pin list, build digest and stored
miss counts were reconciled across the exports. With library modules
credited, source-only scores 5,271,468 of 5,810,060 links (90.73%). Trusted
offline scores 5,329,539 of 5,809,812 (91.73%). These reproduce the frozen
Go totals on the draft. [Per-pin receipt and excluded attempts](integrated-draft-go.json)

The draft's full unit run disconnected before printing a suite summary.
A focused replay reproduced its logged scaling failure. The ambiguous
query returned 400 rows, but the test counted zero because it only observed
eager SQLite reads. Streaming reads need the same accounting in the scaling
check. [Interrupted suite and focused replay](integrated-draft-unit-attempt.json)

Two Rust integration candidates combine TiKV's shared variant budget with
Polars' longer traces and opacity clears, plus the current Cargo proof,
transcript correction and directory provenance. The eight-glob regression,
trace matching and memo clear controls pass together. At the same two
million evaluations of the retained Polars request, the combined and prior
memos reach the same 85,061 post-export roots with the same lookup counts.

An offline Cargo control returns `E0659` when a glob and the extern prelude
supply different modules for a `use` head. The base graph chooses the glob
target and the candidate with the Polars import-head rule chooses the
dependency target, both as definite. Removing the competing glob makes
the compiler accept the import. The second integration candidate combines
the memo changes while leaving the import-head rule out. The TiKV sweeps
are tracked separately for each build.
[Integration checks and exact builds](integrated-rust-memo-candidates.json) · [Ambiguity probe](rust-use-head-ambiguity.mjs)

Both TiKV candidates finished cold and warm in both modes. All four
checkouts matched the pin and every warm index reused all 1,324 files.
In each trusted attempt, rust-analyzer 1.98.1 exited 101 during SCIP
generation with `evaluation shouldn't be concurrent yet`. The paired
scores therefore use the source-only exports. The memo-only build credits
163,558 of 634,507 Rust links (25.78%). The build under review with the
import-head rule credits 175,601 of 634,651 (27.67%). Each figure is for
TiKV alone. [Attempt receipts and export hashes](integrated-rust-tikv.json)

An independent TiKV trial with one SCIP worker also completed both graph
passes and hit the same rust-analyzer panic in both. It supplies no
trusted result. [Single-worker trial](integrated-rust-tikv.json)

A locked scratch dependency cache let rust-analyzer 1.98.1 and 1.100.1
finish direct TiKV SCIP generation. Both indexes decoded to 1,293
documents. TiKV's declared nightly still panicked during method lookup.
The stable indexes each lacked proof for ten build scripts and the
`tidb_query_codegen` proc macro. A Cargo check identified nightly feature
requirements, a missing Perl module for vendored OpenSSL and a CMake
compatibility error. The native check with signed Perl modules and a
CMake policy floor reached gRPC's C++ compilation, where a standalone
vendored header reproduced the missing `uint8_t` declaration. Including
`cstdint` moved the full Cargo retries past that header. Both retries
then failed on the system's missing `openssl/engine.h`. A CMake control
compiled and linked against the lockfile's vendored OpenSSL 3.5.2 with
that header. With those inputs, the declared nightly passed the locked,
offline workspace check. Its analyzer still panicked while resolving
`await`. A correction to the artifact matcher recognizes
`build-script-main` for `openssl-sys` and `typenum` and proves all 149
expected units from that exact Cargo target. All 105 route tests and
11 artifact tests passed on Cargo and rustc 1.98.1. The native check,
SCIP panic and artifact audit are diagnostics.
[Toolchain comparison and artifact audit](tikv-analyzer-toolchains.json) · [Cargo proof correction](https://github.com/KarlLivesey/pymtheg/pull/113)

The May 24 nightly predates Rust's incompatible `BorrowedBuf` change. It
passes the locked offline workspace check with the prepared native inputs.
Its SCIP index decodes to 1,293 documents and 1,290,271 occurrences. The
artifact proof accepts all 149 expected units from that target. The
production offline replay uses the same inputs with the standard trust
and diagnostics checks. This direct SCIP result supplies no score.
[Toolchain receipt](tikv-analyzer-toolchains.json)

The next integration checkpoint is `1c18ccf4`. Its
`graph-runtime-v2` digest is
`12533f184ae85dac314cafdd0b384e5a4a660cf29748c34d68260f18525a1943`.
The build passed all 27 focused checks with Node 24.21.0 at the default
heap. Babel and TiKV source-only finish on the original pins.

| Pin | Credited Level 2 links | Sites | Warm elapsed seconds | Warm files reused |
| --- | ---: | ---: | ---: | ---: |
| Babel | 128,664 | 252,767 | 31.572 | 18,242 |
| TiKV | 163,558 | 634,507 | 1.500 | 1,324 |

Both credited totals match the previous build. Babel includes 808 complete
library module links and reports 4,247 failed and seven partial files.
TiKV reports zero failed files. The May-nightly trusted run on the same
build credits 428,330 of 634,507 Rust links (67.51%), up from 163,558
(25.78%) source-only. Both checkouts match the pin and retain its lockfile.
The trusted run reports `used` cold and warm. Its 3.335-second warm pass
reuses the toolchain result and all 1,324 files. The largest remaining miss
groups are unverified receivers (88,316), possible shadowing by opaque
items (63,320) and unverified paths (25,242). The two warm stores have the
same Rust link sites, and the trusted run preserves every source-only
checkout and library target identity. An attribute census found
151,490 open rows with analyzer offers withheld for expansion. Of those,
63,957 have one written native `#[test]` attribute and its SCIP moniker.
This count describes candidates for compiler proof.
[Paired TiKV receipt](tikv-analyzer-toolchains.json) ·
[TiKV attribute census](tikv-opaque-census.json) ·
[Integration draft](https://github.com/KarlLivesey/pymtheg/pull/123)

The installed Babel run on the same checkpoint finished cold and warm.
Its 129,898 credited links (51.39%) compare with 128,664 source-only
(50.90%) on the same 252,767 sites. Both graphs report incomplete status
with 4,247 failed and seven partial files. The installed warm pass reused
18,242 files in 32.695 seconds. Its matched graph comparison records 442
more resolved-to-unresolved transitions than the earlier isolated Babel
candidate had against the same source-only graph.
[Paired Babel receipt](integrated-checkpoint-babel.json)

Microsoft TypeScript also finished both cold and warm passes on
`1c18ccf4` at the default heap. Its 857,598 TypeScript and JavaScript sites
contain 654,202 credited Level 2 links source-only and 655,734 with
installed declarations. Both modes reported 1,447 failed files and 599
partial files. The warm passes both spent over 35 minutes in the index.
The two older wall-limit attempts retain their separate receipt.
[Paired Microsoft TypeScript receipt](integrated-checkpoint-microsoft-typescript.json)

The local-call draft tracks direct `eval` by enclosing function. On the
tracked Yarn release within Babel, an isolated replay resolves 7,165
previously unresolved calls across the same 51,608 sites. Every earlier
target and all other site outcomes match. The full Babel source-only
replay gains 7,180 credits across the same 252,767 sites, with zero
withdrawals, retargets or other site changes. The installed replay is
still running on that build.
[Local-call draft and receipt](https://github.com/KarlLivesey/pymtheg/pull/126)

On the integrated `bbca1870` build, TiKV source-only finishes cold and
warm with zero failed files. Its 163,558 credited Rust links across
634,507 sites match the earlier Rust memo-only subtotal. The warm pass
reuses all 1,324 files. [Integrated source-only replay](integrated-trial-tikv-source.json)

The combined Polars diagnostic stopped at the 12.5-million-evaluation
bound after 688,458 post-export roots. Peak RSS was 4,142,080 KiB. Its
result remains outside the coverage score.
[Bounded Polars replay](integrated-rust-memo-candidates.json)

A fresh analysis request from Polars pin `3894d7fa` on `bbca1870`
contains 2,387 Rust files, 49 context records and 662,236 parsed links.
Node 24.21.0 used its default 4,496,293,888-byte heap limit. The request is
261,520,990 bytes with SHA-256
`6c17579732bb48124bc499c197f4ca01c34c4a7fedc7d87af308ee32916ca28c`.
This capture stops at the worker entry point and supplies no graph score.

At two million full lookup evaluations on that request, the existing
memo reached 39,039 evaluated root lookups. A scratch control that
retained entries across guard changes reached 151,488. The guard-aware
trial reached 151,453. The two busiest glob heads in Polars's
`frame/mod.rs` fell from roughly 44,000 evaluations each to 4,352 in the
guard-aware trial. The trials use the previous instrumented resolver
with the import-head rule. The new draft keeps only the guard
invalidation change. It passes 43 focused checks. On Vector pin
`62db1667`, we compared all 423,728 links and the complete file, context,
symbol, checkout-candidate and library-target tables. The digests agree
after mapping project-specific IDs and sorting unresolved target ID
sets. The comparison found zero changes in resolution or definite
targets. The bounded Polars runs are unscored. [Guard invalidation draft](https://github.com/KarlLivesey/pymtheg/pull/124)

Without the import-head rule, a separate Polars probe stayed at the
`polars_bail` lookup in `polars-cli` through four million evaluations.
At the 600,000-evaluation comparison point, the 4,096-test limit had
discarded 134,715 traces. The 8,192-test candidate reached 1,459 evaluated
root lookups and discarded 11,521 traces. The 16,384-test candidate
reached 1,458 roots at the same Polars Python group with zero discards.
Its peak RSS was 3,600,848 KiB under the default Node heap.

Draft `a022d240` applies the larger limit only during early macro lookup.
All 43 focused tests pass, and the normalized Vector tables still match
the integration checkpoint. The Polars source-only replay uses
graph-runtime-v2 digest
`6faa7a9628569d64318d5e1a8a5d6f73823c15ef91b2fa0b22183aee7f330c2e`.
The declared Polars nightly completed the locked dependency fetch. Three
Python-runtime build scripts then tried to write in the read-only
diagnostic checkout. The locked offline check passed in a disposable
writable copy at the same pin. The Cargo lockfile still has SHA-256
`badcf82998ea6784669e0379e448d697ec7f41055c969ecf9a44f2d2674a0970`.
The direct SCIP replay also succeeds in the writable copy. The scanner
decoded 2,368 documents and 1,331,519 occurrences from the index with
SHA-256 `7923d85b1ce02230b0349981c5c85e9ca433add7d845d416a33fd4fec44de0ad`.
The direct replay supplies no graph score. The matching trusted offline
sweep uses that nightly and a copy of the locked dependency cache.
[Early trace fix](https://github.com/KarlLivesey/pymtheg/pull/124)

At the early `panic` lookup in the Polars parquet tests, a second draft
groups memo variants by one required ancestor. On a matched diagnostic
prefix of one million evaluations, the prototype reduced variant checks
from 118,505,337 to 54,086,839. Memo hits, misses, insertions and evictions
matched. Vector's six normalized tables matched exactly, including all
423,728 links. A separate source-only sweep measures completion on the
full Polars pin.
[Memo draft and receipt](https://github.com/KarlLivesey/pymtheg/pull/127)

On the 43-file SWC declaration-blame subset that retains both
`wrap-contracts` bundles, the control and intrinsic producer-miss cache
trial each hit the 45-minute diagnostic limit. The cache reduced repeated
checker reads from 100 to one in a focused opaque-receiver fixture, and
the TypeScript resolution and re-index suites passed 266 checks. The
subset results remain incomplete and unscored.

An instrumented copy of that trial stopped at 20 million producer reads
on the same SWC subset. It counted 10,926,214 reads of dynamic-write
receivers and 22,392 reads of receivers for the requested property key.
The producer cache served 9,631,726 opaque results and 1,746,086 known
values. The dynamic-write scan remains the main source of repeated work
in this diagnostic. No sweep result was produced.

The follow-up prunes only dynamic-write receivers that have already
produced a context-independent opaque result. A focused fixture reduces
200 receiver reads to 101 while preserving the veto for a proven alias
and the separate rule for writes to a known key. The unchanged 41-file
control retains all 360 site outcomes. This subset excludes the two
minified bundles. [Draft change and receipt](https://github.com/KarlLivesey/pymtheg/pull/121)

A separate SWC draft uses the symbol in the compiler's warm-up assertion
to identify the failed namespace declarations. The 41-file subset
needed two programs, down from 25, and recovered 24 consumers. All 38
affected links in those consumers stayed unresolved. The full source-only
replay included both bundles and exhausted the default worker heap during
cold TypeScript analysis. It produced no scored graph.
[Merged namespace draft and receipt](https://github.com/KarlLivesey/pymtheg/pull/125)

TypeScript module 64 uses the compiler's property lookup for emitted
detached calls such as `(0, runtime.jsx)(...)`. A matched installed
replay gained 14,861 Level 2 links on Material UI and 12 on Rollup. The
replays kept every prior target and every link site. Material UI's
source-only score stayed at 385,581 of 479,866. The six graph attempts
retained their failed and partial file counts.
[Matched replays](typescript-detached-calls-replay.json)

The module-65 candidate follows the compiler's namespace lookup for
qualified TypeScript types. Effect's matched source-only replay gained
1,773 Level 2 links, and the matched installed replay gained 1,769. The
replays kept every prior definite target and link site. Both candidate modes
finished cold and warm with zero failed files.
[Effect replay](typescript-qualified-names-effect.json)

The separate Material UI preparation derives two CommonJS helper
declarations from the lockfile-pinned Babel runtime. On module 64 it
raises installed coverage from 417,362 to 439,001 Level 2 links on the
same 479,866 sites. It adds 21,639 named helper calls and supplies
version evidence for 10,890 existing imports.
[Prepared replay](typescript-mui-verified-helper-declarations.json)

Arrow's exact `49b32835` replay scores 371,165 Level 2 Rust links in
trusted offline mode and 173,660 source-only on the same 511,934 sites.
The offline graph preserves all 173,693 prior resolved or library
targets. The separate replay with Arrow's declared Rust 1.100.0
toolchain remained partial.
[Matched replays](rust-arrow-pinned-offline-pair.json)

Vector's locked offline workspace check succeeds with signed Perl modules
for its vendored OpenSSL build. Wasmer's C API check succeeds with the
unfiltered locked Cargo archive set and three verified Git links.
[Input preparation](rust-offline-build-preparation.json)

The prepared Vector replay on `882d5603` scored 270,758 of 421,902 Rust
links. Both indexes used the trusted analyzer route under the same key,
and warm reused its cached SCIP and 1,605 files. The two failed files are
JavaScript Hugo templates. This is a single-pin checkpoint.
[Vector replay](rust-vector-prepared-offline.json)

Wasmer's prepared replay on `0f0bd38c` rose from 111,583 source-only to
252,414 trusted offline Level 2 links on the same 308,561 Rust sites.
The immutable-store audit matched all prior resolved and library targets.
The warm index reported `used` and reused the cached SCIP under Rust 1.99.0.
[Wasmer replay](rust-wasmer-pinned-offline-pair.json)

The C-83 census found 89,606 open Vector rows with analyzer offers withheld
for opaque expansion. Of these, 42,120 had a single written `#[test]` with
the native test SCIP moniker. Another 32,996 had `tokio::test` as their
attribute stack. These counts describe candidate sites for expansion proof.
[Vector census](rust-vector-opaque-census.json)

A locked offline check of the `vector-core` tests supplied C-101 compiler
receipts for 214 unqualified free-function calls and 95 concrete inherent
associated calls. The root Vector test target supplied 1,414 additional
receipts. The audit matched 1,723 distinct written sites to the stored
checkout offers across both targets. The graphs retain their original scores.
[Vector compiler receipts](rust-vector-native-test-proof.json)

The extended Bevy replay stopped inside a derive-helper scan that read
crate-root globs with the nested `tests` namespace still active. The module
walk candidate uses the parent placement when it reaches that boundary.
A compiler-accepted fixture reproduced the false opacity and recovered
`nested::Item`. Ordinary search refreshed the result under Rust module 64.
[Fixture receipt](rust-helper-module-walk.json) · [Lookup replay](bevy-indexed-lookup-diagnostic.json)

## Reproduce

Build `f3f8c17c` with the pinned dev-server toolchains in a separate directory.
From the checkout containing this manifest, run
`node scripts/sweep/run.mjs --local-build "$BUILD" --manifest sweep/repos-120.json`
with `BUILD` pointing to that directory. Repeat with `--installed`,
`--go-toolchain` and `--rust-toolchain`. Give each mode its own `--output`.
Use a writable scratch Cargo cache for the Rust route. Fetch dependencies on throwaway
copies before measuring the offline route. TypeScript installation uses
the pinned package manager and disables lifecycle scripts.

Export each mode with `scripts/sweep/coverage-export.mjs --refresh --results`
and name the four exported JSON files `bare-export.json`,
`installed-export.json`, `go-toolchain-export.json` and
`rust-toolchain-export.json`. Run `summarize.mjs` with that directory. It
checks pins and build digests, reconciles every scored denominator against
the missing-link inventory, and writes the per-pin outcomes and comparison
as JSON.

## Source checks for coverage work

The installed Effect pin accounts for 295,348 `deno-import-unverified`
links. Its root Deno config excludes `packages/ai`, among other paths,
while packages there have their own TypeScript project configs. Pymtheg's
Deno import selection uses the nearest config directory and currently
ignores this exclusion. In a minimal workspace, an explicitly configured
TypeScript path alias resolves `helper()` to the checkout without the
root Deno config. Adding the Deno config with an exclusion for that same
package makes the call `deno-import-unverified`. The next coverage probe
should distinguish which route owns files in mixed Node and Deno projects
and withhold a definite answer when their applicable bindings disagree.
The count is the size of the affected reason group on Effect. Some sites
may still be unresolvable under the correct route.
[Pinned Deno config](https://github.com/effect-ts/effect/blob/4d6ba15caf0df09d5b8c4f23e5b745f80e94baa4/deno.json)

On SeaweedFS, 47,933 Go links carry `invalid-code` because three generated
protobuf files exceed the extractor's 500-level walk limit. The failing
expressions are flat source-level chains of string literals that the parser
represents as deeply nested binary trees. A minimal fixture with 701
concatenated literals and an equivalent single literal both compiled with
Go. Pymtheg reported one failed file and one unresolved link with the chain,
then zero failed files and zero unresolved links with the single literal.
This makes iterating over a flat concatenation a concrete Go candidate.
The 47,933 figure counts affected links. Recovery needs to be measured
after the traversal changes.
[Pinned generated file](https://github.com/seaweedfs/seaweedfs/blob/bf14326c3cba7d3bbd87e7cb55da38da10122955/weed/pb/filer_pb/filer.pb.go#L7472)

Two workspace-entry misses on pins that installed successfully have
checked-in evidence the resolver could use. Changesets exports
`./dist/index.mjs` from `@changesets/errors`. Its package build config
inherits the root tsdown config, which declares `src/index.ts` and `dist`.
The source file exports the `PreExitButNotInPreModeError` class used by
`packages/pre/src/index.ts`. A rule for this case would need to follow the
static config import and prove the single selected entry.
[Pinned package](https://github.com/changesets/changesets/blob/9a035ec36045aeb6141dd0bbac9ab9e3c69ac0bc/packages/errors/package.json)

Vitest publishes a `__vitest_source__` export condition pointing to
`src/public/index.ts`, whose re-exports include `test`. Its ordinary import
condition requires built `dist` files. A source fallback would need to
prove when that custom condition applies and preserve the ordinary answer
where the built entry exists. The sampled file is intentionally a failing
type test, so its import and its type diagnostics need separate treatment.
[Pinned export map](https://github.com/vitest-dev/vitest/blob/161e25f663a838f6a30890f8a6827ff83ff1b3c7/packages/vitest/package.json)

## Rust cache regression found by the sweep

An unchanged second index could replace trusted Rust answers with source-only
rows. Two inputs caused this in the sweep:

- Crossbeam listed the checkout root in its Cargo workspace. The external-path
  check treated the empty relative path as outside the checkout. Its recursive
  fingerprint then included Pymtheg's own newly written graph files.
- ripgrep's Cargo metadata resolved registry packages inside the run's
  temporary Cargo home. The saved fingerprint included those unpacked copies.
  The run removed them at cleanup, so the next cache verification failed.

The local fix treats the checkout root as internal and excludes package paths
that resolve inside the run from its persistent external-input fingerprint.
Cargo archives are already represented in the cache key. External overrides
and vendor directories that resolve outside the run still enter the fingerprint.
The route key includes Cargo's cached Git refs, which can move between
offline resolutions. A fresh run discards its toolchain results if it detects
a change to the Cargo cache during indexing. The route key version changed
to invalidate older cache entries.

Both regression fixtures reported `stale` on main. They pass on the fix,
with trusted rows held on the unchanged second index and no new tool launch.
The focused run passed nine tests, including the real analyzer's external
path, vendor and build-script input cases. Real rust-analyzer replays of
ripgrep and Crossbeam each reported `used` and `cached: true` on the second
index, with the same graph counts as the first index. The replay build digest
was `75554750da3c76baf49bda5a4ba2e0151b72c86b83206595f43433f649548425`.

| Pin | Rust links | Warm Level 2 on main | Warm Level 2 on the fix | Counting only `none-seen` route upgrades |
| --- | ---: | ---: | ---: | ---: |
| ripgrep | 39,819 | 26,307 (66.07%) | 35,474 (89.09%) | 75.86% |
| Crossbeam | 34,081 | 19,165 (56.23%) | 28,067 (82.35%) | 60.94% |
| Combined | 73,900 | 45,472 (61.53%) | 63,541 (85.98%) | 68.98% |

The ten-pin follow-up used the first ten completed Rust runs from the
prefetched-cache sweep. All ten retained their cold counts, reported `used`
and hit the cache on the unchanged index. Across 612,281 links, warm Level 2
rose from 269,517 (44.02%) to 454,915 (74.30%), adding 185,398 identified
targets. Counting only `none-seen` upgrades gives 305,891 (49.96%). This
selection checks the failure mode on real pins. The expanded main sweep
supplies the coverage baseline for the full cohort.

## Verification of the local changes

The pinned dev server passed the core build, formatting, all 37 sweep tests
and all 3,931 unit tests. The tests cover cache reuse, external inputs,
MCP launch with no directory argument, and shell quoting in the commands
printed by `init`. The full rerun used a shorter scratch path for the Unix
socket fixtures.

The review follow-up also checks a changed cached branch before and during
an index, and an older sweep record whose warm response reports `stale` or
has no route. The exporter takes the route state from the response it uses
to verify the stored counts. See [the follow-up evidence](../c-68/cache-review.md).

## Babel installed with a checker instantiation bound

The figures in this section come from the runtime built from `237c614e`
(analyzer module 73). That build stopped a call at the bound but did not
yet rebuild the checker after a walk stop, and it read walk signatures and
destructured properties outside the bound. They are not results of the
current head.

With that build, Babel's installed checkout completed its cold and warm
TypeScript indexes at the default heap with the stock compiler. Warm-up
queries and failed-file dependence-walk queries could each perform 400,000
type instantiations; the 12 calls past that bound stopped as stack limits
do, and no extraction lookup was bounded. Against the same build's
source-only graph, the installed graph gained 1,855 resolved or library
outcomes and lost 161. The pins that stopped under broader or lower bounds
(Material UI, Drizzle, t3code, Vitest and Babel source-only) matched their
no-stop graphs link for link.
[Attempts, stop sites and comparisons](babel-checker-instantiation-bound.json)
