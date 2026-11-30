# Verified Rust cache replay

PR #87 merged at `ee62a4f0`, with the same tree as its reviewed head
`b3a8909fc03e791ea43e804732f6e8d8b4dcc296`. The pinned server passed
3,933 package tests, 38 sweep tests and the format check. Two independent
reviewers cleared the head.

The pinned Node v24.21.0 run used build digest
`f6983f38325d474fd96f626d3b2c9c493a06aa35bc9d0468a8b366289b8d87ea`.
It prepared Cargo inputs separately and ran the toolchain route offline.
The six finished comparisons below had the same Rust link denominator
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

All six reported `cached: true` with counts identical to the cold
command. The sample has 1,144,819 Rust links. Level 2 increased from
450,764 (39.37%) to 817,813 (71.44%). The full-corpus comparison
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
The pinned host supplied OpenSSL 3.5.9. The resulting offline route
reported `used` cold and warm with no unfinished build scripts.

For jj, a replay of the production join over the verified cached SCIP
bytes reproduced the recorded 33,100 local bindings. Matching its
per-link explanation to the published SQLite rows found 24,872 unresolved
or ambiguous local bindings. Of these, 22,318 are value references,
2,457 are calls and 97 are type references. Another 7,697 open links
name a trait declaration. The current join withholds both groups.
A local binding on a call site identifies the value being called, while
a trait declaration identifies a dispatch interface. Neither gives a
concrete implementation on its own.
