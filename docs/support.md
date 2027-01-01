# What Pymtheg supports

This page says what works, what does not, and the limits. The
[grammar](grammar.md) defines the accepted `.pym` syntax. The
[Studio guide](studio.md), [MCP reference](mcp.md) and
[code guide](code-guide.md) show how to use each part.

Pymtheg needs Node 24.15+, 25.7+ or 26+; earlier 24 and 25 releases print an
ExperimentalWarning when Node's SQLite loads.

## Design checking

`check` runs local analysis only. Each requested analysis completes, fails or
stays incomplete; there is no overall "verified" badge. `check` starts no other
program.

| Construct                                                            | Parsing/typing                               | Local analysis                                                                                                                  | Behaviour                                                                                                                    |
| -------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Bool, mathematical Int/Nat, String, Unit                             | implemented                                  | implemented                                                                                                                     | flows: explicit finite domains; machines: Bool/Int/Nat                                                                       |
| Nominal records, tagged unions/payloads, List<T>, Result<T,E>        | implemented                                  | field/tag/signature/outcome checks                                                                                              | finite flow values supported; explicit lists/scalar domains required                                                         |
| Imports, duplicate/ambiguous names, cycles                           | implemented; cycles diagnosed unsupported    | deterministic single parse/file                                                                                                 | selected explicit machine only                                                                                               |
| Pure typed rules/calls                                               | implemented; rule recursion rejected         | exact alpha copies, effects, explicit cost overhead                                                                             | flow evaluation with pre/postconditions; machines exclude user-defined rule calls                                            |
| Abstract op signatures/effects/cost/settles/stable                   | implemented                                  | contracts are visible assumptions                                                                                               | finite contract results or linked explicit provider protocol                                                                 |
| Structured flow call/let/if/match/return/propagate/assert            | implemented                                  | types, effects, costs, ownership                                                                                                | finite source graph; built-in search/sampler; replay                                                                         |
| Cardinality and List iteration, bounded retry                        | implemented                                  | work upper bounds; ownership by loop fixpoint                                                                                   | bounded loops/retry execute; initial attempt included                                                                        |
| Single-owner resources/take/read and mutable borrow                  | implemented                                  | states, moves, local exits, explicit cancellation                                                                               | creation, transfer, terminal exits, cancellation                                                                             |
| Interfaces, impls and `call recv.m()` dispatch                       | implemented                                  | conformance (T008/T009); calls use the interface contract                                                                       | opaque interface value; TS/Go/Rust scaffolds emit dispatch and conversions; nested ones stay stubs                           |
| Fresh direct/Result resource return                                  | implemented via creates result               | per-outcome ownership through match                                                                                             | supported; owned List<R> parameters and created List<R> results settled per element; shared mutation unsupported             |
| Unknown expression/statement                                         | legal, dependencies retained                 | affected results incomplete; independent claims usable                                                                          | affected entry incomplete                                                                                                    |
| Scalar conjunctive entry constraints                                 | implemented                                  | integer interval/Bool witness or contradiction; a value compared with another (`n <= c.max`) solved exactly                     | machine initial state explicit                                                                                               |
| Other entry conditions                                               | partly implemented                           | a few values are tried, and one that fits is proof; that none fits is never said                                                | evaluated on the chosen inputs                              |
| Call preconditions                                                   | implemented                                  | branch-sensitive scalar/affine facts; supported abstract returns carry assumptions to consumers; other calls retain obligations | evaluated in finite flow execution                                                                                           |
| Concrete postconditions                                              | parsed/typed                                 | scalar/affine fragment; unsupported reasoning stays pending                                                                     | evaluated on finite flow returns                                                                                             |
| Explicit finite machine/event/invariant                              | implemented                                  | type checks; initial domain preflight                                                                                           | built-in exhaustive search and seeded sampler (CLI, Studio, MCP)                                                             |
| Machine recursion/parallel calls/records/strings                     | outside behavioural expression subset        | local supported constructs remain usable                                                                                        | preflight rejects                                                                                                            |
| Near-duplicate rule suggestions                                      | deferred                                     | exact copies only                                                                                                               | not applicable                                                                                                               |
| Latency/peak live memory                                             | reserved metric names rejected               | no additive-work pretence                                                                                                       | unsupported                                                                                                                  |
| Machine `eventually` rules, `fair event`                             | implemented                                  | type checks                                                                                                                     | complete reachable graph under progress and weak fairness for `fair event`s; a never-reached trigger is reported, not passed |
| SMT/proof, strong fairness, code extraction/conformance, LSP, caches | deferred                                     | no claims                                                                                                                       | no claims                                                                                                                    |
| Agent-facing MCP                                                     | implemented local stdio                      | same worker, root-confined reads, paged explanations/evidence                                                                   | built-in search (verify) and sampler (simulate), source-mapped trace steps                                                   |
| Code graph and requirement links (Go, Rust, TypeScript/JavaScript)   | `pymtheg graph`, `pymtheg link`; MCP tools   | definite, candidate and unresolved links; source-only unless a toolchain route is on                                            | not applicable; links record reviewed intent, never proof                                                                    |
| TypeScript / Rust / Go scaffolds                                     | one normalized contract document from the IR | fail-fast stubs by default; optional empty bodies; arbitrary precision, explicit dependencies/omissions                         | no runtime implementation or conformance claim                                                                               |
| Language emitter plugins                                             | registered local module; versioned API       | bounded process, validated output/identities; JavaScript example                                                                | trusted executable code; registered launch targets work in CLI/MCP/GUI; no automatic discovery                               |
| Local Studio                                                         | implemented                                  | real compiler workers, typed scenario forms, source/durable-draft conflict saves                                                | built-in search (verify) and sampler (simulate), same scopes; replay player                                                  |

### Meaning of the language

- `Result<T,E>` expands to `Ok(T)` plus the variants of the error union E.
  `match` is exhaustive over that closed domain. `propagate value;` forwards the
  whole compatible result and ends the flow, like `return value;`. It does not
  unwrap success. There is no exception mechanism.
- Cancellation is a separate declared alternative with explicit cleanup.
  `Unavailable` makes no promise about a provider's effects; model
  `OutcomeUnknown` where that is open.
- `retry A on Tag { body }` runs up to A times in total, the first attempt
  included. Tag must be a declared outcome. Link a provider protocol when
  request, effect and response must interleave.
- A loop count may be zero. `bound xs <= 200` limits the length of a list
  or the size of a set or map, including on record fields.
  `bound N <= 200` limits a Nat size parameter. If a parameter is named
  `result`, `bound result` limits that input. Otherwise it limits the
  operation's return value or its `Ok` payload. On a `Result` input or
  record field, the bound applies only to the `Ok` payload. If a generic
  caller forwards an `Ok` whose type is needed to decide the bound but
  unavailable, execution reports it as unsupported.
- Supplied flow inputs and operation outcomes must respect declared integer
  ranges, including inside records and collections. An out-of-range example
  is rejected before it can produce a counterexample. Without supplied examples,
  flows enumerate every value of a ranged `Int` or `Nat` input or operation
  outcome when at most 1,001 values remain after any declared bound.
- Scope files and project settings accept only exact integer JSON numbers
  within ±9007199254740991. Use quoted decimal strings for larger flow values.
- Costs count the described operations, not host time. `overhead` is added
  once per call. An abstract `cost` is the total; a concrete body cannot also
  declare one. `budget` constrains the inferred total only. Missing summaries
  leave a metric unknown. Only metrics the project declares are computed.
