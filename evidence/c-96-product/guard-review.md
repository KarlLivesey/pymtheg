# C-96 review follow-up on cfg token boundaries

Pinned rustc 1.98.1 rejects the exact guard `lint_mode junk` with an
error at the extra `junk` token.
The graph parser reports a clean token tree for that input. On the reviewed
head `ba2fb873`, the paired registration exemption was applied and the
written `target()` call resolved. The base graph and fixed graph both keep
that call unresolved. The fixed graph retains `register_tool` opacity.
The comparison uses a base build at `0855aa70`, whose graph sources and
package lock are identical to reviewed main `9f229426`.
[Exact diagnostic and ordinary graph decisions](guard-review.json)

The registration proof now validates each guard's token slots before
comparing its spelling. It recognizes a single flag or boolean, an
identifier followed by `=` and one Rust string value, and
parenthesized `all`, `any` and
`not` lists of such predicates. It checks the separators and requires one
predicate in `not`. Ordinary comments are trivia. Doc comments remain
tokens. The proof checks literal prefixes and escapes because the grammar
shares string node types and recovers invalid escapes.

The pinned probe covers 42 shapes. Rustc rejects 29, including adjacent
identifiers, nested key or operator fragments, doc comments, bracket or
brace lists, byte or C strings, invalid escapes and invalid arity. The
reviewed head granted the exemption in 18 of those rejected cases. The
fixed build grants it in zero. All 13 accepted compiler controls preserve
their previous graph outcomes. This includes matching plain and nested
guards, ordinary comments, and raw or escaped strings. Differently written
valid guards and unsupported trailing list commas still withhold the
exemption. The new graph regression fails on the reviewed head and all
seven focused tests pass on the fix. Core and format checks pass.

Run the probe on the pinned server with each tested build's `dist` and
a fresh case directory. Scoped bootstrap applies only to the probe crate
for the unstable builtin. Ordinary graph analysis uses the default
source-only route. The previous pnpm build, receipts and stores remain
the evidence for `ba2fb873`.
[Probe](guard-review.mjs)

```sh
node --import ./test/isolated-config.mjs evidence/c-96-product/guard-review.mjs \
  "$BUILD/dist" "$CASE_DIR"
node --import ./test/isolated-config.mjs --test test/graph-rust-registration.test.mjs
```

## Rust 2024 keywords

The next review found that tree-sitter emits some strict and reserved
keywords as identifiers inside attribute token trees. The registration
proof now checks the spelling in both guard and tool positions. It also
accepts the dedicated tokens that tree-sitter uses for weak keywords.

Pinned rustc rejected 150 of the 171 keyword cases. The prior head
`f2cad696` granted 59 of those exemptions. The correction granted zero.
All 15 weak-keyword cases receive an exemption after the correction,
including three `union` cases that the prior head withheld. The one
other change among compiler-accepted rows is `register_tool(Self)`.
The graph conservatively keeps its opacity under the strict keyword rule.
The original 42 guard cases keep their prior outcomes. The added graph
regression fails on the prior head and passes on the correction.
The pinned core build, formatting check and all 1,276 Rust graph tests
outside the Rust toolchain suite passed at the default Node heap.
[Keyword controls](keyword-review.json)

The separate pnpm check opened the retained completed stores with
immutable SQLite. In each mode it selected every captured Rust file
containing both `cfg_attr` and `register_tool`, the spellings required
by this proof. All 42 results, including their registration markers, are
byte-identical between the two parsers. This comparison covers captured
parse results. The cold and warm scores come from the earlier replays.
[Historical replay](README.md#review-correction-replay)

Run both commands on the pinned server. Run the first for each build
with its own fresh case directory. The retained production directory
has the `bare` and `installed` runs described in the replay evidence.

```sh
node evidence/c-96-product/guard-review.mjs "$BUILD/dist" "$CASE_DIR" --keyword-matrix
node evidence/c-96-product/registration-parse-diff.mjs \
  "$RETAINED_PRODUCTION" "$BEFORE/dist" "$AFTER/dist"
```
