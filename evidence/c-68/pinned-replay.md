# Verified Rust cache replay

PR #87 merged at `ee62a4f0`, with the same tree as its reviewed head
`b3a8909fc03e791ea43e804732f6e8d8b4dcc296`. The pinned server passed
3,933 package tests, 38 sweep tests and the format check. Two independent
reviewers cleared the head.

The pinned Node v24.21.0 run used build digest
`f6983f38325d474fd96f626d3b2c9c493a06aa35bc9d0468a8b366289b8d87ea`.
It prepared Cargo inputs separately and ran the toolchain route offline.
The seven finished comparisons below had the same Rust link denominator
as their source-only baseline. In each case the exported SQLite counts
agreed with the warm command and the warm command reported `used`.

| Pin | Rust links | Source-only Level 2 | Offline warm Level 2 | Of those, upgrades labelled `seen` |
| --- | ---: | ---: | ---: | ---: |
| ripgrep | 39,819 | 26,307 | 35,474 | 5,268 |
| Crossbeam | 34,081 | 19,165 | 28,067 | 7,299 |
| jj | 223,552 | 75,330 | 163,868 | 74,406 |
| Meilisearch | 243,760 | 96,616 | 157,723 | 53,370 |
| Nushell | 453,203 | 160,033 | 306,239 | 127,640 |
| Dioxus | 150,404 | 73,313 | 126,442 | 48,487 |
| Tauri | 88,113 | 42,587 | 68,759 | 24,413 |

All seven reported `cached: true` with counts identical to the cold
command. The sample has 1,232,932 Rust links. Level 2 increased from
493,351 (40.01%) to 886,572 (71.91%). The full-corpus comparison
remains pending.

The initial Dioxus run reported `partial` with 17 unfinished build
scripts. The pinned Fedora 44 server lacked the GTK, WebKitGTK,
fontconfig and D-Bus development packages. A separate replay downloaded
the signed Fedora RPM dependency sets for `pkgconfig(gtk+-3.0)`,
`pkgconfig(webkit2gtk-4.1)`, `pkgconfig(dbus-1)`,
`pkgconfig(fontconfig)` and `pkgconfig(xkbcommon)`. After checking
signatures, it extracted the x86_64 and noarch development files into
scratch. A `pkg-config` wrapper on `PATH` supplied those headers and
libraries using `PKG_CONFIG_SYSROOT_DIR` and `PKG_CONFIG_LIBDIR`.
The pinned host supplied OpenSSL 3.5.9. With these dependencies Dioxus
reported `used` cold and warm with no unfinished build scripts. Tauri
also went from `partial` with 16 unfinished scripts to `used` in both
passes with the same preparation.

The same scratch SDK supplied FreeType and fontconfig on the exact
Alacritty pin `aa5d942f46c40184a3f214830ff5f7989f4733a1`. The earlier
prefetched run was partial. The offline cold and warm runs on `b3a8909f`
both reported `used`. Warm reused the cache and the SQLite export
reported 23,842 of 31,393 links at Level 2 (75.95%), up from 15,477
(49.30%) source-only. The report records one disagreement. The
source-only definite answer is preserved by the route.

For jj, a replay of the production join over the verified cached SCIP
bytes reproduced the recorded 33,100 local bindings. Matching its
per-link explanation to the published SQLite rows found 24,872 unresolved
or ambiguous local bindings. Of these, 22,318 are value references,
2,457 are calls and 97 are type references. Another 7,697 open links
name a trait declaration. The current join withholds both groups.
A local binding on a call site identifies the value being called, while
a trait declaration identifies a dispatch interface. Neither gives a
concrete implementation on its own.

A diagnostic join on five cached runs counted open value and type
references whose SCIP local identity has one definition in the same
document with matching written text. It found 84,254 such references.
Calls through local values were counted separately.

| Pin | Open value or type references with a unique matching written definition |
| --- | ---: |
| ripgrep | 705 |
| Crossbeam | 242 |
| jj | 20,504 |
| Meilisearch | 17,303 |
| Nushell | 45,500 |

The probe verified each cached SCIP digest and reconciled its local
binding counts to the production join. A stricter pass required the
stored parse result to contain a `localBinding` or `typeParameter` fact
whose name and full declaration range matched the unique SCIP definition.
It also required that the fact's existing graph owner contain that
declaration. [Anchor audit](local-anchor-audit.mjs)

| Pin | Exact captured anchors |
| --- | ---: |
| ripgrep | 448 |
| Crossbeam | 171 |
| jj | 20,127 |
| Meilisearch | 16,310 |
| Nushell | 43,604 |
| Total | 80,660 |

Of the 80,660 exact matches, 88 are type parameters. These are eligible
inputs for a narrower implementation experiment. The counts precede
the production route's checks on opaque expansion, source-only precedence
and candidate sets, so they leave the replay scores intact.

## Earlier 40-pin prefetched replay

The separate all-pin run used `33c88ae8` with prefetched Cargo inputs and
the 60-minute allowance per pin. It finished 33 attempts. Of those, 24
exported warm toolchain answers, six were partial, two were unavailable
and one was stale. Seven attempts reached their wall limit. Every one of
the 40 attempts and its outcome is retained. [Per-pin record](prefetched-replay.json)

