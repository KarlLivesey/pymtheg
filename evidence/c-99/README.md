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
