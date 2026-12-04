# OBS-0 · Go and Rust code observation is a projection of the code graph

Documents only. This fragment records a decision; a later ledger chunk folds
it into `docs/decisions.md` and `docs/support.md` (build plan, rule 5). No
code changes here, and no support level changes until OBS-7 ships.

## Decision

**Decided (manager, 4 December 2026, from the approved plan):** Pymtheg
observes existing Go and Rust code (and later TypeScript) by projecting the
code-graph store into an observed graph. It does not add a second parser per
language.

- The projection reads one source snapshot from the store: file texts and
  hashes (`GraphFile`, `src/graph/types.ts:57-62`), symbols
  (`GraphSymbol`, `types.ts:63-69`), links with their decisions
  (`GraphLink`, `types.ts:125-143`) and library targets (`types.ts:105-124`).
  It never reparses a file. The `ProjectIR` rule in `AGENTS.md` (one snapshot,
  no reparse, no conflicting semantics) applies to observation too.
- Observation makes **no behaviour-conformance claim**. Effects, resource
  ownership and call outcomes are out of scope. "Body present" proves only
  that a body exists (as `docs/support.md:1885` already says for TS/JS).

**Why:** the graph already decides targets, library links, candidate sets
and failures for Go and Rust, with an opt-in toolchain route. A separate
observation parser would disagree with it, and the plan/code gap view would
then report a second, conflicting answer for the same code.

**Rules out:** a regex or tree-sitter reader inside `src/implementation/`;
collapsing an ambiguous link to one target; treating a failed file or a
reader change as "missing".

## Core rule: never one in-memory graph

