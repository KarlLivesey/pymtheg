# Versioned plan, existing code and gap graphs

Karl requires a graph of the planned system, a graph of what exists in the
repository, and a readable comparison across selected versions. This is an
addition to the release scope. Existing architecture history and manual
`implemented` labels do not satisfy it.

## Current capability and acceptance boundary

The workspace retains independent plan and code versions, explicit many-to-many
links, scoped graph/list views, per-link code review and simultaneous gap states.
The observed-code reader currently supports TypeScript and JavaScript; native
Rust, Go and Apex readers and generic reader plugins are not delivered. Code
body presence, stubs, signature differences and missing/unknown coverage stay
separate from behavioural conformance, which is not claimed.

Current tests and the 101-journey GUI record are linked from the
[current completion audit](current-completion-audit.md). Whole-product readiness
remains under independent review. The staged decisions below are retained as
history; older “planned” notes do not override this capability summary.

## Entities and evidence

- **Plan version:** an immutable architecture checkpoint plus the selected
  `.pym` snapshot. Existing IDs, source contracts and requirement links remain
  authoritative for intent.
- **Implementation version:** an immutable observation of selected repository
  files, their exact hashes, language-reader version, scope and optional Git
  commit. A dirty tree gets its own content identity; wall-clock order never
  defines equality or lineage.
- **Observed node:** a file-relative declaration identity, kind, qualified name,
  signature, body category and source span. Empty bodies, fail-fast stubs,
  declaration-only interfaces and actual body presence remain distinct facts.
- **Observed edge:** call, import, containment or type relationship, with a source
  span and resolution status. Dynamic or external targets remain unresolved;
  missing edges must not imply missing behaviour if the reader cannot resolve it.
- **Binding:** an explicit, revision-bound relation from a planned entity to an
  observed entity. Similar names are suggestions, not confirmed identity.
- **Gap:** no binding, missing bound entity in covered scope, declaration/stub,
  source change since accepted evidence, contract mismatch, unresolved coverage,
  or evidence requiring review. Code presence is not a behavioural proof.

## First implementation decisions

1. Add a language-neutral observed-graph schema and provider boundary. Existing
   output plugins remain separate: emitting code is not observing code.
2. Use the TypeScript compiler's parser and symbol resolver for the first real
   TypeScript/JavaScript reader. Do not approximate source declarations with
   regexes. Other languages can import the same observation schema; native
   readers must publish their support and uncertainty before being advertised.
3. Capture selected files once, then analyse their immutable text in an owned
   worker. Never execute the target project. Reader cancellation terminates the
   worker; partial discovery/parsing stays visible and cannot establish absence.
4. Preserve observations in the existing lossless architecture store and history
   export. Bindings and accepted implementation evidence belong to plan versions;
   refreshing code does not acknowledge a changed implementation automatically.
5. Separate node presence, signature evidence and behavioural evidence. Existing
   compiler-input generation may supply signature-check evidence only when a
   real check and its exact inputs are retained.
6. CLI and MCP expose the same snapshots and paged graphs/gaps. GUI presents
   Plan / Existing code / Gaps with independently selected version labels,
   scoped counts and accessible list alternatives to every graph interaction.
7. Default graph display is scoped to a selected component with bounded expansion.
   Do not render an entire large repository or compare every node pair.

## First probes and acceptance

| Probe | Required observation |
|---|---|
| Two files with renamed imports and a class method | Real declarations, source spans and resolved call edges from the parser |
| Declaration, empty body, fail-fast body and ordinary body | Four distinct body facts; none labels business behaviour proved |
| Same bytes on another machine | Relative IDs and identical content snapshot identity |
| One syntax-broken file next to a complete file | Partial coverage identified; complete file remains inspectable |
| Planned node bound to a deleted or excluded source | Missing only for covered scope; excluded/failed scope stays unknown |
| Code changes after a version was accepted | Old observation stays readable; gap appears against the new snapshot |
| Status says implemented but no code binding exists | Visible unconfirmed claim, not a completed implementation |
| TypeScript, Rust, Go and external provider imports | Shared schema; unsupported native readers are explicit |
| 10,000-node plan and observation | ID-indexed matching and bounded graph neighbourhoods, no all-pairs pass |
| CPU-heavy parse cancelled / files change mid-capture | Owned cleanup and stale evidence, never a complete observation |

## Delivery ledger

- Implemented first slice: observed-graph schema, real TS/JS parser/resolver,
  immutable explicit-file capture in an owned child process, and `pymtheg observe`.
  The first self-observation resolves real calls in the contract pipeline.
  Declaration and relationship coverage are separate; external calls remain
  unresolved. This slice is not yet the complete planned-versus-existing UI.
