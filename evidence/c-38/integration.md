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

## TypeScript changes in flight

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
