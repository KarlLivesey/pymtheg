# C-99 Installed provider presence for Deno manual lookup (diagnosis)

There is no product change here. The prototype in
[presence-prototype.mjs](presence-prototype.mjs) is a disposable diagnosis
tool. This note extends the input and runtime controls of the earlier C-99
note, which is on the evidence branch at `4c5d6b84`.

The question is how the graph can prove which installed directory Deno's
manual `node_modules` lookup selects for a bare package name. The prototype
gives one of three answers:

- **present:** Deno selects a known directory in the checkout;
- **absent:** no candidate exists;
- **unverified:** neither can be proved.

It also defines what a persisted answer must re-check. The target cohort is
the 37,218 `@effect/vitest` and `@effect/vitest/utils` links that remain on
the exact C-82 product captures.

The runtime oracle is Deno 2.9.8: `deno 2.9.8 (stable, release,
x86_64-unknown-linux-gnu)`, the verified binary already on the pinned dev
server. Every fixture runs offline (`--cached-only`, no network namespace)
in disposable scratch. The current-reader columns use `DependencyInputs`
from `main` at `c71f0e28`, which includes C-69.

## The prototype

`selectProvider(root, directory, name)` walks from the importing directory
to the checkout root. At each level it checks
`<dir>/node_modules/<name>`. Each candidate is resolved physically, one
component at a time:

- a link's text is applied to the link's physical parent;
- a `..` after a symlinked component therefore goes to that symlink's
  physical parent, not its lexical one.

The outcome per candidate:

- **missing component** (`ENOENT`, including a dangling link): the
  candidate is absent, and the walk continues upward;
- **unverified:** the candidate leaves the checkout, cannot be read, loops,
  is not a directory, or has no `package.json`;
- **provider:** the first directory found with a `package.json`.

If the walk reaches the checkout root with no provider, the answer is
unverified, because Deno would keep looking above the checkout. Each probe
records its path and what it saw: absent, directory, file, or link with its
text. That trace is the persisted input.

## Lookup controls

[presence-controls.sh](presence-controls.sh) has 28 cases.
[Output](presence-controls.txt)

| Case | Deno 2.9.8 | Prototype | Current `realpath` (nearer, root) |
| --- | --- | --- | --- |
| root link only | root | present `libs/root` | absent, `libs/root` |
| nearer link inside checkout | closer | present `libs/closer` | `libs/closer`, `libs/root` |
| nearer real directory | the nearer directory (then refuses to strip `.ts` under `node_modules`) | present, the nearer directory | the nearer directory |
| nearer link outside checkout | **external** | unverified, escapes | **absent**, `libs/root` |
| nearer `node_modules` is an outside link | **external** | unverified, escapes | **absent**, `libs/root` |
| nearer dangling link | root | present `libs/root` | absent, `libs/root` |
| nearer plain file | root (skipped) | unverified, not a directory | the file path |
| nearer link loop | root (skipped) | unverified, loop | absent |
| nearer directory without `package.json` | module not found | unverified, no manifest | the directory |
| nearer scope directory is a link inside checkout | closer | present `libs/closer` | `libs/closer` |
| root link `../../libs/sym/../root`, `libs/sym` → `deep/inner` | **physical** (`libs/deep/root`) | present `libs/deep/root` | **`libs/root`** (lexical) |
| same through a real directory `libs/plain` | root | present `libs/root` | `libs/root` |
| same through a missing `libs/missing` | **not a dependency** | unverified | **`libs/root`** (lexical) |

The current reader is wrong in three of these cases:

- **Outside links:** it returns absence for a nearer link outside the
  checkout, whose package Deno uses. A caller could then credit the root
  provider.
- **Lexical normalization:** it resolves link text with `..` lexically.
  That gives the wrong destination after a symlinked component, and a
  destination when the intermediate directory is missing.
- **Skipped entries:** Deno skips a nearer plain file and a nearer link
  loop. The prototype withholds there. That is conservative: it never
  answers where Deno answers differently.

| Mode or precedence case | Deno 2.9.8 |
| --- | --- |
| `nodeModulesDir: "manual"` | lookup applies, with or without a root `package.json` |
| unset, root `package.json` present | lookup applies |
| unset, no `package.json` | not a dependency |
| `"none"`, `"auto"` (offline) | not a dependency |
| `true` (deprecated) | deprecation warning; treat as not manual |
| Deno workspace member whose `deno.json` `name` is the package | **member wins**, over the root link and over a nearer link |
| member Deno config with another name | link wins |
| Deno config with that name outside the workspace | link wins |
| npm workspace member with that `package.json` name | link wins |
| root or member import map entry | map wins |
| no `workspace` key at all | lookup applies |

