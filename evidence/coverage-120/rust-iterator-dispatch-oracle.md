# Rust iterator dispatch in trusted coverage

The integrated Arrow and Bevy stores at release
`cf6f4774ca838e3b03cbe360981d2ca3847a818067e465a1c35f685f4e2725c4`
both report `used` in the warm run. This diagnostic counts unresolved
or ambiguous Rust calls in the completed stores.

| Exact pin | Unresolved or ambiguous calls | Receiver unverified without a retained toolchain decision |
| --- | ---: | ---: |
| Arrow `5e2595eac90f715c07ea602e46b1ae21b40b8891` | 90,796 | 28,765 |
| Bevy `ce95f3ce555058954f0f2c031ab3fbe117971010` | 47,390 | 23,613 |

Both groups contain written range calls such as `(0..len).map`. The counts
include other receivers and several causes of missing offers. They measure
the diagnosed groups and give no estimate of how many calls a range proof
would recover.

## Compiler control

Rustc and rust-analyzer 1.98.1 ran with the stock compiler, offline, with
all targets and `cfg(test)`. The fixture passed `cargo check`. Exact SCIP
name spans gave the following identifiers, abbreviated after the package.

| Receiver and call | SCIP descriptor |
| --- | --- |
| A literal range calls `map`, then the result calls `collect` | `Iterator#map().`, `Iterator#collect().` |
| A generic `I: Iterator<Item = usize>` calls the same methods | The same two core trait descriptors |
| A concrete type overrides `Iterator::collect` | The fixture's `impl#[Override][Iterator]collect().` |
| A concrete type overrides `Iterator::map` | The fixture's `impl#[Override][Iterator]map().` |

The range and generic sites have the same SCIP identity for each method.
The generic receiver can select the override. Recovering the range cases
therefore requires separate receiver and selected-body evidence. The
existing trait-declaration guard stays in effect and this probe adds no
coverage credit.
