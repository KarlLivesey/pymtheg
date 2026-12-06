# v0 decisions and adversarial review

Published before compiler implementation, 8 November 2026. The preserved
[initial map](../design/initial-system-map.md) is the prerequisite design, not
implementation evidence. This ledger refines its contracts. No approval gate.

## Settled boundaries

- TypeScript strict on Node 24 LTS; one package. (Amended in R1-A at Karl's
  request: Node 24 or newer, no upper bound; mega-plan 8.1.) Hand-written lexer/Pratt
  expression parser and recursive descent declarations/blocks: no framework,
  actual token spans and declaration-level recovery. UTF-16 half-open offsets,
  one-based UTF-16 columns. Whole file recovery holes taint that module; explicit
  expression/statement unknowns taint only their dependency closure.
- Source canonical paths identify modules. Unique names per module, explicit
  `import "path.pym";` brings declarations into scope; ambiguity is an error.
  Cycles are diagnosed (unsupported v0), diamonds load once. Symbol IDs combine
  canonical file and declaration name. Node IDs are snapshot-qualified offsets.
- Mathematical integers use bigint; JSON integers are decimal strings. Primitive
  Bool/Int/Nat/String/Unit, nominal records/unions, List<T>, Result<T,E>.
  Nat accepts nonnegative integer literals and embeds into Int; no other implicit coercions.
  Unions have optionally one payload; Result expands to Ok(T) plus error union.
  Match and `propagate value;` are the only outcome elimination mechanisms.
- Abstract `op` cost summaries are environment assumptions. Concrete `flow`
  costs derive from body plus explicitly named `overhead`; `budget` constrains,
  never adds work. No separate total annotation on concrete bodies. Each metric
  is independent. All loop/retry compositions with variable stopping are upper
  bounds; zero loops eliminate unreachable unknown costs. Unbounded recursive
  call SCCs have unknown costs. No arbitrary algebra expansion.
- Own/take, lexical read borrow and `borrow mut`. Resources are explicit automata.
  All exits, including match alternatives/cancellation, preserve obligations.
  Transfer records a new obligation owner; abstract callees require `settles`
  summaries indexed by each result alternative and Cancelled. Absence leaves
  an obligation pending. No general aliasing; owned collections only as
  `List<R>` parameters.
- `retry A on Variant { ... }` means at most A total executions. Local accounting
  is a conservative upper bound; retry outcomes must be declared result tags.
  Cancellation is an explicit alternative `on cancel { ... }` on a flow; checks
  conservatively observe it at every statement boundary. No hidden cleanup.
- Shared expression operators are pure left-to-right; &&/|| short circuit.
  No floating point, eval, division, user generic definitions or rule recursion.
  Simple literal contradictory requirements are diagnosed; other pre/post
  conditions remain pending logical obligations, not established contracts.
- Behaviour v0 is an explicit `machine` within the same project IR. Its finite
  state variables have declared closed integer/boolean domains. Guarded events
  have simultaneous assignments from the old state. Events are declared atomic
  assumptions. Split request/effect/response as separate events when necessary.
  Structured flows are locally analysed but not implicitly compiled to machines.
  No liveness/fairness proof. Unsupported lowering returns status 2.
- (Superseded: Quint and TLC were removed; see "TLC, Quint and Java removed" at
  the end of this ledger.) Quint 0.33.1 TypeScript simulation is mandatory integration; TLC invocation
  through Quint requires the Apalache distribution and is probed explicitly.
  Missing requested engine is integration failure, never skipped success.
  Counterexample replay uses the source machine transition relation, checks
  initial state, event IDs, domains and invariant failure. Renames/reordering do
  not alter semantics. No hardcoded domain identifiers.
- Parent coordinator owns signals, child process groups, deadlines, temporary
  directories, snapshots and atomic output replacement. CPU analyses execute in
  an owned worker so the parent remains signal-responsive. No cross-run cache.
  Backend output is bounded; timeout/crash/malformed output never means violation.

## Break-the-design walks

| Scenario | Required handling / design consequence |
|---|---|
| Incomplete checkout + complete pure flow | dependency closure blocks checkout only; per-symbol evidence |
| Edit during check | immutable read content; hash comparison marks stale before publication |
| Parser recovery feeds cost/type | recovery hole blocks affected module, no fabricated Unit/zero |
| Transfer to failing callee | per-outcome settlement obligations including cancellation; move != close |
| Unknown external effect then retry/cancel | tagged OutcomeUnknown; machine pending/provider/observed separate |
| Budget added as work | grammar has separate summary/overhead/budget fields; regression checks |
| Loop zero/early return/unknown body | zero skips; continuing/returned path summaries, conservative max |
| Unbounded recursion | effects fixed point; cost unknown; behavioural preflight rejects |
| 10,000 duplicate rules | canonical hash buckets; linear node instrumentation, no all-pairs |
| Backend hangs/crashes/invalid/descendants | process group kill even after leader exit; bounded output and reaping |
| CPU analysis blocks Ctrl-C | owned worker terminated by coordinator; cancellation report retained |
| Renderer sees incomplete pass | shared evidence constructor rejects established+incomplete |

## Remaining semantic risks

General shared aliases, borrow escape, collection ownership, recursive bounds,
SMT feasibility, latency/peak-memory metrics, symbolic dependent loops, temporal
fairness, flow-to-machine synthesis, implementation conformance, incremental
caching, near-copy heuristics and other backend translations are deferred.
Backend trace replay tests a supported finite transition relation, not a proof
of general translation correctness. External operation summaries are assumptions.

## Probe-driven refinement: direct TLC