## Persisted invalidation

The base state of [invalidation-controls.mjs](invalidation-controls.mjs)
is a root link with no nearer provider. Each case then makes one change:
[Output](invalidation-controls.txt)

| Change after the run | Deno 2.9.8 answer | Current stamps notice | Prototype trace notices |
| --- | --- | --- | --- |
| nearer link inside checkout | closer | yes | yes |
| **nearer link outside checkout** | external | **no** | yes |
| nearer dangling link | root (unchanged) | no | yes |
| nearer plain file | root (unchanged) | yes | yes |
| root link retargeted outside | external | yes | yes |
| root link retargeted inside | closer | yes | yes |
| **nearer `node_modules` made an outside link** | external | **no** | yes |

Today's dependency record stamps a probed path by its final location only.
An outside link, a dangling link and a missing path all record the same
empty stamp. In two cases, a definite root answer would therefore survive
a change that moves Deno to an outside package.

## Proposed conservative proof

Credit an installed provider for an unbound bare specifier only when all
of these hold:

1. **Manual mode is effective.** The checkout-root Deno config sets
   `nodeModulesDir` to `"manual"`, or leaves it unset with a captured
   checkout-root `package.json`. No member config sets `nodeModulesDir`.
   Any other value, including `true`, is unverified.
2. **Precedence is clear.** No applicable import map, scope or derived
   subpath binds the specifier. The C-69 and C-82 selection rules already
   check every enclosing config. No workspace member's Deno config has a
   `name` equal to the package name.
3. **Presence is proved.** The physical walk from the importing directory
   proves every nearer candidate absent. It finds the first candidate as a
   directory inside the checkout with a `package.json`. A candidate that
   escapes, loops, cannot be read, is a file or has no manifest makes the
   answer unverified, as does reaching the root with no provider.
4. **Exports are applied.** The C-82 string-export rules (exact key or a
   single `*`, no conditions, `null` blocks) are applied to the selected
   physical directory. The resulting file must be captured.
5. **Inputs are persisted.** The full probe trace is recorded: each path
   with absent, directory, file or link and its text. Absent and
   unverified entries are recorded distinctly from each other. A warm run
   reuses the answer only if every traced path reads the same. Any
   difference sends the file to full analysis. The source-only route
   never applies the proof, because it has no installed directory.

`DependencyInputs.location` would need three outcomes instead of
`undefined`, and physical link resolution. Its dependency stamp would need
a distinct value for an unverified path and for each link's own text. Both
belong to the dependency reader and the TypeScript module wiring. They are
outside this diagnosis.

## Effect cohort

[effect-cohort.mjs](effect-cohort.mjs) runs the prototype read-only on the
exact C-82 product captures of Effect `4d6ba15c`, build
`ea70f7853178f448…`. It covers every `packages/effect` file that imports
`@effect/vitest` or a subpath.

| Capture | Importing files | Verdict | Selected targets |
| --- | ---: | --- | --- |
| installed | 454 in 35 directories | present `packages/vitest` for all | `src/index.ts` (451 files), `src/utils.ts` (74), both captured |
| source-only | 454 | unverified for all: no provider in the checkout | none |

[Installed](effect-cohort-installed.json) ·
[source-only](effect-cohort-source-only.json)

On the installed capture, the root config sets `"manual"` and has a root
`package.json`. No workspace member has a Deno config, and
`node_modules/@effect/vitest` links to `../../packages/vitest`. The
nearer candidates under `packages/effect/test` and `packages/effect` are
absent, and the trace records each of them. Those importing files hold
40,454 unverified links. That counts every reason, so it is an upper
bound. The attributed `@effect/vitest` cohort is 37,218. Recovery on the
production graph is unmeasured.

## Production-shaped prototype (local, provisional)

This is a local branch from C-82 `fc86a74e`. It is not pushed. The
TypeScript module version is provisionally 59, and C-82 and C-88 still
own the version. The branch changes:

- **`DependencyInputs.installedProvider(directory, name)`** implements the
  three-outcome physical lookup above. It records each lookup as one
  synthetic dependency input under
  `node_modules/.pymtheg-provider/<hash>`. That input's stamp holds the
  whole trace: each probed path with absent, directory, file, link text or
  error. `checkDependencyInputs` re-reads every traced path. Trace paths
  therefore never share keys with captured contexts, and the stored
  metadata needs only path and stamp.
