# C-88: pure-zero detached ordinary calls

Work checkpoint on main `e9747455`; manager initial diagnosis is commit
`e1842ffd`. That initial.md is manager-owned and unchanged here.

The extractor recognizes only an ordinary nonoptional call whose
parenthesized callee is a comma with literal token `0` on the left and a
nonoptional property access on the right. It retains the original full
callee range and `(expression)` name, and feeds the right member to the
existing call proof. New/tagged calls, other comma operands, computed
members and optional forms remain unsupported.

Recovery is withheld for dynamic scope, direct eval, binding writes and
writes through the receiver namespace, including const aliases. A focused
control exposed a nested namespace-write gap in the intermediate patch;
that intermediate candidate index was terminated before completion and is
not an acceptance result. The corrected build is frozen for the final
Material UI replay. The pre-existing direct-call mutation proof is unchanged.

Seven focused controls pass: checkout and declared CommonJS var members,
full original range/name, effectful/unsupported callees, dynamic scope and
receivers, rebinding, member writes, global rebinding, nested writes,
const-alias writes, union ambiguity and failed declarations. The base build
fails the new checkout recovery assertion. A related 98-test library/member
and reader suite passed before the final nested-write guard.

The fixed installed Material UI input is copied read-only from the retained
C-71 preparation, at `63c1adaf0e2713bf772f07356c568441f310ad46`. The new baseline
cold/warm index completed with 28,585 files, 479,866 links, and the original
single template syntax failure. Candidate cold/warm also completed. Both stores
use graph project identity `c88-material-ui`; full unrelated-row comparison passed. Scores remain before D20 module credit.

The persisted old-build command probe shows that neither warm search nor
ordinary explicit indexing refreshes an unchanged old TypeScript module
version. A diagnostic module-version change refreshes the target through
warm search. No index.ts change is made while C-69 owns it. That historical probe predates module-version ownership clearance;
the module-58 → 59 production check below supersedes its upgrade status.

All heavy work uses the pinned server, the existing installation and default
heap. Raw inputs and machine-specific records stay outside Git.

## Historical module-56 matching-input results

The fixed graph identity preserves all 479,866 site IDs. Exactly 14,861
published rows change from unresolved `no-symbol` to named library targets:
14,735 `react` / `jsx` and 126 `react` / `jsxs`. Each changed range maps to
the exact supported AST form, with original full callee range and name.
Every other published row is identical. File facts outside their parsed
links are identical; symbols, contexts, checkout candidates, old library
targets and failed-file records are identical. All tables are cold/warm
identical for both builds. See `material-ui-audit.json`.

The ordinary production refresh export includes D23 merged-global credit:
Level 2 rises from 352,141 to 367,002 / 479,866, before D20 module-only
credit. Both graphs retain the same 911 `data.mergedGlobal` sites, all
accepted by `mergedGlobalLevel2` on their stored library candidates with
no checkout candidates. The lower raw definite-only totals
351,230 → 366,091 omit these merged globals and are not the production
score. The historical breakdown exporter also omits this D23 credit;
`export.mjs` uses the ordinary refresh exporter for final scoring. See
`coverage-totals.json` for the scored totals and exact candidate controls.

The final build and 105 focused/related TypeScript tests pass, including
all seven new controls and the 98 existing member/installed/reader tests.
Formatting and diff checks pass. No installation scripts, new corpus pin,
extra heap or scoring changes are involved. That run preceded the prospective C-82 integration described below.

## Historical prospective module-59 integration

The existing C-88 worktree merges exact prospective C-82 product commit
`f2f13201`, containing merged C-69 `c71f0e28`. The merge is clean; C-88 then
changes only its call handling and the authorized one-line TypeScript
module version 58 → 59, plus its focused test, change note and evidence.
No main ref is changed and this prospective checkpoint is not pushed.

A fresh fixture built by exact `f2f13201` stores the zero-comma call as
unresolved `no-symbol` under module 58. The normal warm search command with
the candidate reports `updated`, stores its checkout `run` target and
module 59, and keeps the same site ID/range/name. A second ordinary warm
search reports `unchanged` and retains the byte-identical complete call
row. No diagnostic version mutation is used. See `module59-upgrade.json`.

