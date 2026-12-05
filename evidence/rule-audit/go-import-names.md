# Go: dependency qualifiers bound by elimination (#299)

Finding G1 of the rule audit (see the audit README in #298): `plausibleNames`
bound a qualifier to an unnamed dependency import because the import path
looked like the name (last element, `go-` prefix, `-go` suffix). A package's
name is stated only by its own package clause, so with several such imports in
one file the binding was a naming-convention guess. Now the qualifier binds the
import only when it is the file's one import whose name is unproven.

Level 2, source-only sweep (`scripts/sweep/run.mjs --local-build .`), 10 Go pins
of `sweep/repos-120.json`, counted by `level2.mjs` (in #298; the rule of
`evidence/rank-go/scan.mjs`):

| Pin | Main `61534115` | #299 |
| --- | ---: | ---: |
| bbolt | 95.31% | 92.88% |
| gin | 96.18% | 86.49% |
| chi | 95.08% | 94.70% |
| task | 93.31% | 87.27% |
| raft | 94.92% | 93.80% |
| fzf | 97.65% | 97.00% |
| klog | 93.52% | 93.10% |
| restic | 93.54% | 92.65% |
| cobra | 92.53% | 92.46% |
| zap | 95.05% | 91.74% |
| **All** | 193,604 / 204,419 = **94.71%** | 188,515 / 204,419 = **92.22%** |

The 5,089 links lost are selectors such as `require.NoError` or `assert.Equal`
in files that import two or more dependencies. They are unresolved with
`qualifier-package-unproven`. The generic rule that recovers them reads each
dependency's package clause from its own source: `vendor/<path>`, or the module
cache at the go.sum-verified version. The Go toolchain route already gives it.