On the 24 `used` pins the matched source-only figure is 688,775 of
1,731,604 links (39.78%). Offline Rust yields 1,223,397 (70.65%). The
comparison with source-only fallbacks covers 35 pins with scored graphs,
giving 1,834,528 of 3,457,705 links (53.06%), against 37.59% source-only.
The five remaining pins have no scored graph in this comparison.

Of the open links on the 24 warm `used` graphs, 188,678 first report
`opaque-item-may-shadow-name` and 165,974 first report
`receiver-type-unverified`. The seven replays above use the later
`b3a8909f` build and include separate native preparation for Dioxus and
Tauri. An integrated rerun is still required for the acceptance score.

On the fixed Wasmer pin, `cargo metadata --offline --locked --no-deps`
traced the analyzer's missing-file error to `lib/napi/Cargo.toml`, a path
dependency of the CLI. `lib/napi` is an unpopulated Git submodule in the
sweep checkout. This attempt supplies the source-only fallback under the
existing sweep inputs.

A separate diagnostic copy fetched the `lib/napi` Git link at its recorded
commit `2dc61a15c253395f38862342d0688b71ac101d15`. The same manifest-only
Cargo command then succeeded and reported 36 workspace members. This
isolates the first missing manifest. After fetching the locked host Cargo
dependencies separately, offline host metadata resolved 738 packages and
the same 36 members. The diagnostic has no graph score.

A follow-up copied the pinned Wasmer checkout on the dev server and
populated only `lib/napi` at its recorded Git link. The parent and child
commits were verified and both tracked worktrees were clean. The child
has 23 tracked Rust files. A separate Cargo home received locked host
dependencies during preparation. Offline metadata verified 36 workspace
members and 738 packages before indexing.

On build `7656e3c7`, the prepared tree's source-only indexes finished
at the default heap in 505.23 s cold and 1.48 s warm, with no failed
files and all 1,267 graph files unchanged on warm. The coverage exporter
found 118,268 of 329,827 Rust links at Level 2. This is a diagnostic on
the hydrated Git link. The frozen sweep fetched no submodules and had
308,561 Wasmer Rust links. Use the same prepared source inventory in
both modes for the diagnostic comparison.

The prepared checkout's cold Rust route returned `partial` with 153
causes and published zero toolchain upgrades. A separate locked,
offline, all-targets Cargo check exited 101 before compilation. Its
resolved dependencies include `libwild`, `linker-layout`,
`linker-trace` and `linker-utils` at `0.11.0`, which require Rust
1.99.0. `virtual-fs` and `virtual-mio` at `0.706.0-rc.1` likewise
require Rust 1.99. The pinned dev-server Rust compiler is 1.98.1.
Successful dependency preparation alone does not qualify this pin
for a verified offline score on that compiler.

The unchanged warm index remained partial with the same 153 causes.
It reused all 1,267 files and published zero toolchain upgrades. The
331,624 link sites in the prepared source-only and offline graphs have
identical outcomes, reasons and target identities.

Mountpoint for Amazon S3's partial route also reached an unpopulated
Git submodule. `mountpoint-s3-fs/Cargo.toml` names `s3-mock-server` as
a path dependency under `third_party/aws-s3-transfer-manager-rs`. The
prefetch failed before it could supply that manifest. The attempt kept
the fixed sweep checkout and fell back to source-only.

A separate Mountpoint diagnostic populated all 12 recorded Git links on
the exact parent pin. The transfer manager Git link restored full locked
offline metadata, which reported 5 workspace members and 491 packages.
Cargo then needed the 11 native CRT Git links and FUSE 2 development
files. The diagnostic verified the Fedora 44 FUSE RPM signatures, extracted
the x86_64 packages into scratch and put a scoped `pkg-config` wrapper
on `PATH`. The pinned compiler passed the locked offline workspace check
with all targets. The parent and child tracked checkouts were clean.

On build `ea70f785`, both hydrated graph modes finished cold and warm
at the default heap with 948 files and zero failures. The trusted route
reported `used` in both phases and warm reused the verified SCIP cache.
On the same 270,846 Rust links, Level 2 increased from 114,696 to
139,580. The target audit preserved all 114,696 source-only definite
targets. Projecting only links written in parent-tracked paths gives
38,665 and 60,583 Level 2 links out of 94,037. The frozen unhydrated
attempt has 94,030 Rust links, so both hydrated comparisons remain
separate from the fixed sweep. [Diagnostic receipt](mountpoint-hydrated.json)

A diagnostic using the core indexer's existing directory exclusions
kept the prepared Git links available to Cargo while omitting their
directories from graph capture. It compared an unhydrated source-only
store with a hydrated source-only store under the exclusions. All
stored rows matched, including the same 361 files, 9 contexts and
94,030 Rust links. The prepared trusted offline index used that same
scope and scored 60,568 Level 2 links, up from 38,622. It preserved all
38,622 source-only definite targets. Both repeated indexes left all
361 files unchanged and kept identical graph rows. The trusted repeat
reused SCIP, whose hash matched the cache receipt. This used the
indexer API because the sweep CLI does not supply the exclusions.
[Compiler-only inputs diagnostic](mountpoint-hydrated.json)

