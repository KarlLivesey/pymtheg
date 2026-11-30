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

The candidate build **did not finish at the default Node heap**. The
TypeScript analysis worker exhausted its heap during cold analysis after
895 s, with a peak RSS of 4.30 GiB. A second cold index of a copy of the same
installed checkout failed the same way after 950 s, also at 4.30 GiB.
The base build's installed cold index peaked at 3.82 GiB in 456 s. This
is unresolved resource evidence, not a passed measurement.

Under the benchmark's fallback rule, an unfinished installed attempt is
scored by the pin's bare graph. Effect's scored result would therefore move
from the base installed graph to the candidate source-only graph: 399,050 →
540,587 Level 2.

One run outside the benchmark rules shows what the candidate does with
enough memory. It used the same checkout with
`--max-old-space-size=16384`, so it is an observation only. It finished in
1,050 s with a peak RSS of 10.11 GiB.

| Build | Links | Level 2 | `deno-import-unverified` |
| --- | ---: | ---: | ---: |
| Base, default heap | 752,240 | 399,050 (53.05%) | 295,348 |
| Candidate, 16 GB heap (observation) | 752,240 | 549,735 (73.08%) | 145,620 |

That run kept all 752,240 links. 152,421 gained a definite target and 400
lost one. 34 changed target, all from a Node `Buffer` member such as
`BufferConstructor.prototype.from` to the `node:buffer` module only. The
losses are environment globals made ambiguous and `node:buffer` members
that became `any-receiver`.

The extra memory follows from what the change resolves. Before C-69, every
`effect` import in the excluded packages was unresolved, so those programs
typed Effect values as `any`. Now they check their code against Effect's
real types. This includes the generated OpenAI, OpenRouter and Anthropic
Schema modules (tens of thousands of lines each), where most of the gained
links are. The installed declarations add further packages to each program.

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
