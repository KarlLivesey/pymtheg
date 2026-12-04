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

## Earlier diagnosis

The fixed Microsoft TypeScript pin
`21ba970871efd2766ee46813d0bb67253e7878fa` produced cold SQLite graphs
with 502,800 TypeScript and JavaScript links in each mode. Both warm
indexes reached the wall limit during TypeScript analysis. The cold report
records four unsupported source encodings alongside ordinary syntax
failures. [Baseline receipt](../coverage-120/README.md)

The production CLI on the pinned server reproduces a narrower cause
with two small projects. Each contains `clean.ts` with an exported
function and a call. The syntax control adds `const = ;` as `bad.ts`.
The encoding control adds the single byte `ff` hex as `bad.ts`.
Each graph indexes the same files twice in a fresh workspace using
Node v24.21.0 and preview `adfc233e`. The syntax and encoding controls
both report `incomplete` and exit 2 on every pass, with two stored
links. The syntax control reports TypeScript analysis `reused` on the
warm pass. The encoding control reports `full`, declined reason
`no previous facts`, and only one file unchanged.

The indexer hashes the bytes before decoding. When decoding fails,
it retains the hash and a named failure but treats the failed capture
as changed even if the bytes are unchanged. The TypeScript module
filters this path out of its readable inputs. The unchanged-analysis
guard sees the changed path missing from those inputs and declines
reuse. A read failure with no captured bytes cannot take this shortcut.
The fixed compiler pin still needs a full cold and warm replay to
establish how much this change would save in practice.

To reproduce the two-file control, initialize a temporary workspace
with the pinned build, then run `pymtheg graph index --json` twice
without edits and compare `sync.report.analysisPaths`,
`sync.report.unchanged` and `failedFiles`.

## JavaScript syntax diagnostics in the C-82 capture

The C-82 Microsoft TypeScript pin had 32,448 graph files and 12,680
failures in each cold mode. Both warm attempts reached the wall
during TypeScript analysis. The source-only stored records held
4,064 certified content failures, 219 transient failures and 8,397
failures without a content classification.
[Attempt receipt](../coverage-120/typescript-c82-cohort.json)

Of the unclassified failures, 8,360 were JavaScript-family files with
captured text. A read-only probe used the recorded build's TypeScript
5.9.3 with `noLib` and `noResolve`, then gave the resulting syntactic
diagnostics to the existing `syntaxFailure` formatter. With
`experimentalDecorators` disabled, 8,354 complete stored diagnostic
sets matched. With it enabled, 8,326 matched, and those same 8,326
matched in both runs. Every selected file loaded and neither probe
threw. No stored failure classification changed.

The compiler's JavaScript syntax walk reads the decorator option.
Reproducing diagnostics with one default option cannot certify all
these records as context-independent. The probe sizes the cohort
whose diagnostic sets match both tested settings. The remaining
failures still matter for warm reuse.
[TypeScript syntax walk](https://github.com/microsoft/TypeScript/blob/v5.9.3/src/compiler/program.ts#L3021)
