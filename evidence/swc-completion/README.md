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