- **`deno.ts`** adds a linked-provider branch beside C-82's self-export
  branch. It reuses C-82's string-export rules and all of the
  enclosing-config guards (bindings, scopes, exclusion, opaque packages).
  It applies only when all of these hold:
  - the checkout-root default Deno config sets `nodeModulesDir` exactly
    to `"manual"`;
  - no other Deno config sets `nodeModulesDir`, and every config is
    readable;
  - no captured Deno config has the package's `name`;
  - the lookup proves a captured package directory whose manifest has
    that name.

  The importing package's own name stays on the self-export route.
- **`test/graph-typescript-deno-linked.test.mjs`** has five tests:
  - **Lookup outcomes:** root link, nearer inside, nearer outside, nearer
    dangling, nearer file, nearer without manifest, and a nearer link
    loop.
  - **Physical `..` handling:** through a link, a real directory and a
    missing directory.
  - **Trace invalidation:** four changes that move Deno's answer are
    noticed, and an unrelated new package is not.
  - **Graph cases:** linked, no link, mode unset, mode `auto`, a member
    setting `nodeModulesDir`, a same-name Deno config, a nearer outside
    link, and an import map winning. Each also checks the package's own
    self-export.
  - **Warm updates:** absent→external and external→present, each matching
    a cold index.

| Check on the prototype | Result |
| --- | --- |
| core build and format check | passed |
| new linked-provider tests | 5 of 5 passed |
| existing Deno, dependency and installed tests | 85 of 85 passed |
| `npm test` (all unit tests) | 3,988 of 3,988 passed |

### Exact pin replay against retained `c82-product`

The prototype build ran both modes with the sweep runner on the retained
pin manifest, at the default heap.

- Effect installed: the cold index finished `ok` in 902 s at 4.19 GiB RSS,
  and the warm index was `ok` with 2,395 files unchanged.
- Effect source-only: the cold index finished `ok` in 812 s.

[target-audit.mjs](target-audit.mjs) matches every link with the retained
`c82-product` graph. It attributes changed links with the C-82 rules. Run
on the retained graph against itself, it counts exactly 37,218 cohort
links.

| Graph | Level 2 (`c82-product` → prototype) | Link changes |
| --- | --- | --- |
| Effect installed | 654,446 → 681,440 of 752,240 | see below |
| Effect source-only | 645,188 → 645,188 | none |
| Fresh source-only | 10,824 → 10,824 | none |

Effect installed changes ([audit](prototype-audit-installed.json),
[breakdown](prototype-breakdown.txt)):

- **Cohort, 37,218 links:** 16,314 gained a definite target, all in
  `packages/vitest/src/index.ts` (10,561) and `utils.ts` (5,753). Another
  20,904 changed outcome without a target, mostly to `no-symbol`
  (17,331) and `external`. These calls go through `@effect/vitest` into
  the npm `vitest` package, which the prototype does not prove (its
  directory is not a captured package).
- **Outside the cohort:** 10,689 gained. They are bare `effect` and
  `@effect/vitest` imports in `packages/chat`, `packages/platform`,
  `packages/atom` and `packages/vitest`, resolved through each package's
  own link to `packages/effect` or `packages/vitest`. Another 1,237
  changed outcome without a target.
- **Lost, 9 links:** all went from definite to ambiguous.
  - Three are `import * as Schema from "effect/Schema"` in
    TypeScript-owned, Deno-excluded files in `packages/platform/cloudflare`.
    They gained a second candidate, a namespace re-export in
    `packages/effect/src/http-api/HttpApiSchema.ts`.
  - Six are environment globals (`EventListener`,
    `AddEventListenerOptions`, `ErrorEvent`, `Error`) in
    `packages/platform/deno` and `packages/vitest/src/utils.ts`.

### Open items before production

- **The three Schema losses are unexplained.** Those files are not on the
  linked route, so the change comes from what their programs now load.
  The binding stays open until that is traced.
- **The outside-cohort gains are only spot-checked,** using the same rule
  and their target files. Recovery should be scored on the full 40-pin
  set, not presumed from this pin.
- **Deno skips some entries the prototype withholds.** These are a nearer
  plain file, a link loop and `auto` mode. They stay conservative.
- **Version ownership is provisional.** It needs settling with C-82 and
  C-88.
