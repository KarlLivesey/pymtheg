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
