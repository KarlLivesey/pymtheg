# C-73 evidence

Base: `b3a8909fc03e791ea43e804732f6e8d8b4dcc296`.
Corpus: public `distribution/distribution`, exact pin
`83264b36678b830a36faebd2d89a877fd207eeb0`.
All compiler, build, test and corpus work runs on the pinned dev server, in a
separate mirror. No sweep code, extractor, model, pin or scoring changes.

## Diagnosis

A default-heap diagnostic run reached the first notes resolver's `index()` with
3,678 Go files and 1,450,915,688 JS heap bytes. Ordinary `console.error` markers
inside this synchronous worker did not flush after the first marker, so the
missing post-directory and post-membership markers did not identify the failure
boundary. A live inspector connection to the worker, rather than the coordinator,
located the running scan and measured the actual maps.

Worker stack samples included:

- `implementsDecisions → hiddenReachable → carries → interfaceMember`;
- `implementsDecisions → hasMethod → selectName → selectIn`;
- a lossless resolver reached through `run → reasons → shadow → indexGlobalFacts`.

One paused structural-scan sample measured these shared map sizes:

| Memo | Entries |
| --- | ---: |
| selections | 4,194,305 |
| views | 15,087 |
| memo | 1,333 |
| hiddenMemo | 458 |
| externalMemo | 3,031 |
| values | 0 |

The growing insertion is `selectName → selections.set(memoKey, result) →
FileMemo.set → Map.set`. Before `beginDecisionFile`, `FileMemo.local` is absent,
so these structural-scan entries accumulate in `shared`; starting per-file
resolution does not release that shared map.

The selector key includes the selected type(s), name, accessing package and
referencing file. The structural and hidden-carrier scans generate many distinct
type/name pairs. Shared selector retention therefore scales with that product,
not simply with file or declaration count. The observed count is one entry past
2^22, consistent with the reported `Runtime_MapGrow` failure while growing the
unbounded ordered hash map. This input includes all captured vendor files and
normal Go context/dependency inputs. A later, larger-heap diagnostic sample in
the lossless resolver measured 6,727,194 shared selector entries and
5,314,358,680 JS heap bytes while resolving dispatch (`selectIn → selectName →
implementations → dispatch`). The larger heap is a reference diagnostic only,
not an accepted indexing configuration.

The fix bounds retained selector answers only. A full shared or local selector
map drops its batch at 65,536 entries; an evicted answer is recomputed without
changing any search, depth, variant, candidate or soundness rule.

## Checks

- `npm run build`: passed.
- New selector-cache regression and `graph-go-pure-lookups`: 3 passed, 0 failed,
  0 skipped. Whole stored rows match the unbounded reference for a two-entry
  cache, reverse order and the production capacity, at cold/edit/warm snapshots.

- All `test/graph-go*.test.mjs` with concurrency 2: 276 passed, 0 failed,
  0 cancelled, 0 skipped. This includes production kept-decision and real
  offline-toolchain regression tests.
- The final regression additionally forces and asserts lossless shadow-resolver
  construction: 1 passed, 0 failed, 0 skipped. The resolver implementation is
  unchanged from the 276-test run.
- Prettier check of the two changed code/test files: passed.

## Exact-pin source-only result

The fixed cold and no-edit warm indexes returned normal graph JSON at the
default Node heap, with no heap override. Both honestly report `incomplete`,
exit 2, because the unchanged extractor rejects two flat generated string
concatenations as nesting deeper than 500 levels:

- `vendor/golang.org/x/text/unicode/norm/tables15.0.0.go`, line 6964;
- `vendor/golang.org/x/text/unicode/norm/tables17.0.0.go`, line 7141.

Both declarations are `const recompMapPacked = "" + ...`. Their extractor fix
is outside this chunk's ownership. This result establishes heap recovery, not
a clean corpus or complete answers for those files.

| Run | Heap configuration | Wall seconds | Peak RSS KiB | Exit |
| --- | --- | ---: | ---: | ---: |
| Fixed cold | default | 925.04 | 3,614,304 | 2 |
| Fixed warm | default | 2.56 | 181,036 | 2 |
| Original diagnostic reference | 16 GiB | 958.80 | 11,067,644 | 2 |
| Matching-ID original reference | 16 GiB | 977.36 | 10,267,192 | 2 |

