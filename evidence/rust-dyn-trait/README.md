# Rust: calls through trait objects and `impl Trait`; trait-impl method links

Nineteen Rust pins of `sweep/repos.json` (all but swc), source-only, main
`4d385f0f` against the candidate:

```sh
bash evidence/rust-dyn-trait/sweep.sh "$PYM_SCRATCH/sw"   # in each build's tree
node scripts/sweep/coverage.mjs --results "$PYM_SCRATCH/sw/coverage.json" --scoreboard score.md
MODULE=rust node evidence/ts-local-symbols/diff.mjs MAIN_SWEEP CANDIDATE_SWEEP diff.json 30
```

| | main | candidate |
| --- | ---: | ---: |
| Rust Level 2, 19 pins (scoreboard) | 47.61% | 47.83% |
| Calls on `dyn`/`impl Trait` receivers resolved | | 164 |
| New `implements` links, impl method → checkout trait method | | 6,001 |
| Symbol keys changed / definite links changed or lost | | 0 / 0 |

Samples, all right against the pinned source: 30 newly resolved calls
(`outputs: &mut dyn ConnectionOutput` → `ConnectionOutput::handle`,
`bus: &mut impl Bus` → supertrait `SealedBus::bp_read8`, `to: &mut dyn
WriteMutations` → `WriteMutations::push_id`) and 30 new `implements` links.

Probe order, rustc 1.98 (`order.rs`): a `&dyn Saver` call reaches the trait's
method even with a blanket extension trait of the same method name in scope;
`Box<dyn Saver>` and `&mut dyn Saver` calling a `&self` method reach the
extension trait's (both withheld here); an inherent `impl dyn Saver` method of
the trait method's name is ambiguous (E0034).

## Dependency trait objects

Same 19 pins and commands, main `ad81b4d5`: Level 2 49.30% → 49.31%. 150 calls
resolved (122 checkout trait objects with generic arguments, `impl
IntoResettable<Str>`, `dyn Output<'_>`, now read correctly; 28 dependency trait
methods from the locked source, e.g. mdBook's `out: &mut dyn Output` →
`handlebars::Output::write`, `fn write(&mut self, …)` in handlebars 6.4.1).
0 symbol keys and 0 definite links changed or lost; sample of 30 right.

## Std trait objects

Against the dependency branch above: Level 2 49.31% → 49.32%. 229 calls on std
trait objects and `impl Trait` resolved to std trait methods (`impl Into<String>`
→ `core::convert::Into::into`, a returned `impl Iterator` → `Iterator::collect`,
`&mut impl fmt::Write` → `Write::write_str`, `&mut dyn Read` →
`std::io::Read::read_to_end`). 0 symbol keys and 0 definite links changed or
lost; sample of 30 right.

## Std and dependency trait impls

Against the std branch above: Level 2 49.32% → 49.49%. 4,860 new `implements`
links from methods of impls of std and dependency traits to the trait's item
(`fmt` → `core::fmt::Debug::fmt`, `from` → `core::convert::From::from`,
`serialize` → `serde::Serialize::serialize`). 0 symbol keys and 0 definite links
changed or lost; sample of 30 right.