- Implemented and exercised: persistence, explicit many-to-many bindings, gap comparison, independent version selectors.
- Implemented and exercised: GUI graph/list views and MCP paging/agent workflow.
- Planned: Go and Rust observation as a projection of the code graph (OBS-0,
  below), then generic provider import.
- Existing and retained: architecture checkpoint history, source contracts,
  source-linked plans, explicit compiler-check generation and underlying audits.

No 9.5 rating has been assigned. The current summary above and completion audit
distinguish implemented capabilities from deliberately unsupported readers and
unverified usability.

## Persistence and comparison decision (next slice)

Store the active observation and explicit bindings as internal native architecture
documents, covered by the existing atomic checkpoint/history/archive machinery.
Each observation creates a named checkpoint; older code graphs stay readable in
those checkpoints. A binding stores the selected plan's semantic content hash,
observed declaration/body hashes and observation identity. It is never inferred
from a similar name. Document refreshes preserve these native records.

The initial comparison reports unlinked plan, missing observed declaration in
covered scope, unknown coverage, declaration/empty/fail-fast body, code body
present, changed plan, or changed code. “Body present” is a structural observation,
not “implemented correctly”. Contract-equivalence across source languages and
behavioural conformance remain separate evidence, not inferred from a binding.
The GUI must show independently selected plan/code checkpoint names, source
coverage and a list alternative to its scoped graph. CLI/MCP page the same model.

### Working vertical slice

The named code snapshot and explicit plan/code links now persist in native
architecture documents and survive restart/history export. CLI `observe --retain`
retains a code version; Studio offers Planned system / Existing code / Implementation
gaps and independent checkpoint selectors. MCP exposes paged `read_implementation`
plus explicit metadata-writing capture/link tools. Source remains unchanged.

The first real browser journey captures a stub, links a requirement, captures an
implementation edit, then selects the earlier code version. Its states are
`fail-fast` and `code-changed`, not verified. That journey and automated axe check
pass; source-body review and subsequent refinements need their own final evidence.
Multiple-link add/remove, keyboard/narrow layout and version-switch journeys now
pass; graph queries run in an owned cancellable worker. Broader imported-history,
large-project discovery, additional reader/provider support and full linking-form
recovery remain open. No readiness score is assigned.

Each plan may retain up to 20 explicit declaration bindings (100,000 total).
An unfinished or changed part keeps the aggregate gap visible. New links record
an intent hash that includes design content and semantic source expectations;
status and administrative review metadata do not create false implementation drift.
Legacy links retain their old entity hash until explicitly renewed.

## Choosing source in a rolling project

The next capture improvement is a read-only, paged candidate-file inventory.
It lists regular TS/JS paths without reading or executing their contents; it is
not an implementation observation and must not imply that listed files parse.
Walk the requested project-relative directory breadth-first, skip dependency,
generated and hidden directories using the shared directory policy, and do not
follow discovered symlinks. Explicit captures remain available for excluded paths.

Bound file, directory and directory-entry counts, yield cooperatively and close
directory handles on cancellation. Return the exact counts and explicit warnings
when discovery is incomplete. A session-pinned inventory supports filtering and
paging without rescanning or silently mixing two inventories. Selection remains
explicit and the existing capture revalidates each selected file's bytes.

## Live source versus retained comparisons

A graph compares its selected saved plan and code checkpoints. Editing a linked
`.pym` contract on disk raises a live Needs attention item; it does not rewrite
the expectations recorded in an older plan. Explicitly accepting that contract
change updates the plan's intent, which marks its existing code link as changed.
An older selected checkpoint remains readable with its original comparison.
“Body present” means only that a body was observed, never that it conforms.

`plan-source-code-journey.test.mjs` exercises this full path through the production
service: link plan/source/code, edit a transitive input type, inspect attention,
accept the source change, see implementation drift, restart, and reopen the
original versions. Reads leave the stored history and implementation untouched.


New v9 captures also record lexical module bindings and observed dependencies.
A reviewed link can show **Dependency changed** when a constant or transitively
resolved callee changes while the linked function stays the same. The comparison
shows retained before/after dependency excerpts. Accepting the current link renews
only its review. This covers captured lexical references and resolved calls/types;
dynamic, external and cross-partition dependencies remain unknown. Older links
start this tracking only after a fresh capture and explicit review.


