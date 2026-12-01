# C-69 verification

Base is the integration revision `33c88ae8`. The candidate is this branch.
Tests, builds and pin measurements ran on the pinned dev server with Node
24.21.0. The Deno semantics check ran on a workstation with Deno 2.9.8.

## Deno semantics

[deno-semantics.sh](deno-semantics.sh) builds two small fixtures and prints
what Deno does with an excluded file. Its output is in
[deno-semantics.txt](deno-semantics.txt):

- an excluded file still runs with the config's import map;
- an unmapped bare import in it has no Deno binding without a `package.json`;
- `deno check` neither discovers nor accepts the excluded file;
- a negated entry discovers it again;
- with a `package.json` and `"nodeModulesDir": "manual"`, Deno resolves an
  unmapped bare import from `node_modules`.

## Tests

The new file `test/graph-typescript-deno.test.mjs` has five tests. On the
candidate all five pass. On base four fail as expected:

- the excluded, config-owned call is `deno-import-unverified`;
- the nested config's own exclusion is ignored;
- the excluded file's mapped import takes the Deno target `other/helper.ts`;
- the update sequence starts from the unverified answer.

The test for exclusion lists that cannot be read passes on both, because it
asserts the old answer.

The update test asserts the analysis path of each update:

- `full` when a Deno config or TypeScript config changes;
- `scoped` for the one-file edit.

Each update's stored links equal a cold index of the same tree.

| Check | Result |
| --- | --- |
| `npm run build:core` | passed |
| `npm run format:check` | passed |
| `test/graph-typescript-deno.test.mjs` | 5 of 5 passed |
| `test/graph-typescript*.test.mjs` (with the new file) | 489 of 489 passed |

The final candidate merges `main` `35c8a2b2`. On it:

| Check | Result |
| --- | --- |
| `npm run build:core` | passed |
| `npm run format:check` | passed |
| `test/graph-typescript*.test.mjs`, `test/graph-index-memory.test.mjs` and `test/graph-reindex-equality.test.mjs` | 542 of 542 passed |
| `npm test` (all unit tests) | 3,945 of 3,945 passed |

## Review fixes

Review of `2f19ee3b` found three cases where an excluded file took the
TypeScript route although Deno binds the name or discovers the file.
[deno-review-controls.sh](deno-review-controls.sh) records Deno 2.9.8's
behaviour, and each case has a positive control.
[Output](deno-review-controls.txt)

| Case | Deno 2.9.8 | Graph before | Graph after |
| --- | --- | --- | --- |
| Scope `/` or `file:///` maps the name | runs `other/helper.ts` | TypeScript target | withheld |
| Scope `./pkg/` maps the name | runs `other/helper.ts` | withheld | withheld |
| Scope `./other/` or `https://…` (control) | no binding | TypeScript target | TypeScript target |
| Workspace root maps the name; member excludes the file | runs `other/helper.ts` | TypeScript target | withheld |
| Workspace root maps another name (control) | no binding | TypeScript target | TypeScript target |
| `pkg/??.ts` against `pkg/😀.ts` | discovered | TypeScript target | Deno route |
| `pkg/?.ts` against `pkg/😀.ts` (control) | excluded | Deno route | TypeScript target |

The three new tests in `test/graph-typescript-deno.test.mjs` fail on
`2f19ee3b` with the wrong answers above and pass on `1aaae65c`.

| Check on `1aaae65c` | Result |
| --- | --- |
| `npm run build:core` and `npm run format:check` | passed |
| `test/graph-typescript-deno.test.mjs` | 8 of 8 passed |
| `npm test` (all unit tests) | 3,948 of 3,948 passed |

The branch then merged `main` `78908952`. On the merge, `npm run build:core`
and `npm run format:check` passed, and `npm test` passed 3,961 of 3,961.
The merge brings Rust and sweep tooling changes and no TypeScript module
change.

The Effect and Fresh replay was repeated on `1aaae65c` at the default
heap with the sweep runner. Every stored link of each graph is identical
to the `08c705cb` graph:

- Effect installed: Level 2 549,735, with 1,259 D20 module links. The cold
  index took 1,073 s at 4.24 GiB RSS, and the warm index was `ok` with
  2,395 files unchanged.
- Effect source-only: Level 2 540,587, with 1,275 D20 module links.
- Fresh: Level 2 10,824, with 264 D20 module links.

