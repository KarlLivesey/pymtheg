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
