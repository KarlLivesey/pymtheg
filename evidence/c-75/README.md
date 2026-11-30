# C-75 · Embassy firmware replay

The replay used Embassy `41d7b34f69fa530d30439516dced774eedebcd02` on the
pinned dev-server toolchain. Node was `24.21.0`, Cargo was `1.98.1`, and
rust-analyzer was `1.98.1` (`48a229c`). The build used default features on
`x86_64-unknown-linux-gnu`. Cargo proved `cyw43-firmware` was a standalone
package with a single binary, `write_nvrams`, and no resolved dependencies.

The archive kept the entire Embassy tree and all Cargo contexts. The replay
limited graph source capture to the selected firmware source and one sibling
file. It used the ordinary graph command and toolchain pipeline with these
two source claims so the run could test whole-checkout coordinates without
scoring the full corpus. The build ran from the selected directory in the
checkout copy. The accepted links were stored under
`cyw43-firmware/src/bin/write_nvrams.rs`.

| Observation | Result |
| --- | ---: |
| Firmware links in both modes | 47 |
| Level 2, source only | 24 |
| Level 2, offline selected route | 41 |
| Added Level 2 answers labelled `none-seen` | 17 |
| Added Level 2 answers labelled `seen` | 0 |
| Identical sibling rows | 13 |
| Identical source-only rows restored after route-off | 60 |

The warm index reused the validated SCIP cache. Gain labels were read from
the provenance of the gained rows, including library offers that were
applied. The measurement covers this host binary and configuration.

The pinned-server core build, three focused tests, and six existing
root-route regressions passed. The command test verified a different
checkout with a real nested binary. It exercised committed settings without
local trust, warm reuse without tool launches, stale no-sync withholding,
source-first sync, explicit refresh, route-off, an overtaken settings edit,
invalid paths, a cross target, a sibling package dependency and an outside
compiler source input. The join test checked duplicate and mismatched SCIP
documents and rejection of an unproved non-standard package.

The review regression added an external Cargo-home config that included a
second external file. The next sync withdrew the warm answers without
launching tools. An explicit index refused the include while it still named
the host configuration. Changing only the included file to name a non-host
target kept the graph source-only with no tool launches. The config search
test also covered the selected directory, checkout ancestors, run ancestors,
both config filenames, and a quoted key with a Unicode escape.

## Reproduce

Run on the pinned dev server with dependencies installed and `rust-src`
available. Use a disposable archive copy in the run's scratch directory.

```sh
npm run build:core
node --test test/graph-rust-selected-manifest.test.mjs

pin=41d7b34f69fa530d30439516dced774eedebcd02
replay=$(mktemp -d "$PYM_SCRATCH/replay-XXXXXXXX")
curl -fsSL "https://codeload.github.com/embassy-rs/embassy/tar.gz/$pin" |
  tar -xz --strip-components=1 -C "$replay"
node evidence/c-75/replay.mjs "$replay"
```
