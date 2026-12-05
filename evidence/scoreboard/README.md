# Coverage scoreboard baseline

Main `5a59e76e`, the 60 pins of `sweep/repos.json`, one command:

```sh
npm ci && npm run build:core
node scripts/sweep/scoreboard.mjs --build . --out "$PYM_SCRATCH/sb"   # --score-only to re-score
```

| Language | Mode | Finished | Links | Level 2 |
| --- | --- | ---: | ---: | ---: |
| Go | source | 20/20 | 1,512,998 | **94.82%** |
| TypeScript | installed, else source | 19/20 | 1,510,569 | **87.90%** |
| Rust | source | 19/20 | 1,486,640 | **50.29%** |
| Rust | toolchain, else source | 19/20 | 1,486,640 | **65.87%** |
| Overall | Rust source | | 4,510,207 | **77.83%** |
| Overall | Rust toolchain | | 4,510,207 | **82.96%** |

Per pin: [scoreboard.md](scoreboard.md), [scoreboard.json](scoreboard.json).
Every run used one private copy of the crate cache as `CARGO_HOME`.

**Load caveat.** The dev server ran at load 70–150 throughout, and pins that
normally finish hit the 60-minute wall limit: astro and turborepo installed
(scored from source-only: 75.17% and 71.92%), dioxus and embassy in toolchain
mode (scored from source-only). excalidraw's install failed, so it is scored
source-only (64.26%). microsoft/TypeScript and swc hit the limit in every mode
and are unscored. So TypeScript and Rust toolchain are lower bounds; compare a
change against a baseline run under similar load, or raise `--wall-minutes`.