On the Fish pin, the route reported that two extraction proc macros were
missing. The pinned server's offline, locked Cargo workspace check with
default features, all targets and `x86_64-unknown-linux-gnu` passed. It
emitted only `.rmeta` files for `fish_fluent_extraction` and
`fish_gettext_extraction`. The default reverse Cargo dependency trees
contained only the macro packages themselves. In the all-features diagnostic
both reverse trees included Fish. This distinguishes a metadata-only
workspace member from a macro a selected consumer would need to load.
The recorded Fish attempt remains partial.

A separate pinned ripgrep replay on `b3a8909f` compared the 38,546
parsed Rust link rows after the cold and cached warm indexes. Sixteen
references written as `None` were `rust-std` library links in both passes.
They changed from unit `core` to `std`, retaining the symbol
`option::Option::None`. The cold rows carried a toolchain library offer
and the warm rows did not. The transition leaves the Level 2 count
unchanged and also appears in C-77's baseline replay.

## Vector native preparation

On pin `62db166791160b8fc567e127fc2bd4de55cfe665`, the earlier attempt
listed 17 unfinished build scripts. A locked host Cargo check for the
proto packages in a scratch copy confirmed missing `protoc` and Perl
modules required by the vendored OpenSSL build. The checkout's setup
script pins `protoc` 21.12. The Linux x86-64 archive was fetched from the
official release and verified against SHA-256
`3a4c1e5f2516c639d3079b1586e703fc7bcfa2136d58bda24d1d54f949c315e8`.
Signed Fedora 44 Perl packages were extracted into scratch. `perl` and
`make` wrappers supplied their library paths through the route's existing
`PATH`. The locked proto-package check then exited 0.

The full Vector replay on `b3a8909f` used the same prepared `PATH` and a
prefetched Cargo cache. Both indexes reported `used`, and warm reported
`cached: true`. Each exited 2 with two Rust and two TypeScript failed
files. The warm export counted **248,073 of 420,367 Rust links at Level 2
(59.01%)**, up from **115,870 (27.56%)** source-only. It credited 121,859
links labelled `seen`. The route reported 40,474 checkout upgrades,
31,949 confirmations and three disagreements. Cold took 1,738 s and
warm took 313 s as observed on the pinned server.

Substituting the prepared Dioxus, Tauri, Alacritty and Vector results
into the earlier prefetched comparison adds 219,869 Level 2 targets.
The resulting paired figure is 2,054,397 of 3,457,705 links (59.42%)
across the same 35 scored pins. This calculation uses the two recorded
builds. The integrated Rust cohort is still pending.

## Nushell replay with C-77 and C-80

The earlier functional preview `21baf871` finished the exact Nushell pin
with the prepared Cargo inputs at the default Node heap. Both Rust
toolchain passes reported `used`. Both graph commands exited 2 and
reported the same two failed Rust files, which the grammar rejects at
numbered fields in test fixtures. The warm index reported all 2,016
files unchanged.

| Run | Level 2 Rust links | Score |
| --- | ---: | ---: |
| Earlier source-only graph | 160,033 / 453,203 | 35.31% |
| Earlier warm toolchain graph | 306,239 / 453,203 | 67.57% |
| Preview warm toolchain graph | 341,834 / 453,203 | 75.43% |

The preview has 162,040 Level 2 links labelled `seen` and no D20 library
module credits. A read-only query of warm `graph_links` grouped the
stored `data.toolchainOutcome` and resolution. The opaque-expansion
gate withheld 51,356 checkout offers, of which 45,931 remained open
and 5,425 already resolved. It also withheld 24,848 library offers,
of which 24,805 remained open and 43 already named a library target.
The replay took 1,476 s cold and
508 s warm. Substituting this one pin into the four native replays and
earlier paired cohort gives 2,089,992 of 3,457,705 links (60.44%) across 35
scored pins. This comparison still combines builds and precedes C-81.
[Sanitized receipt](nushell-c77-c80.json)

## Three Rust replays on integrated main

The `04fd3912` tree reran jj, Meilisearch and Nushell with prepared
Cargo inputs and the trusted offline route. The export matched each
warm CLI count, and all three reported `used` cold and
`cached: true` warm. Nushell retained its two Rust parse failures.
[Integrated receipt](integrated-heavy.json)

| Pin | Stored Rust links | Earlier warm Level 2 | Integrated warm Level 2 |
| --- | ---: | ---: | ---: |
| jj | 223,552 | 163,868 | 180,851 (80.90%) |
| Meilisearch | 243,760 | 157,723 | 169,909 (69.70%) |
| Nushell | 453,203 | 306,239 | 341,834 (75.43%) |

The Nushell numerator matches the earlier C-77 and C-80 preview.
Substituting all three into the Fish and native-replay comparison
gives 2,163,383 of 3,457,705 links (62.57%) across 35 scored pins.
The cohort result combines builds. The three rows in this table use
one integrated build and preserve their individual denominators.
