# C-78: library declarations in incomplete TypeScript programs

Evidence only, based on main `379ea73f` and the assignment recorded in ledger
commit `2120cdb4482b685ef1927321f38f9ddf136c5c56`. No product source or support
contract changed. No pull request is proposed.

## Result

The `context.anyFailed` guard in `extract.ts` **does suppress the declaration
fact for all 7,540 observed Rollup `console.log` calls**. It is not the only
barrier to a stored library resolution. A second rule in `index.ts` marks
links computed in an incomplete program with `no-unseen-declarations`, and
the resolver declines library facts carrying assumptions. Lifting only the
first guard therefore produces **zero new usable resolutions**.

The exact public Rollup pin is
`c728cb2481bc0ef4cc29f59c5a3df2ca01f8e5c1`. The input was a copy of the
manager's installed checkout and warm store. The copied tracked source diff
was empty. The manager's checkout and evidence were not changed. All builds,
compiler work and indexing ran on the pinned dev server; there were no
agents, browser runs, lifecycle scripts, changed pins, altered scores or
heap-size flags.

## Exact pin observations

The warm baseline has 7,588 `console.log` calls: 7,540 unresolved with
`external`, 28 library resolutions, and 20 candidate sets. The unresolved
calls span 4,458 files. All seven failed snapshots were loaded by
`test/tsconfig.base.json`.

The scratch instrumentation changes only the declaration-proof guard for
an identifier receiver spelled `console` and member `log`. It retains
configuration checks, taint and receiver checks, runtime checks, assumption
marking, and the resolver. This is a causal probe, not a proposed spelling
heuristic for production.

There were 15,080 declaration observations at 7,540 distinct source sites.
At every site:

- the applicable configuration was complete;
- Node declarations were present and `missingNode` was false;
- the program's failed-global-name map was empty;
- the checker selected `node_modules/@types/node/console.d.ts`;
- `importer.targetOf` produced `node:console`, `Console.prototype.log`,
  `declaring-owner`, version `20.19.43`, from the installed Node manifest.

A fresh cold run finished normally with exit 2, preserving the seven syntax
failures. For the strict comparison, the empty scratch store retained the
baseline's project identity; no IDs or outcomes were normalized. Across all
137,185 stored links, exactly the 7,540 probed records gained that raw
`libraryFacts` entry and lost `reason: external`. They retained
`assumes: ["no-unseen-declarations"]` and remained unresolved. All 129,645
other link rows, every symbol row, parse-failure row, candidate row, and
library-target row stayed exact. Complete source records also match after
removing only the explicitly probed call records. The other 48 console
outcomes stayed unchanged. See `comparison.json` and `changed-sites.json.gz`.

The first empty-database probe also finished with exit 2, but its newly
generated project ID prevented a strict identity comparison. It was not
normalized into a pass. `reset-store.py` preserves its scratch database and
prepares the matching-identity rerun. The manager's store is always read-only.

## What the seven failures can contribute

`audit.json.gz` preserves all seven captured texts and their diagnostics, plus
both production global-name helper results. Both helpers return an empty
list for every file. Four parsed snapshots are external modules; three are
not recognized as modules by this compiler. The latter are a custom-AST
fixture and two unsupported source-phase-import fixtures, not evidence that
all scripts are harmless.

The seven texts contain: a malformed module-local `main` variable followed
by an export; two custom-AST expressions; four source-phase-import fixtures;
and an exported value followed by a stray `=`. Reviewing their complete
short texts finds no declaration of `console` or `Console`, no global
augmentation of either, and no write to their global binding. Some fixtures
**use** `console.log`; those references are not declarations.

For these particular sites the existing facts establish a concrete installed
declaring owner, a present runtime declaration, no named failed global
contributor, and no failed-binding/receiver rejection. That rules out the
specific competing declarations in the seven captured texts. It does not
establish that an empty failed-name map is a complete global-footprint proof
for every unreadable or omitted source. The helper is deliberately documented
as collecting names only as far as parsing read them.

## Counterexamples and rejected shortcuts

`counterexamples.mjs` runs 21 public synthetic snapshots under three modes:
production guard, unconditional guard lift, and lift when the failed-name
map is empty. It uses the production snapshot model and dependency reader.
The 63 analyses include negative and rejected exploratory cases; they assert the expected facts and also call the production
resolver. A separate diagnostic resolver call removes assumptions solely to
show what a second unsafe shortcut would expose; it is never a product change.

