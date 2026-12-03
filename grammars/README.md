# Vendored tree-sitter grammars

Pymtheg builds some tree-sitter grammars itself instead of taking the `.wasm`
from an npm package. The reason: a grammar that rejects valid code fails whole
files (W2-P), and the fixes exist upstream only as unmerged pull requests.

Each `grammars/<language>/` directory holds:

| File                      | What it is                                                                                                                                                        |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest.json`           | The single record: upstream repository, tag and full commit; each patch with its pull request, PR head commit and base; tool versions; ABI; sha256 of the `.wasm` |
| `patches/*.patch`         | The exact `grammar.js` (and upstream `test/corpus`) changes, applied in manifest order                                                                            |
| `tree-sitter-<lang>.wasm` | The built grammar. Shipped in the npm package and loaded by the language module                                                                                   |
| `LICENSE`                 | The upstream licence, copied from the pinned commit                                                                                                               |

`build.mjs` rebuilds a grammar from those inputs (`node grammars/build.mjs go`
checks; `--write` replaces). It is a maintainer tool: `npm ci`, `npm test` and
the package install never run it, and no install hook exists.
`test/grammar-vendored.test.mjs` checks every manifest against its `.wasm`
(sha256, ABI, licence, patch files). Step-by-step rebuild and update:
`docs/changes/W2-S.md`.

## go

Upstream `tree-sitter-go` v0.25.0 (`1547678a9da59885853f5f5cc8a99cc203fa2e2c`,
MIT) plus:

1. [PR #202](https://github.com/tree-sitter/tree-sitter-go/pull/202) at
   `e97394289ad02c28ca4c60ad1ed2673b9cb90661`: `new` takes an expression
   (Go 1.26), with the type reading preferred. This also lets calls of
   user-declared `new`/`make` with value arguments parse.
2. [PR #198](https://github.com/tree-sitter/tree-sitter-go/pull/198) at
   `2a37d91d26d36a2709c3d0dbcfa9ba79f9e58a87`: methods with their own type
   parameters (Go 1.27).

Not taken: PR #190, which changes the tree of 1,785 files that already parse
(W2-P). Built with tree-sitter CLI 0.27.2, wasi-sdk 34.0 and binaryen
version_132. Three builds from these inputs gave the same bytes: W2-P's scratch build, this chunk's `--write` build and the verify run in `evidence/w2-s/build-verify.txt`.

## rust

Upstream `tree-sitter-rust` v0.24.2 (`77a3747266f4d621d0757825e6b11edcbf991ca5`,
MIT; a GitHub release only, not on npm) plus, in order:

1. [PR #319](https://github.com/tree-sitter/tree-sitter-rust/pull/319) at
   `70157d40a8e148ca547fd08f34826e7ba3a98958`: attributes (`#[cfg]`) on
   struct-pattern fields.
2. [PR #271](https://github.com/tree-sitter/tree-sitter-rust/pull/271) at
   `1660fa6c950ed3f6d56210c56627b7fdf67fadc0`: a where clause on a unit
   struct.
3. [PR #317](https://github.com/tree-sitter/tree-sitter-rust/pull/317) at
   `1bf4964e4afa48e53e848a285a6b0c89fd23ad01`: `~` in macro token trees.
4. [PR #312](https://github.com/tree-sitter/tree-sitter-rust/pull/312) at
   `1d3d5d6df51d5edfac3bdd3178433eb0aa437ea5`: `<=` after a cast to a named
   type.
5. [PR #283](https://github.com/tree-sitter/tree-sitter-rust/pull/283) at
   `bb723fa5db73847d77d33891db2e51fb4baea5a2`: `_` in unicode escapes.
6. [PR #281](https://github.com/tree-sitter/tree-sitter-rust/pull/281) at
   `7d6fe656932a6f0f27bdc92ea80c075585a00943`: foreign `type X;` in extern
   blocks.

Then two patches of our own (marked `"origin": "pymtheg"` in the manifest,
not upstream):

7. `0007-own-raw-contextual-identifier.patch`: `raw` is no longer a keyword.
   The raw-borrow marker is an identifier aliased to the anonymous node `raw`,
   and only directly after `&` and before `const`/`mut`. `raw` is also removed
   from `_reserved_identifier`, where upstream's v0.24.1 fix put it; that made
   the keyword valid at every expression start, so `raw` as a type name,
   generic parameter, item name or `raw @ pattern` failed the file. Trees of
   `&raw const x` / `&raw mut x` are unchanged, including the anonymous node.
8. `0008-own-safe-qualifier.patch`: the edition-2024 `safe` qualifier
   (`safe fn` / `safe static` in `unsafe extern` blocks), as an identifier
   aliased to the anonymous node `safe`, only at the start of a body-less
   function signature or a static item. `safe` stays an ordinary identifier
   everywhere else, unlike upstream PR #256, which reserves it.

Then six more of our own from C-21 (`docs/changes/C-21.md`), each for valid
Rust the grammar rejected in the sweep pins; each patch file starts with a
header naming the Rust reference section and any upstream issue or pull
request:

9. `0009-own-primitive-named-macros.patch`: a macro named like a primitive
   type (`str![[r#"…"#]]`, snapbox; upstream issue #322), and a primitive type
   name with generic arguments as a type path (`&str<u8, el>` in proc-macro
   input).
10. `0010-own-dyn-lifetime-first.patch`: a lifetime first in `dyn` bounds
    (`dyn 'a + Display`), read as `dynamic_type(trait: bounded_type(lifetime,
…))` as upstream #258 does for `impl`.
11. `0011-own-parameter-attributes.patch`: several attributes on a function
    parameter (upstream issue #276) and attributes on closure parameters.
12. `0012-own-box-patterns.patch`: nightly `box` patterns (`box_patterns`), as
    a `box_pattern` node around the inner pattern (upstream #14; written
    independently of the closed, unmerged PR #83 "Add box patterns").
13. `0013-own-where-dyn.patch`: `where dyn Trait: Bound`.
14. `0014-own-struct-pattern-turbofish.patch`: a turbofish in a struct pattern
    (`let S::<T> { .. } = ..`), the struct-pattern line of upstream PR #301.

Then one from C-112 (`docs/changes/C-112.md`):

15. `0015-own-tuple-element-attributes.patch`: outer attributes on later
    elements of a tuple expression (`(a, #[cfg(feature = "x")] b,)`, Bevy's
    plugin tuples), as array elements already allow. Upstream reads them
    only before the first element. The first element and ordinary tuples
    keep their trees; malformed shapes stay errors (corpus `:error` cases).

Patch 0016 reads a value-position turbofish on a primitive spelling
(`char::<_, E>(…)`), a higher-ranked bound after a plus
(`impl A + for<'a> B<'a>`), and a numbered field in a struct pattern
(`S { 0: x }`). It keeps primitive type nodes in type positions and
requires a colon and a pattern after a decimal field index.

Patch 0017 reads a turbofish in type position, a negative integer as a
const argument, a bounded associated type default, a unit type in a where
predicate and a trailing comma in closure parameters. The existing
type and pattern tree shapes are retained for forms already parsed.

All eleven own patches carry their own `test/corpus` cases, which run with
upstream's in the build. v0.24.2 itself already reads `&raw` on a variable named `raw` and
`unsafe extern` blocks. Not taken: PR #256 (it makes `safe` a reserved word,
and 29 registry files that use `safe` as a parameter, field or macro name
break) and PR #297 (it breaks `macro_rules` used as an identifier; W2-P).
Built with the same tools as Go. W2-V's three builds of patches 0001–0008 gave
the same bytes (`evidence/w2-v/build-verify.txt`). With 0009–0014 the
`--write` build and the verify run gave the same bytes, sha256 `421c975a…`
(`evidence/c-21/build-verify.txt`); the corpus scans used that file.
With 0015 (C-112) three builds gave sha256 `2cd71c12…`, and the base
manifest still gave `421c975a…` (`evidence/c-112/production-receipts.json`).
