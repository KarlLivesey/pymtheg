# Bucket 10: locals beside statement macros

Rank-rust-2 bucket 10 is a local variable or parameter reference that is
not proved: 34,896 links on main `ad81b4d5`, all
`lexical-binding-unverified`.

| Shape (store data) | Links |
| --- | ---: |
| No binding fact; the parser found no provable binding (mostly after an unknown statement macro in an enclosing block) | 19,383 values and calls, 5,590 types |
| A proved binding dropped because a statement macro nearby is not a proven std macro (`stdFallbackLocalUnknown`) | 14,471 |
| … of those, `mut`, `ref` or `@` bindings | 5,219 |
| Under a third-party attribute, or `self` | ~1,500 |

A statement macro can write items into its block and, from its input tokens
or with call-site hygiene, bindings. An item cannot turn a `mut`, `ref` or
`@` binding into a path pattern (E0530). Nor can an item come before the
binding in the reference's lookup unless it sits in a block strictly
between them. So for such a binding, only a statement macro that lies
between the binding and the reference still withholds it, in its own block
or in a block nested between them. A plain binding stays withheld, because
a macro-written constant or unit struct would make it a path pattern.

| Fixture | main | this branch |
| --- | --- | --- |
| `gen!(); let mut b = 1; b` | withheld | resolved |
| `let mut a = 1; gen!(); a` | withheld | withheld |
| `let mut d = 1; { gen!(); d }` | withheld | withheld |
| `gen!(); let e = 1; e` | withheld | withheld |

Corpus: the 19 Rust pins, main `ad81b4d5` against this branch, every Rust
link compared. +847 links (822 values, 25 calls), 0 lost, 0 changed
target. Rust Level 2 goes from 49.30% to 49.35%. All 30 sampled links (seed
`rlm-1`) are right; each is a `mut` local referenced after a statement macro
that comes before its binding. The remaining `mut` cases have a macro
between the binding and the reference, usually a logging macro that names
the variable.
