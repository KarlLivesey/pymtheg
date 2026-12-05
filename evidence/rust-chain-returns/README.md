# Bucket 7: where method chains break

Rank-rust-2 bucket 7 is a method called on the result of a method whose
return type is unknown: 43,991 links, re-measured at 44,677 on main
`ad81b4d5`.

## Ranking the breaks

For each bucket-7 link, the chain was followed inward to the first call
whose receiver typed (store query over the 19 Rust pins). That call was then
logged with the receiver type and the method (`DBG_CHAIN` instrumentation,
not committed), on helix and actix: 1,177 distinct break sites.

| Root of the chain break | Share |
| --- | ---: |
| The receiver type is written where macros could shadow its name (a prelude name such as `Vec` or `Option`) | ~43% |
| A std receiver is typed, but the method is not chosen; mostly an unknown library import at the call site could be a trait | ~18% |
| A checkout receiver, where no single method is chosen | ~12% |
| `coreReceiver` stops on a macro in the declaring scope although the library lookup proves the type | ~7% |
| A library receiver type (`RopeSlice`, `IndexMap`) | ~5% |

Only about 270 of the 44,677 break after an inner call that resolved, so
carrying a written return type is not the missing step. Most chains break
at a step that other buckets withhold: prelude names in modules with macros
(bucket 3), and library imports in scope whose crate source is not cached
(the `cargo fetch` work).

## The change

`coreReceiver` no longer requires a scope free of macros where the receiver
type is written. Each of its lookups already withholds where a macro could
shadow the name, and an explicit import or a qualified path wins over
macro output.

A fixture shows it: a `HashMap<u8, Vec<u8>>` field declared in a module that
expands an unknown macro. `s.map.get(&1).map(..)` and
`s.map.contains_key(..)` now resolve. `v.len()` on the closure parameter
stays withheld, because that module's prelude `Vec` is not provable.

Corpus: the 19 Rust pins, main `ad81b4d5` against this branch, every Rust
link compared. +28 links, 0 lost, 0 changed target. Rust Level 2 is
unchanged at 49.30%. All 11 sampled links are right (`HashMap::iter`,
`HashMap::get`, `Path::join` through `PathBuf`, and checkout methods).
