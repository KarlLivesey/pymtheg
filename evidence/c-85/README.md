# C-85 evidence: undecodable sources on a warm index

All runs used the pinned dev server (Node 24.21.0) with the default Node
heap. Two local builds were built from `git archive` tarballs:

- **head**: commit `8e9c563b`, which is C-85 on main `e9747455`. Build digest
  `e5684b7b55e3425a1af880aea0df2f96c10ab9dd1578070b4d11ef7fc72c6835`.
- **main**: `e9747455`. Build digest
  `5bca2c25600ebec9db96bb266224fbcd26451827b8d974a9f895d8e0f8ebef79`.

C-85 was later merged with main `78908952`. That merge brought only C-80,
the Rust toolchain route, which source-only and installed TypeScript indexes
do not use.

## Fixture

`fixture.mjs` builds a two-file TypeScript project, optionally with a
claimed `src/bad.ts` holding the single byte `0xff`, and indexes it twice
with the built CLI. On main the warm index rewrites `bad.ts`, and TypeScript
takes the full path, declining with "no previous facts". A file with an
ordinary syntax error is already reused. With C-85 the undecodable file is
unchanged, and the warm path is `reused`.

## Exact pin `microsoft/TypeScript@21ba9708`

### Coverage-sweep runs (`sweep-wall.json`)

`run-pin.sh` ran `scripts/sweep/run.mjs` for both builds in source-only and
installed mode, with the 120-minute wall coverage-120 gave this pin. All
four cold indexes finished with exit 2:

- 32,448 files, 278,955 symbols and 988,380 links;
- 12,680 failed files;
- the same four encoding failures.

Every warm index reached the wall at TypeScript analysis 0/27,194. The cold
index takes 87 to 95 minutes, which leaves the warm index about 25 minutes.
This matches coverage-120 and shows nothing about warm behaviour, so the
indexes were run again without the shared wall.

### Full cold and warm indexes (`full-source.json`, `full-installed.json`)

`full-warm.sh` checks out the pin and runs the CLI's cold index and then its
warm index. There is no shared wall, only a five-hour safety timeout for each
index. Installed mode prepares the checkout with the sweep's own
`installation()`: npm 11.21.1, `ci`, scripts off, and 0 missing packages.

Source-only results:

| Build | Cold | Warm | Warm written / unchanged | TypeScript warm path |
| --- | --- | --- | --- | --- |
| head | 4,717 s, exit 2 | 4,225 s, exit 2 | 8,612 / 23,836 | full, declined: a retried failure |
| main | 4,610 s, exit 2 | 4,034 s, exit 2 | 8,616 / 23,832 | full, declined: not one edited file |

The source-only results show four things:

- Both warm indexes keep the same counts as cold and still report the four
  encoding failures. The failures are
  `tsc/testdata/tests/cases/compiler/bom-utf16be.ts`, `bom-utf16le.ts`,
  `regexInvalidUtf8WithUnicodeFlag.ts` and its `.js` baseline.
- Head no longer rewrites those four files.
- After the warm index, head's and main's `graph_files` (32,448),
  `graph_contexts` and `graph_parse_failures` (4,064) rows are identical.
  Symbol, link, candidate and library-target rows match in number. Their
  identifiers are scoped to the project, and the two checkouts are separate
  projects.
- The remaining 8,612 rewrites are failed files whose failures are not
  certified as content, so every index retries them. Most are
  "… can only be used in TypeScript files" diagnostics on JavaScript
  fixtures, and there are 89 transient and 27 compiler failures. Head's
  TypeScript analysis reaches its retried-failure path and declines because
  at least one retried failure is not reproduced as recorded. Main declines
  earlier, because the encoding files count as edits. Both analyse in full.

Installed results:

| Build | Cold | Warm |
| --- | --- | --- |
| head | 4,076 s, exit 2, 988,380 links, 4 encoding failures | exit 3 after 2,152 s: the worker exhausted the default heap at TypeScript analysis 0/27,194 |
| main | 4,147 s, exit 2, 988,380 links, 4 encoding failures | exit 3 after 1,891 s: the same heap exhaustion |

Wall and CPU times are observations from a shared server, not limits.

## Reproduce

Run these from a checkout on the dev server:

1. `evidence/c-85/run-pin.sh SCRATCH HEAD.tar MAIN.tar` builds both tarballs
   and runs the sweep-style runs.
2. `evidence/c-85/full-warm.sh WORK BUILD [--installed]` runs one build's
   full cold and warm indexes.
3. `node evidence/c-85/summarize.mjs SCRATCH` summarizes the sweep-style
   runs.