- Budget comparisons are pointwise over the same nonnegative inputs, capped at
  128 terms, degree 16, 64 work alternatives and 100,000 operations per
  analysis. An exceeded bound on an over-approximated path is an inconclusive
  finding that still fails acceptance; an unresolved budget is K006.
- Cancellation cleanup is checked at statement and completion boundaries.
  Missing cleanup for an owned resource is a pending obligation. A moved value
  is never evidence of cleanup. Concrete callee bodies are checked; abstract
  settlements are trusted. Resource-returning calls need explicit `creates`.
- Machine events are nondeterministically chosen atomic actions. Assignments
  use the old state; omitted variables keep their values; deadlock stutters.
  Integer domains come from the author. Literals and domains beyond
  ±9007199254740991 are rejected for behaviour checking. A scope JSON
  (`{"domains":{"count":"0..2"},"assumptions":[]}`) must match the source
  domains exactly and never narrows them silently.
- A numeric state leaving its declared range in a replayed trace is `B011`; an
  initial value outside it is `B012`. An unused flow-scope entry is a `B014`
  warning with an incomplete scope result.
- `check` notes as `B018` a flow that `verify` cannot check yet, such as one
  reaching an operation with external effects and no atomic assumption or
  protocol, or a statement flow execution does not run.
- Flow lowering builds at most 5,000 source states by default (`maxStates`
  1..100,000), 100,000 edges and 10,000 input combinations. Running out gives
  incomplete evidence, never a smaller passing graph. Flows make no liveness claim;
  machine `eventually` rules are decided only on a complete search.

### Findings from local analysis

- Guard facts flow past early returns and assertions; unsupported reasoning
  stays visible as pending. An assertion with no feasible continuation is
  `C008` with an unresolved feasibility result.
- List counts on record fields such as `batch.items.count` can constrain
  entry conditions, return guarantees and the inputs tried during replay.
- Call and return checks use declared bounds on lists, maps and sets,
  including record fields and local copies. Contradictory size constraints
  are reported, but a size alone cannot show enough distinct keys or elements exist.
- Contract replay samples empty maps and sets and single entries or elements.
  It can also try a required minimum of up to three using the sampled keys or elements.
  When a flow looks up two literal keys in a map input, replay can try
  different values for those keys within the same search limits.
- `C006` shows candidate call arguments for a mixed safe/unsafe range, and
  `C007` an unestablished caller rule. Neither is a confirmed counterexample.
  `C009` marks a false condition on a path that may not be reachable.
- A witness search tries at most 64 input combinations and 64,000 source steps
  per condition (1,000 per trial), varying at most eight relevant inputs. Only
  a replay that fails the exact call and condition becomes `C004` (or `C005`
  for a return guarantee), with its inputs and assumptions: one concrete
  counterexample, not proof for every input. A bounded miss stays pending.
- `V002` reports inconsistent abstract guarantees.

### Behaviour engines

| Command                                                         | Engine                                   | Result                                                                                                                                                                                                                                |
| --------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `verify FILE --entry NAME [--state-budget N]`                   | Built-in exhaustive breadth-first search | One result per invariant plus `state-domains`; a violation has a shortest, source-replayed trace; `no_counterexample (finite_model_check, complete)` with `exhaustive: true` otherwise                                                |
| `simulate FILE --entry NAME [--seed --max-steps --max-samples]` | Built-in seeded sampler                  | `no_counterexample` at best, with `exhaustive: false` in JSON (text output: `simulation, sampled, not exhaustive`), never an exhaustive pass; traces are replayed but need not be shortest; same seed and limits give the same result |
| `emit FILE --entry NAME --target json --out MODEL.json`         | none (lowering only)                     | The lowered model the engines check: machine, source mapping, bounds, assumptions and, for flows, the finite source-state graph                                                                                                       |

When names overlap, use `--entry lib.pym#main` to choose a flow or machine
in the design or its imports. The CLI resolves the path from the working directory.

The CLI, Studio and MCP all use these engines. Nothing external is run or
downloaded. `--state-budget N` (default 1,000,000 states) bounds `verify`.
Running out of it, a timeout, cancellation or a domain boundary leaves every
unviolated property inconclusive with the limit named (exit 2); violations
already replayed stand. A worker or engine error is a failure (`B104`, exit 3),
never a verdict. Options that belong to another command are rejected.

Run `control FILE --entry MACHINE --invariant NAME [--event EVENT]` on a
deliberately faulty copy, or use `--scenario NAME` in place of the file and
entry. It runs `verify` and prints a summary (`--format json` gives `status`
and the recorded `replay` when available). A complete search exits 0
(`caught`) for a source-replayed violation of that invariant alone. Exit 1
means it held (`survived`) or the requested event was absent from the recorded
shortest replay (`wrong_replay`). Use `--event start` for any instance of
that declaration or `--event 'start(0)'` for an exact replay label. Qualify
events from composed machines, for example `--event Pool.start`. Only the
recorded replay is checked. Incomplete or stale checks exit 2 (`unresolved`),
other errors including another violation exit 3 (`invalid`), and cancellation
exits 130 (`cancelled`).

Machine expressions cannot call user-defined rules. For example, if a flow
uses `rule inRange(n: Nat) -> Bool = n < 3;`, a machine can write
`invariant safe = n < 3;` directly. Keep the expected condition independent
of the update it checks. `B017` links the call to the rule definition.

For a supported machine, `check` flags invariants of the form `x == x`,
`x || !x` or `!x || x` for a single name. This informational finding
(`B020`) leaves verification results and exit codes unchanged.

After a complete machine `verify`, the `state-domains` result records
`witnessOrDerivation.eventCoverage` for each declared event. `enabledStates`
counts distinct reachable states where any instance could run.
`transitionsTaken` counts all explored instances, including self-loops.
By default, `B019` reports never-enabled events without changing the exit
code. In Studio, open Event coverage under Evidence to inspect the counts
and jump to a declaration. Sampling and incomplete searches omit this evidence.

After a complete machine `simulate`, `state-domains` records
`witnessOrDerivation.sampledEvents`. Each event's `transitionsTaken` counts
executions across all walks and bindings. Zero means unobserved in this
sample. Use `verify --cover EVENT` to check whether the event can run.

Use `verify FILE --entry MACHINE --cover EVENT` to require one declared event.
Use its qualified name for a composed machine, such as `Pool.start`. A complete
search prints a shortest path ending in any instance of that event and records
it as `shortestPath` on its coverage row. Each entry in `shortestPathRows`
gives the zero-based coverage row of the corresponding step, or `null` for
a generated operation. If the event was never enabled,
the path is `null` and its `B019` becomes an error (exit 1). An incomplete
search gives no coverage verdict. Other checks and their exit codes still apply.

Use `verify FILE --entry MACHINE --deadlock-free` to check that every
reachable state enables an event. An enabled self-loop counts. A deadlock,
even in the initial state, gives `B021` and a shortest source-replayed trace
(exit 1). A search that stops early without a witness leaves this check
unresolved. You can combine it with `--cover`. Either option supplies a
rule for the selected machine, so you can run these checks before writing
an invariant or an `eventually` rule. The machine still needs a state.

When the checked declarations include a machine, `check`'s text output ends
with `BEHAVIOUR NOT CHECKED` and `pymtheg verify` commands for up to five
machines. Add `--verbose` to list the command for every checked machine.
`check` covers types, effects and outcomes only. A `T002 Expected Nat, got Int`
caused by a subtraction explains why and suggests a fix. `n - k` with a literal
`k` stays `Nat` where a guard gives `n >= k`; `n` may be a name, a field path
(`Jobs.queued`) or an element (`pending[w]`).

