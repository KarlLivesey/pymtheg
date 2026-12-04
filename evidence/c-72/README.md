# C-72 · Rust toolchain roots in the Embassy pin

Pymtheg baseline `33c88ae8a8991799bc1ea933880c006e28b448f5`, Embassy `41d7b34f69fa530d30439516dced774eedebcd02`. The preserved coverage record has 515,469 Rust links, 176,642 at Level 2 (34.27%), and 338,827 below Level 2. The alternate run finished with the same rows and an unavailable offline route. The root guard explains that outcome. The follow-up verifies standalone package indexes on the pinned server. Whole-checkout route coverage remains unmeasured. [Coverage record](../coverage-120/results.json) · [Historical route observation](../c-43/table.md)

The smallest useful implementation is an opt-in route for **one explicitly selected nested manifest** in an otherwise rootless checkout. Start with one independent host package and one target whose inputs can be verified. `cyw43-firmware` is a real, dependency-free binary control. `embassy-futures` is a small library follow-up with two optional registry dependencies and an explicit host CI test. The hardware and board-example gains require additional configuration and completeness evidence. [Firmware manifest](https://github.com/embassy-rs/embassy/blob/41d7b34f69fa530d30439516dced774eedebcd02/cyw43-firmware/Cargo.toml) · [Futures manifest](https://github.com/embassy-rs/embassy/blob/41d7b34f69fa530d30439516dced774eedebcd02/embassy-futures/Cargo.toml) · [Host CI](https://github.com/embassy-rs/embassy/blob/41d7b34f69fa530d30439516dced774eedebcd02/.github/ci/test.sh)

## Where the route stops

1. The Rust module claims `.rs` and captures nested Cargo manifests, locks and config files. `crates()` reads that snapshot. It derives roots from the declared and conventional library, binary, example, test, bench and build paths that exist among the captured files. It finds explicit `package.workspace`, ancestor workspace membership with exclusions, and a closure of captured in-tree path dependencies from members. It keeps a manifest and workspace per target, distinguishes build edges from other edges, and carries optional, target and dev conditions on dependency bindings. The source resolver then walks module declarations and `#[path]` alternatives under each crate root. It can consider more than one placement and withholds a definite answer when the evidence does not select one. A nested package is already a real source-only crate boundary. [Rust module](../../src/graph/languages/rust/index.ts#L1304) · [Workspace and dependencies](../../src/graph/languages/rust/cargo.ts#L249) · [Target roots](../../src/graph/languages/rust/cargo.ts#L788) · [Resolver placement](../../src/graph/languages/rust/resolve.ts#L1111)
2. `rustRoute()` and `rustToolchainKey()` independently require a captured checkout-root `Cargo.toml`. The route copies the checkout, overlays the captured source and Cargo contexts, then uses the copy root as the working directory for Cargo config, metadata, tree, rustflags queries, SCIP and diagnostics. It fingerprints the root lock and cache, the whole snapshot, tool versions and external inputs. `cargoFacts()` keeps required workspace library and proc-macro roots, proc-macro names and ambiguous `package name + version` keys. The metadata function does not keep Cargo package IDs, feature sets or target ownership for the join. Its root completeness check covers workspace libraries and proc macros. A binary-only candidate needs a positive check for its binary root. Offline metadata failure, unfinished expected build scripts or proc macros, failed proc-macro expansion, or a missing required library root make the run partial. One partial run gives zero toolchain answers. [Early route guard](../../src/graph/languages/rust/toolchain-route.ts#L94) · [Command-side key](../../src/graph/command-toolchain.ts#L277) · [Run and completeness](../../src/graph/languages/rust/toolchain.ts#L1334) · [Cargo facts](../../src/graph/languages/rust/toolchain.ts#L470)
3. `joinScip()` aligns captured text and SCIP in byte ranges. It requires one symbol at the exact written link site, then checks link kind, definition uniqueness, descriptor kind, package ambiguity and compatible checkout symbol span. Trait-method declarations do not prove dispatch. The current join takes the first SCIP document per path, infers checkout crate keys from definitions in those documents, and can offer a D24 library answer when a key is absent from that inferred set. In a nested run, an omitted sibling or a shared module is a real case where those heuristics cannot establish ownership. Keep metadata package and target facts with this candidate, verify the document path and owner, and require affirmative external-package evidence before offering a non-std library answer. A missing sibling definition gives no answer for that link. [SCIP indexing and definitions](../../src/graph/languages/rust/toolchain-join.ts#L306) · [Strict join gates](../../src/graph/languages/rust/toolchain-join.ts#L520)
4. The Rust analysis annotates offers by file and parsed link ordinal, reuses the same source facts, gates opaque sites and multi-namespace imports, preserves source-only definite targets and restricts narrowing to eligible candidates. Resolve settles library offers against the source-only result. Applied answers carry configuration, selection label and route-off data. The checkout-wide command checkpoint and used-route validation withhold stale rows and force a source-only sync before an explicit refresh. A nested route needs to participate in that same invalidation path. [Decision and labels](../../src/graph/languages/rust/index.ts#L309) · [Final resolution](../../src/graph/languages/rust/index.ts#L1213) · [Freshness](../../src/graph/commands.ts#L598) · [D17 and D21](../../docs/decisions.md#d17-and-d21-clarified-toolchain-links-are-per-configuration) · [D24](../../docs/decisions.md#d24-a-rust-library-answer-is-keyed-by-its-unit-and-declaring-path)

## Which configurations the pin supplies

The archive census found 175 manifests and 2,514 Rust files. There is no manifest at the checkout root and no captured adjacent or workspace `Cargo.lock`. The 48 top-level package manifests each have their own package. Forty-seven have a library source root, including the `embassy-executor-macros` proc macro. The remaining manifest declares the `cyw43-firmware` host utility at `src/bin/write_nvrams.rs`. Embassy CI tests individual manifests, with explicit feature arguments for many of them. The source census can identify **170 candidate entry manifests** by excluding five declared workspace members. Cargo still has to confirm the workspace, active targets and resolved dependencies for any selected entry. [Census script](inventory.py) · [CI test entries](https://github.com/embassy-rs/embassy/blob/41d7b34f69fa530d30439516dced774eedebcd02/.github/ci/test.sh)

| Explicit workspace manifest | Evidence in the pin |
| --- | --- |
| `docs/examples/layer-by-layer/Cargo.toml` | Virtual workspace with `blinky-pac`, `blinky-hal` and `blinky-async`. Its `.cargo/config.toml` sets `thumbv7em-none-eabihf` and target rustflags. |
| `docs/examples/layer-by-layer/blinky-irq/Cargo.toml` | Its own package workspace with an empty `[workspace]` table. Running inside it still sees the ancestor Cargo config. |
| `embassy-boot/fuzz/Cargo.toml` | Its own package workspace. `fuzz/src/lib.rs` uses `#[path]` to reach three `embassy-boot/tests/power_fail` modules, so directory scoping alone would miss its use of shared source. |
| `examples/stm32n6-flashboot/Cargo.toml` | Virtual workspace with `app` and `fsbl`, a `thumbv8m.main-none-eabihf` config and an ancestor examples config. Both members select `stm32n657x0` on the same checkout `embassy-stm32` package. They have separate binary and build-script roots. Their `../../../` paths stay within the checkout. |

The declarations give 696 literal path-edge entries including optional, conditional and repeated edges, and every destination is a manifest in the pin. Thirty-eight top-level packages declare path edges. For example, `embassy-net-driver-channel` declares sibling `embassy-sync` plus Git `xarxa-driver`. `embassy-crypto-stub` declares sibling `embassy-crypto`, which declares Git `unitrait`. These are real package dependencies, distinct from workspace membership and from proof that the offline cache holds a full closure. Across the pin, 26 manifests directly declare 36 Git entries. STM32, nRF and RP PACs are among them. The overlay would also need compatible registry index and archive entries. Embassy CI restores and saves lockfiles outside the repository. [Channel manifest](https://github.com/embassy-rs/embassy/blob/41d7b34f69fa530d30439516dced774eedebcd02/embassy-net-driver-channel/Cargo.toml) · [CI lock cache](https://github.com/embassy-rs/embassy/blob/41d7b34f69fa530d30439516dced774eedebcd02/.github/ci/build.sh)

Three package name/version pairs occur under two different manifests each. For example, both `examples/stm32f0` and `examples/stm32f072` declare `embassy-stm32f0-examples` at `0.1.0`. The other pairs are `embassy-stm32h755cm7-examples` in `stm32h747cm7` and `stm32h755cm7`, and `embassy-stm32h755cm4-examples` in `stm32h755cm4` and `stm32wl55cm4`, both at `0.1.0`. Keep these candidates separate even if each is unambiguous in its own Cargo run. A merged table keyed only by SCIP package name and version would confuse them. [Example manifests](https://github.com/embassy-rs/embassy/tree/41d7b34f69fa530d30439516dced774eedebcd02/examples)

The effective Cargo target comes from the working directory's config chain. `examples/rp` chooses `thumbv6m-none-eabi` and enables `rp2040` on its HAL dependency. Its `blinky_ram` binary needs `blinky-ram`. `tests/rp` chooses `thumbv8m.main-none-eabihf` and lists separate `rp2040` and `rp235xb`-gated binaries. `examples/std` and `examples/wasm` have no captured `[build].target`. The latter is a `cdylib` whose Embassy build matrix explicitly requests `wasm32-unknown-unknown`. `[package.metadata.embassy].build` is consumed by `cargo embassy-devtool build`, so a declared matrix entry is evidence for a later explicit selection. The checkout's `rust-toolchain.toml` requests `1.100` and a list of target components. Actual tool and component availability must be checked on the pinned installation. [RP example](https://github.com/embassy-rs/embassy/tree/41d7b34f69fa530d30439516dced774eedebcd02/examples/rp) · [RP tests](https://github.com/embassy-rs/embassy/tree/41d7b34f69fa530d30439516dced774eedebcd02/tests/rp) · [Wasm manifest](https://github.com/embassy-rs/embassy/blob/41d7b34f69fa530d30439516dced774eedebcd02/examples/wasm/Cargo.toml) · [Build entry](https://github.com/embassy-rs/embassy/blob/41d7b34f69fa530d30439516dced774eedebcd02/ci.sh)

The largest HAL packages need more than a nested working directory. With default features, STM32 has `rt` and `build.rs` requires exactly one chip feature before it emits hardware cfg and generated code. nRF has `rt` and its library emits `compile_error!` with no chip selected. MCXA's build script rejects zero or multiple chip features. The same STM32 dependency built via the `stm32n6-flashboot` workspace gets a real chip selection, but its answers apply to that configuration, including its unified features, and its generated items still need graph symbols to join. `cargo metadata` can succeed for a configuration whose build fails. [STM32 build script](https://github.com/embassy-rs/embassy/blob/41d7b34f69fa530d30439516dced774eedebcd02/embassy-stm32/build.rs#L44-L64) · [nRF crate](https://github.com/embassy-rs/embassy/blob/41d7b34f69fa530d30439516dced774eedebcd02/embassy-nrf/src/lib.rs#L18-L64) · [MCXA build script](https://github.com/embassy-rs/embassy/blob/41d7b34f69fa530d30439516dced774eedebcd02/embassy-mcxa/build.rs#L15-L28) · [Flashboot workspace](https://github.com/embassy-rs/embassy/tree/41d7b34f69fa530d30439516dced774eedebcd02/examples/stm32n6-flashboot)

## First implementation and checks

- Keep the existing checkout-root behavior. For a rootless trusted checkout, accept one explicitly selected, clean, captured, checkout-relative `Cargo.toml`. Use a bounded first scope of a standalone host package with one effective Rust target and a verified default configuration. Start with a dependency-free case to admit the exact `cyw43-firmware` pin without treating a generated lock as captured evidence. Check that metadata identifies the selected directory as `workspace_root`, one member, the expected target source, and the resolved closure. Verify that the build for that configuration is usable and that the selected target root is in SCIP. A rejected, incomplete or mismatched selection emits source-only rows and a reason. Expand to a proven host library and a sibling-path fixture next. [D17](../../docs/decisions.md#d17-toolchain-backed-links-are-opt-in-per-project) · [D21](../../docs/decisions.md#d21-the-opt-in-rust-route-may-use-rust-analyzer)
- Separate checkout root, invocation directory and analyzer path base. Make one copy of the checkout with the captured overlays, then invoke Cargo and rust-analyzer from the selected directory inside it. Normalize SCIP paths into checkout coordinates once, with confinement and byte/snapshot checks. Bind every retained occurrence to the selected package, target and configuration. Keep sibling dependency definitions in checkout coordinates if the compiler proves their identity and it matches the captured graph. Withhold when a package key or proposed site ownership is ambiguous, when a document is duplicated with conflicting content or identity, or when the required captured definition is missing. A dependency's feature selection is part of the root's configuration. Do not publish answers for sites in dependency files as if the dependency ran independently.
- Use one candidate plan and key in the command preflight and the analyzer route. Include the selected manifest path and snapshot, the actual invocation-relative Cargo config chain, effective target and features, tool identity, and resolved closure inputs. Keep selection, target/owner and configuration with each offer and applied link, alongside `routeOff`. The current lockless key tracks archive names and git database entries. For lockless dependency-bearing candidates, also prove the registry selections and Git revisions in the effective closure and cover their cache inputs, or leave the candidate source-only. D24 version evidence must come from that candidate's captured workspace lockfile and the exact resolved identity. This pin can get no D24 Cargo versions from a lock. Preserve the strict join and source-only precedence. [Current key](../../src/graph/languages/rust/toolchain.ts#L385) · [Lock and provenance](../../src/graph/languages/rust/toolchain-route.ts#L230) · [D24](../../docs/decisions.md#d24-a-rust-library-answer-is-keyed-by-its-unit-and-declaring-path)
- Exercise the normal trusted index and sync paths with two independent nested packages and deliberately overlapping or colliding identities. Select one and check its valid upgrade, the untouched second package, a sibling declaration's checkout identity, and a withheld ambiguous or partial offer. For the first restricted scope, that sibling fixture should be declined until sibling support lands. Verify same-config warm reuse, then change the selection or a captured manifest/config while an index is in flight. The existing completion guard should prevent a mismatched snapshot from publishing. A changed key should publish current source-only rows as `stale` and withhold stale no-sync answers until there is a new current index. Re-index explicitly, then disable the route and compare source-only rows including link data. Keep candidate status and any accepted offers atomic with graph publication. A later multi-root design needs an explicit decision about D17's one-configuration contract and a rule for competing claims on the same site.

## Coverage opportunity

These source counts describe the cohorts that could supply sites. Nearest-manifest assignment is for sizing only. It does not prove which modules a build reads, and lines cannot be converted into missing links. The preserved exact-pin coverage record has repository totals, so this investigation establishes no per-cohort link numerator or expected uplift. Every incremental 1,000 verified Level 2 upgrades would add 0.194 percentage points on Embassy's fixed denominator. The absolute ceiling for the whole pin is 338,827 upgrades, before any of the eligibility or join gates.

| Cohort | Cargo manifests | Rust files | Rust lines | What could improve |
| --- | ---: | ---: | ---: | --- |
| Initial host binary control, included below | 1 | 1 | 43 | A useful end-to-end proof with a very small possible gain. `file.path().with_extension("bin")` gives a concrete receiver-chain site to compare against the existing source-only row. |
| Host library follow-up, included below | 1 | 6 | 1,246 | Some concrete call and associated-item sites may improve. Generic `Future::poll` dispatch remains outside the strict join. Optional registry dependencies still need offline resolution. |
| Nine top-level MCU HALs | 9 | 587 | 282,214 | The largest configuration-sensitive cohort by lines. A valid, explicitly selected board build can recover some active calls and paths. Basic default-host support leaves the STM32, nRF and MCXA cases above ineligible. One chip leaves other chip and peripheral branches untested. |
| Remaining top-level packages | 39 | 477 | 212,892 | Candidate host gains start with small utilities. Network, USB, time and executor code often needs sibling closure, Git caches, proc-macro or build outputs, or features. The ESP-Hosted package alone has 64,321 lines in two generated protocol files associated with its firmware variants, so its footprint is not a reasonable predictor of default-config gain. |
| Examples | 111 | 1,294 | 130,432 | 109 manifests see a captured build target, with some inherited from a workspace. A proved example can cover selected board-specific calls and imports. Cross targets, target-specific rustflags, gated bins and Embassy executor attributes constrain the usable sites. |
| Hardware tests and utilities | 9 | 147 | 21,507 | Six manifests have a captured target. Evolve these after the target model and required-feature handling. The three without target settings are small host-looking packages, with eligibility still to be checked. |
| Docs and boot fuzz | 7 | 9 | 382 | Small coverage opportunity. These exercise nested workspace settings and shared source ownership. |

The nine HALs here are `embassy-ambiq`, `embassy-imxrt`, `embassy-mcxa`, `embassy-microchip`, `embassy-mspm0`, `embassy-nrf`, `embassy-nxp`, `embassy-rp` and `embassy-stm32`. C-57 independently found real configuration-sensitive misses on this pin, including STM32 RCC and CAN paths and nRF chip modules. A later gain measurement should compare the same parsed sites in each selected candidate, report source-only, route, and `none-seen`-only coverage against the unchanged denominator, and audit any changes to existing definite targets before using the count. [C-57 audit](../../docs/changes/C-57.md#the-gains)

## Reproduction and observed limits

For the source census, extract the exact public pin outside the checkout and run the inventory against the unpacked archive. The script emits package and workspace declarations, dependency paths, config tables, matrix entries and source counts as JSON. It does not invoke Cargo.

```sh
study=$(mktemp -d)
pin=41d7b34f69fa530d30439516dced774eedebcd02
mkdir "$study/embassy"
curl -fsSL "https://codeload.github.com/embassy-rs/embassy/tar.gz/$pin" |
  tar -xz --strip-components=1 -C "$study/embassy"
python3 evidence/c-72/inventory.py "$study/embassy" > "$study/inventory.json"
```

The original dev-server connection timed out before the remote command ran. The follow-up used the pinned server and a separate scratch checkout. The host control runs metadata and, when the installed components allow, SCIP. The embedded probe runs metadata from the workspace directory and checks for the installed target component. Raw logs and indexes go under the dedicated dev scratch directory. [Probe](probe.sh)

```sh
pymtheg-dev --name c72-root-study -- bash evidence/c-72/probe.sh
# After inspecting the scratch output
pymtheg-dev --name c72-root-study --clean
```

## Pinned follow-up

The server used Rust 1.98.1, Cargo 1.98.1 and rust-analyzer 1.98.1.
`cyw43-firmware` resolved as one host workspace member with one binary
target, passed `cargo check --offline --locked` after metadata generated
its scratch lockfile, and produced a 9,465-byte SCIP file. The selected
STM32 flashboot workspace requested `thumbv8m.main-none-eabihf`. The
installed toolchain had no `libcore` for that target, and the initial
offline Cargo metadata probe lacked `cortex-m`.

The existing CLI on `b3a8909f` can measure isolated package roots. For each
mode a fresh copy retained the original sibling paths. Level 2 below counts
resolved checkout targets and named library symbols from each stored graph.

| Package | Rust links in each mode | Source-only Level 2 | Offline snapshot state | Offline Level 2 |
| --- | ---: | ---: | --- | ---: |
| `cyw43-firmware` | 47 | 24 | used | 41 |
| `embassy-futures` | 1,030 | 658 | used | 898 |
| `embassy-sync` | 10,667 | 6,409 | partial, missing `embedded-io-async` | 6,409 |
| `embassy-time` | 1,954 | 881 | partial, missing `arbitrary-int` | 881 |

The first two standalone scopes added 257 Level 2 links. A separate
`cargo fetch` in a disposable copy then prepared the missing host
dependencies. Lockfiles generated during preparation stayed in that copy.
Offline metadata validated the four dependency closures and the CLI
reported `used` in each of the original lockless package directories.

| Package | Rust links in each mode | Source-only Level 2 | Offline Level 2 after preparation |
| --- | ---: | ---: | ---: |
| `embassy-sync` | 10,667 | 6,409 | 9,245 |
| `embassy-time` | 1,954 | 881 | 1,258 |
| `embassy-net` | 4,728 | 1,748 | 2,168 |
| `embassy-usb` | 36,736 | 16,211 | 27,858 |

The six standalone scopes have 55,162 links. Their Level 2 count increased
from 25,931 to 41,468. The embedded workspace's separate dependency fetch
reached its 150-second wall limit, so the embedded result remains unresolved.
A whole-checkout route still needs a verified mapping from each candidate's
SCIP positions and package identities to the shared snapshot.
