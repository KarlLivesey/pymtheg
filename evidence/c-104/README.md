# C-104 · Remaining compiler warm-reindex barriers

Evidence only; no product, scorer, module-version or compiler changes. The
bounded investigation reads owned copies of the retained same-build C-82 cold
graphs. It does not repeat the two-hour corpus attempt or certify an operational
failure. Source-only and installed reports both captured 32,448 files, 988,380
links and 12,680 failures. Of the captured files, 27,194 belong to TypeScript and
5,254 to Go. The exact repository pin is
`21ba970871efd2766ee46813d0bb67253e7878fa`.

The retained product artifact digest is
`ea70f7853178f4485d4de8fd9484686a3d6bc18f3bc929a522464ab20e748fc3`,
with TypeScript 5.9.3 and Node 24.21.0. Stored TypeScript analyzer version is
`58+typescript-5.9.3`. The evidence worktree starts at main `77d94ca7`.
C-85's encoding reuse is accounted for separately; these cold graphs predate
that core shortcut. `census-source.json` records graph/compiler hashes;
`paired-proof.json` records the exact paired failed-row comparison.

## Failure inventory

| Stored class                              | Files | Remaining issue                                             |
| ----------------------------------------- | ----: | ----------------------------------------------------------- |
| Content                                   | 4,064 | Existing syntax-failure markers                             |
| Unclassified, readable JS syntax failures | 8,354 | Compiler syntax-phase diagnostics beyond parser-only checks |
| Unclassified, compiler failures           |    39 | 6 JS and 33 TS; not syntax certificates                     |
| Unclassified, unsupported encoding        |     4 | C-85's exact-byte capture guard                             |
| Transient                                 |   219 | Retryable operational defects                               |

The 39 compiler failures comprise seven `import.defer` compiler assertions,
27 other compiler Debug Failures, two undefined-property compiler errors and
three deterministic nonreturning control-flow-cycle guards. These are failure
observations, not successful analysis. The transients are 217 module extraction
errors reading `kind` and two parser Debug Failures. None is certified.

The unclassified JS census includes 8,360 readable files: 8,354 syntax failures
and six compiler failures. A file-local noLib/noResolve pinned-compiler probe
reproduces complete diagnostic multisets, including messages and ranges, for
8,326 under both decorator settings and 8,354 under false. The remaining 28 are
option-sensitive parameter/decorator syntax. Those 8,354 stored invalid results
all record `loadedBy: ["(inferred)"]`; inferred options omit
`experimentalDecorators`, so false is the corresponding setting. The six
compiler-failed JS files have no matching syntax failure.

These are multiset comparisons, not a corpus-wide ordered-result or contextual
certificate. Source filename, ScriptKind, compiler options, BOM/offset handling,
program source transformations and exact complete diagnostics must remain part
of any future proof. The syntax census by itself does not justify a production
shortcut. Source-only records 116 contexts; installed records 4,495, including
dependency contexts. The captured config candidates and their declared options
are retained in the metadata receipts; schema JSON paths are listed as
candidates, not asserted to be owning projects. We do not reconstruct ownership
from directory spelling. A full project-model metadata attempt was stopped at
its 300-second diagnostic bound without a result; it proves no property. The
retained `model.mjs` is that unsuccessful probe, not an acceptance command.

## First actual barriers

After the four C-85 captures are excluded, 8,612 readable failures lack content
markers and remain warm retry candidates. First by stored path is
`tsc/testdata/baselines/reference/compiler/2dArrays.js`. Its stored result contains
four ordered diagnostics, exact ranges, `invalid: true`, analyzer version,
failed-file digest and inferred-project provenance. Existing `retriedOnly`
reconstructs `failed(message)` from `model.failures`, with one message and no
such data. Even a matching first message cannot equal that complete result.
8,573 retry candidates have result structure that cannot equal this minimal
failure shape; the 39 compiler failures are a separate later-phase issue.

