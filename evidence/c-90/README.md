# C-90 — Negative provider inventory for Rust standard-macro lookup

This diagnosis uses main at `04fd3912`. Its Rust resolver has the
same blob as the C-87 reference. C-90 applies only to copied compiled
code in scratch. C-89 remains a separate local candidate. The question
is whether the existing `importedStandardName` predicate can be proved
false for Arrow's pending `assert_eq` query without visiting its glob
contexts.

## What can make the predicate true

| Source | Existing resolver behavior | Inventory used by the diagnostic |
| --- | --- | --- |
| Nearest explicit import | `importsByScope` finds the first alias in the lexical search at each owner place. `importBindsNoMacro` accepts cfg-impossible imports, a verified canonical standard spelling, or fully resolved non-macro checkout bindings. Extern crates and unknown or incomplete explicit targets can make the predicate true. | Retain every normalized, non-glob explicit key across scopes. This includes names imported under a new spelling, raw identifiers, extern aliases and names with only unknown targets. |
| Declaration or re-export | `inScope` uses the final component of the crate-qualified key in `table`, then filters with `acceptsAt`, the macro identity mode, visibility, placement and cfg. Captured namespace-unverified functions also pass `accepts(s, "macro")`. Semantic proc macros may use an export name different from the source function, and conditional proc-macro transforms can have several export keys. `children` can also read enum or associated entries. | Use populated table keys whose entries pass `accepts`, including all exported spelling keys. Include accepted entries in `associatedNames`. Ignore access, cfg and placement when counting. |
| `macro_rules!` | A definition reaches the table at the crate root under its `macro_export` condition. A modern or unknown-edition unqualified named import can resolve a textual macro via `findUsePath`. Earlier definitions, inherited parent scope and `macro_use` modules are indexed in `textMacrosByFile`. | Retain exported table keys and all recorded textual keys, including entries that could never be visible at this site. The original textual guard still runs before the pre-check. |
| A known spelling with an unknown target | `withFallback` records `possibleImportNames` from a terminal explicit binding. Merges, glob traversal, lexical fallbacks, and edition alternatives can propagate it. The predicate checks this spelling only if the nearest explicit binding has not already cleared it. | Any such marker must originate at an explicit key. A glob can expose an alias from another module or crate, but contributes no fresh spelling. A glob base that returns no symbol can propagate a reason and an existing marker. |
| Crate, module and qualified branches | `lookupPath`, `children` and `dependencyLookup` can follow captured modules, qualified type paths, dependency edges and fallbacks for the edition. They retain a supplied final component except when a named import rewrites it or a crate and module special form terminates the path. An alias rewrite is already covered by the explicit key. | Require a plain ASCII identifier and exclude the special terminal spellings `_`, `crate`, `self` and `super`. Decline the entire pre-check if a captured crate unit can be returned in the macro namespace under a different dependency edge name. |

The global inventory is an upper bound on positives in this predicate.
It deliberately keeps providers across all crates, owner places,
editions, Cargo cfg branches, private scopes and even unrelated files.
A visible marker can retain an ambiguous or incomplete result. Failure
records, unseen textual entries, scope opacity, depth and cycle cuts
carry reasons and completeness. They contribute neither a captured
symbol nor a spelling by themselves. A failed path reached by an
explicit alias still counts because the alias is present. Fallback
branches merge their captured alternatives and cannot introduce a
symbol outside the inventory. External library results have their own
field and the scratch pre-check declines library or macro identity
lookups. This is a statement about the current captured predicate,
with its existing E4 behavior for unseen code. It supplies no new
proof about which macros a failed, unexpanded or uncaptured input
could define in Rust.
[Resolver](../../src/graph/languages/rust/resolve.ts)
[Parser](../../src/graph/languages/rust/parse.ts)

The primary experiment inserts the check within `importedStandardName`
in the first standard-provenance pass. The follow-up separately applies
the same inventory during opacity accumulation, where the captured
provider tables still have the same contents. It leaves `standardUnsafe`'s
availability, qualified prefix, globally visible macro and macro-use,
textual and no-prelude checks in their original order. It also leaves
`standardAt` intact. That other caller separately checks failed
inputs, textual incompleteness, extern macro-use, imports and lookup.
Expansion-time rebinds and wildcard rebinds still go through
`rebound` and the ordinary expansion proof. Scope and library audits,
library and macro identity probes, and nested import/lookup state
decline the shortcut.

Even when the predicate is locally constant, omitting its lookup
changes work and potentially which complete results and unproved
import proofs are available to later lookups. The probe observes
complete promotions, memo state, cut counts and revision changes. The
first-pass boundary clears the ordinary memo and unproved imports. In
the separate C-87 early reuse mode it clears the contextual cache and
advances its revision as well. The differential compares actual
answers and graph rows to check effects within and after that pass.

## Arrow

The pinned Node 24.21.0 run used a default heap and one byte-identical
source-only worker request for every variant. The capture contained
760 Rust files, 33 context files and 504,980 parsed links. There were
no failed Rust files or macro-accepted crate units. The inventory had
no `assert_eq` entry from any source. The first capture hit a 240-second
wall limit during parsing. A clean recapture succeeded under a
900-second guard. [Arrow receipts](arrow.json)

The C-87 early mode reproduced pending query 19,300 with the same site
digest and name. It entered that query after 398,201 `find` entries
and was still inside it at 3,000,000 entries. The negative version
reached the same query, returned false and used zero `find` entries
or cache writes for that query. The reference was cut inside the
query. The false answer follows from the absent inventory, with
direct boolean equality checked over the preceding prefixes.

