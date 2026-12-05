# Go: dependency package names from the module cache (#371)

Recovers the links #299 withheld. An unaliased dependency import's package
name is read from the module's own source in the Go module cache, at the
version go.sum pins (`<version>.ziphash` must equal the go.sum `h1:` hash).

Source-only sweep, 10 Go pins of `sweep/repos-120.json`, the dev server's
module cache, `level2.mjs` (this folder):

| Pin | Main `89decfa5` | #371 |
| --- | ---: | ---: |
| bbolt | 92.88% | 95.31% |
| gin | 86.49% | 96.18% |
| chi | 94.70% | 94.70% |
| task | 87.27% | 93.31% |
| raft | 93.80% | 94.92% |
| fzf | 97.00% | 97.65% |
| klog | 93.10% | 93.19% |
| restic | 92.65% | 93.54% |
| cobra | 92.46% | 92.46% |
| zap | 91.74% | 94.99% |
| **All** | 188,515 / 204,419 = **92.22%** | 193,524 / 204,419 = **94.67%** |

5,015 links became definite; no link definite on main changed or was lost
(compared by file, kind, range and name; the only differences are two
`implements` links at one range, one per same-named interface, with the same
answers in both runs). Wrong-link sample: 30 newly definite links at seed 5,
each checked against the qualifier's import and the package's own clause:
0 wrong (http2, fuse, assert, windows, ole, credentials, cobra, logr, azcore,
uniseg, errgroup, b2, tcell, blob, zstd, fs).
