# C-41 integration with C-46

Source commit: `4f242bc75a1e42e6306b074c5dd19e1b3ea848d2`.
C-46 merge on main: `4d166471`.
Source tree: `93fb30c0115f983be71cf8f3eb2f4f1d68e919cb`.

The integration resolved the TypeScript module-version declaration to 53
and kept both features. The core build and repository formatting check
passed. All 62 literal-member and entry-convention tests passed, with no
failures or skips. Earlier integration previews also passed the broader
285-test TypeScript selection and an 85-test combined feature selection.
C-41's corpus comparisons in the change note predate this integration.

## Mutable callbacks and borrowed methods

The full unit suite passed on `4f242bc7` (3,695 passed, zero failures and
zero skips). Review then found that an array iterator can receive the
original array and that a borrowed method can write through a different
`this`.

At `b644a6ed` the core build and changed-file formatting passed. All 276
literal-member, resolution and installed TypeScript tests passed. The new
fixture covers writes through a `forEach` callback, a `reduce` callback,
a method called with an explicit receiver and a method stored on a
different object. The preceding build reported `one.run` in all four
cases. The new build withholds those four definite targets.

At `440a5685` the core build, changed-file formatting and all 278
literal-member, resolution and installed TypeScript tests passed. A new
fixture exposed a borrowed write through parenthesized `this`, and two
more fixtures exercised namespace values, dynamic imports, require calls
and an assigned expando method that returns its receiver. The previous
build gave each of these a definite link to the original producer. The
updated build withholds that target. The earlier corpus figures predate
these receiver fixes.

At `4210c696` the core build and all 34 literal-member tests passed.
The class fixture covers a callable field, installation in a constructor
and installation in a method. It also covers a shorthand callable
property in an object literal. The old build selected `one.run` in all
four cases. The updated build withholds those targets and preserves the
definite call for a plain class without a receiver escape.

At `fff1af4e` the core build and all 279 literal-member, resolution and
installed TypeScript tests passed. The four added cases exercise an
inherited method, an inherited callable field across two extends links,
a spread that copies a method, and a constructor parameter property.
Each had kept the original producer definite on the preceding build.
The updated build withholds those targets and keeps the plain-class
control definite.

The spread reference check now uses the existing four-level containment
bound and caches results at their entry depth. The core build and all
35 literal-member tests passed. The new regression verifies that a
short spread chain keeps its definite target and an over-bound chain
withholds it in both lookup orders. On `dca7c17d` the over-bound chain
still produced a definite target.