(Superseded: TLC and Quint were removed in R1-A; see "TLC, Quint and Java
removed" at the end of this ledger.)

The first generic machine emitted valid Quint and TLA+. Quint's TypeScript
simulator produced a real counterexample. Direct TLC parsed the generated model
but its management socket was blocked in the restrictive sandbox; that is an
integration environment failure. v0 verification therefore has a direct TLC
adapter (same finite IR, expression operator table and replay) and pins the
v1.7.4 JAR digest. It does not use or claim to exercise Quint-to-TLA+ compilation.
Quint simulation remains the required real Quint integration. This avoids an
implicit Apalache download/server lifecycle entirely. Exhaustive claims require
TLC's explicit successful completion marker, not just exit 0.

Backend domain violations invalidate the source-model check rather than silently
cutting transitions at a scope boundary. Structured-flow lowering, logical
contract proof and nonliteral feasibility remain explicitly unsupported.

## Implemented refinements after adversarial tests

- A variable's positive *upper* cardinality bound never establishes a nonempty
  loop. If all iterations return, a zero-length execution can still reach later
  work. Dedicated black-box regressions cover this and a zero-bounded variable.
- Rules with recursive dependency cycles are rejected; flow recursion resolves
  but costs stay unknown. A 256-call inference depth limit produces incomplete
  cost evidence instead of exhausting the host stack.
- Rule grouping visits canonical expression nodes and checks equal canonical
  strings in hash buckets. Resolved symbol/type identities remain in the key.
  No commutative or short-circuit reordering. Near-copy comparison is deferred.
- Lifecycle creation/transition/settlement requires `state.ResourceType` effects.
  Borrow mutation and resource-valued call results are rejected. Resource return
  aliases/owned result collections are outside this ownership subset; no silent
  obligation is dropped. Concrete-callee settlement is checked, abstract callee
  settlement is a visible trusted contract on every outcome and cancellation.
- A cancellation handler can name a locally declared `own` resource. If it has
  not yet been acquired at that observation point, its cleanup action is absent.
  If it was transferred, the caller does not clean it up again. Terminal cleanup
  must be explicitly idempotent in the resource automaton when needed.
- Literal and conjunctive scalar integer interval/Bool entry constraints have
  a feasibility witness or contradiction. Disjunction and general logic are
  explicitly unsupported. Concrete postconditions are pending proof obligations.
- All counterexamples are replayed against initial state, domains, enabled guard,
  simultaneous pre-state updates, event IDs and a failing source invariant.
  Model/snapshot hash mismatch invalidates mapping. Reports retain frozen source
  text; changes on disk set staleFiles and exit 2, preserving completed old work.
- Finite-machine domains use exact supported integer interchange bounds; larger
  source integers remain valid locally and fail behavioural preflight explicitly.
- Metric names denote additive work counters. `latency`, `peak_memory` and
  `peak_live_bytes` are rejected until their distinct algebras are implemented.
- No cleanup exception is silently treated as successful: temporary cleanup
  failures append a separate failed result while preserving checker records.

## Gap ledger at handoff

| ID | Disposition | Evidence / remaining boundary |
|---|---|---|
| D01 syntax/outcomes | resolved for v0 | grammar, parser/span/type/outcome tests |
| D02 ownership size | resolved bounded subset | read borrow/single owner/per-outcome settlement; general aliases and owned results deferred |
| D03 partial IR | resolved for explicit holes | core CLI isolation test; parser recovery blocks its module |
| D04 non-vacuity | partial | interval/Bool witness and contradiction; general feasibility unsupported |
| D05 atomicity/lost response | resolved finite slice | generated checkout request/effect/delivery events, real source-replayed witnesses |
| D06 compensation/late effects | partial | checkout-late source tested by Quint; safety only, no fair eventual-completion claim |
| D07 semantic correspondence | partial evidence | two unrelated models + renamed/reordered variants + simultaneous-update/corrupt-trace tests; no general equivalence proof |
| D08 recursion | explicit boundary | pure-rule cycles rejected; flow cost unknown; no recursive lowering |
| D09 duplicate scaling | resolved exact-copy slice | 10,000-rule node counters, hash buckets, no all-pairs; near-copy suggestions deferred |
| D10 tool cleanup | resolved POSIX inherited-group slice | process/session tests; session-escaping descendants require future cgroup containment |
| D11 drift/cache | snapshot drift implemented; caching deferred | frozen source hashes/text and stale result indication; no implementation conformance |
| D12 name/publication | name kept; package publishable (PUB-2) | identity constants; npm package `pymtheg` without `"private": true`, with public metadata; publishing is a manual owner step; no branding work |
| D13 CPU cancellation | resolved owned-worker strategy | production coordinator + ready-signalled indefinitely CPU-bound worker; no timing assertion; initial real-source measurement retained as historical loop evidence |

## Deterministic validation refinement

Karl explicitly required speed-independent tests. Process tests now inject a
controlled clock and trigger deadline/cancellation after readiness, not a guessed
startup duration. CPU termination uses the exact production coordinator with an
indefinitely computing worker fixture; it cannot race natural completion. Timing
observations are informational. The old five-second CPU watchdog was removed.
Real checker integration budgets are resource limits: timeout means unresolved
evidence and an explicitly skipped integration assertion, never correctness.

Final semantic review also rejects scalar Result error domains, error unions
redefining Ok, nested/inferred resource containers, and built-in type shadowing.
Identifier names such as constructor/__proto__ cannot access prototype values in
symbolic bounds. Call preconditions with constant scalar arguments are checked;
others remain obligations. Abstract postconditions are trusted contracts; concrete
postcondition proofs remain unsupported.

The last source-map probe forged a valid in-file span pointing at the wrong event.
It failed before the fix. Validation now matches the exact typed source machine
and its authoritative event/variable/property map, not just span range checks.
Model identity includes the checker configuration as well as Q/TLA text. Both
bounds and decoded trace dictionaries handle prototype-named identifiers safely.
Repeated-work consistency advice now uses a per-flow effect index and per-target
cache; deterministic effect-visit tests prevent a hidden all-pairs scan.

## 1.0 work in progress: structured execution and Studio

The F01–F13 contract in `1.0-contract.md` supersedes the earlier roadmap as the
release gate; the product has not earned its final score. The current runtime
adds resource-returning `creates result`, source `assert`, finite structured-flow
execution, branch-sensitive scalar/affine contracts, and a local Studio. Earlier
v0 limitations above remain historical context, not the current feature matrix.

Studio runs borrow a frozen overlay of unsaved buffers through the same compiler
worker. Save uses an expected disk hash; a conflict preserves both disk and buffer.
Events carry monotone run sequence numbers. The host confines canonical paths,
requires a per-session bearer token and rejects foreign origins. Browser validators
are precompiled: CSP does not require `unsafe-eval`.

`.pymtheg.json` version 1 names scenarios and a default file (superseded location:
the file is now `.pymtheg/settings.json`; see
[single project folder](#single-project-folder-d5-d6-d7)). GUI and CLI share
validation for seed, steps, samples, timeout and finite scope. An empty scope means
use source-declared machine domains or default supported flow domains; a nonempty
machine override must match all declared domains exactly. Scenario integer values
can remain decimal strings. CPU lowering runs in an owned worker, with explicit
state/edge limits; exceeding them is incomplete, not a truncated successful check.

Current structured abstract operations choose atomic contract results. They do not
yet provide request/effect/response interleaving. Linking operations to explicit
finite environment protocols is an outstanding mandatory 1.0 gap.

### Linked protocol slice (implementation loop 20)

Chosen syntax: `op send() -> Result<Unit,E> effects(network.Queue) protocol Wire
{ submit request; outcome Ok(unit) when response == 1; outcome OutcomeUnknown
when response == 2; };`. `Wire` is an ordinary typed finite `machine`. Protocol
predicates/results read its scalar state; they cannot invoke effects. Its submit
event is enabled only at the call. Remaining events interleave with source steps,
including after cancellation/return, so pending provider work is not erased.

One shared machine instance per declaration, sequential calls, no overlapping
caller requests in this slice. Submission is one observable step; provider events
are separate steps; an enabled outcome is a separate response-observation step.
All machine invariants are included in the combined safety check. Source spans
identify call, provider event and outcome observation. No fairness/progress claim.
Resource-taking/producing protocol ops and parameterised provider state are outside
this first linked slice and must fail preflight explicitly. All result alternatives
must be declared in the protocol, even if their guard is currently false. An
unknown response never undoes a provider effect. Repeated submit semantics are
specified by the user's machine; Pymtheg supplies no implicit idempotency.

### Final adversarial refinements

- Explicit finite input values cannot exceed declared cardinalities or carry
  unknown record fields. `inputs` and `results` have separate namespaces; unused
  scope keys are errors, not silently ignored spelling mistakes.
- Abstract postconditions restrict their finite result domain; concrete and pure
  rule contracts are evaluated. A rule precondition failure remains a source
  counterexample, not a host-language exception or successful no-op.
- Empty property families are not emitted as five superficial safety passes. A
  flow without explicit obligations gets only `executionSafe`, with a visible
  assumption that no business-safety assertion was exercised.
- A flow that cannot complete never passes. When a running flow state has no
  step of its own and no path, other than cancellation, reaches a return or a
  violation (a protocol call that is never submitted or never answered),
  `flowCanComplete` is violated at that statement with a source-replayed trace.
- Studio has per-document bounded undo history; changing files or opening a
  historical snapshot cannot apply another file's edits. The original volatile workspace was superseded by transactional draft recovery
  described below. Source saves remain explicit.
- Accessibility checks identified low-contrast labels and invalid `aria-selected`
  use. Navigation uses toggle-button semantics, dialogs isolate background content,
  and contrast is checked with pinned axe tooling, not visual confidence alone.


Final 1.0 review and the evidence-linked F01–F13 status are in `1.0-status.md`.
Legacy v0 deferred wording above is preserved as decision history; current syntax
and support are defined in `grammar.md` and `support.md`. Externally effectful
abstract operations require an explicit atomic assumption or a linked protocol
for behavioural checking. Scope validation is shared by emit and backend checks.

## Guided scenario and durable-workspace decisions

Scenario forms use finite value descriptors derived from the canonical typed IR,
not a second parser or inferred JavaScript types. Common primitive, record, list
and tagged/Result values get guided controls; the source checker remains the
semantic authority. Recursive/unsupported descriptors are explicit. Raw JSON is
an advanced escape hatch, not the default. Named scenarios use the existing
versioned project configuration and expected-hash saves.

Durable GUI state will live in a project-local `.pymtheg-studio/` directory with
private file permissions (superseded location: drafts are now
`.pymtheg/shared/drafts.sqlite` and recent runs `.pymtheg/rebuildable/runs.sqlite`;
see [single project folder](#single-project-folder-d5-d6-d7)). It is recovery data, never the original `.pym` source.
Draft state records the original disk hash so edits on disk can be detected on
restore. Writes are queued and atomically replaced. Revision conflicts and failed
writes are visible. Saved run evidence retains its frozen sources; interrupted
runs restore as interrupted rather than successful. Recovery is bounded and does
not silently discard an unsaved draft to keep a newer run. No MCP tool acquires
source-writing authority from this feature.

Recovery storage refinement: Node 24's built-in SQLite is available in the target
runtime. Use SQLite transactions rather than pretending that a JSON hash check
plus rename is a multi-process transaction. A private project-local database owns
one revisioned draft record and bounded run records; transaction rollback and
SQLite locking protect cooperating Studio instances and crash recovery. No native
third-party dependency or system installation is required. Initialization is lazy
and specific to Studio so the MCP read-only connection does not create recovery
files. Recovery failures remain visible and do not prevent source inspection.

Recovery review keeps the losing writer’s current buffers intact. It reads the
latest database revision, exposes the other draft for review/download, and only
resumes writes after an explicit choice. The resumed write still compares that
revision transactionally. Source conflicts offer save-copy with create-only
semantics. No “overwrite anyway” bypass was added. Finding comparisons are
multisets keyed by source/code/message, not sets; otherwise two equal errors
shrinking to one would disappear from the difference report. These are report
differences, never an automatic assertion that an error was fixed.

## Extensible code output

Karl requested arbitrary language output, initially TypeScript, Rust and Go. A
versioned normalized contract document separates semantic extraction from target
syntax. Output plugins are explicit CLI-loaded trusted modules, run in bounded
owned subprocesses; there is no project-driven auto-loading or MCP-supplied
executable path. One builder excludes unresolved contracts and preserves source
identity for every emitter. Plugins may explicitly omit unsupported declarations
but cannot silently drop them. Built-ins now default to fail-fast bodies (superseding the original empty-body decision) and declare dependency
and representation limitations; no integer range is narrowed implicitly. The
public API and fourth-target JavaScript example are in `output-plugins.md`.

The executable output-process self-model initially rejected cancellation cleanup
after normal reaping (`Reaped -> Reaped`). This exposed an idempotence requirement,
not a reason to ignore the cancellation path. The production process owner
already treats an absent process group as cleaned up; the lifecycle model now
permits repeated reaping. Both terminal paths still retain the cleanup duty.

## Reopened usability decision

The first-time user should obtain a useful result without learning syntax from a
manual. Goal-based recipes, input/output forms, immediate real checks and inline
expected-input guidance replace the former blank-editor dead end. Generated
recipes are normal source and use the same checker. Editing recipe choices must
not overwrite manual source edits or save the buffer silently. Syntax snippets
are authoring aids, not inferred business logic. The previous 9.5 assessment is
under whole-product review rather than used as evidence for these changes.

## Whole-product review: signatures and unfinished bodies

A complete declared signature remains useful when its implementation body contains
an explicit unknown. Code scaffolding now retains that signature and prints the
open decision as a comment; it does not upgrade the source analysis verdict.
Unresolved signature types, invalid headers, recovered syntax and duplicate
identities still prevent output. This corrects the former overly broad rule that
removed an interface merely because its intentionally empty body was undecided.

## Architecture and first-use corrections after independent audit

- Store the whole imported design, with unknown fields and original documents;
  a derived call graph is insufficient. Keep native planning records and foreign
  source claims separate from the typed `.pym` semantic IR.
- Use content-addressed document blobs with transactional revision references.
  The initial copy-per-revision/64-revision prototype was not suitable for rolling
  projects. Migration preserves documents; quota failures preserve read access.
- Record every stable-ID relationship, including unresolved targets, without
  claiming that a link proves fulfilment or implementation.
- Direct input examples use existing source-step semantics, reject unused input
  names, and never choose an arbitrary external outcome. Cancel old UI requests
  rather than presenting an old result as belonging to the current edit.
- Completion arguments are explicit unknowns until supplied. Result handlers are
  generated from the declared variant set. Missing-effect guidance names the
  actual service/resource, and bounded spelling hints never resolve a name.

Foreign JSON numeric literals need a separate display boundary: ordinary
`JSON.parse` rounds large integers and fine decimal values. Architecture views
now retain noninteger/unsafe numeric literals as `{"$exactNumber":"source"}`
records, with an explicit warning and unchanged original documents. They are not
coerced into `.pym` values or used as proof evidence. Navigation-index version 3
rebuilds earlier indexes from the retained documents; incoming v2 bundles remain
accepted and are reindexed rather than trusted.

## Architecture continuity after the second independent review

Imports now merge by retained source identity. Studio prepares one session-owned
immutable preview and commits that exact document set only against its original
head. A newer preview replaces the previous one; shutdown drops it. No preview
creates persistent storage. Native documents survive source refresh. Source
registry metadata travels in revision exports.

Native record edits compare the edited record at the draft base with the current
head, allowing unrelated changes. Raw document edits compare that document's hash.
A same-target change is a 409 conflict, preserving the draft and both revisions.
Closing the editor retains recovery content; only explicit discard or successful
save clears it. New-document names avoid existing paths.

Architecture writers now use SQLite rollback journalling so read-only browsing
does not require creating WAL sidecars. A closed legacy WAL-format database is
read via a session-owned temporary immutable snapshot; active legacy WAL journals
are rejected with a checkpoint instruction rather than ignored. Read-only opens
do not change permissions, migrate schemas, or persist rebuilt navigation indexes.

Navigation index v5 adds conservative references from declared foreign type
fields, argument/return/error shapes and qualified type names. Unsupported names
remain unresolved with coverage notices. Direct, transitive and planning consumers
are presented separately. These are dependency navigation claims, not a foreign
language parser or a type correctness proof.

## Working-set review, navigation and portability

Index v8 replaces v5–v7 intermediate navigation projections. It adds Markdown
heading identities, catalogue-level records, structured-field search and native
planning metadata. The original documents remain unchanged. Names entered in
link forms must resolve uniquely; dangling imported links remain visible.
Same-record conflicts show base/current/draft and require an explicit choice of
new base before saving. Input trials own separate bounded workers, independent
of architecture writes. Legacy navigation rebuilding is moved off the event loop.

Portable history validates every blob hash and revision hash and commits metadata,
references and recovery in one transaction. Existing active work is preserved.
Same-content revisions with conflicting provenance, or conflicting recovery
text, are refused rather than silently replaced. The GUI previews the archive and
compares current head at commit. This format has a 64 MiB transfer limit; it is not
an unbounded repository backup mechanism.

## Default scaffold bodies after the third audit

Karl selected compile-ready fail-fast stubs instead of literal empty bodies.
The shared output policy defaults all built-in callables, including Unit, to
throw/todo!/panic with “Not implemented”. CLI, MCP and Studio expose explicit
empty mode. Plugins retain their v1 API and report `plugin_defined`; the host
must not claim or rewrite their body policy. This supersedes the earlier
empty-body default above. Compilation still requires declared dependencies
(e.g. num-bigint for Rust integers); it does not establish contract conformance.

## Stable heading links and evidence scope

Heading content includes descendant sections through the next heading of the
same or higher level. A change below a requirement therefore invalidates its
linked evidence. Snapshot-bound `.pymtheg-heading-identities.json` (superseded as a
project file: the name is now a logical document key inside
`.pymtheg/shared/architecture.sqlite`, and a root file of that name is an old layout;
see [single project folder](#single-project-folder-d5-d6-d7)) preserves IDs
through unambiguous anchors, requirement keys, title/body matches or unique
nonempty bodies. Removed IDs are retired, never reassigned by ordinal position.
Ambiguous edits create new IDs rather than silently guessing; inferred continuity
is navigation metadata, not proof of unchanged intent. Import metadata cannot
overwrite the workspace registry; registry preparation/indexing uses the owned
worker. This does not yet provide an interactive ambiguity resolution workflow.

## Attention relevance and catalogue type references

Index version 12 stops interpreting `errors` and `allowedErrors` labels as type
references. Their original content remains retained and searchable. `args` and
`returns` still contribute conservative type references; unknown notation remains
an explicit coverage warning. Needs attention shows native/authored planning first,
with imported mapping gaps separately expandable. Source registry ownership, not
file-name guesses, defines provenance; legacy unregistered planning stays visible.
Import previews report newly broken native links separately from aggregate imported
gaps. Neither classification proves logical validity or completeness.

## Conflict resolution and source movement

Refresh conflicts must be reviewable, not a throw-only dead end. Local/incoming
hash-bound choices are explicit; keep-local advances the upstream baseline,
keep-both retains incoming content separately, and incoming replacement is forbidden
for native/shared documents. Unresolved previews cannot commit. Source identity
is independent of the current folder through CLI --source-id and Studio source
selection. Bundle plans enter the same review instead of replacing native plans.
Duplicate definitions that changed or moved cannot be matched by a stale positional
index during edit review: the draft is retained and the intended definition must
be reopened. Fully automatic semantic merge and multiple simultaneous native
drafts remain outside the present supported workflow.


## Recursive output representation and primitive names

A target-specific iterative SCC pass identifies cyclic inline storage. Rust uses
Box for those references; Go uses pointers for recursive records, while interfaces
and slices already provide indirection. Acyclic fields and callable signatures
keep direct named types. This is a representation decision, not an implementation
or proof of valid construction. Go nil safety and ownership remain obligations.
Primitive identifier allocation prevents user declarations from capturing Bool
or other primitive meanings in generated source. Real compilers exercise recursive,
mutually recursive, list-recursive, acyclic and primitive-name collision cases.


## Tracked copies after keep-both imports

Source entries now distinguish their original sourcePath from the retained path.
Keep-both records a local divergence and moves source tracking to the incoming copy;
it does not promote imported text to native planning. Unchanged upstream refreshes
are no-ops, changed upstream refreshes update the tracked copy, and edits to that
copy still require hash-bound conflict review. Local forks retain origin metadata.
Synthetic folder inventories are named per source ID so unrelated imports cannot
conflict on the tool's own metadata. CLI previews and commits expose newly broken
native links; a committed import with such links returns status 2 and `committed:true`.

## Fourth-review corrections: history, imports and output authoring

- Repeated equal content still creates a named checkpoint. Sequence numbers,
  not clock timestamps or random IDs, determine local history order. Storage v5
  additionally records each new checkpoint's active parent. Imported branches
  retain their own parentage; legacy parentage is unknown. Archive cycle/missing
  parent validation is linear in checkpoint/parent counts, without recursive DFS.
- Keep-both retains a local fork and a separately tracked incoming copy. Source
  inventories use source-specific paths. Canonical registry serialization avoids
  false snapshot differences on unchanged imports.
- Body equality does not establish heading identity. Renames require an explicit
  anchor or preserved whole requirement key; same-title matching remains subject
  to ambiguity checks. Adding an anchor before renaming is a supported two-save
  route that preserves linked evidence without silently moving it.
- Output emitters receive a body-policy request. Built-ins and the shipped JS
  example default to fail-fast even for Unit. Studio/MCP may use only targets
  explicitly registered by the launching user; entry bytes are pinned per session.
  This is trusted local execution, not a sandbox or proof of plugin correctness.
- Rich no-syntax interface forms and MCP recipes support bounded nested types and
  declared effects; the canonical parser/typechecker remains the authority.

## Fifth-review parent fixes

These changes were independently reproduced, checked in a temporary candidate,
and integrated after the fifth review completed.

- Go visibility must follow the public source interface. A leading underscore
  is an ordinary source spelling, not an instruction to hide the generated Go
  declaration. Exported-name allocation removes that prefix, handles empty or
  numeric remainders, and uses the existing collision allocator.
- Impact partitioning uses a Set for membership and preserves the existing
  result order. The 2,000-plan regression checks consumers and deterministic
  membership work rather than measuring wall time.
- Historical evidence consumers need prior target identities and content hashes,
  not complete historical indexes. `EvidenceSnapshot` makes that boundary explicit.
  Empty projections still retain checkpoint identity so unscoped and unknown
  evidence cannot collapse together.
- Type selectors receive their own full-width line. The 1100/1440 browser checks
  measure selected-text fit with the loaded font, and the normal source/scaffold
  journey remains the functional acceptance check.

Index v15 narrows inferred heading identity keys to compact tokens such as R03,
R03-NORMAL and NFR-7. Spaced numbered prose (Option 1, Step 2) cannot silently
carry an old identity to another option. Explicit anchors retain their meaning
through renumbering. Older archive index versions remain importable; original
source and old checkpoints are preserved.

## Fifth-review follow-ups: continuing edits and rolling sources

The resolver now exposes its visibility table in ProjectIR so authoring uses
resolved nominal identities. Shared-type edits are explicit multi-file buffer
previews, with all-file precondition checking and visible reverse dependencies.
No body or cancellation implementation is generated during an interface edit.
Unapplied editing forms persist with snapshot provenance; source divergence
requires manual review and retains a downloadable draft.

Routine imports may skip an unchanged checkpoint inside the store transaction.
An explicit named CLI import and Studio's dedicated named-checkpoint action still
record equal-content saves. Source matching by canonical folder ID preserves its
custom label. Overlapping new folder paths require choosing a retained source ID
or explicitly requesting `--new-source`; this is a conservative relocation hint,
not automatic identity inference. CLI imports that newly break native links now
stop before saving unless `--allow-broken-links` was explicitly supplied.

A unique byte-identical removed/added Markdown document pair can carry heading
identities through a file move. Copies, multiple identical candidates and edited
moves do not establish identity. Unsupported moves remain visible through the
broken-link preview. Branch tips outside the active ancestry appear separately
in the GUI and MCP, with unknown legacy lineage labelled as such.

Plugin registration now imports the explicitly trusted module in an owned bounded
process and validates its API version, target and extension before advertising it.
This executes module initialisation, not its emitter, and does not certify emitted
syntax or business meaning. Entry bytes are checked before and after registration
and again before generation.

## Staged after sixth candidate: large catalogues and linked-title review

The interface catalogue exposes identities/locations first. A requested type
uses one frozen IR to load its definition; opening a signature does not expand
every visible type. Search/pagination bounds the initial list and type dropdown.
Edits to loaded definitions retain per-file source preconditions and body preservation.

Native plans may retain a separate linkReviewRevision. New links use the supplied
source revision (superseded: since W2-H a new link gets a server-set *baseline*,
never a review; see [a link's baseline is not a review](#a-links-baseline-is-not-a-review)); explicit review acknowledgement changes that revision, not the
original proposal's originRevision. A retitled target produces a review reminder,
not a proof the link is wrong. Unavailable review revisions remain visible.
The historical projection adds target names while still retaining only linked
rows. Index v16 carries the additional plan review metadata and accepts v15 archives.

Plugin and source byte boundaries use the same strict UTF-8 decoder. The plugin
runner accumulates bounded raw chunks before decoding once, so split code points
are preserved and input work is linear in received bytes. MCP source reads reject
malformed bytes instead of presenting replacement text.

The emitter and registry expose an in-process ProcessClock seam for controlled
lifecycle tests. Production calls omit it and retain the five-second deadline;
JSON/MCP clients cannot replace the clock. Unit tests drive expiry/escalation only
after explicit child readiness, so CPU speed does not decide the expected outcome.

## Sixth-review: source-aware authoring and project checks

Completion selection maps the live CodeMirror position back to the exact checked
text using at most 128 retained transactions. Ordinary body edits retain scope;
changed headers, brace edits, missing history or unmatched snapshots leave explicit
holes. Call scopes use half-open spans. This is authoring assistance, not a second
parser or inferred proof of the current buffer.

Studio local checks include every eligible `.pym` file under the project root
(including supplied virtual buffers), in one canonical snapshot/IR. Hidden folders,
node_modules and dist retain the existing browser exclusion policy. The same file
is parsed once even through import diamonds. Interface impact starts from the
edited callable and shared types. Behavioural exploration and CLI `check FILE`
retain their selected entry/import closure. MCP `check_design` defaults to project
scope; `checkScope: "entry"` explicitly asks for an isolated slice. Unrelated errors
remain visible in project scope without invalidating independent property evidence.
Unresolved match types do not fabricate secondary unknown-variant findings.

MCP interface discovery is paged metadata (20 default, maximum 100). `symbols`
returns callable IDs, `types` returns visible type IDs; both accept query/offset.
`describe` returns one signature and a type count, not the complete catalogue.
`type` loads one selected definition. Exact snapshot IDs qualify all pages.

## Sixth-review: review meaning and retain author comments

Link-review baselines compare both target titles and content hashes (including
heading subsections). A title-stable change asks the linked plan to review its
relationship even when it has no evidence. Evidence-backed records keep their
separate stale-evidence judgement; duplicate relations to one target produce one
reminder.

Storage v6 adds scoped branch acknowledgements. A review records the exact branch
tip and the current checkpoint it was compared against. It never changes the
active design or merges source. Descendants of the reviewed current checkpoint
inherit that acknowledgement; a new tip on the remote branch needs another
review. Archives retain these relationships, validate referenced checkpoints,
and bound total reviews to 10,000. Unknown legacy lineage appears separately
and cannot be asserted to be a divergent branch. Read-only v1–v5 stores remain
readable without migration.

Shared type rewrites retain interior line comments verbatim above the rewritten
declaration and explain the move in the preview. They do not guess which renamed
field a prose comment describes. New colliding heading IDs keep a readable path
and heading prefix plus a digest suffix; retained IDs are never rewritten merely
to make their spelling match a moved document.

## Locale-independent content identity and portable format v3

Identity ordering uses explicit code-unit comparison, not the host's locale.
Portable history v3 separates preserved snapshot IDs from canonical `contentHash`
checksums. Old history v1/v2 is checked against the document order it carried,
then normalized; its checkpoint/snapshot IDs are preserved. Import refuses a
matching stored snapshot ID with different content. Unchanged refreshes compare
canonical document sets so upgrading an old identity does not create a checkpoint.

New projection markers and bundle v3 carry the canonical content checksum.
Legacy database records without this marker are still readable without writes;
if their original locale ordering cannot be reconstructed, the index warns that
only the individual document hashes were validated. New exports bind the retained
bytes with the v3 checksum. Legacy bundle v1/v2 retains its original locale-based
checksum path; non-ASCII bundles from another locale should be re-exported as v3.
This does not claim authentication against an author who can rewrite an entire
self-contained archive. It does reject conflicting identities/content during merge.

## Bounded guided shape expansion

A compact nominal type DAG must not expand exponentially into input controls.
Each guided shape visits at most 512 nodes; Studio shares an 8,192-node budget
and a cache keyed by resolved type identity across metadata construction. Exceeding
that authoring budget produces an explicit unsupported guided shape, without
changing the typed IR or local analysis evidence. Metadata construction yields
to the coordinator every 64 declarations and checks cancellation. Cancelling
this phase preserves already completed findings with a cancelled session state.

## Seventh-review: related scopes, portable lookup and retained links

Related checking supersedes the sixth-review default whole-project scan: selected
imports and discovered reverse callers share one IR; unrelated broken files do not
contribute errors. Inventory is independently paged/lazy. MCP interface lookup
uses relative IDs and names/relative paths, not the absolute root directory.

Heading continuity first matches unique byte-identical documents across the whole
refresh, including simultaneous old-path replacement. The replacement cannot
reuse IDs transferred to the moved original. Ambiguous copies still do not prove
identity. Relationship review names moved paths and can load previous/current
retained target text on demand; acknowledgement does not refresh evidence.

## Separate generated contracts from implementation

The next output slice adds an explicit contracts mode: exported TypeScript
interface, Rust trait, or Go interface plus data declarations. Users implement
these in separate files. Default output remains fail-fast stubs. Plugins must
explicitly confirm contracts mode; legacy emitters cannot silently emit stubs.
A versioned portable manifest records exported declaration contracts, excluding
source coordinates/snapshot IDs. Comparing manifests reports added/removed/changed
interfaces; it does not infer correctness of implementation bodies. Generated
source and manifests are preview/download outputs, never automatic rewrites of
handwritten files. Compiler consumer probes must demonstrate both acceptance of
matching implementations and rejection after a signature change.

## Seventh-review: review records and output budgets

Branch acknowledgements must retain who reviewed which pair of checkpoints and
why, and support withdrawal without deleting the audit trail. Storage v7 adds
individually identified acknowledgement records with monotonic withdrawal
metadata. Portable archives merge identical acknowledgement IDs and preserve
withdrawals; legacy pair-only records remain explicitly unattributed. A review
still does not merge branches. Review ordering never depends on timestamps.
MCP branch listings are paged independently of unrelated architecture responses.

Output-plugin resource deadlines are now explicit launch configuration
(`--plugin-timeout`, default 5s, maximum 120s), carried into copied agent setup.
Correctness does not depend on meeting that deadline: expiry remains an output
integration failure. Tests control deadlines instead of assuming machine speed.

Contract manifests distinguish signature/obligation notes from implementation
progress notes. Finishing a body-only open decision must not look like a signature
change. Built-in emitted comments still retain the original notes. Manifest JSON
is size/structure bounded before Studio formats an imported comparison baseline.

Related-scope discovery also catches inaccessible neighbouring directories; their
paths remain visible in warnings. Failure to open the selected root/source remains
an error. This does not claim that undiscoverable callers were checked.

## Code output is not checking history

The dedicated Code view contains generated interfaces/stubs, comparison baselines
and code-output previews. History contains prior check snapshots and report export.
Recipe actions link directly to Code. The eighth frozen review candidate predates
this navigation correction; browser verification is deferred until that review
releases its browser resources. No semantic analysis or output policy changes.

## Concurrent withdrawal explanations

Two reviewers can independently withdraw the same acknowledgement for different
reasons. These are compatible state changes, not an identity conflict. Imports
retain the union of their explanations in deterministic content order; a repeated
archive does not duplicate them or reactivate the review. The original review's
identity, reviewer and rationale remain immutable. Distinct original metadata
under the same acknowledgement ID is still a conflict.

Withdrawal explanation count is bounded to 10,000 in an archive/store operation.
Review-summary pages contain a count and one explanation; additional explanations
have separate bounded pages for both Studio and MCP. This avoids expanding every
review into the overview response. The eighth frozen candidate predates this
self-audit fix; its reproduction remains in post-eighth/concurrent-withdrawals-before.json.

Legacy v6 review pairs are projected read-only using the same deterministic IDs
as writable migration. Missing author/reason/date remain missing. A user can
inspect and then intentionally withdraw the legacy review without first making
an unrelated architecture edit. Read-only projection writes no migration state.

Mixed-language source discovery skips `target` and `vendor` by default. Explicit
source include lists opt them in, subject to the actual glob. A shared static-
prefix test safely prunes directories that cannot contain an included path;
unrestricted wildcard prefixes retain conservative traversal. This is discovery
policy only: a selected source and its required imports are still analysed.

## Bounded MCP code-output retrieval

Large scaffold responses can exceed the MCP reply budget even when the checked
source is within its supported limits. Generation remains one explicit operation.
The server retains up to eight generated artifacts / 32 MiB of serialized output
per session. Small responses remain complete; larger ones return an artifact ID,
counts and an explicit read-tool hint. Source, manifest JSON and details JSON have
bounded character pages, exact UTF-8 hashes and snapshot provenance. Pages never
re-run the emitter, mix generations, write source or infer implementation success.
Evicted artifacts fail explicitly; shutdown releases retained strings. Character
boundaries preserve Unicode surrogate pairs. This is session retention, not a
persistent semantic cache.

## Eighth review: inventory paging and baseline preservation

MCP project_info captures bounded browsing metadata independently of later checks.
Clients retain inventoryId while paging files, warnings, names or configuration;
configuration pages preserve the exact JSON text. Oversized scenario names are
explicitly labelled previews, with full keys in configuration. The initial call
must remain usable for every accepted scenario name. Three inventories / 32 MiB
are retained per session, then expire explicitly. This is not an analysis cache.

Contract baseline publication refuses a design with errors or omitted contracts
unless --allow-incomplete is explicit. Refusal preserves the previous file;
publication remains atomic and cancellation-aware. Parse recovery without any
surviving declaration is unknown coverage, not an empty complete interface.
Comparison treats omissions in either baseline as unknown coverage: unmatched
entries cannot be asserted added/removed on the side whose coverage is missing.

## Eighth review: selected results and caller evidence

A related check's selected entry/import closure has its own verdict. Reverse
consumers remain useful separate evidence, not failures attributed to the selected
file. The canonical IR is unchanged; only requested result projection changes.
MCP exposes consumer_findings/consumer_properties, and Studio labels affected
caller findings explicitly. Unresolved-name owners in related source are retained
as potential consumers because a removed/renamed symbol no longer has a resolved
edge. CLI --check-scope entry|related|project makes the selection explicit; the
historical CLI default is entry. Project scope still checks all loaded declarations.

Source discovery and Studio inventories use breadth-first traversal, with root
sources considered before descendants. Existing caps remain explicit. Impact
previews expose affectedComplete=false and a notice for any discovery warning.

Relationship review normalizes line endings, trailing spaces and paragraph soft
wraps only in simple Markdown prose. Code/HTML/table/inline-code contexts remain
conservative and whitespace-sensitive after line-ending normalization. This is
an advisory relationship signal; evidence freshness still follows exact content.
Linked comparison renders bounded line replacements with explicit truncation.

Saved interface continuation now performs a three-way field merge. Independent
current edits and saved additions combine. Concurrent changes to one input,
output, effects or name require an explicit current/saved choice. Saved shared
type edits also require explicit review; current source is never silently reset.

## Eighth review: moving targets and readable outputs

Possible edited moves are not proven identities. When old heading content appears
at new paths alongside a changed old path, the old link stays unresolved and the
import warning names candidate paths. The plan editor can explicitly replace a
link while comparing old and chosen content. No similarity score silently moves it.

Manifest comparison matches a unique declaration kind/name across file paths;
ambiguous names stay unmatched. It compares target-independent interface contracts,
not emitted syntax or implementation behavior, and reports field-level changes.
Rewritten type comments retain explicit previous-member context rather than being
silently attached to a new final variant. Rich compiler regressions use real locked
num-bigint 0.4.6 (now 0.4.8, W2-Q), not synthetic stand-in definitions.

## Initialized project identity (post-ninth freeze)

Karl requested a CodeGraph-like init command and shared awareness in MCP/Studio,
primarily for empty new projects, optionally importing existing documentation.
A portable UUID/name lives in .pymtheg/project.json. Configuration remains separate
and unchanged when present. Atomic create-only publication gives concurrent
initializers one identity; reads are write-free. No source/template plans are
invented. Nearest-marker discovery sets the root for Studio and MCP, which expose
the same identity without maintaining a global registry.

Conventional documentation discovery is a filtered use of the existing text
importer. Default initialization previews only; --import-docs explicitly commits
through the existing source-scoped merge/heading/index/revision contracts.
Repeated unchanged refreshes do not add checkpoints. The published ninth frozen
candidate predates this feature and the related parser-recovery follow-up.

## Post-ninth search and recovery decisions

Architecture search retains the read_architecture 50-item MCP limit (the store
accepts up to 100). Every search response reports total, offset and nextOffset;
continuation requires the returned revision. Changing the active revision cannot
silently mix a search. MCP result provenance uses relative paths without rewriting
model values or source text; internal snapshot identities remain exact. Edited
moves sharing a heading title only suggest a repair, with the old identity left
unresolved. This prefers explicit review over silent retargeting.

Opening an unchanged planning form creates no recovery draft. Once a user edits,
recovery continues to retain their work, including later reversions. Parser/type
guidance suggests supported spelling without accepting another language's syntax.

## Readable retained documents

An imported design should be readable without interpreting Markdown punctuation.
The post-tenth-freeze reading view retains exact source as a separate mode and
download. Raw HTML is escaped; remote images are not fetched. This is presentation,
not semantic interpretation. Missing local links explain the missing retained
path rather than navigating the live filesystem. CommonMark/GFM parsing is pinned
to MIT-licensed maintained packages rather than adding a handwritten parser.
Large rendered previews are bounded explicitly; source pages remain complete.

## Pointwise resource budgets (post-tenth semantic audit)

A cost expression describes work as a function of the same source inputs used by
its budget. Comparing max(work) with max(budget) is unsound: a smaller allowed
input can have a smaller budget. Missing numeric bounds must not silently turn a
budget into an established check.

Resolve budgets pointwise over nonnegative cardinalities. Normalize supported
additive/multiplicative cost polynomials, preserving shared variables; a signed
work-minus-budget upper bound at or below zero establishes coverage. Maximum
work alternatives must each satisfy the budget. Polynomial expansion has explicit
term, degree, alternative and operation caps; exhaustion is unresolved, not zero.
Constant budgets retain the existing concrete-bound check. Comparisons that cannot
be established keep the computed symbolic work but carry a pending budget
obligation. A positive conservative difference may indicate excess rather than a
concrete feasible execution; diagnostics must retain that distinction.

Regression probes: unconstrained n against budget 5; constant work 5 against
budget n with 0 <= n <= 10; and 2*n+1 against 3*n+2 without a numeric population
bound. The first two previously reported established. The last must remain useful
through a genuine pointwise comparison, not through skipped checking.

## Stable output identities and exact input checks

Initialized project roots flow through the frozen source snapshot into contract
projection. CLI scaffolding discovers that root; changing the entry file alone
cannot rename every declaration. Uninitialized standalone files retain the legacy
common-source-root convention. MCP output symbols and spans are projected to the
same project-relative coordinate system without rewriting emitted source text.

TypeScript permits fewer method parameters under ordinary interface assignment.
Contracts-only output therefore provides the type-only PymthegImplementation
check, which must be applied by the implementation file; the GUI and generated
comments say so. Go likewise needs its ordinary interface assertion. Neither is
presented as behavioural conformance or silently installed into handwritten code.

## Source-linked planning (post-tenth review)

Native source targets use project-relative `source:file#declaration` identity.
The existing owned analysis worker projects the canonical IR once; synchronous
normalization never runs on the coordinator. Source reads remain write-free.
Plan saves retain the selected source and dependency expectations atomically.
The retained catalogue also preserves earlier expectation hashes, so reviewing
one plan cannot replace the source another plan still relies on. Selecting a
source and reviewing all source changes are separate actions. Both are checked
for stale source before save. Partial source is never a passed requirement.

Nested initialization reuses the nearest initialized ancestor. Initialization
creates an ignore file inside local architecture storage; the SQLite database
is created only by an actual architecture write. Portable history export is the
sharing boundary; the live database is local state, not a team merge format.

## Rolling documentation selection and repair

An init-created documentation source retains `selection: project-documents`.
CLI and Studio folder refreshes preserve that filter instead of changing the
meaning of a source when switching interfaces. Browser folder names do not
replace an established absolute source location. Generated-directory exclusions
are recorded at their directory boundary; Studio's own recovery directory is
excluded from import-change metadata. No-op refresh still means no checkpoint.

Project setup resolves document conflicts inline using the existing hash-bound
choices. CLI init exposes the same resolutions and an explicit broken-link
acceptance flag. Conflict resolution produces another preview, not an implicit
commit. Source changes between preview and application invalidate choices.
Edited-move candidates are retained separately from heading identity and remain
suggestions. Repairing a plan's link clears that plan's pending move candidate.

## Eleventh review: output names and portable coordinates

Output renaming preserves already-valid spellings before allocating transformed
ones. Rust callables, parameters and fields use snake case; normalization of
`orderId` cannot steal an existing `order_id`. TypeScript reserved parameters use
a meaningful `Value` suffix with the same collision policy. Original source
names remain in provenance notes.

The typed-IR to output boundary projects declaration IDs, referenced type IDs and
source spans to one project-relative coordinate system. Initialized projects use
their root; standalone inputs use their common source directory. The plugin
payload, built-in mappings and contract manifests share this projection. Model
text, canonical analysis IDs and snapshot hashes remain unchanged. A portable
output document carries `sourceRoot: "."`; emitters must return supplied IDs
verbatim. Regenerating output may rename identifiers previously normalized
inconsistently, so implementation code still requires explicit review.

## Eleventh review: opening edited source and tracking local forks

Opening a clean source re-reads its current bytes, including navigation from a
plan. Unsaved buffers retain their previous base and require explicit conflict
resolution after outside edits. Opening a file never silently overwrites a draft.

A plan linked to a kept local document also monitors its separately tracked
upstream copy. Changes/removal since its relationship-review revision create an
attention item. The plan keeps its chosen local link. Acknowledgement does not
merge text or refresh evidence. Review compares the whole upstream document
conservatively when a precise corresponding section is unavailable.

## Post-twelfth corrections: contract and trial evidence

Standalone output roots use every captured source file, including recovered files without declarations. Explicit project roots remain authoritative; no source is reread. Exported notes retain cost quality, declared stability/atomicity/fresh creation and allowed resource transitions. Constraint expressions render from the existing AST, preserving values/grouping while ignoring comments, whitespace and redundant parentheses. This is structural normalization, not algebraic equivalence. Older baselines may show a one-time difference; review and replace them explicitly without rewriting history.

Input trials preserve assumptions accumulated by the shared interpreter, including on unresolved paths. They still omit cancellation injection and prove no universal property. Editing an input retires its pending request. GUI assumptions are expandable and paged. The isolated build, 425 local tests and nine compiler integrations pass. The two focused GUI tests now pass; the next full GUI sweep remains pending.

## Twelfth review: scope failures and retain historical links

Source-attention failures belong to their recorded source file, never to every
expectation merely because a diagnostic has code L003. Previously captured
dependency paths are checked separately so a missing import can be identified
as missing. Individual source details report completeness for their own closure;
global discovery warnings remain explicit limitations.

An ordinary planning edit with the same set of source targets preserves its
recorded expectations and source hashes without requiring those targets to
still exist. It does not acknowledge any source change. Explicit source-review
requests retain live-target validation. New links still require available
targets. Mixed edits that add links while retaining broken ones remain an open
follow-up, recorded in the twelfth remediation ledger.

## Twelfth review: deleted buffers and empty documentation sources

A deleted source file can remain an explicit in-memory analysis input. Opening
it never writes source. The editor identifies the missing path and offers a
separate copy or create-only recreation, preserving the same root confinement
and occupied-path safeguards as other saves.

An empty tracked documentation source remains a refresh, not a new empty
project. Its removals use the ordinary preview, link-regression gate and retained
history. Human change summaries exclude Pymtheg's import bookkeeping; the full
ledger remains available to the importer. Setup transport preserves the change
summary rather than dropping it during schema validation.

## Visual editor transactions and recovery

Visual controls project the checked IR into editable source ranges. They never
introduce a second executable model. An edit to a field uses the original range
and text, maps affected ranges, and updates the shared source buffer immediately.
A structural edit requests the real checker; controls cannot apply stale offsets.
Old responses cannot replace a newer local field edit. Invalid input stays visible
in its field while the source/check exposes the error. The same editor history
handles undo in either mode, and recovery retains source plus mode. Future rich
visual data/resource/event controls must follow this same transaction boundary.

Agent checks retain the candidate catalogue generated by their existing worker,
then compare only recorded source expectations within the captured source files.
Out-of-scope plans remain unassessed. Up to 10,000 impact issues are retained with
an explicit completeness flag; transport pages never silently imply that all
planning records were checked. Cancellation wins even during this last phase.

Parser guidance for JavaScript-style await, bare calls, optional result shorthand
and reassignment rejects the same unsupported forms as before, with concrete
alternatives. A valid identifier named `await` remains valid in expressions; only
the unsupported juxtaposition `await operation(...)` gets the special guidance.

## Per-component source expectations

A plan's source baselines must retain which linked root introduced each dependency.
An aggregate map cannot safely remove one root while another is unavailable, nor
represent different reviewed expectations for a shared dependency. Save a per-root
expectation/hash map; keep the aggregate fields for compatible readers. A retained
root is copied without re-acknowledging its source; a new or explicitly reviewed
root is captured through the normal worker. Removing a root removes only its map.

For legacy records, recover a root map only when retained catalogue hashes match
its recorded expectations, including the dependency-bearing declaration hashes.
Otherwise retain a conservative superset and flag that attribution needs review.
Never silently discard a potentially retained dependency or insist on a live
missing file merely to save an ordinary status edit. Source-attention comparison
must use each root's baseline and deduplicate shared findings.

Grouped source review now uses one analysis worker with explicit additional entry
files, rather than one snapshot per selected root. A plan may select up to 500
roots; the unchanged parser/worker bounds (2,048 loaded files, 8 MiB source and
owned cancellation) still apply to their combined import closure. Exceeding a
bound cannot establish complete evidence. This removes the separate 32-file root
limit and repeated parsing of shared imports; broad project-wide search remains
a separate indexing decision.

Implementation links distinguish intent from administrative review metadata.
For native planning records, intent includes their title, detail, acceptance,
relations, custom design fields and the recorded semantic source expectations.
Status, evidence notes/revision pointers, raw source hashes and the representation
of per-root provenance are administrative and do not by themselves invalidate a
code link. Reordering relation sets does not change intent. Older links retain
their original entity-content comparison until explicitly renewed; new links
record the intent-hash mode. This is structural change detection, not a proof
that prose or implementation behaviour is equivalent.

Implementation bindings are many-to-many: adding a declaration adds or renews
that exact plan/declaration pair, never replaces a different pair. The first
bounded UI supports up to 20 declarations per planned record and 100,000 total
bindings; larger plans must be divided before adding more. Each pair retains its
own reviewed plan/code hashes. A plan's aggregate status keeps any missing,
changed, unknown or unfinished part visible. Removing a pair is an explicit,
revision-guarded metadata edit, including when its code has disappeared.

A missing expression immediately before a structural delimiter can be represented
as a zero-width recovered expression hole, while retaining its enclosing flow and
block ranges. The parser still emits an error; the source stays recovered and its
claims remain incomplete. This lets an empty block-editor field survive a fresh
parse/restart without keeping a second saved AST as semantic truth. Recovery must
leave the delimiter for its enclosing construct and must never invent a value,
zero bound or successful result. Other syntax failures keep declaration recovery.

Visual resource authoring reads bounded block scopes from the canonical resolver.
It does not reconstruct local declarations or infer ownership in the browser.
Choosing a declared destination can still produce an illegal-transition finding;
in-scope resources can still be borrowed or moved. Creating a resource creates an
obligation, not cleanup. Adding cancellation starts with an explicit unknown.
Step insertion goes before a trailing return/propagate and keeps that exit's
leading notes attached. Resource state/rule previews and choice lists have explicit
caps and totals; the original definition remains available in Text.

Standalone shape editing shares type spelling, reference validation, comment
retention and source/impact projection with interface editing. Preview never
writes source. Draft recovery merges independent members and requires explicit
choices for conflicting edits or deletion versus modification; incomplete
duplicate names must remain intact rather than collapse during merge. Recovered
syntax anywhere in the captured impact scope prevents a complete-impact claim.

Candidate code-file discovery is metadata only, not code observation. It streams
directory entries with cooperative cancellation and does not follow discovered
symlinks. Limits are 10,000 files, 5,000 directories and 100,000 entries; omissions
remain explicit. Three session-pinned inventories support pages and relative-path
search without repeated scans. Capture separately validates and reads selected
paths. Discovery does not create an architecture database or execute source.

## Thirteenth-review follow-up: one source and explicit unfinished links

Use the canonical formatter for structural visual edits instead of maintaining
a second indentation policy in the browser. This is an explicit source-authoring
operation; it does not reparse once per analyser. Format/check transport may fail,
so pending edits must validate the original buffer and component lifetime before
application. Navigation and newer source win over late responses.

Keep implementation-link drafts in the existing local recovery record, keyed by
planned entity identity. Persist the original source context and user text, never
a review checkbox. Fresh acknowledgement refers to the currently displayed
plan/code; it cannot be inferred from opening a saved draft. Do not silently drop
other drafts after one link is saved. Resource limits reject new drafts rather
than evicting unfinished work.

## Create-only declaration forms

New declarations append to source through a source-hash-bound preview; existing
names refuse creation rather than switching into edit mode. Reuse the signature
and nested type writer, and keep explicit work/atomicity assumptions separate
from bodies. Resource state-name edits update unambiguous form references;
removing a state removes its cleanup membership and leaves any invalid initial
or transition choices visible for correction.

One unfinished creation form is retained. Resuming always obtains current
source/type context and a new preview; there is no recovered approval bit.
Large invalid form changes are refused before replacing the retained form.
Existing resource definition editing and full event/machine authoring are
separate, still-open controls.

## Per-link implementation review baseline

Use a retained checkpoint reference and validate the binding's snapshot and node
hashes before comparing. Do not silently recover a legacy/lost baseline by name
or search through history. Present unavailable history honestly and allow a
separate explicit review of the available current version. Reviewing one pair
retains its existing reason and changes no other pair or unfinished authoring
form. Source/relationship differences are structural evidence, not conformance
proof. Diff work shares the owned query worker and deterministic display bounds.

## Existing resource lifecycle authoring

A lifecycle edit retains the resource identity and does not migrate state uses.
Shared validation prevents create/edit semantics drifting. Recovery compares the
structured lifecycle, so unrelated source comments do not force a rules conflict;
changed rules are shown beside the user's edit and need an explicit choice.
Source hash and buffer guards remain authoritative at preview/apply. Existing
notes are retained with their old line provenance when a definition is rebuilt.

## Cross-file type selection during declaration creation

Search results describe parser-discovered candidates, never a universal verified
type catalogue. Reuse requires explicit nominal identity and source provenance.
A preview checks the selected source closure through the ordinary worker/IR;
adding a whole-file import must not silently shadow names or create a cycle.
Existing signature/type editing retains its stricter visibility policy. Keep
original and expanded snapshot identities distinct and validate imported source
hashes again before applying. Source/API/MCP and the real GUI restart/stale-source/import checks pass;
current audit records the exact browser coverage.

## Missing delimiter feedback

When a required semicolon is followed by a clear statement/declaration boundary,
the parser reports a zero-width insertion location after the previous token.
Comments and whitespace stay untouched. Ambiguous tokens retain the ordinary
expected-token diagnostic. This changes feedback only: no delimiter is inserted,
the malformed declaration is still recovered, and dependent evidence remains
incomplete. The same finding and location feed CLI and Studio explanations.

## Event-model declaration forms

Finite machine creation shares the existing source-preview and recovery
transaction. Numeric bounds stay decimal strings and are validated with BigInt;
empty expression fields become explicit unknowns. The ordinary parser checks
individual authored expression boundaries; the canonical IR/checker still owns
typing and lowering. No second browser expression evaluator is introduced.
State renames never rewrite arbitrary expressions by text replacement. Existing
machine definitions still use their checked field cards or Text. The real GUI restart/counterexample/correction journey now passes; current
audit records the exact browser coverage.

## Shared declaration starting points

The declaration-kind registry owns the GUI labels, purposes and MCP creation
choices. Both entry points use `initialDeclaration` for fresh editable examples;
agents can request one kind without downloading all shapes or consulting a
separate grammar guide. These are authoring defaults, not inferred project facts
or approved assumptions. The normal source-hash preview and checker still apply.

## Simultaneous implementation conditions (fourteenth review)

A plan/code link can have several independent problems. `statuses` retains all
applicable conditions; the legacy `status` is the highest-priority condition,
with missing code and unknown coverage preceding plan/code changes. Each link's
reasons are retained independently, and record conditions aggregate all links.
Counts describe condition membership rather than a disjoint partition of rows.
GUI lists show all conditions; compact graph labels announce additional ones.

Unsaved import validation receives only changed editor buffers. Cached copies
of unchanged files cannot override freshness checks against disk. A real type
import/restart/stale-source browser journey exposed and verifies this boundary.

After applying a source form, focus is a request against the exact target
file/text. Blocks waits for that checked document before focusing its named
card; Text returns focus to its editor. Navigation, newer edits or a user's
existing focus invalidate or supersede the request. Modal cleanup never relies
only on a DOM opener that may have been replaced by the recheck.

The formatter now uses LF offsets consistently and retains at most one blank
line between source lines. Tokens and comment text are preserved; deliberate
runs of blank lines are no longer part of the formatting contract. Bounded code
diffs report how many lines of the changed region were omitted on each side;
long individual lines can still be shortened separately. Old retained source
bytes are never reformatted by viewing a comparison.


## Source dialogs own keyboard commands

Every source declaration dialog participates in the shared modal boundary.
Background navigation/editor regions are inert, and Blocks save shortcuts
are detached while the dialog is open. A browser regression instruments actual
fetch calls during Ctrl/Meta-S; absence of an accidental save is asserted after
the key handler completes, without a timeout-based negative assertion. Apply
still hands focus to the matching checked source card after the dialog closes.

## Operation precondition and guarantee fields

Operation creation may carry bounded optional expression arrays. Omission means
no additional rule; adding a blank field means an unresolved expression, never
implicit truth. Event and contract authoring share one real-parser boundary
validator. It checks field containment only, not names/types/proofs; canonical
analysis continues to decide those. An abstract guarantee is a labelled
environment assumption. Existing drafts without the new arrays remain valid.

## Feasibility witnesses in human reports

Feasibility analysis retains mathematical integers as BigInt in memory. Text
rendering uses the same decimal-string-aware serializer as JSON reports, rather
than raw JSON.stringify. Presentation does not coerce witnesses to floating-point
numbers or change evidence status. Real CLI tests cover positive and negative
integers beyond the safe-number range and preserve a violating call's exit code.

## Behavioural evidence for abstract guarantees

Restricting abstract operation outcomes with `ensures` must add an explicit
per-operation postcondition assumption to the flow's evidence. Generic
"abstract outcomes/effects" wording is insufficient on its own when a safety
result depends on an unverified external guarantee. This changes evidence
wording, not which outcomes the source semantics permits.

## Atomic range forms retain unfinished input

Numeric event-state bounds are a single explicit form transaction. Partial input
is a bounded durable draft, not parser-invalid source. State identity uses the
machine/state name pair plus source-state hash, never an absolute path or list
index. Both current bound spans and the state hash must still match before
application. Generic changes inside the state invalidate the projection until
rechecking; unrelated edits preserve it. The form shares range validation with
machine creation and source undo with Text. A source-confirmed range violation
remains a design error; widening a range does not establish a safety rule.

## Unanswered type choices belong to drafts, not source

New authoring value slots no longer silently mean Text. The shared authoring
shape has a draft-only `unselected` member. Recovery accepts it, while complete
validation and the common type writer refuse it with the field/input name.
This adds no language type or checker semantics. Legacy selected forms and
labelled example templates retain their existing values. Interface/creation
previews cannot generate partial source from an unanswered slot.

Draft presentation is separate from source spelling: conflict review must show
unanswered values without emitting them or throwing. `describeDraftType`
validates the bounded draft shape and returns explanatory text. Both source
writers and complete preview validation continue to reject unselected types.

## Unused scope entries do not erase source failures

A fully constructed finite flow graph that contains a source violation retains
unused-scope issues rather than throwing the graph away. Backends still need to
find the witness, and source replay still validates it. Configuration issues are
reported separately (B014); non-violated properties remain incomplete while the
scope is invalid. Safe graphs with unused entries and invalid used values remain
rejected. Plain model emission refuses the invalid scope and publishes nothing.


## Carry assumptions to the consuming check

Abstract scalar return guarantees may narrow the existing interval/Bool facts
only after all preconditions are established and the declaration is unblocked.
The shared feasibility fragment first rejects known contradictory guarantees.
Concrete flow postconditions never become facts merely because they were written.
Assumption provenance follows referenced facts and branch conditions into consuming
calls and return evidence, rather than decorating a producer call that proves
nothing about its output. Unsupported relations are not silently solved.

Formatter parse failures are language errors (exit 1), identify the first real
source location, and never write the malformed file. Repeated related spans are
rendered once; a range-caused invariant failure directs attention to the assigning
event without hiding either independently replayed finding.


Conjunctive guarantees must remain consistent after substituting actual call
inputs. A supported narrowing checks each conjunct against accumulated facts;
an impossible call-specific contract yields V002 rather than a fabricated return.
Boolean equality constraints share entry-feasibility handling. A pure helper's
body supplies facts only when its own preconditions are established, preserving
the same boundary through nested contract expressions. Bounded truth-table
comparison is independent evidence for this fragment, not a universal proof.


## Provisional names and stable compatibility identities

The public CLI/source suffix now have a dependency-free shared definition in
`shared/identity-values.ts`. Node's existing identity module re-exports the same
object; browser forms import the pure values without Node crypto. Discovery,
scenario validation, recipe/collision filenames and generated commands use this
definition. There is no runtime rename setting. Tests load the consumers with a
different provisional CLI/suffix and verify their behavior.

Storage directories, report schemas and history identities remain compatibility
formats. Changing the public name must not silently abandon existing project
state. Package bin metadata, launcher, docs and visual branding are explicit
release edits; storage changes require a separate migration decision.

## Per-file retained code versions (seventeenth review)

The first observed-code store used one pretty-printed graph document per capture.
That crossed the 16 MiB document bound on a doubled real codebase and duplicated
unchanged graphs until full history crossed 64 MiB. New captures keep a compact
`pymtheg.observed-parts/v1` manifest plus `pymtheg.observed-file/v1` parts keyed by
source path. Content-addressed architecture blobs deduplicate unchanged parts;
only the small manifest carries version labels and array-order runs. Reconstructing
an observation checks each part hash, source provenance and complete ordering,
then validates the original public observed-graph schema. Legacy observations
remain readable without migration writes. Removed parts leave the active snapshot
and native inventory; immutable history preserves their old blobs.

The architecture-document count remains 4,096. Reserved code parts have a separate
10,000-file count; snapshot/history validators enforce both. Byte and retention
limits remain 16 MiB per part, 64 MiB per snapshot/archive and 512 MiB retained
content, with no automatic eviction. Capture retains the 32 MiB source and bounded
AST-work limits. This is bounded storage, not an unbounded repository backup.
Capture receipts report novel/reused blob bytes including version metadata.
A mixed 1,006-file real-source corpus with nine labels and one changed file fits
portable history and reopens every version. Larger repeated full-source copies
hit the existing AST work limit; their refused runs are retained, not counted as
successful captures.

## Candidate arguments and stable operation clauses (seventeenth review)

A supported scalar precondition with a mixed inferred input range now exposes a
located C006 review warning and bounded candidate arguments. Sampling is capped
at 256 combinations of at most eight scalar arguments; unsupported values stay
pending. The candidate fails the rule under the existing typed fact evaluator,
but independent argument ranges can lose correlations and path reachability.
The result therefore remains inconclusive with an explicitly unvalidated witness.
It does not become a confirmed counterexample, discharge an obligation or justify
an assumed guarantee. CLI, Studio findings and agent reads retain that distinction.

Operation descriptions now expose original clause indices. New forms retain those
indices through field edits, removal, additions and draft recovery; added clauses
use null. The rewrite validates indices and edits each surviving original span,
so deleting an earlier rule or cost cannot move another rule onto its note.
Removed inline notes are explicitly marked as belonging to a removed clause;
empty owned lines are removed. Legacy clients without indices match unchanged
clauses before using remaining positional slots. Clients editing and deleting
clauses together should supply origins to preserve their intended association.
Explicitly rebasing an entire saved form onto changed source still requires the
existing source comparison and choice; it is not an automatic semantic merge.

## Observed target origins (reader v4)

The TS/JS reader retains project resolution separately from target origin.
Unresolved calls/imports may be identified as known unshadowed builtins, external
package imports, local bindings or unknown targets. A shadowed global is a local
binding or resolved project symbol, never presumed a builtin. Origin is navigation
metadata: it does not establish the runtime target or complete relationships.
Whitespace in chained target labels is normalized without changing source or IDs.
Reader v4 has a new snapshot identity; older graphs remain readable. Graph pages
retain names/origins and disclose both record-list and page-edge truncation.

## Headless reader navigation and constrained test workers

Guidepup Virtual Screen Reader 0.33.0 is pinned as a development dependency. It
simulates reader navigation and actions in the real headless app; browser-native
accessibility snapshots independently check roles/names and background exclusion.
It does not replace native screen-reader or human-user testing. Tests use bounded
navigation counts, modal-cycle detection and actual source/focus results. They
never rely on startup sleeps or relax product acceptance to fit a resource limit.

The Firefox core identifies a failed SwComposite thread creation (EAGAIN) before
navigation. A test-only profile bounds content pools, disables prelaunch and
renderer multithreading, and uses software rendering. The Go-based test bundler
uses GOMAXPROCS=1 to fit the shared one-core/task budget. No pc-tools limit,
user desktop setting or security sandbox changes. Resource exhaustion remains
explicitly unresolved rather than a passed assertion. At Karl's direction, no
further Firefox investigation is part of this loop.

## Eighteenth review: continuations, live design and bounded code observations

Contract analysis returns surviving facts from each block. Early returns remove
paths; surviving alternatives join by interval hull and shared Bool knowledge.
Loop execution is never presumed. Candidate call arguments remain unvalidated for
joint reachability. Bounds name actual inputs; unknown names cannot introduce
implicit proof facts.

The implementation view keeps its selected immutable design and code checkpoints,
and separately checks current design through the existing canonical source
catalogue. Native plans use their own expectations; directly bound design nodes
use their retained dependency closure. Current design drift/uncertainty coexists
with every code status. Reading a graph never accepts a changed expectation.
The displayed design declaration is original `.pym`, not serialized IR.

The typed contract projection marks transitive remote/io suspension once.
TypeScript emits Promise results and async fail-fast stubs for those callables;
local/pure callables stay synchronous. Plugins receive the same maySuspend flag.
This is a target representation, not a claim that effects are implemented.

Observed file v2 uses bounded dictionary references and tuples, with source file
provenance implicit per part. Legacy v1 parts and monolithic graphs remain readable.
Expanded graphs still pass the public validator. AST visits scale deterministically
with captured bytes (2M minimum, 16M maximum), with per-file limits and explicit
partial coverage on exhaustion. The capture worker heap scales from 512 to 1024
MiB with captured source bytes; exhaustion names file/byte counts and narrowing
advice. This does not change browser cgroups or source/storage transfer limits.

Component contract forms reuse the canonical metadata spans and guarded source
preview. Named budgets/bounds preserve notes; ambiguous legacy rule edits require
origins rather than guessing comment ownership. A parameter rename warns explicitly
about retained body/contract references; it does not silently rewrite identifiers.
Recovery ownership changes are pushed to other windows without changing their
source save bases or overwriting their buffers.

## Nineteenth review: typed iteration and one review authority

Contract-loop facts come from the resolved count type in the canonical IR. A list
iteration binds an element, not an index: Int stays unbounded in sign, Nat is
nonnegative, Bool is Boolean and unsupported shapes stay unknown. A cardinality
iteration binds [0, max(count)-1]; a known zero count has no body obligations.
Assertions constrain continuing paths. Bounded scalar exclusions avoid suggesting
values removed by guards. Immutable Boolean aliases carry the expression and its
source binding identities, so later interval refinement keeps the same meaning
while a different binding cannot inherit the predicate. This is bounded scalar
reasoning, not a general theorem prover.

C006 retains its candidate-only meaning and unvalidated witness. Candidate search
uses the rule's referenced scalar inputs, rather than refusing a realistic signature
because an unrelated input is a string or record. C007 exposes a still-unestablished
rule when no concrete candidate is inferred. Neither warning is a confirmed trace.

Source-link review uses per-plan source expectations exclusively; the historical
Markdown/record target comparison skips source links. Evidence freshness remains
separate, so reviewing a changed source does not re-verify old test evidence.

Oversized code is explicitly omitted before parsing, with name, size and reason
in the observed graph. No content/hash is fabricated for unread bytes. Capture
scope includes the omission, coverage is partial and CLI exits 2 when a partial
observation is available. Successfully read files retain their own complete
coverage. Portable history preserves these omission records. Source output guards
cover requested, captured and omitted paths, including existing symlink aliases.

New source folders are previewed without writes and created on explicit Save or
Create, after project confinement and source-policy checks. Operation metadata
insertion owns preceding whitespace at the insertion boundary to avoid generating
formatter failures without reformatting unrelated source. Vite uses the runner
config loader; reviewer build copies must keep their cache/temp directories private.

## Twentieth review: signed refinement and evidence boundaries

Fact refinement folds integer constants with the same affine representation as
comparisons, including negative bounds in either orientation. Boolean equality
retains an immutable alias's predicate. Disjunctive continuations join alternatives
conservatively; at most 32 explicitly excluded integer values are retained.
Infeasible assertions emit C008 with an unresolved feasibility result and assumption
provenance, rather than silently omitting the unreachable continuation. This is
not a replayed counterexample. C006 messages retain original argument positions
when unrelated formal parameters are excluded from a candidate.

An upper work bound above a budget still fails acceptance, but is inconclusive
with an unvalidated witness and an explicit path-feasibility obligation. A bound
comparison alone cannot establish an executable counterexample. Exact straight-line
cost derivations retain their existing representation.

Code capture first attempts its normal whole-scope parse within the unchanged
512–1024 MiB worker heaps. On worker-memory exhaustion, whole source files are
partitioned deterministically into 3 MiB contexts and captured sequentially. One
version combines all successful partitions' declarations and existing edges.
Cross-partition relationships are not inferred; the graph explicitly has partial
relationship coverage. No partial version is retained if a partition fails or the
combined graph exceeds the existing node, edge, snapshot or storage quotas.

Large v2 dictionary parts may be stored in v3 deflate/base64 envelopes to avoid
archive growth from JSON escaping. Expansion is bounded to the existing 16 MiB
part maximum, checks the exact byte count and accepts only one v2 payload (no nested
compression). Old parts are read without migration or rewriting. Storage quotas
continue to measure the actual retained and exported bytes. Both writers and
readers also enforce a 64 MiB aggregate expanded-part bound. Readers preflight
all declared expansion sizes before decompressing any part, so many individually
bounded compressed parts cannot cause unbounded aggregate allocation.

The GUI harness forwards its explicit engine to each bounded child. Its diagnostic
controller retains console/crash events, recent DOM, pending requests and observed
controller/in-process-server event-loop delays. These timers collect diagnostics;
they are not acceptance criteria. File-chooser interception starts before keyboard
interaction. Virtual-reader and browser-tree evidence remains distinct from native
screen-reader use, and no Firefox or desktop exception is introduced.

Full WebKit coverage additionally found transport-specific import metadata drift:
folder pickers can omit hidden/private paths that CLI discovery reports. Persisted
inventory exclusions now retain source-relevant entries, with private/generated
ones canonicalised away. On refresh, semantically equal old/new metadata preserves
the prior bytes, including legacy inventories. Incoming browser folder names still
cannot relocate an absolute CLI source. Real source repoints and document-set
changes remain changes; historical records are never rewritten.


## Twenty-first review: process isolation and import preflight

Code capture owns a bounded child process rather than a worker thread. Input is
per-file JSONL; output is the existing bounded manifest/parts representation.
Cancellation and deadline cleanup own the entire child process group. Native V8
allocation failure triggers bounded sequential partitions without aborting the
caller. Incremental snapshot hashing avoids one aggregate source string. Reader
v6 changes capture identity; old observations remain readable. Partition reader v2
withholds targets whose declaration names occur in multiple partitions, including
ambient/merged globals. All cross-partition relationships remain explicitly partial.

History validation decodes every distinct code document set before commit; bundle
preview applies the same decoder. Hash validity alone is insufficient. Plan-only
metadata and a selected code checkpoint decode independently, so unrelated damaged
legacy code cannot block a new capture or healthy historical read. Existing byte,
count and retention quotas remain unchanged; no data is evicted automatically.

C009 qualifies a violated condition on an unvalidated source path. Branches,
iterations, caller requirements and concrete calls may overapproximate reachable
states; a false condition there is pending, never a complete counterexample.
Abstract operation results retain their explicit assumption provenance. Supported
single-variable affine comparisons refine integer ranges with sign reversal and
floor/ceiling division. Safety established over those conservative ranges remains
valid; no general nonlinear or source-reachability proof is claimed.

Folder discovery excludes dotfile documents consistently across CLI and browser
transports. Hidden content retained by an older folder import is preserved on
refresh rather than interpreted as deleted. Individual explicit file imports and
ordinary document editing remain available. Runtime exclusion metadata is normalized
at every path segment; visible document edits/removals remain reviewable.


## Twenty-second review: source witnesses and capture ownership

Capture now separates the source owner, an IPC-connected supervisor and the parser.
Only the parser performs TypeScript work. The supervisor reaps its process group
and removes the transfer on owner disconnect or cancellation; it stays alive while
the owner reads the completed receipt. Unexpected supervisor exit also triggers
owner-side parser cleanup. New transfers have a small owner marker. Startup cleanup
checks directory ownership, regular bounded marker files and a demonstrably dead
PID; active and unknown legacy paths are never inferred to be removable.

There is no fixed wall-clock capture cutoff. Existing source, AST-work, graph,
heap and storage bounds remain, and users can cancel. Resource exhaustion still
cannot become a successful complete observation. Native allocation failure uses
the existing bounded partition fallback. Reader v7 leaves unresolved computed keys,
mutable callable bindings, callback parameters and dynamic function choices unknown;
TypeScript structural signature compatibility is not runtime target identity.
Partition reader v3 also withholds ambiguous owner-qualified methods.

Contract witness search uses the canonical typed source executor, never reparsing
or running application code. It tries at most 64 source input combinations for a
condition, 256 new trials per analysis and 100,000 total executed steps, with at
most 1,000 steps per trial. Samples include scalar path bounds, source/condition
literals, Booleans and bounded simple compound examples. Unsupported or exhausted
search remains pending. Only a replay that fails the exact call and required
condition promotes a finding to C004/source_replayed with its inputs and assumptions.
It is one concrete counterexample, not proof for every input. A previous assertion
or call failure cannot confirm a later condition. MCP translates only witness
provenance; modelled input values remain exact.

Architecture and Design editor are explicit, idempotent destinations. Connection
labels use retained record/declaration names while keeping stable IDs as data.
Malformed requests remain 400, export quota refusal is 413 with narrowing guidance,
and store contention is 503. Validator locations are retained without raw Zod arrays.


The same bounded replay also confirms return-guarantee failures as C005. Its
finding points to the exact failing guarantee, with source inputs and assumptions;
it does not attribute an unexecuted return to another path's witness. Unreachable
returns remain qualified. A previous failing assertion or call cannot confirm a
return guarantee that execution never reaches.


Report comparisons also inspect session completion, and Studio comparisons inspect
the containing run status. A cancelled typed-only report is incomplete even when
all properties it emitted finished. A missing shared work estimate is reported as
missing comparison evidence, not unchanged work. The investigation journey waits
for exact submitted run IDs and includes coordinator-event-controlled cancellation.

## Project-fit follow-up: complete search and qualified source witnesses

Assessments of private trial projects are kept outside the repository. No live
project is migrated by this follow-up.

Architecture index v17 indexes the complete supported record text rather than a
64 KiB prefix. Heading sections and retained source contracts also have complete
search projections. Existing document/snapshot/index-visit bounds remain; no
search truncation is hidden behind a successful index. Older projections rebuild
from immutable retained originals, and v16 bundles remain accepted. Reads do not
rewrite the database or historical document bytes.

The source witness sampler normalizes signed integer literals before collecting
adjacent values. It orders parameters by stable name, varies each input before
Cartesian products, and includes diagonal combinations. The existing 64 examples
per condition, 256 new trials per analysis, 100,000 total steps and 1,000 steps per
trial bounds remain. Search exhaustion stays unresolved; parameter renaming and
unrepresented input shapes can still affect which examples fit the budget.

Input trials and contract witnesses may execute a typed prefix before an
unfinished placeholder. Type errors and recovered syntax still block execution.
Reaching a hole stops the trial as unsupported; it never fabricates a value or
skips an instruction. Whole behavioural lowering still rejects incomplete source.
Only the exact call/condition or return condition that actually fails can confirm
a witness, and unresolved source remains incomplete outside that counterexample.
MCP summaries count these source-replayed witnesses as counterexamples.

Reader v8 applies ambiguity and mutation checks to object receivers and repeated
CommonJS exports as well as callable bindings. Object-literal method identities
include their binding scope. The changed reader identity prevents treating a new
interpretation as an unchanged old code version; historical observations remain
readable. Dynamic receiver choices are unresolved, not guessed from a compatible
TypeScript signature.

Missing or ambiguous source links cannot be acknowledged as current in Studio.
Their historical link can still be saved, including a superseded plan, without
renewing review. Remove or explicitly replace a missing target before reviewing.
Invalid observation choices use a typed input error and HTTP 400. History quota
advice points to supported individual-revision export rather than a nonexistent
revision-subset operation.

Partition fallback now retains its initiating reason. A diagnostic-confirmed heap
failure is distinct from an unexplained signal or native abort; SIGKILL alone is
not proof of memory exhaustion. The same bounded fallback may preserve declarations
while leaving cross-partition relationships unknown. A 24.9 MB real-package probe
still partitions. Releasing compiler context before graph validation did not change
that result, so that experiment was reverted; its inputs, diff and results remain
in evidence. No memory limit was raised and no missing relationship is claimed absent.

### Pending nested authoring edits

The follow-up WebKit sweep saved an old default field name after a name/type edit.
The failed run is retained. A controlled pending-render fixture reproduces that
same loss with the retained old editor; a merely successful rerun is not treated
as a repair. Type and recipe fields now compose each accepted local edit against
the pending draft until the parent commits new props. New committed props still
replace that draft. Existing source baseline, preview, recovery and save-conflict
checks are unchanged. The regression covers both nested field-name/type edits and
sibling input-name/output-type edits, then creates actual checked source.


## Review 24: stable witness allowances and observed dependency review

Witness attempts belong to a condition, with lexical parameter-use ordering and
cache costs charged identically to fresh executions. This removes dependence on
alpha-renaming and unrelated project conditions without increasing the per-condition
64-example/64,000-step allowance. Bounded misses remain unresolved.

Dependency review uses captured lexical bindings and resolved relationships, with
iterative strongly connected components for cyclic graphs. It does not substitute
whole-file hashes for dependency evidence or silently reparse historical source.
Legacy captures/reviews remain readable without this baseline. Reader v9 adds
mutation/alias conservatism; its identity changes when interpretation changes.
Comparisons expose concrete retained dependency edits while explicitly qualifying
uncaptured runtime dependencies. Index v18 projects decoded authored search values;
older indexes rebuild read-only and older bundle versions remain accepted.


### Bounded import recovery and lossless code-part storage

Partition reader v4 resolves explicit named/default/namespace ES module imports
against captured export identities and the complete selected file inventory.
TypeScript's module resolver uses that inventory; no uncaptured file is read and
no application code is executed. Dynamic exported function choices and unobserved
relationships remain unresolved. Import-syntax names are not runtime references.
Recovered targets are checked against a full parse on retained real source.
Other cross-partition relationships remain unknown, so the combined graph stays
partial. Existing source, AST, heap, graph and retained-byte limits are unchanged.

The reader no longer borrows a structurally compatible call signature to choose
a runtime target. Static object destructuring follows the actual initializer;
literal-key methods use their declared property symbol. Unsupported values remain
unresolved instead of borrowing another function's signature.

Code dictionary parts v4 can derive a declaration hash from its exact retained
signature when the hash matches, rather than storing a duplicate digest. Provider
hashes that differ remain explicit. Older v1/v2 and compressed v3 parts remain
readable; the v3 compression envelope can contain one v2 or v4 dictionary part,
never nested compression. The same 16 MiB per-part and 64 MiB aggregate expanded
bounds are enforced before decoding. This is lossless storage, not raised quotas.
Lexical references retain only their first source site per owner/target pair;
call-site counts remain separate from these dependency-pair counts.


## Review 25: mutation provenance, scoped partitions and witness priorities

The review-25 reader was `typescript-ast/v10`; partitioned captures use
`typescript-ast-partitioned/v5` and dependencies use `lexical-v2`. Imported live
bindings share canonical mutation identities. Captured direct Object/Reflect
mutation APIs, destructuring write targets and writes forwarded through local
helper parameters withhold uncertain callable targets. This is a bounded analysis
of captured syntax, not complete JavaScript alias/escape analysis or execution of
external helpers. Budget exhaustion withholds targets and reports partial coverage.

Namespace constant reads, whole-enum declarations and captured binding writers
contribute dependency evidence. Writer changes retain concrete source excerpts;
module-level writes do not substitute a whole-file hash. Dynamic or uncaptured
writes remain unknown. Mutable exports can retain dependency references without
being recovered as confident call targets across partitions. Type references identify
declarations independently of runtime mutation; they do not establish dispatch.

Private declarations in external modules retain their resolved relationships when
another partition contains a private declaration with the same name. Global scripts
and global/module augmentations retain the ambiguity safeguard. Legacy captures
without scope metadata keep the older conservative treatment. No missing global
or cross-partition relationship is claimed absent. Code dictionary v4 retains the
optional scope flag and omits unused edge slots losslessly; all existing expansion,
heap, source, graph and storage bounds remain unchanged.

Witness dimensions now use canonical self-marked expression contexts, flattening
and sorting Boolean conjunction/disjunction contexts. Numeric and text candidates
are relevant to each input's uses and the target condition. Unused literal lets
no longer fill candidate slots. Lexical aliases/shadowing remain explicit. The
64 examples, 64,000 source steps per condition and 1,000 steps per trial are
unchanged; bounded misses still remain unresolved. Only execution of the original
typed IR at the exact condition confirms a counterexample. The retained fuzz runs
exercise renaming, parameter order, conjunction swaps, unused literal padding and
unrelated earlier flows; they are not a proof of arbitrary program equivalence.

Architecture index v19 includes located planning-schema warnings (first four
fields plus an omitted count). Older indexes rebuild from retained originals
without rewriting them. Explicit unknown implementation and review-history
revisions return 404; the default empty implementation workspace remains empty.
Historical index v18 bundles remain readable.

Captured writes through static imports are retained as explicit provenance across
partitions. Merging withholds calls into the affected exported declaration and
connects its dependency baseline to the captured writer. Top-level write excerpts
remain separate from unrelated module source. Global collision checks remain
conservative; private module names do not become global merely through partitioning.


## Review 26: escaped receivers and canonical source-witness priorities

The review-26 observations used reader `typescript-ast/v11` and partition reader v6.
A receiver that escapes through an array/object container, argument, constructor,
return value or captured `this` write no longer supplies a confident method target.
This is deliberately conservative: even a read-only helper can make its receiver
unresolved unless the reader establishes the binding remains local. Scalar copies
are not object escapes. Passing a callable does not change its direct callable
identity; mutable properties of that callable remain separate. Static direct calls,
ordinary local receivers and unambiguous CommonJS aliases retain controls.
Captured imported escape metadata propagates across partitions without inventing write
provenance. Old observations remain readable. No application code is executed.

This supersedes v10's narrower helper/reflection coverage: v10 did not cover
constructors, destructured/arguments parameters, callback/container propagation
or every Object/Reflect alias. The new boundary is escape conservatism, not an
enumeration claiming complete mutation or JavaScript runtime analysis. Dynamic
and uncaptured relationships remain unknown; source/body presence is not conformance.

Module-level destructured bindings retain their initializer dependencies. Captured
class-static member writers contribute fingerprints and exact retained excerpts.
Linked records state when their declaration has unresolved outgoing calls whose
changes cannot be tracked; that information does not fabricate a changed dependency
or prevent an explicit review of the available evidence.

Witness priorities use canonical atomic comparison contexts, independent of
Boolean nesting, mirrored operand order and negation. Bounded pure-rule expansion
uses resolved declarations from the same typed IR. Shared integer-affine semantics
supplies normalized comparison keys and inverse boundary candidates, including
related-input boundaries. Candidate ranking gives these boundaries precedence
over incidental arithmetic literals. A target-input marker avoids ties with
unrelated earlier calls. Boolean companions and related boundary assignments fit
inside the same 64 attempts, 64,000 source steps per condition and 1,000 per trial.

These transformations affect sampling only: the original typed source executor
must still reach and fail the exact reported call/condition before a finding is
confirmed. No canonicalized guard is substituted into execution or proof.
Rule/context traversal is deterministically bounded; arbitrary logic, large
candidate spaces and exhausted search remain unresolved. The tested invariances
are not a claim of complete semantic equivalence or universal proof.


## Review 27: classified object uses and resolved guard facts

Reader v12 classifies every runtime expression use: only recognized local reads,
aliases, scalar copies and captured call receivers retain method certainty. An
unclassified object use withholds it. Logical/concise returns, defaults, fields,
yield/template/JSX positions therefore do not rely on a separate escape-position
allowlist. An escaped or patched instance invalidates internal class `this` dispatch;
constructor origins propagate across partitions (v7). This is a bounded, conservative
source reader, not complete JavaScript runtime analysis. Read-only-looking helpers
can still produce unknown targets; unresolved edges are visible on linked records.

Direct require alias paths share captured CommonJS ambiguity checks before cached
resolution. Review 28 found that CommonJS barrels bypassed those checks; the
current boundary and repairs are recorded below.
Older captured graphs remain readable. Destructured initializer calls, literal
static element writes and captured instance-field writers now contribute dependency
evidence. Comparisons show a declaration's own edit when a captured dependency
cycle makes that edit part of its fingerprint, avoiding an unexplained empty list.

Local range refinement now projects bounded resolved pure-rule bodies from the
same typed IR, after checking the rule's own preconditions. It does not reparse or
replace source execution. The existing guard refinement and exact source replay
consume consistent rule meaning. Projections are bounded at 12,000 visits/depth 64;
unsupported or exhausted cases remain unknown. No proof comes from sampling.

Witness search varies at most eight relevant input dimensions, prioritizing the
condition's inputs, and holds other declared inputs at valid representative values.
Unused formal parameters no longer consume that allowance. Context keys are only
built for source-mentioned parameters. The 64 trials, 64,000 source steps per
condition, 1,000 per trial and numeric candidate caps remain unchanged; unsupported
representative values or larger relevant spaces can still leave a bounded miss.

Captured module namespaces propagate escape to exported mutable values, including
anonymous default classes. Whole CommonJS module escapes also invalidate other
require consumers. An escaped import lacking a retained export identity withholds
that source's callables conservatively. Class expressions remain unknown instead
of borrowing an enclosing class's this identity. These limits are independent of
method body presence and remain visible as unresolved relationships.


## Review 28: implicit mutation channels and CommonJS barrels

Reader `typescript-ast/v13` withholds constructor/method certainty for decorated
classes, and decorated members expose their containing class as escaped. This
is conservative: decorators are never executed or assumed to preserve a value.
Methods of a class with a captured class decorator retain references to that
application and its captured decorator dependencies, so decorator-body edits
have retained before/after excerpts even when dispatch is unresolved. External
decorator bodies remain unknown.

Literal dynamic `import()` namespaces (including literal templates) conservatively
expose the captured module's mutable exports, even for a read-only import. This
does not rely on Promise library types: await, then callbacks and destructuring
share the same source identity, and escaped module metadata crosses partitions.
Nonliteral module specifiers are not resolved. No runtime module is loaded.

CommonJS checks follow captured require forwarding through barrel chains and
check the resolved declaration's file before a cached target can be used. Review 29
found a remaining shared-object member-write case in that boundary; the current
qualification is recorded below. Single unconditional callable controls remain. Arbitrary runtime loaders and external
module changes remain unknown, and direct eval is outside static dependency
tracking. Observing a body is not evidence of complete runtime call coverage.

Literal-typed string/number element keys contribute their actual binding writers
to dependency fingerprints. These changes preserve old observations as historical
evidence; they do not retrofit new relationships into them.

Namespace collection includes default-export assignments themselves, recursively
following object/instance values rather than losing unnamed default object
identities. Captured CommonJS namespace escapes invalidate its mutable default
exports object for require consumers; named ES module callable identities remain
distinct from receiver mutability. These are captured-source boundaries, not
runtime loading or a guarantee about arbitrary module specifiers.

Partition reader v8 retains opaque default exports even alongside named exports.
A captured module span is an uncertainty marker for such a value, not a resolved
call/reference target; the combiner uses it to withhold affected methods when
the namespace escapes in another part. This includes API and consumer files
sharing one partition while the patching import belongs to another.


## Review 29: shared CommonJS exports objects and decorator dependencies

Reader v15 records captured whole-module forwarding via literal require calls,
including local variable aliases. A file that both forwards module.exports and
writes one of its members qualifies the shared exports objects in both
directions. This covers direct source consumers and barrel consumers, without
assuming the source contains a second textual write. The analysis is conservative
and flow-insensitive; it does not execute modules or infer loader order. A write
through the detached exports alias is not treated as a write to the forwarded
object. Pure forwarding still has resolved callable controls.

Whole-module alias paths and explicit module-object escape qualifiers are retained
in observation metadata. Partition reader v9 followed that alias closure across
parts for recorded qualifiers. Review 30 found that writes through an out-of-part
require could lack those qualifiers; the v16/v10 repair below closes that gap. moduleObject denotes uncertainty about a mutable
CommonJS exports object, not a confirmed write to every declaration in the file.
Older observations without this optional metadata remain readable. Arbitrary
loaders, nonliteral specifiers and runtime mutations outside captured source
remain unknown.

For a class declaration with captured member decorators, its members retain
conservative references through the class to those decorator applications.
Sibling runtime dispatch remains unresolved, while edits to captured decorator
bodies have exact retained dependency excerpts. Other classes stay separate.
Within the decorated class, a sibling edit may conservatively flag more than
one member. Class expressions remain outside this dependency reconstruction.


## Capture startup cleanup across PID namespaces

Capture-owner markers v2 retain the Linux boot identity and PID namespace as well
as the owner PID. Startup cleanup deletes a marked transfer only when that scope
matches the cleaning process and the owner is absent there. Different namespaces,
different boots, v1 markers without a scope, and unavailable scope information are
preserved. A missing PID in one namespace is not evidence that an owner in another
namespace died. The IPC supervisor still cleans its own transfer on normal close,
cancellation or owner death; scoped startup recovery is an additional safeguard.

Pre-delegation hardening also qualifies assignment to the exports binding in a
whole-module forwarding file. Reattaching exports (including the chained
exports = module.exports = require form) can expose the shared object, unlike
merely writing through a detached exports alias. Pure and detached controls
remain. Earlier thirtieth and browser records remain preserved but superseded;
only the final source fingerprint and thirtieth-final input are authoritative.

Shared-object qualification also propagates uncertainty from reflective writes
and unclassified module.exports escapes through the same alias closure. It is
not restricted to textual member assignments: Object.assign, Reflect.set and
passing the shared object to a helper must qualify direct source consumers too.
The retained probe exposed those neighbours; executable full/grouped/split
regressions cover all three, without resolving uncertain calls.


## Review 30: CommonJS writes outside a parse partition

Review 30 found that v15/v9 dropped a CommonJS write when its required module
was outside the writer's parse partition. The earlier shared-object propagation
claims applied to retained metadata, not all syntactic writes; that gap is fixed
in reader `typescript-ast/v16` and partition reader
`typescript-ast-partitioned/v10`.

Literal require origins retain a resolved source path even when no local
SourceFile exists. The mutation collector retains syntactic write targets without
a TypeScript symbol. CommonJS writes and escapes carry module-object uncertainty;
the merge seeds its shared-object alias closure from both records before recovering
imports. The immediate-require writers tested for review 30 qualified API and consumer
files in another partition. Review 31 found late-assignment and member-forward
gaps plus an unreported resolution cost; the v17/v11 repair below supersedes
that coverage claim.
This is conservative, flow-insensitive uncertainty about shared objects, not a
claim that every member was written. Older observations remain readable.

Regressions execute 28 retained runtime fixtures and check every set partition,
six isolated writer forms and six production fallback layouts. Pure forwarding,
detached exports and unrelated-write full-parse controls remain. Three previously
withheld control fixtures remain withheld. Dynamic/nonliteral loaders and mutations
outside captured source remain unknown; this repair adds no general claim of
cross-partition call-resolution completeness. Partial captures remain labelled.
No Pymtheg language analysis, witness search, evaluator or emitter changed.


## Review 31: scoped CommonJS mutation provenance and stable analysis tabs

Reader `typescript-ast/v17` records all captured literal-require assignment sources,
including late assignments, without treating rebinding a local as a write to its
initializer. Nested access keeps the first exported member. `moduleMemberAliases`
records captured member forwards, and partition reader v11 propagates matching
member mutations through those forwards and whole-module aliases. `moduleObject`
qualifies an actual namespace mutation/escape; `memberObject` qualifies an object
reached through a member. Ordinary reads and passed callable values do not become
whole-file mutations. Unknown exported objects retain conservative method coverage;
file-private helper functions remain separate. Declared classes whose runtime body
is unavailable remain uncertain when their member value escapes; constructor
identity controls for implemented classes remain.

The pinned TypeScript binder's CommonJS source-module symbol supplies export-slot
identities even when getSymbolAtLocation(SourceFile) does not. Nested metadata
follows source object literals, not arbitrary inferred type trees. `commonjsFiles`
and member qualifiers are optional, strictly validated metadata; earlier observations
remain readable. This is bounded, flow-insensitive observation, not runtime dispatch
completeness. Arbitrary or aliased loaders, module.require, eval and uncaptured
runtime effects can leave otherwise static consumer targets resolved. Capturing
such source does not prove their absence or implementation conformance.

Review 31 measured 1,211 lost resolved calls despite equal edge totals. That cost
was omitted from the parent summary. Repair evidence now records resolved-to-
unresolved, unresolved-to-resolved, retargeted and added/removed edges by kind,
plus strict full/split precision on identical real CommonJS scopes and byte groups.
Current numbers live in review-31-follow-up; no blanket claim of zero recall cost.

Analysis tabs precede content that arrives after a check. The contract-regeneration
journey gates the initial report with a readiness handshake and asserts the bar's
position before and after it. The old WebKit assets fail the same assertion by
98 px; focused tests of the new layout pass in both engines. The historical click
failure's exact cause remains unproven. Browser limits and Firefox exclusion remain.

Export metadata uses the reader's deterministic visit budgets. If that pass
exhausts a budget, the file is explicitly listed in optional opaqueExportFiles
metadata with a located diagnostic and partial coverage; its call targets stay
uncertain during partition merging. This exceptional budget state can also
withhold private helpers. Ordinary known export mutations retain their narrower
export-root scope. No wall-clock threshold decides correctness or raises limits.


## Review 32: one qualifier for default and partitioned observations

Reader `typescript-ast/v18` and partition reader v12 share the captured-origin
qualifier closure. Default observations apply it without partition import recovery
or a partition limitation. This closes the tested late-assigned member-holder
write regression and helper/reflective holder neighbours. Direct object-literal
exports retain member aliases, including shorthand properties. These are captured
source relationships, not runtime loader-order or arbitrary alias completeness.

An incomplete origin pass still withholds namespace/import-dependent calls across
the observation, including otherwise unrelated parts, because the missing origin
could write them. Direct same-file lexical function/class/arrow identities remain
when the parser already resolved them; no discarded target is invented. The same
lexical exception applies inside mutable class spans, keeping local functions and
constructors separate from exported object members. Unknown export budgets still
have an explicit partial limitation. The earlier review-31 claim that arbitrary
private helpers survive incomplete-origin merging was too broad.

The single analysis navigation bar now precedes the toolbar and source panes,
including their mobile stacked layout. The controlled initial-report regression
covers 1440, 768 and 390 px in both engines, with pointer and keyboard navigation.
The sealed v17 WebKit assets reproduce a 272 px shift at 390 px; v18 assets keep
the bar fixed. Historical incident causes remain unproven.

Current repair evidence is in review-32-follow-up, including every set partition,
production full/fallback cases, conservative controls and resolved-call deltas.
No language semantics, witness search, evaluator or capture lifecycle changed.


## Review 33: visible mobile activation and explicit default-reader cost

At stacked workspace widths (up to 920 px), activating an analysis tab moves
focus to its named analysis region and scrolls that selected content into view.
Every navigation button identifies its controlled region. Desktop activation
keeps focus on the navigation button. No automatic check or report moves focus.
The initial-report position handshake remains; the 390 px regression additionally
requires visible, focused content for pointer, Enter, Space and the current tab.

Editor type tokens use an explicit darker palette against both plain and active
line backgrounds. The highlight tag dependency is pinned directly at the already
installed version. Accessibility checks now include a separate project whose
first/current line contains Int and Bool at 1440 and 390 px. Connected header
actions wrap within the tablet viewport; 768 px is checked in workspace and
architecture modes, including WebKit.

Reader v18 / partition v12 behavior is unchanged. Shared provenance qualification
can withhold existing full-parser targets, not just partitioned ones. In the
retained public package scopes, default full parsing v17 -> v18 loses 6 resolved
super() calls in ajv (1150 -> 1144) and 69 in Quint (995 -> 926), with no gains or
retargets. These are separate from the combined large graph's +929 calls / 0
losses versus v17. The earlier 429/429 ajv figure compares v18 full and partitioned
outputs on a smaller 64 KiB-group scope; it does not establish zero default-path
cost. Same-file super() is outside the bare-name lexical exception. Captured
links retain their unresolved-call caveat. The inaccurate source comment is fixed.

Other conservative limitations remain: object-literal module holders can withhold
all calls even without a writer, full and partitioned paths can differ on a bare
local callable, and incomplete-origin limitation text can be duplicated. No
confidently wrong target is claimed repaired by these UI-only changes. Current
evidence lives in review-33-follow-up; semantic differential and capture/graph
scale evidence are explicitly carried when the implementation is unchanged.


## Review 34: usable editing surfaces and instance-field provenance

Text editing retains an 18rem minimum (over ten current code lines). Source
panes contain their scroll overflow; stacked rows use natural content heights.
At tablet widths the work area scrolls while navigation/Save stay outside it.
Phone layouts retain page scrolling. Interface guidance is collapsible and its
Edit inputs and output action stays directly available. Header wrapping includes
601–719px; the registered journey sweeps 320–1440px every 20px in workspace and
Architecture, edits at common laptop/tablet sizes with current/expanded hints,
and checks that focused analysis content is not covered by the source pane.

Reader typescript-ast/v19 and partition reader v13 distinguish lexical instance
fields from constructor identity. Known instance-member assignments mark the
actual declarations, including JavaScript synthetic-property cases. A write to
this.x does not itself rebind the constructor. The v19 repair intended to keep unknown keys, reflection, escaped receivers,
static/dynamic this and changed constructor/prototype chains conservative.
Review 35 found cast/constructor-alias gaps in that exception; the v20 boundary
below supersedes this claim. Method dispatch still needs
a stable captured receiver; there is no general runtime dispatch guarantee.
Declaration-budget incompleteness qualifies namespace provenance; independent
local targets survive, while incomplete files cannot supply definite targets.

Fresh full-parse v18 -> v19 call changes on identical scopes: own src +9/-0;
ajv +105/-16; Quint +58/-1, with zero retargets. The losses are super calls newly
withheld by constructor-chain uncertainty. Large partitioned capture gains 1,256
calls and withholds 35, with zero retargets;11 edges disappear and130 appear, and
57 binding nodes are added. Every call change is retained with its source span.
All 1,256 gains agree with separate full parses: 1,181 single-file and 75 cross-file
contexts (including full ajv for 24 unresolved reduced-context cases). An initial
whole-package diagnostic exceeded its memory bound; the refusal is retained.
The earlier ten residual same-file super calls still remain unknown.

On identical 64KiB groups, full/split resolved calls are ajv 447/447, Playwright
client 268/268 and utils 655/655, with zero invented/conflicting targets. These
counts are scope-specific and do not establish complete coverage. The actual
refund regression now has constructor, cancelValue and refund dependencies and
flags the fee change. 23 runtime/dependency regressions accompany this boundary.

Info findings retained: an MCP race loser can receive SQLite's busy message
while store integrity remains protected; WebKit's native selection can paint
type tokens at4.31:1 despite the higher plain/current/finding-line palette.
Object-literal holder over-qualification, conservative full/split differences,
duplicate limitations and earlier documented semantic limits remain.

The final constructor-return guard also covers unnamed default-exported and expression classes using the class type symbol. A constructor returning a different object cannot lend its original method target. Two additional runtime controls cover TypeScript and JavaScript. The initial thirty-fifth seal is preserved as superseded evidence; the corrected review input is thirty-fifth-final.


## Review 35: conservative write provenance and bounded comparison working sets

Review 35 found wrong positive method targets in v19. Its earlier claim that
constructor/prototype mutations always stay conservative was too broad. Reader
`typescript-ast/v20` / partition reader v14 require positive instance-member
classification before exempting a receiver from class uncertainty. Casts,
non-null and satisfies wrappers share instance-origin unwrapping. Constructor,
prototype/destructuring controls covered the retained v20 cases. Review36
found remaining assignment-only containers and subclass-to-base gaps; v21 below
supersedes the broader inherited/container claim. Twenty-one negative runtime controls include the thirteen reported
regressions, an older destructured-constructor case and seven adjacent shapes.
These checks establish those captured-source cases, not arbitrary dispatch
completeness. A positive computed-receiver control also prevents unrelated
function identities from being discarded. Instance-origin scanning is cached by
source node; an interrupted walk clears its cache before propagating the budget
refusal. Known scalar instance-field initialization still keeps constructors.

Nested type editors now send edit functions to one owning draft. No nested
per-editor pending ref is reset from a potentially older parent prop. Recipe,
declaration, signature and shared-type forms compose accepted edits from that
owner's latest value. A deterministic stale-parent control reproduced the exact
Quote -> Outputsuccess loss with the old source and preserves Quote with the
new source. This establishes the lost-update mechanism; the precise scheduling
of the original registered WebKit failure remains unconfirmed.

Comparison decoding preflights all part hashes and expansion bounds, then
validates one part at a time. Assembled graph provenance/count checks reuse
validated objects rather than cloning all nodes and edges again. After full
validation, comparison retains the selected declaration's entire dependency
closure and direct relationships as an internal working set; graph paging,
retained observations and exported history keep the complete graph. Fingerprint,
cycle, dependency-excerpt and whole-comparison equivalence regressions cover this
projection. Exact path/text-identical documents can share a decoded graph;
matching revision IDs alone cannot bypass decoding or tamper checks. Production
workers retain the 512 MiB cap. Diagnostic hooks report decoded graph counts and
phase heap observations, and tests can only lower the cap. Heap samples are
observations, not proof that every accepted graph fits within the cap.

The editor precedes supplementary actions and interface guidance. Short desktop
layouts compact the mode selector. The header journey now measures viewport and
ancestor clipping, not only editor height: ten lines on tested default desktop
screens down to 600px height, and ten lines after reaching the scrollable stacked
editor. It also checks expanded hints and analysis occlusion. Smaller physical
viewports still require scrolling; no universal minimum visible-line claim.

The earlier instance-field regression count was 23, not 21. Review-35 evidence,
failed/insensitive diagnostics and subsequent checks live in review-35-follow-up.
Known semantic, conservative graph, SQLite-busy and native-selection limitations
remain. No manual-later project pilot or real-software descriptor test was started.


## Review 36 repair: inherited prototype uncertainty

Reader `typescript-ast/v21` and partition reader v15 retain `inheritanceOrigins`
for captured classes and class-valued bindings. Escaped/mutated subclass values
qualify their captured bases transitively, including bases imported in another
parse partition. ES re-export forwarding is retained separately as
`inheritanceForwards`; it qualifies class chains and does not turn ordinary
function exports into writes. Local source initializers, later assignments and
binding elements feed the cached instance-origin scan. Constructor/prototype
values escaping through containers retain the receiver's uncertainty.

The 38 review-36 runtime cases are regressions, checked in full parsing and every
set partition in both merge orders. Existing instance-field and stable-call
controls remain. Optional provenance survives retained storage/history and has
identity validation. This is conservative source observation; dynamic loaders,
uncaptured runtime mutation and implementation conformance remain outside it.
Older observations stay historical and are not rewritten.

Routine saves update the reserved file-state slot instead of inserting a notice
above the editor. It preserves an explicit Unsaved state for newer buffered edits
and announces successful saves when the workspace is active. Short stacked
701–920px screens up to650px high use page scrolling so the text area can be
reached without clipping. Registered layout checks measure actual visible lines
before and after real saves, including1024x600 and720x500. Errors and recovery
notices still retain their own messages.

See review-36-follow-up for final validation, resolution costs and preserved
failed checks. Review36's eight9.5 areas remain the latest independent result;
graphs are awaiting a focused repair/sign-off recheck. No new project pilot,
theoretical descriptors or exploratory audit has been started.

Final review-36 repair validation: the 2,107-file corpus loses four resolved
calls in Playwright sw.bundle.js inside escaped-base-class scope; zero
calls are gained or retargeted. Scoped full src/ajv/Quint have zero
resolution changes. All 38 reported wrong targets are withheld, and
established acceptance checks pass. Exact deltas and checks are in
evidence/product-audit/review-36-follow-up/validation.json. Independent
sign-off is pending; unchanged reviewed areas carry review36 evidence.

## Rebuild plan decisions (10–13 November 2026)

Decisions made for the mega plan (kept privately) while building it, as recorded in
the [build plan](build-plan.md) (sections 9–10). IDs D1–D18 follow the mega plan's
table; D16 and D17 are also in that table. Each entry says who decided (Karl, the
owner; or the manager), what was decided, why, and what it rules out. Text in
quotation marks attributed to Karl is copied from the build plan, where it is
shown in quotation marks as his; everything else is a summary. Earlier entries in
this ledger stay as written; where one is superseded, it says so and links here.

### Built-in engines are the CLI default (D2, in progress)

**Decided:** D2 is Karl's (no Java, no TLC JAR, no Quint; built-in engines). The
W2-A chunk made `verify` and `simulate` run built-in engines (exhaustive
breadth-first search; seeded sampler) in a worker, with one verdict per invariant
and a named state budget. **Why:** D2, and TLC's stack overflow on flow checks and
stop-at-first-violation behaviour. **Rules out:** a sampled run reported as an
exhaustive pass; a budget-limited run reported as a pass. TLC and Quint remain
selectable, and MCP and Studio still use them, until the removal chunk.
(Superseded by "TLC, Quint and Java removed" below.)

### Single project folder (D5, D6, D7)

**Decided:** D5–D7 are Karl's: everything Pymtheg stores for a project lives under
one `.pymtheg/` folder (D5), local storage designed so a central database can be
added later (D6), no backwards compatibility (D7). The W2-E chunk implemented them:
`project.json`, `settings.json`, `shared/` (requirements, links, decisions,
history, unsaved drafts), `rebuildable/` (code graph cache, recent runs) and
`local/` (writer identity), with one storage boundary (`src/storage/`) choosing
paths and opening every database. Unsaved drafts are shared, not rebuildable,
because deleting rebuildable state must not discard an unfinished design. Old
layouts are refused, not migrated; file-scope analysis that touches no project
state still works in an old-layout folder. **Why:** project data was scattered
over four locations (S27). **Rules out:** migration of old layouts, fallback
reads, automatic moves or deletion, and features opening SQLite directly.
Supersedes the `.pymtheg.json` and `.pymtheg-studio/` locations named earlier in
this ledger.

### Stable global IDs and recorded history (3.3, first slice)

**Decided (W2-E2; the ruling is recorded by the manager in the build plan):** shared
records get a random UUID alongside their existing local ID; edits keep it; a
recorded removal keeps the old UUID as a tombstone; **a key that reappears after
removal gets a new UUID with a `previous` reference to its predecessor; there is
no restore workflow.** Changes are recorded as receipts with change UUID, author,
machine, actor, time and a database sequence, ordered by
`(sequence, machine, actor, change UUID)`. **Why:** records from two machines must
be told apart and ordered (mega-plan 3.3) without rewriting existing IDs.
**Rules out:** ordering by timestamp or author name; guessing a move or rename from
equal text; treating the order across independent stores as causality.

### A link's baseline is not a review

**Decided (W2-H, merged by the manager):** a planning record's document link gets
a server-set baseline (`linkBaselines`) when it is added; `linkReviewRevision` is
set only by explicit acknowledgement and must name a real revision. A new link
whose target is absent from the edit's base revision is refused with 409.
**Why:** filling the review field on save recorded reviews nobody made (S26).
**Rules out:** a server-invented review; hiding a target change made between the
version the user saw and the save.

### D16: a language's own build chain may be required

**Decided (Karl, 11 November 2026, amending D8):** a language's own default build
chain may be required to index it (Rust needs `cargo`, Go needs `go`), which a
developer's machine is assumed to have; what stays ruled out is an unrelated
runtime (nobody installs Java to get Go data). This is the mega-plan's D16 entry,
not a quotation. **Consequences (manager, recorded with D16):** the hand-written Go
and Rust modules are the no-toolchain fallback; they stay sound and aim only for
structure-level accuracy, and an area where review keeps finding wrong definite
links is downgraded to candidates or unresolved, not re-proved. Precision comes
from later toolchain chunks. Tools outside the default build chain
(`rust-analyzer`, `gopls`) are optional extras unless Karl says otherwise.
**Rules out:** an unrelated runtime as an indexing requirement. Supersedes, as a
reason in itself, the mega-plan Stage 4 line that set rust-analyzer aside because
it needs language toolchains.

### C-1 Rust lookup reuse and cancellation

An incomplete path lookup can be reused within one resolver pass when the
module, visibility and configuration inputs match and its recorded recursion
tests still have the same answers.
Cache eviction leaves the resolver free to compute the same lookup afresh.
The import depth boundary reports an unresolved reason when it prevents
resolution. The graph coordinator owns the Rust CPU worker for each
cancellable phase and awaits termination before returning cancellation.
[C-1 change note](changes/C-1.md)

### Unreadable code is failed; the unit is the file

**Decided (Karl, 11 November 2026, for all language modules):** unreadable code is
invalid code, and invalid code has failed. On granularity, Karl: "the target is the
file and the file is invalid so what target?" A file with any syntax error is
reported failed and contributes no symbols and no links. A link whose site lies in
unreadable text, or whose target would be in a failed file or reached through one,
is failed: `unresolved` with reason `invalid-code`, the name kept, no target, no
candidate and no would-be target. In the build plan's words, "Probably this,
unverified" with the target named is reserved for valid code whose resolution
needs information the module lacks. A
failed link says why; Karl: "these imports are broken because the file they import
is broken". Each failed link records the failed file(s) that caused it
(`data.cause`), as a cause, never as a target. A failed file's package, crate or
program may contain unseen declarations. **Why:** agents index working trees
mid-edit (manager, W2-B round 8), and per-declaration salvage of broken files kept
producing wrong links in review. **Rules out:** lexical recovery, partial-file
symbols and would-be targets for syntax errors (all deleted from the modules).

Further rulings under this rule, each the manager's:

- **Cause propagation** (manager, W2-B round 14): a link that depends on a lookup
  ending in `invalid-code` is itself `invalid-code` with the same cause, never a
  fallback candidate set.
- **Only certain causes** (manager, W2-B round 16): `invalid-code` is asserted only
  when dependence on a failed file is certain, because a wrong cause is worse than
  a missing one; otherwise the link stays plain unresolved.
- **Rust failed-file reason only where it could change the answer** (C-15,
  19 November 2026): a failed file only adds declarations, so a Rust link
  stopped by something visible keeps that reason alone;
  `failed-file-unseen-declarations` is recorded where a lookup reached a
  failed file, where its impls could supply the answer, or where nothing else
  explains a miss. No outcome changes. **Why:** the blanket label made the
  coverage plan count about 300,000 links as failed-file misses that a
  diagnostic build with the failed files emptied did not release.
- **TypeScript programs with a failed file** (manager, ruling on W2-D, 12 November
  2026, after round 14): the failed file contributes nothing; `invalid-code` with a
  cause is best-effort attribution; every other link carries
  `no-unseen-declarations`, which means unverified.
- **Surface wording** (manager, from W2-C round 6): a file Pymtheg's parser cannot
  read is reported as "could not be parsed by Pymtheg", not as broken, unless the
  language's own parser agrees.
- **Internal errors** (W2-U, cut by the manager from the W2-M review): an
  internal error in a module (a defect in Pymtheg or a resource limit) is reported
  as such and retried, never as invalid code.
- **Content failures are stored, operational failures retried** (W2-M, cut by the
  manager from the W2-B round 14 backlog): a syntax failure returned by a module's
  `parse` is cached against the file's content hash, module ID and module version
  and not parsed again until one changes; anything a module marks
  `failureKind: "transient"`, any thrown parser exception and any project-analysis
  failure is retried. The core never classifies a failure by its wording. **Why:**
  a project with one broken file was never an all-unchanged re-index, yet a crash
  must not be remembered as invalid code. **Rules out:** caching a failure that
  depends on the environment rather than the file's text.

### Candidate sets must be honest about completeness

**Decided (manager, rule adopted for all language modules from the W2-B and W2-D
reviews, 11 November 2026; sharpened after W2-B round 4):** a **closed** set
contains every possible target and is closed only when provably complete with
every member provably possible. A set that cannot be complete (a type outside the
project could be the target, or the receiver's type is unknown) is either
unresolved with the known targets kept, or marked **open** with the reason on the
link; it still lists every project target. Being open excuses only targets outside
the project. A member that is possible but unproven may appear only in an open set.
A visibility rule alone does not prove closure when an outside package can import
the package and embed an implementer. Would-be target lists are capped with a
count and a reason, never truncated (manager, from W2-C round 6). **Rules out:** a
candidate list read as exhaustive without its open marker; a guessed single pick.

Related ruling (manager, W2-B round 15): the no-toolchain modules must be right for
code that compiles; a definite link on code the type checker rejects is outside
the contract. A wrong definite link in a program the compiler accepts always
blocks.

### D17: toolchain-backed links are opt-in per project

**Decided (Karl, 12 November 2026):** "yes for recommendations", and keep it
simple. This accepted the recommendations of the W2-K and W2-L investigations
(summary): using a language's own toolchain for exact links is an explicit
per-project opt-in; every other project gets the hand-written modules, which never
run anything. No sandbox chunk for now. Offline by default: missing dependencies
are reported as missing. Go: cgo off. One build configuration to start, and every
toolchain-backed link is keyed by the configuration it came from. The toolchain
route reads the language's installation and dependency cache and writes only a
throwaway cache, never the project. **Why (manager's decision on W2-L, 12
November 2026):** running a toolchain on a project is as trusted as building it,
and five review rounds found five different escapes from the prototype sandbox.
**Rules out:** running a toolchain on a project automatically; downloads by
default; presenting the closed environment as a security boundary;
`rust-analyzer` unless Karl asks. The escape tables in [W2-L](changes/W2-L.md)
remain the requirements should a sandbox be wanted. Not built yet.

### D18: close enough for now

**Decided (Karl, 12 November 2026):** "we need to at some point say it's close
enough for now and it's further work; we don't need 100% coverage, just 100% of
things that should be used." As recorded with the ruling (reviewers' common
brief): a review finding blocks only if it is a wrong result or failed check in a
code shape real projects write (it occurs in a test corpus, is a mainstream idiom,
or real public code does it). A wrong result that needs an exotic but legal shape
is logged as a known limit and does not block. False claims in change notes,
failed checks, out-of-ownership changes and regressions in real shapes still
block. Context, Karl: "I'm going to be using this in some complicated rust
projects/go projects (database and filesystem)". The manager took this to mean
systems-code idioms (macros, cfg/feature/platform gating, unsafe, FFI, generics,
large workspaces; Go build tags, cgo, generics, many-implementer interfaces) count
as real shapes. Follow-up, Karl: "I want a good attempt at covering anything then
I'll ask my tools to build their designs in it and we can see if it covers all of
our use cases or not." Real use by the owner's tools is the coverage test; gaps
found there become fix chunks. **Why:** one pull request went eighteen review
rounds, the last six each finding one rarer shape absent from the test corpus.
**Rules out:** blocking on exotic shapes; treating "known limit" as permission for
wrong results in real shapes. Lesson recorded by the manager under D18 (13
November 2026): measure a cheap, same-class fix on the corpus before asking for
it.

### D20: an import of a library module counts when it names the module

**Decided (manager, 22 November 2026):** a link whose referent is a library
module or package is complete when the graph names that module or package:
a TypeScript `import … from "pkg"` module link or whole-module binding, a Go
`import "pkg"`, a Rust whole-crate `use x;` or `extern crate x;`. Such
library module links count at Level 2, as a separately counted part that
every scoreboard shows beside proven and assumption-marked links. Headlines
are given with and without them. **Why:** the owner's rule is that a link
from project code into a library counts when the graph names the library and
the symbol. For an import of a module, the module is the whole target, and
there is no further symbol to name. **Rules out:** crediting a member link
that names only its package (`vi.fn`, `screen.getByRole`): it has a symbol
to name, and it stays Level 1.

### D21: the opt-in Rust route may use rust-analyzer

**Decided (Karl, 22 November 2026):** "This is fine you are allowed to use the
languages official builder for these I stated this ages ago". This lifts the
one restriction D17 left ("`rust-analyzer` unless Karl asks") and was given in
answer to three stated consequences: opted-in projects have their build
scripts and procedural macros run, as a build would; the route needs the
crates present; and the Rust coverage goal is judged with the route switched
on, as D19 does for installed dependencies. Everything else in D17 stands:
explicit per-project opt-in, offline by default, one recorded build
configuration, the project never written, no claim of a security boundary.
The measured shape is in [C-19](changes/C-19.md): answers are taken only for
links the source-only route leaves open, under the strict join and the gates
(no answers under a cfg condition other than `test`; trait methods stay
candidate sets). Since [C-43's third part](changes/C-43-source-first.md),
a change to the recorded inputs of a used route first publishes current
source-only rows with state `stale`. The next explicit index can refresh
the trusted route. The cache key includes Cargo's cached Git refs, since an
offline Git dependency can select a different commit when a cached branch
moves. A change in Cargo cache state detected during a fresh run leaves
source-only rows in place. **Why:** the owner's standing rule is that a
language's own build chain is an allowed dependency; source-only Rust stays
near 43% because most open links need type inference. **Rules out:** running
the route on a project that has not opted in; reporting the opted-in figure
without also giving the source-only one.

[C-80](changes/C-80.md) allows one form of root-route build evidence for
a metadata-only proc macro. Cargo must show an exact workspace target whose
selected units are check roots with no incoming dependencies, and a locked
all-targets check must complete those units, including the selected test
harness. This applies to the implicit-host default-feature configuration with
direct alias-only Cargo config. A selected consumer requires the dylib, and
unfinished scripts, diagnostics and unverifiable builds remain partial.

### D17 and D21 clarified: toolchain links are per configuration

**Decided (manager, 24 November 2026, as the manager's reading of D17):** a
toolchain answer is definite for the build configuration it records, and
only for it. D17 already keys every toolchain-backed link by its
configuration; D16's rule that a wrong definite link blocks is met by a link
that is right for the configuration it is keyed by. So the Rust route
decides every answer that passes the gates that do not depend on the
configuration: trust, a complete index for the crate, the strict join
(generated or opaque sites it cannot place), import namespaces, a graph
symbol for the answer, agreement with a source-only definite answer, and the
library key rules. It may answer an open link and narrow a candidate set. D21's
gate "no answers under a cfg condition other than `test`" is replaced by this
contract. An upgraded link carries its configuration and complete route-off
data. A confirmation adds its configuration and label to the existing
source-only data. A route-decided link counts at Level 2. C-43's design B, the trace of
build-condition selections, is kept as a label only: `selection: "seen"`
with a reason from a closed set, or `"none-seen"`, which means the label's
checks found nothing and is no claim about any other configuration. The
coverage scoreboard shows Level 2 source-only, with the route, and with only
`none-seen` upgrades. The route state, CLI and sweep run record report
upgrade counts by label. **What still blocks:** an answer wrong for its own
configuration (an import of a name bound in two namespaces, a join that
places an answer on the wrong site, an answer kept after an edit or a change
of configuration). A changed target, feature set or Cargo configuration is
in the key, so it re-answers and never reuses. **Why:** every review round
found another way a cfg-chosen binding reaches a site; no finite trace is
sound for every configuration, while each answer is exact for the
configuration it states. **Rules out:** presenting a route answer as holding
in a configuration other than the one it records; dropping the route-off
data of a decided link. See [C-43](changes/C-43.md).

**C-75 scope.** A rootless trusted checkout can select one captured nested
manifest for a standalone, dependency-free host binary with default features.
Cargo and the unique SCIP document verify the binary's identity. Answers name
that manifest and binary in their configuration and keep their route-off data.
The command checks the direct Cargo config files read-only and refuses
includes for this selected route. A change to a used route first publishes
source-only answers. The checkout-root route retains its existing policy.
[C-75](changes/C-75.md)

### D22: init asks once whether the repository is trusted

**Decided (Karl, 22 November 2026):** "When the user runs init it should ask
them of source only or build tools allowed (in general) for this aka do you
trust the repo", and then: "you generally trust a repo because you're gonna
want to build whatever's on there. So it's not usually a problem. But yeah, it
should be like a. Hey, do you trust the repo, much like how chat agents" ask
it. So the opt-in of D17 becomes one project-wide answer given at `init`,
covering every language, put as a trust question in the manner of coding
agents: **trusted** (each language's official tooling may run on the project,
which runs its build scripts and macros as a build would) or **source only**
(nothing of the project is ever run). As implemented by the manager: trusting
is the preselected answer of the prompt, since that is the usual case. Over
MCP the question is still asked (Karl, same day: it "should still respond with
something saying like, do you trust this repo and like maybe that model might
have a pre-existing instruction to approve it"): an initialisation without the
answer does not guess; it returns the trust question to the calling model,
which answers from its user or its standing instructions and calls again.
Studio setup shows the same question. Only a command-line init with no
terminal and no flag records source only, and says so. As implemented in C-44
(manager's rulings, 22 November 2026): the answer belongs to the user, never
to the repository. It is kept outside every checkout, in the user's own configuration (`$PYMTHEG_CONFIG_HOME`, else `$XDG_CONFIG_HOME/pymtheg/`, `~/.config/pymtheg/`, `~/Library/Application Support/pymtheg/` on macOS or `%APPDATA%\pymtheg\` on Windows; file `trust.json`, user-only), keyed by
the checkout's real path with the project's identity as a cross-check, so a
clone, a copy or a moved checkout is unanswered and is asked again. Nothing
under a checkout is ever read as an answer or a tool path: anything in a
working tree is under the repository's control (a file can be force-added,
and checkout paths are often predictable). Nothing
committed can grant trust: a committed `graph.trust: "trusted"` is at most
init's preselected answer, while a committed `"source-only"` binds on every
machine. The committed per-language settings of D17 may only turn a route off;
a committed tool path is never run, and tool paths are local only. Graph commands
activate these permitted routes only for languages present in the first captured
source inventory, before tool checks and fingerprinting. Absent languages are
omitted from the toolchain report, without changing the trust answer or the
source-first protection against old Rust facts after source removal. A checkout
with no answer runs nothing and reports `unanswered` with how to answer. The
answer is shown in graph answers; `pymtheg trust` lists answers and
`pymtheg trust --revoke` removes one. **Why:** running a toolchain on a project
is as trusted as building it (D17), and that is a single judgement about the
repository, not one per language. **Rules out:** running build tools on a
project whose owner was never asked.

### D23: a global declared by several typings is one named target

**Decided (manager, 22 November 2026):** where the compiler itself holds ONE
global symbol whose declarations sit in several library units (`URL`,
`fetch`, `setTimeout`, `console.log` declared by both the DOM library and the
Node typings), and the graph names that symbol in every declaring unit, the
link is complete: it counts at Level 2 as proven. The stored form stays a
candidate set carrying the merged-global mark, so storage, queries and the
conformance kit are unchanged. **Why:** the units are not alternatives; the
declarations merge into one symbol, so naming all of them names the target
exactly, which is what the owner's library rule asks (library and symbol).
**Rules out:** counting a candidate set whose members are different symbols
(union arms such as `toString` on several types); counting a set that includes
a checkout or synthesised target; a mark given without the compiler's own
single-symbol proof. **Narrowed in review (22 November 2026):** the compiler
also merges globals that two competing packages declare (`describe` and `it`
from two test frameworks loaded together, `expect` from two assertion
libraries). Those units ARE alternatives: a file runs under one of them. So
no set is marked when any of its units is a test framework, or when any of
its units is in conflict. Deny by default (review round 3): any diagnostic,
of any code, that a checker of declaration files (whatever `skipLibCheck`
says) reports on a unit's global declaration of a name that two or more units declare (a name only one unit declares is not checked), or whose related
information lies in that unit's declaration files, makes that unit
conflict with every other unit (a set whose units are one unit key, only
`node:*` units, has no other unit to conflict with).
Units are typings packages (every `node:*` unit is `@types/node`). A
diagnostic with related locations, all in one unit key, is dropped (two
`@types/node` versions, `lib.dom` and `lib.webworker`); one with no related
location always counts against its unit. The mark is for environment globals: the language
library, DOM, workers, Node and compatible runtimes, and packages that
augment them.

### D24: a Rust library answer is keyed by its unit and declaring path

**Decided (manager, 23 November 2026):** when the opt-in Rust toolchain route
(C-43) names an item outside the checkout, the link takes a library target
keyed by the source-only unit (`cargo` and the dependency's package, or
`rust-std` and `std`, `core`, `alloc`, `proc_macro` or `test`) and the
item's normalised declaring path in that unit (modules joined with `::`; an inherent impl's
item `module::Type::item`, a trait impl's `<module::Type as Trait>::item`,
generic arguments dropped), with evidence `toolchain-declaring-path`,
`decidedBy: "toolchain"` and the run's configuration. A dependency's version
is recorded only when the root `Cargo.lock` states that package at exactly
the version rust-analyzer resolved; a standard-library target has none. The
path the code writes is recorded beside it (`toolchainLibrary.written`). An
offer the stored link does not take leaves the link, which keeps its
route-off data and records why in `toolchainOutcome` (ruling on PR 70).
**Why:** rust-analyzer proves the declaration; its declaring path is the one
name it gives, and a public-path table (C-19's `rustpath.mjs`) would be a
second resolver. **Rules out:** changing a source-only library target (it
stays: an identical key counts as agreement, any other as unverified, and the
item is counted as having two keys); narrowing a candidate set except to a
library target it already holds; fields, locals, blanket impls (no nameable
owner) and crate roots; trait-method declarations (dispatch); answers from a
partial index. (The rule against answers on a link under a cfg condition
other than `test` was replaced on 24 November 2026: library answers are per
configuration and labelled, as in "D17 and D21 clarified".)
**A cfg twin inside the dependency** is the dependency's own business: the
SCIP data names the external item by its path and carries no cfg
information about the dependency's source, so the twin cannot be seen. The
one configuration's answer is taken as that crate's item path, which names
the item in every configuration where the path exists. The twin rules of
C-43 apply to items in the checkout only.

The external SCIP descriptor must establish a concrete impl owner. A bare
trait-impl self type has the same descriptor as a blanket parameter, so
both are withheld. A complete listed checkout target set under a
conditional name withholds an external offer. A stored library answer
reports its toolchain provenance and keeps the open-link facts in
`toolchainLibrary.routeOff`. See [owner evidence](changes/C-43-owner.md)
and [library settlement](changes/C-43-library-settlement.md).

The trusted route also accepts exact monikers for three standard-library
implementation bodies with verified sources. The selected rustc commit,
rust-analyzer version and hashes of the two declaring `rust-src` files
establish which bodies the descriptors name. The proof is part of the
route key and must still match after indexing.

**C-86, standard-library slices.** A complete, verified `core` or `alloc`
SCIP descriptor for an inherent `[T]` method under `slice` supplies the
declaring path `slice::[T]::method`. The compiler marker establishes the
standard-library unit. Incomplete descriptions and other structural owners
provide no slice proof. [Change note](changes/C-86.md)

### D25: declared compiler inputs belong to the machine's trust answer

**Decided (manager, C-109 assignment, 1 December 2026):** prepared contents
for a checkout's unpopulated Git links, and the native files its build
reads, may reach the Rust route's compiler copy only through a machine-local,
per-checkout setting kept with that checkout's trust answer (D22), recorded
by the owner (`pymtheg trust --rust-inputs`) or by the sweep runner's
explicit per-pin binding through the same command. Nothing committed and
nothing implicit can declare them, and nothing is fetched. Every declared
byte is verified against the parent's recorded Git link and the child's
commit before each key, and the proof joins the existing route key and
report; a failed proof leaves the source-only rows. **Why:** the C-103
prototype showed the Mountpoint Rust links depend on Git links the sweep
does not hydrate, and supplying them is as trusted as building the project.
**Rules out:** a repository, an environment variable or a default naming
compiler inputs.

### D19: coverage is judged with dependencies installed

**Decided (Karl, 21 November 2026):** "we will assume in 99% of cases
dependencies are installed". The coverage goal for a language is judged on a
checkout whose dependencies are installed; the bare-checkout figure is still
reported, as a secondary number. This confirms the manager's earlier choice for
TypeScript (C-20). **Why:** people index the project they are working in, and a
working checkout has its dependencies. **Rules out:** ranking work that only
helps a bare checkout above work that helps an installed one; reporting the
bare figure as the headline.

### E4: unseen code does not rebind `derive` or standard macros (Rust)

**Decided (ruling E4, W2-C, 12 November 2026; the build plan names no author, and
W2-C's note calls it owner-selected):** `derive` and `global_allocator` are
shadowed only by a binding visible in captured source; unseen code (a bare
`#[macro_use] extern crate` whose crate is not captured, opaque macro output) is
assumed not to bind them. Clarification (W2-C round 11): a named
`#[macro_use(derive)] extern crate` is a visible binding and does shadow. `test`
and `bench` stay strict. **Why:** the strict rule cost 11,730 definite links
(34.7%) on Vector, nearly all for a possibility real code does not use.
**Extension (manager, 13 November 2026, W2-C2 round 2):** a failed file or
unverified module in a textual macro chain is unseen code and is assumed not to
define a macro named like one of the standard macros, so the standard-macro
exemption stays on across such chains. **Rules out:** treating every
builtin-looking attribute or standard macro name as possibly replaced. **Known
limit:** a counterexample to either assumption can give a wrong definite link; both
are pinned in known-limit tests, and D17's toolchain route is the exact answer.

### Own builds of tree-sitter grammars

**Decided (manager, plan from the W2-P investigation):** where a grammar rejects
valid code and the fix exists only as unmerged upstream pull requests, Pymtheg
builds its own grammar `.wasm` from a pinned upstream commit plus committed patch
files, with the build script, tool versions and sha256 checked in, and gates a
change on a pinned corpus (every file that parsed before gives identical output;
every other change is explained by newly read files). The files live in top-level
`grammars/<language>/` (W2-S); the language module loads its `.wasm` relative to
its compiled file. **Why:** under the whole-file rule a grammar gap fails whole
valid files (Vector 11, restic 1), and no newer npm release exists. **Rules out:**
an install hook or native build for end users; a patch that changes the trees of
files that already parse (PR #190 for Go was rejected on that ground); token
rewriting of source except sound error-site repairs. Done for Go (v0.25.0 + #202 +
#198) and Rust (v0.24.2 + six upstream PRs + own patches 0007–0008, W2-V).
**Extension (C-21, 19 November 2026):** where no upstream fix exists, an own
patch is allowed for valid Rust real code writes, under the same corpus gate;
each patch file carries a header naming the Rust reference section and any
upstream issue or PR. Nightly-only syntax that real crates write (`box`
patterns) is accepted and documented as nightly. C-21 adds 0009–0014: on the 20
Rust pins, turborepo's Rust and Vector, every file that parsed before keeps an
identical tree and 48 files are newly read.
**Extension (C-112, 1 December 2026):** own patch 0015 reads outer attributes
on later tuple elements, as array elements already allow, so a `#[cfg]` on
the last element of Bevy's plugin tuple no longer fails the crate root. It is
a grammar correction only. The attribute stays a sibling directly before its
element, where the existing attribute walk already finds it for array
elements, so the cfg condition attaches to that element's link with no
parser or resolver change. Gate on the exact pinned Bevy source: 24 files go
from failed to clean, and the other 2,015 Rust files give identical results.
The Rust module version stays with C-96; the refreshed grammar is bound to a
module version when the candidate is integrated.

**Extension (coverage sweep):** patch 0016 reads primitive-named generic
calls, higher-ranked bounds after a plus, and numbered fields in struct
patterns. The Rust module advances to 61 so existing stores refresh their
file results with the rebuilt grammar.

**Extension (coverage sweep):** patch 0017 reads type-position turbofish,
negative integer const arguments, bounded associated type defaults, unit
where predicates and trailing commas in closure parameters. The 40 Rust
pins retain all 22,623 previously clean syntax trees and recover seven
files. Rust module version 62 refreshes existing stores.

### Code links store identity, never a resolved target

**Decided (R1-D, 15 November 2026, under D19; revised after review round 1):**
a requirement ↔ code-symbol link is shared planning data. It stores the graph's
position-independent identity (language, project-relative path, kind, scoped
identity, ordinal), a fingerprint of the symbol's source at link time, and the
same-identity symbols that existed in other files at that time (`twins`).
**Fingerprint rule:** the fingerprinted text is the symbol's own graph range,
plus, for Rust, its outer `#[...]` attributes (found by a lexer scan back to the
previous item boundary) and, for Go, the `//go:`/`//export` directive lines
directly above it. TypeScript ranges already include `export` and decorators.
Doc comments are never included. In that text, CRLF is read as LF and trailing
spaces/tabs at line ends are dropped; every other character counts. A formatter
run therefore reads as `changed` (cleared by refresh), and a change inside a
literal or an attribute is never `ok`. **Revised 5 December 2026 (what
"built" means):** for Go and Rust a new link's signature and body hash the
symbol's syntax-tree tokens, extra nodes (comments, doc comments) skipped, so a
formatter run or a comment edit reads `ok`; text-basis links are still read by
text and gain tokens on refresh. TypeScript/JavaScript hashes the compiler
tree's node kinds and leaf values (literal contents, not spelling), because a
formatter there also adds semicolons, trailing commas and changes quotes. The
link does not store a graph row; the graph's symbol ID is a hint only. State is
recomputed against the current graph each time.

**What a link is (ruling, PR 38 round 2):** a link identifies a symbol by
project-relative path + qualified name + kind, and verifies it by the text
fingerprint. A symbol at the recorded path with that identity and identical text
is the linked symbol, whatever file it came from. Provenance is not part of a
link and is not detected.

A link is never dropped or retargeted by resolution. `moved` requires
established continuity, all of the following:

- the symbol is gone from the recorded file (the file deleted, or the symbol
  moved out of a file that remains; revised 5 December 2026);
- exactly one same-identity symbol has identical text at a path that held no
  twin;
- no twin on record has identical text (identical copies make every path's
  occupancy unprovable, so such a link is never `moved`, only `missing` with
  all copies suggested);
- no failed file could hide another candidate.

Anything else is `missing`, with suggestions. `link check` fails on `moved`
unless `--allow-moved` is given, because a move is unconfirmed until refreshed.
Only an explicit refresh re-records a link's target. A link into a failed file
is `unverifiable`, and a new link into a file that did not parse cleanly is
refused.

**Why:** the graph is rebuildable and can be deleted at any time. Mega-plan
stage 5 says "a suggested match … is not a link until confirmed", and decision
"Unreadable code is failed" applies. Go and TypeScript identities carry no
package or file, so a shared name is not continuity: in review, restic's
`splitPath` and `PruneOptions` renames were reported as moves to unrelated
`cmd/restic` symbols. **Rules out:**

- auto-relinking renamed or moved symbols;
- treating a same-name symbol as the same symbol;
- token-aware or whitespace-insensitive fingerprints in this chunk;
- keeping links in `.pymtheg/rebuildable/`.

### TLC, Quint and Java removed (D2, D7; R1-A)

**Decided (Karl's D2 and D7; carried out by R1-A, mega-plan 2.9):** the built-in
exhaustive search and seeded sampler are the only behavioural engines, for the
CLI, Studio and MCP. The TLC and Quint adapters, the generated TLA+ and Quint
text, `emit --target quint`, `--backend`, `--quint`, `--tlc-jar`, `PYM_TLC_JAR`,
the `@informalsystems/quint` dependency, the `doctor` Java/TLC/Quint checks, the
Studio and MCP `tools` status field and the agent connection's `env` field were
deleted, not deprecated. `emit --target json` writes the lowered model the engines
check. `doctor` runs the real engines on a built-in probe and checks Node,
`node:sqlite` storage, the code graph (one-line Go, Rust and TypeScript files
indexed through the production registry, so each module loads its own vendored
grammar or compiler) and the Studio build; Node 24 or newer, no upper bound
(Karl, mega-plan 8.1). JSON behaviour results carry `exhaustive`. A built-in
worker or engine error is a failure (`B104`, exit 3), not an incomplete run; the
external-process codes B102, B103, B105 and B107 are gone. Options belonging to
another command are rejected. **Why:** D2 (no Java, no TLC JAR, no Quint) and the
initial-release definition that `npx pymtheg` runs on a clean machine with neither;
the W2-A differential found no conclusive disagreement with TLC. **Rules out:**
any external checker, runtime or download for behavioural checking; a compatibility
path for the removed options or fields. **Known limits:** see
[R1-A](changes/R1-A.md).

### Pymtheg's own licence: MIT (LIC-1)

**Decided (Karl, 15 November 2026):** Pymtheg is licensed under the MIT License,
copyright Karl Livesey. **History:** the owner first asked about GPLv2-only,
which was ruled out because of Apache-2.0 runtime dependencies (`typescript`,
the MCP SDK). He then chose the Reciprocal Public License 1.5 for share-back,
including internal use and plugins; his goals then, in his words: "the main
thing I want is code etc back and to be allowed to use that code on the
project"; "I also want it to cover internal usage ie company x download it
modify it and distribute that internally"; "you can make plugins but must be
source available for us to intergrate into the core". The review of the RPL-1.5
text (PR 46, rounds 1 and 2) showed that the plugin rule could not be made
certain without a modified, renamed licence, and that the licence carries
duties for users and the owner and a default US (Colorado) arbitration clause.
The owner then chose MIT: "ah fuck it we'll just go MIT". **What MIT means:**
anyone may use, change and redistribute Pymtheg, including in closed products,
keeping the copyright and licence notice; there is no share-back duty. **Rules
out:** the RPL-1.5 output exception and plugin statement (removed with
`LICENSE-EXCEPTIONS.md`). The package `license` field, the own-licence line in
`docs/licences.md` and per-file SPDX tags follow in LIC-2; `"private": true` and
publishing remain the owner's decisions. See [LIC-1](changes/LIC-1.md).

**LIC-2 (16 November 2026):** the per-file tag is the single line
`SPDX-License-Identifier: MIT` on first-party source files; fixtures,
generated files, vendored grammars and `examples/` are not tagged. See
[LIC-2](changes/LIC-2.md).

### The first planning write initialises an uninitialised project (R1-J)

**Decided (R1-J, 16 November 2026):** a planning write — `pymtheg link`
`requirement`, `add`, `remove` or `refresh`, MCP `requirement_links` with those
actions, `observe_implementation` or `link_implementation` — in a folder with no
`.pymtheg/project.json` first runs the same routine as `pymtheg init` with no
options (`initializeWorkspace`: identity named after the folder, default
settings, `.pymtheg/.gitignore`; documentation is not imported). **Why:** the
R1-G trials found these writes leaving `.pymtheg/shared/architecture.sqlite`
and `.pymtheg/local/writer.json` in a project with no identity, settings or
ignore file, so Git saw the database and `project_info` reported no workspace.
Init needs no choice an agent must make (its only options, the name and the
documentation import, have defaults), so refusing would only add a step. The
CLI link commands had the same fault through the same library and now behave
identically. **Rules out:** planning databases in an uninitialised folder; a
separate MCP init tool for this chunk. Graph indexing alone still initialises
nothing; its rebuildable cache ignores itself. Old-layout folders still refuse
nothing.

### Callers' class counts are totals (R1-J)

**Decided (R1-J):** `callers` reports `classCounts` as totals independent of
the item limit: `definite` and `candidateSet` are exact (one indexed count
query); `unresolved` possible callers, which must be classified one by one, are
counted up to 1,000 (or the query limit, if larger). `countsTruncated` now means
there are more possible callers than that bound, and `countBound` gives it. Items
stay bounded by the limit. **Why:** MCP's limit is at most 100, so it
reported `unresolved: 100, countsTruncated: true` where the CLI (default limit
1,000) reported the real 441. **Rules out:** counts that depend on the page
size. Impact's per-frontier counts are unchanged (still capped at the limit).

### The package is publishable (PUB-2)

**Decided (Karl, 17 November 2026):** Pymtheg is to be published to npm as
`pymtheg`, starting at version `0.1.0` (not `1.0.0`), which `--version`, the MCP
server info, `doctor` and reports read from `identity.version`. `package.json`
no longer has `"private": true` and now carries `description`, `keywords`, `homepage`, `bugs`, `repository`,
`author` (the copyright holder named in `LICENSE`) and
`"publishConfig": {"access": "public"}`. The shipped file list is unchanged. The
owner publishes by hand, following "Publishing" in `CONTRIBUTING.md`; no script
or CI job publishes. **Why:** the initial release is `npx pymtheg` on a clean
machine, which needs the package on the registry. This supersedes "`"private":
true` and publishing remain the owner's decisions" (LIC-1) and the deferred D12
row. **Rules out:** automated publishing. The acceptance gate still installs
only the tarball it builds and reports `npx pymtheg` from the registry as not
verified; the package-contents test allows the owner's name only in the licence
texts and the top-level `author` field. See [PUB-2](changes/PUB-2.md).

## C-3: TypeScript lexical bindings and workspace packages

TypeScript graph identities for local declarations include anonymous callback
sites and enclosing blocks. Requirement links report ambiguous continuity when
an edit leaves indistinguishable siblings. Existing references to plain local
bindings record the enclosing symbol and the binding's name and span. Plain
locals grant no additional symbol or link rows. Parameter values, import
shadows and local callable declarations with detected writes stay unresolved
at call sites.

The snapshot host supplies virtual links for proven local package installs.
TypeScript resolves the entry point with the importing file's compiler options
and resolution mode. References can redirect declaration outputs to source when
the compiler establishes the correspondence. Missing build output remains
unresolved with a distinct reason when a compiler lookup probes an explicitly
configured output directory.
Relative extension lookup retains the release's module-file edge. The release's
call declaration rule applies equally to relative imports, workspace imports
and aliases.

### C-7 TypeScript member and type-parameter targets

An existing generic reference stores the enclosing symbol and the name and
span of the type parameter in `data.localBinding`. The span distinguishes
shadowed parameters and separate overloads. Graph queries can use the
enclosing declaration and the binding location without a separate symbol row
for each parameter.

New object member symbols have position-independent identities scoped to
their owner and the static member path. They are available to search and
requirement links. Existing source links keep their enclosing symbols and
the new member symbols add no containment links. For a literal member call,
the checker supplies the declarations. A property symbol from a union can
omit an alternative that comes only from an index signature. Such a lookup
stays unresolved because it lacks a named declaration for that alternative.

For a new literal-member link, the checker binds the names, and the source
must establish which object literals can produce the receiver. Structurally
identical returns, branches and assignments can share one checker symbol.
Each producing literal needs its own named member for a complete candidate
set. Opaque reads, including array selections and mutable class fields, leave
the new link unresolved. The rule for existing literal anchors continues to
apply at sites main already resolved.

Factory fallthrough and bare returns contribute `undefined` to this source
proof. Static object binding patterns read the selected property and consider
their defaults on undefined results. A receiver can escape to another call
and still retain its static declaration. Interprocedural aliasing writes
through open index signatures or helper calls are outside this rule.

### Indexing holds one copy of the graph at a time (C-2)

**Decided (C-2):** the graph store no longer keeps decoded file records between
reads; every read decodes fresh, independent records. Resolution reads the graph
afresh for each module and drops it before the next, instead of reading it once
and deep-copying it (`structuredClone`) for every module. The module gets the
records as read only from a store that declares `independentReads`; any other
`GraphStorage` still gets a deep copy. Added-link validation reads only the
files that receive added links, and the closing report counts
rows instead of decoding every symbol and link. **Why:** the decoded-file cache
kept every source text and parse result alive for the whole run, and resolution
held the cache, the indexer's own copy, each module's clone and the store's
re-validation copy at once. Large and mixed checkouts (the TypeScript compiler
repository, Turborepo, T3 Code at `b387e3a1`) ran out of Node's default heap.
**Trade:** this supersedes W2-I's "unchanged subsequent invocations reuse
decoded records". A store reused for a second index now decodes each file
again in each phase that needs records: a number of times linear in files
and modules, instead of zero. The CLI opens a new store for every command, so
it never had that reuse. **Rules out:**
store-level caches of decoded records and per-module whole-graph clones.

### Library targets are graph entries with their own outcome (C-5)

**Decided (C-5, on the owner's ruling "libraries are linkable to a certain
extent as in your code to a library"):** a link may target a library outside
the checkout. A library target has an ecosystem, a unit, an optional symbol, a
version only when the checkout's manifest states it, and a required evidence
kind; its id hashes ecosystem, unit, version and symbol, so it is the same in
every project. A link whose only target is a library target has the outcome
`library`, distinct from `resolved` (a checkout target); a candidate set may mix
checkout symbols and library targets. Targets are rows of their own
(`graph_library_targets`, role `target` or `candidate`), so uses of a unit or a
symbol are one index read; `pymtheg graph uses UNIT [SYMBOL]` and MCP action
`uses` ask that question. The store refuses a library target without a known
evidence kind, a unit-only kind with a symbol, and a `glob-import` as a definite
target, or a `declaring-owner` without the member. `declaring-owner` records
a member whose declaring owner the module has proven (after alias, deref,
trait or embedding selection, or from the type checker); a target guessed
from the receiver's type alone is never recorded. A version must name the
manifest or lockfile of the target's ecosystem, by file name, in the snapshot that states it (`versionSource`, a clean
context file); the store checks that file is there, never the module's
semantic proof, which the conformance kit and the language chunks' reviews
carry. Graph schema 3 becomes 4: a schema-3
graph is migrated in place (rows unchanged, new table and resolution triggers),
so 0.1.0 indexes are kept, not rebuilt; 0.1.0 refuses a schema-4 graph. The
coverage export credits a stored library target as stored (level 2 with a
symbol, level 1 without) and reconstructs identities only for links without one.
**Why:** coverage level 2 credits a link to a library when the graph names the
unit and the symbol; until now the graph had nowhere to say so, and the measure
rebuilt identities from whatever each module happened to record. **Rules out:**
reading dependency sources, network access, version resolution beyond the
manifest, library targets inferred from the receiver's type alone, and showing a
library target as a missing local symbol. **Owner decision (C-5 review):** Go
builtins (`len`, `append`, `make`, …) recorded as `go-std` `builtin` targets
with evidence `declared-builtin` count as identified library targets at
level 2. **Open:** once the Go, Rust and TypeScript
items record library targets, the export's reconstruction can be limited to
schema-3 graphs. See [C-5](changes/C-5.md).

### C-11 TypeScript and JavaScript library declarations

Library members reached through a checker type name their selected declaration.
An ECMAScript declaration names unit `es`, and a web declaration names unit
`dom`. With a missing dependency declaration, lexical bindings prove written
export names. A member reached through an arbitrary imported value names the
unit only. The proof does not come from the receiver's package. Existing sites
and checkout symbols retain their identities. Stored library outcomes replace
coverage reconstruction for TypeScript module 23 onward. See [C-11](changes/C-11.md).

Review revision 26 applies captured Deno maps before choosing a unit. Installed
declarations, captured type packages or an importing manifest's external
dependency can establish that a declaration describes an outside package.
Lexical outside identity can survive unrelated unreadable declarations.
Direct writes to a module object in the same file withhold that member's
symbol while preserving the unit. Module 27 also records written namespace
selections in qualified import aliases and type-only ambient heritage.
Module 28 requires positive package-route evidence. An explicitly named
registry or a dependency up through the workspace boundary can supply
that evidence. Bare builtins can have a declared npm alternative. The
program's missing global type declarations limit which bundled globals
can be definite, using documented Node globals to name alternatives.
Module 29 extends that proof to type positions and typed receivers. The
compiler's explicit ambient types selection takes precedence over manifest
inference. Source type references and positive file-local Node runtime evidence
count independently. Missing environment types can overlap web declarations.
Missing test and tooling types affect their own documented globals. An npm
alias or captured pnpm or Bun catalog supplies the registry name and can supply an
exact pin with its source path.

### Go imports follow the go command, not its pattern rules (C-8)

**Decided (C-8):** a Go import resolves as the go command resolves it
(checked with Go 1.27.4, `evidence/c-8/go-import-rules.sh`): the modules
that may provide the package are the main modules and the modules they
require, through their replacements; a `replace` of a module that is not
required does nothing; a local replacement (`./x`, `../x`, `.` and `..`,
as `modfile.IsDirectoryPath` reads them) counts only when its directory has a
captured go.mod; a package is there only with a file Go can build (`ignore`
is never set); two modules that both provide it are an ambiguous import,
unresolved with `import-destination-uncertain`. A package under a
`testdata`, `_x` or `.x` directory is imported like any other, and a module
may sit under such a directory. A conversion to a pointer type (`(*T)(x)`)
links to `T` as `T(x)` does; its value has type `*T`, so its members are
`T`'s, and under more than one `*` or when `T` is itself a pointer type it
has none. A call through a function declared in several build variants has
one answer only when the variants cover every build of the calling file and
agree. Every build test (variant calls, C-4's selection over types declared
in several variants, methods per variant, buildable files) counts every name
as a free tag (`-tags=freebsd` on Linux, `-tags=cgo` with cgo disabled), with
one of Go's port GOOS and GOARCH values true and `import "C"` needing cgo
enabled; C-4's one-GOOS solver is gone. Go module version 29. **Why:** the go command skips those directories only when
it expands `./...` patterns and builds explicit imports of them; the earlier
rule called them forbidden, which left protobuf-go's generated test
packages, cli/cli's `.github` modules and all of gopls
(`replace golang.org/x/tools => ..`) outside the checkout. **Supersedes:** the
support matrix's "imports Go forbids (`testdata`)", and the reading that a
`replace` alone makes a destination. **Rules out:** results of
type-parameter type without stored type arguments; one definite target for a
call whose build-variant callees return different named types. See
[C-8](changes/C-8.md).

### Rust locals, generic parameters and inferred receivers (C-10)

**Decided (C-10, manager brief):** a Rust reference that the graph already
records to a proven local binding, parameter or `self` targets the enclosing
function, with the binding's name and declaration span in `data.localBinding`,
as TypeScript does since C-3; a bare generic type or const parameter targets
its declaring item. No symbols or link sites are added. A dot call on an owned
receiver may now be definite at the autoref step (`&self`, `&mut self`), not
only at the first probe step, when every trait that could supply an earlier
candidate is known not to: the standard prelude and blanket traits by their
complete method lists (hidden methods included), checkout traits by name, the
traits the type implements or derives, and every import in scope; anything the
module cannot see (an import outside the checkout and the standard library, an
unknown macro, a non-standard derive or attribute macro in reach, a failed
file) leaves the call unresolved. Receiver types come from written
declarations only (annotations, struct literals, written return and field
types, `?` on a written standard wrapper, `.await` on `async fn`).
**Why:** most Rust links on locals and owned receivers were unresolved although
the source proves them; the brief asked for them under the never-wrong rule.
**Rules out:** inference through generics, closures, iterator adaptors or
associated types; trait-method targets (even of checkout traits); `Box`,
`Rc`, `Arc` and `Deref` receivers; library method owners (a later chunk).
Several reviewed tests that pinned the old first-step-only outcome now expect
the method rustc selects; [C-10](changes/C-10.md) lists each.

**C-77, opt-in Rust route.** An existing bare value or type reference can
take its C-10 owner when the exact written site has one SCIP local identity
and one definition in the same unique document. The definition must match
the captured binding's full span and name in that namespace. Keep the
captured span so shadowed bindings that share one owner stay distinct.
The usual configuration, opaque expansion, candidate and source-only
gates still apply. This proof adds no sites or symbols and does not decide
calls or infer a contextual owner. [C-77](changes/C-77.md)

### Graph writes use a write-ahead log on local disks (C-6)

**Decided (C-6):** from its first write, a writable graph connection on a Linux
local filesystem, running a SQLite that has the write-ahead-log reset fix
(3.51.3, 3.53.0 or later, or the backports 3.50.7 and 3.44.6: Node 24.15.0+,
25.9.0+, 26), switches the file to SQLite's write-ahead log with
`synchronous=NORMAL` and a checkpoint every 10,000 pages. Writes keep one
commit per file; commits are not synced. The completion record is committed
with `synchronous=FULL`. When its last writer closes, the file returns to the
rollback journal, with a full sync. If a reader or another connection that has
read since the log started is still open at that moment, the file stays in
log format until the next index that closes alone. If another connection prevents the switch in, the
connection keeps the rollback journal with a full sync per commit, as before,
without waiting. Elsewhere, including an unknown SQLite version, a writer
never writes in a write-ahead log: it first folds a left-over log back
(retrying for up to the 30-second writer wait, since SQLite does not wait for
this switch), and otherwise fails as "database is locked". **Why:** synced
commits, one per file, dominated cold indexing; Embassy and swc ran out of the
sweep's 60 minutes writing analysed facts. A write-ahead log also lets readers
read while a writer commits. **Safety argument:** after a crash or power loss,
a database in a write-ahead log is the state after some prefix of its commits.
The log is append-only and checksummed, it is synced before a checkpoint
copies it into the database, and the database is synced before the log is
reused. Every graph write deletes the completion record (triggers), an index
deletes it before its first write, and writes it last. So any surviving prefix
either ends before the index started (the previous completed index, trusted
only for the inputs it records) or has no completion record (reported
incomplete; the next sync rebuilds it), or the index completed. **Trade:** an
index cut short by a power loss loses its unsynced writes, which it would
redo anyway. A store whose writer was killed stays in write-ahead-log format
until a writer closes it normally. A reader in a directory it cannot write
cannot open it in that state. **Rules out:** more writes per commit (batches
or one transaction per phase: W3-P1 measured readers and second writers locked
out, and under a write-ahead log batches of 64 were no faster), and
`synchronous=OFF` (the database itself may be corrupted by a power loss).
See [C-6](changes/C-6.md).
**Superseded in part by C-37:** one commit per file and the checkpoint every
10,000 pages (see below).

### C-9 Rust library paths

Rust records the final written path through a proven import, qualified crate
path or edition prelude binding as a library target. A Cargo alias names the
package from the manifest. A lockfile version needs the owning package's
dependency edge, or an exact requirement can name the manifest version.
The resolver keeps the named export when a dependency re-exports it. For an
associated call it needs a named trait or proof of the declaring member.
An explicit `use` in a module protects a proven namespace binding from
opaque items in that module, since rustc rejects duplicate bindings there.
Captured Cargo directory-source replacements use checkout resolution. The
configuration maps registry indexes or Git URLs and ref selectors to a
directory source. A proven package selection is required to resolve inside it.
Rust coverage now credits recorded targets on graphs made by the supporting
module version. See [C-9](changes/C-9.md).

### C-29 Rust prelude and missing-link explanations

When a crate can build with `no_std`, the resolver can name a `core`
declaration shared by both edition preludes. This requires the usual lexical,
import and macro shadowing checks. The source must also establish the
availability of an implicit prelude. Edition-specific entries use the existing
prelude table. A possible `no_core` configuration withholds implicit sysroot
and prelude targets. The spelling of a definite, previously supported `std`
path is preserved. Explicit imports use their written export when the catalog
establishes the export namespace for that library unit. Whole-crate imports
retain their unit target.

Rust analysis records the reason on a link whenever neither checkout
resolution nor the library path proof supplies one symbol. This uses the same
lookups as resolution, after the ordinary decisions and macro-scope retries.
Final resolution records a disagreement when the link remains open despite
analysis supplying no blocker. A later final decision clears that explanation
when the link reaches Level 2.
See [C-29](changes/C-29.md).

### C-31 Rust core methods at the first receiver probe

A library receiver type can name a method when a shipped declaration proves
an inherent method at the exact first receiver form. The catalog records the
receiver form, argument count and minimum Rust release that supplies the
declaration in `core`. The crate edition and any declared package
`rust-version` supply the lower bound on the compiler version. The larger
bound applies. Compiler fixtures check core ownership in `no_std` crates
down to Rust 1.31 for edition 2015.
User-defined aliases and library paths are resolved where the type is written.
The method points to its declaration in `core` with `declaring-owner` evidence.
A direct literal carries only its syntax-defined type. Later probes and trait
selection retain their existing checks. See [C-31](changes/C-31.md).

### C-12 Rust lexical macro scope

The resolver can clear an opaque expansion for one name when captured
declarative arms and their reachable macro definitions bound the names that
expansion can introduce. Standard macros with expression or literal outputs
and recognized built-in derives have documented output bounds. A second pass
can also resolve using the assumption that a proven external macro
introduces only input names or, for a derive or attribute, names formed
from whole case-insensitive components of input item names. Function-like
macros need an item identifier in their input. The link records
`rust-external-macro-name` in `data.assumes`. The coverage export counts those
links separately and includes them in Level 2 when they have a checkout target
or a named library target. A captured macro definition, a competing glob, an
unproven macro binding and a layout expansion keep their source requirements.
See [C-12](changes/C-12.md).

### C-96 Rust item presence and tool registration

A clean, uniquely placed Rust 2024 Cargo library or binary root can prove
item presence through a physical crate-inner `feature(register_tool)` and
`register_tool` pair with matching valid cfg predicates. The proof clears only
the opacity contributed by that registration. A competing binding, malformed
guard or uncertain crate placement keeps the usual opacity. The tool
namespace lookup and written macro link follow their existing rules.
[C-96](changes/C-96.md)

### C-24 Rust determinism, unlocked registry facades, inherent impl crates

A Rust lookup that meets a cycle cut at a lookup still on the stack is an
answer for that entry point only; it is reused only under the same
ancestor tests, never memoised as context-free. The Rust phases take their
inputs in an order the snapshot fixes, not the store's id order (which
follows the random project id). A glob imports only names its own module
can see, so a private `use` in the globbed module is never resolved
through the glob. A module chosen only by `cfg_attr(…, path = …)`, with no
plain module file in the checkout, is exactly its captured alternatives: a
build enabling none of them does not compile (E0583). The first active
`path` attribute is the module, as in Rust (C-57): each alternative is the
module only where its own predicate holds and no earlier one's does, an
unconditional `#[path]` after them is the fallback, and the plain file is
the module only where none applies. A conditional path naming the plain
file keeps both placements and both module directories, and a route no
build takes (judged with the declaration's own `#[cfg]`) is no placement.
An item a lookup finds in an alternative, or in a file under one, counts
only where that file's placement (its own and its ancestors' routes) can
hold. No offset in one alternative is compared with
another's, a failed alternative is cited only where its predicate can
hold, and a site is looked up only in the places of its file where its own
conditions can hold (a file both alternatives declare, or inline modules of
one name under opposite cfgs). A guessed module placement (an unverified
`#[path]` directory) makes an item possibly absent only for lookups from a
crate that has that placement, or from a crate with no placement of the
file. Predicates are compared syntactically: Cargo's feature graph and
build-script cfgs are not read, so a selection that holds only through them
is never one definite target. On embassy this removed 42 false definite
links main gave (names bound to another alternative's item) and one true
one (`fsel_from_freq`, selected through the build-script cfg `otg`).
With no lockfile, a dependency declared by registry version requirement
alone resolves from the default registry, together with the facade's own
registry dependencies, unless the root manifest patches or replaces the
crate or a captured Cargo config anywhere in the checkout sets `paths`,
`[source]` or `[patch]`. A macro link names a verified registry facade's
export without the implementing crate's source; expansion proofs still
need it. Neither holds when a captured config patches the facade. An unplaced inherent impl adds a possible method only to types
of its own crate (Rust E0116); trait impls are unaffected.
[C-24](changes/C-24.md)

### C-18 Rust macro identity

The lexical scope retry checks the binding that Rust would use during macro
expansion. A type or bang macro cannot take an attribute-sub-namespace name.
A competing glob requires either a readable lookup or an established outer
binding for which rustc would reject the ambiguity. Qualified external names
follow existing Cargo dependency edges through aliases and named exports.
Qualified paths and named imports identify the export in compiling code
with verified registry provenance. Positive feature facts can identify
namespace facets. A re-export needs registry provenance for both the
facade and its implementation. Unverified implementations leave the
expansion opaque without a supported output proof. Verified identities feed the C-12 effect rules and its existing
external effect assumption. [C-18](changes/C-18.md)

The Rust source record retains the guards on each `cfg_attr` application
through full and warm analysis. The registry catalogue describes
`defmt::Format` as both a type and a derive. Its expansion uses the C-12
scope assumption only when the existing registry checks establish
`defmt-macros` as the implementation. Rust module 63 refreshes stored
attribute links. [Compiler and package audit](../evidence/coverage-120/defmt-format-audit.md)

### C-34 Fixed impl items in Rust macro transcribers

A resolved `macro_rules!` definition can bound its lexical output to no
names when it is the only definition that can reach the invocation (C-57: a
macro two `cfg_attr(path)` alternatives define is one definite target only
where the invocation's own conditions exclude the other alternative;
elsewhere it is never one definite target, so neither bounds the output)
and every arm consists of fixed `impl` items and the invocation passes only
identifiers and commas. The written impl bodies delimit the
associated items. Repetitions cannot supply an item boundary or join tokens
with a separator other than a comma. Inside a body, `inline`, `allow` and
`cfg` preserve or remove the annotated item. Other attributes and nested
macro syntax leave the proof unavailable. A nested definition could export
a macro to the crate root. The scope retry uses the proof as a lexical name
bound. Generated impl contents are still opaque for member resolution.
[C-34](changes/C-34.md)

### C-14 Go library targets

Go records a library target where the source proves the package and, for a
symbol, the name: an import of a package no checkout module provides or may
provide; an exported name through the one import that binds its qualifier;
an unshadowed builtin call (unit `builtin`). An unnamed dependency import is
taken to bind its conventional name (last path element without a major
version suffix or `go-` prefix), because the package clause is not in the
checkout; a qualifier that matches no import's conventional name, or more
than one, is not followed. **Trade:** two unnamed imports whose package
clauses are each other's conventional names would be crossed; no real
project writes that, and goimports adds a name wherever clause and path
differ. A member of a library-typed value is not given the receiver's unit:
the member may be promoted from an embedded type of another package
(`*exec.ExitError`'s `ExitCode` is `os`'s), so source-only it is unresolved
with `library-member-unproven`, and the opt-in toolchain route names its
declaring owner. Vendored modules are checkout code, never library. See
[C-14](changes/C-14.md).

### C-16 Ambient test globals and member ownership

A compiler program can identify a supported ambient test global from a
selected type entry, a source reference or a side-effect import with package
evidence. An explicit lexical binding wins. Conflicting modelled framework
providers form a candidate set. A known unmodelled ambient type request leaves
the shared name unresolved and records the request. For a member, the
checker-selected declaration is the source of `declaring-owner` evidence.
When the declaration is unavailable, an annotation that names an imported
receiver type can establish the package unit. The program-wide Node overlap
rules also apply to checker-selected members reached through the new aliases
and selectors. [C-16](changes/C-16.md)

### C-17 Go standard-library members

Go resolves members of standard-library types source-only from a table of
the standard library's exported API generated from one pinned Go release
and shipped with the package, rather than reading GOROOT (which would make
the default route need Go). A member is recorded with the declaring owner
Go's selector rule gives (promotion through embedding included; an
unexported owner such as `testing.common` as Go reports it, and
`graph uses` maps the exported type to it). The table keeps only what is
identical on every platform Go supports, and a member is used only when it
is in every Go release the module may be built with (its `go` directive
and later): Go's compatibility promise makes later releases supersets, so
the table answers for older ones. **Trade:** platform-specific members
(`syscall`, some `os` and `net` fields) and members newer than the
directive stay unresolved even where the project's own build constraint
would allow them. A standard-library interface value's method is recorded
as the interface's method (the static callee): the source-only route cannot
list implementers outside the checkout. See [C-17](changes/C-17.md).

### C-20 Installed TypeScript declaration inputs

The TypeScript compiler host can read the installed declarations it selects
under the checkout boundary. These inputs never enter the checkout symbol
inventory. A selected declaration identifies its package and member. The
installed package manifest supplies the version and its provenance. Merged
Node and DOM declarations retain both candidates when both are possible.
Resolver probes include absent inputs so a new installation invalidates a
bare cache. A package exposed by the physical installation takes precedence
over inferred workspace links. A captured competing test type request is
settled by the checker's declarations for the selected symbol. The C-16 guard
still covers missing requests made by checkout code or its compiler config.
Installed declarations contribute only via the checker. [C-20](changes/C-20.md)

### C-23 Ownership in installed TypeScript declarations

The selected package entry proves the original export's ownership when a
module augmentation contributes only a wrapper declaration to the export's
symbol. Members contributed by the augmentation keep their declaring
package. A named namespace export can use its public binding name when the
checker points to an installed source file in the same package. A direct
member in a single named factory's inline return annotation uses the path
`declaration-file.d.ts:ReturnType<typeof Factory>.member`. Synthesized
library member names use the declaring file's path relative to the package.
The checker distinguishes the declarations behind those names. A workspace
entry with a physical link to a captured package retains the missing
build-output reason.
[C-23](changes/C-23.md)

### C-25 Source producers for missing TypeScript entries

A missing declaration reached through a proved checkout workspace link can
use its unique source producer. The package's plain `tsc` build script
selects the captured configuration and `getOutputFileNames` supplies the
exact output path. Build-mode references can establish the selected config
for a scriptless child. Other unique configured declaration outputs can
use `ts-unbuilt-entry-is-compiler-emit`, a recorded assumption that the
package build preserves the compiler's exports at the entry. A known
declaration rollup, competing command-line entry, opaque or mismatched
bundler config, compiler mapping override, missing declaration emit,
output rewrite or stripped annotation withholds the projection.
TypeScript selects the package and condition in the importing program.
Existing destinations from the program without the assumption take
priority. Recovered checkout links record the manifest, config, missing
output and source, following the receiver's own binding when needed.
An assumed answer without attributable provenance stays on the ordinary route.
[C-25](changes/C-25.md)

### C-30 Shared base configs do not own files

A config that other configs extend, that names no `files` or `include` of
its own, that is not named `tsconfig.json` or `jsconfig.json`, and that no
project reference, package script (`tsc -p`, resolved from the package
directory) or test runner config (Vitest `typecheck.tsconfig`, ts-jest
`tsconfig`, as literal paths) names, is a shared base. A runner config whose
`tsconfig` setting cannot be read as a literal, or that moves its root,
disables the rule for the checkout. The compiler would select every file
below it, but no tool compiles it as a project. The editor opens only
`tsconfig.json` and `jsconfig.json` files and the projects they reference,
and `tsc --build` builds the configs it is given and the projects they
reference; a shared base is neither discoverable, referenced, nor named by a
script or runner config. A shared base therefore
does not compete for a file that a project config also includes. When it
is the only config that includes a file, it still owns that file. The
ranking among project configs is unchanged: two project configs that tie
are still analysed under both and merged. A call on a member merged from
several declarations of one receiver type links the declaration of the
signature the checker selects, when no declaration from another body could
also accept the arguments; a union or intersection receiver is never
narrowed.
[C-30](changes/C-30.md)

### C-32 TypeScript relative directories and checkout file identity

Use TypeScript's directory resolution in the importing file's mode. The
snapshot host accepts trailing-separator probes. When Node ESM refuses a
verified directory entry, report the directory restriction. The legacy
extension fallback remains limited to file edges. A checker symbol merged
with its own installed package's augmentation keeps its original library
identity, and members declared by the augmentation remain reachable.
Compiler package IDs can
represent identical dependency copies, while distinct files in the
checkout are identified by their snapshot paths. Package lookup still
uses the importer's own conditions and workspace route. Invalid extracted
source ranges fail the affected file through the compiler session's
containment path. [C-32](changes/C-32.md)

### C-39 Configs extended by package name; const assertions

A package-name `extends` whose base is installed as a workspace link into
the checkout is read like any other base: its settings are complete unless
it is unreadable (6053/5083) or its JSON has syntax errors. A const
assertion (`as const`, `<const>x`) is not a reference and stores no link. A
manifest range the compiler's semver parser throws on is an unknown range:
it identifies the registry dependency and never yields a version pin.
Keeping a library target beside an unread file (item 4 of the change) was
split out to C-51. Here, a program with an unread file withholds library
targets as before (C-13).
[C-39](changes/C-39.md)

### C-47 The structural judgement is memoised per program and bounded by counts

The structural judgement (C-13) recursed without end on oclif/core's
recursive generic types beside a failed file. Its error handlers swallowed
each stack overflow and went on, so the run's length depended on where
V8's stack ran out: it could take more than 85 minutes, or never end.

**Decided.** Every judgement in progress has an index on one stack: bound
values, expressions, type parameter constraints, keys and taint checks.

- **An answer is memoised for the program only if everything it consulted
  began after it.** A cycle is settled at the root of its group, as in
  Tarjan's algorithm. The work is proportional to the distinct judgements
  reached. In one known shape a memoised answer depends on which link
  enters a cycle first (a cycle holding both an expression re-entry and a
  taint-check re-entry); the effect can only add a failure, never a clean
  answer.
- **What is memoised:** taint checks and type-level computations, by keys
  that hold only the bindings their type nodes name; and checker types.
- **A recursive alias reference is judged by its own type arguments.**
- **Bounds by counts:** 100 nested judgements over every recursive path of
  the judgement, 200,000 steps per judgement, and 8,000,000 per program.
  A stack overflow counts as the depth bound.
- **Overflows are unknown, never answers.** Every handler in the module
  that can meet a stack overflow treats it as unknown: a link whose
  judgement a bound left unknown is `invalid-code`, with one reason,
  `judge-budget-exhausted`, whichever bound fired. Where a bound leaves
  only the gate unknown (whether the receiver could depend on a failed
  file at all), the receiver goes to the judgement, which decides.

**Rules out:**

- a wall-clock watchdog;
- treating a stack overflow as an answer (clean, "no symbol", or a partial
  set of causes);
- memoising an answer that consulted a judgement in progress.

**Further work:** an index run ignores SIGTERM during a synchronous
analysis. Module analysis would have to run in a worker that the
coordinator terminates, as `check` does.
[C-47](changes/C-47.md)

### C-42 Merged environment globals

A global declared by several environment typings, for example `URL` in the
DOM library and in `@types/node`, is one compiler symbol: the checker merges
the declarations. The graph keeps the link a candidate set, whose library
candidates name each declaring unit with its own symbol path, and marks it
`mergedGlobal`. The mark is set only when every declaration's name resolves
to the same symbol, every declaration is in the global scope (a script file
or `declare global`, never an ambient `declare module "x"`), there are at
least two library units, no checkout candidate, and no synthesised target.
After D23 was narrowed, two more conditions apply. No unit may be a test
framework or a competing test package (`isTestPackage`: jest, mocha,
vitest, their scoped parts, chai, jasmine, qunit and the like). And no
unit may be in conflict. Deny by default (review round 3): a second checker
of the program, with `skipLibCheck` off, checks every statement declaring a
global that two or more units declare, once per program; any diagnostic it
reports, of any code, that lies in a unit's declarations, or whose related
information does, makes that unit conflict with every other unit. A
diagnostic with related locations, all in one unit key, is dropped; one
with no related location always counts against its unit. A unit in
conflict is an alternative, so every merged global whose units
include it is left unmarked, functions and interfaces included, unless the
set's units are all one unit key (only `node:*` units). Across
programs the mark is kept only when every program gives the same set and
marks it; otherwise no mark is stored anywhere in the link's data. The candidate rows are deterministic, so the identity is the same in
every file, program and run. **Rules out:** choosing one typing as the
target; marking different symbols (union arms) or sets that only one
program's settings would select. A merged global counts at Level 2 as
proven (D23; `coverage-rules.mjs` `mergedGlobalLevel2`). A member call whose
signature selection is proven is narrowed first to one declaration, as for
any merged member. [C-42](changes/C-42.md)

### C-50 The CLI's graph command runs in a worker

The CLI runs `graph` commands and `link` graph requests that may sync in a
worker thread. Link graph queries with sync disabled run in place. The main thread relays progress and handles SIGINT,
SIGTERM, SIGHUP and SIGQUIT. A cancel that finds the worker
inside a language module's synchronous code terminates it; the store is
left as a killed run leaves it, and the next index repairs it. Anywhere
else, the run's processes are killed at once (as C-48's server does) and
the cancel is acknowledged at the command's next checkpoint, as before. The worker and the coordinator use a cancel flag and a section in
shared memory (the shape of C-48), so no clock decides which. The section
is a module's synchronous call, and any synchronous stretch the module marks
after an await (`synchronousStretch`; Go marks its link notes and parse,
Rust its parse);
an unmarked stretch is cancelled cooperatively, at the module's next await.
Child process groups go into C-54's registry and are killed when the worker
exits. **Rules out:** a wall-clock deadline in place of deterministic
bounds. Cancellation can terminate marked synchronous module work. A second
handled signal can end a stalled output drain. A second handled signal exits 130 during an asynchronous drain. A blocked synchronous terminal or file write can delay signal handling until the write returns. A graph result that passes its last applicable checkpoint keeps its exit code when the CLI handles at most one stop before its output has drained and the output streams drain or close quietly. A second handled signal before the drain completes exits 130. Any other output write error changes a zero process exit code to 1. An active cooperative
operation that never reaches another checkpoint can keep the CLI open.
[C-50](changes/C-50.md)

### C-47b An expanding generic type ends at the judge's bound

**Decided (C-47b):** a generic type that binds a larger value at every
level (Vitest's `TestAPI.extend`) is not given a special rule in the
structural judgement; it reaches the depth bound and its link is
`invalid-code` with `judge-budget-exhausted`. **Why:** a cut that judged
only the bound values at a repeated declaration was built and reviewed
three times; each round found an input the declaration's own judgement
reads beside its nodes (an unbound parameter's constraint, whether `self`
is present, the kind of value a tuple rest spreads), and each gap gave a
clean link through a failed file. The cut would change one link on the
measured trees. **Rules out:** treating a repeated declaration as already
judged, unless what a judgement reads is first made explicit in the code
rather than argued in a note. [C-47](changes/C-47.md)

### C-60 A judgement or key does not depend on unrelated order or text

**Decided (C-60):** the judge judges each part of a union callee on its
own; only the call's joined answer is cached by the call. A hashed part of
a TypeScript key is a hash of the restored source names, never of the
compiler's fresh spelling. A config base that the compiler drops because
its root is not an object (TS5092) keeps the `incomplete-config` marker, as
an unreadable base does. A callee annotated `typeof f`, with `f` a
function (or a union of them, also with `undefined` or `null`), is judged
exactly as a direct call to `f`; any other callee of a checker type with
more than one signature and a tainted argument is invalid code. **Why:**
each was found with a fixture. The
second part of a union took the first part's signature, which gave a
definite link through a failed file in one order only. An unrelated edit
changed a renamed file's keys. And a dropped base was taken as read.
**Rules out:** a per-call memo shared by different callees of that call;
key hashes of text that depends on other files. [C-60](changes/C-60.md)

### C-62 An overtaken index run writes nothing

**Decided (C-62):** an index run's baseline (data version, mark,
completion) is read before its directory walk, so any other connection's
commit after it stops the run at its first write. Its first write is its
claim (its mark, a new run generation, the completion records removed),
committed on its own; the transaction of its first rows then checks, under
its write lock, that the walk and the text of every file the run writes and
every context file are still on disk as captured, and writes no rows if
not: another run, even one that wrote nothing because it found the tree
current, may have seen the newer tree. The claim removes the command completion and its sequence. Capture verification runs once under the next write lock, which can belong to a transaction that writes no graph rows. The first graph-row commit removes `analysis-complete`. The capture check verifies relevant source paths, hashes of files queued for parse writes, and captured in-tree contexts. Installed declaration inputs are checked during command freshness validation after indexing (a stated limit: an install switched and switched back while a run is paused can leave rows overwritten and the store incomplete, repaired by one more index). A failed capture check refuses writes when the claim snapshot contains a
command completion. Otherwise it may write rows and publishes no
completion. A refused check, or a failed graph write that rolls back its transaction or batch before any of the run's graph rows has committed, releases the claim (the run's own mark, if still its own; nothing is restored), and the store reports incomplete until the next index; a later failed write leaves the mark, and the next index takes it over and redoes everything. A crash or a cancellation before that release commits can leave the mark too. The claim reads and changes `index-run`, `index-generation`,
`index-sequence`, `command-complete` and `completion-sequence`;
`analysis-complete` stays until the run's first graph rows, which remove
it in their own transaction, so the index after a refused claim re-indexes
only changed files; a completion carries the sequence value it was
published at, and an invalidation removes only the one its run observed. A run that wrote and finished leaves a completion that another run, claiming nothing, published at its generation after its claim (it verified the run's rows), and publishes and marks nothing; a foreign write after that publication removes it, and the run still marks interleaved. A claim increments a
run generation; a run publishes its completion, or the interleaved mark,
only while no newer run has claimed. A run with no edit still reads the
baseline only, and claims and writes nothing (C-38A). In an index session
an overtaken run keeps nothing: a session keeps a run's values only once
its completion is written, and drops what it had when the store's
completion record is another run's (C-45, C-55). **Why:** three shapes
reproduced on C-38A let an overtaken run overwrite a newer run's rows or
replace its mark. **Rules out:** leases, timeouts or any wall-clock rule;
trusting a capture that the disk no longer matches. [C-62](changes/C-62.md)

### C-13 TypeScript program budget and compiler exceptions

**Decided (C-13):** one TypeScript program is given at most 50,000,000
characters of captured source (a fixed number, so the outcome depends on the
snapshot only). A project with more leaves out its largest files, then by
path, until the rest fits; each is a failed file with the reason, absent
from every program, and its global names count as a failed file's names.
Files with no config still form one program within the budget: loose
scripts share one global scope, so no split of that program keeps every
link (on swc the shared names alone join 44,933 of its 50,117 loose files).
A file the compiler throws on (not a stack limit) fails alone with the
compiler's message; its program is rebuilt without it and resumes the
warm-up after the files already warmed; past 100 such files in a program the
rest fail with that reason. **Trade:** a project over the budget loses its
largest files' links, explicitly; a file that trips a compiler assertion
loses its own. **Rules out:** raising the heap inside the tool, splitting
the no-config program by import components (it would narrow candidate sets
that span loose scripts), and failing the whole module on one compiler
exception. At C-13, taint.ts's walk for a program with failed files had a
fixed step budget (8,000,000: nodes visited, edges followed, causes stored
or copied). C-52 adds an allowance per dependency edge. A walk that reaches it is unknown, never empty: every link of
that program that could have a target becomes `taint-budget-exhausted`, and
later checkers of the session skip the walk. The seed walk reads aliases
from the binder only, and cause sets are shared until they grow. **Rules
out:** time or memory readings as limits, and treating a stopped walk as
finding no dependence. A stopped walk still answers, binding by binding,
whether a link binds a failed file directly; those links stay
`invalid-code`. The program budget counts every checkout file a program
loads (imports too), in the compiler's order. A file past it is left out of
that program only. Installed declarations keep C-20's budget. Files left
out, or failed by a compiler exception, are unavailable (as for parse and
bind failures), not invalid code. One cap of 100 counts every contained
exception in a program. A file dropped late makes its project be extracted
again. See [C-13](changes/C-13.md).

### Re-index cost is measured by operation counts; one read per module write (C-22)

**Decided (C-22):** re-index speed is judged by deterministic work counts
(files hashed, parsed and extracted, programs built, links presented to a
resolver, links compared, rows written, records decoded, SQL statements),
recorded by observation-only counters in `src/graph/work.ts`; timings on the
shared dev server are observations. A sound incremental index must leave the
store identical, row for row, to a cold index of the same tree (same project
id); `test/graph-reindex-equality.test.mjs` and `scripts/reindex/` check that.
The resolve phase now reads a module's links once after its resolver returns
and the store writes from that validated result (`replaceAnalysis` given
the validated links), where it
read them three times and derived the result twice; the resolver's own input
reads only the parsed link records it receives unresolved, and analysis reads
only its own module's files. **Why:** these reads were the largest
repository-proportional cost of a Go or Rust one-file edit that could be removed
without changing what any phase computes. **Trade:** the store's write trusts
that `desired` came from `resolutionFacts` over the `current` it is given; the
indexer is the only caller. **Not done:** language analysis is still
whole-program on every run (TypeScript rebuilds every program; Go and Rust
resolve the whole project twice); the change note sketches what an
edit-proportional route needs. **Also decided (C-22):** a re-index with no
edit must store exactly what a cold index stores, bare and with dependencies
installed. Within one run every read of an installed file returns the
bytes of its first read, recorded by those bytes' hash and the stamp of the
handle that read them; whether a file changed is decided by its content,
the stamp being only the cheap first check; a file whose bytes on disk
differ at the end of the run is recorded with a stamp that cannot match, so
the next run re-analyses
(another install hard-linking the same pnpm store file changed its ctime and
made it absent, so a warm sweep index lost `expect-type` declarations; a
first fix let two programs of one run see different bytes). An index run
chooses the journal before its data-version baseline, marks the store with
its own identifier in its first write's commit, proves under the write lock
at every commit that no other run has written (an overtaken run stops
without writing), and clears only its own mark in its last commit; the
completion is re-checked under its own write lock; a no-edit `graph index`
writes no row (it advances only SQLite's file change counter); a run that finds the mark rewrites every record and reuses no stored
analysis, and the graph is not complete while it is set. **Trade:** after a
crash, a kill or a refused completion the next index redoes everything once
(the cost of a cold index of the same files); a per-file record of which
snapshot each record came from would narrow that and is not built. Another
connection's `wal_checkpoint(TRUNCATE)` during a run stops it as overtaken
(a safe false alarm; no product path does it). [C-22](changes/C-22.md)

### Go re-index can reuse decisions outside the affected files (C-27)

**Decided (C-27).** A language module may return the complete set of paths
whose previously stored notes and link decisions must be replaced. The
indexer uses this result only with owned index runs and a store that can
validate and compare links by file. The store must provide completed module
versions from the run's opening snapshot. Graph writes invalidate that
record even through another connection. The indexer validates that the set
covers every edited and analyzed path, writes the final analyzed facts for those edits,
and limits link writes to the validated set. A failed module pass keeps the
unfinished mark so a retry cannot reuse incomplete decisions.

Go keeps hashes of lookup facts with each successfully parsed file. It
uses the edited paths alone when those facts match. It follows reverse
imports for changes confined to ordinary functions that global type facts
cannot read. Other surface changes use the whole module. Go builds global
indexes from the saved facts for the affected links. The C-22 cold equality
rule and run ownership apply to every path. [C-27](changes/C-27.md)

### A verified no-edit command reuses the checkpoint (C-33)

An explicit source-only index can finish after one byte-hashed inventory and
a matching completed command checkpoint in its response snapshot. The command
does not begin a write run in that case. Changed inputs, an invalid checkpoint
and retryable failures use the existing owned path. Source inventories still
read and hash the bytes of each file. Filesystem timestamps can describe a
metadata-only change or hide an edit. Scoped Go resolution and validation use
projections of existing facts. No second copy of the global indexes is kept
in the store. [C-33](changes/C-33.md)

### Rust re-index can reuse decisions outside the edited files (C-36)

**Decided (C-36).** The Rust module uses the C-27 scoped analysis contract
unchanged. It returns the edited paths alone when three conditions hold:

- every edited file is clean before and after;
- it keeps its surface;
- no cut occurs while its links are decided.

The surface is everything another file's resolution reads from the file:
its symbols, file data and `imports`, `contains`, `macros` and `modules`
links. They are listed in the resolver's path and position order, with
source offsets replaced by their rank. A cut is a lookup cycle cut, a depth
cut or a re-entry guard. The cut check runs with the new facts and, unless
all facts are the same up to offset ranks, with the old ones, in both Rust
passes.

The guarantee rests on the resolver's caches: no cached answer depends on
its caller.

- A lookup memo entry holds no cut met at an ancestor (C-24), and a hit is
  ignored if it would carry a lookup past the depth limit.
- A lazily cached computation starts its lookups with an empty stack and is
  keyed by the global lookup mode. Its answer is kept even when it met cuts
  inside, unless a helper re-entry occurred, because a re-entry answers for
  the caller's stack.
- Trait risk and receiver typing use limits that depend only on the facts.
- No answer is evicted.

A key whose computation meets no cut then has the same answer in every
history, so a cut-free scoped decision equals the cold one. The same holds
when the edited file's answers are added or removed: another file's
decision does not change.

Every other edit uses the full Rust pass. So do a changed Cargo context,
an added, removed or failed file, and missing completion evidence. The
scoped resolve pass rebuilds every link from the stored records and
orders them like the full pass. The C-22 cold equality rule and run
ownership apply. [C-36](changes/C-36.md)

### C-26 Non-returning analysis: a deterministic check before any deadline

A file whose analysis would not return fails with a reason. Where the cause
can be decided from the source, it is, with no clock. TypeScript 5.9's
`getTypeAtFlowNode` follows single-successor flow steps in an uncounted loop.
After binding, the module follows the same steps from every flow node of a
captured file. A file where they repeat a node fails ("its control-flow
analysis would not return", with line and column) under C-13's containment
and cap. On microsoft/TypeScript it flags exactly the three
`unreachableFlowAfterThrowing*` conformance tests, and nothing on the seven
identity pins. Under a stopped taint walk the judge's dependence graphs are
not explored, for cost: on microsoft/TypeScript that search exhausted the
heap. So a link whose receiver reaches a failed file only at depth is
stored `taint-budget-exhausted` instead of `invalid-code` with a cause.
Links that touch the failed file directly keep `invalid-code`. Both are
unresolved, and within the budget nothing changes.
A file the compiler throws on in a later project is failed for the store.
Earlier projects' links into it become `target-unavailable`, and their other
links are flagged `no-unseen-declarations`. The cap counts compiler failures
a program imports. **Trade:** other non-returning work (another compiler
loop, exponential type work, a Go or Rust loop) still has no bound. A
wall-clock watchdog in a worker is the only general bound. It is not built
until a case needs it, because it would make results depend on the machine
for the files it stops. Each result records a digest of the module's
failed files (`failedFilesDigest`), not the map: a map of N failed files in
each of M separately stored results is N x M in the store. A `contains`
link names a container only if that container is a symbol. One link
without a source rejects a module's whole output, so a namespace that is
no symbol passes its members to the next container out. **Rules out:**
time limits where a deterministic property exists. See [C-26](changes/C-26.md).

### TypeScript re-index extracts only the edited file when others cannot see the edit (C-38)

**Decided (C-38).** The TypeScript module takes part in C-27's scoped
analysis. For one edited file it compares, between the previous and the
current text, what another file's analysis can read of it. There is no
stored fingerprint: the old text is in the store, and both are compared in
the same run.
- **Syntactic:** its tokens outside function bodies (comments left out,
  JSDoc kept), plus, inside bodies, what the whole-program scans read
  without the checker (returns, writes, initialisers, module references).
  In a JavaScript file every token and JSDoc of every body as well: the
  binder declares members from bodies there.
- **Checker:** the inferred type of each declaration outside bodies, as
  printed and with every declaration it reaches, in a program with each
  text, in every program whose stored `loadedBy` names it. For a
  signature, also its inferred type predicate (`x is A`) and `this`
  type. A named declaration inside a body reached by one, or a printed
  type of 500,000 characters or more, means the full analysis.

The index report (`sync.report.analysisPaths`, and one line of the text
output) names the path each module took, `reused`, `scoped` or `full`,
and in order why a scoped analysis was not used.

An unchanged snapshot can reuse the stored analysis when only failed
JavaScript files are retried and each complete syntax diagnostic set is
reproduced by a single-file compiler program. The check tries both
decorator settings and retains the stored results and their retryability.
It requires the current analyzer version, an unchanged file hash, and
unchanged source, config and installed declaration inputs elsewhere.
Every other stored result must pass the scoped analysis's completeness
check: a compiler limit, a stack overflow diagnostic or another failure
than the file's own syntax errors takes the full analysis, because a cold
index might not reproduce it. A failure certified as content, such as a
tied config's merged syntax failure, is reproduced from the file alone and
is kept.

Every place where the module, producing one file's result, reads other
files other than through the checker is marked in the code and registered
(`PROGRAM_READERS` in `scoped.ts`) with the surface parts that hold what it
reads of the edited file (values, not only targets), or the decline it
causes. A test fails on an unregistered reader. Assigned values, the
names the Node probe reads, comment pragmas and each function's implicit
return are surface parts.

When both match, the file is extracted alone in each project that owns it,
after the same warm-up as a full analysis. Every other stored result is
kept. Other files' target facts move with the file's re-keyed declarations
(identity and ordinal, as the store's IDs). A scoped attempt must not
depend on what other files asked first, so it is not used when:
- the file's extraction reads object producers, whose memo is shared and
  whose cut lookups depend on order, or the structural judge or a
  dependence graph, each with a memo and budget shared across files;
- another file ran the C-41 receiver walk in a program that loads the
  edited file, and the edit changes its syntax or tokens, or both files
  use that program's shared receiver cache;
- a loading program uses an assumed workspace entry (C-25, C-46);
- a loading program asks for a failed file that a binding reads, reaches
  a taint limit, or asks for a quiet failed file and the edit changes
  syntax or tokens (C-52);
- any compiler limit, drop, rebuild, rename, tie mismatch or exception
  occurs.

Every check is counted, never timed, and every refusal runs the full
analysis. Scoped writes follow the same run ownership rules as full
analysis (C-38A, C-62). **Trade:** the scoped path still builds and warms
the owning projects' programs and builds two programs per loading project.
The stored result fields require a module version bump. **Rules out:**
a stored per-file type fingerprint, whose printed form would depend on
the order types were created in.
See [C-38](changes/C-38.md).

### C-46 Conventions for missing workspace build output

**Decided (C-46).** Where C-25 has no compiler proof for a missing workspace
entry, the module follows it to the one source a stated convention names,
each under its own assumption: the package's bundler config entry list read
as data (`ts-unbuilt-entry-is-bundler-entry`), an API Extractor roll-up's
main entry (`ts-unbuilt-entry-is-rollup-entry`), the `src/` twin of the
output path (`ts-unbuilt-entry-is-src-twin`), or the package's own compiler
configuration under a Wireit wrapper or beside a roll-up of another entry
(`ts-unbuilt-entry-is-wrapped-compiler-emit`). The links are assumption-marked
Level 2, never proven. Existing output and declarations win; a refusal from
the compiler's own facts, or a build that is plain `tsc`, stands; a rewrite
of the output, two configs naming different sources, or readable entries
that list only other outputs give no route. A bundler entry that is
present but not data, or a roll-up tool (API Extractor,
dts-bundle-generator) run with no readable configuration for that producer
blocks the `src/` twin and the runtime bundler for declaration outputs.
API Extractor accounts for its own enabled roll-up outputs. An entry taken
from a shared config, including from a callback, is opaque. So are an
object with a spread and no entry after it, glob patterns, and output
names that are not the entry's key (Vite's `fileName`, Rollup's
`entryFileNames` other than `[name]` and an extension) are not data.
A trimmed roll-up withholds `@internal` declarations one by one and
refuses `@alpha` and `@beta` trimming; `stripInternal` is read from every
config read completely that covers the source, the package's own included,
through package `extends`. A package config that was not read completely
(a base not installed or missing, a JSON syntax error in it or its base),
or no config of its own under such a root config, gives no route. Links
that can see an assumed entry include its importers, reference dependents
and direct module augmentations. When a file only the route brings into the program (found by comparing the program
with and without the route, however it got in) declares globals or
augments a module, every file is checked without the route. Configs are read as
syntax or JSON, never executed. **Trade:** a convention can name the wrong
source where a build does something the convention does not see; on the
two packages built for real, 788 links agreed in round 1: 545 on
`@trpc/server`, still followed, and 243 on `@reduxjs/toolkit`, no longer
followed (its entry is not data). On the 19 pins (review round 6) no
definite link is lost and 10,290 are gained, each assumption-marked.
**Rules out:** executing build configs or scripts to learn their
outputs. See [C-46](changes/C-46.md).

### C-37 Graph index writes commit in bounded batches

**Decided (C-37):** under the write-ahead log, an index run's writes (parse
results, analysed results and each module's resolution write) share one
transaction until about 50,000 rows are written (a fixed count of each
write statement's direct changes; rows changed by triggers and cascades are
not counted), then commit; the rest commits at the end of each write phase.
Every batch is one commit with the run's checks at its start: the
unfinished-run mark at the first, and at each one the proof that no other
run has written since. Every store write by a connection that chose the
write-ahead log at its first write, and every batch, first takes a
turnstile, a lock-only database beside the store (`graph.sqlite-turnstile`,
SQLite's own file lock), and leaves it once it holds the write lock. A
writable open that finds its schema and identity in place writes nothing.
A write that fails undoes its open batch; the store is then its earlier
commits, as after a crash. With a rollback journal, or where the turnstile
cannot be opened, each write still commits alone. The log checkpoints
every 100,000 pages and is cut back to 64 MiB afterwards. This supersedes
C-6's one commit per file and checkpoint every 10,000 pages; its
write-ahead log, `synchronous=NORMAL` and the fully synced completion
record are unchanged.
**Why:** on disk, repeated commits rewrote the same index pages into the
log (cli/cli wrote 9.23 GiB for a 463 MiB store). **Bound:** a writer that
waits holds the turnstile, so the run finishes at most the batch in progress
before the writer has the write lock (a counted test proves it); a dead
holder's lock is released by the operating system. Readers are never
blocked under the write-ahead log. A run overtaken between two batches
stops at the next batch. **Trade:** a run cut short loses up to one batch
more of progress, which its mark makes the next run redo; the log reaches
the checkpoint threshold plus about one batch (474 MiB on cli/cli, 499 MiB
on Vector; 553 MiB on cli/cli counting direct changes). Only a connection
that chose the write-ahead log at its first write takes the turnstile; with
a rollback journal every write commits alone and takes no turn, as before.
A connection that kept the rollback journal because another connection
blocked its switch takes no turn for its life; if the store is later moved
to the write-ahead log while it is open, its writes are correct but wait
without the one-batch bound.
Waiters are not served first in, first out, and nothing gives the run
fairness against a continuous stream of writers. **Rules out:**
savepoints per write (several times slower inserts), batches bounded by
time, batching under a rollback journal (a batch larger than the page cache
would lock readers out), and 50,000 pages or fewer per checkpoint (most of
the gain lost). See [C-37](changes/C-37.md).

### C-40 An analysis leaves no TypeScript program behind

**Decided (C-40):** when the TypeScript module's `analyze` returns or
throws, its cache of parsed compiler library files is cleared, and so is the
last syntax node it passed to a checker. **Why:** programs share the cached
library files and each checker records its facts on their symbols, so the
cache kept the last program and its checker alive for the rest of the run:
on microsoft/TypeScript the 27,000-file program, 2.75 GB of a 4.2 GB heap,
through every later write and resolution. It ran out of the default heap at
the Go resolution input. With the cache released it finishes at the default
heap. **Trade:** each analysis parses the library files again (once per CLI
command, as before; once per sync in a long-lived process). **Rules out
for now:** streaming a module's results to the store. The results were
small (298 MiB as JSON on microsoft/TypeScript); the retained program was
the cost. See [C-40](changes/C-40.md).

### TypeScript symbol keys are name paths, not offsets (C-49)

**Decided (C-49):** a TypeScript symbol's key is its kind and identity
(`function:splitPath`, `method:Box.open`), with `~n` for the n-th later
declaration of the same kind and identity in the file, in source order (the
same order the core numbers ordinals by), and `module` for the file. Keys
are computed from the file's syntax alone and are unique only within the
file; in a JavaScript file the compiler saw with renamed module-system
names, keys report the original names, like identities. **Why:** keys were
`kind@offset`, and links store their targets by key, so a body edit
rewrote the stored rows of every file linking into a later declaration of
the edited file without changing any fact. **Unchanged:** symbol ids,
ordinals and requirement links (which store identity and ordinal, never a
key); no migration is needed. **Trade:** inserting or removing a same-named
sibling still renumbers the later ones, as their ordinals already did.
See [C-49](changes/C-49.md).

### C-45 Kept module state between index runs needs three proofs

**Decided (C-45):** a process that indexes more than once may pass an
`IndexSession`. The session loads the modules once and keeps per-module
values between runs, returned only under the validity key the module kept
them with. Everything is dropped unless the store's completion record, as
the run's own ownership baseline reads it (the same snapshot as its data
version and mark), is the one the session's last completed run wrote, and
the project, store, module versions and index settings are unchanged.
Index settings include the effective project trust enum independently of active
toolchain routes, so a trust change also drops state for a route-free registry.
Checkpoints written before this field was added require one safe sync to
recalculate their fingerprint; no stored graph schema migration is needed.
A run takes what was kept; only values it sets again are kept after it,
and only if it writes its completion record. Modules treat kept values as
immutable. Kept state is bounded by count; the embedder bounds memory. The session holds no
connection or lock between runs; each run is an ordinary index run.
**Why:** a one-file edit rebuilds per-process and per-language state that
did not change (C-45 measurements). The completion record already proves
what the store holds, so it is the proof for kept state too. **Rules out:**
a file watcher as the source of truth for what changed (only a hint), and
a separate index daemon for now. See [C-45](changes/C-45.md).



### An analysing module's files are written once per run (C-53)

**Decided (C-53):** the indexer holds the parse results of every module
that analyses until that module's analysis and writes each file once, with
its analysed result (or as parsed when the module returns none for it).
A run holding files that main's parse write would have written commits its
run mark at the end of the parse write, where its first commit used to be,
so a run started after that point finds it unfinished and takes over
(files of a module reusing its analysis, C-27 and C-36, were held before
and claim nothing; C-38A later claims for them too). **Why:** every Go and Rust file was stored as parsed
and then replaced whole as analysed, and every TypeScript file as a
placeholder and then as analysed; on four pins that was 46-57% of the rows
a cold index changed. **Trade:** held results stay in memory until
their module's analysis instead of being read back (helix peak +9%; lower
on restic, cli/cli and dioxus). A run killed between the phases leaves its
mark and no held file; the next run trusts no record, as before.
**Unchanged:** the stored rows, row for row; module versions; C-33's
no-edit run; C-37's batches. See [C-53](changes/C-53.md).

### C-48 The MCP server keeps one graph worker

**Decided (C-48):** the MCP server runs every graph job, one at a time, in
one worker that lives between jobs and keeps an `IndexSession` (C-45).
Cancellation is cooperative: through memory shared with the worker, at the
worker's next checkpoint (every abort check of the graph command). A cancel
that finds the worker inside a language module's own call, with no
toolchain process live, terminates it at once, as before, and its session
ends. While a module's returned promise is awaited, or a toolchain process
of the job is live, the server kills the job's processes and asks the
worker to abort; a worker that answers within 30 s (by an injectable
clock) keeps running, and one that does not is terminated then. A worker idle for 10 minutes (by an
injectable clock) is ended. **Why:** an unchanged index costs 0.2 to 0.4 s
instead of 0.7 to 1.3 s, and module state kept by a session can only be
reused by a process that lives. **Trade:** a worker keeps its memory
high-water mark between jobs unless it collects: after every job it runs a
full collection and reports its live heap (77 to 132 MiB on four pins),
and a worker above 512 MiB is ended when the job finishes. **Rules out:** a wall-clock wait that decides a
result; the 30 s grace only bounds how long an unanswering worker is
given. See [C-48](changes/C-48.md).

### C-41 TypeScript type-literal members as call targets

**Decided (C-41).** Members of a type literal written in a type position
are graph symbols: the type of a module-level declaration or of a class or
interface member, nested union, intersection, array, tuple and
type-argument positions (each place in the identity, an index that shifts
when a part is inserted before it), and a named parameter's written type
when the function is a symbol. Inside a function body the same holds for a
local variable's written type and a local function's parameters, under the
body's `[local]` name path; these links are kept. A type literal's
overloads are one symbol, and a file's listing shows type-literal members
after its other symbols. Every member call (interface, type-literal, class
and object-literal members alike) links definitely only when every step
of its receiver is a kind proven to have one producer (default-deny; the
kinds are listed in the note): the chain is walked to its producers (conditionals, `??`, `||`, array elements,
`for…of` variables, array callbacks' parameters, `const` initialisers, a
`let`'s assignments in its file, object-literal properties, inferred
returns). A written step (a type annotation, a call with a written return
type, an assertion) is one arm; a generic call's arguments and a
contextually typed parameter's call must be one arm each. If the arms'
members are the checker's, its answer stands; otherwise they replace it, a
candidate set for several arms or the right single member. A receiver the
walk cannot follow is unresolved (`receiver-unverified`) for an object- or
type-literal member, as is an arm member without a symbol (`reduced-receiver`). Destructured bindings,
untyped locals and parameters, local type aliases and interfaces, and
object literals in call arguments get no symbols. **Trade:** a receiver the walk cannot follow leaves an object- or
type-literal member unresolved (an interface member keeps the checker's
answer, and so does a class member, a limit); on the 19 pins 90 of main's definite links change (1
to a candidate set where main named one of two declarations; 89 now
unresolved, objects that may escape in programs that write through an open
type; none retargeted) against 4,206 gained, a walked choice is not
narrowed beyond what assignability shows, and a member read that is not
called keeps the checker's answer. Three shapes keep the checker's
reduced answer (limits in the note): narrowing to an intersection,
`require` of a conditional `module.exports`, written types derived from
inference (`typeof x`, `(typeof list)[number]`), a class member through a
step the walk cannot follow (C-66), containers changed through a method,
and an array changed in another file. A binding, element or member that
may be written where the walk cannot account for it gives no definite
target from the walk. Iterator callbacks can write through an original
array they receive. A method that can be read or passed on can write
through a different receiver. A whole module value can expose its
exports, and assigning a callable member can expose its receiver. Without
`strictNullChecks`, `??` and `||` take both sides; logical assignments
are followed as their plain forms, and any other operator only to a
primitive. A defaulted parameter is followed only when every reference to
its function is a direct call, and an open type parameter of a generic body
never supplies a member. **Rules out:** a
definite link to one member of a union the checker reduced where the walk
enumerates the producers: interfaces (`pick ? ia : ib`) and object
literals (`[csv, tsv][1]`). Where the walk cannot follow the receiver, an
object- or type-literal member is unresolved, while an interface member
keeps the checker's answer (`[ia, ib].reduce((x, y) => y).run()` →
`IA.run`): it is one declaration whatever the producer. A class member
reached through a step the walk cannot follow also keeps the checker's
answer under C-41, which can be one of two classes of the same shape.
C-66 below changes this fallback. A binding, array element or member written where the walk
cannot account for the write gives no definite target from the walk
(review round 4, deny by default; the claimed forms are listed in the
note). A walk stops after computing 100,000 expressions or at 200
nested steps (a cached result counted at the depth it reached), both
unresolved, so the outcome never depends on the stack. See [C-41](changes/C-41.md).

### C-66 Unverified receiver walks withhold TypeScript class members

**Decided (C-66).** For a member call routed through the C-41 receiver
walk, an unverified verdict and any class-owned declaration among the
checker's selected members yield `receiver-unverified`. For example,
`byName.get(name)!.format()` can select `JsonFormatter.format` even when
the map also stores a structurally identical `YamlFormatter`. The rule
also withholds a class member if the value has one producer that the
walk cannot establish. Successful walk verdicts retain their existing
targets, and the fallback for interface declarations and the separate
library-only lookup retain their existing behavior. See
[C-66](changes/C-66.md).

### C-38A The early claim covers modules reusing their analysis; the report names the analysis path

**Decided (C-38A):** the early store claim (C-53) is made whenever any
module holds back edited files' writes, also a module reusing its
analysis, which C-53 left out. **Why:** without it a run that begins during
that analysis finds no write since its start, answers without writing, and
the first run then writes its analysis of the older text (the Go and
Rust race tests). The index report also lists, per module that reports
one (`reportsAnalysisPath`) and has files in the index, the path its
analysis took (`reused` or `full` for TypeScript); "no previous index"
comes from the store's record that a run finished completely, kept across
later runs. **Trade:** a run stopped during a reusing analysis, or taken
over, leaves its unfinished mark: a `--no-sync` query reports
`incomplete` over the previous complete rows, and the next index is a full
analysis (reviewer A, 20 Go packages with one edited: `unchanged=0
indexed=20` after an interrupted run, `unchanged=19 indexed=1` before).
**Limit:** before its claim a run is unprotected: paused after parsing a
file that is then restored, it overwrites a completed run's rows; paused
after its walk, it deletes the row of a file another run added. Both end
`incomplete` and the next index repairs them; closing the window is the
next chunk. See [C-38A](changes/C-38A.md).


### Go calls through a local func value (C-63)

**Decided (C-63, manager ruling for all three languages):** a Go call through
a local binding that provably holds exactly one func literal (declared with
it and never written, or declared without a value and written once with
one; no write the extractor cannot see; not of a named func type, whose
methods can write it) targets the enclosing function or
method, with the binding's name and declaration span in
`data.localBinding`, Rust's form. A call through a parameter, named result
or receiver stays unresolved with the reason `local`. Everything else is as
before. Go's module version is 33. **Why:** both shapes were stored
unresolved with no reason; one closure is the function's own code, and a
parameter's value comes from the caller. See [C-63](changes/C-63.md).

### A module may have its decoded inputs kept by the index session (C-55)

**Decided (C-55):** in an index session the indexer keeps the decoded
inputs of a module that opts in (`keepsInput`, Go): its analysis records,
every file's resolver projection and every symbol, as session kept state
under C-45's rules. A run re-reads only the paths the store has written
since they were read; the store records every path its `replaceFile`
calls write. `replaceFile` and `removeFile` are the only writers of
file-level facts, and inputs are assembled only for paths stored now, so
removals need no record. The session compares the completion record once,
at the run's baseline (`confirm`); the comparison C-45 also made when a run
began could change no outcome and is removed. Each input is given in the order the same read gives without a
session: records by UTF-16 code units, the resolver projection by UTF-8
bytes (SQL `ORDER BY path`), symbols by id. The module must not
change its inputs in place; the test suite freezes them, production does
not (freezing costs about two thirds of decoding). A kept value above
128 MiB (UTF-8 bytes) of stored JSON is not kept. **Why:** a Go body edit decoded every
stored record twice per run (about 3.9 s of a cli/cli body edit through
the MCP worker); kept, those reads take 0.4 s. **Trade:** the worker's
resting heap grows by the kept value (cli/cli 94 → 247 MiB, under the
512 MiB bound). **Unchanged:** without a session, every read and every
stored row as before. See [C-55](changes/C-55.md).


### Go's notes pass names symbols as the store does (C-56a)

**Decided (C-56a):** Go's analysis notes pass names each symbol by the
core's id rule (path, module, kind, identity and the ordinal among the
file's symbols with the same kind and identity, by source order), under
its own project id, instead of a draft id built from the extractor's key,
which carries a source offset. **Why:** a body edit moved every draft id
below it, so nothing the pass builds could be kept across an edit (C-56).
**Unchanged:** every stored key, id and row, the notes and the links the
pass finds, and Go's module version (unchanged, 33): the draft ids were never stored,
and a Go body edit already rewrites no other file's stored link data.
See [C-56a](changes/C-56a.md).

### Nothing stored beside a source file holds a program (C-64)

**Decided (C-64):** C-64 removes compiler references from the stored name
restorer: C-49's per-file restorer is made at module level over a copy of
the fresh names' strings (`nameRestorer`), not as a closure inside the
extraction. During analysis, a cached declaration can keep a qualified
target and its compiler symbol or declaration reachable. During
differential analysis, the retained base host can keep its program
reachable through TypeScript's `realpath` wrapper. **Why:** a long-lived
source file can retain a program and its checker through `keyNames`. Bundled library files stay live through `libCache`. The compiler host's parse cache or a later program can keep reused project files live. Each
source file has one entry, which a later registration can replace before
keys are cached. Four of the six live programs in the microsoft/TypeScript
snapshot were reachable through this path. **Unchanged:** stored rows; module versions. **Known,
not ours:** TypeScript's checker itself writes onto a shared parse a symbol
that reaches its types, and V8's allocation-site feedback for
`createProgram` holds one program. See [C-64](changes/C-64.md).

### Go's implements pass is a plain value; both index builds use stored ids (C-56b)

**Decided (C-56b):** Go's implements pass returns its decisions as a value
of symbol ids and flags (interfaces with a known, nonempty source-only
method set; type/interface pairs that remain possible; and pairs that pass
the source-only structural check, each with a pointer-receiver flag and a
signature-identity annotation of `identical`, `different` or `unknown`;
structural matches, not verified implementations; in the order made), and a separate step turns them into the run's dispatch sets
and `implements` links. The notes pass computes its symbols' ids under the
store's project id, so both builds of Go's global index name each
declaration by its stored id. Under the test suite the decisions cross
JSON before use. **Why:** C-56 can keep a value, not caches that close over
a resolver. **Unchanged:** every decision, link, note and stored row.
See [C-56b](changes/C-56b.md).

### Go lookup answers do not depend on what was looked up before (C-67)

**Decided (C-67):** Go's lookup budget counts type hops from the link that
asks, 16 for every link: steps into another declaration, not the parts of
one written expression. A cached type lookup, value type and type
structure is kept with the hops below it and reused only where they fit
the budget left; a lookup met again on its own route is a cycle, ends at
once without spending a hop, and keeps nothing on that route. A
project-written `iter.Seq` or `iter.Seq2`, including a conversion, has
unknown range types. Iterator types and returned functions from the
standard library can depend on type parameters. Their parameter-dependent
results, and fields and elements typed as parameters, can retain checkout
candidates. **Why:** a cached answer computed shallow was reused
deeper, so links depended on lookup order and on whether the implements
pass had run (C-56's reviews), and the old 12-step limit, spent inside one
expression, cut ordinary shapes short (Sol's alias, field and inferred
variables; five package-level copies; golang/tools' cursor chains).
**Rules out:** clearing the caches after the implements pass (it loses
targets main finds); a fresh budget per cached lookup that still counts
expression steps (it lost golang/tools' cursor candidates). **Changes:**
the Go module version is 34; stored links change on the Go pins as listed
in the note, with no correct target lost. See [C-67](changes/C-67.md).

### Flat Go string concatenations preserve extraction depth (C-70)

The extractor walks a flat left-associative chain with string literal right
operands iteratively. It visits operands in source order and applies the
existing 500-level guard to nested expressions. Go module 36 refreshes
stored parse results, including failures from the earlier walk. The
SeaweedFS comparison preserves existing definite target identities and
records the package host moves as recovered files become available.
[C-70](changes/C-70.md)

### An index session keeps Go's implements decisions (C-56)

**Decided (C-56):** Go's implements decisions (C-56b's value) are kept in
the index session under C-45's rules. The key is a digest of the resolver
mode, the Go module version, every context file's path and contents, and
the complete Go file inventory by path and parse state, with each file's
package, import, build and test facts, every declaration in source order
(ordinary functions included, with ids and data), its embeds in order and
its toolchain status, and the directory-presence facts derived from every
file supplied to the resolver, non-Go files included. Each build (the
notes pass, given only Go files, and the resolution, given every file)
keeps its own value, and the resolver that ignores lossy packages its own
in each; the session's bound is eight values per module (was four). A different
key returns nothing and the decisions are made again; a value naming an id
the build does not have is not used. Under the test suite, and with
`PYMTHEG_CHECK_KEPT=1`, a reused value is made again and must be
identical, or the run fails. C-67 makes link resolution independent of
whether the implements pass ran before it. Cached lookups can be reused
where their recorded height fits the remaining hop budget. The Go module
version is 35.
**Why:** the implements pass weighs about
0.65 s per build on a cli/cli body edit, and a body edit that changes no
declaration cannot change its decisions. **Rules out:** a key of file
surfaces alone (review: it missed a function under another build
constraint, a function and an alias swapping order, a failed file moving,
and the resolver mode); running the pass anyway or replaying its lookups;
answering each memoised lookup from a fresh depth budget (it changed 91
stored links on the pins, 20 losing their candidates). **Unchanged:**
without a session, and on every key miss, the pass runs as before. See
[C-56](changes/C-56.md).

### C-52 Contain failed-file analysis to the declarations it cannot read

Rebuilds within a TypeScript analysis session use fresh hosts and parsed
project files. Reusing a parsed file after checker binding can accumulate
script-global declarations across rebuilds. The retry helper carries the
exception kind and message, and each project group's analysis runs in
its own call.

The failed-file walk has a base budget of 8,000,000 steps, increased by
four per dependency edge once the edges are read. Each propagated cause
set holds up to eight causes. A stack limit while reading a declaration
marks its dependence unknown and withholds links that depend on it.
A budget stop or a stack limit that prevents identifying the declaration
withholds the program's potentially resolvable links. Links that bind
failed files directly retain their named cause. A file result holding the
indexer's analysis placeholder becomes a named transient failure, reported
as an analysis error.

The value and type dependence graphs share a separate budget of 200,000
steps per query and 8,000,000 per program. The budget counts work on
interrupted queries. Only completed propagation is cached. Graph work
uses no steps from C-47's structural judgement budget, so a stopped
receiver gate can still use the judgement. If a bound prevents an
answer, the link reports `judge-budget-exhausted`. An unknown dependence
carries up to eight sorted example paths from the project's failed files.
The project shares the sample across file extractions and updates it after
a drop. Known dependence still carries its causal paths.
[C-52](changes/C-52.md)

### C-69 Deno exclusions route config-owned files; each program parses its own library files

**Decided (C-69):** a Deno config's top-level `exclude` list can move a
file to its owning TypeScript config's route. All of these must hold:

- the nearest captured Deno config excludes the file, and so does every
  named variant;
- a `tsconfig` or `jsconfig` owns the file;
- no Deno config in the file's ancestor directories binds the specifier
  through an import, an applicable scope or a derived package subpath;
- each of those configs is readable and has no unmodelled scope or
  top-level discovery filter. Deno can reject a workspace's discovery
  when its root contains an invalid exclusion, even if its member has
  a valid list;
- each enclosing Deno config excludes the file or recognizes the nearest
  config's directory as a workspace member. Membership requires a captured
  config or package manifest for a literal selection, or a final directory
  wildcard. The member must have a default Deno config. Unknown or
  overlapping workspace selections supply no proof;
- when the governing config is below the checkout root, a default Deno
  config is captured at the checkout root and satisfies the previous
  condition. Deno 2.9.8 started at a root without one, including a root
  with only a `package.json` workspace, discovers the excluded file and
  rejects its alias.

The written specifier is then resolved by the compiler. A Deno binding for
such a file is withheld as `deno-import-unverified`.

**Why:** Deno 2.9.8 applies `exclude` to file discovery, not resolution. It
still runs an excluded file with the import map. It does not type-check an
excluded file, even when named. It gives no binding for an unmapped bare
import without a `package.json`. A Deno exclusion is therefore not proof
for a mapped import, while an unmapped import has no Deno answer to
disagree with. On the pinned Effect checkout, 295,348 installed links were
`deno-import-unverified` because the root workspace config excludes
packages that have their own configs.

**Conservative limits:** an exclusion list is not used if:

- it has a negated entry;
- any entry falls outside a strict grammar: an optional leading `./`,
  single-`/` segments that are `**` or ASCII names with `*` and `?`, and
  one optional trailing `/`. The grammar was audited against Deno 2.9.8.
  It covers `**` inside a segment and `https://`, which make Deno reject
  the whole configuration. It also covers spaces, escapes, brackets,
  empty segments and `.` or `..`, which Deno reads in ways not modelled
  here. One such entry disables the whole list, whatever the other entries
  say;
- the config also has a top-level `include`;
- it is not an array of strings.

Wildcards match code points. A leading wildcard never matches a dot name,
and `**` never enters a dot directory, as in Deno. Where Deno's final bare
`*` or `**` reaches dot names, the graph does not. Each of these limits can
only leave a file on Deno's route. A workspace member's exclusion
still needs the root's map to leave the name unbound, because Deno runs
the excluded file with it. Root discovery can ignore a non-member's
local filter. Files without proof of exclusion keep Deno's route.
On Effect, that leaves 133,792 links in `packages/effect` that need
Deno's `package.json` fallback.

**Program lifetime:** `openSession` clears the cached library files and
the module's last asked node before it builds each program, not only when
the analysis returns (C-40). The cached library files carry the last
checker's facts. A later project with other compiler options does not
overwrite them. On Effect, the 3.9 GiB tests program stayed alive into the
inferred project and exhausted the default heap. Each change was measured
alone on Effect. With only the library release, Effect finished; with only
the last-node clearing, it exhausted the heap. A small fixture is held
through the last node instead.

**Trade:** each program parses its library files again. Effect's installed
cold index took 1,058 s, against 456 s on base, mostly because the
newly resolved packages are checked against real types. Its peak RSS was
4.24 GiB.

**Unchanged:** link answers. The default-heap graph equals one built with a
16 GB heap without the lifetime change. **Known margin:** Effect's tests
program still peaks at 3,979 MiB live against the worker's 4,288 MiB
limit. See [C-69](changes/C-69.md).

### C-82 Deno package self-imports

For a Deno-governed import, a readable nearest package manifest can
prove its own name's module through the selected string export. The
export must name an exact captured TypeScript source. Applicable
import-map entries and C-69's TypeScript ownership rule retain
precedence. An unmodelled scope, invalid discovery filter, conditional
export, blocked export or missing file leaves the answer open. Other
workspace packages require their own evidence of the runtime's package
link. A captured Deno export with the same package name, or an applicable
local link with unverified providers, also leaves the answer open. Deno
2.9.8 reads the deprecated `patch` as `links`, so a non-empty or malformed
value of either key counts as a local link. [C-82](changes/C-82.md)

### C-99 Deno workspace providers

Installed analysis can use the nearest physically verified package entry
as the manual Deno provider. The checkout-root default config must set
`nodeModulesDir` to `"manual"`, and other captured Deno configs must
be readable and leave it unset. A matching captured package name and
string source export establish the module after the C-82 route checks.
Record missing paths, entry kinds and link text so that a changed
installation invalidates both positive and withheld provider answers.
[C-99](changes/C-99.md)

### C-113 Installed sweeps keep each checkout's pnpm files to itself

An installation in the installed sweep must not change the metadata of
files that another checkout has installed. With a shared pnpm store, a
second installation hard-linked the same store files, changed their
`ctime` and link count in the first checkout, and could leave that
checkout's warm index with stale declaration contexts. pnpm before 12 now
copies packages from the shared store. Native pnpm 12.0.0 rejects the
copy flag and hard-links when the copy setting comes from its environment
or a project `.npmrc`. Corepack pnpm 12.25.1 accepts the flag and copies
packages. The sweep uses a separate store per installation directory on
both pnpm 12 routes so they follow the same policy.

Copies and separate stores use more disk and install time than
shared hard links. The evidence records the measured costs.
[C-113](../evidence/c-113/README.md)

### C-116 Deferred dynamic import bindings

A written `import.defer(...)` uses the dynamic import route for module
resolution, failed-file dependency tracking and the incremental source
surface. The compiler provides the type of the full import expression.
Generic callee and signature probes stop at the deferred import syntax,
where the pinned compiler can throw. The receiver walk treats that call
producer as unknown and retains existing conservative target rules.

### Manual Deno installed declarations

An unmapped bare ESM package name may use installed declarations under a
captured root Deno configuration with `nodeModulesDir: "manual"`. Apply
the existing checks on all captured configuration choices, import maps,
workspace package names and local links. Require a verified installed
provider with the same package name. Its default ESM import export must
identify explicit declaration and runtime files. Verify the runtime path
inside the provider and require the TypeScript compiler to select the
same declaration. Record those installed probes and reads for freshness.
Alternate conditions and unresolved configuration choices leave the
fallback unavailable. Installed declarations supply library targets under
the existing ownership and scoring rules.

### Rust glob imports under incompatible cfg conditions

The Rust resolver skips a glob before resolving its module path when the
existing cfg solver proves that the lookup's conditions and the glob's
effective import conditions cannot hold together. The lookup conditions
already include the relevant module placement and are part of the lookup
cache key. Feasible and unknown combinations continue through the ordinary
glob lookup. Rust module 60 refreshes existing graphs for this decision.
[Compiler and graph controls](../evidence/c-114/general-glob-method.md)

### Detached calls to TypeScript and JavaScript members

For a call written as `(0, receiver.member)(...)`, the compiler's
right-hand member lookup supplies the candidate declarations. Apply
the ordinary member-resolution gates. Use the actual call expression
for overload selection and keep the full callee span in the graph.
The zero literal introduces no receiver effects. Other comma callee
forms continue through the generic expression lookup.

### Direct calls of TypeScript and JavaScript function literals

A function or arrow literal used directly as a callee has a function symbol.
The literal's written body owns its links. Grouping and type annotations
around the callee preserve its runtime identity. Calls through values
returned by a call still require independent evidence of the selected
function.

### Rust 1.99.0 standard-library implementation evidence

Rust 1.99.0 can supply the same three implementation-body identities as
Rust 1.98.1. Each compiler and analyzer pair has its own declaring-source
hashes. The join still requires the exact recorded descriptor and applies
the existing expansion and target checks.

### Calls of functions returned by a constant factory

A constant synchronous arrow or non-generator function expression can give
its returned literal a symbol. Its body is either the literal itself or a
block containing one return of that literal. Calling the result can target
the literal when the checker identifies that single factory through a direct
binding or module namespace. Conditional returns and mutable factory
bindings leave the result open.

### Explicit reuse of a completed trusted Rust index

An unchanged explicit index can reuse a completed `used` Rust graph when
Rust is the only enabled toolchain. The completion records a digest of the
compiler cache metadata and SCIP bytes it used. The command verifies that
pair and recomputes the route key against current inputs, then reads the
completion again. Missing cache evidence and stale or partial routes follow
the ordinary explicit indexing path. A verified reuse returns the stored
counts without analysing or resolving files.

### Cargo per-unit build artifacts

The trusted Rust route checks both Cargo artifact layouts. In a per-unit
directory the completed script's fingerprint and stdout prove it ran. A
proc-macro library must have its unit's filename hash and matching library
fingerprint. Read `rerun-if-changed` declarations from the same completed
scripts for cache freshness. A missing artifact still leaves the route
partial.

### Cargo success fingerprints and unit identity

A Cargo fingerprint file proves success only when it holds a 16-digit
hexadecimal hash and its JSON can be read. Before rebuilding a stale unit,
Cargo empties that hash but leaves the old stdout, `output` and library in
place. So after a failed rebuild, the file exists but proves nothing. The
legacy layout uses the same check, under `.fingerprint/<package>-<hash>`.

Each expected build script and proc macro needs its own proof, matched by
Cargo identity rather than by counting names. A proc-macro unit must sit
under its own package (per-unit folder or legacy fingerprint folder) and
hold the crate's library. Its success fingerprint must be valid, and the
root rustc compiled must be that package's crate root. A build-script run
must have valid success evidence. Its fingerprint must name, as a
little-endian 64-bit dependency hash, a successfully compiled script of the
same package and target name whose compiled root is that package's
build script. So the
following cannot stand in for the expected unit:

- another package's macro with the same crate name;
- another version of the same package;
- extra copies of one version;
- a unit that only reads the root, for example with `include_str!`.

One unit proves at most one expected identity. Two versions of a package
can name the same root file, or roots that are symlinks to one file. Then
a unit matching both proves neither, even when both versions built,
because nothing in the target directory tells their units apart. The
route stays partial: no upgrades and no cache.

The build script's artifact names follow the Cargo target name. For
example, `build/main.rs` produces a `build-script-main` target and a
`build_script_main` dependency in the run fingerprint. Match that dependency
to the compiled script's success hash, and prove its target name and source
root against Cargo metadata. Real Cargo coverage exercises the custom name
through a successful build, a failed rebuild with old output and recovery.

The compiled root is the first file in rustc's dep-info. The evidence:

- rustc 1.98.1's `write_out_deps` writes the source map's real, local
  files in load order. The crate root loads first.
- Real Cargo 1.98.1 (legacy) and 1.100.1 (per-unit) output puts the root
  first for:
  - workspace-relative members and excluded path packages;
  - external path packages and registry crates;
  - build scripts.

Modules, `#[path]` files, `include_str!` files (another version's root
appears unnormalised) and generated files come later. They are only
inputs and prove nothing.

The dep-info is read as Cargo's own `parse_rustc_dep_info` reads it:

- the first rule line, skipping `# env-dep:` comments;
- split on whitespace;
- a token ending in a backslash joins the next one with a space.

rustc escapes only spaces, so `a\b/lib.rs` keeps its backslash on Linux.

Root-first ordering is verified for those two toolchains. The route runs
whichever toolchain the user's `rustc` names, and relies on that toolchain
keeping rustc's order. If a toolchain wrote another file first, units would
fail to prove and the route would report partial. The one exception: that
first file being another expected root of the same package.

Missing, unreadable or unlinked evidence leaves the route partial. The
`rerun-if-changed` scan still reads every script stdout present, so cache
freshness keeps at least the inputs it had. Route versions `c43-11` (unit
identity), `c43-12` (compiled roots) and `c43-13` (one identity per unit)
each stop reuse of caches proved by the weaker check before them.

### Rust slice methods on an explicit reference

A receiver proved to be a reference to a written slice of a simple type
can name an inherent method in `core::slice`. Apply the existing first
receiver probe and minimum Rust release checks. Arrays, repeated reference
levels and methods requiring a different receiver form need separate proof.

### TypeScript compiler-test baseline sections

A compiler-test baseline can contain original inputs and emitted outputs in
one physical file. When standalone syntax fails and harness delimiters or
filename directives identify the source sections, recover each section with
the compiler in its own program. Embedded configuration, other inputs and
declarations are unavailable in that program. Names and ranges in recovered
sections have separate symbol identities and refer to the original physical
file. Preserve syntax diagnostics for sections that cannot be analysed.
Ordinary analysis continues to treat the standalone transcript as invalid
as a dependency, including when a section could be recovered for inspection.
Filename directives can follow line comments and blank lines. Source code
before the first directive prevents this recovery.
Command-line baselines have a different format. Recover source entries in
the initial workspace snapshot before the command, exit status and output
markers. A virtual symlink or later output cannot supply a declaration.

### UTF-16 TypeScript and JavaScript sources

The TypeScript module accepts either UTF-16 byte order when the captured
source starts with its byte-order mark. The command inventory and indexer
validate the same encoding without changing the original-byte hash. Keep
the mark in the stored text so graph spans use the original UTF-16 code
units. Invalid sequences remain capture errors. Context files use UTF-8.

### TypeScript warm-up and dependence-walk instantiation bound

Two phases of TypeScript analysis ask the checker questions that no link
depends on directly: the warm-up, which computes declaration types in
source order before extraction, and the walk that finds which links depend
on failed files (C-52). The type allocator checks the compiler's counter
and stops a call in either phase once it observes more than 400,000 type
instantiations. A stop can
leave TypeScript's internal instantiation state partly updated, so the
module discards that checker. Warm-up retries with the stopped file
skipped. The failed-file walk restarts with a fresh checker and remembers
the stopped traversal phase and source node. Extraction preserves that
location when it propagates the stop to the session. When that site is visited
again, the walk handles its dependence as unknown before asking the
checker. Bindings in the same destructuring pattern share the query for
the pattern's type and reuse that stop. They also share a stop while
reading references in their common initializer. Each property lookup
retains its own stop site. The walk reads a type's call or construct
signatures and a pattern's property through the checker
(`getSignaturesOfType`, `getPropertyOfType`), never through the type
object: a type's own methods call the compiler's checker directly, outside
the bound, and resolving a large mapped type's members there took 1,728,071
instantiations in one unbounded lookup. A repeated stop, a stop without a recorded
node, or exhaustion of
the compiler retry budget leaves the whole walk unknown on a fresh
checker. Extraction lookups are unbounded. The count depends on the snapshot and
the order of queries, not on machine speed or heap size. The bound is
enforced at type creation through the compiler's object allocator; the
installed TypeScript package is unchanged and the default heap is kept.

On Babel's installed checkout, warm-up queries through NodePath's
overloaded `get` and walk queries in the class-features helper took the
checker out of the default heap; with the bound the index completes.
**Trade:** a bound on every checker call was measured and rejected:
Drizzle and Material UI have extraction lookups of 254,160 and 558,205
instantiations, and a 250,000 bound withdrew 10 and 1 of their definite
links. A 250,000 walk bound withdrew 1,494 Vitest links whose walk query
needs 311,879; 1,000,000 on every call exhausted Babel's heap.
**Rules out:** raising the heap, shipping a modified compiler, and
heap-size triggers, which depend on garbage-collection timing.

### Rust `use` heads that name a dependency crate

In edition 2018 and later, the first segment of a lexical `use` path is
taken from the extern prelude, without reading module globs, when it names
exactly one proven dependency crate, or a standard crate such as `std` that
the library lookup proves available. rustc rejects a glob that supplies a
different item for that segment during import resolution (E0659), and a
glob reexport of the same crate resolves alike. Expression and type paths
keep the glob lookup, because rustc lets a glob shadow the crate there.
Edition 2015, `#![no_implicit_prelude]`, a dependency edge not proven
under the lookup's conditions and other namespaces keep the previous
lookup. E0659 covers only globs that can be read, so a crate with a file
that failed to parse, in itself or in a checkout crate it depends on, also
keeps the full glob lookup, which reports the failed file. Rust module
69 refreshes existing graphs for this decision.
[Compiler controls](../evidence/rust-use-head-extern-prelude/README.md)

### C-117 A directory build's identity covers its graph runtime inputs

The sweep's `--local-build DIRECTORY` digest names the build that produced
a result. It hashed `package.json`, the lockfile, `dist/` and `grammars/`.
Go analysis also reads two shipped files outside `dist/`, the toolchain
helper and the standard-library table, so a directory without them passed
the expected digest and the trusted Go run then failed on a missing file.
The digest now carries the scheme `graph-runtime-v2` and hashes both Go
files. A directory or an installed tarball that lacks the CLI entry, a
grammar or a Go file fails by name before any repository runs. Every
digested or required path must resolve inside the real build directory, so
a link to another checkout cannot supply the Go files. Both build forms
reject links at or below `dist/` because Node resolves imports and
`import.meta.url` from the module's real location. Directory provenance
records the scheme. Earlier directory digests keep their narrower meaning
and are not upgraded. Studio assets and docs are outside the graph
boundary. A checkout's node_modules is pinned by its lockfile when one is
present. An unpacked package directory has no lockfile and does not need
one.
[C-117](../evidence/c-117/README.md)

### Rust dependency source is an index input keyed by its lock entry

A registry package that Cargo.lock pins by version and checksum has fixed
source, so facts about it are read from that source instead of named
lists. It is read from Cargo's registry checkout under `CARGO_HOME`, only
when the cached `.crate` archive there has the lock's checksum; for a given
lock entry the text never changes, so nothing is watched, and a lock change
re-analyses as before. Vendored packages are checkout source already. Source
that is not present locally is withheld exactly as before; `pymtheg doctor`
says when `cargo fetch` would make it available, and nothing is fetched
automatically. Library
links decided from it name the lock entry's package and version. Git
dependencies are not read yet. Rust module 74; reading
exported `macro_rules!` bodies is module 75, and re-exports and item
kinds module 76.

A workspace without Cargo.lock gets its versions the way Cargo picks them
offline: `cargo generate-lockfile --offline` on a temporary copy of the
manifests (a cargo on PATH outside the checkout), or else the highest cached
version meeting each requirement and its features. It is asked again on every
run, nothing of it is kept, and the checkout is never written. It selects
the source to read only; links name the package but no version. Rust module 83.

Missing packages are now fetched (Rust module 84). A committed lock gets
`cargo fetch --locked`. Without one, if the offline resolve fails, plain
`cargo fetch` resolves and downloads. Both run on the temporary copy, with
Cargo's own offline setting in force. A failed fetch shows as a
`dependency-fetch-failed` warning in the index result and as a
`pymtheg doctor` finding, and the index continues with what is cached.

A failed fetch is retried by the next `graph index` even when nothing
else changed (Rust module 85). It is recorded as a dependency input the
next index run analyses again, while queries still treat the stored graph
as current.

### Work budgets use stated result sizes and zero for unnamed metrics

An op's `ensures result.count <= E` (also `<`, `==`, the mirrored forms and
`result.field.count`) bounds the size of the value a flow binds with
`call op(...) as x`, with the op's parameters replaced by the call's
arguments, so a later `for` over `x` or `x.field` has a bounded count. The
postcondition is recorded as an assumption. An op that states at least one
`cost` has stated its cost profile: every metric it does not name is 0 for
it, also recorded as an assumption. An op with no `cost` line at all stays
unknown in every metric. A `Result<List<T>, E>` cannot state its Ok size yet.


### Protocol operations with parameters
A linked protocol operation may take plain and borrowed parameters. The
submit event stays parameterless: arguments do not change the machine, so the
machine still over-approximates every request. Outcome guards and values read
the machine state plus the call's arguments, so a handler can return what it
was given. Bounds and preconditions are checked at the call as for any
operation. `take` parameters (which need settlement on each response) and
resource-valued results stay unsupported with a located behaviour finding.

### Idiomatic Go and Rust contract signatures

Generated Go and Rust contracts follow each language's usual form, so that
code written the usual way can satisfy them. In Go, a callable's own
`Result<T, E>` returns `(T, error)`, or `error` when T is Unit. Its error
types get an `Error()` method, and the error type is named in a comment.
`Result` nested inside other types keeps the generic `Result[S, E]`. A
callable with a `remote.` or `io.` effect (the same rule that makes
TypeScript return a Promise) takes `ctx context.Context` first in Go and is
`async` in Rust. A Nat parameter with a stated `bound` uses the smallest
native type that holds the bound (Rust `u64`; Go `int` up to 2^31-1, then
`int64`, then `uint64`). Unbounded Nat and Int stay arbitrary-precision.

### Parameterised machines
A machine can take fixed Nat size parameters and hold indexed state
(`busy[workers]`). Events and invariants take index binders (`w in workers`),
like a flow's cardinality loop, and guards can use bounded `all`/`any`.
Checking expands the machine into the ordinary scalar machine: one variable
per element, one event per binding (`start(1)`), and each binder invariant as
the conjunction over its bindings. Engines, replay and traces are unchanged.
Parameters are fixed per check rather than ranged, so the state space stays
the one the author wrote. Indices must be fixed by binders and parameters; a
state-dependent index is reported unsupported rather than expanded into case
splits. Expansion is capped at 4,096 states, event instances and invariant
terms, and a larger machine is reported unsupported with its size.


### History archives carry design data
A history archive (v4) carries plan versions with their entries, code links
and the recorded changes of both, as stored rows, beside the checkpoints.
Import adds what the project lacks. Where both sides hold the same version,
link or record identity differently, recorded change IDs decide: the side
holding changes to it that the other lacks is newer and wins; when both sides
changed it, or neither history explains the difference, the whole import is
refused and nothing changes. Nothing is dropped or overwritten silently.
v1–v3 archives import as before, with no design data.

### Machine composition
A machine reads or assigns another machine's state as `M.s` (and `M.s[i]`
for indexed state). Checking a machine composes it with every machine it
reaches by such references: one merged machine whose events interleave, with
the other machines' members renamed `M.s`, `M.e` and `M.rule`; an assignment
to `M.s` happens in the same atomic step as the event. All composed rules are
checked. This is shared-variable interleaving, the smallest form that covers
a pool and its queue or a client and a server; there are no channels or
synchronised event names. A machine that only serves as a part needs no rules
of its own; the composed machine still needs one.

### Mutable borrow: `borrow mut`

A `borrow mut` parameter or argument lends a resource for one call. The
callee may change the resource's data (a `state.R` effect) but not its
lifecycle state, and it cannot transfer or settle it, as with a Rust
`&mut` whose typestate is fixed. A read `borrow` passed to an operation that
has a `state.R` effect and no `take`/`borrow mut` parameter of `R` is O005.
A read-borrowed parameter cannot be lent mutably, and a resource passed by
`take` or `borrow mut` cannot appear twice in one call (O005). Scaffolds
emit `&mut T` for Rust and `*T` for Go.

### Owned resources in loops: entry-state fixpoint

`for` and `retry` bodies may now change, lend or transfer resources owned
outside the loop (O008 is no longer reported). The ownership analysis walks
the body from the join of the loop entry and every state earlier iterations
leave, until that join stops growing; the lifecycle state sets and transfer
flags are finite, so it always stops. Findings come from the final walk, so
a transfer, illegal transition or wrong state in a later iteration is a
counterexample. A literal positive count leaves the loop only from an
iteration's end state; any other count may also skip the body.

### Scaffolds keep flow bodies and machines

The contract document now carries each flow and rule body, plus each
self-contained machine, in lowered form (`src/contracts/body.ts`). Every
name in it is already classified from the typed IR as a local, variant,
callable or machine state, so emitters make no semantic choices. TypeScript
stubs emit these bodies as real control flow: `switch` on the outcome tag,
loops, `retry` as a bounded loop that repeats while the last call's outcome
is the named tag, and `await` for suspending calls. Ownership steps become
comments, and `on cancel` cleanup becomes a commented block. Abstract ops
stay stubs, and the `fail-fast`/`empty` policy applies only to them. A
machine becomes a state record plus initial, enabled, step and invariant
functions. Composed machines and bodies a target cannot express are left
out with a reason comment. Bodies are implementation, not contract, so they
do not count as contract drift. Go follows the same rules in its own
shapes. A Result call splits into `value, err`, and a match on it becomes
`if err == nil` plus a type switch on the error variants, whose default
panics. Integers are `*big.Int`: a bounded parameter is converted to big
when read and back when passed on. Machines use plain `int` state. Rust
bodies follow.

### Owned collections: `take`/`borrow` `List<R>` parameters

A parameter of type `List<R>`, where `R` is a resource, may be passed by
`take`, `borrow` or `borrow mut`. Every element starts in `R`'s initial state.
An owned list is settled by a `for x in list` loop whose body settles `x` on
every path; the loop consumes the list. Returning before that loop, or from
inside it, leaves the remaining elements unsettled (O004). A cancellation
handler settles them with its own loop over the list, which also covers an
element an interrupted iteration left in another state. The list can be
transferred whole with `take`. List literals of resources, nested containers,
aliases and resource lists in results stay O007. Behaviour checks enumerate
every length up to the list's `bound`, each element a fresh resource.

### Design data is committed text under `.pymtheg/design/`
The design a team shares is the text in `.pymtheg/design/`, committed with
the code: the head documents, one file per planning record (with a plan
order file Git merges as a union), one file per plan version (one entry per
line), one per code link and one per recorded change. Edits to different
records, versions or links touch different files, so Git merges them. The
planning database is a local copy. Every design write (CLI, MCP, Studio)
writes the changed files before it answers and records the digest it wrote;
a folder that no longer has that digest was changed outside Pymtheg and is
never overwritten. Checkpoint history stays local: Git keeps the history of
the text. Rebuilding the database from the text (clone, pull, branch
switch) and reporting merge conflicts in it follow.

### Enum and record machine state
A machine state may be an enum (variants without data) or a flat record of
Bool, Int, Nat and enum fields. Checking keeps an enum as its variant name,
with the variants as its domain, and splits a record into one variable per
field (`r.a`); numeric fields take the state's single `in` range, so the state
space stays explicit. Whole-record assignment takes a record literal; record
equality and nested records are not supported. Lists stay out of machine
state: indexed state is the bounded form. A protocol machine with enum or
record state is reported unsupported for flows, because flow values hold
variants as tagged values.

### Eventually rules and fair events
A machine states liveness as `eventually name [binders] [after p] = q;`:
always, p leads to q (without `after`, q from the initial state). Fairness is
explicit: `verify` assumes only progress (while some event is enabled, one
happens; a state with none stays as it is) plus weak fairness for events
written `fair event`. Fairness is opt-in because a fair failure or timeout
event would force the failure to happen and make a rule pass for the wrong
reason. The rule is decided on the complete reachable graph: within the
states where q is false and that a p-state reaches, a stopping state, or a
strongly connected component that is fair to every fair event, is a
counterexample, replayed against the source as a run or a loop. A trigger that
no reachable state satisfies is reported as never exercised, not passed; an
incomplete search and `simulate` leave the rule unresolved. Strong fairness is
not offered yet.

### Transparent type aliases

`type Id = String;` and `type Bytes = List<Nat>;` declare aliases, as `type`
does in TypeScript, Rust and Go: a use has exactly the target type, so `Id`
and `String` are interchangeable and contracts expand the alias. The parser
treats a right-hand side as an alias when it is a built-in type or has type
arguments. A bare user name (`type A = B;`) stays a one-variant union so
existing designs keep their meaning; a warning says so when `B` is also a
declared type. A self-referring alias is a `T001` error.
**Rules out:** nominal newtypes (a later construct if designs need them).

### Generic types; records instead of tuples

A record or union may take type parameters, `type Page<T> = { items:
List<T>, next: Nat };`, as in TypeScript, Rust and Go. Every use gives all
arguments (`Page<Nat>`); field and payload types are the declared ones with
the arguments substituted, in one shared helper that checking, behaviour and
Studio all use. A record value takes its arguments from the expected type or
from its field values in source order, and an argument that cannot be
inferred is a `T001` error. Scaffolds emit `Page<T>`, `Page[T any]` and
`Page<T>`; Studio interface editing reports generic types as source-only.
Operations and flows are not generic yet.

Tuples are not added: a record says what each position means, the scaffolds
already emit records, and `(A, B)` in a type now gives a located error that
suggests the record.
**Rules out:** positional tuple values and generic operations (later, if designs need them).
### Interfaces and implementations

`interface I { op m(...) -> T ...; }` declares required operations with their
full contracts. `impl I for T { ... }` provides them for a declared record or
union type; each member is an op named `T.m`. An implementation must provide
exactly the interface's operations (T008) with the same inputs, modes and
result, effects within the interface's, and each stated interface cost as an
upper bound (exact stays exact); requires, ensures, settles, bounds and
protocols are the interface's alone (T009). A value of an implementing type is
accepted where `I` is expected. `call recv.m(args)` on an `I`-typed local
targets the interface member, so every analysis uses the interface contract,
which holds for any implementation, including ones added later; on a value of
an implementing type it calls `T.m`. Behaviour checks treat an `I` value as
one opaque value, since flows reach it only through those contracts.
Scaffolds omit interfaces, implementations and signatures that use them with
an explicit unresolved omission until their emission is built.


### Machine time: clocks, timers and durations
Time in a machine is discrete: `clock <step>` fixes the step, and durations
(`30min`) are counted in whole steps; one that is not a whole number of steps
is refused, not rounded. An implicit `tick` event advances every `timer` by
one step at once and is fair, so time never stops for ever; `clock ... when g`
lets time pass only while g holds, which is how a design says an event
happens before a deadline. A timer `upto B` has the values 0..B plus one for
"more than B", where it stays, so it is exact only against durations up to
B: other uses are refused. Events take no time. Each timer multiplies the
state space by its bound in steps, so a state-budget result names the clock
step and timer bounds as the levers. Duration stays machine-only until flows
and scaffolds give it a meaning.