Receiver annotations and casts are not runtime target identities. Their method
calls, typed spreads, getter-returned functions, replacement constructors and
virtual/inherited receivers remain conservative where the actual callable cannot
be established. An isolated parse partition does not assume a `this` receiver has
no overriding class elsewhere. Static function initializers and ordinary concrete
object/class calls retain their controls. These limits affect relationship coverage,
not retained declaration/source completeness.

## Go and Rust observation from the code graph (decided, OBS-0)

Go and Rust code is observed by projecting the code-graph store, not by a
second parser. The decision, its kind and certainty tables and the chunk list
are in [docs/changes/OBS-0.md](changes/OBS-0.md); a ledger chunk folds it into
the decision ledger and support matrix.

- One snapshot: the projection reads the store's file texts and hashes,
  symbols, links and library targets, and never reparses.
- Never one in-memory graph: the projector streams one file at a time from a
  single consistent store read of a completed index (refused while an index
  run is unfinished), and validates and writes each per-file part
  before the next. Store identity and lookups replace whole-graph validation,
  and consumers read bound nodes or a page by query. Peak memory scales with
  the largest file or page. OBS-6 and OBS-7 each test that held nodes do not
  grow with file count. The TS reader still builds whole graphs, a known gap
  removed at OBS-11. The TypeScript compiler's `Program` is the one stated
  exception, only while type-checking needs it.
- IDs are `lang:path#kind:identity[@ordinal]`. Each node keeps its graph kind
  as `languageKind`; each edge keeps its link kind as `graphKind`.
- Certainty is carried, not flattened: `resolved`, `library` (outside the
  project, never a project node), `ambiguous` (up to 16 candidates, a count,
  open or closed and why), `unresolved` and `failed` (including links the
  module stored as `invalid-code`). A failed file's declarations are
  unknown, never missing. Assumption-marked links are never reported as
  proven. A proven target outside the observation keeps its ID and is
  marked as outside the selection, omitted, or of an unmapped kind.
- Body categories stay the five v1 values. A Rust tail expression counts as
  content, so `{ 42 }` is `present`. `fail-fast` needs a stub call (the only
  statement, or Rust's only tail expression) that provably resolves, with no
  assumption, to builtin `panic` or std `todo!`, `unimplemented!` or
  `panic!`; a possibly shadowed name is `present`; a macro-rewritten item is
  `unparsed`. `present` proves only that a body exists.
- Binding continuity, on both comparison paths, in order:
  - A link whose bound observation is gone is `unknown`, even when the
    current ID matches.
  - A synthetic TS `binding-write` node whose capture mode (full or
    partitioned) changed is `unknown, relink`.
  - Where several declarations in one file share an identity (several Go
    `init`s, or Rust `cfg` alternatives of one `fn`), ordinals are
    position-based. A found node keeps its link only when its declaration
    and body hashes match. A missing node is `missing` only when no
    declaration of that identity is left in a covered file. Otherwise both
    cases are `unknown, relink`.
  - Only when the node lookup fails does a different reader family give
    `unknown, relink`. TypeScript, including its partitioned fallback, is
    one family.
- Each observation records its route: the default source-only read, or the
  trusted toolchain route.
- Graph-projected (v2) observations have no whole-graph file, node, edge or
  byte cap: their size is what the code graph indexes, and reads are paged.
  Nothing under `src/graph/` applies the 2 MiB per-file limit, so it does
  not apply to graph projection. A file whose stored part would exceed
  16 MiB is left out and listed; nothing is silently truncated. v1 and
  TS-reader caps are unchanged.
- Observed graph v2 sits beside v1, whose fixtures stay valid. Part codec v5
  stores resolution explicitly instead of deriving it from a null target.
- Selection is explicit (files, `--directory`, or a whole language). Library
  edges count as complete relationship coverage when they name the symbol or
  the unit is the whole referent (D20). TypeScript parity gaps are listed
  as narrower coverage. OBS-8 records restic and Vector sizes as
  observations.
- Out of scope: effects, resource ownership and call outcomes. Observation
  makes no behaviour-conformance claim.

Delivery order: OBS-1 schema v2 (no whole-graph cap), OBS-2 codec v5 and v2
storage with history export, OBS-3a and OBS-3b gap comparison, OBS-4 Go body
facts, OBS-5 Rust body facts, OBS-6a and OBS-6b projector, OBS-7 `observe
--reader graph`, OBS-8 restic and Vector evidence, OBS-9 MCP and Studio,
OBS-10a TypeScript graph projection, OBS-10b TypeScript parity probe, OBS-11
whether the graph becomes the TypeScript default (a later decision). Go and
Rust observation is advertised only after OBS-7 merges.
