# C-66 targeted verification

Tests ran on the pinned dev server with Node 24.21.0 and TypeScript 5.9.3.

On base `b92ec7d6`, the new Map fixture failed at
`byName.get(name)!.format()`. The stored target was
`src/use.ts#JsonFormatter.format` although the map also contains a
`YamlFormatter`. The expected outcome is `unresolved:receiver-unverified`.

The focused assertions cover the same call through optional literal
element access, the library link for the inner `get`, definite links for
direct construction and a written class type, and both candidate targets
when the walk can enumerate the classes. The companion fixture checks
the interface fallback, the proven class link through `Array.from`, and
the unresolved class call on a `for await` variable.

The C-60 resolution fixtures check the written overload returns and the
shared written callback parameter across both branch orders, including
the failed-file outcomes.

The core build and Prettier check of the changed source and test files
passed. The TypeScript graph suite passed all 395 tests.

```sh
npm run build:core
node --import ./test/isolated-config.mjs --test --test-concurrency=4 test/graph-typescript*.test.mjs
```
