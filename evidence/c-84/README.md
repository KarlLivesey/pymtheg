# C-84: receiver evidence after a successful compiler route

Evidence only, based on main `e9747455`. No product source, score, pin or
production gate changes. C-81 PR 96 was checked before this work and again
before finishing: no review comments, unresolved threads or failing checks
were recorded.

The completed Nushell preview is exact pin
`5e19fc357da07eb56dfe4d9ee6b361d62b24d19d`, build `21baf871`, release digest
`83d5fcaf5b0926946f96d94e4f6c409a70db6b82f8eaa0583adc0362cc310509`.
The additional caches are the recent C-81 ripgrep pin
`178cc027e283fd965cb72d0a7395b219eada170c` and the completed Jujutsu pin
`52ecf893e3f1a71b515ad50e4d8276a454357241`. All three compiler routes were
`used`, and their verified receipts have empty partial lists. Nushell still
has its two original Rust parse failures; their paths and diagnostics remain
in `nushell.json`. Ripgrep and Jujutsu have no failed files in these graphs.

| Raw SCIP artifact | SHA-256 |
| --- | --- |
| Nushell | `f5bf7e6da15bc100199c21fa4eca58511921d7e9c7477a7d220364bf507dd030` |
| Ripgrep | `0a39e0303dc2d3a33edb7af8123e00175502663b0a17cb68ff602259160eb741` |
| Jujutsu | `003854d76eaca9c6aecd9eca85e23a723694cfb25ba2c82f11a9c2505f015d79` |
| Final controlled fixture | `cedee0b82f62ebe783f3d212b7b76e0c478fe540783cd21f8523976fcdf734a4` |

Each corpus JSON also records its receipt, copied database and captured
source snapshot digests. Original inputs were read or copied, never changed.
Full raw SCIP, receipts, source trees, graph databases and per-site audit
rows remain in the diagnosis's server scratch, outside Git. Both versions
of the controlled input and their raw compiler artifacts are retained there.
No machine-specific input paths are published.

The audit selects stored unresolved calls whose first uncertainty token is
exactly `receiver-type-unverified`. It uses the production `nameSite`, SCIP
reader and `joinScip`, including definition matching and the real join
reason for every selected site. All captured symbols and texts remain
available to the join; only the unrelated links are omitted. Symbol IDs
use the stored project identity. This changes no call-join decision.
The production join source is identical in the Nushell preview, main and
C-81 (Git blob `781bdfe56c5ffbdb5730f54a4abfffe5e1b8791b`). The older
Jujutsu input is a supplemental cache: C-77's local-binding branch adds no
answers to calls. Every output below reconciles against that cache's own
stored analysis and publication, rather than comparing coverage across
builds.

| Join or owner category | Nushell | Ripgrep | Jujutsu |
| --- | ---: | ---: | ---: |
| First receiver blocker, total | 48,652 | 1,604 | 22,428 |
| Checkout definition joined, opaque gate | 16,581 | 106 | 3,867 |
| Library key joined, opaque gate | 7,825 | 75 | 1,821 |
| Trait method declaration / dispatch | 9,110 | 588 | 7,580 |
| Unproven trait-impl owner | 8,020 | 265 | 1,976 |
| Inherent slice owner | 3,936 | 381 | 1,618 |
| Inherent array owner | 39 | 0 | 50 |
| Inherent trait-object owner | 88 | 1 | 26 |
| Qualified inherent owner | 0 | 0 | 450 |
| Inherent raw-pointer owner | 0 | 1 | 0 |
| Checkout package, no captured definition | 1,095 | 97 | 4,909 |
| No occurrence at the exact name span | 1,428 | 72 | 50 |
| Source file absent from SCIP | 530 | 18 | 81 |

There are zero missing name sites, ambiguous symbols at an exact site, or
definition collisions in these selected calls. Missing occurrences and
unindexed files are absent compiler evidence, not a target that can be
recovered by guessing a method name. The checkout-without-definition
category includes generated implementations such as derived `Clone`.

Every currently joinable concrete checkout or library answer in these open
calls is explicitly withheld by `withheld:opaque-expansion` or
`library:withheld:opaque-expansion`. Its analyzed and published records
agree. No such answer disappeared at publication. Those 24,406 / 181 /
5,688 cases belong to the separate opaque-expansion chunk, C-83.

A distinct gap is the library owner normalizer. `libraryPath` accepts simple
nominal self forms but rejects `[T]`, `[T; N]`, `dyn Any + 'static`, qualified
paths and pointer forms under the shared `unapplied:library-blanket` label.
The split above keeps actual bare trait-impl ambiguity separate from these
inherent forms. Inherent slices alone account for 3,463 / 379 / 1,488 calls
outside the stored opaque and complete conditional-target-set gates. These
are shape counts, not accepted upgrades or projected coverage: all existing
analysis, source precedence and publication gates still have to apply.

The pinned-tool controls in `controls-results.json` and `proof.json` compile
with Cargo, run the actual compiler route cold and cached warm, then inspect
its raw SCIP through the production join. They establish:

- `&[u8]` and `&[T]` calls to `iter` and `len` name the same unique inherent
  `slice/impl#[[T]]` declaration. `get` has the same rejected owner shape.
  The current join emits no library key solely because normalization
  rejects that structural owner. The pinned standard-library source has
  `impl<T> [T]`; its source digest is recorded.
- Concrete and generic arrays likewise name one inherent `[T; N]::map`
  declaration. `dyn Any` calls to `is` and `downcast_ref` name inherent impl
  methods, not trait-method dispatch declarations.
- Generic and `dyn` calls through `HasLen` or an external `Probe` name the
  trait declaration and remain excluded. The compiler does not prove an
  implementation target at those sites.
- A real nominal `Thing` implementation and a blanket implementation with a
  generic parameter also named `Thing` produce identical bare trait-impl
  owner descriptor shapes. Both remain withheld. A same-named type, or
  capitalization, cannot replace the existing generic-owner guard.
- The existing `Vec<T>::capacity` and `Bag<T>` trait-impl constructor
  positives publish compiler library targets. A source-proven `str::len`
  target keeps precedence over the route's differently normalized key.
- The actual pinned `rustc` rejects `impl<T> T` with E0118. An inherent slice
  constructor is therefore a different category from a bare blanket
  parameter; treating every rejected owner as the same kind of uncertainty
  obscures that distinction.

A safe follow-up boundary is library owner normalization for a precisely
specified inherent structural owner, starting with slices. It needs an
explicit canonical primitive-owner spelling under D24, then full
cold/warm/route-off and definite-target audits. Inherent trait-object and
array methods are separate confirmed shapes. Qualified owners such as
`crate::Repository` need additional canonical path/alias evidence; the
450 Jujutsu cases are not credited here. Keep bare trait-impl guards,
trait-dispatch exclusions, source-only precedence, conditional target sets
and opaque-expansion decisions intact. There is no evidence here for a
name-based receiver guess or a blanket relaxation of the library gate.

Reproduction scripts take only external scratch arguments. `audit.mjs`
reconciles one copied corpus; `classify.mjs` splits rejected owner forms;
`controls.mjs` builds and indexes the real-tool fixture; `proof.mjs` asserts
its positive and negative results; `export.mjs` emits only bounded public
records. All heavy work ran on the pinned server at the default heap. Core
compilation passed. The final fixture passed Cargo checking and ten
assertion groups, with a cached warm compiler route and an empty partial
list. No corpus was reinstalled or repinned, and no graph scores were
changed.
