# Call links CodeGraph and graphify find that Pymtheg does not (5 Dec 2026)

Measurement only; no `src/` change. Pymtheg main `95d1fc8a` (local build),
CodeGraph 1.6.7 (npm `@colbymchenry/codegraph`), graphify 0.9.126 (PyPI
`graphifyy`), on 24 pinned repositories from `sweep/repos.json`, 8 per
language ([`repos.json`](repos.json)). All 72 tool runs finished; Pymtheg
reported `incomplete` (some partial files) on mdBook, changesets and tRPC.

```sh
pymtheg-dev --name cmp -- node scripts/compare/run.mjs --repos evidence/compare-2026-12-05/repos.json \
  --out $PYM_SCRATCH/compare --tools-dir $PYM_SCRATCH/tools --bin-pymtheg <main build>/dist/cli/main.js \
  --jobs 6 --timeout 3600 --keep --node-heap 16384
pymtheg-dev --name cmp -- node evidence/compare-2026-12-05/bucket.mjs $PYM_SCRATCH/compare \
  evidence/compare-2026-12-05/repos.json brief > compare.json
```

`bucket.mjs` takes every in-project call link (harness matching rule) that
CodeGraph or graphify has and Pymtheg has neither as a definite link nor as a
candidate-set member, and buckets it by Pymtheg's own link at that site with
the labels of `rank-go/classify.mjs`, `rank-rust/rank.mjs` and the rank-ts
causes (open pull request #217), via [`feature.mjs`](feature.mjs). Where
Pymtheg has no link with that name, the site's syntax is classified instead.
Two harness fixes were needed: Pymtheg `library` links are now external
targets (they were read as unresolved), and a written target such as
`parse_class("one").unwrap` now normalises to `unwrap`, not `parse_class`.

## Counts

| | Rust | Go | TypeScript |
| --- | ---: | ---: | ---: |
| Call links CodeGraph or graphify has | 42,104 | 31,210 | 22,553 |
| Pymtheg has them (definite or candidate) | 13,063 | 29,534 | 18,242 |
| Same link, other enclosing symbol | 0 | 20 | 374 |
| **Pymtheg lacks** | **29,041** | **1,656** | **3,937** |
| … Pymtheg unresolved at the site | 26,821 | 160 | 1,590 |
| … not a call: declaration → same-named implementation | 1,631 | 1,330 | 317 |
| … Pymtheg links another target | 173 | 59 | 606 |
| Reverse: Pymtheg definite call links | 14,121 | 28,833 | 26,175 |
| … CodeGraph lacks / graphify lacks / both lack | 1,106 / 6,412 / 1,090 | 863 / 11,921 / 858 | 8,161 / 16,809 / 7,933 |

Every bucket with counts per tool and per repository is in
[`compare.json`](compare.json).

## Rule candidates: they are right, Pymtheg is unknown

20 samples per top bucket (fixed seed, lowest SHA-256), judged against the
pinned source: [`judged.json`](judged.json). "Right" = the target is the
declaration the call reaches statically (for an interface or trait call, the
interface or trait method). Ranked by links × share right.

| # | Lang | Feature (ranking term) | Links | Right | Est. right |
| ---: | --- | --- | ---: | ---: | ---: |
| 1 | Rust | associated function on a type path that is std, library or unresolved (`Vec::new`): here checkout types, mostly from a sibling workspace crate, in modules Pymtheg treats as opaque | 4,981 | 19/20 | 4,732 |
| 2 | Rust | method chained on the result of a call whose target is unresolved (builder chains `X::new().a().b()`) | 4,973 | 18/20 | 4,476 |
| 3 | Rust | method on a receiver with a written type: same-named checkout methods exist but the type was not proved | 3,365 | 15/20 | 2,524 |
| 4 | Rust | inherent method on a generic receiver (impl applicability): the only method of that name, in an `impl<…>` | 1,935 | 20/20 | 1,935 |
| 5 | Rust | method found only at a later auto-ref/deref probe step (`&self` methods) | 1,955 | 19/20 | 1,857 |
| 6 | Rust | method chained on the result of a method whose return type is unknown | 1,449 | 13/20 | 942 |
| 7 | TS | no link at all: a checkout function or constant used as a value (callback argument, object property, export list, `x.map(...)` on a constant). Pymtheg's TypeScript graph records calls and type references, not value references | 701 | 19/20 | 666 |
| 8 | TS | checkout declaration with no graph symbol (`local`): mostly functions destructured from a hook's result, `const { append } = useFieldArray()` | 612 | 14/20 | 428 |
| 9 | TS | file outside any readable project configuration (changesets: `tsconfig` extends an uninstalled preset) | 373 | 20/20 | 373 |
| 10 | TS | sibling workspace package used through an unbuilt entry | 197 | 19/20 | 187 |
| 11 | Go | field or method of a call result whose type is not inferred: methods of checkout interfaces and `engine().Run()` with `engine() *gin.Engine` | 72 | 19/20 | 68 |
| 12 | Go | field or method of a typed local value not found: Pymtheg stores the receiver's checkout interface type (`log LogOptionsSetter`, `rd backend.RewindReader`) yet leaves the call unresolved with no reason | 67 | 19/20 | 64 |
| 13 | TS | compiler returns no symbol | 117 | 9/20 | 53 |
| 14 | Go | field or method of a package-level variable: typed constants such as `Esc.Byte()` | 10 | 7/10 | 7 |

Every false link sampled is a name match: a method on a std or library value
(`HashMap::insert`, `str::split`, `Iterator::map`, mocha's `describe`, a
Node `ServerResponse.write`) or on another checkout type linked to a
same-named checkout method. graphify made all 5 false links in bucket 3.

Not rule candidates: Rust trait dispatch (925, Pymtheg withholds by design),
untyped closure parameters (888), destructured and pattern bindings (819, 624),
cfg-gated declarations (505) and smaller buckets are listed, not judged.

## Where the others disagree with Pymtheg's target

Pymtheg's own target, checked at 13 TypeScript, 5 Rust and 3 Go sites of
the samples, was right every time. In TypeScript 11
of 20 are the same overloaded function at another overload line; the rest, and
all in Rust and Go, are CodeGraph or graphify picking a same-named target
(zod v3 for v4, `SearcherBuilder` for `SearcherTester`, a method for a
same-named function).

## Not misses

- 3,278 links run from a method's own declaration to every same-named method
  (interface or trait implementations, overrides): CodeGraph counts them as
  calls. Pymtheg has `implements` at type level.
- 434 TypeScript and 84 Go links name a target that is not written at the
  reported line (CodeGraph following an import alias or a function-typed
  field such as `config.Skipper(c)` to its default). Not judged.
