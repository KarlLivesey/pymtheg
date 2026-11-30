# C-52 bounded graph checks on the TypeScript pin

These runs used the public microsoft/TypeScript pin
`21ba970871efd2766ee46813d0bb67253e7878fa`, a fresh checkout and SQLite
store, Node 24.21.0, and its default JavaScript heap. The pin's dependencies
were not installed. Times and RSS are observations.

## Earlier measured revisions

| Revision | Result | Wall time | Peak RSS |
| --- | --- | ---: | ---: |
| `2189fac1`, shared judge and graph budget | Per-file result serialization failed with `Invalid string length` | 1:55:52 | 7,814,960 KiB |
| `6bd8c061`, separate budgets | The process exhausted its JavaScript heap while decoding SQLite rows | 1:48:49 | 6,949,164 KiB |

The unsuccessful `6bd8c061` run had written 27,194 file rows and 502,796
TypeScript links. The file bodies measured 4,454,491,366 characters and
the link bodies 4,464,295,356 characters. Repeating the project-wide
list of failed paths on budget-limited links accounted for the inflated
rows. The bounded example fix caps this fallback at eight paths.

A read-only SQLite join by stored link ID compared all 5,791 links with
`judge-budget-exhausted` in their stored explanation against the earlier
finished preview `9405b1ef`. Every newer link in this group was unresolved.

| Explanation | Earlier unresolved | Earlier ambiguous | Earlier resolved | Earlier library | Total |
| --- | ---: | ---: | ---: | ---: | ---: |
| Unknown dependence of overloaded parameter types | 394 | 846 | 0 | 0 | 1,240 |
| Unknown receiver dependence | 4,014 | 146 | 79 | 46 | 4,285 |
| Structural judgement bound alone | 244 | 22 | 0 | 0 | 266 |
| Total | 4,652 | 1,014 | 79 | 46 | 5,791 |

At most 125 earlier Level 2 links are in this group. The earlier preview
had no stored judge or taint budget tags. This comparison measures the
conservative refusals in the separate-budget revision and retains the
failed run as a resource-limit observation.

## Installed pins

All 19 repositories in `pins-installed.json` finished with dependencies
installed on `65f1b627`. The dev-server sweep used the existing install
policy and a build with a stderr observation of the graph counters after
each TypeScript analysis. All 19 recorded zero dependence graph queries
and zero refusals. This covers the effect of the new graph budgets on
these pins. The Level 2 counts use the repository's coverage rules.

| Pin | TypeScript links | Level 2 |
| --- | ---: | ---: |
| changesets/changesets | 12,614 | 11,017 |
| colinhacks/zod | 80,899 | 76,580 |
| dexie/Dexie.js | 36,421 | 20,606 |
| excalidraw/excalidraw | 104,294 | 98,581 |
| honojs/hono | 72,314 | 66,120 |
| mermaid-js/mermaid | 125,395 | 112,187 |
| nestjs/nest | 165,227 | 155,251 |
| oclif/core | 14,182 | 13,488 |
| pingdotgg/t3code | 162,039 | 149,104 |
| pmndrs/zustand | 7,092 | 5,927 |
| puppeteer/puppeteer | 58,189 | 52,819 |
| react-hook-form/react-hook-form | 48,865 | 38,373 |
| reduxjs/redux-toolkit | 57,054 | 46,883 |
| trpc/trpc | 107,126 | 97,138 |
| vercel/turborepo | 53,385 | 38,075 |
| vitejs/vite | 55,530 | 47,186 |
| vitest-dev/vitest | 116,096 | 95,971 |
| withastro/astro | 152,393 | 132,036 |
| yargs/yargs | 12,201 | 6,450 |
| Total | 1,441,316 | 1,263,792 |

## Completed default-heap run

On `65f1b627`, the compiler checkout finished with 27,194 indexed files,
502,796 links, 12,683 failed files, zero analysis placeholders and zero
module analysis errors. It ran for 1:16:49 and reached 5,002,776 KiB peak
RSS. SQLite held 925,552,316 characters in file bodies and 935,356,306
characters in link bodies. The largest file body was 30,372,544 characters.

The graphs recorded 179,490 queries and 150,788 budget refusals across
analysis attempts. The final store contained 5,791 unresolved links with
a judge-bound explanation and zero links with a taint-budget explanation.
The 5,791 link IDs and their unresolved outcomes match the rows captured
at `6bd8c061`. That earlier run stopped before resolution and every link
row was still unresolved, so the rest of its store supplies no final
target comparison. The earlier finished `9405b1ef` store supplied the
resolution categories in the preceding table.

The completed store has 419,497 Level 2 links, compared with 419,799 on
`9405b1ef`. That comparison spans the final receiver changes as well as
C-52's budget changes. At most 125 links in the judge-bound group had
contributed to the earlier Level 2 count.

The core build, format and all 3,715 unit tests passed at `65f1b627`.
Commit `4642cc7b` adds test-only budget options and exercises both
production refusal paths. It leaves the default behavior and version
unchanged. The pinned dev server passed the core build, format and all
63 selected tests on that follow-up.
