# Private modules and glob lookup on Polars

The pinned `pola-rs/polars` checkout is
`3894d7fadefad72cb327d34f94a7fbcc106a8a28`. Its lazy frame module declares
private modules such as `anonymous_scan` and re-exports their public
members. Another module's glob can ask for the module name itself. The
resolver used to discard the hidden declaration and then search the
declaring scope's globs for a substitute.

Rust 1.98.1 rejects both a qualified reference to a private module
(E0603) and a lookup of the same name through the declaring scope's
glob (E0433). In the same fixture, a different public glob supplies
the name. The public glob also supplies it when the private declaration
has `#[cfg(any())]`. These controls use edition 2021.

A diagnostic reused the captured analysis input
`6c17579732bb48124bc499c197f4ca01c34c4a7fedc7d87af308ee32916ca28c`,
with Node 24.21.0 and a 4,496,293,888-byte heap limit. It counted the
first 150,000 uncached evaluations in the same post-export
`IntoPyObject` lookup.

| Count | Baseline | Private module rule |
| --- | ---: | ---: |
| Frame lookups of `anonymous_scan` | 28,691 | 1,140 |
| Frame lookups of `polars_core::prelude` | 14,584 | 1,049 |
| Private module checks that cut a lookup | — | 254 |

Most baseline frame repeats had one identical set of cfg predicates.
The candidate hits the diagnostic limit too. Its most repeated lookups
are for `polars_io::prelude` and `polars_ops::prelude` from Polars's
root prelude. The result supplies no end-to-end score.

## Combined with the extern-prelude rule

The follow-up adds the compiler-backed lexical `use` rule from
`a8219ab9` in the original Polars candidate. It uses the same captured
analysis request and default Node heap. The first observed
`IntoPyObject` lookup returns after 14,971 uncached evaluations.
Seven later entries return in six or seven evaluations. The
private-module rule alone had reached the 150,000 evaluation cap on
its first entry. At the three-million-evaluation cap the combined
candidate had reached 172,556 post-export lookup roots. The trace is
`88d17d82e3f48e4011b9114069463e04d9332fb4657c7a3c68c6c87ef38b2775`.
The ordinary full-pin replay is measured separately.
