# C-82 Deno workspace package fallback (diagnosis)

No production change. On the installed Effect pin
`4d6ba15caf0df09d5b8c4f23e5b745f80e94baa4`, C-69 leaves 133,792
`deno-import-unverified` links under `packages/effect/`. These are files
the root `deno.json` does not exclude, so Deno's route applies. That
config has no import map, and a bare specifier that no map binds is
withheld. This note measures which of those sites Deno 2.9.8 actually
resolves, and how. The aim is a conservative fallback rule.

The graph is the C-69 default-heap installed replay. Its links are
identical to those of the C-69 review heads. Deno 2.9.8 was downloaded
from the GitHub release on the pinned dev server and checked against the
release's SHA-256
(`e890975bc2549807bbcc0b584ffafda72cc7c93349dd99c80483dd784f6c4609`).
It ran on a copy of the installed checkout. The installer had run with
lifecycle scripts disabled. The original checkout was not modified.

## Method

- [attribute.mjs](attribute.mjs) reads only the stored graph. It assigns
  every `deno-import-unverified` link to the written specifier it depends
  on. Import links use the specifier they record. Other links use the
  binding at the start of their expression, followed back through local
  initialisers. A link with no such binding goes to the file's one
  unverified specifier. All 133,792 links are assigned to a file and
  specifier pair, with none double-counted.
  [Per-pair counts](attribution-effect.json)
- [run-oracle.sh](run-oracle.sh) writes a probe that imports all 1,405
  source files under `packages/effect`. It runs `deno info --json` twice:
  once with network, and once inside a network namespace without it.
- [oracle.mjs](oracle.mjs) compares, for each of the 3,108 bare import
  sites:
  - Deno's runtime and type answers;
  - the compiler's answer under the project config that includes the
    file, on the installed checkout;
  - a candidate rule that reads only captured manifests.

  [Site table](effect-oracle.json)
- [controls.sh](controls.sh) builds 23 small workspaces. Each one varies
  a single setting. Each is indexed by Pymtheg (source only) and resolved
  by the pinned Deno binary without network.
  [Output](controls.txt)

Deno's answers with and without network were identical at every site.
None of these resolutions needs network.

## Effect cohorts

| Cohort | Links | Import sites | Deno 2.9.8 | Compiler | Candidate rule |
| --- | ---: | ---: | --- | --- | --- |
| `effect` and `effect/<subpath>` self-imports in config-owned files | 86,649 | 2,141 | the package's string export under `src` | same file | same file |
| `@effect/vitest` and `@effect/vitest/utils` | 37,218 | 528 | `packages/vitest/src` through the root `node_modules` link | same file | same file |
| `effect` self-imports in `typeperf` and `runtimeperf` files with no TypeScript project | 5,155 | 131 | same as the first row | no project | same as Deno |
| `vitest` | 3,627 | 44 | the package's `.js` | its `.d.ts` beside it | outside the rule |
| `effect/<subpath>` blocked by `"./internal/*": null` or not exported | 458 | 64 | `ERR_PACKAGE_PATH_NOT_EXPORTED` | `src` through `tsconfig.tests.json` `paths` | withholds |
| Type-only imports of blocked `internal` subpaths | 11 | 3 | type graph reaches `src`; no runtime import | `src` | withholds |
| `@effect/platform-node` and `@effect/opentelemetry` | 11 | 5 | "not a dependency" | `src` through `paths` | withholds |
| Other npm packages, mostly `runtimeperf` files with no project | 663 | 192 | the package's `.js`, or its `.d.ts` | mixed | outside the rule |

The first two rows are 92% of the group. In every site of the first three
rows, Deno, the compiler and the candidate rule select the same file,
except that the compiler has no project for the third row. No site where
the candidate rule gives an answer has Deno refusing it.

