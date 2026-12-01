# C-70 and C-73 integrated Distribution replay

The pinned dev server ran the sweep on the fixed Distribution commit
`83264b36678b830a36faebd2d89a877fd207eeb0`. The build combines module 36's
Go extractor with the bounded selector cache. It used Node 24.21.0's
default heap. Both cold and warm indexes finished in both modes with no
failed files. The offline Go route reported `used` cold and warm, with a
warm cache hit, 95 of 95 packages clean, and no disagreements. The warm
command and SQLite export agreed. [Run receipt](integrated-distribution.json)

| Mode | Distribution Go links | Level 2 before library-module credit | Level 2 including library modules |
| --- | ---: | ---: | ---: |
| Source only | 905,747 | 718,573 | 729,535 (80.55%) |
| Offline Go | 905,677 | 723,241 | 734,203 (81.07%) |

The paired 40-pin calculation adds that replay to each baseline mode and
substitutes the C-70 result for SeaweedFS. The other 38 pin results are from
the frozen baseline. The baseline's two Distribution heap failures remain
in the archive. [Baseline](../coverage-120/results.json) · [SeaweedFS audit](../c-70/seaweedfs.json)

| Mode | Go links on 40 pins | Level 2 before library-module credit | Level 2 including library modules |
| --- | ---: | ---: | ---: |
| Source only | 5,810,060 | 5,163,616 | 5,271,468 (90.73%) |
| Offline Go | 5,809,812 | 5,221,687 | 5,329,539 (91.73%) |

Run `node evidence/c-73/paired-go.mjs` to verify the pin identities and
recalculate the paired scores. Final acceptance requires a fresh integrated
run of the fixed corpus.

## Fresh Go cohort replay

Both modes exported graphs for all 40 Go pins on `fc0bb4fb`, build
`f3df684c64eaca4eace20fc0360447fbb08789f2cecbbf5671454bd436c191dc`.
The replay used a fresh checkout and store for each attempt, the default
Node heap and the standard 60-minute allowance. Each checkout's Git HEAD
was verified against its recorded pin. The source-only score reproduced
the paired calculation exactly. [Per-pin results](cohort-results.json)

| Mode | Pins with exported scores | Go links | Level 2 including library modules |
| --- | ---: | ---: | ---: |
| Source only | 40 | 5,810,060 | 5,271,468 (90.73%) |
| Offline Go with bare fallbacks | 40 | 5,809,820 | 5,314,227 (91.47%) |
| Warm `used` attempts alone | 38 | 4,963,059 | 4,547,993 (91.64%) |
| Offline Go after preparation | 40 | 5,809,812 | 5,329,539 (91.73%) |

The first offline attempt for gRPC and OpenTelemetry lacked required
module-cache inputs. Their graphs used the source-only fallback. The
retries used `go mod download all` on separate copies of the two exact
pins with an isolated module cache. The new cold and warm attempts ran
with `GOPROXY=off` and `GOSUMDB=off`. Both finished with route state `used`
in both indexes, zero failed files, and checkout SHAs matching the
manifest. The final 40-pin offline score reproduces the paired figure
exactly. The record retains the first unavailable attempts and the retries.

Run `node evidence/c-73/score-cohort.mjs BARE-EXPORT.json GO-EXPORT.json PREPARED-EXPORT.json`
to verify pin and build identities and recalculate the scores from the warm
exports. This is a fresh Go cohort measurement on the integrated Go build.
The final three-language acceptance sweep remains open.
