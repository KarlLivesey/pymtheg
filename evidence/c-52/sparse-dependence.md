# C-52 sparse dependence graph checks

The five checks in `test/graph-typescript-judge-dependence.test.mjs` use
real compiler symbols and deterministic counts. For each graph, 1,536
single-cause symbols allocate 1,536 blocks, and their union allocates six
blocks. That is 12,336 packed 32-bit words in total per graph. Reading an
already explored single-cause symbol allocates no further words. A class
with distinct type and body causes exercises both graphs on the same symbol.

A 21,000-step entry on 500 dependents stops after propagation allocates
blocks and before completing the union. Repeating the query still reaches
the bound, and querying one dependent returns all 4,096 sorted causes.
An injected stack overflow while exploring an interface cycle permits a
later query to recover the cycle's cause. A separate check exercises the
shared program budget across the two graphs.

Focused verification with pinned Node v24.21.0:

```sh
npm run build:core
node --import ./test/isolated-config.mjs --test --test-concurrency=4 \
  --test-name-pattern='fail(ed|ure)|taint|judg(e|ement)|O[12]|stack overflow|walk.s budget' \
  test/graph-typescript-{judge-dependence,large,resolution,installed}.test.mjs
```

The core build succeeded and all 62 selected tests passed. The corpus
measurement remains a separate acceptance check.

## Graph budget isolation

A regression fixture creates 60 distinct aliases of a function with 30,000
flat expression statements and a failed-file cause at the end. On
`2189fac1`, the graph queries all reached a step bound and the subsequent
structural judgement of `small()` also reached its step bound.

With independent budgets, the same attempts spend the graph program
allowance. Even the graph query for `small()` then reaches the bound,
while its structural judgement succeeds. The converse check exhausts
the structural judgement budget and still retrieves a graph cause. The
small-budget graph check exercises the shared allowance across both
value and type queries.

The core build and all 64 focused tests passed with pinned Node v24.21.0
using the command above.

## Bounded unknown-dependence results

A fixture with 96 member calls injects a compiler stack limit at each
member-set lookup. Each affected call reaches the same
`judge-budget-exhausted` fallback used for a stopped graph. The fixture
reads the published file result from SQLite and measures its JSON string.

On `6bd8c061`, increasing the unrelated failed files from 12 to 48
increased the unchanged caller's result from 47,262 to 102,558
characters. The difference is 36 paths times 96 links times 16 encoded
characters per path. This reproduces the cause-list multiplication that
can grow a file result past the engine's string limit without allocating
such a string in the test.

With the cap, the two stored strings have equal lengths. All 96
affected links are unresolved and carry the same eight sorted example
paths. A direct binding to a failed file outside the sample still names
its exact file. The core build and all 65 focused tests passed with the
command above on pinned Node v24.21.0.