The base D20 counts were 756 for Effect installed and 775 for Effect
source-only. Effect's configs have no import map or scopes, so the
revision changes no Effect answer.

## Embedded `**` (review of `93257c8a`)

Deno 2.9.8 rejects an exclude list whose entry has `**` inside a path
segment together with other characters ("Invalid exclude config"). The
rejection applies to the whole list, even when another entry would match.
`93257c8a` read `pkg/ch**ter` as ordinary wildcards and credited a
TypeScript target in `pkg/chapter/main.ts`. Such a list now excludes
nothing.

[deno-exclude-audit.sh](deno-exclude-audit.sh) runs 51 entries beside a
valid one, each with a fresh `DENO_DIR`.
[Output](deno-exclude-audit.txt) It finds 13 rejected lists:

- the segments `ch**ter`, `**ter`, `ch**`, `a**` and `***`;
- `[**]`, `{**}` and `[a]**`;
- the same with `!`, `./` or a trailing `/`.

Whole-segment `**` is accepted in every position tried.
[exclude-audit-compare.mjs](exclude-audit-compare.mjs) reads every
entry through the built module and compares the result with Deno's
discovery. [Output](exclude-audit-compare.txt)

- 46 entries give the same result as Deno, including all 13 rejected lists.
- 5 exclude fewer files than Deno, which only keeps Deno's route: `pkg//x`, `pkg/./x`, `pkg/../pkg/x`, the empty entry, and an escaped `**`.
- None exclude a file that Deno discovers.

The new graph test has four rejected lists. One pairs `pkg/ch**ter` with a
valid `pkg/chapter`, and one negates `pkg/ch**ter`. Its five positive
controls are `pkg/ch*ter`, `pkg/**`, `**/main.ts`, `pkg/**/main.ts` and
`**/deep`. It fails on `93257c8a` for `["pkg/ch**ter"]`, which credits
`pkg/helper.ts`, and passes on `41ccf0f2`. The three earlier review tests
still pass.

| Check on `41ccf0f2` | Result |
| --- | --- |
| `npm run build:core` and `npm run format:check` | passed |
| `test/graph-typescript-deno.test.mjs` | 9 of 9 passed |
| `npm test` (all unit tests) | 3,962 of 3,962 passed |

The default-heap replay with the sweep runner on `41ccf0f2` matches the
`08c705cb` graphs, link for link:

- Effect installed: Level 2 549,735, with 1,259 D20 module links. The cold
  index took 1,100 s at 4.25 GiB RSS. The warm index was `ok` with 2,395
  files unchanged.
- Effect source-only: Level 2 540,587, with 1,275 D20 module links.
- Fresh: Level 2 10,824, with 264 D20 module links.

Effect's exclude list uses `**` only as a whole segment.

The branch then merged `main` at `04fd3912` and `7b912a37` (C-71, C-81
and C-86). Those merges change no TypeScript module source and no C-69
test. On the merge `d91093ab`:

- `npm run build:core` and `npm run format:check` passed;
- `npm test` passed 3,970 of 3,970;
- the audit comparison again gave 46 same, 5 conservative and 0 wrong.

The pin replay above stands for this head, because the TypeScript source
is identical to `41ccf0f2`.

## Exclusion grammar (review of `8349143c`)

The review found three more cases where the graph took the TypeScript route
though Deno 2.9.8 discovers the file:

| Entry list | Deno 2.9.8 | `8349143c` | Now |
| --- | --- | --- | --- |
| `["pkg/chapter/*.ts//"]` | discovers `pkg/chapter/main.ts` | TypeScript target | list unused |
| `["pkg/chapter", "https://"]` | rejects the configuration | TypeScript target | list unused |
| `["pkg/*.ts"]` against `pkg/.setup.ts` | discovers it | TypeScript target | Deno route |
| `["pkg/chapter/*.ts/"]` (control) | excludes | TypeScript target | TypeScript target |
| `["pkg/.*.ts"]` (control) | excludes `pkg/.setup.ts` | TypeScript target | TypeScript target |

Each entry must now fit a strict grammar:

- an optional leading `./`;
- single-`/` segments, each `**` or an ASCII name of letters, digits and
  `._@+~-` with `*` and `?`;
- one optional trailing `/`.