The retained Material UI replay proves the exact module-56 graphs described
above: base product at `e9747455` (equivalent TypeScript code to the retained
C-71 build), candidate extraction at `9321c52c`, graph identity
`c88-material-ui`, pin `63c1adaf0e2713bf772f07356c568441f310ad46`, and the
script-free C-71 installed preparation. It is not relabeled as a module-58
or module-59 corpus replay. Its full graph audit and fixed D23 reconciliation
remain historical accepted evidence. The model-only policy diagnostic is
separate from whole-graph output equivalence.

The model-only comparison uses a fresh read-only copy of the retained C-71
installed input, preserving that source. On those exact inputs, both the
old module-56 model and prospective model select owned-first/dependency
on-demand warm-up: `hasWorkspacePackages=true`, no Deno route, 23 workspace
roots, 72 groups, and an identical hash of config/root/limitation records.
The relevant icons build group has 21,504 roots in both. C-82's broader
workspace detection therefore adds no policy change on this measured input.
See `workspace-policy.json`.

The copied input's source inventory hash exactly matches the earlier C-88
replay. Its retained context-row digest does not match the earlier C-88
store's digest, so this diagnostic does not claim byte-identical contexts
or substitute for a fresh full graph comparison after the final base is
confirmed. Both models receive the same retained context rows and installed
input during this policy comparison. The prior full graph audit proves
only its recorded module-56 pair, not a new module-59 corpus graph.

The prospective pinned build, targeted formatting and 124 focused/related
tests pass with no failures or skips, including the C-82 Deno and workspace
controls. Local submission remains held until C-82 lands and the final
base is matched.

## Initial module-59 submission (superseded by review fix)

This subsection records submitted head `d3899fe0`. Review subsequently
proved wrong definite targets when the namespace escaped through a helper
parameter or aggregate field. Its reports remain historical receipts; they
are not the acceptance proof for the corrected guard below.

The initial branch integrates exact main
`77d94ca767e3867220a68560472d983d6566b82c`. The TypeScript product changes
remain confined to call handling in `extract.ts` and the one-line module
58 → 59 increment. Ordinary direct-call handling is unchanged.

An additional control exposed an object write hidden by a mutable `var`
namespace alias. The new-form guard now propagates object writes through
explicit possible-sharing aliases, including mutable declarations and
assignments, using a visited set. It propagates object writes rather than
binding-only reassignments, so changing an alias alone preserves a call
through the original binding. The failing pre-fix control is retained as
a diagnostic; only the fixed build is accepted below.

The final pinned core build, repository-wide format check and 125 focused
and related tests pass, with no failures or skips. The exact added positive
assertion fails against landed main's module-58 build. The ordinary
module-58 fixture warm/next-warm command check is repeated with the fixed
module-59 build, preserving the original site and complete repeated row.

Current corpus measurements use ordinary CLI cold and warm index commands
at the default heap, with separate installed and source-only copied inputs.
A standard empty store is seeded only with the retained graph's project ID
before the cold CLI command. No symbols, links, parse facts or completion
checkpoint are seeded. This makes the ID audit exact while still indexing
every file cold. Full raw CLI reports and process receipts stay outside Git.

Earlier attempts that generated a fresh project ID, and attempts started
before the mutable-alias correction, are preserved as diagnostics and are
not accepted corpus results. The final frozen release has its own build
digest and is used for both accepted modes.

The retained C-82 reference build is verified byte-for-byte. Its JavaScript
files differ from landed main only in `deno.js`; that final C-82 change is
the linked/patch guard. Both Material UI inputs contain no Deno contexts,
and both reference and landed Deno models are inactive. The changed guard
cannot affect these reference graphs. The candidate JavaScript differs
from landed main only in `extract.js` and `index.js`. The lock, compiler
and compiler-library bytes are also compared. This establishes the scope
for reusing the completed C-82 reference graphs.

All 28,585 captured source files match the copied filesystem in each mode.
All present captured contexts also match: 7,714 installed and 166 source-only.
The source-only copy has no root `node_modules`. Reference SQL tables are
compared to the untouched shared originals. Copied dependency inode/device/
ctime stamps may differ; the audit requires their logical path, mode, file
byte size, mtime, content, status and diagnostics to match and records the
stamp change count. Directory allocation sizes can differ across copies;
matching sorted directory entry lists are required before accepting that
metadata-only difference. Module/analyzer versions are explicitly checked as 58 → 59;
other unrelated parse facts and published graph rows must match.