The `paths` mapping in `tsconfig.tests.json` shows why a fallback cannot
trust the compiler's route alone. It maps `effect/*` and every `@effect/*`
package to `src`. That reaches subpaths that `exports` blocks and packages
that are not linked, which Deno refuses at runtime.

## What decides Deno's answer

The controls ([controls.txt](controls.txt)) separate the causes. They all
use `nodeModulesDir: "manual"` unless stated otherwise.

- **Self-reference.** A file inside package `app` importing `app/helper`
  resolves through `app`'s own `exports`. This holds with or without
  `node_modules` links, a workspace entry, a declared dependency or any
  `nodeModulesDir` setting. Without an `exports` map, Deno refuses
  ("not a dependency"). A conditional export takes Deno's own branch.
- **Another workspace package** resolves only through a `node_modules`
  link visible from the referrer:
  - The package must be linked; whether it is declared or listed as a
    workspace member does not matter. Without the link, Deno answers "not
    a dependency" or "Deno expects the node_modules/ directory to be up
    to date". With the link, it resolves even when the root config
    excludes the package or omits it from the workspace.
  - With `nodeModulesDir` set to `none` or `auto`, Deno resolves a
    workspace member without a link.

  On Effect, `@effect/vitest` is a root `workspace:^` dev dependency and is
  linked. `@effect/platform-node` and `@effect/opentelemetry` are not linked.
- **Precedence.** An import-map entry or an applicable scope wins over
  package resolution (`import-map`, `scoped`).
- **Export rules.** A `null` target blocks the subpath; a missing target
  file fails; a conditional export with a `deno` branch selects that
  branch, while the compiler takes `types` or `default`.
- **Unavailable providers.** A declared npm package missing from
  `node_modules` fails offline.

## Ranked recovery

1. **Package self-imports.** Up to 91,804 links (86,649 + 5,155). The
   rule reads only captured inputs. Apply it to an import that a Deno
   config governs, under all of these conditions:
   - every Deno config in its ancestor directories is readable, models
     every scope, and binds the specifier through no entry;
   - the specifier's package name equals the `name` of the nearest
     captured `package.json`;
   - that manifest's `exports` is an object;
   - the subpath matches an exact key or a single-`*` pattern;
   - the value is a string, not `null` and not conditional;
   - the target file is captured.

   The import then selects that file, as a mapped import does today. Deno
   and the rule agree on all 2,272 such sites here. The compiler agrees on
   the 2,141 sites a TypeScript project owns; the other 131 have no
   project.
2. **Linked workspace packages.** Up to 37,218 links (`@effect/vitest`).
   Deno's answer depends on the installed `node_modules` link under
   `manual`, which a source-only snapshot does not capture. A rule here
   needs either:
   - the installed checkout's link, resolved to a captured workspace
     package; or
   - `nodeModulesDir: "none"` or `"auto"`, where Deno resolves workspace
     members itself.

   It must still apply the same export checks.
3. **npm packages** (`vitest`, `fast-check` and others, 4,290 links).
   These go through installed declarations. Each needs a check that the
   runtime `.js` and the `.d.ts` beside it are the same module. This is
   separate library work.

These must stay unverified:

- the blocked or unexported subpaths (458 links);
- the type-only `internal` imports (11), which are conservative;
- the unlinked packages (11).

## Boundary for an implementation

A first change can stay inside the Deno selection (`deno.ts`) and leave
ownership unchanged. Its scope:

- Self-reference only, under the rule in step 1.
- No `node_modules` reads.
- No conditions.
- No change for files that C-69 routes to their TypeScript config.

Its tests should mirror the controls:

- self-reference with and without `exports`;
- a nested file;
- a conditional self export;
- a blocked subpath;
- a missing target;
- import-map and scope precedence;
- a nested package with its own `name`.

Measure Effect and Fresh before and after, and audit every changed
definite target.

## Implementation preview on the pinned server