Any entry outside the grammar disables the whole list. Matching works per
segment. A wildcard at the start of a segment never matches a dot name.
`**` matches zero or more segments but never enters a dot directory.

[deno-exclude-dots.sh](deno-exclude-dots.sh) covers 42 entries against
dot files and directories, recursion, trailing slashes, URLs and spaces,
each beside a valid `keep.ts`. [Output](deno-exclude-dots.txt) Both
audits now print each entry JSON-quoted, so trailing spaces survive.
`exclude-audit-compare.mjs` reads each entry through the built module:

| Audit | Same as Deno | Excludes fewer files | Excludes a file Deno discovers |
| --- | ---: | ---: | ---: |
| [deno-exclude-audit](exclude-audit-compare.txt) (51) | 46 | 5 | 0 |
| [deno-exclude-dots](exclude-dots-compare.txt) (42) | 37 | 5 | 0 |

The ten conservative rows are:

- `pkg//x`, `pkg/./x`, `pkg/../pkg/x`, `pkg/chapter//`, the empty entry
  and the escaped `**`, which now disable the list;
- the final bare `*` or `**` in `pkg/*`, `pkg/*/`, `pkg/**/*` and `*`, which
  Deno lets reach dot names.

On the installed Effect pin, Deno 2.9.8's `deno check` discovers 1,291 of
the 2,376 TypeScript sources. The graph's exclusion test excludes exactly
the other 1,085, with no difference either way.
[Data](effect-exclusion-discovery.json)

The new graph test has five lists outside the grammar, each beside a
valid entry. It has eight dot-name cases, with positive controls for each
form. It fails on `8349143c` (`["pkg/chapter/*.ts//"]` credits
`pkg/helper.ts`) and passes now. The test fixture lists the dot files in
the TypeScript config's `include`, because TypeScript's default `include`
skips them.

| Check on `08e32061` | Result |
| --- | --- |
| `npm run build:core` and `npm run format:check` | passed |
| `test/graph-typescript-deno.test.mjs` | 10 of 10 passed |
| `npm test` (all unit tests) | 3,971 of 3,971 passed |

The default-heap replay with the sweep runner on `08e32061` matches the
`08c705cb` graphs, link for link. Every outcome, reason and target is the
same:

- Effect installed: Level 2 549,735, with 1,259 D20 module links. The cold
  index took 1,012 s at 4.22 GiB RSS. The warm index was `ok` with 2,395
  files unchanged.
- Effect source-only: Level 2 540,587, with 1,275 D20 module links. Cold
  peak RSS was 4.33 GiB in this run against 3.58 GiB earlier, for the same
  graph. This is an observation only.
- Fresh: Level 2 10,824, with 264 D20 module links.

**D20 counts and the scorer.** The D20 module counts in this note come
from the unchanged `libraryModuleRow` in
`scripts/sweep/coverage-rules.mjs`. It credits every stored `imports`
link whose outcome is `library` and which has no reason. The review
found that this over-credits at least 23 unit-only named imports on Effect
installed. This PR does not change the scorer, so every D20 figure here,
base and candidate alike, carries that behaviour.

### Workspace-root exclusion check

Deno 2.9.8 was run with `deno check --no-lock` in a workspace with
`workspace: ["./pkg"]` at the root and `exclude: ["legacy"]` in
`pkg/deno.json`. With no root exclusion, discovery succeeds and skips
`pkg/legacy/main.ts`. A root list with `https://` or `ch**ter` fails
with `Invalid exclude config`. An invalid exclusion under `test`,
`lint` or `fmt` does not affect this `deno check` control.

With a TypeScript config mapping `@trial/helper` to `./helper.ts`,
the graph at `479367cb` resolves `helper()` in the member for both
invalid root lists. The regression verifies that adding either invalid
root list withholds the TypeScript target and matches a cold index.
Replacing it with a valid unrelated exclusion restores the target.

### Member and non-member discovery

With Deno 2.9.8 started at the fixture root, an exclusion in
`packages/pkg/deno.json` is ignored if the root has no workspace, an empty
workspace, or a workspace that contains only another directory. Root
discovery skips that file when the workspace lists the directory
literally or through a final `*`. A root exclusion of the same file also
skips it. The oracle checks folder spellings, member objects, overlapping
selectors and a configless member.
[Probe](deno-workspace-members.mjs)