| Matched reference prefix | Queries | Reference find entries | Negative find entries | Reference promotions | Negative promotions |
| --- | ---: | ---: | ---: | ---: | ---: |
| Main resolver | 7,748 | 2,999,971 | 145,793 | 5,519 | 1,395 |
| C-87 early reuse | 19,299 | 398,201 | 107,476 | 18,002 | 6,378 |

Each pair has the same ordered digest of file, scope, spelling and
boolean answer. On main, the negative run finished the first pass
with 22,341 returned queries and 324,303 `find` entries. It skipped
22,154 queries. Its 6,550 complete entries and 106 unproved import
entries were cleared before opacity accumulation. The C-87 early
variant gave the same first-pass answer digest in 108,037 entries
and cleared its contextual entries and advanced the revision at the
boundary.

With the primary shortcut, an unmodified opacity pass consumed
2,675,697 of a 3-million-entry budget and 5,675,697 of a 6-million-entry
budget. It advanced from 6,737 to 12,934 returned queries between the
two checkpoints. Both pending queries were `assert_eq` at distinct
sites. Neither run reached helper stabilization. First-pass-only
reuse moves the remaining work into opacity accumulation and leaves
Arrow completion unproved.

The two-pass variant matched all 6,700 ordered answers in the
compared opacity prefix. The opacity stage went from 139,651
`find` entries and 3,571 complete promotions to 575 entries and
243 promotions over that prefix. The extended variant returned
all 23,573 opacity queries in 12,088 entries, then passed helper
stabilization. At the 6-million-entry cutoff, post-export work had
used 5,663,536 entries and attempted 5,556,940 glob bases. No
`importedStandardName` query was pending. **The global absence
test clears the measured standard-macro stages. The bounded Arrow
analysis replay remained incomplete.** The extended run has no full
Arrow graph comparison. It is an operation-budget result and does
not establish that the later phase cannot finish.

## Fixture controls

Full rows were compared for 22 source snapshots under normal and
reversed link decisions, with main and C-87 early reuse. Each
comparison checks all stored columns in the files, symbols, contexts,
links, checkout candidates, library targets and parse-failures tables.
Raw link bodies and library rows preserve provenance in the
comparison. The per-case receipts also record each full row digest.
Each variant passed 88 comparisons. The original path evaluated
64 eligible predicates in the first-pass experiment and 120 in the
two-pass experiment. All returned false. The matching shortcuts
left the complete rows equal, including when comparing both variants
and both decision orders.
[Fixture receipts](fixtures.json)

The positive controls include a globbed unresolved alias that returned
only a possible import spelling, a globbed alias into a captured path
dependency, competing and shadowed aliases including a raw identifier,
a macro export with no local alias, semantic exported names and
namespace-unverified exports. Other cases exercise an explicit alias
under complementary cfg predicates, guarded module-file placement,
2015, 2021 and unknown edition, and a failed `macro_use` module. The
receipts show actual short circuits for the availability, qualified
prefix, visible macro, textual and no-prelude guards. Named and
wildcard expansion rebinds were also observed. Normal and reversed
glob source order exercise the recursive absence case.

## Reproduction

On the pinned server, build this base with `npm run build:core` and
unset `NODE_OPTIONS`. Obtain C-87's `capture-worker.mjs`,
`capture-run.mjs`, `instrument.mjs` and `replay.mjs` from local
evidence commit `33a54716`. Keep the capture, raw receipts and all
generated files in owned scratch. A fresh capture from
`5e2595eac90f715c07ea602e46b1ae21b40b8891` can have different bytes
from C-87 because it has a new project ID. All variants in this
experiment replay the byte-identical request captured for C-90.

```sh
unset NODE_OPTIONS
for build in capture probe; do
  mkdir -p "$PYM_SCRATCH/$build"
  cp -a dist "$PYM_SCRATCH/$build/dist"
  for support in node_modules package.json grammars; do
    ln -s "$PWD/$support" "$PYM_SCRATCH/$build/$support"
  done
done

node evidence/c-87/capture-worker.mjs \
  "$PYM_SCRATCH/capture/dist/graph/languages/rust/phase-worker.js" \
  "$PYM_SCRATCH/arrow-analysis.v8"
status=0
timeout -s INT -k 20s 900s node evidence/c-87/capture-run.mjs \
  "$PYM_SCRATCH/capture/dist" "$ARROW_COPY" "$PYM_SCRATCH/arrow-analysis.v8" || status=$?
echo "$status" >"$PYM_SCRATCH/capture.exit"
test "$status" -eq 0

probe="$PYM_SCRATCH/probe/dist"
resolver="$probe/graph/languages/rust/resolve.js"
node evidence/c-87/instrument.mjs "$resolver"
node evidence/c-90/instrument.mjs "$resolver"
timeout -s INT -k 10s 300s node evidence/c-90/fixtures.mjs \
  "$probe" "$PYM_SCRATCH/fixtures-final" >"$PYM_SCRATCH/fixtures-final.json"
C90_RANGE=two-passes timeout -s INT -k 10s 300s node evidence/c-90/fixtures.mjs \
  "$probe" "$PYM_SCRATCH/fixtures-two" >"$PYM_SCRATCH/fixtures-two.json"

C87_FIND_LIMIT=1 node evidence/c-87/replay.mjs \
  "$probe" "$PYM_SCRATCH/arrow-analysis.v8" >"$PYM_SCRATCH/inventory.json"
sh evidence/c-90/run-arrow.sh
node evidence/c-90/receipts.mjs arrow
node evidence/c-90/receipts.mjs fixtures
```
