# SWC completion blocker: TypeScript phase diagnostic

This diagnostic is unscored. It does not produce or count a graph, and it
changes no canonical pin. Pin: `swc-project/swc`
`52efb5cb2c50c8348a7dc54ed42aeb35c675009a`. Receipt:
[swc-typescript-phase-probe.json](swc-typescript-phase-probe.json).

## Retained evidence

The module-64 build (`0f0bd38c`, build `fcd6cb20…`) was retried twice on
separate storage at the default heap, once with a 1-hour limit and once with
a 2-hour limit. Both runs finished Rust analysis (1,523/1,523). Both then
reached the wall limit inside TypeScript analysis, with no heap failure. The
progress line `graph analyze typescript: 0/50158` is written only at the
start and the end of the module's single analyze call. It means "inside
TypeScript analysis", not "no file analysed".

## Probe

[probe.mjs](probe.mjs) captures the checkout with the production inventory,
using only the TypeScript module. It matches the retained totals: 50,158
files, 80 context files and 160,025,726 characters. It then calls the
module's `analyze()` once, at the default heap. Each program build, the
extraction counters and each failure reason prefix are logged
synchronously. [probe-worker.mjs](probe-worker.mjs) runs it in a
`worker_threads` Worker with default options, as the CLI does, and takes a
20-second CPU profile of the worker every 5 minutes through the inspector.
[summarize-profile.mjs](summarize-profile.mjs) reports self and inclusive
shares. [cdp-sample.mjs](cdp-sample.mjs) samples a process that is already
running.

The build is candidate `2a9df1c2`, built from a clean detached worktree in
an owned dev-server mirror. The source is a `git archive` of the pin taken
from the retained checkout, which was read but not modified. The probe ran
for one 25-minute bounded run.

## What it shows

1. Programs 1–8 are the configured projects and take seconds. Program 8 is
   the large inferred program over loose fixture files. One syntax pass
   fails more than 3,000 files.
2. Programs 9–34 are 26 full rebuilds of that program, averaging 25.3 s
   each, and no file is extracted. Each logged cause is one contained
   compiler exception: `Unhandled declaration kind! ModuleDeclaration` on
   the merged global `Inner`, then `Cannot read properties of undefined`.
   Each exception fails one file and rebuilds the program. Under C-52 that
   means a fresh host, a full parse, a bind and the non-returning-flow check
   again. In the CPU samples, `buildOnce` takes about 90%, `compile` 65–74%,
   host parsing about 40% and `failNonReturning` about 8%.
3. Programs 34–36 run three whole-program taint walks of about 200 s each.
   One reached the 8,000,000-step budget.
4. Extraction then runs at about 300 files per 30 s, but a full rebuild
   still follows every 20–30 s.

The rebuild caps are deterministic: 100 contained compiler failures per
session and 200 overflow rebuilds. At the measured cost, the worst case is
about 300 rebuilds, or roughly 2 hours of rebuild work before extraction
cost is added. Both retained wall limits fit this.

A first run on the main thread had a 984 KB stack instead of the worker's
4 MB. It took the per-root stack-limit reproduction path, which costs one
fresh program per root. That is a probe artifact, and the run was stopped.

## Coverage by other tasks

The compiler-baseline remedy only recovers harness transcripts, after
ordinary analysis has run. The Babel work is about installed-mode checker
heap growth in one configured project. Neither covers this cost.

## Follow-up: the merged global `Inner`

Receipt: [merged-global-inner.json](merged-global-inner.json). This is an
unscored narrow proof with no product change.

The exception is TypeScript 5.9.3's `Debug.fail` in
`getTypeOfVariableOrParameterOrPropertyWorker`. `getTypeOfSymbol` reaches it
for a symbol with the Property flag whose value declaration is a namespace.
C-13's common script scope creates such a symbol in two steps:

- a JavaScript script adds the expando `Outer.Inner = class …`, which sets
  Property;
- a TypeScript script declares `namespace Outer { export namespace Inner … }`,
  which sets ValueModule and makes the namespace the value declaration.

Any consumer whose query reaches the type of `Outer.Inner` throws. In SWC,
`Outer` is also an enum, so even `Outer.First` resolves every export's type.

- **SWC subset:** the 140 pinned files that mention `Inner`
  ([paths](inner-subset-paths.txt)). The normal `analyze()` entry point
  builds 27 programs and fails 26 files with this assertion, all during
  warm-up with nothing extracted. This matches the 26 rebuilds at the start
  of the full probe.
- **Minimal pinned pair** (ddmin, 94 fresh-process tests):
  `tsc-references/typeFromPropertyAssignment6.1.normal.js` and
  `ts-resolver/namespace-bindings/type-space/input.ts`.
- **Synthetic fixture** ([fixtures/merged-global](fixtures/merged-global)),
  run with [fixture-analyze.mjs](fixture-analyze.mjs):

  | Run | Programs | Result |
  |---|---|---|
  | All files | 4 | The three consumers fail; the two declarers and the control stay clean |
  | Without `decl-expando.js` | 1 | Everything is clean |
  | Without `decl-namespace.ts` | 1 | Everything is clean |