The accepted current module-59 results are:

| Mode        | Reference Level 2 | Cold / warm Level 2 | New definite targets | D23 merged globals |
| ----------- | ----------------: | ------------------: | -------------------: | -----------------: |
| Installed   |           352,141 |             367,002 |               14,861 |     911 throughout |
| Source-only |           335,282 |             335,282 |                    0 |       0 throughout |

The installed gains comprise 14,735 `jsx` and 126 `jsxs` import-binding
library targets from React. Source-only changes those same sites from
`no-symbol` to `external-package`, without inventing targets. All other
published rows and prior targets remain equal. All semantic tables match
exactly between cold and warm in each mode. The one existing syntax failure,
`packages/mui-icons-material/templateSvgIcon.js`, remains; both commands
return the expected incomplete status and exit 2, with no partial files.
Failure-cache changes in the reference comparison are solely the checked
58 → 59 analyzer version refresh.

Installed cold/warm observations are 754.825 / 11.504 seconds and
4,213,448 / 403,132 KiB peak RSS. Source-only observations are
461.793 / 10.494 seconds and 3,232,072 / 354,568 KiB. These use the ordinary
3,600-second allowance and default heap. They are observations, not timing
acceptance assertions. The `landed-*-process.json` projections retain the
process outcomes; full raw reports and databases remain in the owned server
scratch. The `landed-*-audit.json`, input and reference proofs describe only
this final build, independently of the historical module-56 evidence above.

## Corrected namespace escape guard

Review of initial head `d3899fe0` demonstrated wrong definite targets
when a helper mutated its namespace parameter or an aggregate retained the
namespace for a later field write. A second review independently observed
logical-or, conditional, comma-value and array sharing aliases. The retained
initial build and reports above are superseded for submission.

The corrected new-form guard follows the existing namespace receiver walk's
distinction between named member uses and exposing the whole object. That
private receiver walk does not provide an exported proof for mutable CommonJS
namespace bindings. C-88 conservatively records whole-object escapes locally
and propagates them, together with object writes, through explicit sharing
aliases. Parameters, aggregates, class fields, returns, exports and reflection
therefore withhold the new proof. Unsupported value combinations such as
`||`, `?:`, `(0, namespace)` and array aliases are escapes, rather than
assumed safe identities. Named member identities also cover global namespaces
reached through `globalThis`. The new proof requires a named receiver chain;
opaque call-result receivers retain the original open outcome.

A callable member can be extracted, called or passed on without exposing its
containing namespace. Callable nested namespaces with their own properties
still receive the object escape guard. Rebinding only an alias remains
separate from mutating its former object. Existing direct-call handling,
receiver/taint target proof and failed-file/ambiguity gates remain unchanged.

The pinned core build, repository-wide format check and 145 focused/related
tests pass without failures or skips. Exact parameter and aggregate negatives,
and the additional sharing controls, fail against the retained initial build;
those diagnostic failures are preserved in `review-oldhead-sharing-failures.txt`.
The ordinary module-58 fixture upgrade is repeated on the corrected build:
warm search resolves the original site, then next warm is unchanged with an
identical complete stored row. `review-validation.json` and
`review-upgrade.json` identify these checks separately from the initial run.

The corrected immutable build digest is
`222b1a28fceaa920a8dee4da84414810a9b6c7ebc74d0d773cc0f98889a65a51`.
Both Material UI production modes use these same bytes and new output
directories. Earlier raw reports, SQLite snapshots and frozen releases remain
preserved. Reference eligibility and all captured source/context hashes are
checked again before the new cold commands.

The corrected frozen production pair passed the same complete audit:

| Mode        | Reference Level 2 | Corrected cold / warm | New targets | D23 merged globals |
| ----------- | ----------------: | --------------------: | ----------: | -----------------: |
| Installed   |           352,141 |               367,002 |      14,861 |     911 throughout |
| Source-only |           335,282 |               335,282 |           0 |       0 throughout |