The selector passed all 3,108 oracle sites. It selects the oracle's
captured file at 1,837 Effect self-import sites, preserves the
TypeScript route at another 435 and withholds 836 sites. The two graph
regressions fail on the C-69 reference and pass on this build. All 550
TypeScript, memory and reindex tests passed.

Source-only Effect finished cold and warm at the default heap and
preserved the 752,240-link population. Its Level 2 count before D20
rose from 540,587 to 645,188, with D20 unchanged at 1,275. The
link comparison counted 104,603 new definite targets, two withdrawn
targets and zero retargets. One withdrawn edge had named
Object.prototype.toString even though the class derives from a class
that overrides toString. The other had named the local onconnect
property, whose initial value is null and whose callback is supplied
later. Fresh's 19,448 link outcomes and targets matched the reference.

The installed Effect dependencies verified, but the cold TypeScript
worker exhausted the default heap and warm did not start. The
installed attempt supplies no numerator. Fresh installation remained
unavailable. [Exact receipt](preview-results.json)

A profiling copy reproduced the installed exit 3 in the warm-up of
the `tsconfig.tests.json` program. It had 1,055 roots. At the last
sample it had entered warm-up for 1,801 files, with 1,325,337
checker-created types and 4,068 MiB of used JS heap. A separate
probe found 133 declared workspace links and no synthetic links
after dependency installation. The existing lazy warm-up policy uses
the synthetic count. A controlled replay is testing the declared
workspace count as the input to that policy.

## Installed workspace warm-up

The scratch build used declared workspace links to select the existing
lazy checker warm-up. Effect has 133 declared workspace links. Its
installed directories replace all 133 synthetic links, so selecting the
policy by synthetic links sent the installed checkout through eager
warm-up.

Installed Effect completed cold and warm at the default heap with
752,240 links and zero failed files. Cold took 824.04 s and warm took
2.47 s, with all 2,395 files unchanged. The production refresh exporter
counted 654,446 Level 2 links before D20 against 549,735 on the retained
C-69 installed graph. D20 counted 1,259 on both. The target audit found
104,713 gains, two withdrawals and zero retargets. The withdrawals are
the same two sites as in the source-only replay.
[Scratch receipt](workspace-warmup-diagnostic.json)

Commit `2dd21c85` applies this change to the product and includes a
regression using an actual installed workspace symlink. The pinned core
build, format check and 28 focused tests passed. Restoring the synthetic
link test in a copied compiled build fails the installed assertion. The
candidate also matches the retained Effect oracle at all 3,108 import
sites, including 1,837 self-export matches, 435 TypeScript routes and
836 withheld cases. The scratch receipt records a patched build. The
production sweep uses the exact committed candidate and records its own
build digest.

## Production pin replay

Product commit `227d4f7c` includes the checkout-root Deno exclusion
proof and the merged C-93 Rust resolver. It passed the pinned core
build, formatting and all 555 TypeScript, memory and reindex tests.
The default-heap production sweep used the exact Effect and Fresh pins
in both modes and exported both graphs with build digest
`670ac18ef49467a5a413d0bfdc85f85d12b9fb7959a6d85288c2adc2237f2318`.
The comparison uses the retained `8650d1b3` reference graphs.
[Replay and target audits](integrated-replay.json)

| Pin and mode | TypeScript links | Reference Level 2 | Candidate Level 2 | D20 in both |
| --- | ---: | ---: | ---: | ---: |
| Effect, source only | 752,240 | 540,587 | 645,188 | 1,275 |
| Effect, installed | 752,240 | 549,735 | 654,446 | 1,259 |
| Fresh, source only | 19,448 | 10,824 | 10,824 | 264 |

Level 2 columns are before D20. The Effect target audit counted
104,603 gains source-only and 104,713 installed. It recorded two
withdrawals and zero retargets in each mode. Both warm indexes left
all 2,395 files unchanged, and both cold and warm completed without
failed files. Fresh's source-only sites, outcomes, reasons and targets
matched the reference. Fresh installation was unavailable.

## Deno package precedence

