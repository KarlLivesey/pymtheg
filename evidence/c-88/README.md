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

## Final matching-input results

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

## Prospective module-59 integration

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
