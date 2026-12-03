# TypeScript compiler transcript recovery: boundaries and shared scopes

This directory records the correction of four review findings on the
compiler transcript recovery (base `2a9df1c2`):

- delimiter lines inside JSON comments or CSS entries
- shadowed `require`, `module` and `exports` in recovered JavaScript
- declarations merged across sections that share a global scope
- scoped re-indexing beside a recovered transcript

The rules are in `docs/decisions.md` under "TypeScript compiler-test
baseline sections".

## Focused checks

All runs used the pinned development server with its default heap and the
pinned Node 24.21.0.

- `test/graph-typescript-compiler-baseline.test.mjs` has 14 tests, and all
  14 pass. On the base build, 13 fail. The one that passes there is the
  positive control: module sections and emitted output keep their own
  answers.
- Two new cases in `test/graph-typescript-reindex.test.mjs` cover a
  recovered transcript inside and outside the edited file's program. Both
  pass, and the store equals a cold index. Both fail on the base build
  because the edit is not scoped. A matched transcript without its header
  stays an ordinary invalid file and also takes the scoped path.
- Six TypeScript test files pass in full: 146 of 146. They are the
  compiler baseline, large, reindex, scope oracle, main and keys tests.
- The scaling and memory test files pass in full: 16 of 16. With the
  original statement instrumentation, the scaling test fails on this tree
  (0 counted rows against 400 expected), so the test-only fix is needed.

## Cohort replay

[`replay.mjs`](replay.mjs) replays the 12,456 stored inputs of the
compiler transcript failure cohort through both builds.
[`replay.json`](replay.json) is the receipt. The base build reproduces
the earlier recorded counts exactly: 10,426 clean, 596 partial, 349,416
sites and 276,107 single targets.

| | Base | Candidate |
|---|---:|---:|
| Recovered files | 11,022 | 11,013 |
| Clean | 10,426 | 10,410 |
| Partial | 596 | 603 |
| Sites | 349,416 | 349,304 |
| Definite answers | 276,107 | 275,244 |
| Definite, excluding `contains` | 101,331 | 100,537 |

The candidate no longer recovers nine files:

- Eight content-mapper command workspaces have a `.vue` or `.toml` entry
  before another entry. Nothing proves where those entries end.
- One harness transcript leaves a JSX attribute string open at a section
  end. JSX attribute strings may span lines, so the next delimiter could be
  inside the string.

Of the files both builds recover, 10,923 are identical and 90 differ.
The differences include:

- In 65 files, 788 answers are withheld as
  `compiler-baseline-shared-scope`: 677 references, 85 calls, 17 extends,
  6 exports and 3 implements. Of these, 589 are in
  `complexRecursiveCollections`, whose script inputs reopen the same
  modules and interfaces.
- Twenty files are `require`/`exports` collision tests. Their links now
  follow JavaScript scoping. For example, `const require = require(...)` is
  the local constant, and `exports` is a function parameter. These now
  match ordinary analysis. Eight files become partial with the ordinary
  diagnostic for occurrences that cannot be decided statically.

The candidate recovers no file that the base build did not.
