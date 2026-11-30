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

These timings are observations, not correctness thresholds. The default V8
heap limit measured on the pinned Node 24.21.0 runtime is 4,496,293,888 bytes.

All three runs report 3,720 files, 255,636 symbols, 956,405 links, 191,618
unresolved links, 18,446 ambiguous links, 144,839 library links and the same two
failed files. The warm report has zero indexed/analyzed files and 3,720
unchanged files. Source-only runs report no toolchain route.

## Pending at draft publication

**Whole-store equivalence: pending.** The first diagnostic reference was created
with an independently generated SQLite project id. The strict comparator
correctly rejected the differing hashed symbol/link ids: file, context and
parse-failure rows were identical, but this is not a completed outcome/target
comparison. The original unbounded reference is being rerun cold with the fixed
store's explicit project id, initialized with zero graph rows. The comparison
will use [compare-stores.py](compare-stores.py), which streams every canonical
stored column, including candidates, library targets and failure markers. No
identity normalization or excluded outcome fields are used.

**Offline Go cold/warm: pending.** A separate exact-pin copy uses the production
trusted route, an isolated configuration/cache, `GOPROXY=off`, `GOSUMDB=off`,
`GOTOOLCHAIN=local`, and the default Node heap. It has reached final Go resolution;
no final result is claimed here.
