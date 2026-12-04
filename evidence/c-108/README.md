# Wasmer's locked offline build on Rust 1.100.1

The fixed Wasmer pin is `b18eb1c480f313708b1b3b350d8cb81e71242993`.
The previous prepared checkout restored its `lib/napi` Git link and
passed offline Cargo metadata, then stopped at the Rust 1.99 compiler
requirement on the sweep's pinned Rust 1.98.1 toolchain.
[Prior Wasmer result](../c-68/pinned-replay.md)

This probe uses a fresh dev-server copy and the separately installed
x86-64 Linux Rust 1.100.1 binaries. The compiler commit is
`20ddd01716a87c0fcf06ae4752d85a4abc15bcdf` and the Cargo commit is
`3acc79c0c841844675bc53a605922dbfc441e750`. The results below measure
Cargo compilation on that host.

The parent tree records `lib/napi` as Git link
`2dc61a15c253395f38862342d0688b71ac101d15`. The probe checks out that
exact child from the parent's `.gitmodules` URL, checks both tracked
trees and verifies the root lockfile's SHA-256
`905c4e50fb485c866dcecb7ec4759008bdd0073ad7f8c43ba7b36d383a4c46e7`.
The separate locked fetch succeeded. Subsequent locked offline metadata
resolved **36 workspace members and 738 packages** for the host target.

The first all-targets check got through the earlier compiler-version
gate and reached the `wasmer-workspace` build script. It exited 101
because `tests/wast/spec/proposals/wide-arithmetic` was missing. The parent
records `tests/wast/spec` at `67c8b9dc32c47d61c05a1681df349d01c85fa8ff`.
The probe verified that child and both the `wide-arithmetic` and
`threads` proposal directories before repeating the check.

