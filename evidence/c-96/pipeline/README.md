# C-96 pnpm production-pipeline scratch replay

The scratch product starts from the retained C-82 source
`fc86a74e744bd20037aed072a8382f8452befc78`, including ordinary C-93.
The core CLI build used pinned Node. The Rust compiler ran the focused
controls and verified the scratch gate's revision. Both sweep modes use the same build, the exact pnpm pin
`ca0618973bc421cbf8a76e30d897ecf43d12029c`, independent checkouts
and stores, the default Node heap, and a 60-minute limit per mode.
[Build and patch digests](build.json)

There are two C-95 helper-absence checks, in helper stabilization
and symbol presence. They reuse C-93's captured provider superset
and keep the caller, import expansion, audit, namespace and
unverified-provider guards. The C-96 pass is the only other semantic
change in the scratch patch. It is tied to the tested Rust 1.98.1
compiler revision. It certifies one exact source attribute pair and
checks a unique captured library or binary root in edition 2024.
The gate retains opacity for named competitors and relevant
macro-use imports, and rejects unsupported syntax and ownership.
The ordinary resolver sees all other attributes.
[Scratch patch generator](patch.mjs) · [Compiler meaning](../register-tool/paired/README.md)

The pinned compiler fixtures ran again against the candidate
environment. Twelve graph controls exercised library and binary
roots, inherited module presence, qualified and malformed spellings,
a mismatched or different guard, missing pairing, named and
macro-use competitors, missing target and non-root placement. Each
verified the stored result and a warm index.
[Graph controls](graph-controls.json)

## Production sweep results

Both modes finished through the standard exporter within the
60-minute wall. The installed run used pnpm 12.25.1 with its frozen
lockfile and scripts disabled. Rust analysis stayed source-only
in both modes.

| Mode                   | Whole sweep |  Cold index | Warm index | Unchanged on warm |        Rust Level 2 |
| ---------------------- | ----------: | ----------: | ---------: | ----------------: | ------------------: |
| Source-only            | 2,630.814 s | 2,603.832 s |    3.529 s |             5,469 | 629,884 / 1,325,299 |
| Installed declarations | 2,957.641 s | 2,889.924 s |    3.655 s |             5,469 | 629,884 / 1,325,299 |

Both cold and warm CLI calls exited 2 with status `incomplete`.
Synchronization completed and the exporter scored both graphs.
The single partial file, `pnpm/tasks/ecosystem-e2e/webcontainer/run.mjs`,
has one CommonJS occurrence that could not be decided statically.
Both modes reported zero failed files and zero read, analysis and
resolution errors. Warm indexed, analyzed and removed zero files,
reused TypeScript analysis, and reported the same totals as cold.

The full stored-link audit matched all 1,343,923 rows across the
completed warm stores, including all 1,325,299 Rust and 18,624
TypeScript rows. Their normalized digests matched. The standard
exporter counted 60,366 assumption-backed Rust Level 2 links and
14,385 TypeScript Level 2 links in each mode.
[Sanitized sweep and target-audit receipt](pnpm.json)

The cross-mode audit joins links by checkout-relative file, exact
UTF-16 range, kind, origin, spelling and source declaration. It
compares multisets at repeated sites. Checkout targets use file,
kind, identity, ordinal and exact span. The audit includes stored
candidate and library target rows and records differences in
resolution reasons, assumptions and attribute notes. Cold and warm
reuse comes from the CLI's own reports. The store comparison reads
the completed warm stores. The raw runs, checkouts and databases
are retained outside Git.
[Read-only audit](audit.mjs)

## Exact scope of the replay

The previous worker replay selected 37 roots under `pnpm/`. The
normal pipeline applies the exact same-form test across the checkout.
Both stored graphs admitted those 37 and five verified
edition-2024 library roots under `pnpr/` (`auth`, `cargo`, `config`,
`pnpr` and `pypi`). All use the exact paired source form and are
under the same root compiler declaration. The coverage figures in
this receipt describe the whole-checkout gate with 42 roots.
[Earlier worker replay](../register-tool/paired/pnpm.json)

## Compiler identity and source-only eligibility

