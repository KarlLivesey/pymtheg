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