**Decided (manager, 4 December 2026, owner direction: "fundamentally you
shouldn't be loading the whole program in memory"):** a graph-projected
observation is never built as one in-memory object. Peak memory scales with
the largest file or page, not with the size of the project.

- **Streamed per file.** The projector reads the code-graph store file by
  file, inside one consistent store read, so every part comes from the same
  index state. It produces one part per file, validates it and writes it
  before reading the next. The store already groups several statements into
  one read snapshot (`src/graph/store.ts:94-99`), but that helper is private
  and there is no per-file streaming read yet. OBS-6a adds one.
- **Only a completed index.** A consistent read can still mix files from
  different runs while an unfinished run's mark is present: such a run may
  have replaced some files' records and not others
  (`src/graph/store.ts:1670-1676`). In the same read transaction as the
  projection, OBS-6a checks that no `index-run` mark exists and that the
  completion record is present, as `graphCommandState` does
  (`store.ts:1573-1583`, `store.ts:802-806`). If the index is unfinished, the
  projection is refused with that reason and gives no definite answers.
- **Per-part validation replaces whole-graph validation.** Each part is
  checked alone: spans inside its file, hashes and byte counts, and edges
  whose source is in the part. Uniqueness and cross-file facts come from the
  store, not from sets built over all nodes. Node IDs are unique because the
  graph's `(path, kind, identity, ordinal)` is unique (see Node identity). An
  edge's project target exists because the store holds that symbol, which
  the projector looks up by ID for the file's own targets
  (`symbolReferences`, `src/graph/types.ts:498`). This replaces, for v2, the
  checks in `validateObservedGraphProvenance` that build node and file sets
  over the whole graph (`src/implementation/schema.ts:280-284`,
  `schema.ts:371-377`).
- **Consumers read by query.** Gaps, comparison, relationship differences,
  dependency fingerprints and paging read only the bound nodes and their
  edges, or one page, through queries. None of them loads every node or
  edge.
- **Tests.** OBS-6 (the projector) and OBS-7 (the CLI) each include a test or
  measurement showing that memory does not grow with file count. The test is
  deterministic: it counts the nodes held at once (for example, the largest
  part in memory stays the same while the file count rises). It does not use
  timing.

### How the existing part storage fits

Stored observations are already split one part per file, at
`.pymtheg-code-parts/<hash of path>.json` (`src/implementation/storage.ts:106`),
in the per-file codec (`part-codec.ts`). v2 keeps that layout. What it
changes is everything around the parts that still handles the whole graph:

| Today (v1)                                                                                     | v2                                                                                  |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `observationDocuments` takes a whole `ObservedGraph` and partitions it (`storage.ts:60-92`).    | Parts arrive one at a time from the projector and are written as they come.         |
| The manifest keeps global node, edge and diagnostic order as runs across parts (`storage.ts:52-55`, `storage.ts:88-92`, `storage.ts:115`). | No global order runs: the order is file order, then order within each part.           |
| `decodeObservation` decodes every part and rebuilds one graph, then validates it whole (`storage.ts:135-196`). | Parts are read by path, one at a time or by query.                                  |
| The architecture store passes a version's documents as one array (`storage.ts:135-137`; callers include `workspace.ts:170`, `src/architecture/history.ts:161`). | Part-at-a-time access. OBS-2 settles where v2 parts are stored, keeping checkpoints and history export lossless. |

### Known gap: the TS reader still holds whole graphs

The existing TypeScript reader still builds whole graphs in memory. It
builds one `ObservedGraph` (`src/implementation/typescript.ts`), writes it
through `observationDocuments` (`src/implementation/capture-child.ts:28`),
and its consumers iterate every node or edge: `comparison.ts:28-48`,
`relationship-difference.ts:28`, `dependencies.ts:16-20`,
`dependencies.ts:116-118`, and `workspace.ts:74`, `workspace.ts:272` and
`workspace.ts:418`. This is a recorded gap, not a pattern to copy. It is
removed when TypeScript observation moves onto the graph (OBS-11). Until
then, v1 behaviour is unchanged.

The TypeScript compiler's own `Program` is the one stated exception. It holds
the whole program in memory where type-checking needs it, because that is
how the compiler resolves types. The exception covers only the compiler's
`Program` during analysis. It never covers the observation built from it.

## Node identity

`lang:path#kind:identity[@ordinal]`

| Part       | Source                                                                                   |
| ---------- | ---------------------------------------------------------------------------------------- |
| `lang`     | The language module id (`go`, `rust`).                                                   |
| `path`     | Project-relative POSIX path of the symbol's file.                                        |
| `kind`     | The graph symbol kind (the `languageKind` below), not the observed kind.                 |
| `identity` | The graph's position-independent identity, e.g. `(*B).String` (`types.ts:24`).           |
| `@ordinal` | Only when the graph ordinal is above 0.                                                  |

The graph numbers ordinals per file within each `(kind, identity)` group
(`src/graph/identity.ts:19-36`), so path, graph kind, identity and ordinal
are unique within a snapshot. The ID is readable and stable across machines;
the graph's own `symbol:<digest>` ID (`identity.ts:35`) is not exposed in
observations. `%`, `#` and `@` inside `path` or `identity` are
percent-encoded so the ID splits unambiguously.

Ordinals are local to one snapshot. The graph numbers them by position
within each `(kind, identity)` group (`identity.ts:19-36`), so adding or
removing an earlier member renumbers the rest. Two cases real code writes:

- Go allows several `func init()` in one file, all with identity `init`
  (`src/graph/languages/go/extract.ts:632`).
- Rust gives `#[cfg(unix)] fn f()` and `#[cfg(windows)] fn f()` the same
  identity, because identity is scope plus name
  (`src/graph/languages/rust/parse.ts:2547-2550`).

After such an edit, a binding to `f@1` finds no node although the
declaration still exists. A binding to `f` (ordinal 0) finds a node that may
be a different declaration. So a node whose `(path, kind, identity)` group
has more than one member carries `sharedIdentity: true`. For such a node an
ID match is not evidence of continuity, and an ID miss is not evidence of
absence (see Binding continuity).

## Node kinds

Each observed node keeps the graph kind as `languageKind`. Observed kinds stay
a small shared set; observed graph v2 adds `field`, `macro` and `impl` to the
v1 set (`src/implementation/schema.ts:178-186`).

| Language | Graph kind                                          | Observed kind | Where the graph sets it                       |
| -------- | --------------------------------------------------- | ------------- | --------------------------------------------- |
| Go       | `file`                                              | `module`      | `src/graph/languages/go/extract.ts:280-287`   |
| Go       | `function`                                          | `function`    | `extract.ts:632`                              |
| Go       | `method` (receiver or interface method)             | `method`      | `extract.ts:677`, `extract.ts:890-893`        |
| Go       | `struct`, `type`, `alias`                           | `type`        | `extract.ts:740-751`                          |
| Go       | `interface`                                         | `interface`   | `extract.ts:740-751`                          |
| Go       | `field`                                             | `field`       | `extract.ts:812-815`, `extract.ts:849-852`    |
| Go       | `var`, `const`                                      | `binding`     | `extract.ts:982-985`                          |
| Rust     | `module` (the file, and `mod` items)                | `module`      | `src/graph/languages/rust/parse.ts:429-436`, `parse.ts:327-341` |
| Rust     | `function`                                          | `function`    | `parse.ts:327-341`                            |
| Rust     | `method` (a function in an `impl` or `trait`)       | `method`      | `parse.ts:2550-2555`                          |
| Rust     | `struct`, `enum`, `type`                            | `type`        | `parse.ts:327-341`                            |
| Rust     | `variant`                                           | `field`       | `parse.ts:327-341`                            |
| Rust     | `trait`                                             | `interface`   | `parse.ts:327-341`                            |
| Rust     | `const`, `static`                                   | `binding`     | `parse.ts:327-341`                            |
| Rust     | `macro`                                             | `macro`       | `parse.ts:327-341`                            |
| Rust     | `impl`                                              | `impl`        | `parse.ts:327-341`, `parse.ts:2542-2544`      |

A graph kind not in this table is refused by the projector with a stated
reason. It is never mapped by guesswork, and it makes declaration coverage
for that file partial.

## Edge kinds

Each observed edge keeps the graph link kind as `graphKind`. v2 adds
`implements` and `uses-macro` to the v1 set (`schema.ts:209-216`).

| Language | Graph link kind              | Observed kind | Where the graph sets it                                              |
| -------- | ---------------------------- | ------------- | -------------------------------------------------------------------- |
| Go       | `contains`                   | `contains`    | `extract.ts:418`                                                     |
| Go       | `imports`                    | `imports`     | `extract.ts:594-597`                                                 |
| Go       | `calls`                      | `calls`       | `extract.ts:1881-1941`                                               |
| Go       | `references`                 | `references`  | `extract.ts:1861`, `extract.ts:1959`, `extract.ts:2071-2081`         |
| Go       | `receiver`, `embeds`         | `uses-type`   | `extract.ts:687`, `extract.ts:863`, `extract.ts:927`                 |
| Go       | `implements` (analysis)      | `implements`  | `src/graph/languages/go/resolve.ts:3798`                             |
| Rust     | `contains`, `modules`        | `contains`    | `parse.ts:2860`, `parse.ts:2874`                                     |
| Rust     | `imports`                    | `imports`     | `parse.ts:536`, `parse.ts:2880`                                      |
| Rust     | `calls`                      | `calls`       | `parse.ts:2423`, `parse.ts:2465`, `parse.ts:2999`, `parse.ts:3051`   |
| Rust     | `values`, `patterns`         | `references`  | `parse.ts:3113`, `parse.ts:466-468`                                  |
| Rust     | `types`                      | `uses-type`   | `parse.ts:3162`                                                      |
| Rust     | `implements`                 | `implements`  | `parse.ts:2866`                                                      |
| Rust     | `macros`                     | `uses-macro`  | `parse.ts:2927`, `parse.ts:3273`                                     |

`written-by` (v1) is a TypeScript reader fact with no graph source; graph
observations do not emit it. An unmapped link kind is refused, as for nodes.

## Certainty

v1 has only `resolved` and `unresolved`, and an edge is resolved exactly when
`to` is set (`schema.ts:217`, `schema.ts:371-377`). v2 carries the graph's
decision explicitly.

| Graph decision                                         | Observed resolution | What the edge carries                                                                 |
| ------------------------------------------------------ | ------------------- | ------------------------------------------------------------------------------------- |
| `resolved` (a target in the checkout)                  | `resolved`          | `to` = the target's observed ID, and its availability (below).                        |
| `library` (one library target, `types.ts:133-137`)     | `library`           | `to` = null; `library` = ecosystem, unit, optional symbol and evidence. Never a project node. |
| `ambiguous` (a candidate set)                          | `ambiguous`         | Up to 16 candidate IDs (each with its availability), the true candidate count, `open` or `closed`, and the open reasons. Never collapsed to one target. |
| `unresolved`                                           | `unresolved`        | `to` = null.                                                                          |
| Needs code in a failed file                            | `failed`            | The failed files. Either the source or target file failed (`sourceStatus`/`targetStatus`, `types.ts:141-142`), or the module stored the link as `invalid-code` with `cause.files`, even with no failed target linked. Go stores `reason: "invalid-code"` (`src/graph/languages/go/index.ts:395-397`, from `invalid` at `go/resolve.ts:358-359`); Rust stores `uncertainty: "invalid-code"` (`src/graph/languages/rust/index.ts:1181-1191`). |

- A candidate set is `closed` only when the language module records it as
  complete. Go records open reasons per link (`resolve.ts:351-356`,
  `decision.ts:41-52`). Where a module records no closure fact, the set is
  `open` with reason `closure-not-recorded`.
- **Library edges and D20** (`docs/decisions.md:2364-2377`). A library edge
  counts toward complete relationship coverage when its target names the
  symbol, or when the unit is the whole referent: an `imports` edge to a whole
  module (Go `import "pkg"`, Rust `use x;` or `extern crate x;`). A
  unit-only target (no `symbol`, `types.ts:110-111`) on any other link names
  only its package. It stays Level 1 and makes relationship coverage
  `partial`.
- **Assumptions.** A graph decision can rest on a stated assumption: Rust
  marks links with `assumes`, for example `rust-external-macro-name`
  (`rust/index.ts:1173-1180`, `src/graph/languages/rust/macro-scope.ts:24`).
  A `resolved` or `library` edge with an assumption carries it as
  `assumptions` and is never reported as proven. Relationship coverage has
  three values in v2: `complete` (every counted edge proven),
  `complete-with-assumptions`, and `partial`. This matches D20's separate
  count of assumption-marked links.
- Relationship coverage is `partial` when any edge is `ambiguous`,
  `unresolved`, `failed`, or unit-only as above. This replaces the v1 rule at
  `schema.ts:366-370`.
- **Target availability.** A proven target need not be a node of this
  observation. The projector still builds the target's observed ID, because
  the ID uses the graph kind, not the observed kind. For that it needs the
  target's file, kind, identity and ordinal. The store's current lookup
  returns only ID, file, key and status (`symbolReferences`,
  `store.ts:1149-1163`), so OBS-6a adds a by-ID read of those fields. Each
  resolved target and candidate carries one of four availabilities:

  | Availability        | When                                                         |
  | ------------------- | ------------------------------------------------------------ |
  | `observed`          | The target is a node in this observation.                    |
  | `outside-selection` | The target's file was not selected.                          |
  | `omitted`           | The target's file is in `omittedFiles` (an oversized part).  |
  | `unmapped-kind`     | The target's graph kind has no observed kind, so no node.    |

  The edge keeps its resolution, because the graph proved the target. The
  observation reports target coverage separately: `complete` only when
  every target is `observed`, otherwise `partial` with a count per
  availability. A consumer that asks for a target that is not `observed`
  gets "not in this observation", never "missing".
- A file whose parse status is `failed` (`types.ts:14`) has unknown
  declarations, never missing ones. Go extracts symbols only from valid files
  (`extract.ts:288-289`), so a failed Go file has no declarations to observe.
  Its file coverage is `partial`, so a bound declaration in it compares as
  `unknown` (the current rule at `src/implementation/workspace.ts:500-512`).

## Body categories

The same five v1 categories (`schema.ts:190-196`), with these rules.

| Category           | When                                                                                         |
| ------------------ | -------------------------------------------------------------------------------------------- |
| `declaration-only` | No body: a Go function without a body, a Rust `function_signature_item`, and every non-callable node. |
| `empty`            | A body with no statements and, in Rust, no tail expression (comments allowed). `fn f() -> u32 { 42 }` is `present`. |
| `fail-fast`        | The body's only content is a stub call: the only statement, or in Rust the tail expression of an otherwise empty block (`{ todo!() }`). The call must **provably** resolve, with no assumption, to a stub: Go builtin `panic` (the graph's `go-std` `builtin` target with `declared-builtin` evidence, `go/resolve.ts:1168-1182`), or Rust `todo!`, `unimplemented!` or `panic!` resolved as a `rust-std` library macro (`std` or `core`, `src/graph/languages/rust/library.ts:25`; the implicit prelude for an unqualified `todo!` is at `rust/resolve.ts:7033-7036`). |
| `present`          | Any other body, including a stub call whose name could be shadowed, is unresolved, or resolves only under an assumption. |
| `unparsed`         | The file failed, or a macro rewrites the item (for example a procedural-macro attribute, `parse.ts:2571-2586`). |

