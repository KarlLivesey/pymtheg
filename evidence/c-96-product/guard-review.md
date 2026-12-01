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
