# C-89 validation

The candidate starts from `78908952`, which includes C-80. The source
resolver blob is the same as the C-87 reference at `33a54716`. The
change opens the existing contextual memo only during the first
standard provenance pass. It preserves the original early complete
promotion rule and clears the early trace and revision state at the
next phase boundary. The memo capacity and key checks are the
production ones.

## Semantic controls

The focused test indexes overlapping parent and child globs. It
preserves a standard `println!` and a locally shadowed `println!`,
alongside open recursive and generated-body cases. Two complementary
Cargo guards give an unguarded call two candidates. Swapping the
guarded imports changes the guarded call's target and preserves both
candidates. The full raw snapshots match across reverse decisions,
unchanged indexing and an edited index versus a fresh one.

The pinned source-only ripgrep control used exact pin
`178cc027e283fd965cb72d0a7395b219eada170c`. Main and the candidate
both completed using the same project ID and independent graph
databases. The comparison streams every row, including parsed bodies,
target identities, candidates, all provenance fields and library
evidence.

| Table | Equal rows |
| --- | ---: |
| Files | 102 |
| Symbols | 4,392 |
| Cargo and other context records | 14 |
| Links | 39,819 |
| Checkout candidates | 24 |
| Library targets | 8,159 |
| Deterministic parse failures | 0 |

The pinned core build and format checks passed. All five selected tests
passed, including 200 deterministic fuzz edits across forward, reverse
and shuffled decisions. The first reference archive transfer was
interrupted by mirror setup before it could build. The recorded ripgrep
comparison uses the complete archive transferred after setup.

## Arrow acceptance run

The uninstrumented, source-only cold run used the exact Arrow pin and
the default Node 24.21.0 heap. It hit the 3,600-second wall limit at
3,600.79 seconds, with an exit status of 124 and a reported peak RSS of
2,824,668 KiB. The last production progress record was the Rust analysis
worker at zero of 760 files. The index reported that it had aborted.
The warm phase requires a completed cold index. The offline compiler
route requires a successful source-only replay. Neither phase started.
The candidate stays local because the large-pin gate remains unmet.
[Production attempt](arrow-attempts.json)

## Arrow diagnostic

The source-only diagnostic used an independently copied exact Arrow
checkout and Node 24.21.0's default heap. All 760 Rust files reached the
production analysis worker. Instrumentation in a scratch copy of the
compiled resolver counted work without changing lookup decisions and
stopped at 12 million `find` entries. The reported exit 2 is the
intentional diagnostic cut. [Operation receipt](arrow-diagnostic.json)

C-87's reference and early variants produced identical answers over
the same first 7,748 standard queries, using 2,999,971 and 331,078
`find` entries respectively. The C-89 diagnostic checks what happens
after that measured saving. Its matching prefix below refers to C-87's
early variant at the separate three-million-entry budget.

| Observation | Find entries | Lookup evaluations | Glob-base attempts | Active-cycle returns | Contextual hits |
| --- | ---: | ---: | ---: | ---: | ---: |
| C-87 matching prefix | 3,000,000 | 414,373 | 2,813,752 | 2,052,832 | 267,811 |
| C-89 diagnostic cut | 12,000,000 | 1,700,085 | 11,813,753 | 8,916,951 | 1,117,981 |

Every entry was in the first standard-provenance pass with early reuse
enabled. The counter entered standard query 19,300 before the
three-million checkpoint and was still in that query at the stop.
The three-million checkpoint reproduces C-87's active-cycle and
contextual-hit counts exactly. C-87 identified the pending spelling as
`assert_eq`. Over the next nine million entries, the resolver continued
evaluating recursive glob bases in contexts with up to 22 ancestors.
This demonstrates that the first-pass reduction does not bound the
remaining work on the pin. The diagnostic observed no Arrow lookup
after this pass. The stage attribution comes from this separate
operation-count run. Production progress reports only the worker phase.

## Reproduction

Run on the pinned server with Node's default heap. Start with fresh
scratch checkouts of the named commits and build main and C-89.
The exact Arrow pin is
`5e2595eac90f715c07ea602e46b1ae21b40b8891`. Keep raw logs, SQLite
files and raw tool output in scratch.

```sh
unset NODE_OPTIONS
export PYMTHEG_CONFIG_HOME="$PYM_SCRATCH/graph-config"
export PYMTHEG_CACHE_HOME="$PYM_SCRATCH/graph-cache"
npm run build:core
npm run format:check
node --test test/graph-rust-early-glob-reuse.test.mjs test/graph-rust-fuzz-order.test.mjs
node evidence/c-89/compare.mjs "$REFERENCE_DIST" dist "$RIPGREP_COPY"

for phase in cold warm; do
  status=0
  /usr/bin/time -f '%e %M' -o "$PYM_SCRATCH/arrow-$phase.time" \
    timeout -s INT -k 20s 3600s \
    node evidence/c-89/index.mjs dist "$ARROW_COPY" "$phase" \
    >"$PYM_SCRATCH/arrow-$phase.json" 2>"$PYM_SCRATCH/arrow-$phase.stderr" || status=$?
  echo "$status" >"$PYM_SCRATCH/arrow-$phase.exit"
  test "$status" -eq 0 || break
done
```

For the diagnostic, copy the compiled candidate and its package
support into fresh scratch space. Apply `instrument.mjs` only to the
copied `dist/graph/languages/rust/resolve.js`. Run the same cold index
on a second clean copy of the pin with that build. The observer
counts deterministic lookup entries and stops before the next entry
after the configured budget.

```sh
build="$PYM_SCRATCH/probe"
mkdir -p "$build"
cp -a dist "$build/dist"
for file in node_modules package.json grammars; do ln -s "$PWD/$file" "$build/$file"; done
node evidence/c-89/instrument.mjs "$build/dist/graph/languages/rust/resolve.js" 12000000
timeout -s INT -k 20s 1200s \
  node evidence/c-89/index.mjs "$build/dist" "$ARROW_PROBE_COPY" cold \
  >"$PYM_SCRATCH/probe.json" 2>"$PYM_SCRATCH/probe.stderr"
```