- The graph never expands a macro (`src/graph/languages/rust/macro-rules.ts:2-5`),
  so an item that exists only in macro output has no node. A file with an
  item-position macro invocation that may add names has `partial` declaration
  coverage; OBS-5 settles which graph facts mark it.
- `present` is structural. It is never "implemented" or "conforms".
- The body facts (statement count, the single stub call's link) are not in
  the graph today. In Rust the statement count includes the tail expression. OBS-4 (Go) and OBS-5 (Rust) add them to the language
  modules' parse output, so the projector still does not reparse.

## Binding continuity

A binding records `observationId` but not the reader
(`workspace.ts:35-49`). Node IDs differ between readers, so a binding made
under one reader family finds no node under another. Today that compares as
absent in a covered file on both comparison paths: the gap list
(`workspace.ts:500-512`) and the link comparison
(`src/implementation/comparison.ts:63-77`).

**Reader families.** The reader family is the reader ID without its
version. TypeScript is one family, `typescript-ast`
(`src/implementation/typescript.ts:2816`). The family also covers the
partitioned reader ID `typescript-ast-partitioned` (set at
`src/implementation/partitions.ts:555`). The partitioned reader is the
automatic fallback when a whole capture cannot run
(`src/implementation/capture.ts:151-168`). It runs the same reader on each
partition and joins the results through `combinePartitions`
(`partitions.ts:34-38`, `partitions.ts:70`), so declaration node IDs are the
same in both capture modes. Synthetic `binding-write` nodes are the
exception. Their IDs use an ordinal counted per capture for each written
binding (`typescript.ts:1434-1436`). Writes to the same imported binding
from two files can be `@0` and `@1` in a full capture, but both `@0` in
separate partitions. The graph reader is a second family.

**What a binding records.** New bindings record their reader family and
whether their node had `sharedIdentity`. For old bindings, the comparison
reads both from the bound observation (its `reader`, and the bound node's
group in it).

**Rules.** Both comparison paths apply them in this order, and the first
that applies decides:

1. **Bound observation gone.** If the bound observation cannot be found, the
   binding is `unknown`, never `missing`, even when the current ID matches.
2. **Synthetic TS node across capture modes.** If the bound node is a
   synthetic `binding-write` node and the capture mode (full or
   partitioned) differs between the bound and current observations, its
   continuity is unproven. The binding is `unknown, relink`, even when the
   ID matches.
3. **Shared identity.** This applies if the bound node had `sharedIdentity`,
   or its ID carries `@ordinal`, or the current node with that ID has
   `sharedIdentity`.
   - **Found:** the binding holds only if the node's declaration hash and
     body hash both equal the binding's (`workspace.ts:42-43`). Otherwise
     it is `unknown, relink`.
   - **Not found, same reader family:** it is `missing` only when no node
     of that `(path, kind, identity)` group is left and the file is covered.
     Otherwise it is `unknown, relink`.
4. **Node found:** the binding compares as today.
5. **Node not found, different reader family:** the binding is `unknown`,
   with the reason "made under a different reader; relink", never
   `missing`. Reader-family relinking applies only when the node lookup
   fails.
6. **Node not found, same reader family:** today's rule. It is `missing` in
   covered scope, otherwise `unknown`.

## Route

Every graph observation records, per language, which route decided its
links:

- **default** (source-only): reads only the captured snapshot and runs no
  project code;
- **toolchain**: the opt-in route that runs the language's own build chain
  on a trusted project (`ToolchainRequest`, `types.ts:209-241`; D21, D22).

The route is part of the reader identity, so a change of route is a new
observation, not a silent change of meaning.

## Size limits

**Decided (manager, 4 December 2026, owner query):** graph-projected
observations (v2) have **no whole-graph count or byte cap**. Their size is
bounded only by what the code graph itself indexes. Reads stay bounded per
request by the existing paging: every implementation query takes
`limit` 1–100 with an offset (`src/implementation/protocol.ts:8`,
`protocol.ts:43`, `protocol.ts:70`, `src/implementation/comparison-protocol.ts:10`).

**Why:** the fixed caps below are leftovers from the in-memory TS reader.
Applied to graph projection, they would refuse ordinary large projects that
the code graph already indexes (Vector, TiKV, microsoft/TypeScript).

| Cap                                         | Where                                                        | Graph projection (v2)          |
| ------------------------------------------- | ------------------------------------------------------------ | ------------------------------ |
| 10,000 files, 100,000 nodes, 1,000,000 edges | `schema.ts:136`, `schema.ts:157`, `schema.ts:201`, `schema.ts:235`, `schema.ts:272-279` | Not applied                    |
| 10,000 selected files                       | `src/implementation/capture.ts:46-49`, `src/implementation/typescript.ts:23-24` | Not applied                    |
| 32 MiB of source in total                   | `capture.ts:113-116`, `typescript.ts:38-39`                  | Not applied                    |
| 2 MiB per file                              | `src/shared/source-limits.ts:2` (used outside `src/graph/`, e.g. `capture.ts:99`) | Not applied (see below)        |
| 64 MiB per stored code version, 10,000 parts | `storage.ts:96-100`, `storage.ts:124-130`, `storage.ts:155-160`, `src/architecture/limits.ts:5`, `limits.ts:10`, `storage.ts:51` | Not applied                    |
| History export and import: 64 MiB archive, 64 MiB per revision, 10,000 revisions, 512 MiB retained | `src/architecture/history.ts:119-122`, `history.ts:147-150`, `limits.ts:6-7`, `limits.ts:11` | Not applied; OBS-2 provides it |

- **Per file.** The graph has no per-file byte limit of its own: the indexer
  reads each claimed file whole (`src/graph/indexer.ts:251-253`), and
  `sourceFileByteLimit` is not used anywhere under `src/graph/`. So the 2 MiB
  rule does not apply to graph projection: a file the graph indexed is
  observed. This claim covers graph projection only; other readers keep the
  limit.
- **Stored parts.** A retained observation stores one part per file, bounded
  at 16 MiB expanded (`src/implementation/part-codec.ts:14`,
  `part-codec.ts:32-35`). That is a storage format limit, not a project cap.
  A file whose part would exceed it is left out with a reason in
  `omittedFiles`, which makes declaration coverage partial
  (`schema.ts:297-308`). The rest of the observation is kept, and nothing is
  dropped silently.
- **History.** v2 observations must export and import with architecture
  history at any size the graph indexes. Today's history limits would refuse
  them. OBS-2 owns this, with checkpoints and history export kept lossless.
- **v1 and the TS reader keep their caps for now.** Every v1 graph and every
  TS-reader capture is validated exactly as today.
- OBS-1 implements this: v2 validation has no whole-graph count cap, and a
  test validates a synthetic v2 graph with more than 100,000 nodes.
- OBS-8 records restic and Vector sizes and timings as observations, not as
  pass/fail limits.

## Schema and codec

- **Observed graph v2** (`pymtheg.observed-graph/v2`) is added beside v1. v1
  stays readable and every v1 fixture stays valid. v2 adds `languageKind`,
  `graphKind`, the five-value `resolution`, `library`, the bounded candidate
  set, the route and the new node and edge kinds.
- **Part codec v5** (`pymtheg.observed-file/v5`) encodes resolution
  explicitly. v4 has no resolution field and derives it from `to === null`
  (`part-codec.ts:250`), which cannot tell `library`, `ambiguous`,
  `unresolved` and `failed` apart. v2–v4 parts still decode as today.

## Defaults settled by the manager

| Question                       | Default                                                                                 |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| What gets observed             | Explicit selection: listed files, `--directory`, or one whole language. `--directory` today applies only to `--list` (`src/implementation/cli.ts:74-76`); OBS-7 widens it. |
| Library edges                  | Count as complete relationship coverage when they name the symbol or the unit is the whole referent (D20); unit-only member links stay `partial`. |
| TypeScript parity              | Gaps against the TS reader are listed as narrower coverage, not a blocker. Example: the TS reader's lexical dependency facts and `written-by` edges (`schema.ts:38-133`) have no graph source yet. |
| Size                           | No whole-graph cap on v2; bounded by what the graph indexes, and paged per read (see Size limits). |

## Chunks

| Chunk  | Scope                                                                                   |
| ------ | --------------------------------------------------------------------------------------- |
| OBS-1  | Observed graph v2 schema and validator beside v1, with no whole-graph count cap; a test validates a synthetic v2 graph above 100,000 nodes. |
| OBS-2  | Part codec v5 with explicit resolution, and v2 part storage written and read one part at a time, including history export and import beyond today's archive and revision caps; older parts still decode. |
| OBS-3a | Binding continuity on both comparison paths (`workspace.ts:500-512`, `comparison.ts:63-77`), with the six rules in order: missing bound observation, synthetic TS nodes across capture modes, shared identity (hash check when found, group check when not found), and reader family. New bindings record their reader family and `sharedIdentity`; old ones read both from the bound observation. |
| OBS-3b | Gap comparison for v2 certainty: library, ambiguous, failed and unavailable targets never become `missing`. |
| OBS-4  | Go body facts in the Go module's parse output.                                          |
| OBS-5  | Rust body facts, including macro-generated items and macro-affected coverage.           |
| OBS-6a | Projector: a per-file streaming store read under one snapshot, refused on an unfinished index; a by-ID symbol read for target IDs; nodes, IDs, `sharedIdentity` and kind tables. Includes the memory-does-not-grow test. |
| OBS-6b | Projector: edges, certainty (failed, assumptions, D20 unit-only), target availability, oversized-part omissions and route. |
| OBS-7  | `observe --reader graph` CLI with explicit selection, and a memory-does-not-grow test or measurement through the CLI. |
| OBS-8  | restic and Vector evidence: coverage, sizes and timings (observations).                 |
| OBS-9  | MCP and Studio show graph observations.                                                 |
| OBS-10a | TypeScript graph projection: kind and edge tables and body facts for the TypeScript graph module (`src/graph/languages/typescript/`). |
| OBS-10b | TypeScript parity probe: graph observation (OBS-10a) against the TS reader on the same files. |
| OBS-11 | Whether the graph becomes the default TS reader: a later decision, from OBS-10b's results. Removes the TS reader's whole-graph memory gap. |

Each chunk's brief fixes its owned paths and its "done when". Support for
Go and Rust observation is advertised only after OBS-7 merges.