| Control | Observed constraint |
| --- | --- |
| Failed module with only module-local declarations | Its local `console`/`Console` names do not become globals; the coarse guard still suppresses the raw library fact. |
| Failed script declaring `var console` | An unconditional lift produces library facts despite the known competing global value name. The assumption gate still prevents a usable answer. |
| Failed global `Console` interface or `declare global` augmentation | Existing receiver checks retain `invalid-code` with the failed-file cause in every mode. |
| Valid readable global augmentation | The compiler loads Node and DOM declarations with zero diagnostics and includes the checkout `Console.log` declaration. The analysis retains checkout and library candidates, without `mergedGlobal`. |
| Union of `Console` and a checkout receiver | Checkout and library alternatives remain candidates, without a merged-global mark. |
| Node types explicitly requested but absent | Node and DOM possibilities remain separate; a synthesized Node possibility is not marked as a merged declaration. This is a negative control, not a credited improvement. |
| `process.cwd()` evidence, no installed Node declarations, plus unrelated failed module | The failed-program guard also disables the program runtime-evidence scan. A lift produces only a DOM raw fact, while the otherwise identical clean program preserves Node and DOM possibilities. Clearing assumptions would expose an unsupported single DOM answer. |
| No applicable runtime declaration (`lib: ["es2022"]`) | The call remains `no-symbol` in every mode. No target is invented. |
| Missing config base | The call remains `incomplete-config`; it supplies no positive evidence. |

The exploratory nested ambient-module augmentation fixtures are **not credited
as counterexamples proving a sound augmentation**. Preflight of their repaired
forms reports TS2664/TS2669 or TS2671/TS2669. A nested script-variable repair
also reports TS2403. They remain recorded as rejected experiments. The valid
readable augmentation has both runtime bases present, a captured checkout
member, and zero compiler diagnostics. See `preflight.json`.

The final preflight uses `projectModel` and its snapshot host, not a generic
filesystem compiler host. An earlier filesystem-host preflight picked up
ancestor typings and was discarded; its results are not used. This prevents
a generated fixture from borrowing an absent runtime or augmentation base.

Seven existing production tests also passed: missing runtime-type requests,
JavaScript Node evidence, failed scripts/global augmentation, merged Node/DOM
globals, conflicting global variables, ambient-module globals, and mixed
checkout/module augmentation candidates. The core build passed.

## Boundary for further work

Keep the current guards in production. Neither unconditional lifting nor
`failedNames.size === 0` is a supported production recommendation, and the
7,540 raw facts are not a coverage gain.

Any later implementation needs a per-site proof covering **both** declaration
independence and runtime completeness before changing assumption marking or
resolution. Existing lexical import facts can already prove their written
outside identity. A global member additionally needs the receiver binding,
its declaring owner and every relevant global/module augmentation accounted
for; unknown parse footprints and budget-limited dependence remain unknown.
A name-local rule must also account for block-scoped syntax containing
global `var` bindings: the exploratory block-var probe is not included in the
helper's top-level name set. Its repaired form reports TS2403, so it is not
credited as a valid target-recovery example.

Missing runtime evidence cannot be hidden by choosing the surviving DOM
member. Candidate alternatives and existing failure causes must survive.

The exploratory nested-module augmentation pairs are also not credited:
the snapshot-host compiler reports TS2664/TS2669 for the missing or invalid
base, and TS2671/TS2669 for the non-augmentable ambient runtime shape. In
contrast, the readable direct global-augmentation control has both runtime
declarations present, zero diagnostics and its actual checkout member among
the candidates.

C-69 retains TypeScript product-source ownership. A separate agreed follow-up
would involve `extract.ts` declaration proof, `index.ts` assumption propagation
and resolution, and the existing failure/global-footprint facts in
`project.ts`; this diagnosis edits none of them. There is no change to the
support matrix or decision ledger because no contract changed.

## Reproduction

Build main `379ea73f` with `npm run build:core` in a named dev-server mirror.
Copy the installed pin and warm SQLite store into that mirror's scratch.
Instrument a fresh **scratch copy** of compiled `extract.js` with
`instrument.mjs`. `C78_MODE=console` enables the pin probe;
`C78_ALL_SITES=1` records every probed declaration synchronously.
`counterexamples.mjs MODULE_PATH OUTPUT_PATH` runs the synthetic controls;
`preflight.mjs OUTPUT_PATH` verifies selected fixture bases through the same
snapshot host. `compare.py SCRATCH` enforces the strict identity comparison.

Published artifacts contain public relative paths, source snapshots and
structured observations. Raw logs and machine-specific metadata are excluded.
