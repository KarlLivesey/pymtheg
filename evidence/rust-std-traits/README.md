# Rust std trait methods from the table, on checkout types, and turbofish

1. The trait method sets the probe uses (prelude, standard, blanket and
   reference traits) come from the generated table instead of hand lists in
   `resolve-common.ts`: by-value items can precede a `&self` inherent method,
   `&self` items a `&mut self` one; supertraits count; unstable items do not.
   Blanket impls count when their trait and bounds are stable (adding
   `into_iter`, `into_future`); reference impls when they bound only
   sizedness (the generator now records impls on `&T`/`&mut T`).
2. A method call on a checkout type with no inherent method of the name and
   no `Deref` links to the one std trait item of the name in scope
   (`foo.clone()`, `x.into()`, `mime.to_string()`, `tokenizer.map(..)`) when
   no checkout, unread or third-party trait could supply it.
3. Turbofish std path calls (`Vec::<u8>::new()`, `MaybeUninit::<T>::uninit()`,
   `Into::<u16>::into`) resolve like their plain paths, and type their chains.

## Command

As in `evidence/rust-std-table/`: main `c3367d19` against this branch, the
19 finished Rust pins.

## Result

Rust Level 2: **47.36% → 47.36%** (+53 links, under 0.01 points): ToString 15,
Iterator 9, Into 1, std inherent methods through turbofish-typed chains 27.
Site by site: 0 lost, 0 changed targets, 0 new or removed sites, 0 changed
symbol keys (158,382).

Why item 2 gains little: on four repositories (helix, tauri, ripgrep, clap)
about half of the `.clone()`, `.into()`, `.to_string()` and `.iter()` sites
have no receiver type or expression (an unannotated `let`, a closure
parameter, a pattern binding: rank-rust rows 11, 13, 19), most of the rest
have a receiver whose typing stops earlier (unresolved callee, field owner,
non-local value), and a few hundred meet an unread impl of the name, an
opaque receiver scope, or a third-party import in scope.

## Wrong-link sample

The 30 lowest `sha256("rust-std-traits|repo|file|offset|name")` of the
gained links, one per repository first. All 30 right against the pinned
source: `MaybeUninit::uninit` (5) and `assume_init`, `as_mut_ptr`;
`Vec::new` (4) and `Vec::len`/`push` (3) on turbofish-typed locals;
`HashMap::with_capacity`; `Into::<u16>::into`; `ToString::to_string` on
tauri's `MimeType` (8; `impl Display`, no inherent `to_string`);
`Iterator::map` (3) and `collect` on helix's `Tokenizer` (`impl Iterator`, no
inherent `map`); `Iterator::take_while` and `last` on ripgrep's `Parents`.