The exact pnpm pin declares channel `1.100.1` in its root
`rust-toolchain.toml`. Both cloned checkouts matched the committed file.
The scratch gate and executable fixtures used the pinned dev compiler
`1.98.1`, commit `48a229ceaefd4985c50990b14116b6d856af0985`.
[Pin declaration](https://github.com/pnpm/pnpm/blob/ca0618973bc421cbf8a76e30d897ecf43d12029c/rust-toolchain.toml)
· [Version and source digests](declared-compiler.json)

The upstream `1.100.1` tag peels to
`20ddd01716a87c0fcf06ae4752d85a4abc15bcdf`. Its crate visitor
processes `cfg_attr` and repeats attribute selection. `take_first_attr`
excludes single-segment builtin names before procedural dispatch. The
builtin table lists both `register_tool` and `feature`. Preconfiguration
still feeds the registration parser, which accepts the exact identifier
form at crate scope. The combined `register_tool` updates both tool sets
in this version, alongside the new split registration forms. Definition
collection records builtin attributes for final attribute-sub-namespace
resolution, which retains the builtin conflict rule. This is a source
inspection of `1.100.1`.
[Crate and cfg dispatch](https://github.com/rust-lang/rust/blob/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/compiler/rustc_expand/src/expand.rs#L2188)
· [Builtin table](https://github.com/rust-lang/rust/blob/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/compiler/rustc_feature/src/builtin_attrs.rs#L194)
· [Feature builtin](https://github.com/rust-lang/rust/blob/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/compiler/rustc_feature/src/builtin_attrs.rs#L241)
· [Tool parsing](https://github.com/rust-lang/rust/blob/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/compiler/rustc_attr_parsing/src/attributes/crate_level.rs#L388)
· [Final resolver](https://github.com/rust-lang/rust/blob/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/compiler/rustc_resolve/src/macros.rs#L1066)
· [Builtin conflict classification](https://github.com/rust-lang/rust/blob/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/compiler/rustc_resolve/src/ident.rs#L863)

The ordinary Rust source-only path captures Cargo manifests, lockfiles
and Cargo configuration. It lacks evidence of the effective compiler
revision. A checkout toolchain file states a requested compiler and
Cargo's `rust-version` states a minimum. The scratch gate carries build
provenance supplied by the pinned experiment. Eligibility for a general
source-only exemption requires a compiler-independent proof over the
supported compiling configurations. A version-specific exemption
requires affirmative evidence of the effective compiler for the
captured target. The two inspected revisions leave the general
source-only case open.
[Captured Rust context](https://github.com/KarlLivesey/pymtheg/blob/fc86a74e744bd20037aed072a8382f8452befc78/src/graph/languages/rust/index.ts#L1351)

## Reproduction

Prepare an isolated pinned-server product directory from the base
commit using its locked build dependencies. Apply the scratch patch,
then build the CLI. The benchmark invokes the tracked sweep and
exporter directly. The tracked pnpm manifest row selects installed
TypeScript declarations while the Rust route stays source-only.

```sh
node "$EVIDENCE/patch.mjs" "$PRODUCT"
cd "$PRODUCT"
npm run build:core
node --input-type=module - "$SWEEP_DIR/pnpm-pin.json" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const pin = JSON.parse(readFileSync("sweep/repos-120.json", "utf8"))
  .find(row => row.id === "pnpm/pnpm");
if (pin.commit !== "ca0618973bc421cbf8a76e30d897ecf43d12029c") throw Error("Unexpected pin");
writeFileSync(process.argv[2], JSON.stringify([pin]));
JS
for name in bare installed; do
  (
    unset NODE_OPTIONS PYMTHEG_CONFIG_HOME PYMTHEG_CACHE_HOME
    mode="$SWEEP_DIR/$name"
    mkdir -p "$mode"
    export PYM_SCRATCH="$mode"
    set --
    if [ "$name" = installed ]; then set -- --installed; fi
    node --import ./scripts/isolated-home.mjs scripts/sweep/run.mjs \
      --local-build . --manifest "$SWEEP_DIR/pnpm-pin.json" \
      --scratch "$mode" --wall-minutes 60 --parallel 1 --output "$mode/run.json" "$@"
    node scripts/sweep/coverage-export.mjs --refresh --results "$mode/run.json" \
      --scratch "$mode" --output "$mode/export.json"
  )
done
node "$EVIDENCE/audit.mjs" "$SWEEP_DIR"
```

Run the focused graph controls with
`node --import "$PRODUCT/test/isolated-config.mjs" "$EVIDENCE/graph.mjs" "$PRODUCT" "$CONTROLS_DIR"`.
The [previous compiler harness](../register-tool/compiler.mjs) tests
the malformed, qualified and placement boundaries using the candidate
parser. The [paired compiler harness](../register-tool/paired/compiler.mjs)
tests procedural execution with a sentinel.
