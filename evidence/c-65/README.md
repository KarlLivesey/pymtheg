# C-65 differential TypeScript program retention

The differential pass carried the original compiler host to reuse its
parses. TypeScript 5.9.3 installs a `realpath` wrapper on that host when it
builds a program. The wrapper closes over the program's reference-redirect
and symlink state. The differential pass now takes the original host's
parse cache directly. It reads that cache and the entry metadata in a
short-lived call. The base session's failure accounting also keeps only
the set of requested files. Both hosts still receive the same compiler
options, roots and file text, and TypeScript still installs its wrapper on
each host.

## Live objects

The regression in `test/graph-index-memory.test.mjs` marks the base
program with a dedicated prototype and counts its live instances after a
full collection using `v8.queryObjects`. It holds the differential host
live through the collection. It builds both programs without asking for
their checkers so shared binding state cannot create an unrelated path.
It also confirms that TypeScript wrapped the original host, that the
differential program uses the exact same parse for the unchanged file,
and that the replacement file has the new compiler text.

A second test runs production indexing. It marks types allocated by the
base checker and counts them at the first checker call in the neutral
pass. The fixture has no library files and the neutral pass replaces
its only project file. An intermediate change that passed the parse
cache directly still left the base host on the stack. Its heap snapshot
reached all 67 marked types through that host's `realpath`. The test
passes once the last host reads move into the short-lived call.

| Build on Node 24.21.0 | Live base programs with differential host held | Live base types during neutral checking |
| --- | ---: | ---: |
| `4f242bc7` | 1 | 67 |
| C-65 | 0 | 0 |

Both assertions fail on the baseline and pass on C-65 with the default
V8 settings and with `--jitless`. After `npm run build:core`, run
`node --import ./test/isolated-config.mjs --test --test-name-pattern "differential host releases|releases the base checker" test/graph-index-memory.test.mjs`.
For the baseline, apply both tests and their imports there and use
`base` in place of `sharedSources: model.parsedFiles(base)` in the host
test.

## Stored graph and work

`compare.mjs` cold-indexes the same checkout once per build, using the
same project ID. The fixture exercises all three neutral passes, with
separate calls relying on free `require` and an unbuilt workspace entry.
The script asserts both assumptions and compares all canonical graph rows
and all graph and TypeScript work counters. It passed against `4f242bc7`
and C-65. Both builds wrote 3 source files, 4 context files, 6 symbols and
9 links. Each built 5 programs including 3 neutral programs, extracted
6 files including 3 neutral extractions, and reused 0 analysis results.
Point the script at two built `dist` directories that can resolve the
pinned dependencies.

The core build and affected tests ran on the dev server. All 401 tests
passed in `graph-index-memory.test.mjs` and the
`graph-typescript*.test.mjs` files.

The live-object result isolates the base host path. It supplies no
measurement of the qualified library-target path or of peak memory on
the unfinished corpus repository.

After C-41 merged, the integration at `f5a277da` passed the core build,
repository formatting and all 100 memory, build-output and installed
TypeScript tests, with zero failures or skips.

## Large-checkout follow-up

The source-only production CLI run of C-65 candidate `ef9d0330` on
swc-project/swc `52efb5cb2c50c8348a7dc54ed42aeb35c675009a` finished
Rust analysis of 1,523 files. The Node worker exhausted its default heap
during TypeScript analysis of 50,158 files. The CLI returned exit 3 and
reported the memory limit. Peak RSS was 4,873,768 KiB over 7,202 seconds.
This records a resource limit on the older integrated code. The
live-object results above measure the separate base-host retention path.

The C-38 preview `f8ce783a` also finished Rust analysis on the same pin
and exhausted the default Node worker heap during TypeScript analysis.
The CLI returned exit 3. Peak RSS was 5,011,776 KiB over 8,043 seconds.
That preview predates C-52's bounded publication of unknown causes.
The swc result on the final integrated revision remains unmeasured.