The graph regression fails on `8650d1b3`, which credits the TypeScript
alias when neither enclosing variant recognizes the directory. The
fixed route requires every enclosing choice to prove exclusion.
Changing each root configuration matches a cold index, and positive
member and root-exclusion cases retain the TypeScript target.

The pinned core build, formatting and all 65 focused tests passed.
Deno 2.9.8 matched all 12 oracle cases. A direct comparison with
8650d1b3 tested the bare-name selector with and without TypeScript
ownership for every captured file on the retained Effect source-only,
Effect installed and Fresh source-only graphs. All selections matched
across 2,395, 2,395 and 384 files respectively. That check exercises
the new gate on the fixed inputs; the full graph receipts below
belong to their recorded builds.

A wildcard's member with only `deno.browser.json` is discovered by
root Deno even if it has a `package.json`. A standard Deno config
carrying the same exclusion is recognized. For a root with both
standard configs, ordinary Deno discovery selected `deno.json` and
skipped the file, while `deno check --no-lock --config deno.jsonc`
discovered it. Both disagreements now keep the TypeScript alias open.
The graph regressions have controls for an independent root exclusion
and matching standard configs.

The final variant checks passed the pinned build, formatting, 67
focused tests and 16 discovery controls. The same retained Effect
and Fresh captures still have identical exclusion decisions.
[Selector comparison](compare-exclusion-selectors.mjs)

### Checkout-root config (review of `31e0f574`)

The review found a definite alias for a file under `packages/pkg/legacy`
when `packages/pkg/deno.json` excludes `legacy` and the checkout root has
no Deno config. The same happened when the root had only a `package.json`
with `workspaces`. Deno 2.9.8 started at the checkout root discovers
`packages/pkg/legacy/main.ts` and rejects `@trial/helper` in both cases.
An empty root `deno.json` was already withheld correctly.

A governing config below the checkout root now needs a captured default
Deno config at the checkout root. The existing enclosing checks then
require that config to exclude the file or list the governing directory
as a workspace member. All earlier ancestor, variant, alternate and
membership checks are unchanged.

The probe [deno-workspace-members.mjs](deno-workspace-members.mjs) adds
five root cases on Deno 2.9.8. Each one records the exit status, whether
`legacy/main.ts` is discovered, and whether `@trial/helper` is rejected:

| Root | Exit | Discovered | Alias rejected |
| --- | ---: | --- | --- |
| no Deno config | 1 | yes | yes |
| `package.json` with `workspaces` only | 1 | yes | yes |
| empty `deno.json` | 1 | yes | yes |
| `deno.json` with `workspace: ["./packages/pkg"]` (control) | 0 | no | no |
| `deno.json` excluding `packages/pkg/legacy` (control) | 0 | no | no |

All 16 earlier discovery controls still match.

The new graph test covers seven root shapes:

- no config;
- a `package.json` workspace;
- an empty config;
- a root named variant only, with no default config;
- root workspace, root exclusion and root `deno.jsonc` workspace as
  positive controls.

It also adds and removes the root config, and each state matches a cold
index. It fails on `31e0f574`, where "no root config" credits
`packages/pkg/helper.ts`, and passes on the fix.

| Check on the fix | Result |
| --- | --- |
| `npm run build:core` and `npm run format:check` | passed |
| `test/graph-typescript-deno.test.mjs` | 15 of 15 passed |
| Exclusion audits through the built module | 46 same, 5 conservative, 0 wrong; and 37, 5, 0 |

The branch then merged `main` at `26eecd09` (C-93), which changes only
Rust code and C-93 evidence. The TypeScript module and the C-69 tests are
byte-identical to the fix. On the merge `3a4e8ab2` the pinned checks
passed:

- core build and format check;
- all `graph-typescript*`, `graph-index-memory` and
  `graph-reindex-equality` tests, 552 of 552;
- the exclusion audit comparison, 46 same, 5 conservative and 0 wrong.

The full unit suite was started on the unmerged fix `fd1beaef`.

**Selector comparison.** `compare-exclusion-selectors.mjs` compared
`31e0f574` with the fix on the retained exact graphs of the pinned Effect
and Fresh commits, one bare name per captured file. Those graphs came from
a source-only and an installed sweep run of the build with digest
`78eba0da329f97311afb9592aeae27b35db421b9d933147caf1ac2dfe1433e0a`.