The second check got past the spectest generator and exited 101 in
`wasmer-napi`. Its build script attempted to download the pinned V8
11.9.7 archive. The network namespace refused the connection. For the
next check, preparation fetched the release's x86-64 Linux archive
and verified its publisher-reported SHA-256
`54e19938a034ee77888b10cf27704b19e317dfbfe8f68d7a5f8ad8968fe731ba`.
Only the owned Cargo output cache received the archive's headers and
`libv8.a`. [Wasmer's V8 release](https://github.com/wasmerio/v8-custom-builds/releases/tag/11.9.7)

The V8-prepared check advanced to `llvm-sys` 231.0.3 and exited 101.
It could find neither system LLVM 23.1 nor `LLVM_SYS_231_PREFIX`.
LLVM publishes a Linux x86-64 23.1.5 bundle with SHA-256
`c3107384835f788768f614db610e87fba7077f125ca950eb02a78bab0a308065`.
[LLVM release](https://github.com/llvm/llvm-project/releases/tag/llvmorg-23.1.5)

The downloaded bundle passed its digest check and `llvm-config --version`
reported 23.1.5. The check using that prefix exited 101 because
`llvm-config --system-libs` reported an absolute `libzstd.a` path from
the build machine. For the next attempt, a scratch adapter rewrites
that exact result to the host's Zstandard 1.6.0 and libxml2 2.12.10
libraries and passes all other queries to the original `llvm-config`.
The adapter phase verifies the host library hashes. A C probe linked
the LLVM Core archive and both host libraries and executed inside the
network namespace before the Wasmer check started.

With that adapter, the build advanced to `wasmer-c-api`. Its C binding
generator ran Cargo metadata for other platforms and reported a missing
locked `android_system_properties` 0.1.6 archive. The next preparation
fetches the full lockfile's dependencies for that metadata request,
while the check continues to select `x86_64-unknown-linux-gnu`.

With the full cache, the default whole-workspace check reaches the
`wasmer-bin-fuzz` equivalence binary and exits 101. The package declares
no default feature. Other fuzz binaries have Cargo `required-features`
entries. The `equivalence` binary has no such entry, so Cargo schedules
it and its source rejects the build unless `cranelift`, `llvm` or
`singlepass` is enabled. Cargo metadata lists the root package as the
only default workspace member.
[Fuzzer manifest](https://github.com/wasmerio/wasmer/blob/b18eb1c480f313708b1b3b350d8cb81e71242993/fuzz/Cargo.toml) · [Equivalence source](https://github.com/wasmerio/wasmer/blob/b18eb1c480f313708b1b3b350d8cb81e71242993/fuzz/fuzz_targets/equivalence.rs#L6)

The fuzzer denies unused variables and reads each backend result only
inside a pairwise comparison. With both Cranelift and Singlepass it
compiled far enough for two WASIX tests to report missing files. The
parent's `wasmer-test-files` Git link at
`971a7c43b49f9aac53628f833e4b6db0c8d006c4` supplied the exact
`envvar.wasm` and `stdin-hello.wasm` files.

| Locked, offline host check | Cargo result |
| --- | --- |
| Default root package, all targets | Exit 0 |
| Default whole workspace, all targets | Exit 101 at `equivalence` because no backend feature is active |
| Whole workspace, all targets, `wasmer-bin-fuzz/cranelift` | Exit 101 because the result of the only active backend is unused |
| Whole workspace, all targets, Cranelift and Singlepass, with all three Git links prepared | Exit 0 |

The checks reused dependencies built by the earlier attempts. The
completed commands verified the parent, child checkouts and lockfile
after Cargo exited. For a graph replay, any backend selection and the
prepared native and compiler inputs would need to appear in the route's
configuration, provenance and invalidation evidence.

Locked offline metadata gave both whole-workspace configurations the
same 36 members and 738 resolved packages. The only feature changes in
that metadata were on `wasmer-bin-fuzz`. The alternate adds `cranelift`,
`singlepass` and their two optional compiler features.

`lib/napi` contributes 23 tracked Rust files. `tests/wast/spec` and
`wasmer-test-files` contribute zero Rust files. A graph replay needs the
C-103 compiler-copy boundary to retain the original checkout graph while
providing these inputs to the compiler. [Compiler-copy proof boundary](../../docs/build-plan.md)

The Rust distribution manifest dated 2026-11-27 publishes both
rust-analyzer and rust-src for the 1.100.1 toolchain. The probe downloaded
and checked both component archives against the manifest. The staged
analyzer reports `1.100.1 (20ddd01 2026-11-25)` when it loads the matching
Rust shared libraries. The standard-library source tree is present.
[Rust release manifest](https://static.rust-lang.org/dist/channel-rust-1.100.1.toml)

| Component | Verified SHA-256 |
| --- | --- |
| `rust-analyzer-preview` | `ccabb1ce7b77e7522f8ff857182630d3c2a459405b31a01dcb2541e8042d41b5` |
| `rust-src` | `7fa2b6310c255785f6567c5745b38a7c75070703f777d0c8c53a867019b31128` |

Run these stages on the dev server with a fresh scratch directory.
The check keeps its cache, build outputs and logs in scratch and runs
in a network namespace with networking disabled. The first six checks
are expected to exit 101 at the barriers documented above.

```sh
probe="$PYM_SCRATCH/wasmer-compiler-replay"
bash evidence/c-108/reproduce.sh prepare "$probe"
bash evidence/c-108/reproduce.sh check "$probe"
bash evidence/c-108/reproduce.sh prepare-spec "$probe"
bash evidence/c-108/reproduce.sh check-spec "$probe"
bash evidence/c-108/reproduce.sh prepare-v8 "$probe"
bash evidence/c-108/reproduce.sh check-v8 "$probe"
bash evidence/c-108/reproduce.sh prepare-llvm "$probe"
bash evidence/c-108/reproduce.sh check-llvm "$probe"
bash evidence/c-108/reproduce.sh prepare-host-llvm "$probe"
bash evidence/c-108/reproduce.sh check-host-llvm "$probe"
bash evidence/c-108/reproduce.sh prepare-all-targets "$probe"
bash evidence/c-108/reproduce.sh check-all-targets "$probe"
bash evidence/c-108/reproduce.sh check-default-member "$probe"
bash evidence/c-108/reproduce.sh check-backend "$probe"
bash evidence/c-108/reproduce.sh check-backend-pair "$probe"
bash evidence/c-108/reproduce.sh prepare-test-files "$probe"
bash evidence/c-108/reproduce.sh check-backend-pair-all-inputs "$probe"
bash evidence/c-108/reproduce.sh check-default-prepared "$probe"
```

[Reproduction script](reproduce.sh)

## Offline rust-analyzer experiment

Two independent analyzer processes used the prepared checkout, the same
Cargo cache, Rust 1.100.1, and the explicit Cranelift and Singlepass
features. Both included host all-targets, default features, test `cfg`,
build scripts, and proc-macro loading. A tracing Cargo wrapper passed
the command arguments through and recorded them in scratch. Both processes
ran in network namespaces. The repeated run observed two metadata calls
with both features and a build-script Cargo check with both features.
All four metadata calls and the check exited zero on that run.

Both analyzer processes produced the same **65,885,888-byte** SCIP index
with SHA-256 `de7a10d6f698bb96427085098bf9260b042084b92092fab9144f314e594c3013`.
There were 1,097 documents and 625,499 occurrences. Of 1,209 parent-tracked
Rust files, 1,081 appear in the artifact. Another 16 documents come from
the prepared NAPI child. All 32 required workspace library and proc-macro
roots appear. The parent, three children and lockfile remained clean.
[Analyzer reproduction](probe-analyzer.sh) · [Document audit](audit-analyzer.mjs)

The production Rust route runs a separate `rust-analyzer diagnostics`
command to detect failed expansions. In this analyzer release that command
constructs default Cargo settings, while `scip` reads `--config-path`.
A small workspace with a feature-controlled declaration and a default-only
`compile_error!` reproduced the difference on the same Rust tools. SCIP
passed `--features observed`, produced an index and exited zero. Diagnostics
omitted the feature from metadata and its check, reported the default-only
macro error and exited one. A selected-feature graph route still needs
diagnostics for the same configuration and the fixed compiler-copy scope.
[Diagnostics implementation](https://github.com/rust-lang/rust/blob/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/src/tools/rust-analyzer/crates/rust-analyzer/src/cli/diagnostics.rs#L25) · [SCIP configuration](https://github.com/rust-lang/rust/blob/20ddd01716a87c0fcf06ae4752d85a4abc15bcdf/src/tools/rust-analyzer/crates/rust-analyzer/src/cli/scip.rs#L39)

### Configured diagnostics over the SCIP documents

The analyzer's LSP interface accepts feature settings at initialization.
The probe waits for the workspace to report quiescence, then requests
diagnostics for each closed SCIP document. It distinguishes a real
analyzer report from an empty reply for a file outside the loaded project.
Three controls returned the expected default-only `compile_error!`, no
marker with the feature enabled, and the deliberate panic from an enabled
proc macro. Each returned a real report for the requested file.

On Wasmer, three checkout metadata calls and two Cargo checks carried both
selected features. Each call succeeded. All 1,097 requested SCIP documents
returned real diagnostic reports. Those reports contain 457 inactive-code
notices, four other macro errors and three `E0308` diagnostics. The
proc-macro failure predicate found zero expansion failures. The four
other macro errors include a missing generated V8 bindings file and three
feature-conflict errors. Their presence despite successful Cargo checks
leaves per-crate analyzer and compiler configuration equivalence open.
The selected all-targets Cargo artifact messages show two feature sets
for `wasmer` and one for `wasmer-wasix`. Both `wasmer` sets use
`sys-default`, and neither enables V8. The `wasmer-wasix` set enables
`sys` and excludes `js`. The analyzer still reports V8 and conflicting
backend branches at the corresponding source sites.
The probe covers the SCIP documents, so a later route must also establish
that it covers every file requiring the expansion safeguard.
[Configured scan](probe-configured-diagnostics.sh) · [LSP client](configured-diagnostics.mjs)
