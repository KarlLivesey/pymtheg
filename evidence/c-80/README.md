# C-80 — Fish proc-macro build evidence

Fish was checked at `45befb89ed7f102f7a7ea3fcb7d6f38e099219dd`, the
version in the 120-pin manifest. The baseline is `35c8a2b2`. The pinned
server used Node 24.21.0 at its default heap limit, Cargo and rustc 1.98.1,
and rust-analyzer 1.98.1 (`48a229c`). Both indexes saw the entire checkout
and used the default features and implicit host target
(`x86_64-unknown-linux-gnu`) with all Cargo targets. Cargo archives were
prefetched into the run's own cache, and the graph route ran offline.

## Cargo graph and completion

The version-1 default unit graph has 253 units, 52 of which are roots.
Cargo's `--compile-time-deps` variant used by the pinned rust-analyzer
produced the same counts and the same evidence for both macros.
A workspace all-targets check with default features succeeded and emitted
one normal and one test `.rmeta` artifact for each macro.

| Target | Default check roots | Incoming edges to default macro units | All-features build units | Edges to all-features build unit |
| --- | ---: | ---: | ---: | ---: |
| `fish_fluent_extraction` | 2 | 0 | 1 | 10 |
| `fish_gettext_extraction` | 2 | 0 | 1 | 8 |

The all-features graph also retains two metadata check roots for each macro.
A rule based on the presence of those roots or `.rmeta` files alone would
miss the separately selected build unit. Cargo's package graph catches
package-to-package dependencies, and the unit graph also accounts for edges
from tests or other targets in the same package. Cargo's check planner
selects build mode for proc-macro dependency targets because they are host
tools. The pinned analyzer passes `--compile-time-deps`, which changes
which dependency work is performed after Cargo selects targets.
[Cargo unit selection](https://github.com/rust-lang/cargo/blob/797e8a9bca276c1c9f9f738d2a20f484fa4eea9d/src/cargo/core/compiler/unit_dependencies.rs#L839)
[Rust-analyzer build command](https://github.com/rust-lang/rust/blob/48a229ceaefd4985c50990b14116b6d856af0985/src/tools/rust-analyzer/crates/project-model/src/build_dependencies.rs#L522)

A single-package witness confirmed the same-package case. The package
contained a proc macro and `tests/consumer.rs`, where the test invoked the
macro. Cargo metadata had an empty package dependency list. The unit graph
had an additional `build` unit for the macro with an incoming edge from
`consumer`, alongside the two metadata check roots.

## Whole-checkout replay

| Build | Rust route | Level 2 Rust links | Coverage |
| --- | --- | ---: | ---: |
| `35c8a2b2` | Partial, two missing macro libraries | 31,349 / 89,074 | 35.19% |
| C-80 | Used, cached on warm index | 63,145 / 89,074 | 70.89% |

The 31,796 gains comprise 9,968 checkout targets and 21,828 library
targets. The comparison covers every stored Rust site, including whole-crate
library imports under D20. It independently checks the resolution and
target identity of 31,354 previously definite rows. Zero changed. The route
reported three disagreements with source-only answers, which it preserved.
The final cold and warm commands together took 363 seconds and peaked at
2,163,604 KiB RSS on the pinned server.

## Review rerun after C-77

The diagnostic-exit regression uses real SCIP and Cargo evidence while
substituting the diagnostic command's result. A completion marker followed
by exit 101 reproduced a used route before the fix. After the fix, both
the missing macro library and the failed diagnostic scan keep the route
partial. The failed run publishes no toolchain links or reusable SCIP
cache. A fresh scan with the marker and ordinary exit 1 can use the
metadata evidence.

The fixed candidate on `e9747455` replayed the same complete Fish checkout
with the default Node heap. A pass-through wrapper recorded the pinned
analyzer's actual diagnostic exit of 1. The cold and warm routes both
reported `used`, and the warm run reused SCIP. The combined graph has
75,571 Level 2 links out of 89,074. None of the 31,354 baseline definite
targets changed. Joining the verified cached SCIP against the stored
source facts identified 12,426 applied C-77 local-anchor upgrades. The
other 63,145 Level 2 links match the standalone C-80 count above.

The pinned core build, format check, and 12 targeted tests passed on the
combined tree. The tests included the C-77 malformed protobuf case and
the C-80 active-consumer and fatal diagnostic cases.

## Reproduction

On the pinned server, prepare a fresh scratch copy of the exact Fish pin,
prefetch the locked crates into a private Cargo home for this run, and build
the baseline and candidate with `npm run build:core` in separate checkouts.
Keep `NODE_OPTIONS` unset and use a fresh local Pymtheg config and cache
directory. The replay preserves the workspace ID but starts with separate
graph databases.

```sh
unset NODE_OPTIONS
export CARGO_HOME="$PYM_SCRATCH/cargo-home"
export PYMTHEG_CONFIG_HOME="$PYM_SCRATCH/replay-config"
export PYMTHEG_CACHE_HOME="$PYM_SCRATCH/replay-cache"
node evidence/c-80/index.mjs "$PYM_SCRATCH/fish" "$PYM_SCRATCH/before/dist" before
node evidence/c-80/index.mjs "$PYM_SCRATCH/fish" dist after
node evidence/c-80/audit.mjs "$PYM_SCRATCH/fish-before.sqlite" "$PYM_SCRATCH/fish-after.sqlite"
```

The Cargo-only diagnostic uses the checkout with the same Cargo home and
a separate scratch target directory.

```sh
cd "$PYM_SCRATCH/fish"
export CARGO_TARGET_DIR="$PYM_SCRATCH/fish-cargo"
RUSTC_BOOTSTRAP=1 cargo -Zunstable-options check --unit-graph \
  --offline --locked --workspace --all-targets > "$PYM_SCRATCH/fish-units.json"
RUSTC_BOOTSTRAP=1 cargo -Zunstable-options check --unit-graph --compile-time-deps \
  --offline --locked --workspace --all-targets > "$PYM_SCRATCH/fish-analyzer-units.json"
RUSTC_BOOTSTRAP=1 cargo -Zunstable-options check --unit-graph \
  --offline --locked --workspace --all-targets --all-features \
  > "$PYM_SCRATCH/fish-all-features-units.json"
cargo check --offline --locked --workspace --all-targets --message-format=json \
  > "$PYM_SCRATCH/fish-artifacts.jsonl"
```

In each graph, match macros by package ID and target name, check their indices
against `roots`, and count other units' `dependencies[].index` entries
pointing to them. Read `compiler-artifact` records with
`target.kind == ["proc-macro"]`, using `profile.test` to distinguish the
test artifact. Require a successful `build-finished` record and successful
process exit.

## Focused tests

The pinned server passed the C-80 real-toolchain regression. It verified a
standalone macro with a test harness, warm reuse, a compile error confined
to the test harness, and a failing macro with an enabled consumer. The
existing checks for missing metadata, failed build scripts, an unbuilt
active macro and a macro expansion panic passed. The three C-75
selected-manifest tests also passed.

```sh
npm run build:core
node --test --test-name-pattern 'C-80:|^real rust-analyzer[:,].*(proc macro|build script)' \
  test/graph-rust-toolchain.test.mjs
node --test --test-name-pattern '^partial: offline|^not partial:|expected units|Cargo configuration outside' \
  test/graph-rust-toolchain.test.mjs
node --test test/graph-rust-selected-manifest.test.mjs
```
