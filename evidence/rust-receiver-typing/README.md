# Rust receivers bound by patterns, for loops and closure parameters

Locals without a written type now take one from the value they are bound
to, by Rust's own rules:

1. `let`: literals with a language-defined type (`"…"`, `'c'`, `1u32`) and
   turbofish calls (`Vec::<u8>::new()`) join the calls, constructors, struct
   expressions, `?`, references and derefs already carried.
2. Closure parameters: the selected method's parameter at the closure's
   position is bounded by `Fn`/`FnMut`/`FnOnce(A, …)` in the std table; `A`
   in the receiver's terms (with `<Self as Iterator>::Item` from the
   receiver's impl, or the trait's blanket impl) types the parameter. A
   checkout or third-party callee withholds.
3. Patterns (`let`, `if let`, `while let`, `match`, destructured parameters):
   tuple-struct and tuple variant fields, tuples, struct and struct-variant
   fields, `&` patterns and `ref` bindings, with default binding modes. Std
   variant fields come from the table; checkout variant field types are now
   recorded by the parser. A `for` binding is `IntoIterator::Item` of the
   iterated value (`&Vec<T>` -> `&T`, `Enumerate<I>` -> `(usize, I::Item)`).

## Command

As in `evidence/rust-std-table/`: main `6a0cf8d1` against this branch, the
19 finished Rust pins.

## Result

Rust Level 2: **47.36% → 47.42%** (+870 links, +0.06 points). By the gap
main recorded for the receiver: pattern binding 332, literal 214, `for` item
167, closure parameter 96, destructuring 40, turbofish 18. Site by site: 0
lost, 0 changed targets, 0 new or removed sites, 0 changed symbol keys
(158,382). Cold time and peak memory unchanged (embassy 737 s / 4.33 GB →
691 s / 4.35 GB).

Why the shapes gain little on their own: of the receivers now given a
recipe, most still stop at the value they are bound to, which comes from a
method the resolver cannot select (`receiver-method-unresolved` and
`callee-unresolved`, about 17k; 6.1k closures are passed to third-party
methods such as register `modify(|w| …)`), and about 5k are typed but the
method on them meets a trait in scope that is not proved absent.

## Wrong-link sample

The 30 lowest `sha256("rust-receiver-typing|repo|file|offset|name")` of the
gained links, one per repository first. All 30 right against the pinned
source, among them: `Prefix(ref s) => s.matches_into(..)` (ripgrep, `ref`
binding of a checkout variant); `Ok((Position { row, .. }, _)) =>
row.saturating_sub(..)` (helix, `usize`); `for entry in fs::read_dir(..)`
then `entry.unwrap().path()` (`io::Result<DirEntry>`); `.filter_map(|line|
line.strip_prefix(..))` on `str::lines` (`&str`);
`available_parallelism().map_or(1, |n| n.get())` (`NonZero<usize>`);
`s.chars().all(|c| c.is_ascii_hexdigit())` (`char`);
`message().map_or(0, |m| m.text(..))` (alacritty `&Message`);
`let Some((bytes, rest)) = rest.split_at_checked(..)` (dioxus, slice);
`(0u32).wrapping_sub` and `num.wrapping_mul(17).wrapping_add` (`u32`/`u64`
literals and locals).
