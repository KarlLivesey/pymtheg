# C-85 · Warm analysis after a source encoding failure

The fixed Microsoft TypeScript pin
`21ba970871efd2766ee46813d0bb67253e7878fa` produced cold SQLite graphs
with 502,800 TypeScript and JavaScript links in each mode. Both warm
indexes reached the wall limit during TypeScript analysis. The cold report
records four unsupported source encodings alongside ordinary syntax
failures. [Baseline receipt](../coverage-120/README.md)

The production CLI on the pinned server reproduces a narrower cause
with two small projects. Each contains `clean.ts` with an exported
function and a call. The syntax control adds `const = ;` as `bad.ts`.
The encoding control adds the single byte `ff` hex as `bad.ts`.
Each graph indexes the same files twice in a fresh workspace using
Node v24.21.0 and preview `adfc233e`. The syntax and encoding controls
both report `incomplete` and exit 2 on every pass, with two stored
links. The syntax control reports TypeScript analysis `reused` on the
warm pass. The encoding control reports `full`, declined reason
`no previous facts`, and only one file unchanged.

The indexer hashes the bytes before decoding. When decoding fails,
it retains the hash and a named failure but treats the failed capture
as changed even if the bytes are unchanged. The TypeScript module
filters this path out of its readable inputs. The unchanged-analysis
guard sees the changed path missing from those inputs and declines
reuse. A read failure with no captured bytes cannot take this shortcut.
The fixed compiler pin still needs a full cold and warm replay to
establish how much this change would save in practice.

To reproduce the two-file control, initialize a temporary workspace
with the pinned build, then run `pymtheg graph index --json` twice
without edits and compare `sync.report.analysisPaths`,
`sync.report.unchanged` and `failedFiles`.

## JavaScript syntax diagnostics in the C-82 capture

The C-82 Microsoft TypeScript pin had 32,448 graph files and 12,680
failures in each cold mode. Both warm attempts reached the wall
during TypeScript analysis. The source-only stored records held
4,064 certified content failures, 219 transient failures and 8,397
failures without a content classification.
[Attempt receipt](../coverage-120/typescript-c82-cohort.json)

Of the unclassified failures, 8,360 were JavaScript-family files with
captured text. A read-only probe used the recorded build's TypeScript
5.9.3 with `noLib` and `noResolve`, then gave the resulting syntactic
diagnostics to the existing `syntaxFailure` formatter. With
`experimentalDecorators` disabled, 8,354 complete stored diagnostic
sets matched. With it enabled, 8,326 matched, and those same 8,326
matched in both runs. Every selected file loaded and neither probe
threw. No stored failure classification changed.

The compiler's JavaScript syntax walk reads the decorator option.
Reproducing diagnostics with one default option cannot certify all
these records as context-independent. The probe sizes the cohort
whose diagnostic sets match both tested settings. The remaining
failures still matter for warm reuse.
[TypeScript syntax walk](https://github.com/microsoft/TypeScript/blob/v5.9.3/src/compiler/program.ts#L3021)