To compare captured sources after moving a design, use `snapshot.sourceDigest`
in JSON reports or `sourceDigest` in MCP run summaries. It covers the Pymtheg
version, file bytes, paths relative to the files' common directory and resolved
imports. The same sources can have different run settings and results.
Studio compares the recorded source digests and, for two search runs, the
settings digests. Files, findings and work estimates still use recorded paths,
so moving a design can change which rows match.
Keep using the local snapshot ID for replay. Older reports can omit the digest.

For `verify` and `simulate`, compare the source digest together with
`scope.settingsDigest` on a behaviour result or `coverage.settingsDigest` in
MCP. It covers the resolved entry, method, scope, limits and sampling seed
when used. Object key order is ignored and array order is preserved. A refusal
before search has no settings digest. Check completion and outcomes separately.

## Project storage

Everything Pymtheg stores for a project is under `.pymtheg/`
([layout and what to commit](project-init.md#local-state-and-sharing)).
`.pymtheg/shared/` holds requirements, links, decisions, history and drafts;
`.pymtheg/rebuildable/` holds the code graph, run caches and local paths to
external import sources. Keep those paths when [rebuilding the graph](#code-graph).
Every design write also writes `.pymtheg/design/`, one file per record, plan
version, code link and change: commit it to share the design. The next
command after a clone, pull or branch switch loads a changed folder into the
database. When both changed since they last matched, changes to different
records and documents go together. One changed in both is refused, with
nothing changed, until a person keeps one of the two:
`pymtheg plan keep saved` or `plan keep files`, for all or by ID; the other
stays in the history. Two new records with the same ID can both stay:
`plan keep both` gives the one saved here the next free ID, with its links.
A file still holding Git's conflict markers is reported
by name and nothing is loaded until it is resolved. Until then Studio shows
the plan as it was last read and says so; commands and agents are refused.
A design that a later Pymtheg wrote in a form this one cannot read is refused
the same way: "This plan needs a later Pymtheg".

- **Offline handoff.** `pymtheg handoff compare BEFORE AFTER [--json]` reads
  two directories without opening a database or running project code. It lists
  added, removed and changed models selected by each folder’s source policy,
  saved scenarios by name (with defaults applied) and shared design files by
  path. JSON gives before and after hashes. A scenario’s `path` is its name.
  Exit 0 means these inputs match,
  1 means differences and 3 means an error. This does not validate a design
  or compare local databases, external attachments or verification results.
  To check a copy without the original folder, run `pymtheg handoff manifest
BEFORE handoff.jsonl`, then `pymtheg handoff check handoff.jsonl AFTER`
  on the receiving machine. Both accept `--json`. The new file contains
  paths, scenario names and hashes. Review them before sharing. The check
  detects differences but cannot authenticate the sender.
- **Plan size.** Documents share 128 MiB. Native plan pages can grow beyond
  this allowance up to 512 MiB for the whole design. Each document can
  hold 16 MiB. Import previews and MCP `design_documents` with
  `action: "put", preview: true` show the net change without saving a revision.
- **History space.** Run `pymtheg history status [--json]` to see local usage,
  limits, reusable database space and available disk space without loading
  shared changes or upgrading the store. Set `history.softBytes` and
  `history.hardBytes` in `.pymtheg/settings.json` using byte counts or
  whole sizes such as `"800 MB"` and `"1 GiB"`. The soft limit starts
  lossless compaction. Run `pymtheg history compact` to preview savings at
  any time. Add `--apply` to compress local history and keep every revision.
  Back up older stores first. The preview measures compression alone. An
  upgrade can also change which bytes count towards the limit.
  Saves over the hard limit after compaction roll back. If only a hard limit
  is set, compaction starts at 80% of it. There is no built-in hard quota.
  See [Studio](studio.md#history-space) for pruning and compatibility.
- **Graph writes.** The graph uses SQLite's write-ahead log, so readers are not
  blocked by an index, only with a SQLite that has the log-reset fix (3.51.3,
  3.53.0 or later, or 3.50.7 and 3.44.6; Node 24.15.0+, 25.9.0+ or 26 bundle
  one) on a local Linux filesystem (ext2/3/4, XFS, Btrfs, tmpfs, ZFS, F2FS,
  bcachefs, overlayfs, JFS, ReiserFS) or on APFS on macOS. Elsewhere (older
  Node, other disks and cloud drives on macOS, Windows, NFS, SMB, FUSE, 9p,
  virtiofs, WSL drive and Docker Desktop mounts) it uses the rollback journal.
  A second writer waits up to 30 seconds. An index cut
  short by a kill or power loss leaves the previous index or one that reports
  incomplete; the next sync rebuilds it.
- **Old layouts** (`.pymtheg.json`, `.pymtheg-architecture/`, `.pymtheg-studio/`
  and old top-level `.pymtheg-*.json` files) are never read, migrated or
  deleted; `init` and `doctor` name them. Symbolic-link storage folders,
  databases and SQLite sidecar files are refused.
- **History.** Records, documents and relationships get stable UUIDs; local
  IDs (`R1`, `plan:R1`) keep their meaning. Changes are recorded with author,
  machine and a sequence number; order never depends on clocks. The author
  is the name Git has for you, or "Unknown author" where the project is not
  trusted or Git has none. Versions before 0.10.0 recorded your login name:
  `pymtheg history remove-login-name [--preview]` replaces it in every change
  of this copy of the project, with `--all-copies` in all that carry it. UUIDs
  are not yet shown anywhere, and there is no move/rename resolution or merge.
- **Archives.** History archives carry named revisions, text, an unfinished
  draft, plan versions, code links and their history (format v4), up to
  64 MiB. Import adds what the project lacks and refuses, changing nothing,
  where both sides changed the same version or link. Older archive versions
  remain importable. `pymtheg history inspect FILE` checks the archive and
  shows its active checkpoint, document-set hash and counts without opening a
  project. `--json` includes active document paths and hashes. Inspection
  does not compare local files, predict merge conflicts or replay saved runs.
  `pymtheg history compare BEFORE AFTER` validates both archives and lists
  added, removed and changed active documents. It exits 0 for matching paths
  and hashes, 1 for differences and 3 on error. `--json` gives the before
  and after hashes, with `null` for a missing path. Matching documents can
  have different histories, drafts, plan versions, code links and saved runs.
- **Storage format v8.** A document over 64 KiB is stored as chunks of whole
  lines, so editing one planning record stores tens of kilobytes, not the
  whole plan (about 37 KB per edit at 10,000 records). Older stores migrate on
  their first write. Pymtheg 0.1.0 refuses a v8 store ("Unsupported
  architecture storage version") rather than writing to it.
- **Storage format v9.** A recorded change of more than 4,096 records (the
  first save of a large design) is stored in parts, so a save never holds it
  whole. Older stores migrate on their first write; earlier releases refuse a
  v9 store.
- **Storage format v11.** A revision stores the documents it changed against a
  list it shares with other revisions, so history grows with the edit and not
  with the number of documents. Older stores migrate, with all their history,
  on their first write; earlier releases refuse a v11 store. Reading an older
  store leaves it as it is.

## Document import

`init --import-docs` and `pymtheg import-architecture FILE|FOLDER --into
PROJECT` read Markdown, text, reStructuredText headings (as linkable sections)
and supported architecture JSON. `--preview --format text` shows a readable
summary. A Studio export (**Export documents and records**) imports as the
design it holds. Unknown fields stay in the original documents. Imports do not turn
prose into a checked model and do not establish correctness. Refreshes offer
per-document conflict review (keep current, use incoming, keep both); there is
no automatic semantic merge. Dotfile documents are skipped in folder imports.
A folder import keeps a file over the 16 MiB document limit, or any file
matching `--attach` (MCP `attach`) patterns, as an attachment (up to 1 GiB):
its path, size and SHA-256 are recorded in the import inventory, while its
content stays in the source folder and is never stored or parsed. Studio's
documents view lists attachments and reads them a page at a time.
`--private` (MCP `private`) keeps a folder source on this machine: its
documents, inventory and headings stay in the local planning store, which
Git ignores, and never reach `.pymtheg/design/`. `read_architecture` and
Studio's document list mark them local, and `doctor` reports them and fails if
any sit in the folder or it cannot verify the active source registry.
Studio's bundle and history exports and `design_history`
export leave them out too, naming a checkpoint that changed only them by a fixed
label; `design_history` `includePrivate` keeps them and says so (CLI:
`pymtheg history export|import FILE [--include-private]`, the same archive and
merge). A checkout that keeps `.pymtheg/design/` out of Git hands its design on
with that archive: commit FILE, and `history import FILE` in a fresh checkout
gives the same current checkpoint, record IDs, document hashes and design
files, without the private sources. The archive also carries the project's
kept verification runs, readable by their IDs after the import; a run that
read a private source's file stays on this machine unless private sources
are included. A path the
shared design also holds (a teammate's document pulled at the same path) keeps
the shared text; `doctor`, every plan, link and document write's reply
(`privateConflicts`) and a banner in Studio's design view name it as a conflict.
`--include` and `--exclude` (MCP: `include`, `exclude`) select a folder's files
with relative patterns (`*`, `**`, `?`); the source keeps them for refreshes.

Folder imports have random IDs. A checkout recognises project-relative
sources automatically. For a moved or external folder, use `--source-id ID`
once to reconnect it on this machine, or `--new-source` for a separate source.
External locations stay in the Git-ignored local store.

Older IDs still work. Run `pymtheg import-architecture --migrate-source-ids
--into PROJECT --preview`, then omit `--preview` to replace path-derived IDs
in one checkpoint. Update scripts using the returned ID pairs. Run it again
after an interruption. Earlier checkpoints, full history exports and Git
history can still contain old IDs. Share the migrated design for a clean copy.

**Architecture catalogues** are JSON objects that Pymtheg indexes. These are
the fields it reads; any other field stays in the document, unread.

- `functions`: a list. Each entry has `id`, `name` and `owner`, and may have
  `symbol`, `status`, `description`, `args` (argument name to type, in
  parameter order), `returns`, `calls` (callee IDs) and `edges`
  (`{callee, kind, bindings, order}`).
- `types`: an object keyed by type name. Each value is a type expression, or
  an object with `number`, `owner` and the type fields `type`, `fields`,
  `variants`, `items`, `element`, `key`, `value` and `target`. A type may
  also give `rustPath`, another name it is referenced by. Prose fields are
  never read as types.
- Stable IDs: a function's `symbol` and a type's `number`. Catalogues that
  share them are revisions of one catalogue.
- Other sections:
  - `publicRoutes` and `adminRoutes`: objects keyed by route name.
  - `replicatedCommands`: keyed by command name. A command invokes the
    function of its own name.
  - `profiles`: keyed by profile name.
  - `reviewFindings`: a list of entries with `id`.
  - `releaseState`.
- Links from these sections: any entry may give `callees` (functions),
  `targets` (any record) and `evaluator` (a function). A link without a
  definition of the right kind stays unresolved.

## Code graph

`pymtheg graph`, the MCP tools `code_graph` and `graph_result`, requirement
links and Studio's Code screen read one store,
`.pymtheg/rebuildable/code-graph.sqlite`. Earlier releases kept it in
`graph.sqlite` beside it: that file is not read, and is removed once the new
index has completed. Until a project's first index finishes, answers come from
each file's syntax alone and say so (`syntaxOnly`): no link has a target yet.
One index of a project runs at a time. During the first, a query answers from
that syntax; later, it waits for the index (`--no-sync` answers at once from
what is stored). A second `graph index` waits too.
An unreadable graph is refused with a rebuild message. Nothing
runs project code. Nothing runs a language toolchain unless the checkout is
trusted (see [Toolchain routes](#toolchain-routes)). The `.codegraph/` folder is
never read or written.

`pymtheg doctor` checks an existing graph's schema and project identity. It
skips a missing index or one still being created. If the graph is damaged and
`pymtheg graph index` cannot rebuild it, stop all Pymtheg processes for the
project, move `code-graph.sqlite` and any `-wal`, `-shm` and `-journal` files for it
to a backup folder, then index again. Check saved code links afterwards because
replacing the graph can change symbol references.

**What is indexed.** Go (`*.go`), Rust (`*.rs`) and TypeScript/JavaScript
(`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`). Inside a Git
work tree the index reads the files Git would list (`.gitignore`, nested
ignores, `.git/info/exclude` and the global excludes file; Git is not run),
minus `graph.exclude` patterns in `.pymtheg/settings.json`, and always skips
`.git`, `node_modules` and `.pymtheg`. A config that another config names
(`extends`, `references`) is read though Git ignores it, that file alone; what
it includes from an ignored folder is not. Every answer lists each language
module's version (`modules`); a changed version makes the next query re-index.

**Auto-sync.** While an MCP server or Studio runs, the index is kept current:
one process per project watches the tree and re-indexes the files that change.
A query reads the index as it stands and reports its `revision` and whether a
sync is `pending`. Where the tree cannot be watched (network or FUSE
filesystems, the system's watch limits), queries sync on demand and say why.
Syncs run in a process of their own that ends after 10 minutes without one,
giving its memory back; the next sync then starts it again, more slowly.
`--no-auto-sync` or `PYMTHEG_AUTO_SYNC=0` turns it off. A change to Git's
global excludes file is seen when the server restarts.

**Dependencies.** `graph index` names declared packages that are not
downloaded (`dependencies`), from Cargo.lock/Cargo.toml, go.mod and
package.json. On a terminal it asks, per language, whether to run the project's
own command (`cargo fetch`, `go mod download`, the lockfile's package manager),
download into the tool's shared cache from outside the project (Rust and Go),
or download nothing. A capital letter keeps the answer in
`.pymtheg/settings.json`. Without a terminal and no kept answer, the outside
copy is used for Rust (and Go in a trusted checkout); TypeScript downloads
nothing.

### Link outcomes

| Outcome                                      | Meaning                                                                                                                                                                   |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `resolved`                                   | The complete target set: one target, or several that are all real (build or cfg variants of one declaration, union members, overloads), which may include library targets |
| `library`                                    | One definite target outside the project: a library unit (level 1) or a symbol in it (level 2), recorded with how the source proves it                                     |
| `unresolved`                                 | No proven target; the written name is kept, with a reason in `data` when one is recorded and, where known, possible targets that are not verified                         |
| failed (`unresolved`, reason `invalid-code`) | The link depends on a file that could not be read. `data.cause` names the failed file(s). It has no target, no candidates and no would-be targets                         |

A link is definite only when the source proves it. When several targets are
possible it is a candidate set. Dynamic dispatch stays a candidate set or
unresolved. **Unreadable code is failed, and the unit is the file:** a file
with a syntax error is listed in the index report's `failed` list with its
location and contributes no symbols or links. Lookups it could change become
open, unresolved or flagged (`assumes: ["no-unseen-declarations"]`). A
content failure is cached until the file or module changes; internal errors,
crashes and resource limits are not cached: the next `graph index` (or
`code_graph index`) retries them, while queries answer from the index with
the file named as failed. An internal error
in Pymtheg is reported as such, never as invalid code.

### Go

Source-only unless the Go toolchain route is on.

- **Definite:** imports of packages the checkout provides (module, `go.work`
  module, local `replace` with a go.mod) when one module provides the package;
  package-qualified names; direct calls; conversions; members of values whose
  type the source shows, by Go's selector and promotion rules, including
  elements of slices, maps and channels, anonymous and function-local structs,
  and results of checkout functions; field, type, receiver and embedding
  references; interface calls to the interface method; `implements` when the
  method set matches by Go type identity; calls through a local that provably
  holds one func literal, including immutable local copies (kind
  `local-calls`: `callees` shows the local or parameter that is called, and no
  function has it as a caller; Rust does the same). An explicit
  func type on an unchanged local also preserves named callees and copies
  of func literals (`var copy func() = f`). Calls through unchanged local
  copies of instantiated functions (`pick := Identity[int]`) can also resolve
  to the generic declaration. Calling a function's result targets that
  function (`data.closure`) when every `return` gives a func literal of its own
  there (`stop := start(); stop()`).
- **Several targets:** a declaration in several build variants (any name may be
  a build tag) gives every variant that can build with the referencing file.
- **Library targets:** imports of outside packages (`go-std` for the standard
  library, `go` with the go.mod version for dependencies); exported names
  selected from them; builtins no declaration can shadow (`len`, `append`).
  Members of standard-library types get their declaring owner from a table of
  Go's exported API shipped with the package (no Go needed at run time); a
  member released after the module's `go` directive is not resolved.
  When a project interface embeds only standard-library interfaces, an
  inherited method with one proven owner also resolves to that owner.
- **Unresolved:** receivers whose type the source does not show; members of
  third-party types (`library-member-unproven`; the Go route can settle them);
  imports Go forbids or two modules provide (`import-destination-uncertain`);
  per-variant functions that disagree; generic method instantiation and
  type-parameter results. Every call without a target says why: also `local`
  (the callee is a parameter, result or receiver), `function-value` (any other
  value of a func type), `type-parameter`, `import-unresolved` and
  `declaration-not-found`.
- **Not extracted:** locals and parameters as symbols; keys of keyed composite
  literals; generic type arguments; cgo; imports into `vendor/`.

### Rust

Source-only unless the Rust toolchain route is on: without it nothing runs
`cargo`, `rustc` or `rust-analyzer`, and macros are not expanded. Cargo
manifests, Cargo.lock and `.cargo/config(.toml)` are read as context; an
unsupported manifest is treated as unknown. Cargo features and target platforms
are not evaluated; `cfg` conditions are compared structurally, and links are
definite only where they hold in every build that can contain the site.

- **Definite:** modules and file modules (including `#[path]` and
  `cfg_attr` alternatives); paths from proven bindings, imports, re-exports
  and globs (a glob, as an import of a module, leads to the module); associated calls on a proven inherent impl (`A::new`); written
  `impl Trait for Type`; local bindings, parameters and generic parameters
  (recorded in `data.localBinding` or `data.typeParameter`); macros from
  `macro_rules!` in scope, `#[macro_export]` across the project, and calls
  inside clean workspace macro bodies and standard format macros. A single-arm
  macro that generates a test function can also resolve a direct `crate::`
  call in a `let` initializer, with the test condition recorded on the link.
- **Dot calls** are definite only for a unique inherent method of a proven
  receiver type when no trait method could come first. Trait methods, `Box`,
  `Rc`, `Arc` and `Deref` receivers stay unresolved with a reason. Standard
  library methods come from a table generated from the pinned toolchain's
  source; one stabilised after the crate's edition minimum or `rust-version`
  stays unresolved.
- **Library targets** name a sysroot or Cargo library unit and the symbol,
  following proven imports, Cargo renames and inherited workspace
  dependencies. A registry crate's names are read from its source when
  Cargo.lock pins it by checksum and Cargo's cache holds it.
- **Withheld:** links that a macro invoked as a statement in the same block
  could shadow (`opaque-item-may-shadow-name`), unless the macro is provably
  unable to define items; targets under a non-builtin attribute
  (`item-under-opaque-attribute`); names beside proc macros or dependency
  macros without source; calls in macro arguments that the macro may not
  evaluate (`macro-argument-unverified`).
- **Known limits:** unseen macro output and bare `#[macro_use]` crates are
  assumed not to redefine `derive`, `global_allocator` or the standard macros,
  so a crate that does can get a wrong definite link. A nightly crate enabling
  `macro_rules!` derives is not modelled. The shapes in
  `test/fixtures/rust-grammar/remaining/` still fail the whole file.

### TypeScript and JavaScript

Uses the TypeScript compiler over the captured snapshot and its own library
declarations. Each file is analysed under its owning `tsconfig`/`jsconfig`;
files no config includes are grouped by nearest `package.json`. Such a file
sees the installed `@types` packages and those its nearest config names in
`types`, where they only add to what it has. Source files may be UTF-8 or UTF-16 with a byte-order mark.

- **Definite:** imports and exports to the original declaration (barrels,
  `export *`, renames, defaults); CommonJS `require` with a literal path; calls,
  `new`, JSX, type references and heritage when the checker gives one symbol;
  checkout functions, classes and variables used as values; members through
  receiver chains the walk can prove (each step a listed kind; 100,000
  expressions or 200 steps at most).
- **Checkout packages:** npm, Yarn, Bun and pnpm workspaces and `file:`/`link:`
  dependencies, with TypeScript's own export conditions, `paths` and project
  references. For a package’s own `imports` and `exports`, TypeScript can map
  output paths back to source with a fixed `rootDir` and either `outDir`
  or `declarationDir` inside the checkout. In composite projects, `rootDir`
  defaults to the directory containing the project config.
  An unbuilt workspace package can be mapped through its compiler
  output settings. Every answer that can come through it, library targets
  included, has `ts-unbuilt-entry-is-compiler-emit` in `data.assumes`.
  So can one whose build config names, in plain values, the entry's file and
  one source file for it (`ts-unbuilt-entry-is-stated-by-build`).
  A path into an output folder that is not there leads to the source that
  the same settings name for it, when they name one only.
- **Library targets:** web and JavaScript declarations, installed package
  declarations (pnpm, npm and Yarn `node_modules` layouts) with the package
  version, Deno import maps and npm aliases. A global declared by several
  type packages (`console.log` in the DOM and `@types/node`) is a candidate set
  marked `mergedGlobal`.
- **Untyped parameters:** in `function run(plugin) { plugin.start(); }` the
  calls of `run` that the project shows say what `start` can be. These targets
  are possible, never `resolved`, as other code may call `run` too;
  `data.callers` names the callers. This holds for functions declared by
  name, not for methods.
- **A workspace package that is not built:** a call of a name imported from it
  shows, as possible, what the source of its entry exports by that name
  (`named-by-package-entry`); with the package built the link is definite.
- **Unresolved:** other members of `any`, `unknown` or index-signature
  receivers; computed `require` and `import()`; calls through other parameters
  and reassigned functions; receivers the walk cannot follow
  (`receiver-unverified`);
  unavailable or unmapped Deno imports (`deno-import-unverified`); workspace
  packages with no usable entry.
- **Partial and failed files:** where a config extends a `tsconfig*.json` or
  `jsconfig*.json` that is not there, the rest of the config stands, unsaid
  settings are as for files without a config, and its files are `partial`; the
  reason names the missing file. A name that is not relative leads to a file of
  the project only as a possible target, and out of it with that assumption.
  Any other missing or unreadable base gives `incomplete-config` or failed
  files. A file the compiler throws on, or one
  whose flow analysis could loop, fails alone. After 100 such files, or past
  50,000,000 characters of source in one project, further files fail with a
  reason. A link through a type from a failed file stands unless the compiler
  chose it by such a type, held at any depth (an overload, a computed or
  reduced type), or the failed file also declares the type or a base of it:
  the link is then `invalid-code`.
- **Minified code:** in a file over 20,000 characters, the body of a function
  that begins on a line with more than 2,000 characters of code (strings, data
  and comments not counted) is not in the graph. `graph index` counts such
  files, and answers about callers and paths say so; a link to something inside
  such a body is `minified-code`.
- **Known limits:** JavaScript early errors the compiler does not report
  without `checkJs` leave a file clean; AMD `define(…)` is not modelled;
  module augmentation turns imports of the augmented module into candidate
  sets.

### Graph commands

`pymtheg graph index|status|search TEXT|symbol SELECTOR|callers SELECTOR|callees SELECTOR|path FROM TO|impact SELECTOR|file PATH|uses UNIT [SYMBOL]`
(`--root`, `--json`, `--full`, `--no-sync`, `--case-sensitive`,
`--include-possible`, `--verbose`, `--depth` default 5, `--limit` default 1,000,
at most 10,000). The MCP tools run the same commands
([code guide](code-guide.md)).

- Every query first syncs the index with the files; `--no-sync` answers from
  the index as it is, with stale-file warnings. `status` never indexes.
- A file is taken as unchanged, without being read, while its size, times and
  number in the file system are the same.
- `graph index --full` reads and analyses every file again, also when nothing
  changed: for an index that looks wrong, or after a change outside the project
  (`GOMODCACHE`, say). Rust's cached toolchain answers stay while their key
  holds, unless a build script failed: then the scripts run again.
- A selector is a `symbol:` ref, an exact or qualified name, or
  `path:line[:column]`. A selector that matches nothing returns up to five
  near matches. `uses UNIT [SYMBOL]` lists links to a library unit or symbol;
  unresolved links may hide more uses.
- `callers` counts definite callers exactly; possible callers are counted up
  to 1,000 or the limit (`countsTruncated` when there are more).
- **Incremental indexing.** A one-file edit that other files cannot see
  re-decides only that file (TypeScript, Go and Rust each have their own rule
  for what counts). Anything else runs a full pass. The index report names the
  path taken. The same files always give the same graph after a fresh or
  incremental index.
- **Concurrent runs.** When two index runs overlap, the overtaken one writes
  nothing and answers taken over, stale or incomplete. The next index repairs
  an incomplete store.
- **Stopping.** SIGINT, SIGTERM, SIGHUP or SIGQUIT stops `graph` and `link` in
  every language (exit 130). A stop never leaves a process it started running,
  except after SIGKILL or a runtime crash. An index stopped mid-write reports
  incomplete; the next index repairs it to equal a cold index. Running out of
  heap exits 3. On Windows the recorded process is killed, not its children.

### Toolchain routes

**Trust.** `init` asks once whether the repository is trusted and records the
answer for this checkout on this machine in your own configuration
(`trust.json`), never in the checkout. `pymtheg trust` lists answers and
`--revoke` removes one. Nothing committed can grant trust: a committed
`graph.trust: "source-only"` binds everyone, `"trusted"` only preselects the
answer, `graph.toolchain.go: false` or `graph.toolchain.rust: false` turns a
route off, and a committed or in-checkout tool path is never run. A clone,
copy or moved checkout is `unanswered` and runs nothing. Graph answers report
`trust`. See [trusting the repository](project-init.md#trusting-the-repository).

**Go route.** In a trusted checkout, indexing also runs `go list` and a
`go/types` helper from `PATH` (offline: network, cgo and telemetry off) and can
upgrade, confirm or verify links (`decidedBy: "toolchain"`). Answers report
`toolchain.go.state`: `used`, or `unavailable` with the reason (no `go.mod` at
the root, `go.work`, no `go`, Go older than 1.22). Not yet: `go.work`
workspaces.

**Rust route.** In a trusted checkout, indexing first publishes source-only
answers, then runs `rust-analyzer scip` with the toolchain the project root
selects (it needs `rust-src`; rustup never installs anything) and joins its
answers to the parsed links. When less than a tenth of the memory is left
(256 MB at least, 2 GB at most), the run is stopped: the source-only answers
stand, `graph status` says so, and a server tries again by itself only once
there is enough for it. It is offline
(`CARGO_NET_OFFLINE`) and uses one
configuration: the host or configured build target with default features, all
targets and `cfg(test)`. Features are those of a build of the whole workspace:
one that another member asks of a shared package is on for all of them, where
`cargo build -p` for one member may leave it off. **Links are per
configuration**: a route answer makes
no claim about other features, targets or cfgs, and each carries
`selection: "seen"` or `"none-seen"`. Code only a non-default feature
compiles gets no route answer, and its links say which feature
(`featureGate`). From 200 on, `index` and `status` say how many there are, and
an MCP server or Studio runs again with every feature on once nothing was
edited for ten minutes. That starts only if the memory it needs is free, Cargo
has every package, and `rustAllFeatures` is not set; `secondRunNote` says what
it needs or why it does not start. An edit ends it, and that code waits again;
the answers stay for as long as nothing they rest on has changed. `false`
turns it off.
A package below the root that the root's workspace does not count as its own
(examples with a workspace, fuzz targets) needs a run of its own. Each such
folder with 200 links or more gets one in the same way, after that run, the
folder with most links first and one at a time; `graph index` never starts them
and takes what they left. `status` says how many are answered, wait, are too
small or gave no answer, and why. An edit in such a folder has that one run
again, an edit in the root those that use the root's packages.
`"rustAllFeatures": true` under `graph` has `graph index` run
again with every feature on, once the default answers are stored, for that
code and for names the default index skipped. That runs the build scripts and
proc macros of those features' dependencies too; nothing is downloaded. An
answer stands only if every build of its code gives the same one: with and
without `test`, and for code behind a feature with the default features, those
it needs, and any others. That includes a call on a type whose place another
type takes there, however the code names it. Otherwise it is withheld
(`differs-by-build`). Behind a feature, in a function where anything can differ
between its builds, no method and no item of a trait is an answer, also where
it is the same in all of them; plain paths are. This is not a proof: a value's
type can depend on a feature in ways that are not noticed. In code without a
feature these are not noticed yet: a method of a library type reached through
another library type, one of the project's own traits on a type of the language
or a library in a field or a `let` written once per build, and impls of one
generic trait with other arguments per build. Each link records the
configuration that supplied its answer. The run after an edit under an MCP
server leaves that code waiting for the next `graph index`. An item whose name is
written in a macro call among a file's items gets a symbol, and links to it a
target, when rust-analyzer defines exactly that item there; without this route
such an item has none. A call through a type parameter, `dyn Trait` or
`impl Trait` names the trait's own method, marked `dispatch: "trait-method"`;
the methods of impls list it as a possible call. Running it runs the project's build
scripts and proc macros, as a build would; there is no sandbox. It runs in a
throwaway copy outside the project, from a project file Pymtheg writes there;
a `rust-project.json` in the repository is not used. Bounds: `cargo metadata` and `cargo tree`
ten minutes, `rust-analyzer` one hour each, 256 MiB of output, a 1 GiB index.
`toolchain.rust.state` is `used`, `partial` (a build script or proc macro did
not finish; no answer is used), `unavailable` with the reason (no root
`Cargo.toml`, several build targets, missing tools or `rust-src`, a failed
run) or `stale` (inputs changed; the next explicit index
refreshes it). A build script that fails is named with what it said; only
links through its package and those that need it stay withheld, and
`graph index --full` runs it again. Environment variables that build scripts
name are passed on to them if they are set, except those that would change
the toolchain or load other code. The result is cached in your cache folder and keyed by the
tools, configuration and project inputs. A run works in a copy with the files that Git
does not ignore, except TypeScript, JavaScript, pages and texts that nothing names: a
manifest, a build script, the source in an attribute or macro call, or a configuration file
beside a manifest (not YAML). A change to one that is left out runs nothing. If a build needs it, it is
missing there and the links stay unresolved; so where a script or macro fails, one more run
has every file that Git does not ignore, every Rust file and all beside a manifest, and later runs too if less fails with them. What a
build reads elsewhere on the machine without a path dependency or `rerun-if-changed` is not
seen. Without a root `Cargo.toml`,
`graph.rustManifest` can select one simple binary. `pymtheg trust
--rust-inputs FILE` can declare prepared contents for unpopulated Git
submodules (verified against their commits). Not yet: using partial indexes,
or the network.

## Requirement links

`pymtheg link` (MCP `requirement_links`) creates planning records and links
them to Go, Rust and TypeScript/JavaScript graph symbols. A link stores the
symbol's path, qualified name, kind and a fingerprint of its code (with Rust
attributes and Go directives above it; not doc comments; formatting and
comments do not count). For a Rust item written in a macro call that is the
whole call; a change in the macro's definition is not seen. States: `ok`, `changed`, `moved` (only when identical
text appears at a single new path), `missing` (with suggestions, never applied)
and `unverifiable` (failed file named). `link check` exits 1 on `missing`,
`changed`, `unverifiable` and `moved` (unless `--allow-moved`). Also built:
requirements touched by a symbol or file, unlinked requirements and unlinked
public symbols, and candidate code for a record found from the words of its
title and note (suggestions only). `add` also takes up to 50 record and
selector pairs, written together or not at all. The first planning write in an uninitialised project
initialises it. Not yet: links to `.pym` declarations, links in archive
bundles, and safe concurrent first-time graph indexing.

## Plan versions

Records can be design kinds (requirement, decision, risk, question, component,
milestone, test, evidence) or code kinds (module, type, interface, function,
method, field, constant). A question shows `answered` once an accepted decision
satisfies it (`plan item` names it) or it was answered in words, and `open`
until then. People and agents ask and answer with `pymtheg questions` (MCP
`questions`): any turn can offer choices, and whom it waits for settles it.
Questions and answers go into Git with the plan. Earlier releases keep them,
but show neither choices nor an answer that is no decision. Where two
people answer the same question on two machines, one of them has to choose which
goes on, as for any record changed twice. Names are as
given: nothing proves who wrote. Worktrees of one
repository see each other's questions at once, through ignored files in
`.pymtheg/shared/talk/`; what stands only in a worktree goes when it is deleted.
So do drafts (`questions draft`): they stay on this machine until a person shares
them, and Git removes them with the worktree without a word.
`pymtheg why` tells from all this why something is as it is, and only from this:
where nobody said it, it says so.
`pymtheg report` tells somebody who was away what is happening: what waits for
them, how far the open version is, what is stuck, what comes next, and what
happened since they last read it. It is counted from the plan, the code and Git;
"built" says that a record's code is there, not that it works. An agent's own
words (`report write`, MCP `write-report`) stand among it, each thing they name
held against the plan. They stay on this machine; `report list` and `report read`
show older ones.
`pymtheg feedback` says what one notices, about a line, a file, a record or the
project. It changes no plan and stays open until a person says that it is
resolved. A line is found again by its words, and never guessed. It goes into
Git in `.pymtheg/design/talk/f-…/`, which 0.9.22 keeps and does not show. `pymtheg
questions` and MCP `questions` list it with the questions. Photos (`--photo`: PNG,
JPEG, WebP) are kept without place and device, and without their colour profile.
They stay on this machine, and go with a linked worktree that is removed, until a
person takes them into the design; 0.9.24 keeps them there and does not show
them. Not yet: in Studio.
Talk under a question
is one file per message in `.pymtheg/design/talk/`; 0.9.19 keeps these files
and does not show them. Studio, `plan item`
and MCP `read_architecture` show one status for a record: as the open version
judges it, else its own where that settles it, else from its code, else as its
last finished version ended until another status is set. A `plan status` row
keeps `state`, what the version counts, and adds `status`, in the open version, where the word differs. Editing a settled
decision's title, note or acceptance criteria returns it to `proposed`.
`plan item` shows the earlier checkpoint. Restore the exact wording or accept
the revised decision again. Reassigning it leaves its status alone.
A record an imported
plan document (`pymtheg.plan/v1`) defines is planned by its ID and read where it
is (its status row names the document); changing it or reusing its ID in the
native plan is refused, and so is an ID several imported documents define.
One plan version is open at a time; each item is
`planned`, `dropped`, `carried` or `disabled` (an optional item switched off for
this version with `disable`, shown but not counted and never blocking finish;
`select` counts it again). MCP `drop`, `carry`, `replan`, `disable` and `select`
return the saved state in `receipt.items[0]` even outside the status page.
Pass its `entry` as `expectedEntry` to guard the next change. Use `status` for
progress, which can already be built or accepted after `select` or `replan`.
If the full status is too large, MCP `finish` still returns the new version
ID, progress and outstanding work (`leftOpen`).
In Studio's **Next to build** and MCP `next`, an explicit
`depends-on` still waits for a disabled, carried or dropped prerequisite
(`waitsFor[].outOfScope`). Select or replan the prerequisite, or remove the
dependency if it no longer applies. MCP `start` and `plan` still save a draft
with a cycle. When a new connection or parent makes a record wait in a cycle,
`receipt.dependencyCycle` shows one path starting with that wait (up to eight
IDs). Use `next` to see cycles and independent work that is ready.
Filter MCP `next` by suggested `work` (`decide`, `implement`, `review`, `answer`,
`design` or `evidence`) and exact `owner`. Pass `version` to require that open
version. Counts cover matches, `all` gives the full totals, and prerequisites
and cycles still cover the whole version.
An item is built when a linked symbol is
present and new or changed since the item entered the version, or when what
satisfies it or all its parts are built (a requirement that needs several tests
or fixtures together has one part per clause, each with its own links; status
names the parts it still waits on; with `requires: parts` on the record, CLI
`--requires parts`, only all its live parts build it, never its own links); a link the graph cannot confirm makes
it `unverified`. A decision, risk, actor or external system that its status
settles is `accepted`, counted apart from built: built always rests on code. A
linked symbol counts its members (a Go type its methods, a Rust struct its impl
methods). Finishing is refused until every item is built, accepted, dropped or
carried. Drift compares planned
connections with resolved links: `unplanned`, `missing` and `unconfirmed` (a
planned `depends-on` that no code shows is `unconfirmed`, never `missing`: a
dependency need not be a code connection; so is a planned call that a call of
an interface's or trait's member may make).
A review gate (MCP `plan_versions` `review`; Studio's Plan versions panel adds,
edits, scores, freezes and removes it) records whether target records are accepted by independent review of a
frozen design: criteria with point caps, a threshold, how many reviewers (never
the record's owner), and the documents whose content each round freezes.
New rounds also freeze each target's content, evidence and links. Changing
them invalidates only that target's scores (MCP `targetChanged`). Changing
its status or renaming the target alone keeps its scores. A target that
becomes private is missing from the shared plan. Freeze a new round to
replace it without losing earlier rounds. Older rounds
with `targetsFrozen: false` check documents only. Freezing starts a new round
for all targets and keeps previous scores in history. A change to any
listed document (`inputCurrent: false`) makes all scored targets stale.
A score names its round (MCP `round`), so one made before a new freeze
is refused. Records of shared plan documents can be targets. A gate's
inputs are shared documents: a private source's document is refused, since a
gate is shared with the design and a fresh clone without that document could
never accept it again. Acceptance is separate from built.
Studio and MCP review status compare local originals with the last import
(`inputSources` in input order and `sourceState` for imported targets).
If an original changed, refresh the import or confirm the stored copy when
scoring or reconciling (MCP `useImportedCopy: true`). Unavailable originals
are marked unchecked. Local changes leave the shared scores intact.
Select a reviewer's total in Studio to see the points for each criterion and
the supporting evidence. When reviewers disagree, choose **Reconcile** to record
the agreed total. Select that total to see who made the decision and why.
The original scores remain visible.
Studio refuses to overwrite or remove a gate changed since you opened the
editor or removal prompt. It also refuses to freeze a new round if the gate
changed since Studio displayed it. Over MCP, pass the gate's `gateHash` from
review status as `expectedGateHash` on `define`, `remove` or `freeze` for the same check.
Pass `null` on `define` to create a new gate only.
Over MCP, use `review` with `op: detail`, the revision and gate path from status,
the target and a zero-based index in its totals (or `decision` for the agreed
total). For longer evidence or reasons, pass `nextOffset` as the next `offset`.
MCP `plan_versions`, CLI `pymtheg plan` (`finish` exits 1 while items remain),
and Studio's Plan → Versions.
Over MCP, follow `nextPage` for `status` and `next`. Pages can be shorter than
`limit` to fit the reply. Later pages need the list's `snapshot`. If the list
changes, restart from the first page. If a read returns `response-too-large`
with `recordRead`, pass `recordRead` to `read_architecture` for the saved
record at that revision.

`pymtheg plan next [VERSION]` shows outstanding work in the open version in
dependency order. Filter by `--ready` or `--waiting`, `--work KIND` and
`--owner NAME`. Waits still show prerequisites outside the filter. Follow
the printed command or use the same filters with the JSON `nextOffset` and
`snapshot` as `--offset` and `--snapshot` until the offset is null.
A record that looks built in another Git worktree of this machine stays ready,
last in every list of what is, with a remark to look there first; so does one
with a question that was asked there and waits. `pymtheg report` says the same.
Nothing is written there.

`pymtheg plan status` shows 100 items by default. Use `--limit 1` through
`--limit 1000` or follow the printed next command. With `--json`, pass
`version.nextOffset` as `--offset` and `snapshot` as `--snapshot` until
the offset is null. If the list changes, restart from the first page.
`version.toBuild` previews up to 100 IDs. For large plans, use
`pymtheg plan status --all --json` to stream every row in `version.items`
from one read. Add `--to-build` for just the outstanding items. Allow
temporary space in the Pymtheg cache directory (`PYMTHEG_CACHE_HOME`)
for the rows while the command calculates totals.

Records from another plan (a roadmap, delivery packages, a review table) are
planned in one step from a JSON list you generate from it, one entry per record,
with its stable ID as `item`; running the same file again changes nothing:

```json
[
  {
    "item": "REQ-1",
    "kind": "requirement",
    "title": "Customers can export invoices",
    "status": "accepted",
    "group": "Roadmap",
    "acceptance": "An export of 10,000 invoices finishes in under a minute."
  },
  {
    "item": "PKG-3",
    "kind": "milestone",
    "title": "Delivery package 3",
    "status": "in-progress",
    "group": "Delivery",
    "connections": [{ "kind": "satisfies", "to": "REQ-1" }]
  }
]
```

`pymtheg plan start v1`, then `pymtheg plan add --file records.json` (MCP:
`plan_versions` `plan` with the same `items`). Include each record only once.
Repeating an ID, even as `R1` and `plan:R1`, refuses the whole batch.
When editing, read `pymtheg plan item RECORD --json` (MCP `item`) and pass its
`contentHash` as `--expected-hash HASH` or as `expectedHash` on that batch item.
If a guarded record changed or disappeared, the whole batch is refused.
Read it again and reconcile your changes before retrying. Omitting the hash
keeps the existing unconditional write behaviour.

Fields: `item`, `group`, `title`,
`kind`, `note`, `status`, `acceptance`, `owner`, `parent`, `location`,
`functionDesign`, `connections`, `tickets` (names of tickets in your tracker, such as
`SHOP-142`; `plan add R1 --ticket SHOP-142`, and `plan item SHOP-142` finds the
record. Names only: nothing is fetched). For a function or method, `functionDesign`
holds optional text fields `why`, `inputs`, `outputs`, `failures` and `recovery`.
Supply at least one. Sending the object replaces it, omitting it keeps it,
and `null` clears it. Read it with `plan item` or MCP `item`.
Record fields `note` and `acceptance` can each hold up to
100,000 characters, including when editing them in Studio's code graph.
Imported documents stay as retained sources; only records planned
this way take part in versions and progress. `--from-document PATH` on `plan
start` or `plan add` (MCP `fromDocument`) plans an imported Markdown or RST
document's headings with an ID of their own (`## R1 Title`) as those records,
each linked to its heading; again after an edit it rewrites only records made
from a changed heading (a record that existed before keeps its own fields),
renames the record of a heading whose ID changed under a kept anchor, and lists
records whose heading is gone or has lost its ID, keeping them.

Restore (CLI `plan checkpoints` and `plan restore CHECKPOINT`, MCP
`plan_versions` `checkpoints`/`restore`, Studio's "Take the plan back…")
makes an earlier checkpoint's records and documents current again as a new
checkpoint, so history is kept and a restore can be restored away. It is
refused while a record it would delete has a code link or is planned in the
open version. Private sources stay as they are now. Plan versions and code
links are not part of a checkpoint and are left as they are.

## Architecture and Studio

- **Planning records** keep their own acceptance criteria and evidence notes.
  Search covers records, retained sections and source contracts. Plans can
  link `.pym` declarations (`source:file#name`); a renamed component needs an
  explicit replacement choice. Statuses and imports never establish semantic
  correctness; there is no conformance check, semantic search, multi-user
  merge or cloud sync.
- **Check scope.** Studio and MCP `check_design` check the selected file's
  import closure and its importers; MCP also offers `entry` and `project`
  scopes, and the CLI `--check-scope entry|related|project`. `sources.include`
  and `sources.exclude` in `.pymtheg/settings.json` control discovery. A
  selected analysis is limited to 2,048 files and 8 MiB; larger scopes are
  refused, never reported complete.
- **Editing.** Interface, record, outcome, resource, operation-rule and
  event-model forms preview affected files, keep handwritten bodies and
  comments, and survive restart as drafts. Forms take at most 20 inputs,
  effects, fields or rules, 128 type nodes and five levels, 40 resource states
  and 80 transitions; larger declarations stay editable in Text, never
  truncated. Steps edits the same buffer as Text, with shared undo; adding or
  removing event members still needs Text.
- **Output.** `stubs` (default, fail-fast) and `contracts` modes for
  TypeScript, Go and Rust; plugins must confirm contracts mode. Output
  correctness belongs to the chosen emitter.
- **Existing code** is read through the code graph and linked to records
  with requirement links. The older captured code versions (`observe`) are
  retired; stores and history archives that hold them still open and import.

## Not built yet

The join of the code graph with model declarations, an explore query, Lua, and
the items marked "Not yet" above.
