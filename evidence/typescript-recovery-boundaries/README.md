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

## Follow-up: CSS escapes and hoisted declarations

A second review reproduced two more cases on `71e47285`:

- **CSS escape.** A CSS entry line `.a\"/*` comes before a delimiter. The
  backslash escapes the quote, so `/*` opens a comment, but the old check
  read the quote as the start of a string. The CSS check is now its own
  module (`compiler-baseline-css.ts`). It follows CSS Syntax for newlines,
  escapes, comments, strings and unquoted `url(` tokens.
- **Hoisted `var`.** A `var` declared inside a block of one script section
  is still global, but it was missed. Shared-scope names and mergeable
  targets now come from one syntax walk. That walk puts `var` and function
  declarations in their function or file scope, and `let`, `const`,
  classes and catch bindings in their block.

New checks in `test/graph-typescript-compiler-baseline.test.mjs` run through
`indexProject`:

- the escaped-quote CSS entry, and a matched control with the comment closed
- a `var` in a block, a `var` loop counter and loop key, and a destructured
  `var` in a block, all withheld
- controls: a `let` in a block and a `var` in a nested function, both kept

Each case is checked against ordinary analysis of the same two scripts. A
lexer table and a test for a name renamed for the compiler cover the rest.
On `71e47285`, the five reproductions and the lexer table fail, and the two
controls pass. The corrected tree passes all 23 tests in that file. Across
the compiler baseline, large, reindex, scope oracle, main and keys test
files, 155 of 155 pass.

Replaying the same 12,456 stored inputs gives identical results for all
11,013 recovered files on `71e47285` and on the correction: no file changes
and none is declined. The counts against the base stay as in the table
above.

## Follow-up: maximal munch, JSX, lookup ownership and output evidence

Reviews of `cce62062` reproduced four more false definite answers:

- **CDO before `url(`.** A CSS line `<!--url(foo` before a delimiter is a
  CDO token followed by an unclosed url. The old lexer read `--url` as one
  name.
- **Open JSX element.** A section `const x = <div>` leaves its next
  delimiter in JSX text.
- **Reopened namespace.** A global namespace `N` that another section
  reopens lies between a reference to `g` and the module's own `g`.
- **Declaration file grouped as output.** An input `a.d.ts` beside `a.ts`
  was grouped as emitted output only because the stems match.

The corrections:

- The CSS check now follows CSS Syntax "consume a token" for every code
  point (`compiler-baseline-css.ts`).
- A source section that ends inside JSX leaves its boundary unproved.
- Shared-scope answers rest on one lookup-ownership proof
  (`compiler-baseline-scope.ts`). Merged scopes are compared by qualified
  key.
- Output starts only after JavaScript emitted from an earlier TypeScript
  source of the same stem.

To keep each file to one responsibility, the transcript layout and its
boundary proofs moved to `compiler-baseline-sections.ts`. The tests are
split the same way. Boundary tests stay in
`test/graph-typescript-compiler-baseline.test.mjs`. The lookup-ownership
matrix is in `test/graph-typescript-compiler-baseline-scope.test.mjs`,
and each of its rows is compared with ordinary indexing. Shared fixtures
are in `test/compiler-baseline-fixtures.mjs`.

On `cce62062` the six new reproductions fail: the CDO entry-point test,
the CSS table, the JSX test, and the reopened global namespace, reopened
enum and same-stem declaration rows. Every control passes. The corrected
tree passes all 33 tests in both files.

[`replay-module-75.json`](replay-module-75.json) records the replay of the
same 12,456 stored inputs, with input and outcome digests.

Against `cce62062`:

- **Newly declined: 5 files.** All end a source section inside open JSX:
  `errorSpanForUnclosedJsxTag`, `jsxCheckJsxNoTypeArgumentsAllowed`,
  `jsxParsingError2` (baseline and test case) and `tsxFragmentErrors`.
- **Newly withheld: 212 definite answers in 44 files.** Most come from
  declaration outputs that now stay with their JavaScript inputs, because
  no output boundary is proved there. One example is
  `jsDeclarationsFunctionKeywordPropExhaustive` with 46. One more call,
  which already had the reason `local`, also loses its target.
- **Restored: 601 answers in 8 files.** Each keeps the same target as
  before. The flat name set had withheld them only because a same-named
  declaration existed in an unrelated namespace. 589 of them are in
  `complexRecursiveCollections`, whose global `interface Collection` never
  merges with `Immutable.Collection`.

The file split changes no outcome: a build after the split gives the same
outcome digest. The seven compiler baseline, large, reindex, scope oracle,
main and keys test files pass 165 of 165.

Against base `2a9df1c2`:

| | Base | Candidate |
|---|---:|---:|
| Recovered files | 11,022 | 11,008 |
| Clean | 10,426 | 10,410 |
| Partial | 596 | 598 |
| Definite answers | 276,107 | 275,620 |
| Definite, excluding `contains` | 101,331 | 100,928 |

Fourteen files are declined: the five JSX files above, the earlier JSX
attribute case and the eight Vue or TOML workspaces. 399 answers are
withheld as `compiler-baseline-shared-scope`.

## Unproved emit boundaries and namespaces named module

The harness uses the same file delimiters for inputs and emitted outputs.
Its input list uses basenames, so `src/a.ts` and `other/a.js` can appear as
`a.ts` and `a.js`. The same-basename heuristic treated the JavaScript
input as output and missed a declaration that made a call ambiguous in
ordinary indexing. Recovery now checks all sections for competing
declarations. Independent module roots and lexical bindings still keep
definite answers where they have lookup ownership.

A reopened script namespace named `module` could also hide a declaration
from the lookup check. It shared an internal key with external module
scope. The two scopes now have distinct keys.

Both new regressions fail on `25a81fd7` and pass on module 76. The two
baseline suites and scoped TypeScript re-index suite pass all 110 tests on
Node 24.21.0 at the default heap.

The [module-76 replay](replay-module-76.json) reproduces the module-75
input and outcome digests on the same 12,456 stored inputs. All 11,008
recoverable transcripts still recover, with the same diagnostics, symbols
and 349,280 sites. Exactly 46,100 links in 3,174 files lose their targets.
Of those, 45,856 previously had one target and no uncertainty reason.
Every changed link differs only by the target withdrawal and its reason.
No other target changed. This replay measures stored transcript facts,
separately from the repository sweep score.