A runtime probe found that Deno 2.9.8 selects a matching Deno
package export ahead of the package.json self-export. This holds for
the default and alternate root configs, declared workspace members,
and local links to packages outside the capture. The graph withholds
the npm path for these cases. A plain name without exports and an
unrelated package name preserve the npm route. The seven cases are
reproducible with [package-provider-controls.sh](package-provider-controls.sh).

The graph regression covers the same-name alternatives and local
links, an unreadable declared member, import-map precedence, and
warm reindexing after adding and removing the competing config. The
previous integrated build fails its first colliding-export assertion.

The final product build at `6a94258f` passed core build, formatting, all
556 focused tests and those seven Deno controls. It reproduced every
stored link site, outcome, reason and target on the three completed
Effect and Fresh graphs above. Both Effect modes finished with zero
failed files and all 2,395 files unchanged on warm. Fresh's installed
attempt recorded `missing-manifest`.
[Final replay receipt](package-provider-replay.json)

The pinned full unit suite passed all 3,983 tests on the merged
product inputs.

On the earlier integrated build an ordinary warm search also refreshed
an on-disk module-57 fixture to module 58 and changed its bare
self-import call from unresolved to its captured helper. A repeated
search kept the module-58 result.

## Deprecated `patch` (review of `fc86a74e`)

The second review found that Deno 2.9.8 reads the deprecated `patch` key
as `links`. With `{"patch":["../external"]}` it runs the linked Deno
package and warns that `patch` was renamed. At `fc86a74e` the graph still
published the package.json self-export `npm.ts#helper`.
[package-provider-controls.sh](package-provider-controls.sh) now has 13
cases, run on the pinned server's Deno 2.9.8 binary:

| Config | Deno 2.9.8 |
| --- | --- |
| `patch: ["../external"]` | Deno package |
| `links: ["../external"], patch: []` | Deno package |
| `links: [], patch: ["../external"]` | npm package (`links` present, so `patch` is ignored) |
| `patch: []`, and `links: [], patch: []` | npm package |
| `patch: "../external"` | the configuration fails |

A Deno config whose `links` or `patch` is anything but an empty array now
withholds the self-export, as `links` already did. This includes a
malformed value. The one case where Deno uses the npm package is
non-empty `patch` beside an empty `links`. There the graph withholds,
which is conservative.

The regression adds these graph cases:

- a local `patch`;
- `links` beside an empty `patch`;
- `patch` beside empty `links`;
- a malformed `patch`;
- a member's `patch`.

Positive controls are empty `patch` and empty `links` with empty `patch`.
A warm edit that adds a `patch` and then empties it matches a cold index
at each step. The test fails on `fc86a74e` at "local patch", which
credits `npm.ts#helper`. It passes on the fix.

| Check on the fix | Result |
| --- | --- |
| core build and format check | passed |
| `test/graph-typescript-deno.test.mjs` | 18 of 18 passed |
| all `graph-typescript*`, `graph-index-memory`, `graph-reindex-equality` and `graph-dependency-inputs` tests | 562 of 562 passed |
| `package-provider-controls.sh` on Deno 2.9.8 | 13 of 13 matched |

No captured Deno config in the retained exact product graphs has a `patch`
key. Only two Fresh test fixtures have non-empty `links`, and those were
already withheld.
[compare-self-export-decisions.mjs](compare-self-export-decisions.mjs)
evaluated `select` and `selfExport` for every bare specifier written in
every captured file, with and without TypeScript ownership, on
`fc86a74e` and the fix. Every decision matched:

| Retained graph | Files | Decisions | Self-export targets |
| --- | ---: | ---: | ---: |
| Effect installed | 2,395 | 19,810 | 5,259 |
| Effect source-only | 2,395 | 19,810 | 5,259 |
| Fresh source-only | 384 | 1,128 | 0 |

The product replay figures above therefore carry over to this head. The
TypeScript module stays at version 58.

