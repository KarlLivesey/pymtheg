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
| `resolved` (a target in the checkout)                  | `resolved`          | `to` = the project node.                                                              |
| `library` (one library target, `types.ts:133-137`)     | `library`           | `to` = null; `library` = ecosystem, unit, optional symbol and evidence. Never a project node. |
| `ambiguous` (a candidate set)                          | `ambiguous`         | Up to 16 candidate IDs, the true candidate count, `open` or `closed`, and the open reasons. Never collapsed to one target. |
| `unresolved`                                           | `unresolved`        | `to` = null.                                                                          |
| Needs code in a failed file                            | `failed`            | The failed files. The source or target file failed (`sourceStatus`/`targetStatus`, `types.ts:141-142`), or the module recorded `invalid` (Go: `resolve.ts:357-358`, `decision.ts:28-29`). |

- A candidate set is `closed` only when the language module records it as
  complete. Go records open reasons per link (`resolve.ts:351-356`,
  `decision.ts:41-52`). Where a module records no closure fact, the set is
  `open` with reason `closure-not-recorded`.
- Library links count as complete relationship coverage, consistent with D20
  (`docs/decisions.md:2364`). Relationship coverage is `complete` only when
  every edge is `resolved` or `library`; `ambiguous`, `unresolved` or `failed`
  make it `partial`. This replaces the v1 rule at `schema.ts:366-370`.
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
| `empty`            | A body with no statements (comments allowed).                                                |
| `fail-fast`        | The only statement is a stub call that **provably** resolves to a stub: Go builtin `panic` (the graph's `go-std` `builtin` target with `declared-builtin` evidence, `go/resolve.ts:1168-1182`), or Rust `todo!`, `unimplemented!` or `panic!` resolved as a `rust-std` library macro (`std` or `core`, `src/graph/languages/rust/library.ts:25`, `rust/resolve.ts:3306`). |
| `present`          | Any other body, including a stub call whose name could be shadowed or is unresolved.         |
| `unparsed`         | The file failed, or a macro rewrites the item (for example a procedural-macro attribute, `parse.ts:2571-2586`). |

- The graph never expands a macro (`src/graph/languages/rust/macro-rules.ts:2-5`),
  so an item that exists only in macro output has no node. A file with an
  item-position macro invocation that may add names has `partial` declaration
  coverage; OBS-5 settles which graph facts mark it.
- `present` is structural. It is never "implemented" or "conforms".
- The body facts (statement count, the single stub call's link) are not in
  the graph today. OBS-4 (Go) and OBS-5 (Rust) add them to the language
  modules' parse output, so the projector still does not reparse.

## Reader change

A binding records `observationId` but not the reader
(`workspace.ts:35-49`). Node IDs differ between readers, so a binding made
under one reader family finds no node under another, and today that compares
as `missing` when the file is covered (`workspace.ts:500-512`).

Rule: when the binding's reader family differs from the current
observation's, the binding is `unknown` with the reason "made under a
different reader; relink", never `missing`. The reader family is the reader
id without its version: `typescript-ast` (`src/implementation/typescript.ts:2816`),
`typescript-ast-partitioned` (`partitions.ts:545`) and the new graph reader.
New bindings record their reader family. For old bindings the comparison
reads it from the bound observation's `reader`.

## Route

Every graph observation records, per language, which route decided its
links:

- **default** (source-only): reads only the captured snapshot and runs no
  project code;
- **toolchain**: the opt-in route that runs the language's own build chain
  on a trusted project (`ToolchainRequest`, `types.ts:209-241`; D21, D22).

The route is part of the reader identity, so a change of route is a new
observation, not a silent change of meaning.

## Budgets

v1 bounds 10,000 files, 100,000 nodes and 1,000,000 edges
(`schema.ts:272-279`) and 16 MiB per expanded file part
(`src/implementation/part-codec.ts:14`, `part-codec.ts:32-35`). A projection
that would exceed a bound either refuses with the bound named, or returns a
partial observation that lists each left-out file in `omittedFiles` with a
reason (which already forces partial declaration coverage,
`schema.ts:297-308`). It never truncates silently. Whether restic and Vector
fit is measured in OBS-8, not assumed here.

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
| Library edges                  | Count as complete relationship coverage (D20).                                          |
| TypeScript parity              | Gaps against the TS reader are listed as narrower coverage, not a blocker. Example: the TS reader's lexical dependency facts and `written-by` edges (`schema.ts:38-133`) have no graph source yet. |
| restic and Vector budgets      | Measured in OBS-8.                                                                      |

## Chunks

| Chunk  | Scope                                                                                   |
| ------ | --------------------------------------------------------------------------------------- |
| OBS-1  | Observed graph v2 schema and validator beside v1.                                       |
| OBS-2  | Part codec v5 with explicit resolution; older parts still decode.                       |
| OBS-3a | Gap comparison reads v2: the reader-change rule and recorded reader family.             |
| OBS-3b | Gap comparison for v2 certainty: library, ambiguous and failed never become `missing`.  |
| OBS-4  | Go body facts in the Go module's parse output.                                          |
| OBS-5  | Rust body facts, including macro-generated items and macro-affected coverage.           |
| OBS-6a | Projector: nodes, IDs and kind tables from the store.                                   |
| OBS-6b | Projector: edges, certainty, budgets and route.                                         |
| OBS-7  | `observe --reader graph` CLI with explicit selection.                                   |
| OBS-8  | restic and Vector evidence: coverage, budgets and timings (observations).               |
| OBS-9  | MCP and Studio show graph observations.                                                 |
| OBS-10 | TypeScript parity probe: graph observation against the TS reader on the same files.     |
| OBS-11 | Whether the graph becomes the default TS reader: a later decision, from OBS-10's results. |

Each chunk's brief fixes its owned paths and its "done when". Support for
Go and Rust observation is advertised only after OBS-7 merges.
