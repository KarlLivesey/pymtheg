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