Installed still gains 14,735 React `jsx` and 126 `jsxs` library targets.
Source-only changes those same sites' reason to `external-package`, with no
invented target. All prior targets and unrelated rows remain equal; cold/warm
semantic tables match exactly in both modes. The same existing syntax failure
remains, with one failed file, no partial file, and incomplete exit 2 in every
run. The two failure-cache row deltas against module 58 are the explicit
58 → 59 version refresh, not added or removed failures.

Corrected installed cold/warm observations are 755.966 / 13.839 seconds and
4,180,028 / 398,484 KiB peak RSS. Source-only observations are
495.210 / 9.269 seconds and 3,215,324 / 346,320 KiB. Both use the ordinary
3,600-second allowance and default heap. These observations are not timing
assertions. The `review-*-audit.json`, process, input and reference proof
receipts identify this corrected pair. Full raw reports and SQLite snapshots
remain outside Git. The frozen replay base is main `77d94ca7`; any later base
integration is accounted for separately below, without relabelling this digest.

## C-98 base integration after the frozen pair

Main `0855aa70503c1bc81b28b620d6059f9d83344e92` is integrated cleanly.
Its product changes are confined to Rust's module version and resolver.
Both Material UI captures have zero captured Rust source files, zero tracked
Rust files and zero Cargo/Rust contexts. C-98 therefore has no Rust input in
these graphs; the per-mode `review-*-language-proof.json` receipts retain the
read-only inventory checks.

After this merge, all 19 TypeScript source files and all 57 compiled
TypeScript files match the frozen build byte-for-byte. The lock and compiler
bytes also match. The integrated pinned core build, repository-wide format
check and 145 focused/related tests pass, without failures or skips.
`review-integrated-proof.json` records the tested product merge commit and
the separate integrated build digest
`5ff614d51986b8fc3961a17abc7d1ff1e30f1dc69f51de81dd6074925a8baaca`.
The long production replay remains attributed to frozen build `222b1a28…`
on main `77d94ca7`, not to this integrated build.

The corrected and initial module-59 warm databases are also compared directly
on their matched project IDs. Every semantic table is byte-identical in each
mode, including all parsed/published rows and library targets. Those exact
comparisons are in `review-*-prior-comparison.json`; they do not replace the
new corrected cold/warm production runs above.


## Second-review supersession and narrow namespace diagnosis

The preceding module-59 gains are historical observations, not acceptance for
promotion. Both independent reviews blocked head `23cc909d`: cached loader
aliases, direct loader-result writes, receiver methods exposing `this`, assignment
results and mutable callable-member receivers can publish incorrect definite
edges. Reverse-direction mutations also reach holder fields, comma aliases,
array destructuring, returned values, class fields and typed/JSDoc parameters.
Those raw builds and graphs remain preserved.

The replacement hypothesis admits only direct static namespace origins and
unrebound directed identifier-initializer chains. Checker types and sharing
unions invalidate possible aliases but cannot establish origins. Two additional
executable counterexamples showed why: an alias rebound to a typed fresh factory
result, and an alias rebound to a typed parameter, incorrectly gained targets in
intermediate build `0a538b1e`. Their failing assertions are retained in
`namespace-origin-*-before.txt`. All reported forward/reverse controls execute
under Node before graph assertions, including real-package `this` mutation.
Standard globals and callable-member receivers receive no new positive contract.

The intermediate strict-origin build's exact Material UI installed/source-only
pair is diagnostic only. It retained zero installed gains and added eleven
missing ESM helper probe contexts, so its installed full audit failed. It is not
a replacement acceptance result. The raw output remains separate from every
prior replay. Its immutable build digest is
`0a538b1efc51e06ea54edda7c48750a513f470766010b7184696e092c0aafae8`.

A bounded follow-up found all 14,861 former gains in 10,750 files alongside an
untyped Babel interopRequireDefault loader; 385 calls also coexist with
interopRequireWildcard. `namespace-helper-census.json` records exact counts and
three source digests from the preserved prior graph and unchanged captured input.
The compiler host deliberately admits installed declarations and JSON metadata,
not dependency runtime JavaScript. A program-cache probe correctly observes
CommonJS resolution mode and the typed runtime namespace, but has no resolution
for the untyped conditional helper. `namespace-cache-trace.json` records the
bounded trace. The attempted expected-positive test failed and is preserved in
`namespace-cache-diagnostic.txt`; that experiment did not establish acceptance.

