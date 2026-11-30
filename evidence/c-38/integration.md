# C-38 integration

The initial base is `86ca1f2b` (main) and the original reviewed candidate
is `3071ab81`. The C-38 measurements in this directory were collected on
the original branch. This integration uses main's index claim, capture
verification, cancellation, and session lifecycle. TypeScript uses a
temporary module version with the `c38-candidate` suffix.

## Checks

The core build and repository format check passed on the pinned dev
server. The broader targeted pass covered 338 tests, with one failure
from the temporary version's shape in the old-store upgrade fixture.
The later 170-test pass covered the corrected version and exposed two
unmarked checker-keyed sets in the extended reader audit. Both checks
passed on the final candidate, alongside the failed-file/library binding
test. Three scoped ownership and crash-recovery tests also passed in the
corrected-version run.

The single-edit re-index tool was tested with a two-file TypeScript fixture.
Comment and body edits extracted one file and took the scoped path. An
export edit took the full path and extracted both files. Each store matched
its cold index row for row.

## Compatibility before merging the local preview

- C-46 at `466d719f` overlaps in `docs/decisions.md` and
  `src/graph/languages/typescript/index.ts`. Carry its differential analysis
  into the shared extraction path, register its assumed-entry readers, and
  keep the guard against scoped reuse when a loading program uses an assumed
  workspace entry. Re-run the build-output and edited-versus-cold cases.
- C-41 at `b305a8e6` overlaps the module version in
  `src/graph/languages/typescript/index.ts`. A scratch merge retaining
  C-41's version and counter export built successfully, then reproduced a
  cross-file difference. C-41's receiver walk can read the uses of an
  imported object inside a body, including uses that cause it to escape.
  The scoped proof must cover those reads and the receiver walk's shared
  cache before these changes land together.
- C-52 was outside this integration. The final module version and landing
  order remain open.

### C-41 reproduction

Use a strict TypeScript project with the following three files.

```ts
// state.ts
export const one = { run() {} };
export const two = { run() {} };
export const state = { h: one };

// use.ts
import { state } from "./state";
state.h.run();

// other.ts
import { state as s, two } from "./state";
declare const loose: any;
declare function consume(value: unknown): void;
loose.h = two;
export function pass(): void { void 0; }
```

Index once, replace `void 0;` with `consume(s);`, then re-index and compare
with a cold index of the edited tree using the same project ID. The scratch
merge reported `scoped` and kept the resolved call to `one.run` in
`use.ts`. The cold index reported that call as `receiver-unverified`.

## Integration with the C-46 and C-41 preview

The merge uses preview `ba5e7d73`, which combines main `86ca1f2b`,
C-46 `017c0970` and C-41 `b305a8e6` at TypeScript module version 53.
The integration keeps the candidate suffix for isolation from the landing
version.

C-46's differential keeps the reverse-import dependency filter and the
check for source files that declare globals or augment modules only in the
routed program. A scoped attempt declines when an owning or loading program
uses an assumed workspace entry. The new reader sites are registered with
that decline rule.

C-41 can use bodies in files other than the caller. Results record the
owning programs in which the extractor walked a receiver, through
`receiverWalk` on each result or tied variant. If another file ran that
walk in a program loading the edited file, both source trees must have the
same syntax and token text. An edited file that also used the same
program's walk before or after the edit needs a full analysis because the
walk's step count depends on its shared cache.

The regression above now checks a scoped comment edit, a full escape edit
and cold equality after each. Omitting only the receiver surface reproduces
the stale target. A body edit in an independent program still takes the
scoped path. A C-46 regression checks a comment edit beside an assumed
entry, with the assumption-marked call retained and the full store equal
to cold.

The dev server passed the core build, repository format check and all 165
focused tests on the final code. The focused run covered C-38 re-index
equality, readers and analysis paths, C-46 build output and entry
conventions, and C-41 literal member calls. A five-test spot run also
passed, including scoped crash recovery at all 13 write boundaries.

## Integration with C-52 and C-65

The merge uses preview `cf7a5eb8` and TypeScript module version 55. The
receiver escape changes from main stay intact, including both C-41
whole-program reader markers. The C-41 spread regression picks up main's
formatting fix at `20523b4e`.

C-52's placeholder check runs for both full and scoped analysis results.
The scoped regression records a transient failure for the edited file,
checks that the other stored result is intact, and re-indexes to recover.
A loading program that asks for a quiet failed file can still use scoped
analysis for a comment edit. Syntax edits take the full path because the
taint walk charges for syntax even when it finds no failed-file bindings.
A taint limit also forces the full path. A one-step budget fixture checks
this when the limited link is in an untouched file and compares with a
cold index under the same budget.

The C-65 differential pass takes the detached parse cache from the base
host before dropping the base session. Its memory tests check reuse of the
parses and release of the base checker before neutral extraction.

The pinned dev server passed the core build, repository format check and
all 91 reader, re-index, analysis-path, placeholder and memory tests.
An 11-test spot run also passed for TypeScript index ownership, scoped
crash recovery at 13 write boundaries, the C-52 taint budget, declaration
stack limit and cause cap, and the C-41 spread regression.

## Separate dependence graph budgets

The follow-up starts at manager integration `72812313` (TypeScript
module 56) and merges C-52's query counters at `6bd8c061`. C-38 records
`sharedDependenceBudget` when an extraction queries either dependence
graph or calls the structural judge. Both the previous result and a new
scoped extraction can trigger the full path.

The re-index fixture starts with a quiet failed file and confirms a
scoped comment edit. A controlled stack limit in an unused declaration
then makes a clean receiver query a dependence graph without calling
the structural judge. The fresh query forces the full path and records
the marker. The next edit takes the full path without doing a speculative
extraction, and both edited stores match cold.

The pinned dev server passed the core build, format check, all seven
dependence-graph tests, and 12 focused reader, analysis-path and re-index
tests.

## Checks after the dependence budget guard

The pinned dev server ran the core build and repository format check on
`f8ce783adc9076a935c2b65476f1c813dfb7a89f`. All 253 focused tests and
3,790 unit tests passed with zero failures or skips. The focused run
covered the reader audit, TypeScript re-index equality, literal-member
resolution, the dependence budgets, index ownership and crash recovery.

## Bounded unknown-dependence publication

The follow-up merges `65f1b627` into `ec4b6e87` at TypeScript module
version 56. The module passes a sorted sample of up to eight unseen
paths from each program to extraction and updates it when a file is
dropped. Unknown dependences use this sample and known dependences keep
their actual causes. The reader registry records the summary at its
program-level construction site.

The earlier 3,790-test result above is evidence for the predecessor.
This follow-up checks publication fallback and scoped versus cold equality
on the merged code.

The pinned dev server passed the core build, format check and all 27
focused tests. The bounded-fallback fixture confirmed the same serialized
result size with 12 and 48 failed files, and the C-38 cases matched cold.

The full suite at `b5743c75` passed 3,791 tests with zero failures or skips.
The follow-on integration at `aada80e5` adds the two C-52 refusal fixtures
and their optional test hooks. The core build, repository format check and
five selected checks passed, including both refusal paths, the bounded
fallback and the reader audit.

The final integration at `b2b48510` merges the landed C-52 and toolchain
changes. Its production source, tests, scripts, grammars and package build
inputs match combined preview `78133d6c`, on which the pinned dev server
passed formatting and all 3,929 unit tests with zero failures or skips.