These timings are observations, not correctness thresholds. The default V8
heap limit measured on the pinned Node 24.21.0 runtime is 4,496,293,888 bytes.

All source-only runs report 3,720 files, 255,636 symbols, 956,405 links, 191,618
unresolved links, 18,446 ambiguous links, 144,839 library links and the same two
failed files. The warm report has zero indexed/analyzed files and 3,720
unchanged files. Source-only runs report no toolchain route.

## Whole-store equivalence

**Passed.** The original unbounded reference was run cold with the fixed store's
explicit project id, initialized with zero graph rows. The read-only streaming
[comparator](compare-stores.py) found every canonical stored column identical:
3,720 file rows, 7 contexts, 2 parse-failure markers, 255,636 symbols, 956,405
links, 88,732 candidates and 145,086 library-target rows. The project ids also
match. There is no identity normalization or excluded outcome/target field.
[Exact comparison output](source-comparison.json).

A preliminary diagnostic reference used an independently generated project id.
The comparator correctly rejected its differing hashed ids; only its file,
context and failure rows were identical. That attempt was not accepted as an
outcome/target comparison. The matching-ID run above replaces it as the exact
reference.

[Structured run results](results.json) record the implementation commit and
resolver SHA-256, default heap limit, all four fixed cold/warm runs and the
matching-ID diagnostic reference. The reference heap override is diagnostic
only; all fixed runs use the default heap.

## Offline Go cold and warm results

A separate exact-pin copy uses the production trusted route, an isolated
configuration/cache, `GOPROXY=off`, `GOSUMDB=off`, `GOTOOLCHAIN=local`, and the
default Node heap. The cold index returned normal graph JSON with the same two
extractor failures, honestly `incomplete`/exit 2. It stored 956,335 links,
187,065 unresolved links, 18,261 ambiguous links and 144,973 library links.

The production helper reported `used`, Go 1.27.4, Linux/amd64, cgo off,
GOAMD64=v1, no tags; universe clean; 95/95 packages clean; no helper errors;
4,244 upgraded links, 15,247 confirmed links, 307 verified sets and zero
disagreements. Cold wall time was 977.37 seconds and peak RSS 3,678,040 KiB.
This proves the helper route ran under the default heap, not complete answers
for the two failed files. No offline outcome/target comparison is claimed.

The warm index also returned normal graph JSON under the default heap,
`incomplete`/exit 2, with exactly the same stored counts and helper outcome
counts. Its route remained `used`, with `cached: true`, 95/95 clean packages,
no helper errors and zero disagreements. Warm wall time was 660.27 seconds;
peak RSS was 3,668,044 KiB.

The warm attempt's initial 600-second wall allowance was corrected because the
trusted route repeats full Go analysis. That attempt was explicitly cancelled
(exit 130), is not counted as a result, and was restarted with the same
1,800-second wall allowance as cold. Neither attempt uses a heap override.

## Reproduction commands

Run the heavy commands through the pinned dev-server helper in a fresh mirror:

```sh
npm ci --ignore-scripts
npm run build
npx --no-install prettier --check src/graph/languages/go/resolve.ts test/graph-go-selection-cache.test.mjs
node --import ./test/isolated-config.mjs --test --test-concurrency=2 test/graph-go*.test.mjs
```

Use separate copies of the exact corpus pin for source-only and trusted offline
runs. Clear only each copy's rebuildable graph directory for a cold index; retain
it for warm. Source-only indexing uses:

```sh
env -u NODE_OPTIONS node dist/cli/main.js graph index --root "$PYM_SCRATCH/corpus" --json
```

For the unbounded diagnostic, retain the original base build before applying
C-73 and invoke its CLI with `--max-old-space-size=16384`. Before that cold run,
create its empty `SqliteGraphStore` with the fixed store's `projectId`, rather
than allowing another random project id. A larger heap is used only for this
reference. After both indexes terminate, compare:

```sh
python3 evidence/c-73/compare-stores.py \
  "$PYM_SCRATCH/corpus/.pymtheg/rebuildable/graph.sqlite" \
  "$PYM_SCRATCH/reference-corpus/.pymtheg/rebuildable/graph.sqlite"
```