The resulting narrow boundary must withhold when an installed loader's provider
cannot be distinguished using observed compiler evidence. A runtime-only helper
that Node executes harmlessly still does not supply this proof. Its corresponding
observed declaration is a separate positive control. Recovering the real corpus
cohort requires a justified runtime-provider identity contract; silently ignoring
an unresolved helper or inferring origin from type is not an acceptable fix.

The final bounded paired-helper check passes both outcomes: runtime-only remains
open; the observed declaration permits the closed namespace target. The pinned
core build and all 75 focused tests pass with no skips. This is a local parked
checkpoint, not a corpus-accepted or pushed product candidate. PR #101 remains a
draft at blocked head `23cc909d`; no runtime-provider scope was added.

## Installed-namespace proof (head after main f9fee4a7)

This head replaces the parked checkpoint's provider-key assumption. Distinct
resolved providers were treated as distinct objects, but a package can return
another package's namespace object (`module.exports = require("runtime")`),
and a checkout barrel can too. The rule is now narrower and directed:

- Only a receiver bound to an installed package's declared namespace (an
  external library in the program's own module cache, no `export =`), or a
  plain initializer chain from one, can take a target. Checkout namespaces
  stay open.
- Every loader value whose object another module decides joins one sharing
  class: declared or unresolved packages, a static member read from one,
  and checkout code that rebinds `module.exports`. Any exposing use of a
  class member, or such a value passed on without a binding, withholds every
  namespace in the class.
- A plain call of a loader value passes no reference, so Babel's
  runtime-only `interopRequireDefault` helper no longer blocks its file.
- A checkout JavaScript provider that never rebinds `module.exports` keeps its
  own object (program reader `fresh-exports`, surface: every token). An
  installed package is assumed not to return a checkout module's object.

The proof lives in `src/graph/languages/typescript/detached-namespace.ts`.
All 96 focused tests pass. Fourteen new Node-executed negative witnesses
cover declared and unresolved re-exports, member holders, helpers given the
namespace, an interop wildcard of a second loader and checkout barrels.
With the sharing class disabled in the built output, 10 of them fail; the
other four are already caught by direct-argument, same-provider and typed
module-identity rules. Four positive controls and the real Material UI file
`packages/mui-icons-material/lib/ViewQuiltTwoTone.js` keep their targets.

### Installed Material UI replay

Both graphs come from `scripts/sweep/run.mjs --installed` on pin
`63c1adaf0e2713bf772f07356c568441f310ad46` (pnpm 12.21.0, scripts off),
one with main `f9fee4a7` and one with this head's product code, then
`coverage-export.mjs --refresh` (`installed-level2.json`).

| Graph     | Links   | Level 2 | D23 merged | Failed files |
| --------- | ------: | ------: | ---------: | -----------: |
| Main      | 479,866 | 352,141 |        911 | 1            |
| This head | 479,866 | 366,617 |        911 | 1            |

`installed-compare.mjs` matches every link by file, kind and written range
(`installed-compare.json`): no site appears or disappears, no definite link
changes, and exactly 14,476 rows move from unresolved `no-symbol` to a React
library target (14,471 `jsx`, 5 `jsxs`) in 10,611 files. The script checks
all 14,476 against the pinned source: each is `(0, receiver.member)`, its
receiver is bound once by `require("react/jsx-runtime")` and never written,
and the stored symbol is that member. Twenty sites drawn at seed 88 are
listed in the receipt; three (`Face5.js:29`, `PaletteTwoTone.js:28`,
`HotelTwoTone.js:19`) were read by hand against their `require` lines.
Symbols, candidates and the one syntax failure
(`packages/mui-icons-material/templateSvgIcon.js`) are identical.

The superseded heads recovered 14,861 sites. The 385 fewer are the calls in
files that also pass `require("react")` to `interopRequireWildcard`: that
helper receives a declared package object which may share the JSX runtime's
namespace, so those files stay open. Cold index observations, with both
runs concurrent on the shared server: main 1,651 s and 4,311,100 KiB peak,
this head 1,618 s and 4,372,436 KiB.
