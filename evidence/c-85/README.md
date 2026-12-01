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