- Every selection matched, with and without TypeScript ownership.
- That covers 2,395 files for Effect source-only, 2,395 for Effect
  installed and 384 for Fresh source-only.
- With ownership, 1,104 Effect files take the TypeScript route on both
  heads.
- Both checkouts have a root `deno.json`, so the new condition cannot
  change them.

## Provenance of the pin figures

The full default-heap replays in the next section ran on `08e32061`.
Their graphs are identical, link for link, to those of `08c705cb`.
The later heads `8650d1b3`, `5161cfe2`, `31e0f574` and this fix were not
fully replayed. Each was checked instead by comparing exclusion
selections on retained exact graphs. This fix used the digest
`78eba0da…` graphs above. The earlier heads' comparisons are described in
their own sections. The Level 2, D20 and memory figures
therefore belong to the builds named with them. The selector comparisons
show that the exclusion route these heads change makes the same decisions
on those inputs.

## Pins

Both builds ran with `scripts/sweep/run.mjs`. The manifest held the Effect
and Fresh entries copied unchanged from `sweep/repos-120.json`. Each build
ran in source-only mode and with `--installed`. Both used the default Node
heap and the standard 60-minute wall limit. Counts come from
`scripts/sweep/coverage-export.mjs --refresh`.
[compare.mjs](compare.mjs) matched every stored link of the base graph with
the candidate graph by file, kind, range and written name.
[Summary data](results.json)

### denoland/fresh

Fresh has no installable manifest, so `--installed` reported
`install-unavailable` on both builds and the scored graph is the source-only
one. Both builds stored 19,448 TypeScript links with 10,824 at Level 2. All
19,448 stored links match exactly. No outcome or target changed.

### effect-ts/effect, source only

Both builds finished. The base graph had 295,365 `deno-import-unverified`
links and the candidate graph 145,621.

| Build | Links | Level 2 | Cold wall | Peak RSS |
| --- | ---: | ---: | ---: | ---: |
| Base | 752,240 | 395,225 (52.54%) | 422 s | 3.38 GiB |
| Candidate | 752,240 | 540,587 (71.86%) | 744 s | 3.65 GiB |

The 752,240 links match one to one. 146,527 gained a definite target and
75 lost one. No definite target changed to a different target. The losses
are:

- 65 environment globals became ambiguous. These are `Error`,
  `ErrorConstructor`, DOM timers, `AbortSignal` and `URL`. More of the
  environment's declarations became visible to those programs.
- 9 object-literal members became `object-producer-unverified`.
- 1 namespace reference became ambiguous.

### effect-ts/effect, installed declarations

The base build finished. Its graph had 295,348 `deno-import-unverified`
links, the figure in the expanded benchmark.

The first candidate, without the memory fix in the next section, **did
not finish at the default Node heap**. The TypeScript analysis worker
exhausted its heap during cold analysis. It failed after 895 s in the sweep
and after 950 s on a copy of the same installed checkout, both at a peak RSS
of 4.30 GiB. The base build's installed cold index peaked at 3.82 GiB in
456 s.

The final candidate includes the memory fix and the merge of `main`
`35c8a2b2`. It finished under the sweep runner at the default heap. The
cold index took 1,058 s with a peak RSS of 4.24 GiB, and status was `ok`.
The warm index took 3 s with all 2,395 files unchanged, and status was `ok`.
The queries completed.

| Build | Links | Level 2 | `deno-import-unverified` |
| --- | ---: | ---: | ---: |
| Base, default heap | 752,240 | 399,050 (53.05%) | 295,348 |
| Final candidate, default heap | 752,240 | 549,735 (73.08%) | 145,620 |

All 752,240 links matched:

- 152,421 links gained a definite target.
- 400 lost one. These are environment globals made ambiguous, and
  `node:buffer` members that became `any-receiver`.
- 34 changed target. The first version of this note said all 34 moved from a
  `Buffer` member to the module; the review's source audit corrected that,
  and the stored targets confirm the correction:
  - 22 calls on `Buffer` members such as `BufferConstructor.prototype.from`
    fell back to the `node:buffer` module only;
  - 11 calls in `packages/platform/node-shared/test/NodeSink.test.ts` moved
    from the `node:stream` module to `Stream.Writable`;
  - one call in the same file moved from the `node:path` module to
    `path.join`.