- **Deferral check:** [inner-trace.mjs](inner-trace.mjs) with `QUERY=sites`
  asks extraction's first question, `getSymbolAtLocation`. It throws through
  `checkPropertyAccessExpression` → `getTypeOfSymbol(Outer.Inner)`, the same
  call the warm-up makes. Deferring the warm-up only moves the throw into
  extraction.

Each rebuild re-evaluates the same failing computation on the same merged
export, and each rebuild discovers one more consumer. The symbol's
condition can be read from its flags and its declaration kind without a
type query, but that does not say which files will reach it. Blaming the
declarers would take one rebuild instead of one per consumer, but it
changes the outcomes of the declarer and consumer files. That is a blame
decision under C-13, not an exact rewrite. Files that never reach the
symbol keep exact outcomes either way.

## Follow-up: newer compilers and a preflight predicate

Receipt: [compiler-comparison.json](compiler-comparison.json). The compilers
were installed into owned scratch; the repository dependencies and builds
are unchanged.

| Compiler | Product root order (sorted) | Reversed order |
|---|---|---|
| 5.9.3, the control | Assertion at `getSymbolAtLocation`; `tsc` emits nothing | TS2433; `one: { new (): {}; readonly value: 2 }` |
| 6.0.3, the latest with the JS API | The same assertion | The same as 5.9.3 |
| 7.0.2, the latest stable (native, command line only) | `panic: Unhandled case in getTypeOfVariableOrParameterOrPropertyWorker: KindModuleDeclaration` | TS2433; `one: { new (): {} }`, which drops `value` |

No stable compiler removes the failure. Where 7.0.2 does not panic, it
infers a different type, so an upgrade would not give the same analysis.
The failure depends on root order: it occurs when the cross-file namespace
becomes the value declaration of an export that also has the Property flag.

[preflight-merged-exports.mjs](preflight-merged-exports.mjs) is a
diagnosis-only predicate. It flags a symbol that has the Variable or
Property flag and whose value declaration is a `ModuleDeclaration`. It reads
only flags, declaration kinds and symbol tables after the globals merge,
and asks no type question.

- It flags `Outer.Inner` in every case that throws: the fixture on 5.9.3 and
  6.0.3, the pinned pair, and the SWC subset (3 namespace-origin and 14
  property-origin files).
- It flags nothing in the cases that do not throw: reversed order, and the
  fixture without the expando file.
- On the SWC subset it visits 214 symbols in 2 ms; creating the checker
  takes 1.6 s.

A conservative use is characterized in the receipt but not implemented:
attribute the failure to the flagged origins, then rebuild once. The open
decisions are listed there.

## Follow-up: declaration-blame variants

Receipt: [blame-experiment.json](blame-experiment.json). This is an unscored
experiment on TypeScript 5.9.3. The inferred program stays sorted, at the
default heap.

The preflight flags `Outer.Inner`, and
[blame-run.mjs](blame-run.mjs) fails the chosen declarers through the
module's existing `syntaxFault` test hook. They take the existing
compiler-failure category with a merged-export reason. The next build uses
a fresh host. [blame-compare.mjs](blame-compare.mjs) compares per-site
analysis outcomes, and [blame-matrix.sh](blame-matrix.sh) runs one input
end to end.

| Input | Variant | Programs | Newly failed | Recovered | Affected bindings | Blockers |
|---|---|---|---|---|---|---|
| Fixture `merged-global-links` | baseline | 4 | – | – | 3 consumers fail | – |
| | property side | 2 | 1 | 3 | 2 withheld; `make` bound, as in the controls | 0 |
| | namespace side | 2 | 1 | 3 | all withheld (`make`: no-symbol) | 0 |
| | both sides | 2 | 2 | 3 | all withheld | 0 |
| 41 pinned files | baseline | 25 | – | – | 24 consumers fail | – |
| | property side | 2 | 4 | 15 | 28 withheld, 0 bound | 0 |
| | namespace side | 2 | 3 | 24 | 38 withheld, 0 bound | 0 |
| | both sides | 2 | 7 | 15 | 28 withheld, 0 bound | 0 |

No variant leaves the assertion behind. No definite target changed at any
site analysed in both runs, and the unrelated controls are unchanged. The
other site changes are `Outer` candidate sets, which grow as recovered
scripts rejoin C-13's common scope; the namespace variant also moves one
`Outer.i.messages` site from no-symbol to invalid-code (see
`otherSiteChanges` in the receipt). Both controls stay unflagged, with one program: the order
control (namespace first) and the no-collision control (expando removed).

**Recommendation:** fail the namespace side. It fails the fewest files,
recovers the most, withholds every affected binding, and blames the
declaration where TypeScript itself reports TS2433.

**Next cost:** every variant recovers the two minified `wrap-contracts`
bundles. That exposes a pre-existing object-producer walk
(`mayWrite`/`readRaw`) that ran for more than 50 minutes. The bundles are
left out of the 41-file set for that reason; see `bundleCost` in the
receipt.
