# Trait path calls: the receiver probe's macro guards

`traitPathTarget` (#257) now withholds `Type::f()` in three cases, where a
macro could write an inherent `f` that rustc would choose first:

- a non-std derive or attribute macro on the type;
- a macro in the type's declaring module;
- a macro at a call site in the type's own crate. Inherent impls stay in
  that crate (E0116), so call sites in other crates are not affected.

These are the same guards as the receiver-side std probe and #272.

Reproducer: `fixture.txt` (multi-file, `//// path` separators), indexed with
`test/rust-graph-harness.mjs`.

| | `m::Buffer::make()`, attribute macro in `m` | `clean::Plain::make()` |
| --- | --- | --- |
| main `8cb21f9c` | `impl Make for m::Buffer::make` | `impl Make for clean::Plain::make` |
| this branch | withheld (`trait-dispatch`) | `impl Make for clean::Plain::make` |

Corpus: the 19 Rust pins, main against this branch, with every Rust link
compared (`evidence/rust-macro-scope-names/compare.mjs`). 72 links are
lost, all of them #257 trait path calls in modules with macros. 0 are
gained and 0 changed target. Rust Level 2 goes from 48.94% to 48.93%.