A run of the first candidate with `--max-old-space-size=16384` produced the
same graph: every link outcome, reason and target is identical to the final
default-heap graph. The final source-only graph is likewise identical,
link for link, to the first candidate's source-only graph.

### Memory at the default heap

A diagnostic build wrote a synchronous marker line at each TypeScript
project boundary. Each marker came after a forced garbage collection.
These markers were never committed. They showed:

- Every package project of the first candidate stayed under 1.7 GiB of
  live heap. Each had dropped back to between 0.2 and 0.5 GiB by the next
  project's start.
- The root `tsconfig.tests.json` project owns 1,055 test files. Its program
  grew to 2,002 files and 3,943 MiB of live heap, because the tests of the
  excluded packages now resolve Effect's sources. It finished.
- That heap was still live at the start of the next project, the inferred
  project (147 files). The worker then exhausted its 4,288 MiB limit
  while building that project.

The cause is the library-file cache in `project.ts`. Programs share the
parsed `lib.*.d.ts` files, and each checker records facts on their symbols,
so the cache holds the last program and its checker. C-40 already cleared
it when an analysis returns. The inferred project uses different compiler
options and library files, so it did not overwrite the tests checker's
facts, and that program stayed reachable.

The fix, in `openSession`'s `compile`, clears the library cache and the
module's last asked node before each program is built. Each program then
parses its own library files. Measured on Effect:

| Variant (default heap) | Outcome | Peak RSS |
| --- | --- | ---: |
| Neither change (first candidate) | heap exhausted | 4.30 GiB |
| Last asked node cleared only | heap exhausted, 901 s | 4.29 GiB |
| Library files released only | finished, 1,466 s | 4.25 GiB |
| Both (final) | finished, 1,058 s cold | 4.24 GiB |

With the fix, the inferred project's program reached 1,194 MiB live. The
diagnostic run ended at 568 MiB. The tests program itself still peaks at
3,979 MiB live against the worker's 4,288 MiB limit. That leaves about
300 MiB of margin on this pin.

`test/graph-index-memory.test.mjs` adds a regression test. Project `a`
uses ES2022 and DOM libraries and creates many checker types, and project
`b` uses ES5. The test counts the live checker types at `b`'s first
checker call and compares that with `b` analysed alone.

- With both changes: 85 types alone and 85 after `a`.
- With only the library release, or only the last-node clearing: passed.
- With neither: failed.

In this small fixture the last asked node is the holder. On Effect it is
the library files. The fix covers both paths.

This boundary is separate from the Babel memory diagnosis on the same
graph. There, the heap is exhausted inside one warm-up query of a single
program. Effect's exhaustion came from a finished program staying alive
into the next project.

### Sampled gained targets

Fourteen gained targets from an even sample of the installed run were read
against their source lines. Thirteen name an Effect declaration matching
the written call, such as `Schema.Struct`, `Effect.withSpan` and
`Effect.provide`. The fourteenth is the `tstyche` library member
`toBe`. Two were also checked in the declaring file. `Schema.Array`
resolves to `ArraySchema` in `Schema.ts`, which exports it `as Array`.
`Tool.isProviderDefined` resolves to the export in
`packages/effect/src/ai/Tool.ts`.

## Remaining Effect group

145,620 `deno-import-unverified` links remain in the installed graph. Of
these, 133,792 are in `packages/effect`, which the Deno config does not
exclude. Their bare imports resolve in Deno through the root `package.json`
and `node_modules` (see the semantics check). Recovering them needs that
fallback rule, not ownership.

## Reproduce

Build base and candidate with `npm run build:core` in separate directories
on the dev server. Write a manifest holding the `effect-ts/effect` and
`denoland/fresh` entries from `sweep/repos-120.json`. For each build run:

```sh
node scripts/sweep/run.mjs --manifest "$MANIFEST" --parallel 2 \
  --local-build "$BUILD" [--installed] --output "$OUT"
```

Then run `node scripts/sweep/coverage-export.mjs --refresh --results "$OUT"`,
followed by `node evidence/c-69/compare.mjs <base graph> <candidate graph>`
on each attempt's `checkout/.pymtheg/rebuildable/graph.sqlite`.
