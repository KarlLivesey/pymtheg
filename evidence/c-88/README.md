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
warm search. No index.ts change is made while C-69 owns it. Final production
version coordination and upgrade verification remain pending.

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
extra heap or scoring changes are involved. The module-version ownership
coordination remains pending; this checkpoint is not a production upgrade
acceptance until that bump is integrated and checked.