The failed-digest fast path is independently blocked. Its expected digest adds
every readable changed failure to the kept invalid files. The recorded digest
covers syntax-invalid files, not all operational/compiler failures. Metadata
matches across kept files, yet expected and recorded digests differ. Merely
certifying the 8,326 both-option JS syntax cases leaves 286 retries: 28
option-sensitive syntax failures plus 39 compiler failures and 219 transients.
Even hypothetically certifying all 8,354 corresponding-option syntax failures
leaves 258 and the same digest mismatch. Neither hypothetical shortcut passes.
Exact recorded/expected hashes are in both metadata receipts.

After both-option certification the first remaining failure is
`decoratorMetadataElidedImport(module=commonjs).js` in the baseline compiler
directory. After corresponding-false syntax certification the first remaining
failure is transient `sourceMapValidationStatements.js`. The first unclassified
compiler failure is `dynamicImportDefer(module=commonjs).js` in the baseline
conformance directory. These are separate reasons to decline reuse.

## Bounded controls and proof boundary

`controls.mjs` uses the retained compiler and formatter without application-code
execution. It confirms JS `let x: number` has no parser-only syntax failure but
compiler syntax code 8010; parameter decorators differ by code 1206 under the
two settings; BOM plus CRLF retains exact original byte-independent string
ranges and displayed line/column. The first actual stored JS failure reproduces
all four diagnostics in exact order under both the minimal local probe and a
matching inferred-options control. Minimal `failed(message)` rejects both its
stored result and an actual transient result.

The four encoding inputs are copied read-only into owned scratch. All byte
hashes equal stored captures, all strict UTF-8 decodes fail, and all old results
are exactly the empty-text/no-facts unsupported-encoding result required by
C-85. Their byte sizes and hashes are in `controls.json`. This verifies capture
preconditions; it does not repeat C-85's ordinary-command lifecycle test.

The local `import.defer` syntax probe returns no syntax failure. A checker walk
throws a different `kind` error rather than reproducing the stored compiler
assertion. That bounded experiment is explicitly non-equivalent; it cannot
certify or suppress the original failure. `controls.json` records both outcome
and the failed exact-reproduction flag.

A separate single-file run through the production TypeScript module reproduced
the complete stored diagnostic for `dynamicImportDefer(module=commonjs).js`.
The checker throws in `checkMetaProperty` when `receiverCauses` asks for the symbol
at the callee expression. The first transient fixture,
`sourceMapValidationStatements.js`, analyzed cleanly in the same isolated setup.
`2dArrays.js` still reproduced its four ordered diagnostics. This run compares
diagnostics on the exact captured text. Full project provenance and the stored
failure body still depend on the original context. [Driver](retry-repro.mjs) ·
[Output](retry-repro.json)

One reduced program containing the 219 exact transient files reproduced all
219 stored diagnostics with no checkout configs or installed dependencies.
Of those failures, 217 reached `anchorOf` through a JSDoc function type with
an unnamed parameter, then passed the missing name to `ts.isIdentifier`.
The first throwing node came from
`tsc/testdata/tests/cases/conformance/jsdoc/jsdocDisallowedInTypescript.ts`,
in `function(new: number, string)`. Pairing that file with the first
transient JavaScript file reproduces both failures.

A single guard on the parameter name in a copied compiled build made
217 of the 219 files clean. The two parser failures retained identical
diagnostics. This replay used the same input file digest in both modes.
It establishes the extraction fault in the reduced program. The full
compiler warm run and the remaining failures are still open.
[Cohort driver](retry-cohort.mjs) · [Cohort receipt](retry-cohort.json)

A viable first hypothesis is a dedicated, file-local JS syntax certificate
using exact captured source/filename, selected syntax-affecting options and the
production formatter, with complete ordered diagnostic equality and unchanged
stored provenance. It must apply only to proven invalid content, preserve
failure names/global contributions, reject transformations or unresolved
contexts, and leave every transient/compiler failure retryable. It cannot
simply widen `retriedOnly` or remove the failed-digest equality guard. The 258
remaining operational/compiler cases require separate diagnosis; this evidence
does not establish a fast successful whole-corpus warm reindex.
